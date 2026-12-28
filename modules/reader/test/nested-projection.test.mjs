import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createTempDir, openWriter, removeDir } from "./helpers/fixtures.mjs";
import { assertNormalizedShape } from "./helpers/assert-shape.mjs";
import { readFrozenSnapshot } from "../index.mjs";
import { computeMetrics } from "../../metrics/index.mjs";
import { summarizeNested } from "../../metrics/nested.mjs";

const BASE_TS = 1766900000000;
const NESTED_CANARIES = Object.freeze([
  "PI_AUDIT_NESTED_CANARY_ARGS",
  "PI_AUDIT_NESTED_CANARY_ERROR",
  "PI_AUDIT_NESTED_CANARY_NAME",
  "PI_AUDIT_NESTED_CANARY_ID",
  "PI_AUDIT_NESTED_CANARY_SUBJECT",
  "PI_AUDIT_NESTED_CANARY_OUTPUT_PATH",
  "PI_AUDIT_NESTED_CANARY_RESULT",
  "PI_AUDIT_NESTED_CANARY_USER",
  "PI_AUDIT_NESTED_CANARY_ASSISTANT",
  "PI_AUDIT_NESTED_CANARY_INPUT",
  "PI_AUDIT_NESTED_CANARY_AUTHOR",
  "/Users/synthetic-private/PI_AUDIT_NESTED_PATH",
  "/tmp/PI_AUDIT_NESTED_OUTPUT",
]);

function nestedFact({
  complete,
  count,
  okCount = 0,
  errorCount = 0,
  incompleteCallCount = 0,
  unknownStatusCount = 0,
  source,
  ambiguous = false,
  malformed = false,
}) {
  return {
    present: true,
    complete,
    count,
    okCount,
    errorCount,
    incompleteCallCount,
    unknownStatusCount,
    source,
    ambiguous,
    malformed,
  };
}

function userEntry(index) {
  return {
    kind: "pi.user",
    model: [{ role: "user", content: "PI_AUDIT_NESTED_CANARY_USER", timestamp: BASE_TS + index }],
  };
}

function assistantEntry(index, stopReason) {
  return {
    kind: "pi.assistant",
    model: [
      {
        role: "assistant",
        content: [{ type: "text", text: "PI_AUDIT_NESTED_CANARY_ASSISTANT" }],
        stopReason,
        timestamp: BASE_TS + index * 10,
        durationMs: 5,
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      },
    ],
  };
}

function inputEntry(index) {
  return {
    kind: "pi.harness.input",
    model: [
      {
        role: "user",
        content: [{ type: "text", text: "PI_AUDIT_NESTED_CANARY_INPUT" }],
        timestamp: BASE_TS + index * 10,
      },
    ],
    data: { author: { kind: "conversation", name: "PI_AUDIT_NESTED_CANARY_AUTHOR" } },
  };
}

function toolResultEntry(index, { toolName = "codemode", ...extra } = {}) {
  const message = {
    role: "toolResult",
    toolCallId: `call-${index}`,
    toolName,
    content: [{ type: "text", text: "PI_AUDIT_NESTED_CANARY_RESULT" }],
    isError: false,
    timestamp: BASE_TS + index * 10,
    durationMs: 10,
    ...extra,
  };
  return { kind: "pi.tool-result", model: [message] };
}

function canaryCall(id, status) {
  return {
    id,
    name: "PI_AUDIT_NESTED_CANARY_NAME",
    args: "{\"path\":\"/Users/synthetic-private/PI_AUDIT_NESTED_PATH\"}",
    status,
    durationMs: 3,
    error: "PI_AUDIT_NESTED_CANARY_ERROR",
    subject: { path: "/Users/synthetic-private/PI_AUDIT_NESTED_CANARY_SUBJECT" },
  };
}

function canaryCalls(count, statuses = ["ok", "error"]) {
  return Array.from({ length: count }, (_, index) =>
    canaryCall(index + 1, statuses[index % statuses.length]),
  );
}

