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
  "pi.system": ["sectionKeys", "toolsAdded", "toolsRemoved"],
  "pi.compaction": ["head", "reason"],
  "pi.reset": ["hadHandoff"],
  "pi.user": [],
  "pi.harness.input": [],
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

export function assertUsageShape(usage) {
  assert.deepEqual(keys(usage), USAGE_KEYS);
  for (const field of ["input", "output", "cacheRead", "cacheWrite", "reasoning", "totalTokens", "costTotal"]) {
    assert.ok(usage[field] === null || (typeof usage[field] === "number" && usage[field] >= 0), field);
  }
  assert.ok(usage.totalFromProvider === null || typeof usage.totalFromProvider === "boolean");
}

export function assertEntryShape(entry) {
  assert.ok(Object.hasOwn(ENTRY_EXTRA, entry.kind), `unexpected kind ${entry.kind}`);
  const allowed = [...ENTRY_BASE, ...ENTRY_EXTRA[entry.kind]];
  assert.deepEqual(keys(entry), allowed.sort(), `unexpected entry keys for kind ${entry.kind}`);
  assert.equal(typeof entry.id, "string");
  assert.ok(entry.timestamp === null || (typeof entry.timestamp === "number" && entry.timestamp >= 0));
  assert.ok(entry.durationMs === null || (typeof entry.durationMs === "number" && entry.durationMs >= 0));
  if (entry.kind === "pi.assistant") {
    if (entry.usage !== null) assertUsageShape(entry.usage);
    assert.ok(Array.isArray(entry.toolCalls));
    for (const call of entry.toolCalls) {
      assert.deepEqual(keys(call), ["id", "name"]);
      assert.equal(typeof call.id, "string");
      assert.equal(typeof call.name, "string");
    }
    assert.equal(typeof entry.error, "boolean");
    assert.ok(entry.stopReason === null || STOP_REASONS.includes(entry.stopReason));
  }
  if (entry.kind === "pi.tool-result") {
    assert.ok(entry.toolCallId === null || typeof entry.toolCallId === "string");
    assert.ok(entry.toolName === null || typeof entry.toolName === "string");
    assert.ok(entry.isError === null || typeof entry.isError === "boolean");
    if (entry.nested !== null) {
      assert.deepEqual(keys(entry.nested), ["complete", "count", "present"]);
      assert.equal(entry.nested.present, true);
      assert.ok(entry.nested.complete === null || typeof entry.nested.complete === "boolean");
      assert.ok(Number.isInteger(entry.nested.count) && entry.nested.count >= 0);
    }
  }
  if (entry.kind === "pi.system") {
    for (const field of ["sectionKeys", "toolsAdded", "toolsRemoved"]) {
      assert.ok(Array.isArray(entry[field]));
      for (const value of entry[field]) assert.equal(typeof value, "string");
    }
  }
  if (entry.kind === "pi.compaction") {
    assert.ok(entry.reason === null || COMPACTION_REASONS.includes(entry.reason));
    assert.ok(entry.head === null || typeof entry.head === "string");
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
      result.bounds.maxTasksPerThread <= 64,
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
    assert.deepEqual(keys(thread), [
      "completeness",
      "entries",
      "id",
      "ledger",
      "parentId",
      "present",
      "role",
      "tasks",
    ]);
    assert.equal(typeof thread.id, "string");
    assert.ok(/^[a-z0-9][a-z0-9-]{0,63}$/.test(thread.id));
    assert.ok(ROLES.includes(thread.role));
    assert.ok(thread.parentId === null || typeof thread.parentId === "string");
    assert.equal(typeof thread.present, "boolean");
    assert.ok(["complete", "partial", "unknown"].includes(thread.completeness));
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
      assert.ok(TASK_STATUSES.includes(task.status));
      assert.ok(task.startedAt === null || (typeof task.startedAt === "number" && task.startedAt >= 0));
      assert.ok(task.endedAt === null || (typeof task.endedAt === "number" && task.endedAt >= 0));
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
