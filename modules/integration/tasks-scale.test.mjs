import test from "node:test";
import assert from "node:assert/strict";
import { makeTempDir, buildSyntheticWorkerSnapshot, addSyntheticTasks, removeTempDir } from "./helpers.mjs";
import { readFrozenSnapshot } from "../reader/index.mjs";
import { computeMetrics } from "../metrics/index.mjs";
import { encodeAuditAtif } from "../contract/encode.mjs";
import { validateAtifAuditDocument, decodeAtifAuditDocument } from "../contract/index.mjs";

const findMetric = (cells, id) => cells.find((cell) => cell.id === id);

test("large synthetic 150/80 tasks: explicit 512 cap keeps complete audit; 64 truncation does not poison independent metrics", async () => {
  const dir = await makeTempDir();
  try {
    const fixture = await buildSyntheticWorkerSnapshot(dir);
    addSyntheticTasks(fixture.dbPath, { [fixture.mainId]: 150, [fixture.forkId]: 80 });
    const baseAllow = { threadIds: [fixture.mainId, fixture.forkId], roles: { [fixture.mainId]: "main", [fixture.forkId]: "reviewer" } };

    // Sufficient explicit limit (>=150/80) within safe cap 512: complete, both task sets kept.
    const inputOk = await readFrozenSnapshot({
      snapshotPath: fixture.dbPath,
      allow: baseAllow,
      limits: { maxThreads: 4, maxEntriesPerThread: 100, maxTasksPerThread: 256 },
    });
    assert.equal(inputOk.status, "ok");
    assert.deepEqual(inputOk.issues, []);
    const mainOk = inputOk.threads.find((t) => t.id === fixture.mainId);
    const forkOk = inputOk.threads.find((t) => t.id === fixture.forkId);
    assert.equal(mainOk.tasks.length, 150);
    assert.equal(forkOk.tasks.length, 80);
    assert.equal(mainOk.completeness, "complete");
    assert.equal(mainOk.truncation.tasks, false);
    const factsOk = computeMetrics(inputOk);
    assert.equal(factsOk.status, "ok");
    assert.deepEqual(factsOk.issues, []);
    const ndjsonOk = encodeAuditAtif(inputOk, factsOk);
    assert.deepEqual(validateAtifAuditDocument(ndjsonOk), { ok: true });
    const decodedOk = decodeAtifAuditDocument(ndjsonOk).document;
    assert.ok(decodedOk.audit.threads.some((t) => t.tasks.length === 150));
    assert.ok(decodedOk.audit.threads.some((t) => t.tasks.length === 80));

    // Truncated tasks at 64: overall partial is preserved, but entries/time/tokens/phases stay independent.
    const inputCut = await readFrozenSnapshot({
      snapshotPath: fixture.dbPath,
      allow: baseAllow,
      limits: { maxThreads: 4, maxEntriesPerThread: 100, maxTasksPerThread: 64 },
    });
    assert.equal(inputCut.status, "partial");
    assert.ok(inputCut.issues.some((i) => i.code === "TASKS_TRUNCATED"));
    const mainCut = inputCut.threads.find((t) => t.id === fixture.mainId);
    assert.equal(mainCut.completeness, "partial");
    assert.equal(mainCut.truncation.tasks, true);
    assert.equal(mainCut.truncation.entries, false);
    assert.equal(mainCut.tasks.length, 64);
    const factsCut = computeMetrics(inputCut);
    assert.equal(factsCut.status, "partial");
    assert.ok(factsCut.issues.some((i) => i.code === "TASKS_TRUNCATED"));
    const mainPhases = factsCut.threads.find((t) => t.id === fixture.mainId).phases;
    assert.deepEqual(mainPhases.map((p) => [p.id, p.endStatus, p.completeness, p.durationMs]), [
      ["phase-1", "final-stop", "complete", 2120],
      ["phase-2", "final-stop", "complete", 150],
    ]);
    const cells = factsCut.metrics;
    assert.equal(findMetric(cells, "phase:1:phase-1:time.wallMs").state, "observed");
    assert.equal(findMetric(cells, "phase:1:phase-1:time.wallMs").value, 2120);
    assert.equal(findMetric(cells, "thread:1:time.wallMs").state, "observed");
    assert.equal(findMetric(cells, "thread:1:time.wallMs").value, 3150);
    assert.equal(findMetric(cells, "thread:1:tokens.totalTokens").state, "observed");
    assert.equal(findMetric(cells, "thread:1:tokens.totalTokens").value, 189);
    assert.equal(findMetric(cells, "thread:1:entries.total").state, "observed");
    assert.equal(findMetric(cells, "thread:1:tasks.total").state, "partial");
    assert.equal(findMetric(cells, "thread:1:tasks.total").value, 64);
    assert.equal(findMetric(cells, "total:tokens.totalTokens").state, "observed");
    assert.equal(findMetric(cells, "total:entries.total").state, "observed");
    assert.equal(findMetric(cells, "total:tasks.total").state, "partial");
    const ndjsonCut = encodeAuditAtif(inputCut, factsCut);
    assert.deepEqual(validateAtifAuditDocument(ndjsonCut), { ok: true });
    const decodedCut = decodeAtifAuditDocument(ndjsonCut).document;
    assert.equal(decodedCut.audit.status, "partial");
    const threadCut = decodedCut.audit.threads.find((t) => t.id === fixture.mainId);
    assert.equal(threadCut.completeness, "partial");
    assert.equal(threadCut.truncation.tasks, true);
    assert.equal(threadCut.phases[0].completeness, "complete");
    assert.equal(findMetric(threadCut.metrics, "phase:1:phase-1:time.wallMs").value, 2120);
    assert.equal(findMetric(threadCut.metrics, "thread:1:tasks.total").state, "partial");

    // Counterexample: truncating entries must still degrade entry-derived facts (not hidden as complete).
    const inputEntriesCut = await readFrozenSnapshot({
      snapshotPath: fixture.dbPath,
      allow: baseAllow,
      limits: { maxThreads: 4, maxEntriesPerThread: 3, maxTasksPerThread: 256 },
    });
    assert.equal(inputEntriesCut.status, "partial");
    assert.ok(inputEntriesCut.issues.some((i) => i.code === "ENTRIES_TRUNCATED"));
    const mainEntriesCut = inputEntriesCut.threads.find((t) => t.id === fixture.mainId);
    assert.equal(mainEntriesCut.entries.length, 3);
    assert.equal(mainEntriesCut.truncation.entries, true);
    assert.equal(mainEntriesCut.truncation.tasks, false);
    const factsEntriesCut = computeMetrics(inputEntriesCut);
    assert.equal(factsEntriesCut.status, "partial");
    const entryCells = factsEntriesCut.metrics;
    assert.equal(findMetric(entryCells, "thread:1:entries.total").state, "partial");
    assert.equal(findMetric(entryCells, "thread:1:time.wallMs").state, "partial");
    assert.equal(findMetric(entryCells, "thread:1:tokens.totalTokens").state, "partial");
    assert.equal(findMetric(entryCells, "thread:1:tasks.total").state, "observed");
    const phasesEntriesCut = factsEntriesCut.threads.find((t) => t.id === fixture.mainId).phases;
    assert.equal(phasesEntriesCut.every((p) => p.completeness !== "complete"), true);
    const ndjsonEntriesCut = encodeAuditAtif(inputEntriesCut, factsEntriesCut);
    assert.deepEqual(validateAtifAuditDocument(ndjsonEntriesCut), { ok: true });
  } finally {
    await removeTempDir(dir);
  }
});
