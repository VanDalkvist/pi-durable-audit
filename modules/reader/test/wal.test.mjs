import assert from "node:assert/strict";
import test from "node:test";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildWalSnapshotFixture,
  createTempDir,
  fileSha256,
  removeDir,
  snapshotDirState,
} from "./helpers/fixtures.mjs";
import { assertNoCanaries, assertNormalizedShape } from "./helpers/assert-shape.mjs";
import { CANARY_LIST } from "./helpers/fixtures.mjs";
import { readFrozenSnapshot } from "../index.mjs";

test("WAL snapshot with -wal sidecar is copied and read fully without touching source or sidecars", async () => {
  const sourceDir = await createTempDir();
  const snapshotDir = await createTempDir();
  let fixture;
  try {
    fixture = await buildWalSnapshotFixture(sourceDir, snapshotDir);
    const beforeState = await snapshotDirState(snapshotDir);
    assert.deepEqual(
      beforeState.map((entry) => entry.name),
      ["snapshot.sqlite", "snapshot.sqlite-wal"],
    );
    const sourceMainBefore = await fileSha256(fixture.sourcePath);
    const sourceWalBefore = await fileSha256(fixture.walPath);
    const snapshotMainBefore = await fileSha256(fixture.snapshotPath);

    const result = await readFrozenSnapshot({
      snapshotPath: fixture.snapshotPath,
      allow: { threadIds: [fixture.threadId] },
      limits: { maxThreads: 1, maxEntriesPerThread: 40, maxTasksPerThread: 4 },
    });
    assertNormalizedShape(result);
    assertNoCanaries(result, CANARY_LIST);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.issues, []);
    assert.equal(result.source.completeness, "complete");
    assert.equal(result.source.inputSha256, snapshotMainBefore);
    assert.equal(result.threads[0].entries.length, fixture.count);
    assert.equal(result.threads[0].completeness, "complete");

    const afterState = await snapshotDirState(snapshotDir);
    assert.deepEqual(afterState, beforeState, "snapshot bytes must not change and no -shm/-wal may be created");
    assert.equal(await fileSha256(fixture.sourcePath), sourceMainBefore);
    assert.equal(await fileSha256(fixture.walPath), sourceWalBefore);
  } finally {
    if (fixture) await fixture.close();
    await removeDir(sourceDir);
    await removeDir(snapshotDir);
  }
});

test("a corrupt WAL sidecar yields explicit unsupported (never zero or success) and source stays untouched", async () => {
  const sourceDir = await createTempDir();
  const snapshotDir = await createTempDir();
  const badDir = await createTempDir();
  let fixture;
  try {
    fixture = await buildWalSnapshotFixture(sourceDir, snapshotDir);
    const badPath = join(badDir, "snapshot.sqlite");
    await copyFile(fixture.snapshotPath, badPath);
    const wal = await readFile(fixture.snapshotPath + "-wal");
    const corrupt = Buffer.from(wal);
    corrupt.fill(0x41, 0, 32);
    await writeFile(badPath + "-wal", corrupt);
    const before = await snapshotDirState(badDir);

    const result = await readFrozenSnapshot({
      snapshotPath: badPath,
      allow: { threadIds: [fixture.threadId] },
      limits: { maxThreads: 1, maxEntriesPerThread: 40, maxTasksPerThread: 4 },
    });
    assertNormalizedShape(result, { allowEmptyThreads: true });
    assert.equal(result.status, "unsupported");
    assert.deepEqual(result.threads, []);
    assert.equal(result.source.inputFormatVersion, "unknown");
    assert.equal(result.source.storeSchemaVersion, "unknown");
    assert.equal(result.source.completeness, "unknown");
    assert.equal(result.source.inputSha256, null);
    assert.ok(result.issues.some((issue) => issue.code === "UNSUPPORTED_STORE_SCHEMA"));
    assert.deepEqual(await snapshotDirState(badDir), before);
  } finally {
    if (fixture) await fixture.close();
    await removeDir(sourceDir);
    await removeDir(snapshotDir);
    await removeDir(badDir);
  }
});

test("a WAL-mode main file without its committed WAL is explicit unsupported, not a smaller success", async () => {
  const sourceDir = await createTempDir();
  const snapshotDir = await createTempDir();
  const mainOnlyDir = await createTempDir();
  let fixture;
  try {
    fixture = await buildWalSnapshotFixture(sourceDir, snapshotDir);
    const mainOnly = join(mainOnlyDir, "snapshot.sqlite");
    await copyFile(fixture.snapshotPath, mainOnly);
    const result = await readFrozenSnapshot({
      snapshotPath: mainOnly,
      allow: { threadIds: [fixture.threadId] },
      limits: { maxThreads: 1, maxEntriesPerThread: 40, maxTasksPerThread: 4 },
    });
    assertNormalizedShape(result, { allowEmptyThreads: true });
    assert.equal(result.status, "unsupported");
    assert.deepEqual(result.threads, []);
    assert.equal(result.source.inputSha256, null);
  } finally {
    if (fixture) await fixture.close();
    await removeDir(sourceDir);
    await removeDir(snapshotDir);
    await removeDir(mainOnlyDir);
  }
});
