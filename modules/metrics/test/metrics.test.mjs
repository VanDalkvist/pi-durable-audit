import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computeMetrics, MAX_PHASES_PER_THREAD, PHASE_METHOD } from "../index.mjs";

const narrow = JSON.parse(
  readFileSync(new URL("../../contract/fixtures/narrow-input.json", import.meta.url), "utf8"),
);

const clone = (value) => JSON.parse(JSON.stringify(value));
const byId = (result) => new Map(result.metrics.map((metric) => [metric.id, metric]));

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortValue(value[key]);
    return out;
  }
  return value;
}

function canonical(value) {
  return JSON.stringify(sortValue(value));
}

function usage(overrides = {}) {
  return {
    input: 10,
    output: 5,
    cacheRead: 2,
    cacheWrite: 1,
    reasoning: 3,
    totalTokens: 18,
    costTotal: 0.01,
    totalFromProvider: false,
    ...overrides,
  };
}

function assistant(id, timestamp, durationMs, extra = {}) {
  return {
    id,
    kind: "pi.assistant",
    timestamp,
    durationMs,
    stopReason: "stop",
    usage: usage(),
    toolCalls: [],
    error: false,
    ...extra,
  };
}

function makeInput(threads, overrides = {}) {
  return {
    formatVersion: 1,
    source: {
      kind: "synthetic-fixture",
      inputFormatVersion: "pi-roam-1.12.0",
      storeSchemaVersion: "unknown",
      completeness: "complete",
      inputSha256: null,
    },
    status: "ok",
    issues: [],
    bounds: { maxThreads: 16, maxEntriesPerThread: 500, maxTasksPerThread: 64 },
    threads,
    ...overrides,
  };
}

function thread(id, entries, extra = {}) {
  return {
    id,
    role: "main",
    parentId: null,
    present: true,
    completeness: "complete",
    truncation: {
      entries: false,
      entriesFields: false,
      unknownKind: false,
      tasks: false,
      ledger: false,
    },
    entries,
    tasks: [],
    ledger: null,
    ...extra,
  };
}

function inputEntry(id, timestamp) {
  return { id, kind: "pi.harness.input", timestamp, durationMs: null };
}

function assertFactShape(result) {
  const states = new Set([
    "observed",
    "partial",
    "not-observed",
    "unavailable",
    "unknown",
    "not-applicable",
    "unsupported",
  ]);
  const bases = new Set(["exact", "derived", "heuristic", "judgment"]);
  for (let index = 0; index < result.metrics.length; index += 1) {
    const fact = result.metrics[index];
    assert.ok(states.has(fact.state), `${fact.id} state ${fact.state}`);
    assert.ok(bases.has(fact.basis), `${fact.id} basis ${fact.basis}`);
    assert.match(fact.method, /^[a-z0-9][a-z0-9-]{0,63}$/u, `${fact.id} method`);
    assert.match(fact.metric, /^[a-zA-Z][a-zA-Z0-9.]{0,63}$/u, `${fact.id} metric`);
    assert.match(fact.id, /^\S{1,200}$/u, `${fact.id} id`);
    assert.match(fact.address.field, /^[A-Za-z][A-Za-z0-9_.\[\]]{0,127}$/u, `${fact.id} field`);
    assert.match(fact.address.sourceId, /^\S{1,128}$/u, `${fact.id} sourceId`);
    assert.equal(fact.address.sourceKind, "audit-document");
    assert.ok(fact.id.startsWith(`${fact.scope.type === "thread" ? `thread:${fact.scope.threadId}` : fact.scope.type === "phase" ? `phase:${fact.scope.threadId}:${fact.scope.phaseId}` : "total"}:${fact.metric}`));
    if (
      ["unknown", "not-observed", "not-applicable", "unsupported", "unavailable"].includes(
        fact.state,
      )
    ) {
      assert.equal(fact.value, null, `${fact.id} must not turn missing into a value`);
    }
    if (index > 0) {
      assert.ok(result.metrics[index - 1].id < fact.id, "metrics sorted by id");
    }
  }
}

