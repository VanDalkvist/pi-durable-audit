import { Effect } from "effect";
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { chmod, copyFile, mkdtemp, open, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DURABLE_OWNER, ERROR_CODES, TEMP_PREFIX } from "./constants.mjs";
import {
  PiDurableReaderError,
  UnsupportedSchemaError,
  classifyOpenFailure,
  classifyReadError,
} from "./errors.mjs";
import { validateFrozenOptions } from "./options.mjs";
import { assembleResult, buildUnsupportedResult, readThreadsFromHarness, readThreadsFromHarnessPaged } from "./reading.mjs";

const SOURCE_KIND = "pi-roam-worker-snapshot";
const SQLITE_MAGIC = "SQLite format 3\u0000";

function fail(code, cause) {
  return new PiDurableReaderError(code, cause === undefined ? undefined : { cause });
}

function tryStep(operation) {
  return Effect.tryPromise({
    try: operation,
    catch: (error) =>
      error instanceof PiDurableReaderError
        ? error
        : new PiDurableReaderError(ERROR_CODES.READ_FAILED, { cause: error }),
  });
}

function acquireOpen(stage, openResource, release) {
  return Effect.acquireRelease(
    Effect.tryPromise({
      try: openResource,
      catch: (error) => classifyOpenFailure(stage, error),
    }),
    (resource) =>
      Effect.promise(async () => {
        try {
          await release(resource);
        } catch {
          // Release is best effort and must never mask the open/read outcome.
        }
      }),
  );
}

async function importDurable() {
  const [chord, chordContext, chordSqlite, durable, durableStore, ai] = await Promise.all([
    import("@earendil-works/chord"),
    import("@earendil-works/chord/context"),
    import("@earendil-works/chord/sqlite/node"),
    import("@earendil-works/pi-durable"),
    import("@earendil-works/pi-durable/storage/store"),
    import("@earendil-works/pi-ai"),
  ]);
  return {
    openStore: chord.openStore,
    sqliteBackend: chord.sqliteBackend,
    BACKGROUND_CONTEXT: chordContext.BACKGROUND_CONTEXT,
    openNodeSqliteDatabase: chordSqlite.openNodeSqliteDatabase,
    Harness: durable.Harness,
    createRegistry: durable.createRegistry,
    UsageDoc: durable.UsageDoc,
    StoreStorage: durableStore.StoreStorage,
    createModels: ai.createModels,
  };
}

function loadDurable() {
  return Effect.tryPromise({
    try: importDurable,
    catch: (error) => new PiDurableReaderError(ERROR_CODES.PI_DURABLE_UNAVAILABLE, { cause: error }),
  });
}

function isServerStorePath(candidate) {
  const base = basename(candidate);
  const parent = basename(dirname(candidate));
  return parent === "server" && (base === "store.sqlite" || base.startsWith("store.sqlite-"));
}

function isServerDirectory(candidate) {
  return basename(candidate) === "server";
}

async function readHeader(filePath) {
  let handle;
  try {
    handle = await open(filePath, "r");
    const buffer = Buffer.alloc(100);
    const { bytesRead } = await handle.read(buffer, 0, 100, 0);
    if (bytesRead < 100) throw fail(ERROR_CODES.INVALID_SNAPSHOT_FILE);
    return buffer;
  } catch (error) {
    if (error instanceof PiDurableReaderError) throw error;
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      throw fail(ERROR_CODES.SNAPSHOT_NOT_FOUND);
    }
    throw fail(ERROR_CODES.SNAPSHOT_UNREADABLE, error);
  } finally {
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch {
        // Closing a read-only header handle is best effort.
      }
    }
  }
}

function parseHeader(buffer) {
  if (buffer.subarray(0, 16).toString("latin1") !== SQLITE_MAGIC) {
    throw fail(ERROR_CODES.INVALID_SNAPSHOT_FILE);
  }
  const writeVersion = buffer[18];
  const readVersion = buffer[19];
  if ((writeVersion !== 1 && writeVersion !== 2) || (readVersion !== 1 && readVersion !== 2)) {
    throw fail(ERROR_CODES.INVALID_SNAPSHOT_FILE);
  }
  return { walMode: writeVersion === 2 || readVersion === 2 };
}

/**
 * Validates one explicit frozen snapshot path without opening it through SQLite: a regular file
 * outside a refused server-store location, with a SQLite header, plus an existing `-wal` sidecar
 * only when the header declares WAL mode. Never reads or writes `-shm` and never modifies sidecars.
 */
