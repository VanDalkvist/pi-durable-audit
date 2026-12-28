import test from "node:test";
import assert from "node:assert/strict";
import { computeMetrics } from "../index.mjs";

const byId = (result) => new Map(result.metrics.map((metric) => [metric.id, metric]));

function usage() {
  return {
    input: 10,
    output: 5,
    cacheRead: 2,
    cacheWrite: 1,
    reasoning: 3,
    totalTokens: 18,
    costTotal: 0.01,
    totalFromProvider: false,
  };
}

function assistant(id, timestamp, durationMs, extra = {}) {
  return {
    id,
    kind: "pi.assistant",
    timestamp,
    durationMs,
    stopReason: "toolUse",
    usage: usage(),
    toolCalls: [],
    error: false,
    ...extra,
  };
}

function toolResult(id, timestamp, extra = {}) {
  return {
    id,
    kind: "pi.tool-result",
    timestamp,
    durationMs: 5,
    toolCallId: null,
    toolName: "bash",
    isError: false,
    nested: null,
    ...extra,
  };
}

function nestedRecord(extra = {}) {
  return {
    present: true,
    complete: true,
    count: 0,
    okCount: 0,
    errorCount: 0,
    incompleteCallCount: 0,
    unknownStatusCount: 0,
    source: "details.calls",
    ambiguous: false,
    malformed: false,
    ...extra,
  };
}

function thread(id, entries, extra = {}) {
  return {
    id,
    role: "main",
    parentId: null,
    ownerConversationId: null,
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
    bounds: { maxThreads: 16, maxEntriesPerThread: 500, maxTasksPerThread: 512 },
    threads,
    ...overrides,
  };
}

test("editor-like thread with ordinary tool results and no nested metadata is not-observed, never observed zero", () => {
  const entries = [
    { id: "h0", kind: "pi.harness.input", timestamp: 0, durationMs: null },
    assistant("a0", 10, 10, { stopReason: "toolUse" }),
    toolResult("t1", 30, { nested: null }),
    toolResult("t2", 40, { nested: null }),
    toolResult("t3", 50, { nested: null }),
    toolResult("t4", 60, { nested: null }),
    assistant("a1", 70, 10, { stopReason: "stop" }),
  ];
  const result = computeMetrics(makeInput([thread("editor", entries)]));
  const facts = byId(result);
  for (const scope of ["thread:editor", "phase:editor:phase-1", "total"]) {
    const call = facts.get(`${scope}:nested.callCount`);
    assert.equal(call.state, "not-observed", `${scope} callCount state`);
    assert.equal(call.value, null, `${scope} callCount value`);
    assert.equal(call.coverage.observed, 0, `${scope} callCount observed`);
    const incomplete = facts.get(`${scope}:nested.incompleteCount`);
    assert.equal(incomplete.state, "not-observed", `${scope} incomplete state`);
    assert.equal(incomplete.value, null, `${scope} incomplete value`);
    const explicit = facts.get(`${scope}:nested.explicitEmptyCount`);
    assert.equal(explicit.state, "not-observed", `${scope} empty state`);
    assert.equal(explicit.value, null, `${scope} empty value`);
  }
  assert.equal(facts.get("thread:editor:nested.presentCount").state, "observed");
  assert.equal(facts.get("thread:editor:nested.presentCount").value, 0);
  assert.equal(facts.get("thread:editor:nested.absentCount").value, 4);
  assert.equal(facts.get("phase:editor:phase-1:nested.absentCount").value, 4);
  assert.equal(facts.get("total:nested.absentCount").value, 4);
});

test("no tool results is not-applicable; explicit empty is observed zero", () => {
  const noTools = computeMetrics(
    makeInput([
      thread("empty", [
        { id: "h0", kind: "pi.harness.input", timestamp: 0, durationMs: null },
        assistant("a1", 10, 10, { stopReason: "stop" }),
      ]),
    ]),
  );
  const nf = byId(noTools);
  assert.equal(nf.get("thread:empty:nested.callCount").state, "not-applicable");
  assert.equal(nf.get("thread:empty:nested.callCount").value, null);
  assert.deepEqual(nf.get("thread:empty:nested.callCount").coverage, {
    observed: 0,
    total: 0,
  });
  assert.equal(nf.get("thread:empty:nested.presentCount").state, "observed");
  assert.equal(nf.get("thread:empty:nested.presentCount").value, 0);
  assert.equal(nf.get("total:nested.callCount").state, "not-applicable");

  const explicit = computeMetrics(
    makeInput([
      thread("explicit", [
        { id: "h0", kind: "pi.harness.input", timestamp: 0, durationMs: null },
        assistant("a1", 10, 10),
        toolResult("t1", 30, { nested: nestedRecord() }),
        assistant("a2", 40, 10, { stopReason: "stop" }),
      ]),
    ]),
  );
  const ef = byId(explicit);
  assert.equal(ef.get("thread:explicit:nested.callCount").state, "observed");
  assert.equal(ef.get("thread:explicit:nested.callCount").value, 0);
  assert.deepEqual(ef.get("thread:explicit:nested.callCount").coverage, {
    observed: 1,
    total: 1,
  });
  assert.equal(ef.get("thread:explicit:nested.incompleteCount").state, "observed");
  assert.equal(ef.get("thread:explicit:nested.incompleteCount").value, 0);
  assert.equal(ef.get("thread:explicit:nested.explicitEmptyCount").state, "observed");
  assert.equal(ef.get("thread:explicit:nested.explicitEmptyCount").value, 1);
  assert.equal(ef.get("phase:explicit:phase-1:nested.callCount").state, "observed");
  assert.equal(ef.get("phase:explicit:phase-1:nested.callCount").value, 0);
  assert.equal(ef.get("total:nested.callCount").value, 0);
});