async function buildSnapshot(dir, { name = "snapshot.sqlite", entries, forkAtIndex, forkEntries = [] }) {
  const dbPath = join(dir, name);
  const writer = await openWriter(dbPath);
  const entryIds = [];
  try {
    const root = await writer.harness.root(BACKGROUND_CONTEXT);
    await writer.harness.commit(async (tx) => {
      for (const entry of entries) entryIds.push((await tx.appendEntry(root.id, entry)).id);
      return null;
    }, BACKGROUND_CONTEXT);
    let forkId = null;
    if (forkAtIndex !== undefined) {
      const fork = await writer.harness.commit(
        (tx) => tx.forkConversation(root.id, entryIds[forkAtIndex], { ownership: { kind: "ownerless" } }),
        BACKGROUND_CONTEXT,
      );
      forkId = String(fork.id);
      await writer.harness.commit(async (tx) => {
        for (const entry of forkEntries) await tx.appendEntry(fork.id, entry);
        return null;
      }, BACKGROUND_CONTEXT);
    }
    return { dbPath, rootId: String(root.id), forkId, entryIds: entryIds.map(String) };
  } finally {
    await writer.close();
  }
}

function readThreads(fixture, threadIds) {
  return readFrozenSnapshot({
    snapshotPath: fixture.dbPath,
    allow: { threadIds, roles: { [threadIds[0]]: "main" } },
    limits: { maxThreads: 4, maxEntriesPerThread: 500, maxTasksPerThread: 512 },
  });
}

function assertNoNestedCanaries(value) {
  const serialized = JSON.stringify(value);
  for (const canary of NESTED_CANARIES) {
    assert.equal(serialized.includes(canary), false, `nested canary leaked: ${canary}`);
  }
}

test("real-like 299-entry snapshot with 162 details.calls counts all nested calls safely", async () => {
  const dir = await createTempDir();
  try {
    const entries = [inputEntry(0)];
    for (let i = 0; i < 49; i += 1) {
      const count = 3 + (i < 15 ? 1 : 0);
      const statuses = count === 3 ? ["ok", "error", "ok"] : ["ok", "error", "ok", "ok"];
      entries.push(
        toolResultEntry(i + 1, {
          details: {
            calls: canaryCalls(count, statuses),
            fullOutputPath: "/tmp/PI_AUDIT_NESTED_OUTPUT",
          },
        }),
      );
    }
    let index = 50;
    while (entries.length < 298) {
      entries.push(index % 2 === 0 ? userEntry(index) : assistantEntry(index, "toolUse"));
      index += 1;
    }
    entries.push(assistantEntry(298, "stop"));
    assert.equal(entries.length, 299);
    const fixture = await buildSnapshot(dir, { name: "real-like.sqlite", entries });

    const result = await readThreads(fixture, [fixture.rootId]);
    assertNormalizedShape(result);
    assertNoNestedCanaries(result);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.issues, []);
    const thread = result.threads[0];
    assert.equal(thread.entries.length, 299);
    const toolResults = thread.entries.filter((entry) => entry.kind === "pi.tool-result");
    assert.equal(toolResults.length, 49);
    let nestedSum = 0;
    let okSum = 0;
    let errorSum = 0;
    for (const entry of toolResults) {
      const nested = entry.nested;
      assert.equal(nested.present, true);
      assert.equal(nested.complete, true);
      assert.equal(nested.source, "details.calls");
      assert.equal(nested.ambiguous, false);
      assert.equal(nested.malformed, false);
      assert.equal(nested.incompleteCallCount, 0);
      assert.equal(nested.unknownStatusCount, 0);
      assert.equal(nested.okCount + nested.errorCount, nested.count);
      if (nested.count === 3) {
        assert.equal(nested.okCount, 2);
        assert.equal(nested.errorCount, 1);
      } else {
        assert.equal(nested.okCount, 3);
        assert.equal(nested.errorCount, 1);
      }
      nestedSum += nested.count;
      okSum += nested.okCount;
      errorSum += nested.errorCount;
    }
    assert.equal(nestedSum, 162);
    assert.equal(okSum + errorSum, 162);
    for (const entry of thread.entries) {
      if (entry.kind !== "pi.tool-result") assert.equal(Object.hasOwn(entry, "nested"), false);
    }

    const summary = summarizeNested(thread.entries);
    assert.equal(summary.callCount, 162);
    assert.equal(summary.incompleteCount, 0);
    assert.equal(summary.entryCount, 299);
    assert.equal(summary.presentCount, 49);
    assert.equal(summary.absentCount, 250);
    assert.equal(summary.explicitEmptyCount, 0);
    assert.equal(summary.finiteCount, 49);
    assert.equal(summary.completeTrueCount, 49);
    assert.equal(summary.unknownCompletenessCount, 0);
    assert.equal(summary.invalidCountCount, 0);
    assert.equal(summary.okCount, okSum);
    assert.equal(summary.errorCount, errorSum);
    assert.equal(summary.incompleteCallCount, 0);
    assert.equal(summary.unknownStatusCount, 0);
    assert.equal(summary.ambiguousCount, 0);
    assert.equal(summary.malformedCount, 0);

    const facts = computeMetrics(result);
    const byId = new Map(facts.metrics.map((metric) => [metric.id, metric]));
    assert.equal(byId.get(`thread:${fixture.rootId}:nested.callCount`).value, 162);
    assert.equal(byId.get(`thread:${fixture.rootId}:nested.callCount`).method, "sum-nested-count-v1");
    assert.equal(byId.get("total:nested.callCount").value, 162);
    assert.equal(byId.get(`phase:${fixture.rootId}:phase-1:nested.callCount`).value, 162);
    assert.equal(byId.get(`thread:${fixture.rootId}:nested.incompleteCount`).value, 0);
  } finally {
    await removeDir(dir);
  }
});

