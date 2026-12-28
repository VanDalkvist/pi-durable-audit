import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createTempDir, openWriter, removeDir } from "./helpers/fixtures.mjs";
import { assertNormalizedShape } from "./helpers/assert-shape.mjs";
import { readFrozenSnapshot } from "../index.mjs";
import { computeMetrics } from "../../metrics/index.mjs";
import { summarizeNested } from "../../metrics/nested.mjs";
import { encodeAuditAtif } from "../../contract/encode.mjs";
import { decodeAtifAuditDocument, validateAtifAuditDocument } from "../../contract/index.mjs";

const BASE_TS = 1766900000000;
const NESTED_CANARIES = Object.freeze([
  "PI_AUDIT_NESTED_CANARY_ARGS",
  "PI_AUDIT_NESTED_CANARY_ERROR",
  "PI_AUDIT_NESTED_CANARY_NAME",
  "PI_AUDIT_NESTED_CANARY_SUBJECT",
  "PI_AUDIT_NESTED_CANARY_OUTPUT_PATH",
  "PI_AUDIT_NESTED_CANARY_RESULT",
  "/Users/synthetic-private/PI_AUDIT_NESTED_PATH",
  "/tmp/PI_AUDIT_NESTED_OUTPUT",
]);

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

function toolResultEntry(index, extra = {}) {
  const message = {
    role: "toolResult",
    toolCallId: `call-${index}`,
    toolName: "codemode",
    content: [{ type: "text", text: "PI_AUDIT_NESTED_CANARY_RESULT" }],
    isError: false,
    timestamp: BASE_TS + index * 10,
    durationMs: 10,
    ...extra,
  };
  return { kind: "pi.tool-result", model: [message] };
}

function canaryCalls(count, statuses = ["ok", "error"]) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    name: "PI_AUDIT_NESTED_CANARY_NAME",
    args: "{\"path\":\"/Users/synthetic-private/PI_AUDIT_NESTED_PATH\"}",
    status: statuses[index % statuses.length],
    durationMs: 3,
    error: "PI_AUDIT_NESTED_CANARY_ERROR",
    subject: { path: "/Users/synthetic-private/PI_AUDIT_NESTED_CANARY_SUBJECT" },
  }));
}

