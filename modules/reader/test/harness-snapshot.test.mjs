import assert from "node:assert/strict";
import test from "node:test";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Harness, createRegistry } from "@earendil-works/pi-durable";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import { createModels } from "@earendil-works/pi-ai";
import {
  buildSyntheticSnapshot,
  createTempDir,
  fileSha256,
  openWriter,
  removeDir,
} from "./helpers/fixtures.mjs";
import { assertNormalizedShape } from "./helpers/assert-shape.mjs";
import { PiDurableReaderError, readFrozenSnapshot, readHarnessSnapshot } from "../index.mjs";

const LIMITS = { maxThreads: 4, maxEntriesPerThread: 100, maxTasksPerThread: 10 };

async function openReadOnlyHarness(dbPath) {
  const db = await openNodeSqliteDatabase(dbPath, { mode: "read-only" });
  const store = await openStore(sqliteBackend(db), BACKGROUND_CONTEXT);
  const storage = await StoreStorage.open(store, "pi.harness.durable", BACKGROUND_CONTEXT);
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry(), readOnly: true },
    BACKGROUND_CONTEXT,
  );
  return {
    harness,
    async close() {
      await harness.close(BACKGROUND_CONTEXT).catch(() => {});
      await store.close(BACKGROUND_CONTEXT).catch(() => {});
      await db.close().catch(() => {});
    },
  };
}

test("readHarnessSnapshot reads a read-only Durable Harness and matches the frozen reader facts", async () => {
  const dir = await createTempDir();
  const dbDir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const dbPath = join(dbDir, "session.sqlite");
    await copyFile(fixture.dbPath, dbPath);
    const beforeHash = await fileSha256(dbPath);
    const opened = await openReadOnlyHarness(dbPath);
    try {
      const options = {
        threadIds: [fixture.mainId, fixture.forkId],
        roles: { [fixture.mainId]: "main" },
        limits: LIMITS,
      };
      const result = await readHarnessSnapshot(opened.harness, options);
      const again = await readHarnessSnapshot(opened.harness, options);
      assert.deepEqual(again, result, "repeated readHarnessSnapshot runs are deterministic");
      assertNormalizedShape(result);
      assert.equal(result.status, "ok");
      assert.deepEqual(result.issues, []);
      assert.equal(result.source.kind, "pi-durable-session");
      assert.equal(result.source.inputFormatVersion, "pi-durable-1.12.0");
      assert.equal(result.source.storeSchemaVersion, "unknown");
      assert.equal(result.source.completeness, "complete");
      assert.equal(result.source.inputSha256, null);
      assert.deepEqual(result.bounds, LIMITS);

      const frozen = await readFrozenSnapshot({
        snapshotPath: dbPath,
        allow: { threadIds: options.threadIds, roles: options.roles },
        limits: LIMITS,
      });
      assert.deepEqual(result.threads, frozen.threads, "shared Durable reads produce identical thread facts");
      assert.equal(result.status, frozen.status);

      // The caller's Harness stays open and usable after the read.
      const stillOpen = await opened.harness.commit(async (tx) => tx.conversation(Number(fixture.mainId)), BACKGROUND_CONTEXT);
      assert.equal(stillOpen.id, Number(fixture.mainId));
    } finally {
      await opened.close();
    }
    assert.equal(await fileSha256(dbPath), beforeHash);
  } finally {
    await removeDir(dir);
    await removeDir(dbDir);
  }
});

test("readHarnessSnapshot works on a live writable Harness without committing writes", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const writer = await openWriter(fixture.dbPath);
    try {
      const result = await readHarnessSnapshot(writer.harness, {
        threadIds: [fixture.mainId, fixture.forkId],
        roles: { [fixture.mainId]: "main" },
        limits: LIMITS,
      });
      assertNormalizedShape(result);
      assert.equal(result.status, "ok");
      assert.equal(result.threads[0].entries.length, 11);
      assert.equal(result.threads[0].tasks.length, 2);
      const after = await readHarnessSnapshot(writer.harness, {
        threadIds: [fixture.mainId, fixture.forkId],
        roles: { [fixture.mainId]: "main" },
        limits: LIMITS,
      });
      assert.deepEqual(after, result, "the read itself changes no Durable state");
    } finally {
      await writer.close();
    }
  } finally {
    await removeDir(dir);
  }
});

