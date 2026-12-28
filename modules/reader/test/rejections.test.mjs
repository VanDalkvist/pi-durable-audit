import assert from "node:assert/strict";
import test from "node:test";
import { chmod, copyFile, mkdir, symlink, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildSyntheticSnapshot,
  createTempDir,
  fileSha256,
  removeDir,
} from "./helpers/fixtures.mjs";
import { PiDurableReaderError, readFrozenSnapshot } from "../index.mjs";

const VALID_LIMITS = { maxThreads: 4, maxEntriesPerThread: 10, maxTasksPerThread: 4 };

async function expectError(options, codes, forbidden = []) {
  let caught;
  try {
    await readFrozenSnapshot(options);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof PiDurableReaderError, "must throw PiDurableReaderError");
  assert.ok(codes.includes(caught.code), `expected one of ${codes.join(",")}, got ${caught.code}`);
  const visible = JSON.stringify({ code: caught.code, message: caught.message });
  for (const item of forbidden) assert.equal(visible.includes(item), false);
  assert.equal(visible.includes("/"), false);
  return caught;
}

function baseOptions(overrides = {}) {
  return {
    snapshotPath: "/nonexistent/validation-only.sqlite",
    allow: { threadIds: ["1"] },
    limits: VALID_LIMITS,
    ...overrides,
  };
}

test("option validation rejects malformed, oversized and extra shapes with safe codes", async () => {
  await expectError(undefined, ["INVALID_OPTIONS"]);
  await expectError(null, ["INVALID_OPTIONS"]);
  await expectError([], ["INVALID_OPTIONS"]);
  await expectError("x", ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ extra: true }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ snapshotPath: "" }), ["SNAPSHOT_PATH_INVALID"]);
  await expectError(baseOptions({ snapshotPath: 12 }), ["SNAPSHOT_PATH_INVALID"]);
  await expectError(baseOptions({ snapshotPath: "/tmp/a\u0000b.sqlite" }), ["SNAPSHOT_PATH_INVALID"]);
  await expectError(baseOptions({ snapshotPath: "a".repeat(4097) }), ["SNAPSHOT_PATH_INVALID"]);
  await expectError(baseOptions({ allow: undefined }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ allow: { threadIds: [] } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ allow: { threadIds: ["1", "1"] } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ allow: { threadIds: ["0"] } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ allow: { threadIds: ["01"] } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ allow: { threadIds: ["-1"] } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ allow: { threadIds: ["abc"] } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ allow: { threadIds: [1] } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ allow: { threadIds: ["9999999999999999"] } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ allow: { threadIds: ["1"], extra: true } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ allow: { threadIds: ["1"], roles: { "1": "admin" } } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ allow: { threadIds: ["1"], roles: { "2": "main" } } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ allow: { threadIds: ["1"], roles: [] } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ limits: { ...VALID_LIMITS, extra: 1 } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ limits: { maxThreads: 4, maxEntriesPerThread: 10 } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ limits: { ...VALID_LIMITS, maxThreads: 0 } }), ["LIMIT_OUT_OF_RANGE"]);
  await expectError(baseOptions({ limits: { ...VALID_LIMITS, maxThreads: -1 } }), ["LIMIT_OUT_OF_RANGE"]);
  await expectError(baseOptions({ limits: { ...VALID_LIMITS, maxThreads: 1.5 } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ limits: { ...VALID_LIMITS, maxThreads: "4" } }), ["INVALID_OPTIONS"]);
  await expectError(baseOptions({ limits: { ...VALID_LIMITS, maxThreads: 17 } }), ["LIMIT_OUT_OF_RANGE"]);
  await expectError(baseOptions({ limits: { ...VALID_LIMITS, maxEntriesPerThread: 501 } }), ["LIMIT_OUT_OF_RANGE"]);
  await expectError(baseOptions({ limits: { ...VALID_LIMITS, maxTasksPerThread: 513 } }), ["LIMIT_OUT_OF_RANGE"]);
  await expectError(
    baseOptions({ allow: { threadIds: ["1", "2"] }, limits: { ...VALID_LIMITS, maxThreads: 1 } }),
    ["THREAD_LIMIT_EXCEEDED"],
  );
  const seventeen = Array.from({ length: 17 }, (_, index) => String(index + 1));
  await expectError(baseOptions({ allow: { threadIds: seventeen } }), ["THREAD_LIMIT_EXCEEDED"]);
  const maxTasksBound = await (async () => {
    try {
      const result = await readFrozenSnapshot(
        baseOptions({ limits: { ...VALID_LIMITS, maxTasksPerThread: 512 } }),
      );
      return result;
    } catch (error) {
      return error;
    }
  })();
  assert.ok(
    maxTasksBound instanceof PiDurableReaderError ? maxTasksBound.code === "SNAPSHOT_NOT_FOUND" : true,
    "limit 512 is accepted by validation",
  );
  const oversized = Array.from({ length: 5000 }, (_, index) => String(index + 1));
  await expectError(baseOptions({ allow: { threadIds: oversized } }), ["THREAD_LIMIT_EXCEEDED"]);
  await expectError(baseOptions({ mode: "live" }), ["INVALID_OPTIONS"]);

  // Canary-valued malformed options are never echoed.
  const caught = await expectError(
    baseOptions({ allow: { threadIds: ["PI_AUDIT_CANARY_BAD_ID_zzz"] } }),
    ["INVALID_OPTIONS"],
    ["PI_AUDIT_CANARY_BAD_ID_zzz"],
  );
  assert.equal(String(caught.cause), "undefined");
});