test("real-like 253 (250 ok / 3 error) and 20 ok details.calls aggregates are exact", async () => {
  const dir = await createTempDir();
  try {
    const calls253 = Array.from({ length: 253 }, (_, index) =>
      canaryCall(index + 1, index < 250 ? "ok" : "error"),
    );
    const calls20 = Array.from({ length: 20 }, (_, index) => canaryCall(`ok-${index}`, "ok"));
    const fixture = await buildSnapshot(dir, {
      name: "aggregates.sqlite",
      entries: [
        toolResultEntry(0, { details: { calls: calls253 } }),
        toolResultEntry(1, { details: { calls: calls20 } }),
      ],
    });
    const result = await readThreads(fixture, [fixture.rootId]);
    assertNormalizedShape(result);
    assertNoNestedCanaries(result);
    assert.equal(result.status, "ok");
    const [first, second] = result.threads[0].entries;
    assert.deepEqual(
      first.nested,
      nestedFact({
        complete: true,
        count: 253,
        okCount: 250,
        errorCount: 3,
        source: "details.calls",
      }),
    );
    assert.deepEqual(
      second.nested,
      nestedFact({ complete: true, count: 20, okCount: 20, source: "details.calls" }),
    );
    const summary = summarizeNested(result.threads[0].entries);
    assert.equal(summary.callCount, 273);
    assert.equal(summary.okCount, 270);
    assert.equal(summary.errorCount, 3);
    assert.equal(summary.incompleteCount, 0);
    const facts = computeMetrics(result);
    const byId = new Map(facts.metrics.map((metric) => [metric.id, metric]));
    assert.equal(byId.get(`thread:${fixture.rootId}:nested.callCount`).value, 273);
    assert.equal(byId.get("total:nested.callCount").value, 273);
  } finally {
    await removeDir(dir);
  }
});