test("narrow fixture: task and follow-up phases, exact metrics, deterministic output", () => {
  const before = canonical(narrow);
  const result = computeMetrics(narrow);
  assert.equal(canonical(narrow), before, "input is not mutated");
  assert.equal(result.status, "ok");
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.bounds, {
    maxThreads: 4,
    maxEntriesPerThread: 100,
    maxTasksPerThread: 10,
    maxPhasesPerThread: MAX_PHASES_PER_THREAD,
  });
  assert.deepEqual(result.threads.map((item) => item.id), ["1"]);
  assert.deepEqual(result.threads[0].phases, [
    {
      id: "phase-1",
      sequence: 1,
      inputEntryId: "1",
      startEntryId: "1",
      endEntryId: "2",
      endStatus: "final-stop",
      startTimestamp: 1000,
      endTimestamp: 1200,
      durationMs: 200,
      completeness: "complete",
      method: PHASE_METHOD,
      basis: "derived",
    },
    {
      id: "phase-2",
      sequence: 2,
      inputEntryId: "3",
      startEntryId: "3",
      endEntryId: "4",
      endStatus: "final-stop",
      startTimestamp: 2000,
      endTimestamp: 2150,
      durationMs: 150,
      completeness: "complete",
      method: PHASE_METHOD,
      basis: "derived",
    },
  ]);
  assertFactShape(result);

  const facts = byId(result);
  assert.equal(facts.get("thread:1:entries.total").value, 4);
  assert.deepEqual(facts.get("thread:1:entries.total").coverage, { observed: 4, total: 4 });
  assert.equal(facts.get("thread:1:entries.harnessInput").value, 2);
  assert.equal(facts.get("thread:1:entries.assistant").value, 2);
  assert.equal(facts.get("thread:1:tokens.input").value, 14);
  assert.equal(facts.get("thread:1:tokens.output").value, 7);
  assert.equal(facts.get("thread:1:tokens.cacheRead").value, 2);
  assert.equal(facts.get("thread:1:tokens.cacheWrite").value, 1);
  assert.equal(facts.get("thread:1:tokens.reasoning").value, 4);
  assert.equal(facts.get("thread:1:tokens.totalTokens").value, 24);
  assert.equal(facts.get("thread:1:tokens.totalFormulaMismatchCount").value, 0);
  assert.equal(facts.get("thread:1:tokens.totalFormulaMismatchCount").state, "observed");
  assert.ok(Math.abs(facts.get("thread:1:cost.total").value - 0.012) < 1e-12);
  assert.equal(facts.get("thread:1:cost.providerReportedCount").value, 1);
  assert.equal(facts.get("thread:1:cost.catalogEstimateCount").value, 1);
  assert.equal(facts.get("thread:1:cost.provenanceUnknownCount").value, 0);
  assert.equal(facts.get("thread:1:cost.missingCount").value, 0);
  assert.equal(facts.get("thread:1:cost.provenance").value, "mixed");
  assert.equal(facts.get("thread:1:cost.provenance").state, "observed");
  assert.equal(facts.get("thread:1:cost.payment").state, "unknown");
  assert.equal(facts.get("thread:1:cost.payment").value, null);

  // Time is the interval union, never double-counted.
  assert.equal(facts.get("thread:1:time.wallMs").value, 1150);
  assert.equal(facts.get("thread:1:time.activeMs").value, 150);
  assert.equal(facts.get("thread:1:time.waitMs").value, 1000);
  assert.equal(facts.get("thread:1:time.activeMs").basis, "derived");
  assert.equal(facts.get("phase:1:phase-1:time.wallMs").value, 200);
  assert.equal(facts.get("phase:1:phase-1:time.activeMs").value, 100);
  assert.equal(facts.get("phase:1:phase-1:time.waitMs").value, 100);
  assert.equal(facts.get("phase:1:phase-2:time.wallMs").value, 150);
  assert.equal(facts.get("phase:1:phase-2:time.activeMs").value, 50);
  assert.equal(facts.get("phase:1:phase-2:time.waitMs").value, 100);

  // Phase-scoped metrics are distinct per input marker.
  assert.equal(facts.get("phase:1:phase-1:entries.total").value, 2);
  assert.equal(facts.get("phase:1:phase-2:entries.total").value, 2);
  assert.equal(facts.get("phase:1:phase-1:tokens.input").value, 10);
  assert.equal(facts.get("phase:1:phase-2:tokens.input").value, 4);
  assert.equal(facts.get("phase:1:phase-1:cost.provenance").value, "catalog-estimate");
  assert.equal(facts.get("phase:1:phase-2:cost.provenance").value, "provider");
  assert.equal(facts.get("phase:1:phase-2:tasks.total"), undefined);
  assert.equal(facts.get("phase:1:phase-2:ledger.present"), undefined);

  // Overall totals match the thread and exclude ledger metrics.
  assert.equal(facts.get("total:entries.total").value, 4);
  assert.equal(facts.get("total:tokens.input").value, 14);
  assert.equal(facts.get("total:time.wallMs").value, 1150);
  assert.equal(facts.get("total:time.activeMs").value, 150);
  assert.equal(facts.get("total:time.waitMs").value, 1000);
  assert.equal(facts.get("total:ledger.present"), undefined);

  // Ledger absence is explicit, never zero.
  for (const metric of [
    "ledger.present",
    "ledger.modelUsages.count",
    "ledger.toolUsages.count",
    "ledger.models.totalTokens",
    "ledger.tools.totalTokens",
  ]) {
    const fact = facts.get(`thread:1:${metric}`);
    assert.equal(fact.state, "not-observed", metric);
    assert.equal(fact.value, null, metric);
    assert.equal(fact.coverage, null, metric);
  }

  // Task defaults and task flag counts.
  assert.equal(facts.get("thread:1:tasks.total").value, 0);
  assert.deepEqual(facts.get("thread:1:tasks.byStatus").value, {});
  assert.equal(facts.get("thread:1:tasks.abortRequestedCount").value, 0);
  assert.equal(facts.get("thread:1:tasks.abortRequestedUnknownCount").value, 0);
  assert.equal(facts.get("thread:1:tasks.backgroundCount").value, 0);
  assert.equal(facts.get("thread:1:tasks.backgroundUnknownCount").value, 0);

  // Addresses carry source/thread/phase/entry/field.
  const threadFact = facts.get("thread:1:tokens.input");
  assert.deepEqual(threadFact.address, {
    sourceKind: "audit-document",
    sourceId: "1",
    threadId: "1",
    phaseId: null,
    entryId: null,
    field: "entries[].usage.input",
  });
  const phaseFact = facts.get("phase:1:phase-2:tokens.input");
  assert.deepEqual(phaseFact.address, {
    sourceKind: "audit-document",
    sourceId: "1/phase-2",
    threadId: "1",
    phaseId: "phase-2",
    entryId: null,
    field: "entries[].usage.input",
  });
  const totalFact = facts.get("total:tokens.input");
  assert.deepEqual(totalFact.address, {
    sourceKind: "audit-document",
    sourceId: "total",
    threadId: null,
    phaseId: null,
    entryId: null,
    field: "entries[].usage.input",
  });

  const again = computeMetrics(narrow);
  assert.equal(canonical(result), canonical(again));
});