test("present finite plus unknown-completeness records are partial with coverage; ordinary absent tools are ignored", () => {
  const entries = [
    { id: "h0", kind: "pi.harness.input", timestamp: 0, durationMs: null },
    assistant("a1", 10, 10),
    toolResult("t1", 30, { nested: nestedRecord({ count: 3, okCount: 3 }) }),
    toolResult("t2", 40, { nested: nestedRecord({ complete: null, count: 2, okCount: 1, unknownStatusCount: 1 }) }),
    toolResult("t3", 50, { nested: null }),
    assistant("a2", 60, 10, { stopReason: "stop" }),
  ];
  const result = computeMetrics(makeInput([thread("partial", entries)]));
  const facts = byId(result);
  for (const scope of ["thread:partial", "phase:partial:phase-1", "total"]) {
    const call = facts.get(`${scope}:nested.callCount`);
    assert.equal(call.state, "partial", `${scope} call state`);
    assert.equal(call.value, 5, `${scope} call value`);
    assert.deepEqual(call.coverage, { observed: 2, total: 2 }, `${scope} call coverage`);
    const incomplete = facts.get(`${scope}:nested.incompleteCount`);
    assert.equal(incomplete.state, "partial", `${scope} incomplete state`);
    assert.equal(incomplete.value, 0);
    assert.deepEqual(incomplete.coverage, { observed: 1, total: 2 });
    const unknown = facts.get(`${scope}:nested.unknownCompletenessCount`);
    assert.equal(unknown.state, "partial", `${scope} unknown state`);
    assert.equal(unknown.value, 1);
    assert.equal(facts.get(`${scope}:nested.presentCount`).value, 2);
    assert.equal(facts.get(`${scope}:nested.absentCount`).value, 1);
  }

  const mixedAbsent = computeMetrics(
    makeInput([
      thread("clean", [
        { id: "h0", kind: "pi.harness.input", timestamp: 0, durationMs: null },
        assistant("a1", 10, 10),
        toolResult("t1", 30, {
          nested: nestedRecord({ count: 2, okCount: 2 }),
        }),
        toolResult("t2", 40, { toolName: "read", nested: null }),
        toolResult("t3", 50, { toolName: "bash", nested: null }),
        assistant("a2", 60, 10, { stopReason: "stop" }),
      ]),
    ]),
  );
  const cf = byId(mixedAbsent);
  assert.equal(cf.get("thread:clean:nested.callCount").state, "observed");
  assert.equal(cf.get("thread:clean:nested.callCount").value, 2);
  assert.deepEqual(cf.get("thread:clean:nested.callCount").coverage, {
    observed: 1,
    total: 1,
  });
  assert.equal(cf.get("thread:clean:nested.presentCount").value, 1);
  assert.equal(cf.get("thread:clean:nested.absentCount").value, 2);
});