test("details.calls, nestedCalls, explicit empty, absence and incomplete states stay distinct", async () => {
  const dir = await createTempDir();
  try {
    const statuses = (list) => ({ calls: list.map((status, index) => canaryCall(index + 1, status)) });
    const entries = [
      toolResultEntry(0), // absence
      toolResultEntry(1, { details: { fullOutputPath: "/tmp/PI_AUDIT_NESTED_OUTPUT" } }), // codemode details without calls
      toolResultEntry(2, { details: { calls: [] } }), // explicit empty
      toolResultEntry(3, { details: statuses(["ok", "error"]) }),
      toolResultEntry(4, { details: statuses(["ok", "cancelled"]) }),
      toolResultEntry(5, { details: statuses(["running"]) }),
      toolResultEntry(6, { details: statuses(["unfinished"]) }),
      // Both forms, disjoint ids: union by id, source both.
      toolResultEntry(7, {
        nestedCalls: {
          calls: [
            { id: "n1", name: "bash", status: "ok" },
            { id: "n2", name: "read", status: "ok" },
            { id: "n3", name: "edit", status: "ok" },
          ],
          complete: false,
        },
        details: { calls: canaryCalls(5, ["ok"]) },
      }),
      // Both forms, native empty + two details calls: union of ids.
      toolResultEntry(8, {
        nestedCalls: { calls: [], complete: true },
        details: { calls: canaryCalls(2, ["ok"]) },
      }),
      // Native nestedCalls only.
      toolResultEntry(9, {
        nestedCalls: {
          calls: [
            { id: "PI_AUDIT_NESTED_CANARY_ID", name: "bash", status: "ok" },
            { id: "n5", name: "bash", status: "error" },
          ],
          complete: true,
        },
      }),
      toolResultEntry(10, { details: statuses(["error"]) }),
    ];
    const fixture = await buildSnapshot(dir, { name: "shapes.sqlite", entries });
    const result = await readThreads(fixture, [fixture.rootId]);
    assertNormalizedShape(result);
    assertNoNestedCanaries(result);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.issues, []);
    const byId = new Map(result.threads[0].entries.map((entry) => [entry.id, entry]));
    const nested = fixture.entryIds.map((id) => byId.get(id).nested);
    assert.deepEqual(nested, [
      null,
      null,
      nestedFact({ complete: true, count: 0, source: "details.calls" }),
      nestedFact({ complete: true, count: 2, okCount: 1, errorCount: 1, source: "details.calls" }),
      nestedFact({
        complete: false,
        count: 2,
        okCount: 1,
        incompleteCallCount: 1,
        source: "details.calls",
      }),
      nestedFact({ complete: false, count: 1, incompleteCallCount: 1, source: "details.calls" }),
      nestedFact({ complete: false, count: 1, incompleteCallCount: 1, source: "details.calls" }),
      nestedFact({ complete: false, count: 8, okCount: 8, source: "both" }),
      nestedFact({ complete: true, count: 2, okCount: 2, source: "both" }),
      nestedFact({ complete: true, count: 2, okCount: 1, errorCount: 1, source: "nestedCalls" }),
      nestedFact({ complete: true, count: 1, errorCount: 1, source: "details.calls" }),
    ]);
    assert.deepEqual(summarizeNested(result.threads[0].entries), {
      callCount: 19,
      incompleteCount: 4,
      entryCount: 11,
      presentCount: 9,
      absentCount: 2,
      explicitEmptyCount: 1,
      finiteCount: 9,
      completeTrueCount: 5,
      unknownCompletenessCount: 0,
      invalidCountCount: 0,
      okCount: 13,
      errorCount: 3,
      incompleteCallCount: 3,
      unknownStatusCount: 0,
      ambiguousCount: 0,
      malformedCount: 0,
    });
    const facts = computeMetrics(result);
    const byMetric = new Map(facts.metrics.map((metric) => [metric.id, metric]));
    assert.equal(byMetric.get(`thread:${fixture.rootId}:nested.callCount`).value, 19);
    assert.equal(byMetric.get(`thread:${fixture.rootId}:nested.incompleteCount`).value, 4);
    assert.equal(byMetric.get("total:nested.callCount").value, 19);
  } finally {
    await removeDir(dir);
  }
});