async function inspectFrozenSource(snapshotPath) {
  const resolved = resolve(snapshotPath);
  if (isServerStorePath(resolved)) throw fail(ERROR_CODES.SERVER_STORE_REFUSED);

  let info;
  try {
    info = await stat(resolved);
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      throw fail(ERROR_CODES.SNAPSHOT_NOT_FOUND);
    }
    throw fail(ERROR_CODES.SNAPSHOT_UNREADABLE, error);
  }

  let real;
  try {
    real = await realpath(resolved);
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      throw fail(ERROR_CODES.SNAPSHOT_NOT_FOUND);
    }
    throw fail(ERROR_CODES.SNAPSHOT_UNREADABLE, error);
  }

  if (!info.isFile()) {
    if (info.isDirectory() && (isServerDirectory(resolved) || isServerDirectory(real))) {
      throw fail(ERROR_CODES.SERVER_STORE_REFUSED);
    }
    throw fail(ERROR_CODES.SNAPSHOT_NOT_FILE);
  }
  if (isServerStorePath(real)) throw fail(ERROR_CODES.SERVER_STORE_REFUSED);
  if (info.size < 100) throw fail(ERROR_CODES.INVALID_SNAPSHOT_FILE);

  const header = parseHeader(await readHeader(real));
  let walPath = null;
  if (header.walMode) {
    const candidate = `${real}-wal`;
    if (isServerStorePath(candidate)) throw fail(ERROR_CODES.SERVER_STORE_REFUSED);
    let walInfo = null;
    try {
      walInfo = await stat(candidate);
    } catch (error) {
      if (!(error && (error.code === "ENOENT" || error.code === "ENOTDIR"))) {
        throw fail(ERROR_CODES.SNAPSHOT_UNREADABLE, error);
      }
    }
    if (walInfo !== null) {
      if (!walInfo.isFile()) throw fail(ERROR_CODES.SNAPSHOT_UNREADABLE);
      walPath = candidate;
    }
  }
  return { realPath: real, walPath };
}

async function createPrivateTempDir() {
  let dir;
  try {
    dir = await mkdtemp(join(tmpdir(), TEMP_PREFIX));
  } catch (error) {
    throw fail(ERROR_CODES.SNAPSHOT_UNREADABLE, error);
  }
  try {
    await chmod(dir, 0o700);
    return dir;
  } catch (error) {
    try {
      await rm(dir, { recursive: true, force: true });
    } catch {
      // Best effort cleanup when the private directory cannot be prepared.
    }
    throw fail(ERROR_CODES.SNAPSHOT_UNREADABLE, error);
  }
}

async function copyFrozenSource(source, workingPath) {
  try {
    await copyFile(source.realPath, workingPath, fsConstants.COPYFILE_EXCL);
    await chmod(workingPath, 0o600);
    if (source.walPath !== null) {
      const workingWal = `${workingPath}-wal`;
      await copyFile(source.walPath, workingWal, fsConstants.COPYFILE_EXCL);
      await chmod(workingWal, 0o600);
    }
    const bytes = await readFile(workingPath);
    return createHash("sha256").update(bytes).digest("hex");
  } catch (error) {
    if (error instanceof PiDurableReaderError) throw error;
    throw fail(ERROR_CODES.SNAPSHOT_UNREADABLE, error);
  }
}

export async function readFrozenSnapshot(options) {
  const normalized = validateFrozenOptions(options);
  const program = Effect.scoped(
    Effect.gen(function* () {
      const source = yield* tryStep(() => inspectFrozenSource(normalized.snapshotPath));
      const tempDir = yield* Effect.acquireRelease(
        tryStep(() => createPrivateTempDir()),
        (dir) =>
          Effect.promise(async () => {
            try {
              await rm(dir, { recursive: true, force: true });
            } catch {
              // Best effort removal; the scope never masks the read outcome.
            }
          }),
      );
      const workingPath = join(tempDir, "snapshot.sqlite");
      const inputSha256 = yield* tryStep(() => copyFrozenSource(source, workingPath));
      const sdk = yield* loadDurable();
      const context = sdk.BACKGROUND_CONTEXT;

      const db = yield* acquireOpen(
        "db",
        () => sdk.openNodeSqliteDatabase(workingPath, { mode: "read-only" }),
        (value) => value.close(),
      );
      const store = yield* acquireOpen(
        "store",
        () => sdk.openStore(sdk.sqliteBackend(db), context),
        (value) => value.close(context),
      );
      const storage = yield* acquireOpen(
        "storage",
        () => sdk.StoreStorage.open(store, DURABLE_OWNER, context),
        (value) => value.close(context),
      );
      const harness = yield* acquireOpen(
        "harness",
        () =>
          sdk.Harness.open(
            storage,
            { models: sdk.createModels(), registry: sdk.createRegistry(), readOnly: true },
            context,
          ),
        (value) => value.close(context),
      );
      const paged = normalized.paging !== undefined;
      const read = yield* Effect.tryPromise({
        try: () => (paged
          ? readThreadsFromHarnessPaged(harness, context, normalized, sdk.UsageDoc, inputSha256)
          : readThreadsFromHarness(harness, context, normalized, sdk.UsageDoc)),
        catch: (error) => classifyReadError(error),
      });
      return assembleResult({
        normalized,
        source: {
          kind: SOURCE_KIND,
          inputFormatVersion: "pi-roam-1.12.0",
          storeSchemaVersion: "unknown",
          completeness: "complete",
          inputSha256,
        },
        threads: read.threads,
        issues: read.issues,
        ...(read.paging === undefined ? {} : { paging: read.paging }),
      });
    }),
  );

  const handled = program.pipe(
    Effect.catch((error) => {
      if (error instanceof UnsupportedSchemaError) {
        return Effect.succeed(buildUnsupportedResult(normalized, SOURCE_KIND, error.issueCode));
      }
      return Effect.fail(
        error instanceof PiDurableReaderError
          ? error
          : new PiDurableReaderError(ERROR_CODES.READ_FAILED, { cause: error }),
      );
    }),
  );

  try {
    return await Effect.runPromise(handled);
  } catch (error) {
    if (error instanceof PiDurableReaderError) throw error;
    throw new PiDurableReaderError(ERROR_CODES.READ_FAILED, { cause: error });
  }
}
