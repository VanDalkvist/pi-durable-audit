import assert from "node:assert/strict";
import test from "node:test";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  buildSyntheticSnapshot,
  createTempDir,
  mutateRawSqlite,
  removeDir,
  snapshotDirState,
} from "./helpers/fixtures.mjs";
import { assertNormalizedShape } from "./helpers/assert-shape.mjs";
import { PiDurableReaderError, readFrozenSnapshot } from "../index.mjs";

const LIMITS = { maxThreads: 2, maxEntriesPerThread: 50, maxTasksPerThread: 4 };

async function expectUnsupported(dir, fixture, name, mutate, expectedCodes) {
  const path = join(dir, name);
  await copyFile(fixture.dbPath, path);
  await mutate(path);
  const before = await snapshotDirState(dir);
  const result = await readFrozenSnapshot({
    snapshotPath: path,
    allow: { threadIds: [fixture.mainId], roles: { [fixture.mainId]: "main" } },
    limits: LIMITS,
  });
  assertNormalizedShape(result, { allowEmptyThreads: true });
  assert.equal(result.status, "unsupported", name);
  assert.deepEqual(result.threads, [], name);
  assert.equal(result.source.kind, "pi-roam-worker-snapshot", name);
  assert.equal(result.source.inputFormatVersion, "unknown", name);
  assert.equal(result.source.storeSchemaVersion, "unknown", name);
  assert.equal(result.source.completeness, "unknown", name);
  assert.equal(result.source.inputSha256, null, name);
  assert.equal(result.bounds.maxEntriesPerThread, LIMITS.maxEntriesPerThread, name);
  assert.ok(
    result.issues.some((issue) => expectedCodes.includes(issue.code)),
    `${name}: expected one of ${expectedCodes.join(",")}, got ${JSON.stringify(result.issues)}`,
  );
  assert.deepEqual(await snapshotDirState(dir), before, `${name}: source snapshot must not change`);
}

function mutateTableDefinition(dbPath, tableName, mutate) {
  const db = new DatabaseSync(dbPath);
  try {
    const row = db.prepare("SELECT definition FROM chord_tables WHERE name = ?").get(tableName);
    assert.ok(row, `missing table definition ${tableName}`);
    const definition = JSON.parse(row.definition);
    mutate(definition);
    db.prepare("UPDATE chord_tables SET definition = ? WHERE name = ?").run(
      JSON.stringify(definition),
      tableName,
    );
  } finally {
    db.close();
  }
}

test("old, new, missing and foreign store schemas are explicit unsupported", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    await expectUnsupported(
      dir,
      fixture,
      "schema-v3.sqlite",
      (path) => mutateRawSqlite(path, "UPDATE chord_store_schema SET version = 3"),
      ["UNSUPPORTED_STORE_SCHEMA"],
    );
    await expectUnsupported(
      dir,
      fixture,
      "schema-v5.sqlite",
      (path) => mutateRawSqlite(path, "UPDATE chord_store_schema SET version = 5"),
      ["UNSUPPORTED_STORE_SCHEMA"],
    );
    await expectUnsupported(
      dir,
      fixture,
      "no-store-schema.sqlite",
      (path) => mutateRawSqlite(path, "DROP TABLE chord_store_schema"),
      ["UNSUPPORTED_STORE_SCHEMA"],
    );
    await expectUnsupported(
      dir,
      fixture,
      "unrelated-sqlite.sqlite",
      async (path) => {
        const db = new DatabaseSync(path);
        db.exec("DROP TABLE chord_store_schema");
        db.close();
      },
      ["UNSUPPORTED_STORE_SCHEMA"],
    );
    await expectUnsupported(
      dir,
      fixture,
      "missing-chord-documents.sqlite",
      (path) => mutateRawSqlite(path, "DROP TABLE chord_documents"),
      ["UNSUPPORTED_STORE_SCHEMA"],
    );

    const utf16Path = join(dir, "utf16.sqlite");
    {
      const db = new DatabaseSync(utf16Path);
      db.exec("PRAGMA encoding = 'UTF-16le'");
      db.exec("CREATE TABLE unrelated_utf16 (a INTEGER)");
      db.close();
    }
    const utf16Result = await readFrozenSnapshot({
      snapshotPath: utf16Path,
      allow: { threadIds: ["1"] },
      limits: LIMITS,
    });
    assertNormalizedShape(utf16Result, { allowEmptyThreads: true });
    assert.equal(utf16Result.status, "unsupported");
    assert.deepEqual(utf16Result.threads, []);
    assert.equal(utf16Result.source.inputSha256, null);
    assert.ok(utf16Result.issues.some((issue) => issue.code === "UNSUPPORTED_STORE_SCHEMA"));
  } finally {
    await removeDir(dir);
  }
});