test("published A/B boundary control: second input start, first final stop end, follow-up excluded", () => {
  const entries = [
    inputEntry("a1", 0),
    assistant("a2", 10, 10, {
      usage: usage({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 2, costTotal: 0.001 }),
    }),
    inputEntry("a3", 100),
    assistant("a4", 110, 40, {
      stopReason: "toolUse",
      toolCalls: [{ id: "call-1", name: "bash" }],
      usage: usage(),
    }),
    {
      id: "a5",
      kind: "pi.tool-result",
      timestamp: 160,
      durationMs: 10,
      toolCallId: "call-1",
      toolName: "bash",
      isError: false,
      nested: null,
    },
    assistant("a6", 170, 50, {
      usage: usage({
        input: 20,
        output: 10,
        cacheRead: 4,
        cacheWrite: 2,
        reasoning: 2,
        totalTokens: 36,
        costTotal: 0.02,
        totalFromProvider: true,
      }),
    }),
    inputEntry("a7", 1000),
    assistant("a8", 1010, 20, {
      usage: usage({
        input: 100,
        output: 50,
        cacheRead: 10,
        cacheWrite: 0,
        reasoning: 5,
        totalTokens: 160,
        costTotal: 0.1,
      }),
    }),
  ];
  const result = computeMetrics(makeInput([thread("ab", entries)]));
  assert.equal(result.status, "ok");
  const phases = result.threads[0].phases;
  assert.equal(phases.length, 3);
  assert.deepEqual(
    phases.map((phase) => [phase.id, phase.inputEntryId, phase.endEntryId, phase.startTimestamp, phase.endTimestamp, phase.durationMs]),
    [
      ["phase-1", "a1", "a2", 0, 20, 20],
      ["phase-2", "a3", "a6", 100, 220, 120],
      ["phase-3", "a7", "a8", 1000, 1030, 30],
    ],
  );

  const facts = byId(result);
  // Phase 2 is the published task interval; follow-up a7/a8 is excluded.
  assert.equal(facts.get("phase:ab:phase-2:entries.total").value, 4);
  assert.equal(facts.get("phase:ab:phase-2:entries.assistant").value, 2);
  assert.equal(facts.get("phase:ab:phase-2:entries.toolResult").value, 1);
  assert.equal(facts.get("phase:ab:phase-2:toolPairs.matched").value, 1);
  assert.equal(facts.get("phase:ab:phase-2:tokens.input").value, 30);
  assert.equal(facts.get("phase:ab:phase-2:tokens.output").value, 15);
  assert.equal(facts.get("phase:ab:phase-2:tokens.reasoning").value, 5);
  assert.equal(facts.get("phase:ab:phase-2:tokens.totalTokens").value, 54);
  assert.equal(facts.get("phase:ab:phase-2:tokens.totalFormulaMismatchCount").value, 0);
  assert.ok(Math.abs(facts.get("phase:ab:phase-2:cost.total").value - 0.03) < 1e-12);
  assert.equal(facts.get("phase:ab:phase-2:cost.provenance").value, "mixed");
  assert.equal(facts.get("phase:ab:phase-2:cost.payment").state, "unknown");

  // Time for phase 2: wall 120ms; active 40 + 10 + 50 = 100ms; wait 20ms.
  assert.equal(facts.get("phase:ab:phase-2:time.wallMs").value, 120);
  assert.equal(facts.get("phase:ab:phase-2:time.activeMs").value, 100);
  assert.equal(facts.get("phase:ab:phase-2:time.waitMs").value, 20);
  assert.equal(facts.get("phase:ab:phase-3:entries.total").value, 2);
  assert.equal(facts.get("phase:ab:phase-3:tokens.input").value, 100);
  assert.equal(facts.get("phase:ab:phase-3:time.wallMs").value, 30);
  assert.equal(facts.get("phase:ab:phase-3:time.activeMs").value, 20);
  assert.equal(facts.get("phase:ab:phase-3:time.waitMs").value, 10);

  // Whole thread still contains everything, including the follow-up.
  assert.equal(facts.get("thread:ab:entries.total").value, 8);
  assert.equal(facts.get("thread:ab:tokens.input").value, 131);
  assert.equal(facts.get("thread:ab:time.wallMs").value, 1030);
  assert.equal(facts.get("thread:ab:time.activeMs").value, 130);
  assert.equal(facts.get("thread:ab:time.waitMs").value, 900);
  assert.equal(facts.get("total:time.wallMs").value, 1030);
});

test("error placeholders and missing usage are never measured zeros", () => {
  const entries = [
    inputEntry("u1", 0),
    assistant("e1", 10, 5, {
      stopReason: "error",
      error: true,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: null,
        totalTokens: 0,
        costTotal: 0,
        totalFromProvider: null,
      },
    }),
    assistant("e2", 20, 5, {
      usage: {
        input: null,
        output: null,
        cacheRead: null,
        cacheWrite: null,
        reasoning: null,
        totalTokens: null,
        costTotal: null,
        totalFromProvider: null,
      },
    }),
    assistant("e3", 30, 5, {
      usage: usage({ totalTokens: 17 }),
    }),
  ];
  const result = computeMetrics(makeInput([thread("err", entries)]));
  const facts = byId(result);
  assert.equal(facts.get("thread:err:usage.presentCount").value, 1);
  assert.equal(facts.get("thread:err:usage.missingCount").value, 1);
  assert.equal(facts.get("thread:err:usage.placeholderCount").value, 1);
  assert.equal(facts.get("thread:err:usage.placeholderCount").basis, "derived");
  assert.equal(facts.get("thread:err:tokens.input").state, "partial");
  assert.equal(facts.get("thread:err:tokens.input").value, 10);
  assert.deepEqual(facts.get("thread:err:tokens.input").coverage, { observed: 1, total: 3 });
  assert.equal(facts.get("thread:err:tokens.output").value, 5);
  assert.equal(facts.get("thread:err:tokens.cacheRead").value, 2);
  assert.equal(facts.get("thread:err:tokens.cacheWrite").value, 1);
  assert.equal(facts.get("thread:err:tokens.reasoning").value, 3);
  assert.equal(facts.get("thread:err:tokens.totalTokens").value, 17);
  // reasoning is a subset of output and is not added into output or total formula again.
  assert.equal(facts.get("thread:err:tokens.totalFormulaMismatchCount").value, 1);
  assert.equal(facts.get("thread:err:tokens.totalFormulaMismatchCount").state, "partial");
  assert.equal(facts.get("thread:err:cost.total").state, "partial");
  assert.ok(Math.abs(facts.get("thread:err:cost.total").value - 0.01) < 1e-12);
  assert.equal(facts.get("thread:err:cost.providerReportedCount").value, 0);
  assert.equal(facts.get("thread:err:cost.catalogEstimateCount").value, 1);
  assert.equal(facts.get("thread:err:cost.missingCount").value, 2);
  assert.equal(facts.get("thread:err:cost.provenance").value, "catalog-estimate");
  assert.equal(facts.get("thread:err:cost.provenance").state, "partial");
  assert.equal(facts.get("thread:err:cost.payment").state, "unknown");
  assert.equal(facts.get("thread:err:cost.payment").value, null);
});

test("usage with all-null fields is missing, not measured zero", () => {
  const entries = [
    inputEntry("u1", 0),
    assistant("m1", 10, 10, {
      usage: {
        input: null,
        output: null,
        cacheRead: null,
        cacheWrite: null,
        reasoning: null,
        totalTokens: null,
        costTotal: null,
        totalFromProvider: null,
      },
    }),
  ];
  const result = computeMetrics(makeInput([thread("miss", entries)]));
  const facts = byId(result);
  assert.equal(facts.get("thread:miss:usage.presentCount").value, 0);
  assert.equal(facts.get("thread:miss:usage.missingCount").value, 1);
  assert.equal(facts.get("thread:miss:tokens.input").state, "unknown");
  assert.equal(facts.get("thread:miss:tokens.input").value, null);
  assert.equal(facts.get("thread:miss:cost.total").state, "unknown");
  assert.equal(facts.get("thread:miss:cost.total").value, null);
  assert.equal(facts.get("thread:miss:cost.provenance").state, "unknown");
  assert.equal(facts.get("thread:miss:cost.provenance").value, null);
});