test("both shapes dedupe by id, report conflicts and fail safe when ids are unverifiable", async () => {
  const dir = await createTempDir();
  try {
    const entries = [
      // Compatible overlap with class-equivalent incomplete statuses; union of a,b,c.
      toolResultEntry(0, {
        nestedCalls: {
          calls: [
            { id: "a", name: "bash", status: "ok" },
            { id: "b", name: "read", status: "unfinished" },
          ],
          complete: false,
        },
        details: {
          calls: [
            { id: "a", name: "bash", status: "ok" },
            { id: "b", name: "read", status: "cancelled" },
            { id: "c", name: "edit", status: "error" },
          ],
        },
      }),
      // Status conflict on x: conflict item becomes unknown, y stays ok.
      toolResultEntry(1, {
        nestedCalls: {
          calls: [
            { id: "x", name: "bash", status: "ok" },
            { id: "y", name: "read", status: "ok" },
          ],
          complete: true,
        },
        details: {
          calls: [
            { id: "x", name: "bash", status: "error" },
            { id: "y", name: "read", status: "ok" },
          ],
        },
      }),
      // Name conflict on z.
      toolResultEntry(2, {
        nestedCalls: { calls: [{ id: "z", name: "bash", status: "ok" }], complete: true },
        details: { calls: [{ id: "z", name: "read", status: "ok" }] },
      }),
      // Missing id in nestedCalls: cannot dedupe, count=max(2,3)=3, all unknown.
      toolResultEntry(3, {
        nestedCalls: {
          calls: [
            { id: "p", name: "bash", status: "ok" },
            { name: "read", status: "ok" },
          ],
          complete: true,
        },
        details: {
          calls: [
            { id: "p", name: "bash", status: "ok" },
            { id: "q", name: "read", status: "ok" },
            { id: "r", name: "edit", status: "ok" },
          ],
        },
      }),
      // Duplicate id within one array: unresolvable -> count=max(2,1)=2 all unknown, not malformed shape.
      toolResultEntry(4, {
        nestedCalls: {
          calls: [
            { id: "d", name: "bash", status: "ok" },
            { id: "d", name: "bash", status: "ok" },
          ],
          complete: true,
        },
        details: { calls: [{ id: "e", name: "read", status: "ok" }] },
      }),
    ];
    const fixture = await buildSnapshot(dir, { name: "both.sqlite", entries });
    const result = await readThreads(fixture, [fixture.rootId]);
    assertNormalizedShape(result);
    assertNoNestedCanaries(result);
    assert.equal(result.status, "partial");
    assert.deepEqual(result.issues, [{ code: "ENTRY_FIELDS_TRUNCATED" }]);
    const byId = new Map(result.threads[0].entries.map((entry) => [entry.id, entry]));
    const nested = fixture.entryIds.map((id) => byId.get(id).nested);
    assert.deepEqual(nested, [
      nestedFact({
        complete: false,
        count: 3,
        okCount: 1,
        errorCount: 1,
        incompleteCallCount: 1,
        source: "both",
      }),
      nestedFact({
        complete: null,
        count: 2,
        okCount: 1,
        unknownStatusCount: 1,
        source: "both",
        ambiguous: true,
      }),
      nestedFact({
        complete: null,
        count: 1,
        unknownStatusCount: 1,
        source: "both",
        ambiguous: true,
      }),
      nestedFact({
        complete: null,
        count: 3,
        unknownStatusCount: 3,
        source: "both",
        ambiguous: true,
        malformed: true,
      }),
      nestedFact({
        complete: null,
        count: 2,
        unknownStatusCount: 2,
        source: "both",
        ambiguous: true,
      }),
    ]);
    const summary = summarizeNested(result.threads[0].entries);
    assert.equal(summary.callCount, 11);
    assert.equal(summary.incompleteCount, 1);
    assert.equal(summary.ambiguousCount, 4);
    assert.equal(summary.malformedCount, 1);
    assert.equal(summary.unknownStatusCount, 7);
  } finally {
    await removeDir(dir);
  }
});