test("path, file and server-store refusals throw safe codes without leaking paths", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    await expectError(baseOptions({ snapshotPath: join(dir, "missing.sqlite") }), ["SNAPSHOT_NOT_FOUND"], [dir]);
    await expectError(baseOptions({ snapshotPath: dir }), ["SNAPSHOT_NOT_FILE"], [dir]);

    const serverDir = join(dir, "server");
    await mkdir(serverDir);
    const serverStore = join(serverDir, "store.sqlite");
    await copyFile(fixture.dbPath, serverStore);
    const serverBefore = await fileSha256(serverStore);
    await expectError(baseOptions({ snapshotPath: serverStore }), ["SERVER_STORE_REFUSED"], [dir, serverStore]);
    assert.equal(await fileSha256(serverStore), serverBefore);
    await expectError(baseOptions({ snapshotPath: serverStore + "-wal" }), ["SERVER_STORE_REFUSED"], [dir]);
    await expectError(baseOptions({ snapshotPath: serverDir }), ["SERVER_STORE_REFUSED"], [dir]);

    const linkPath = join(dir, "linked.sqlite");
    await symlink(serverStore, linkPath);
    await expectError(baseOptions({ snapshotPath: linkPath }), ["SERVER_STORE_REFUSED"], [dir, linkPath]);

    const textPath = join(dir, "not-sqlite.sqlite");
    await writeFile(textPath, "secret text that is not sqlite ".repeat(10));
    await expectError(baseOptions({ snapshotPath: textPath }), ["INVALID_SNAPSHOT_FILE"], [textPath]);
    const emptyPath = join(dir, "empty.sqlite");
    await writeFile(emptyPath, Buffer.alloc(0));
    await expectError(baseOptions({ snapshotPath: emptyPath }), ["INVALID_SNAPSHOT_FILE"], [emptyPath]);

    const badHeader = Buffer.alloc(200);
    badHeader.write("SQLite format 3\u0000", 0, "latin1");
    badHeader[18] = 9;
    badHeader[19] = 9;
    const badHeaderPath = join(dir, "bad-header.sqlite");
    await writeFile(badHeaderPath, badHeader);
    await expectError(baseOptions({ snapshotPath: badHeaderPath }), ["INVALID_SNAPSHOT_FILE"], [badHeaderPath]);

    const corruptPath = join(dir, "corrupt.sqlite");
    await copyFile(fixture.dbPath, corruptPath);
    await truncate(corruptPath, 150);
    await expectError(baseOptions({ snapshotPath: corruptPath }), ["SNAPSHOT_CORRUPT", "INVALID_SNAPSHOT_FILE"], [
      corruptPath,
    ]);

    const badBodyPath = join(dir, "bad-body.sqlite");
    await copyFile(fixture.dbPath, badBodyPath);
    await truncate(badBodyPath, 5000);
    const badBody = await expectError(baseOptions({ snapshotPath: badBodyPath }), ["SNAPSHOT_CORRUPT"], [
      badBodyPath,
    ]);
    assert.ok(badBody.cause instanceof Error, "corrupt input preserves the provider failure as cause");

    if (typeof process.getuid === "function" && process.getuid() !== 0) {
      const unreadablePath = join(dir, "unreadable.sqlite");
      await copyFile(fixture.dbPath, unreadablePath);
      await chmod(unreadablePath, 0o000);
      try {
        await expectError(baseOptions({ snapshotPath: unreadablePath }), ["SNAPSHOT_UNREADABLE"], [
          unreadablePath,
        ]);
      } finally {
        await chmod(unreadablePath, 0o600);
      }
    }
  } finally {
    await removeDir(dir);
  }
});