test("exact multiset tool pairs, nested counts, error flags and parallel interval union", () => {
  const entries = [
    inputEntry("u1", 0),
    assistant("a1", 100, 50, {
      stopReason: "toolUse",
      toolCalls: [
        { id: "a", name: "bash" },
        { id: "a", name: "bash" },
        { id: "b", name: "read" },
      ],
    }),
    {
      id: "t1",
      kind: "pi.tool-result",
      timestamp: 200,
      durationMs: 50,
      toolCallId: "a",
      toolName: "bash",
      isError: false,
      nested: { present: true, complete: false, count: 3 },
    },
    {
      id: "t2",
      kind: "pi.tool-result",
      timestamp: 220,
      durationMs: 70,
      toolCallId: "a",
      toolName: "bash",
      isError: false,
      nested: null,
    },
    {
      id: "t3",
      kind: "pi.tool-result",
      timestamp: 300,
      durationMs: 10,
      toolCallId: null,
      toolName: "bash",
      isError: null,
      nested: { present: true, complete: true, count: 2 },
    },
    {
      id: "t4",
      kind: "pi.tool-result",
      timestamp: 320,
      durationMs: 10,
      toolCallId: "c",
      toolName: "bash",
      isError: true,
      nested: null,
    },
  ];
  const result = computeMetrics(makeInput([thread("tools", entries)]));
  const facts = byId(result);
  assert.equal(facts.get("thread:tools:toolCalls.total").value, 3);
  assert.equal(facts.get("thread:tools:toolResults.total").value, 4);
  assert.equal(facts.get("thread:tools:toolPairs.matched").value, 2);
  assert.equal(facts.get("thread:tools:toolPairs.unmatchedCalls").value, 1);
  assert.equal(facts.get("thread:tools:toolPairs.orphanResults").value, 1);
  assert.equal(facts.get("thread:tools:toolPairs.matched").basis, "exact");
  assert.equal(facts.get("thread:tools:toolResults.errorCount").value, 1);
  assert.equal(facts.get("thread:tools:toolResults.errorUnknownCount").value, 1);
  assert.equal(facts.get("thread:tools:nested.callCount").value, 5);
  assert.equal(facts.get("thread:tools:nested.incompleteCount").value, 1);

  // Parallel overlapping tool intervals are unioned, not summed.
  assert.equal(facts.get("thread:tools:time.wallMs").value, 320);
  assert.equal(facts.get("thread:tools:time.activeMs").value, 140);
  assert.equal(facts.get("thread:tools:time.waitMs").value, 180);
});

test("partial thread, tasks/flags, ledger separate from entries", () => {
  const entries = [
    inputEntry("p1", 1000),
    assistant("p2", 1100, 100),
  ];
  const tasks = [
    { id: "t1", status: "terminal", startedAt: 900, endedAt: 950, abortRequested: true, background: true },
    { id: "t2", status: "running", startedAt: 960, endedAt: null, abortRequested: null, background: null },
  ];
  const ledger = {
    present: true,
    timeKnown: false,
    comparableToEntries: false,
    modelUsages: [usage({ input: 500, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 600, costTotal: 1 })],
    toolUsages: [],
  };
  const result = computeMetrics(
    makeInput(
      [
        thread("p", entries, {
          completeness: "partial",
          truncation: {
            entries: true,
            entriesFields: false,
            unknownKind: false,
            tasks: false,
            ledger: false,
          },
          tasks,
          ledger,
        }),
      ],
      { status: "partial", issues: [{ code: "ENTRIES_TRUNCATED" }] },
    ),
  );
  assert.equal(result.status, "partial");
  assert.deepEqual(result.issues, [{ code: "ENTRIES_TRUNCATED" }]);
  const facts = byId(result);
  assert.equal(facts.get("thread:p:entries.total").state, "partial");
  assert.equal(facts.get("thread:p:entries.total").value, 2);
  assert.deepEqual(facts.get("thread:p:entries.total").coverage, { observed: 2, total: null });
  assert.equal(facts.get("thread:p:tokens.input").state, "partial");
  assert.equal(facts.get("thread:p:tokens.input").value, 10);
  assert.equal(facts.get("phase:p:phase-1:tokens.input").state, "partial");
  assert.equal(facts.get("phase:p:phase-1:tokens.input").value, 10);
  assert.equal(facts.get("thread:p:time.wallMs").state, "partial");
  assert.equal(facts.get("thread:p:time.wallMs").value, 200);
  assert.deepEqual(facts.get("thread:p:time.wallMs").coverage, { observed: 2, total: null });
  assert.equal(facts.get("thread:p:time.activeMs").value, 100);
  assert.equal(facts.get("thread:p:time.waitMs").value, 100);
  assert.equal(facts.get("phase:p:phase-1:time.wallMs").state, "partial");
  assert.equal(facts.get("phase:p:phase-1:time.wallMs").value, 200);
  assert.deepEqual(facts.get("phase:p:phase-1:time.wallMs").coverage, { observed: 2, total: null });

  assert.equal(facts.get("thread:p:tasks.total").value, 2);
  assert.equal(facts.get("thread:p:tasks.total").state, "observed");
  assert.equal(facts.get("thread:p:tasks.byStatus").state, "observed");
  assert.deepEqual(facts.get("thread:p:tasks.byStatus").value, { running: 1, terminal: 1 });
  assert.equal(facts.get("thread:p:tasks.abortRequestedCount").value, 1);
  assert.equal(facts.get("thread:p:tasks.abortRequestedUnknownCount").value, 1);
  assert.equal(facts.get("thread:p:tasks.backgroundCount").value, 1);
  assert.equal(facts.get("thread:p:tasks.backgroundUnknownCount").value, 1);
  assert.equal(facts.get("total:tasks.abortRequestedCount").value, 1);

  // Ledger stays separate: entry tokens do not include 500/600 ledger tokens.
  assert.equal(facts.get("thread:p:ledger.present").state, "observed");
  assert.equal(facts.get("thread:p:ledger.present").value, true);
  assert.equal(facts.get("thread:p:ledger.modelUsages.count").value, 1);
  assert.equal(facts.get("thread:p:ledger.toolUsages.count").value, 0);
  assert.equal(facts.get("thread:p:ledger.models.totalTokens").value, 600);
  assert.equal(facts.get("thread:p:ledger.tools.totalTokens").state, "not-applicable");
  assert.equal(facts.get("thread:p:ledger.tools.totalTokens").value, null);
  assert.equal(facts.get("total:ledger.present"), undefined);
  assert.equal(facts.get("phase:p:phase-1:ledger.present"), undefined);
  assert.equal(facts.get("total:tokens.input").value, 10);
});