test("malformed and unknown nested statuses are explicit; counts cap at 10000", async () => {
  const dir = await createTempDir();
  try {
    const entries = [
      toolResultEntry(0, { details: { calls: "not-an-array" } }),
      toolResultEntry(1, { details: { calls: [null] } }),
      toolResultEntry(2, {
        details: { calls: [{ id: 1, name: "bash", status: "future-status" }] },
      }),
      toolResultEntry(3, { details: { calls: [{ id: 1, name: "bash" }] } }),
      toolResultEntry(4, { details: "PI_AUDIT_NESTED_CANARY_DETAILS" }),
      toolResultEntry(5, {
        details: {
          calls: Array.from({ length: 10005 }, (_, index) =>
            canaryCall(index + 1, "ok"),
          ),
        },
      }),
      toolResultEntry(6, { nestedCalls: "PI_AUDIT_NESTED_CANARY_NESTED_CALLS" }),
      toolResultEntry(7, { nestedCalls: { calls: [], complete: "yes" } }),
      toolResultEntry(8, {
        nestedCalls: {
          calls: Array.from({ length: 10005 }, (_, index) => ({
            id: `n-${index}`,
            name: "PI_AUDIT_NESTED_CANARY_NAME",
            status: "ok",
          })),
          complete: true,
        },
      }),
      toolResultEntry(9, {
        nestedCalls: { calls: [{ id: "z", name: "bash" }], complete: true },
      }),
    ];
    const fixture = await buildSnapshot(dir, { name: "malformed.sqlite", entries });
    const result = await readThreads(fixture, [fixture.rootId]);
    assertNormalizedShape(result);
    assertNoNestedCanaries(result);
    assert.equal(result.status, "partial");
    assert.deepEqual(result.issues, [{ code: "ENTRY_FIELDS_TRUNCATED" }]);
    const byId = new Map(result.threads[0].entries.map((entry) => [entry.id, entry]));
    const nested = fixture.entryIds.map((id) => byId.get(id).nested);
    assert.deepEqual(nested, [
      null,
      nestedFact({ complete: null, count: 1, unknownStatusCount: 1, source: "details.calls", malformed: true }),
      nestedFact({ complete: null, count: 1, unknownStatusCount: 1, source: "details.calls" }),
      nestedFact({ complete: null, count: 1, unknownStatusCount: 1, source: "details.calls", malformed: true }),
      null,
      nestedFact({ complete: null, count: 10000, okCount: 10000, source: "details.calls" }),
      null,
      nestedFact({ complete: null, count: 0, source: "nestedCalls", malformed: true }),
      nestedFact({ complete: null, count: 10000, okCount: 10000, source: "nestedCalls" }),
      nestedFact({ complete: null, count: 1, unknownStatusCount: 1, source: "nestedCalls", malformed: true }),
    ]);
    const summary = summarizeNested(result.threads[0].entries);
    assert.deepEqual(summary, {
      callCount: 20004,
      incompleteCount: 0,
      entryCount: 10,
      presentCount: 7,
      absentCount: 3,
      explicitEmptyCount: 1,
      finiteCount: 7,
      completeTrueCount: 0,
      unknownCompletenessCount: 7,
      invalidCountCount: 0,
      okCount: 20000,
      errorCount: 0,
      incompleteCallCount: 0,
      unknownStatusCount: 4,
      ambiguousCount: 0,
      malformedCount: 4,
    });
    const facts = computeMetrics(result);
    const byMetric = new Map(facts.metrics.map((metric) => [metric.id, metric]));
    assert.equal(byMetric.get(`thread:${fixture.rootId}:nested.callCount`).value, 20004);
  } finally {
    await removeDir(dir);
  }
});

