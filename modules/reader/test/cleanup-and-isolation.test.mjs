import assert from "node:assert/strict";
import test from "node:test";
import { copyFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildSyntheticSnapshot,
  createTempDir,
  mutateRawSqlite,
  removeDir,
} from "./helpers/fixtures.mjs";
import { PiDurableReaderError, readFrozenSnapshot } from "../index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const READER_ROOT = dirname(HERE);

async function withIsolatedTmpdir(run) {
  const previous = process.env.TMPDIR;
  const isolated = await createTempDir("pi-durable-audit-reader-isolated-");
  process.env.TMPDIR = isolated;
  try {
    return await run(isolated);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    await rm(isolated, { recursive: true, force: true });
  }
}

test("private temp copies are removed after success, unsupported and failure paths", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const unsupportedPath = join(dir, "old-schema.sqlite");
    await copyFile(fixture.dbPath, unsupportedPath);
    mutateRawSqlite(unsupportedPath, "UPDATE chord_store_schema SET version = 3");
    const corruptPath = join(dir, "corrupt.sqlite");
    await copyFile(fixture.dbPath, corruptPath);
    const { truncate } = await import("node:fs/promises");
    await truncate(corruptPath, 5000);

    await withIsolatedTmpdir(async (isolated) => {
      const options = {
        snapshotPath: fixture.dbPath,
        allow: { threadIds: [fixture.mainId], roles: { [fixture.mainId]: "main" } },
        limits: { maxThreads: 2, maxEntriesPerThread: 50, maxTasksPerThread: 4 },
      };
      for (let index = 0; index < 5; index += 1) {
        const result = await readFrozenSnapshot(options);
        assert.equal(result.status, "ok");
        assert.deepEqual(await readdir(isolated), [], `success run ${index} leaked temp entries`);
      }
      const unsupported = await readFrozenSnapshot({ ...options, snapshotPath: unsupportedPath });
      assert.equal(unsupported.status, "unsupported");
      assert.deepEqual(await readdir(isolated), [], "unsupported run leaked temp entries");
      await assert.rejects(
        () => readFrozenSnapshot({ ...options, snapshotPath: corruptPath }),
        (error) => error instanceof PiDurableReaderError && error.code === "SNAPSHOT_CORRUPT",
      );
      assert.deepEqual(await readdir(isolated), [], "failure run leaked temp entries");
      await assert.rejects(
        () => readFrozenSnapshot({ ...options, allow: { threadIds: ["1"] }, limits: { maxThreads: 0 } }),
        (error) => error instanceof PiDurableReaderError,
      );
      assert.deepEqual(await readdir(isolated), [], "validation failure must not create temp entries");
    });
  } finally {
    await removeDir(dir);
  }
});

test("product sources contain no SQL gate, SQLite decoder, Chord delta or metadata fallback", async () => {
  const files = ["index.mjs", ...(await readdir(join(READER_ROOT, "src"))).map((name) => `src/${name}`)];
  const sources = new Map();
  for (const relative of files) {
    if (!relative.endsWith(".mjs")) continue;
    sources.set(relative, await readFile(join(READER_ROOT, relative), "utf8"));
  }
  const all = [...sources.values()].join("\n");
  const forbidden = [
    "node:sqlite",
    "DatabaseSync",
    "StatementSync",
    "applyChordDelta",
    "chord-delta",
    "metadata-sql",
    "read-metadata-sql",
    "readMetadataSql",
    "chord_revisions",
    "chord_documents",
    "chord_tables",
    "chord_store_schema",
    "SELECT ",
    "PRAGMA",
    "CREATE TABLE",
    "ALTER TABLE",
    "INSERT INTO",
    "UPDATE ",
    "DELETE FROM",
    "sqlite_master",
    "read-write",
    "chord_revisions",
  ];
  for (const marker of forbidden) {
    assert.equal(all.includes(marker), false, `product source contains forbidden marker: ${marker}`);
  }
  assert.ok(all.includes("read-only"), "public SQLite open must be explicitly read-only");
  assert.equal(/^\s*import\s+[^;]*from\s+["']@earendil-works\//m.test(all), false);
  assert.equal(/require\s*\(/.test(all), false);
  assert.equal(/\beval\s*\(/.test(all), false);
  assert.equal(/new\s+Function\s*\(/.test(all), false);
  for (const relative of files) {
    if (!relative.endsWith(".mjs")) continue;
    assert.equal(sources.get(relative).includes("child_process"), false, relative);
    assert.equal(sources.get(relative).includes("node:http"), false, relative);
    assert.equal(sources.get(relative).includes("fetch("), false, relative);
  }
});

test("role object key order does not change output and repeated runs stay byte-identical", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const limits = { maxThreads: 4, maxEntriesPerThread: 100, maxTasksPerThread: 10 };
    const a = await readFrozenSnapshot({
      snapshotPath: fixture.dbPath,
      allow: {
        threadIds: [fixture.mainId, fixture.forkId],
        roles: { [fixture.mainId]: "main", [fixture.forkId]: "worker" },
      },
      limits,
    });
    const b = await readFrozenSnapshot({
      snapshotPath: fixture.dbPath,
      allow: {
        threadIds: [fixture.mainId, fixture.forkId],
        roles: { [fixture.forkId]: "worker", [fixture.mainId]: "main" },
      },
      limits,
    });
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.equal(a.threads[0].role, "main");
    assert.equal(a.threads[1].role, "worker");
  } finally {
    await removeDir(dir);
  }
});