test("missing allowlisted thread: unknown/null metrics and no phases", () => {
  const result = computeMetrics(
    makeInput(
      [
        {
          id: "missing",
          role: "unknown",
          parentId: null,
          present: false,
          completeness: "unknown",
          entries: [],
          tasks: [],
          ledger: null,
        },
      ],
      { status: "partial", issues: [{ code: "ALLOWED_THREAD_NOT_FOUND" }] },
    ),
  );
  assert.equal(result.status, "partial");
  assert.deepEqual(result.issues, [{ code: "ALLOWED_THREAD_NOT_FOUND" }]);
  assert.deepEqual(result.threads, [{ id: "missing", phases: [], inputPhases: [] }]);
  const facts = byId(result);
  for (const metric of [
    "thread:missing:entries.total",
    "thread:missing:tokens.input",
    "thread:missing:cost.total",
    "thread:missing:time.wallMs",
    "total:entries.total",
    "total:tokens.input",
    "total:time.wallMs",
  ]) {
    const fact = facts.get(metric);
    assert.equal(fact.state, "unknown", metric);
    assert.equal(fact.value, null, metric);
  }
  assert.equal(facts.get("thread:missing:ledger.present").state, "not-observed");
  assert.equal(facts.get("thread:missing:ledger.present").value, null);
  assert.equal(facts.get("thread:missing:cost.payment").state, "unknown");
  assert.equal(facts.get("thread:missing:cost.payment").value, null);
  assertFactShape(result);
});

test("unsupported input returns explicit unsupported with no invented metrics", () => {
  const result = computeMetrics(
    makeInput(
      [
        {
          id: "1",
          role: "main",
          parentId: null,
          present: false,
          completeness: "unknown",
          entries: [],
          tasks: [],
          ledger: null,
        },
      ],
      { status: "unsupported", issues: [{ code: "UNSUPPORTED_STORE_SCHEMA" }] },
    ),
  );
  assert.equal(result.status, "unsupported");
  assert.deepEqual(result.issues, [{ code: "UNSUPPORTED_STORE_SCHEMA" }]);
  assert.deepEqual(result.threads, [{ id: "1", phases: [], inputPhases: [] }]);
  assert.deepEqual(result.metrics, []);
  assert.equal(result.bounds.maxPhasesPerThread, MAX_PHASES_PER_THREAD);
});

test("phase boundaries: missing timestamp/duration and ambiguity are explicit, never invented", () => {
  const missingBoth = makeInput([
    thread("p1", [
      { id: "h1", kind: "pi.harness.input", timestamp: null, durationMs: null },
      assistant("b1", 100, null),
    ]),
  ]);
  const r1 = computeMetrics(missingBoth);
  assert.deepEqual(r1.threads[0].phases[0], {
    id: "phase-1",
    sequence: 1,
    inputEntryId: "h1",
    startEntryId: "h1",
    endEntryId: "b1",
    endStatus: "final-stop",
    startTimestamp: null,
    endTimestamp: null,
    durationMs: null,
    completeness: "unknown",
    method: PHASE_METHOD,
    basis: "derived",
  });
  const f1 = byId(r1);
  assert.equal(f1.get("phase:p1:phase-1:time.wallMs").state, "unknown");
  assert.equal(f1.get("phase:p1:phase-1:time.wallMs").value, null);
  assert.equal(f1.get("phase:p1:phase-1:time.waitMs").state, "unknown");
  assert.equal(f1.get("phase:p1:phase-1:time.waitMs").value, null);

  const missingDuration = makeInput([
    thread("p2", [
      inputEntry("i1", 0),
      assistant("b0", 10, 10),
      inputEntry("i2", 100),
      assistant("b2", 110, null),
    ]),
  ]);
  const r2 = computeMetrics(missingDuration);
  const phase2 = r2.threads[0].phases[1];
  assert.equal(phase2.endEntryId, "b2");
  assert.equal(phase2.endStatus, "final-stop");
  assert.equal(phase2.startTimestamp, 100);
  assert.equal(phase2.endTimestamp, null);
  assert.equal(phase2.durationMs, null);
  assert.equal(phase2.completeness, "partial");
  const f2 = byId(r2);
  assert.equal(f2.get("phase:p2:phase-2:time.wallMs").state, "partial");
  assert.equal(f2.get("phase:p2:phase-2:time.wallMs").value, null);
  assert.equal(f2.get("phase:p2:phase-2:time.wallMs").coverage.observed, 1);

  const ambiguous = makeInput([
    thread("p3", [inputEntry("i1", 100), assistant("b1", 50, 10)]),
  ]);
  const r3 = computeMetrics(ambiguous);
  const phase = r3.threads[0].phases[0];
  assert.equal(phase.endTimestamp, null);
  assert.equal(phase.durationMs, null);
  assert.equal(phase.completeness, "partial");
  const f3 = byId(r3);
  assert.equal(f3.get("phase:p3:phase-1:time.wallMs").value, null);
});

test("unterminated and interrupted phases keep range metrics and mark boundaries", () => {
  const result = computeMetrics(
    makeInput([
      thread("u", [
        inputEntry("i1", 0),
        assistant("b1", 10, 5),
        inputEntry("i2", 100),
        assistant("b2", 110, 10, { stopReason: "toolUse" }),
        inputEntry("i3", 500),
        assistant("b3", 510, 20),
      ]),
    ]),
  );
  const phases = result.threads[0].phases;
  assert.equal(phases.length, 3);
  assert.equal(phases[1].endStatus, "no-final-stop-before-next-input");
  assert.equal(phases[1].endEntryId, null);
  assert.equal(phases[1].startTimestamp, 100);
  assert.equal(phases[1].endTimestamp, null);
  assert.equal(phases[1].durationMs, null);
  assert.equal(phases[1].completeness, "partial");
  assert.equal(phases[2].endStatus, "final-stop");
  assert.equal(phases[2].endEntryId, "b3");
  assert.equal(phases[2].durationMs, 30);

  const facts = byId(result);
  // Phase 2 range is i2..before i3, excluding i3/b3.
  assert.equal(facts.get("phase:u:phase-2:entries.total").value, 2);
  assert.equal(facts.get("phase:u:phase-2:entries.assistant").value, 1);
  assert.equal(facts.get("phase:u:phase-2:time.wallMs").state, "partial");
  assert.equal(facts.get("phase:u:phase-2:time.wallMs").value, 20);
  assert.equal(facts.get("phase:u:phase-2:time.activeMs").value, 10);
  assert.equal(facts.get("phase:u:phase-2:time.waitMs").value, 10);
  assert.deepEqual(facts.get("phase:u:phase-2:time.wallMs").coverage, {
    observed: 2,
    total: null,
  });
  assert.equal(facts.get("phase:u:phase-3:entries.total").value, 2);

  const unterminated = computeMetrics(
    makeInput([
      thread("tail", [inputEntry("i1", 0), assistant("b1", 10, 5), inputEntry("i2", 100)]),
    ]),
  );
  assert.equal(unterminated.threads[0].phases[1].endStatus, "unterminated");
  assert.equal(unterminated.threads[0].phases[1].completeness, "partial");
});