test("editor-like non-codemode tool results and codemode without nested metadata stay absent", async () => {
  const dir = await createTempDir();
  try {
    const editorEntries = [
      toolResultEntry(0, {
        toolName: "read",
        details: { calls: [{ id: "read-1", name: "read", status: "ok" }] },
      }),
      toolResultEntry(1, { toolName: "edit", details: { calls: [] } }),
      toolResultEntry(2, { toolName: "bash", details: { calls: canaryCalls(3, ["ok"]) } }),
      toolResultEntry(3, { toolName: "grep" }),
    ];
    const editor = await buildSnapshot(dir, { name: "editor.sqlite", entries: editorEntries });
    const result = await readThreads(editor, [editor.rootId]);
    assertNormalizedShape(result);
    assertNoNestedCanaries(result);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.issues, []);
    for (const entry of result.threads[0].entries) assert.equal(entry.nested, null);
    const summary = summarizeNested(result.threads[0].entries);
    assert.equal(summary.entryCount, 4);
    assert.equal(summary.presentCount, 0);
    assert.equal(summary.absentCount, 4);
    assert.equal(summary.callCount, 0);
    assert.equal(summary.explicitEmptyCount, 0);
    assert.equal(summary.incompleteCount, 0);

    const codemode = await buildSnapshot(dir, {
      name: "codemode-missing.sqlite",
      entries: [toolResultEntry(0), toolResultEntry(1, { details: { fullOutputPath: "/tmp/x" } })],
    });
    const missing = await readThreads(codemode, [codemode.rootId]);
    assertNormalizedShape(missing);
    assert.equal(missing.status, "ok");
    for (const entry of missing.threads[0].entries) assert.equal(entry.nested, null);
    const missingSummary = summarizeNested(missing.threads[0].entries);
    assert.equal(missingSummary.entryCount, 2);
    assert.equal(missingSummary.presentCount, 0);
    assert.equal(missingSummary.absentCount, 2);
  } finally {
    await removeDir(dir);
  }
});

test("fork excludes parent nested-call prefix and counts only its own nested calls once", async () => {
  const dir = await createTempDir();
  try {
    const entries = [
      userEntry(0),
      toolResultEntry(1, { details: { calls: canaryCalls(4, ["ok"]) } }),
    ];
    const forkEntries = [toolResultEntry(2, { details: { calls: canaryCalls(2, ["ok", "error"]) } })];
    const fixture = await buildSnapshot(dir, {
      name: "fork.sqlite",
      entries,
      forkAtIndex: 1,
      forkEntries,
    });
    assert.notEqual(fixture.forkId, null);
    const result = await readThreads(fixture, [fixture.rootId, fixture.forkId]);
    assertNormalizedShape(result);
    assertNoNestedCanaries(result);
    assert.equal(result.status, "ok");
    const root = result.threads.find((thread) => thread.id === fixture.rootId);
    const fork = result.threads.find((thread) => thread.id === fixture.forkId);
    assert.equal(root.entries.length, 2);
    assert.equal(fork.entries.length, 1, "fork must not include the inherited parent prefix");
    assert.equal(fork.parentId, fixture.rootId);
    assert.deepEqual(
      fork.entries[0].nested,
      nestedFact({ complete: true, count: 2, okCount: 1, errorCount: 1, source: "details.calls" }),
    );
    assert.equal(summarizeNested(root.entries).callCount, 4);
    assert.equal(summarizeNested(fork.entries).callCount, 2);
    const facts = computeMetrics(result);
    const byId = new Map(facts.metrics.map((metric) => [metric.id, metric]));
    assert.equal(byId.get(`thread:${fixture.rootId}:nested.callCount`).value, 4);
    assert.equal(byId.get(`thread:${fixture.forkId}:nested.callCount`).value, 2);
    assert.equal(byId.get("total:nested.callCount").value, 6);
  } finally {
    await removeDir(dir);
  }
});