test("ok/error/incomplete status counts and native incomplete state are aggregated", () => {
  const entries = [
    { id: "h0", kind: "pi.harness.input", timestamp: 0, durationMs: null },
    assistant("a1", 10, 10),
    toolResult("t1", 30, {
      nested: nestedRecord({
        count: 253,
        okCount: 250,
        errorCount: 3,
        source: "details.calls",
      }),
    }),
    toolResult("t2", 40, {
      nested: nestedRecord({
        complete: false,
        count: 4,
        okCount: 2,
        errorCount: 1,
        incompleteCallCount: 1,
        unknownStatusCount: 1,
        source: "nestedCalls",
        ambiguous: true,
        malformed: true,
      }),
    }),
    assistant("a2", 60, 10, { stopReason: "stop" }),
  ];
  const result = computeMetrics(makeInput([thread("status", entries)]));
  const facts = byId(result);
  for (const scope of ["thread:status", "phase:status:phase-1", "total"]) {
    assert.equal(facts.get(`${scope}:nested.callCount`).value, 257);
    assert.equal(facts.get(`${scope}:nested.okCount`).value, 252);
    assert.equal(facts.get(`${scope}:nested.errorCount`).value, 4);
    assert.equal(facts.get(`${scope}:nested.incompleteCallCount`).value, 1);
    assert.equal(facts.get(`${scope}:nested.unknownStatusCount`).value, 1);
    assert.equal(facts.get(`${scope}:nested.incompleteCount`).value, 1);
    assert.equal(facts.get(`${scope}:nested.ambiguousCount`).value, 1);
    assert.equal(facts.get(`${scope}:nested.malformedCount`).value, 1);
  }
  // 250 ok / 3 error callCount 253 explicit control.
  const big = computeMetrics(
    makeInput([
      thread("big", [
        { id: "h0", kind: "pi.harness.input", timestamp: 0, durationMs: null },
        assistant("a1", 10, 10),
        toolResult("t1", 30, {
          nested: nestedRecord({ count: 253, okCount: 250, errorCount: 3 }),
        }),
        assistant("a2", 40, 10, { stopReason: "stop" }),
      ]),
    ]),
  );
  const bf = byId(big);
  assert.equal(bf.get("thread:big:nested.okCount").value, 250);
  assert.equal(bf.get("thread:big:nested.errorCount").value, 3);
  assert.equal(bf.get("thread:big:nested.callCount").value, 253);
  assert.equal(bf.get("thread:big:nested.callCount").state, "observed");
});

test("absent metadata stays not-observed across phases/threads/total without poisoning present scopes", () => {
  const result = computeMetrics(
    makeInput([
      thread("one", [
        { id: "h0", kind: "pi.harness.input", timestamp: 0, durationMs: null },
        assistant("a1", 10, 10),
        toolResult("t1", 30, { nested: nestedRecord({ count: 1 }) }),
        assistant("a2", 40, 10, { stopReason: "stop" }),
      ]),
      thread("two", [
        { id: "h0", kind: "pi.harness.input", timestamp: 100, durationMs: null },
        assistant("a1", 110, 10),
        toolResult("t1", 130, { toolName: "read", nested: null }),
        toolResult("t2", 140, { toolName: "bash", nested: null }),
        assistant("a2", 150, 10, { stopReason: "stop" }),
      ]),
    ]),
  );
  const facts = byId(result);
  assert.equal(facts.get("thread:one:nested.callCount").state, "observed");
  assert.equal(facts.get("thread:one:nested.callCount").value, 1);
  assert.equal(facts.get("thread:two:nested.callCount").state, "not-observed");
  assert.equal(facts.get("thread:two:nested.callCount").value, null);
  assert.equal(facts.get("thread:two:nested.presentCount").value, 0);
  assert.equal(facts.get("thread:two:nested.absentCount").value, 2);
  assert.equal(facts.get("total:nested.callCount").state, "observed");
  assert.equal(facts.get("total:nested.callCount").value, 1);
  assert.equal(facts.get("total:nested.presentCount").value, 1);
  assert.equal(facts.get("total:nested.absentCount").value, 2);
});

test("entries-domain truncation makes present nested facts partial but absence remains not-observed", () => {
  const present = computeMetrics(
    makeInput(
      [
        thread(
          "trunc",
          [
            { id: "h0", kind: "pi.harness.input", timestamp: 0, durationMs: null },
            assistant("a1", 10, 10),
            toolResult("t1", 30, { nested: nestedRecord({ count: 2 }) }),
            assistant("a2", 40, 10, { stopReason: "stop" }),
          ],
          {
            completeness: "partial",
            truncation: {
              entries: true,
              entriesFields: false,
              unknownKind: false,
              tasks: false,
              ledger: false,
            },
          },
        ),
      ],
      { status: "partial", issues: [{ code: "ENTRIES_TRUNCATED" }] },
    ),
  );
  const pf = byId(present);
  assert.equal(pf.get("thread:trunc:nested.callCount").state, "partial");
  assert.equal(pf.get("thread:trunc:nested.callCount").value, 2);
  assert.deepEqual(pf.get("thread:trunc:nested.callCount").coverage, {
    observed: 1,
    total: null,
  });

  const absent = computeMetrics(
    makeInput(
      [
        thread(
          "trunc",
          [
            { id: "h0", kind: "pi.harness.input", timestamp: 0, durationMs: null },
            assistant("a1", 10, 10),
            toolResult("t1", 30, { nested: null }),
            assistant("a2", 40, 10, { stopReason: "stop" }),
          ],
          {
            completeness: "partial",
            truncation: {
              entries: true,
              entriesFields: false,
              unknownKind: false,
              tasks: false,
              ledger: false,
            },
          },
        ),
      ],
      { status: "partial", issues: [{ code: "ENTRIES_TRUNCATED" }] },
    ),
  );
  const af = byId(absent);
  assert.equal(af.get("thread:trunc:nested.callCount").state, "not-observed");
  assert.equal(af.get("thread:trunc:nested.callCount").value, null);
});