test("pi.user markers are used only when no pi.harness.input exists", () => {
  const userOnly = makeInput([
    thread("u", [
      { id: "u1", kind: "pi.user", timestamp: 0, durationMs: null },
      assistant("a1", 10, 10),
      { id: "u2", kind: "pi.user", timestamp: 100, durationMs: null },
      assistant("a2", 110, 10),
    ]),
  ]);
  const r = computeMetrics(userOnly);
  assert.equal(r.threads[0].phases.length, 2);
  assert.equal(r.threads[0].phases[0].inputEntryId, "u1");
  assert.equal(r.threads[0].phases[1].inputEntryId, "u2");
  assert.equal(r.threads[0].phases[1].durationMs, 20);

  const mixed = makeInput([
    thread("m", [
      { id: "u1", kind: "pi.user", timestamp: 0, durationMs: null },
      inputEntry("h1", 100),
      assistant("a1", 110, 10),
    ]),
  ]);
  const rm = computeMetrics(mixed);
  assert.equal(rm.threads[0].phases.length, 1);
  assert.equal(rm.threads[0].phases[0].inputEntryId, "h1");
});

test("more than 32 phase markers are truncated deterministically with an explicit issue", () => {
  const entries = [];
  for (let index = 0; index < 33; index += 1) {
    entries.push(inputEntry(`i${index + 1}`, index * 1000));
  }
  const result = computeMetrics(makeInput([thread("many", entries)]));
  assert.equal(result.threads[0].phases.length, 32);
  assert.equal(result.threads[0].phases[31].id, "phase-32");
  assert.equal(result.threads[0].phases[31].endStatus, "no-final-stop-before-next-input");
  assert.equal(result.status, "partial");
  assert.ok(result.issues.some((issue) => issue.code === "PHASES_TRUNCATED"));
  assert.equal(result.threads[0].phases.some((phase) => phase.id === "phase-33"), false);
  const facts = byId(result);
  assert.equal(facts.get("thread:many:entries.total").value, 33);
});

test("empty thread list is partial with an explicit issue, never empty success", () => {
  const result = computeMetrics(makeInput([]));
  assert.equal(result.status, "partial");
  assert.ok(result.issues.some((issue) => issue.code === "NO_THREADS_PRESENT"));
  assert.deepEqual(result.threads, []);
  const facts = byId(result);
  for (const metric of ["total:entries.total", "total:tokens.input", "total:time.wallMs"]) {
    assert.equal(facts.get(metric).state, "unknown", metric);
    assert.equal(facts.get(metric).value, null, metric);
  }
  assertFactShape(result);
});

test("tasks-only truncation on 150/80 tasks keeps entries, time and phases observed", () => {
  const makeTasks = (prefix, count) =>
    Array.from({ length: count }, (_, index) => ({
      id: `${prefix}-${index + 1}`,
      status: ["terminal", "completed", "running"][index % 3],
      startedAt: index,
      endedAt: index % 2 === 0 ? index + 1 : null,
      abortRequested: index % 5 === 0 ? true : index % 5 === 1 ? null : false,
      background: index % 4 === 0 ? true : null,
    }));
  const entriesMain = [inputEntry("m-i", 0), assistant("m-a", 10, 10)];
  const entriesFork = [inputEntry("f-i", 100), assistant("f-a", 110, 10)];
  const mainAll = makeTasks("m-t", 150);
  const forkAll = makeTasks("f-t", 80);

  // Sufficient limit: both task sets fully preserved and observed.
  const complete = computeMetrics(
    makeInput([
      thread("main", entriesMain, { tasks: mainAll }),
      thread("fork", entriesFork, { tasks: forkAll }),
    ]),
  );
  assert.equal(complete.status, "ok");
  assert.deepEqual(complete.issues, []);
  const cf = byId(complete);
  assert.equal(cf.get("thread:main:tasks.total").state, "observed");
  assert.equal(cf.get("thread:main:tasks.total").value, 150);
  assert.equal(cf.get("thread:fork:tasks.total").state, "observed");
  assert.equal(cf.get("thread:fork:tasks.total").value, 80);
  assert.equal(cf.get("total:tasks.total").state, "observed");
  assert.equal(cf.get("total:tasks.total").value, 230);
  assert.equal(cf.get("thread:main:time.wallMs").state, "observed");

  // Truncated tasks at 64: overall partial/tasks partial, independent domains stay observed.
  const cutTruncation = {
    entries: false,
    entriesFields: false,
    unknownKind: false,
    tasks: true,
    ledger: false,
  };
  const result = computeMetrics(
    makeInput(
      [
        thread("main", entriesMain, {
          completeness: "partial",
          truncation: cutTruncation,
          tasks: mainAll.slice(0, 64),
        }),
        thread("fork", entriesFork, {
          completeness: "partial",
          truncation: cutTruncation,
          tasks: forkAll.slice(0, 64),
        }),
      ],
      { status: "partial", issues: [{ code: "TASKS_TRUNCATED" }] },
    ),
  );
  assert.equal(result.status, "partial");
  assert.deepEqual(result.issues, [{ code: "TASKS_TRUNCATED" }]);
  for (const [id, endTimestamp] of [
    ["main", 20],
    ["fork", 120],
  ]) {
    const summary = result.threads.find((item) => item.id === id);
    assert.equal(summary.phases.length, 1);
    assert.equal(summary.phases[0].completeness, "complete", id);
    assert.equal(summary.phases[0].endStatus, "final-stop", id);
    assert.equal(summary.phases[0].endTimestamp, endTimestamp, id);
    assert.equal(summary.phases[0].durationMs, 20, id);
  }
  const facts = byId(result);
  for (const id of ["main", "fork"]) {
    assert.equal(facts.get(`thread:${id}:entries.total`).state, "observed", id);
    assert.equal(facts.get(`thread:${id}:tokens.input`).state, "observed", id);
    assert.equal(facts.get(`thread:${id}:tokens.totalTokens`).state, "observed", id);
    assert.equal(facts.get(`thread:${id}:cost.total`).state, "observed", id);
    assert.equal(facts.get(`thread:${id}:time.wallMs`).state, "observed", id);
    assert.equal(facts.get(`thread:${id}:time.wallMs`).value, 20, id);
    assert.equal(facts.get(`thread:${id}:time.activeMs`).value, 10, id);
    assert.equal(facts.get(`thread:${id}:time.waitMs`).value, 10, id);
    assert.equal(facts.get(`phase:${id}:phase-1:time.wallMs`).state, "observed", id);
    assert.equal(facts.get(`phase:${id}:phase-1:time.wallMs`).value, 20, id);
    assert.equal(facts.get(`thread:${id}:tasks.total`).state, "partial", id);
    assert.equal(facts.get(`thread:${id}:tasks.total`).value, 64, id);
  }
  assert.equal(result.threads.find((item) => item.id === "main").phases.length, 1);
  assert.equal(facts.get("thread:main:tokens.totalTokens").value, 18);
  assert.equal(facts.get("thread:fork:tokens.totalTokens").value, 18);
  assert.ok(Math.abs(facts.get("thread:main:cost.total").value - 0.01) < 1e-12);

  // Total scope: entry/time totals observed; task total partial.
  assert.equal(facts.get("total:entries.total").state, "observed");
  assert.equal(facts.get("total:entries.total").value, 4);
  assert.equal(facts.get("total:tokens.input").state, "observed");
  assert.equal(facts.get("total:tokens.input").value, 20);
  assert.equal(facts.get("total:time.wallMs").state, "observed");
  assert.equal(facts.get("total:time.wallMs").value, 120);
  assert.equal(facts.get("total:time.activeMs").value, 20);
  assert.equal(facts.get("total:time.waitMs").value, 100);
  assert.equal(facts.get("total:tasks.total").state, "partial");
  assert.equal(facts.get("total:tasks.total").value, 128);
});