test("old, newer and altered Durable table definitions are explicit unsupported", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    await expectUnsupported(
      dir,
      fixture,
      "tasks-v1.sqlite",
      (path) => mutateTableDefinition(path, "pi.harness.durable:tasks", (definition) => { definition.version = 1; }),
      ["UNSUPPORTED_DURABLE_TABLES"],
    );
    await expectUnsupported(
      dir,
      fixture,
      "tasks-v3.sqlite",
      (path) => mutateTableDefinition(path, "pi.harness.durable:tasks", (definition) => { definition.version = 3; }),
      ["UNSUPPORTED_TABLE_VERSION"],
    );
    await expectUnsupported(
      dir,
      fixture,
      "entries-fingerprint.sqlite",
      (path) =>
        mutateTableDefinition(path, "pi.harness.durable:entries", (definition) => {
          definition.fingerprint = "altered-definition";
        }),
      ["UNSUPPORTED_DURABLE_TABLES"],
    );
    await expectUnsupported(
      dir,
      fixture,
      "missing-entries-table.sqlite",
      (path) => mutateRawSqlite(path, 'DROP TABLE "pi.harness.durable:entries"'),
      ["UNSUPPORTED_DURABLE_TABLES"],
    );
    await expectUnsupported(
      dir,
      fixture,
      "missing-conversations-table.sqlite",
      (path) => mutateRawSqlite(path, 'DROP TABLE "pi.harness.durable:conversations"'),
      ["UNSUPPORTED_DURABLE_TABLES"],
    );
  } finally {
    await removeDir(dir);
  }
});

test("corrupt row JSON yields a safe SNAPSHOT_CORRUPT error preserving the provider failure as cause", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const path = join(dir, "corrupt-row.sqlite");
    await copyFile(fixture.dbPath, path);
    mutateRawSqlite(
      path,
      'UPDATE "pi.harness.durable:entries" SET record = ? WHERE id = ?',
      "{not valid json",
      Number(fixture.entryIds.user),
    );
    const before = await snapshotDirState(dir);
    let caught;
    try {
      await readFrozenSnapshot({
        snapshotPath: path,
        allow: { threadIds: [fixture.mainId] },
        limits: LIMITS,
      });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof PiDurableReaderError);
    assert.equal(caught.code, "SNAPSHOT_CORRUPT");
    assert.ok(caught.cause instanceof Error, "original provider failure is kept as cause");
    assert.equal(caught.message.includes("/"), false);
    assert.equal(JSON.stringify({ code: caught.code, message: caught.message }).includes("not valid json"), false);
    const chain = [];
    let current = caught.cause;
    while (current && chain.length < 8) {
      chain.push(current);
      current = current.cause;
    }
    assert.ok(chain.some((item) => item instanceof SyntaxError), "JSON SyntaxError is preserved in the cause chain");
    assert.deepEqual(await snapshotDirState(dir), before);
  } finally {
    await removeDir(dir);
  }
});

test("documented limitation: public Pi Durable 1.12.0 read path ignores row-level $v and record$v", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const path = join(dir, "row-versions.sqlite");
    await copyFile(fixture.dbPath, path);
    mutateRawSqlite(
      path,
      'UPDATE "pi.harness.durable:entries" SET "$v" = 3 WHERE id = ?',
      Number(fixture.entryIds.user),
    );
    mutateRawSqlite(path, 'UPDATE "pi.harness.durable:tasks" SET "record$v" = 2 WHERE id = ?', Number(fixture.taskIds.main[0]));
    const result = await readFrozenSnapshot({
      snapshotPath: path,
      allow: { threadIds: [fixture.mainId] },
      limits: LIMITS,
    });
    assertNormalizedShape(result);
    assert.equal(result.status, "ok");
    assert.equal(result.threads[0].entries.length, 11);
    assert.equal(result.threads[0].tasks.length, 2);
  } finally {
    await removeDir(dir);
  }
});