test("readHarnessSnapshot reports missing allowlisted threads and truncation explicitly", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const opened = await openReadOnlyHarness(fixture.dbPath);
    try {
      const result = await readHarnessSnapshot(opened.harness, {
        threadIds: [fixture.mainId, "424242"],
        limits: { maxThreads: 4, maxEntriesPerThread: 3, maxTasksPerThread: 1 },
      });
      assertNormalizedShape(result);
      assert.equal(result.status, "partial");
      assert.equal(result.source.completeness, "partial");
      assert.deepEqual(
        result.issues.map((issue) => issue.code),
        ["ALLOWED_THREAD_NOT_FOUND", "ENTRIES_TRUNCATED", "TASKS_TRUNCATED"],
      );
      const missing = result.threads.find((thread) => thread.id === "424242");
      assert.equal(missing.present, false);
      assert.equal(missing.completeness, "unknown");
      const main = result.threads.find((thread) => thread.id === fixture.mainId);
      assert.equal(main.entries.length, 3);
      assert.equal(main.tasks.length, 1);
    } finally {
      await opened.close();
    }
  } finally {
    await removeDir(dir);
  }
});

test("readHarnessSnapshot validates options, rejects invalid harnesses and preserves provider failure cause", async () => {
  const sentinel = new Error("PI_AUDIT_PROVIDER_FAILURE_SENTINEL");
  const validOptions = { threadIds: ["1"], limits: LIMITS };

  await assert.rejects(
    () => readHarnessSnapshot(null, validOptions),
    (error) => error instanceof PiDurableReaderError && error.code === "INVALID_HARNESS",
  );
  await assert.rejects(
    () => readHarnessSnapshot({}, validOptions),
    (error) => error instanceof PiDurableReaderError && error.code === "INVALID_HARNESS",
  );
  await assert.rejects(
    () =>
      readHarnessSnapshot(
        { commit: async () => undefined, conversation: async () => undefined, snapshot: async () => undefined },
        { ...validOptions, extra: true },
      ),
    (error) => error instanceof PiDurableReaderError && error.code === "INVALID_OPTIONS",
  );
  await assert.rejects(
    () =>
      readHarnessSnapshot(
        { commit: async () => undefined, conversation: async () => undefined, snapshot: async () => undefined },
        { threadIds: ["1"], limits: { ...LIMITS, maxEntriesPerThread: 501 } },
      ),
    (error) => error instanceof PiDurableReaderError && error.code === "LIMIT_OUT_OF_RANGE",
  );

  const failingCommit = {
    commit: async () => {
      throw sentinel;
    },
    conversation: async () => undefined,
    snapshot: async () => undefined,
  };
  await assert.rejects(
    () => readHarnessSnapshot(failingCommit, validOptions),
    (error) => {
      assert.ok(error instanceof PiDurableReaderError);
      assert.equal(error.code, "READ_FAILED");
      assert.equal(error.cause, sentinel, "original provider failure is preserved as cause");
      assert.equal(String(error.message).includes("PI_AUDIT_PROVIDER_FAILURE_SENTINEL"), false);
      return true;
    },
  );

  const failingConversation = {
    commit: async (change) =>
      change({
        conversation: async (id) => (id === 1 ? { id: 1 } : undefined),
        scanTasks: async () => ({ items: [], next: undefined }),
      }),
    conversation: async () => {
      throw sentinel;
    },
    snapshot: async () => undefined,
  };
  await assert.rejects(
    () => readHarnessSnapshot(failingConversation, validOptions),
    (error) => error instanceof PiDurableReaderError && error.code === "READ_FAILED" && error.cause === sentinel,
  );

  const failingSnapshot = {
    commit: async (change) =>
      change({
        conversation: async (id) => (id === 1 ? { id: 1 } : undefined),
        scanTasks: async () => ({ items: [], next: undefined }),
      }),
    conversation: async () => ({
      id: 1,
      entries: async () => ({ items: [], next: undefined }),
    }),
    snapshot: async () => {
      throw sentinel;
    },
  };
  await assert.rejects(
    () => readHarnessSnapshot(failingSnapshot, validOptions),
    (error) => error instanceof PiDurableReaderError && error.code === "READ_FAILED" && error.cause === sentinel,
  );
});