test("entries truncation partials entries/time/tokens but leaves complete tasks observed", () => {
  const entries = [inputEntry("e1", 1000), assistant("e2", 1100, 100)];
  const tasks = [
    { id: "t1", status: "terminal", startedAt: 900, endedAt: 950, abortRequested: true, background: true },
    { id: "t2", status: "running", startedAt: 960, endedAt: null, abortRequested: null, background: null },
  ];
  const ledger = {
    present: true,
    timeKnown: false,
    comparableToEntries: false,
    modelUsages: [usage({ totalTokens: 600 })],
    toolUsages: [],
  };
  const result = computeMetrics(
    makeInput(
      [
        thread("cut", entries, {
          completeness: "partial",
          truncation: {
            entries: true,
            entriesFields: false,
            unknownKind: false,
            tasks: false,
            ledger: false,
          },
          tasks,
          ledger,
        }),
      ],
      { status: "partial", issues: [{ code: "ENTRIES_TRUNCATED" }] },
    ),
  );
  assert.equal(result.status, "partial");
  const facts = byId(result);
  assert.equal(facts.get("thread:cut:entries.total").state, "partial");
  assert.equal(facts.get("thread:cut:entries.total").value, 2);
  assert.equal(facts.get("thread:cut:tokens.input").state, "partial");
  assert.equal(facts.get("thread:cut:tokens.input").value, 10);
  assert.equal(facts.get("thread:cut:cost.total").state, "partial");
  assert.equal(facts.get("thread:cut:time.wallMs").state, "partial");
  assert.equal(facts.get("thread:cut:time.wallMs").value, 200);
  assert.deepEqual(facts.get("thread:cut:time.wallMs").coverage, {
    observed: 2,
    total: null,
  });
  assert.equal(facts.get("thread:cut:time.activeMs").value, 100);
  assert.equal(facts.get("thread:cut:time.waitMs").value, 100);
  assert.equal(facts.get("phase:cut:phase-1:completeness"), undefined);
  assert.equal(result.threads[0].phases[0].completeness, "partial");
  assert.equal(facts.get("phase:cut:phase-1:time.wallMs").state, "partial");
  assert.equal(facts.get("phase:cut:phase-1:time.wallMs").value, 200);

  assert.equal(facts.get("thread:cut:tasks.total").state, "observed");
  assert.equal(facts.get("thread:cut:tasks.total").value, 2);
  assert.equal(facts.get("thread:cut:ledger.present").state, "observed");
  assert.equal(facts.get("thread:cut:ledger.present").value, true);
  assert.equal(facts.get("total:entries.total").state, "partial");
  assert.equal(facts.get("total:time.wallMs").state, "partial");
  assert.equal(facts.get("total:tasks.total").state, "observed");
});

test("cost provenance counts true, false and null separately; all-null stays unknown", () => {
  const mixed = computeMetrics(
    makeInput([
      thread("prov", [
        inputEntry("p0", 0),
        assistant("p1", 10, 5, { usage: usage({ totalFromProvider: true, costTotal: 0.1 }) }),
        assistant("p2", 20, 5, { usage: usage({ totalFromProvider: false, costTotal: 0.2 }) }),
        assistant("p3", 30, 5, { usage: usage({ totalFromProvider: null, costTotal: 0.3 }) }),
      ]),
    ]),
  );
  const mixedFacts = byId(mixed);
  assert.equal(mixedFacts.get("thread:prov:cost.providerReportedCount").value, 1);
  assert.equal(mixedFacts.get("thread:prov:cost.catalogEstimateCount").value, 1);
  assert.equal(mixedFacts.get("thread:prov:cost.provenanceUnknownCount").value, 1);
  assert.equal(mixedFacts.get("thread:prov:cost.missingCount").value, 0);
  assert.ok(Math.abs(mixedFacts.get("thread:prov:cost.total").value - 0.6) < 1e-12);
  assert.equal(mixedFacts.get("thread:prov:cost.total").state, "observed");
  assert.equal(mixedFacts.get("thread:prov:cost.provenance").value, "mixed");
  assert.equal(mixedFacts.get("thread:prov:cost.provenance").state, "partial");
  assert.deepEqual(mixedFacts.get("thread:prov:cost.provenance").coverage, {
    observed: 3,
    total: 3,
  });
  assert.equal(mixedFacts.get("thread:prov:cost.payment").state, "unknown");
  assert.equal(mixedFacts.get("thread:prov:cost.payment").value, null);

  const allNull = computeMetrics(
    makeInput([
      thread("nullprov", [
        inputEntry("n0", 0),
        assistant("n1", 10, 5, { usage: usage({ totalFromProvider: null, costTotal: 0.3 }) }),
      ]),
    ]),
  );
  const nullFacts = byId(allNull);
  assert.equal(nullFacts.get("thread:nullprov:cost.providerReportedCount").value, 0);
  assert.equal(nullFacts.get("thread:nullprov:cost.catalogEstimateCount").value, 0);
  assert.equal(nullFacts.get("thread:nullprov:cost.provenanceUnknownCount").value, 1);
  assert.equal(nullFacts.get("thread:nullprov:cost.missingCount").value, 0);
  assert.equal(nullFacts.get("thread:nullprov:cost.total").state, "observed");
  assert.ok(Math.abs(nullFacts.get("thread:nullprov:cost.total").value - 0.3) < 1e-12);
  assert.equal(nullFacts.get("thread:nullprov:cost.provenance").state, "unknown");
  assert.equal(nullFacts.get("thread:nullprov:cost.provenance").value, null);
  assert.deepEqual(nullFacts.get("thread:nullprov:cost.provenance").coverage, {
    observed: 1,
    total: 1,
  });

  const allTrue = computeMetrics(
    makeInput([
      thread("trueprov", [
        inputEntry("t0", 0),
        assistant("t1", 10, 5, { usage: usage({ totalFromProvider: true, costTotal: 0.4 }) }),
      ]),
      thread("falseprov", [
        inputEntry("f0", 0),
        assistant("f1", 10, 5, { usage: usage({ totalFromProvider: false, costTotal: 0.5 }) }),
      ]),
    ]),
  );
  const tf = byId(allTrue);
  assert.equal(tf.get("thread:trueprov:cost.provenance").value, "provider");
  assert.equal(tf.get("thread:trueprov:cost.provenance").state, "observed");
  assert.equal(tf.get("thread:trueprov:cost.providerReportedCount").value, 1);
  assert.equal(tf.get("thread:trueprov:cost.catalogEstimateCount").value, 0);
  assert.equal(tf.get("thread:trueprov:cost.provenanceUnknownCount").value, 0);
  assert.equal(tf.get("thread:falseprov:cost.provenance").value, "catalog-estimate");
  assert.equal(tf.get("thread:falseprov:cost.provenance").state, "observed");
  assert.equal(tf.get("thread:falseprov:cost.catalogEstimateCount").value, 1);
  assert.equal(tf.get("thread:falseprov:cost.providerReportedCount").value, 0);
  assert.equal(tf.get("thread:falseprov:cost.provenanceUnknownCount").value, 0);
});