async function buildSnapshot(dir, { name = "snapshot.sqlite", entries, forkAtIndex, forkEntries = [] }) {
  const dbPath = join(dir, name);
  const writer = await openWriter(dbPath);
  const entryIds = [];
  try {
    const root = await writer.harness.root(BACKGROUND_CONTEXT);
    await writer.harness.commit(async (tx) => {
      for (const entry of entries) {
        entryIds.push((await tx.appendEntry(root.id, entry)).id);
      }
      return null;
    }, BACKGROUND_CONTEXT);
    let forkId = null;
    if (forkAtIndex !== undefined) {
      const at = entryIds[forkAtIndex];
      const fork = await writer.harness.commit(
        (tx) => tx.forkConversation(root.id, at, { ownership: { kind: "ownerless" } }),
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

function readThreads(fixture, threadIds, limits = { maxThreads: 4, maxEntriesPerThread: 500, maxTasksPerThread: 512 }) {
  return readFrozenSnapshot({
    snapshotPath: fixture.dbPath,
    allow: { threadIds, roles: { [threadIds[0]]: "main" } },
    limits,
  });
}

function assertNoNestedCanaries(value) {
  const serialized = JSON.stringify(value);
  for (const canary of NESTED_CANARIES) {
    assert.equal(serialized.includes(canary), false, `nested canary leaked: ${canary}`);
  }
}

test("real-like 299-entry snapshot with 162 details.calls counts all nested calls and keeps ATIF valid", async () => {
  const dir = await createTempDir();
  try {
    const entries = [];
    entries.push(inputEntry(0));
    // 49 tool-results whose details.calls lengths sum to 162 (3 each + 1 for the first 15).
    for (let i = 0; i < 49; i += 1) {
      const count = 3 + (i < 15 ? 1 : 0);
      entries.push(
        toolResultEntry(i + 1, {
          details: {
            calls: canaryCalls(count, ["ok", "error", "ok"]),
            fullOutputPath: "/tmp/PI_AUDIT_NESTED_OUTPUT",
          },
        }),
      );
    }
    // Fill to 299 entries with user/assistant entries; only the final assistant is a final stop.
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
    for (const entry of toolResults) {
      assert.deepEqual(Object.keys(entry.nested).sort(), ["complete", "count", "present"]);
      assert.equal(entry.nested.present, true);
      assert.equal(entry.nested.complete, true);
      assert.ok(entry.nested.count >= 3 && entry.nested.count <= 4);
      nestedSum += entry.nested.count;
    }
    assert.equal(nestedSum, 162);
    for (const entry of thread.entries) {
      if (entry.kind !== "pi.tool-result") assert.equal(Object.hasOwn(entry, "nested"), false);
    }

    const summary = summarizeNested(thread.entries);
    assert.deepEqual(summary, { callCount: 162, incompleteCount: 0 });
    const facts = computeMetrics(result);
    const byId = new Map(facts.metrics.map((metric) => [metric.id, metric]));
    assert.equal(byId.get(`thread:${fixture.rootId}:nested.callCount`).value, 162);
    assert.equal(byId.get(`thread:${fixture.rootId}:nested.callCount`).state, "observed");
    assert.equal(byId.get(`thread:${fixture.rootId}:nested.callCount`).method, "sum-nested-count-v1");
    assert.equal(byId.get(`thread:${fixture.rootId}:nested.incompleteCount`).value, 0);
    assert.equal(byId.get("total:nested.callCount").value, 162);
    assert.equal(byId.get("total:nested.callCount").state, "observed");
    assert.equal(byId.get("total:nested.incompleteCount").value, 0);
    const phases = facts.threads.find((item) => item.id === fixture.rootId).phases;
    assert.equal(phases.length, 1);
    assert.equal(byId.get(`phase:${fixture.rootId}:phase-1:nested.callCount`).value, 162);
    assert.equal(byId.get(`phase:${fixture.rootId}:phase-1:nested.callCount`).state, "observed");

    const ndjson = encodeAuditAtif(result, facts);
    assert.deepEqual(validateAtifAuditDocument(ndjson), { ok: true });
    const decoded = decodeAtifAuditDocument(ndjson);
    assert.equal(decoded.ok, true);
    const decodedThread = decoded.document.audit.threads.find((item) => item.id === fixture.rootId);
    assert.equal(
      decodedThread.entries
        .filter((entry) => entry.kind === "pi.tool-result")
        .reduce((sum, entry) => sum + entry.nested.count, 0),
      162,
    );
    for (const canary of NESTED_CANARIES) assert.equal(ndjson.includes(canary), false);

    const again = await readThreads(fixture, [fixture.rootId]);
    assert.equal(JSON.stringify(again), JSON.stringify(result), "repeated reads must be deterministic");
  } finally {
    await removeDir(dir);
  }
});

test("details.calls, nestedCalls, both shapes, empty, absence and incomplete states stay distinct", async () => {
  const dir = await createTempDir();
  try {
    const detailsCalls = (statuses) => ({ calls: statuses.map((status) => ({ status })) });
    const entries = [
      toolResultEntry(0), // absence: neither shape
      toolResultEntry(1, { details: { fullOutputPath: "/tmp/PI_AUDIT_NESTED_OUTPUT" } }), // absence: details without calls
      toolResultEntry(2, { details: { calls: [] } }), // explicit empty
      toolResultEntry(3, { details: detailsCalls(["ok", "error"]) }), // complete
      toolResultEntry(4, { details: detailsCalls(["ok", "cancelled"]) }), // incomplete
      toolResultEntry(5, { details: detailsCalls(["running"]) }), // incomplete
      toolResultEntry(6, { details: detailsCalls(["unfinished"]) }), // incomplete
      // Both shapes: native nestedCalls wins, details.calls is not added (no double count).
      toolResultEntry(7, {
        nestedCalls: {
          calls: [
            { id: "n1", name: "PI_AUDIT_NESTED_CANARY_NAME", status: "ok" },
            { id: "n2", name: "bash", status: "ok" },
            { id: "n3", name: "read", status: "ok" },
          ],
          complete: false,
        },
        details: { calls: canaryCalls(5, ["ok"]) },
      }),
      // Both present with explicit empty native record: still precedence, count 0.
      toolResultEntry(8, {
        nestedCalls: { calls: [], complete: true },
        details: { calls: canaryCalls(2, ["ok"]) },
      }),
      // Native nestedCalls only.
      toolResultEntry(9, {
        nestedCalls: {
          calls: [
            { id: "n4", name: "bash", status: "ok" },
            { id: "n5", name: "bash", status: "error" },
          ],
          complete: true,
        },
      }),
      toolResultEntry(10, { details: detailsCalls(["error"]) }),
    ];
    const fixture = await buildSnapshot(dir, { name: "shapes.sqlite", entries });
    const result = await readThreads(fixture, [fixture.rootId]);
    assertNormalizedShape(result);
    assertNoNestedCanaries(result);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.issues, []);
    assert.equal(result.threads[0].truncation.entriesFields, false);
    const byId = new Map(result.threads[0].entries.map((entry) => [entry.id, entry]));
    const nested = fixture.entryIds.map((id) => byId.get(id).nested);
    assert.deepEqual(nested, [
      null,
      null,
      { present: true, complete: true, count: 0 },
      { present: true, complete: true, count: 2 },
      { present: true, complete: false, count: 2 },
      { present: true, complete: false, count: 1 },
      { present: true, complete: false, count: 1 },
      { present: true, complete: false, count: 3 },
      { present: true, complete: true, count: 0 },
      { present: true, complete: true, count: 2 },
      { present: true, complete: true, count: 1 },
    ]);

    assert.deepEqual(summarizeNested(result.threads[0].entries), { callCount: 12, incompleteCount: 4 });
    const facts = computeMetrics(result);
    const byMetric = new Map(facts.metrics.map((metric) => [metric.id, metric]));
    assert.equal(byMetric.get(`thread:${fixture.rootId}:nested.callCount`).value, 12);
    assert.equal(byMetric.get(`thread:${fixture.rootId}:nested.incompleteCount`).value, 4);
    assert.equal(byMetric.get("total:nested.callCount").value, 12);
    assert.equal(byMetric.get("total:nested.incompleteCount").value, 4);
    assert.equal(JSON.stringify(facts).includes("PI_AUDIT_NESTED_CANARY"), false);
  } finally {
    await removeDir(dir);
  }
});

test("malformed and unknown nested statuses are explicit unknown/truncated; counts cap at 10000", async () => {
  const dir = await createTempDir();
  try {
    const entries = [
      toolResultEntry(0, { details: { calls: "not-an-array" } }),
      toolResultEntry(1, { details: { calls: [null] } }),
      toolResultEntry(2, { details: { calls: [{ status: "future-status" }] } }),
      toolResultEntry(3, { details: { calls: [{}] } }),
      toolResultEntry(4, { details: "PI_AUDIT_NESTED_CANARY_DETAILS" }),
      toolResultEntry(5, {
        details: {
          calls: Array.from({ length: 10005 }, (_, index) => ({
            id: index + 1,
            name: "PI_AUDIT_NESTED_CANARY_NAME",
            args: "PI_AUDIT_NESTED_CANARY_ARGS",
            status: "ok",
          })),
        },
      }),
      toolResultEntry(6, { nestedCalls: "PI_AUDIT_NESTED_CANARY_NESTED_CALLS" }),
      toolResultEntry(7, { nestedCalls: { calls: [], complete: "yes" } }),
      toolResultEntry(8, {
        nestedCalls: {
          calls: Array.from({ length: 10005 }, () => ({ name: "PI_AUDIT_NESTED_CANARY_NAME" })),
          complete: true,
        },
      }),
    ];
    const fixture = await buildSnapshot(dir, { name: "malformed.sqlite", entries });
    const result = await readThreads(fixture, [fixture.rootId]);
    assertNormalizedShape(result);
    assertNoNestedCanaries(result);
    assert.equal(result.status, "partial");
    assert.deepEqual(result.issues, [{ code: "ENTRY_FIELDS_TRUNCATED" }]);
    assert.equal(result.threads[0].truncation.entriesFields, true);
    const byId = new Map(result.threads[0].entries.map((entry) => [entry.id, entry]));
    const nested = fixture.entryIds.map((id) => byId.get(id).nested);
    assert.deepEqual(nested, [
      null,
      { present: true, complete: null, count: 1 },
      { present: true, complete: null, count: 1 },
      { present: true, complete: null, count: 1 },
      null,
      { present: true, complete: true, count: 10000 },
      null,
      { present: true, complete: null, count: 0 },
      { present: true, complete: true, count: 10000 },
    ]);
    assert.deepEqual(summarizeNested(result.threads[0].entries), {
      callCount: 20003,
      incompleteCount: 0,
    });
    const facts = computeMetrics(result);
    const byMetric = new Map(facts.metrics.map((metric) => [metric.id, metric]));
    assert.equal(byMetric.get(`thread:${fixture.rootId}:nested.callCount`).value, 20003);
    assert.equal(byMetric.get("total:nested.callCount").value, 20003);
    assert.equal(JSON.stringify(facts).includes("PI_AUDIT_NESTED_CANARY"), false);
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
    assert.deepEqual(fork.entries[0].nested, { present: true, complete: true, count: 2 });
    assert.deepEqual(summarizeNested(root.entries), { callCount: 4, incompleteCount: 0 });
    assert.deepEqual(summarizeNested(fork.entries), { callCount: 2, incompleteCount: 0 });
    const facts = computeMetrics(result);
    const byId = new Map(facts.metrics.map((metric) => [metric.id, metric]));
    assert.equal(byId.get(`thread:${fixture.rootId}:nested.callCount`).value, 4);
    assert.equal(byId.get(`thread:${fixture.forkId}:nested.callCount`).value, 2);
    assert.equal(byId.get("total:nested.callCount").value, 6);
    const ndjson = encodeAuditAtif(result, facts);
    assert.deepEqual(validateAtifAuditDocument(ndjson), { ok: true });
    assert.equal(decodeAtifAuditDocument(ndjson).ok, true);
  } finally {
    await removeDir(dir);
  }
});
