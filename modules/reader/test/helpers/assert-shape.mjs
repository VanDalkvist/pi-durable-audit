import assert from "node:assert/strict";

const USAGE_KEYS = [
  "cacheRead",
  "cacheWrite",
  "costTotal",
  "input",
  "output",
  "reasoning",
  "totalFromProvider",
  "totalTokens",
];
const ENTRY_BASE = ["durationMs", "id", "kind", "timestamp"];
const ENTRY_EXTRA = {
  "pi.assistant": ["error", "stopReason", "toolCalls", "usage"],
  "pi.tool-result": ["isError", "nested", "toolCallId", "toolName"],
  "pi.system": ["sectionCount", "toolsAdded", "toolsRemoved"],
  "pi.compaction": ["head", "reason"],
  "pi.reset": ["hadHandoff"],
  "pi.user": [],
  "pi.harness.input": ["authorConversationId", "authorKind", "authorMain", "authorOutcome"],
  unknown: [],
};
const ROLES = ["main", "reviewer", "worker", "unknown"];
const STOP_REASONS = ["pending", "stop", "length", "toolUse", "error", "aborted", "deferred", "unknown"];
const COMPACTION_REASONS = ["manual", "threshold", "overflow", "unknown"];
const TASK_STATUSES = [
  "pending",
  "running",
  "waiting",
  "sleeping",
  "completing",
  "terminal",
  "completed",
  "failed",
  "aborted",
  "cancelled",
  "unknown",
];

function keys(object) {
  return Object.keys(object).sort();
}

const MAX_RFC3339_MS = 253402300799999;
const TOKEN_FIELDS = ["input", "output", "cacheRead", "cacheWrite", "reasoning", "totalTokens"];

export function assertPrintable(value) {
  assert.equal(typeof value, "string");
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    assert.ok(code > 0x1f && code !== 0x7f, "C0 control/DEL leaked into metadata string");
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      assert.ok(next >= 0xdc00 && next <= 0xdfff, "lone high surrogate leaked");
      index += 1;
    } else {
      assert.ok(!(code >= 0xdc00 && code <= 0xdfff), "lone low surrogate leaked");
    }
  }
}

export function assertUsageShape(usage) {
  assert.deepEqual(keys(usage), USAGE_KEYS);
  for (const field of TOKEN_FIELDS) {
    const value = usage[field];
    assert.ok(
      value === null || (Number.isSafeInteger(value) && value >= 0),
      `${field}: expected null or non-negative safe integer`,
    );
  }
  assert.ok(
    usage.costTotal === null || (typeof usage.costTotal === "number" && Number.isFinite(usage.costTotal) && usage.costTotal >= 0),
  );
  assert.ok(usage.totalFromProvider === null || typeof usage.totalFromProvider === "boolean");
}

