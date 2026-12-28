import assert from "node:assert/strict";
import test from "node:test";
import {
  CANARY_LIST,
  buildManyTasksSnapshot,
  createTempDir,
  removeDir,
} from "./helpers/fixtures.mjs";
import { assertNoCanaries, assertNormalizedShape } from "./helpers/assert-shape.mjs";
import { readFrozenSnapshot } from "../index.mjs";

const FULL_BOUNDS = { maxThreads: 4, maxEntriesPerThread: 100, maxTasksPerThread: 512 };

test("150 and 80 tasks load completely within the 512 task bound with all flags false", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildManyTasksSnapshot(dir, [150, 80]);
    const options = (maxTasksPerThread) => ({
      snapshotPath: fixture.dbPath,
      allow: { threadIds: [fixture.rootId, fixture.otherId] },
      limits: { ...FULL_BOUNDS, maxTasksPerThread },
    });

    const full = await readFrozenSnapshot(options(512));
    assertNormalizedShape(full);
    assertNoCanaries(full, CANARY_LIST);
    assert.equal(full.status, "ok");
    assert.deepEqual(full.issues, []);
    assert.equal(full.source.completeness, "complete");
    assert.equal(full.threads[0].tasks.length, 150);
    assert.equal(full.threads[1].tasks.length, 80);
    for (const thread of full.threads) {
      assert.equal(thread.completeness, "complete");
      assert.deepEqual(thread.truncation, {
        entries: false,
        entriesFields: false,
        unknownKind: false,
        tasks: false,
        ledger: false,
      });
    }
    assert.equal(new Set(full.threads[0].tasks.map((task) => task.id)).size, 150);
    assert.equal(new Set(full.threads[1].tasks.map((task) => task.id)).size, 80);

    const within = await readFrozenSnapshot(options(256));
    assert.equal(within.status, "ok");
    assert.deepEqual(within.issues, []);
    assert.equal(within.threads[0].tasks.length, 150);
    assert.equal(within.threads[1].tasks.length, 80);
    assert.equal(within.bounds.maxTasksPerThread, 256);

    const cut = await readFrozenSnapshot(options(64));
    assertNormalizedShape(cut);
    assert.equal(cut.status, "partial");
    assert.equal(cut.source.completeness, "partial");
    assert.deepEqual(cut.issues, [{ code: "TASKS_TRUNCATED" }]);
    assert.equal(cut.threads[0].tasks.length, 64);
    assert.equal(cut.threads[1].tasks.length, 64);
    for (const thread of cut.threads) {
      assert.equal(thread.completeness, "partial");
      assert.deepEqual(thread.truncation, {
        entries: false,
        entriesFields: false,
        unknownKind: false,
        tasks: true,
        ledger: false,
      });
      assert.deepEqual(thread.entries, []);
      assert.equal(thread.present, true);
      assert.notEqual(thread.ledger, null);
    }
  } finally {
    await removeDir(dir);
  }
});