test("tokens.totalFormulaMismatchCount with no assistants is not-applicable", () => {
  const result = computeMetrics(makeInput([thread("empty-assistants", [])]));
  const facts = byId(result);
  const mismatch = facts.get("thread:empty-assistants:tokens.totalFormulaMismatchCount");
  assert.equal(mismatch.state, "not-applicable");
  assert.equal(mismatch.value, null);
  assert.deepEqual(mismatch.coverage, { observed: 0, total: 0 });
  assert.equal(facts.get("thread:empty-assistants:tokens.input").state, "not-applicable");
  assert.deepEqual(facts.get("thread:empty-assistants:tokens.input").coverage, {
    observed: 0,
    total: 0,
  });
  assert.equal(facts.get("total:tokens.totalFormulaMismatchCount").state, "not-applicable");
  assert.equal(facts.get("total:tokens.totalFormulaMismatchCount").value, null);
});

test("ledger truncation partials only ledger facts; entriesFields and unknownKind partial entries only", () => {
  const ledger = {
    present: true,
    timeKnown: false,
    comparableToEntries: false,
    modelUsages: [usage({ totalTokens: 600 })],
    toolUsages: [],
  };
  const ledgerTruncated = computeMetrics(
    makeInput(
      [
        thread("led", [inputEntry("l1", 0), assistant("l2", 10, 10)], {
          completeness: "partial",
          truncation: {
            entries: false,
            entriesFields: false,
            unknownKind: false,
            tasks: false,
            ledger: true,
          },
          ledger,
        }),
      ],
      { status: "partial", issues: [{ code: "LEDGER_TRUNCATED" }] },
    ),
  );
  const lf = byId(ledgerTruncated);
  assert.equal(lf.get("thread:led:entries.total").state, "observed");
  assert.equal(lf.get("thread:led:tokens.input").state, "observed");
  assert.equal(lf.get("thread:led:time.wallMs").state, "observed");
  assert.equal(lf.get("thread:led:time.wallMs").value, 20);
  assert.equal(lf.get("thread:led:tasks.total").state, "observed");
  assert.equal(lf.get("thread:led:ledger.present").state, "partial");
  assert.equal(lf.get("thread:led:ledger.present").value, true);
  assert.equal(lf.get("thread:led:ledger.modelUsages.count").state, "partial");
  assert.equal(lf.get("thread:led:ledger.models.totalTokens").state, "partial");
  assert.equal(lf.get("thread:led:ledger.models.totalTokens").value, 600);
  assert.equal(lf.get("total:entries.total").state, "observed");
  assert.equal(lf.get("total:ledger.present"), undefined);

  for (const flag of ["entries", "entriesFields", "unknownKind"]) {
    const truncation = {
      entries: false,
      entriesFields: false,
      unknownKind: false,
      tasks: false,
      ledger: false,
    };
    truncation[flag] = true;
    const result = computeMetrics(
      makeInput(
        [
          thread("flag", [inputEntry("f1", 0), assistant("f2", 10, 10)], {
            completeness: "partial",
            truncation,
          }),
        ],
        { status: "partial", issues: [{ code: "ENTRY_FIELDS_TRUNCATED" }] },
      ),
    );
    const facts = byId(result);
    assert.equal(facts.get("thread:flag:entries.total").state, "partial", flag);
    assert.equal(facts.get("thread:flag:tokens.input").state, "partial", flag);
    assert.equal(facts.get("thread:flag:time.wallMs").state, "partial", flag);
    assert.equal(facts.get("thread:flag:time.wallMs").value, 20, flag);
    assert.equal(facts.get("thread:flag:tasks.total").state, "observed", flag);
  }
});

test("object key order independence and multi-thread deterministic totals", () => {
  const first = makeInput([
    thread("b", [inputEntry("b1", 100), assistant("b2", 110, 10)]),
    thread("a", [inputEntry("a1", 0), assistant("a2", 10, 20)], {
      tasks: [{ id: "t1", status: "completed", startedAt: 0, endedAt: 5, abortRequested: false, background: false }],
    }),
  ]);
  const second = clone(first);
  const reorder = (value) => {
    if (Array.isArray(value)) return value.map(reorder);
    if (value !== null && typeof value === "object") {
      const out = {};
      for (const key of Object.keys(value).reverse()) out[key] = reorder(value[key]);
      return out;
    }
    return value;
  };
  const r1 = computeMetrics(first);
  const r2 = computeMetrics(reorder(second));
  assert.equal(canonical(r1), canonical(r2));
  assert.deepEqual(r1.threads.map((item) => item.id), ["b", "a"]);
  const facts = byId(r1);
  assert.equal(facts.get("thread:a:entries.total").value, 2);
  assert.equal(facts.get("thread:b:entries.total").value, 2);
  assert.equal(facts.get("total:entries.total").value, 4);
  assert.equal(facts.get("total:tasks.total").value, 1);
  assert.equal(facts.get("total:tokens.input").value, 20);
  // Total time is the union/span across threads: min 0, max 120 -> 120.
  assert.equal(facts.get("total:time.wallMs").value, 120);
  assert.equal(facts.get("total:time.activeMs").value, 30);
  assert.equal(facts.get("total:time.waitMs").value, 90);
  assertFactShape(r1);
});