export function assertEntryShape(entry) {
  assert.ok(Object.hasOwn(ENTRY_EXTRA, entry.kind), `unexpected kind ${entry.kind}`);
  const allowed = [...ENTRY_BASE, ...ENTRY_EXTRA[entry.kind]];
  assert.deepEqual(keys(entry), allowed.sort(), `unexpected entry keys for kind ${entry.kind}`);
  assert.equal(typeof entry.id, "string");
  assertPrintable(entry.id);
  assert.ok(/^\S{1,64}$/.test(entry.id));
  assert.ok(
    entry.timestamp === null ||
      (Number.isSafeInteger(entry.timestamp) && entry.timestamp >= 0 && entry.timestamp <= MAX_RFC3339_MS),
  );
  assert.ok(
    entry.durationMs === null ||
      (typeof entry.durationMs === "number" && Number.isFinite(entry.durationMs) && entry.durationMs >= 0),
  );
  if (entry.kind === "pi.assistant") {
    if (entry.usage !== null) assertUsageShape(entry.usage);
    assert.ok(Array.isArray(entry.toolCalls));
    for (const call of entry.toolCalls) {
      assert.deepEqual(keys(call), ["id", "name"]);
      assertPrintable(call.id);
      assertPrintable(call.name);
      assert.ok(call.id.length >= 1 && call.id.length <= 128);
      assert.ok(call.name.length >= 1 && call.name.length <= 128);
    }
    assert.equal(typeof entry.error, "boolean");
    assert.ok(entry.stopReason === null || STOP_REASONS.includes(entry.stopReason));
  }
  if (entry.kind === "pi.tool-result") {
    assert.ok(entry.toolCallId === null || typeof entry.toolCallId === "string");
    assert.ok(entry.toolName === null || typeof entry.toolName === "string");
    if (entry.toolCallId !== null) assertPrintable(entry.toolCallId);
    if (entry.toolName !== null) assertPrintable(entry.toolName);
    assert.ok(entry.isError === null || typeof entry.isError === "boolean");
    if (entry.nested !== null) {
      assert.deepEqual(keys(entry.nested), [
        "ambiguous",
        "complete",
        "count",
        "errorCount",
        "incompleteCallCount",
        "malformed",
        "okCount",
        "present",
        "source",
        "unknownStatusCount",
      ]);
      assert.equal(entry.nested.present, true);
      assert.ok(entry.nested.complete === null || typeof entry.nested.complete === "boolean");
      assert.ok(["nestedCalls", "details.calls", "both", "unknown"].includes(entry.nested.source));
      assert.equal(typeof entry.nested.ambiguous, "boolean");
      assert.equal(typeof entry.nested.malformed, "boolean");
      for (const field of [
        "count",
        "okCount",
        "errorCount",
        "incompleteCallCount",
        "unknownStatusCount",
      ]) {
        assert.ok(Number.isInteger(entry.nested[field]) && entry.nested[field] >= 0 && entry.nested[field] <= 10000);
      }
      assert.equal(
        entry.nested.okCount +
          entry.nested.errorCount +
          entry.nested.incompleteCallCount +
          entry.nested.unknownStatusCount,
        entry.nested.count,
      );
    }
  }
  if (entry.kind === "pi.harness.input") {
    assert.ok(["person", "agent", "subagent", "conversation", "plugin", "unknown"].includes(entry.authorKind));
    assert.equal(typeof entry.authorMain, "boolean");
    if (entry.authorMain) assert.equal(entry.authorKind, "conversation");
    assert.ok(entry.authorOutcome === null || ["answered", "failed", "stopped"].includes(entry.authorOutcome));
    if (entry.authorOutcome !== null) assert.equal(entry.authorKind, "subagent");
    assert.ok(
      entry.authorConversationId === null ||
        /^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.authorConversationId),
    );
    if (entry.authorConversationId !== null) {
      assert.ok(entry.authorKind === "conversation" || entry.authorKind === "subagent");
    }
  }
  if (entry.kind === "pi.system") {
    assert.ok(Number.isInteger(entry.sectionCount) && entry.sectionCount >= 0 && entry.sectionCount <= 64);
    for (const field of ["toolsAdded", "toolsRemoved"]) {
      assert.ok(Array.isArray(entry[field]));
      for (const value of entry[field]) {
        assert.equal(typeof value, "string");
        assertPrintable(value);
      }
    }
  }
  if (entry.kind === "pi.compaction") {
    assert.ok(entry.reason === null || COMPACTION_REASONS.includes(entry.reason));
    assert.ok(entry.head === null || typeof entry.head === "string");
    if (entry.head !== null) assertPrintable(entry.head);
  }
  if (entry.kind === "pi.reset") assert.equal(typeof entry.hadHandoff, "boolean");
}

export function assertNormalizedShape(result, { allowEmptyThreads = false } = {}) {
  assert.deepEqual(keys(result), ["bounds", "formatVersion", "issues", "source", "status", "threads"]);
  assert.equal(result.formatVersion, 1);
  assert.ok(["ok", "partial", "unsupported"].includes(result.status));
  assert.ok(Array.isArray(result.issues));
  for (const issue of result.issues) {
    assert.deepEqual(keys(issue), ["code"]);
    assert.equal(typeof issue.code, "string");
    assert.ok(!issue.code.includes("/"));
  }
  assert.deepEqual(keys(result.bounds), ["maxEntriesPerThread", "maxTasksPerThread", "maxThreads"]);
  assert.ok(Number.isInteger(result.bounds.maxThreads) && result.bounds.maxThreads >= 1 && result.bounds.maxThreads <= 16);
  assert.ok(
    Number.isInteger(result.bounds.maxEntriesPerThread) &&
      result.bounds.maxEntriesPerThread >= 1 &&
      result.bounds.maxEntriesPerThread <= 500,
  );
  assert.ok(
    Number.isInteger(result.bounds.maxTasksPerThread) &&
      result.bounds.maxTasksPerThread >= 1 &&
      result.bounds.maxTasksPerThread <= 512,
  );
  assert.deepEqual(keys(result.source), [
    "completeness",
    "inputFormatVersion",
    "inputSha256",
    "kind",
    "storeSchemaVersion",
  ]);
  assert.ok(["pi-roam-worker-snapshot", "pi-durable-session", "synthetic-fixture"].includes(result.source.kind));
  assert.ok(["pi-roam-1.12.0", "pi-durable-1.12.0", "unknown"].includes(result.source.inputFormatVersion));
  assert.equal(result.source.storeSchemaVersion, "unknown");
  assert.ok(["complete", "partial", "unknown"].includes(result.source.completeness));
  assert.ok(
    result.source.inputSha256 === null ||
      (typeof result.source.inputSha256 === "string" && /^[0-9a-f]{64}$/.test(result.source.inputSha256)),
  );
  if (!allowEmptyThreads) assert.ok(result.threads.length > 0);
  for (const thread of result.threads) {
    const threadKeys = keys(thread).filter((key) => key !== "ownerConversationId");
    assert.deepEqual(threadKeys, [
      "completeness",
      "entries",
      "id",
      "ledger",
      "parentId",
      "present",
      "role",
      "tasks",
      "truncation",
    ]);
    if (Object.hasOwn(thread, "ownerConversationId")) {
      assert.ok(
        thread.ownerConversationId === null ||
          (typeof thread.ownerConversationId === "string" &&
            /^[a-z0-9][a-z0-9-]{0,63}$/.test(thread.ownerConversationId)),
      );
    }
    assert.equal(typeof thread.id, "string");
    assert.ok(/^[a-z0-9][a-z0-9-]{0,63}$/.test(thread.id));
    assert.ok(ROLES.includes(thread.role));
    assert.ok(thread.parentId === null || typeof thread.parentId === "string");
    assert.equal(typeof thread.present, "boolean");
    assert.ok(["complete", "partial", "unknown"].includes(thread.completeness));
    const truncationKeys = keys(thread.truncation);
    assert.deepEqual(
      truncationKeys,
      thread.truncation.tasksFields === undefined
        ? ["entries", "entriesFields", "ledger", "tasks", "unknownKind"]
        : ["entries", "entriesFields", "ledger", "tasks", "tasksFields", "unknownKind"],
    );
    for (const flag of Object.values(thread.truncation)) assert.equal(typeof flag, "boolean");
    assert.ok(Array.isArray(thread.entries));
    assert.ok(Array.isArray(thread.tasks));
    for (const entry of thread.entries) assertEntryShape(entry);
    for (const task of thread.tasks) {
      assert.deepEqual(keys(task), [
        "abortRequested",
        "background",
        "endedAt",
        "id",
        "startedAt",
        "status",
      ]);
      assert.equal(typeof task.id, "string");
      assertPrintable(task.id);
      assert.ok(/^\S{1,64}$/.test(task.id));
      assert.ok(TASK_STATUSES.includes(task.status));
      assert.ok(
        task.startedAt === null ||
          (Number.isSafeInteger(task.startedAt) && task.startedAt >= 0 && task.startedAt <= MAX_RFC3339_MS),
      );
      assert.ok(
        task.endedAt === null ||
          (Number.isSafeInteger(task.endedAt) && task.endedAt >= 0 && task.endedAt <= MAX_RFC3339_MS),
      );
      assert.ok(task.abortRequested === null || typeof task.abortRequested === "boolean");
      assert.ok(task.background === null || typeof task.background === "boolean");
    }
    if (thread.ledger !== null) {
      assert.deepEqual(keys(thread.ledger), [
        "comparableToEntries",
        "modelUsages",
        "present",
        "timeKnown",
        "toolUsages",
      ]);
      assert.equal(thread.ledger.present, true);
      assert.equal(thread.ledger.timeKnown, false);
      assert.equal(thread.ledger.comparableToEntries, false);
      for (const usage of thread.ledger.modelUsages) assertUsageShape(usage);
      for (const usage of thread.ledger.toolUsages) assertUsageShape(usage);
    }
  }
}

export function assertNoCanaries(value, canaries) {
  const serialized = JSON.stringify(value);
  for (const canary of canaries) {
    assert.equal(serialized.includes(canary), false, `leaked canary ${canary}`);
  }
}

export function assertNoNegativeNumbers(value, path = "root") {
  if (typeof value === "number") {
    assert.ok(value >= 0, `negative number at ${path}: ${value}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoNegativeNumbers(item, `${path}[${index}]`));
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      assertNoNegativeNumbers(item, `${path}.${key}`);
    }
  }
}
