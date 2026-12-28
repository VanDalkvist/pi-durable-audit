import assert from "node:assert/strict";
import test from "node:test";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CANARIES,
  CANARY_LIST,
  buildSyntheticSnapshot,
  createTempDir,
  mutateConversationRecord,
  mutateEntryRecord,
  mutateTaskRecord,
  mutateUsageDocument,
  removeDir,
} from "./helpers/fixtures.mjs";
import {
  assertNoCanaries,
  assertNoNegativeNumbers,
  assertNormalizedShape,
} from "./helpers/assert-shape.mjs";
import { readFrozenSnapshot } from "../index.mjs";

const LIMITS = { maxThreads: 4, maxEntriesPerThread: 100, maxTasksPerThread: 10 };

async function readFixture(fixture, overrides = {}) {
  const result = await readFrozenSnapshot({
    snapshotPath: fixture.dbPath,
    allow: { threadIds: [fixture.mainId, fixture.forkId], roles: { [fixture.mainId]: "main" } },
    limits: LIMITS,
    ...overrides,
  });
  assertNormalizedShape(result);
  return result;
}

test("entry and task limits truncate deterministically and flag only what was cut", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const full = await readFixture(fixture);
    assert.equal(full.status, "ok");
    assert.equal(full.issues.length, 0);

    const exact = await readFixture(fixture, {
      limits: { maxThreads: 4, maxEntriesPerThread: 11, maxTasksPerThread: 2 },
    });
    assert.equal(exact.status, "ok");
    assert.equal(exact.threads[0].entries.length, 11);
    assert.equal(exact.threads[0].tasks.length, 2);

    const truncatedEntries = await readFixture(fixture, {
      limits: { maxThreads: 4, maxEntriesPerThread: 10, maxTasksPerThread: 10 },
    });
    assert.equal(truncatedEntries.status, "partial");
    assert.equal(truncatedEntries.source.completeness, "partial");
    assert.deepEqual(truncatedEntries.issues, [{ code: "ENTRIES_TRUNCATED" }]);
    assert.equal(truncatedEntries.threads[0].completeness, "partial");
    assert.equal(truncatedEntries.threads[0].entries.length, 10);
    assert.deepEqual(truncatedEntries.threads[0].truncation, {
      entries: true,
      entriesFields: false,
      unknownKind: false,
      tasks: false,
      ledger: false,
    });
    assert.deepEqual(truncatedEntries.threads[1].truncation, {
      entries: false,
      entriesFields: false,
      unknownKind: false,
      tasks: false,
      ledger: false,
    });
    assert.deepEqual(
      truncatedEntries.threads[0].entries.map((entry) => entry.id),
      full.threads[0].entries.slice(0, 10).map((entry) => entry.id),
    );
    assert.equal(truncatedEntries.threads[1].completeness, "complete");

    const truncatedTasks = await readFixture(fixture, {
      limits: { maxThreads: 4, maxEntriesPerThread: 100, maxTasksPerThread: 1 },
    });
    assert.equal(truncatedTasks.status, "partial");
    assert.deepEqual(truncatedTasks.issues, [{ code: "TASKS_TRUNCATED" }]);
    assert.equal(truncatedTasks.threads[0].completeness, "partial");
    assert.equal(truncatedTasks.threads[0].tasks.length, 1);
    assert.equal(truncatedTasks.threads[0].tasks[0].id, fixture.taskIds.main[0]);
    assert.deepEqual(truncatedTasks.threads[0].truncation, {
      entries: false,
      entriesFields: false,
      unknownKind: false,
      tasks: true,
      ledger: false,
    });
    // Entries, usage and ledger stay complete when only tasks were cut at the bound.
    assert.deepEqual(truncatedTasks.threads[0].entries, full.threads[0].entries);
    assert.deepEqual(truncatedTasks.threads[0].ledger, full.threads[0].ledger);
    assert.equal(truncatedTasks.threads[0].entries.every((entry) => entry.timestamp !== null || entry.kind === "pi.reset"), true);
    assert.equal(truncatedTasks.threads[1].completeness, "complete");
    assert.equal(truncatedTasks.threads[1].tasks.length, 1);
    assert.deepEqual(truncatedTasks.threads[1].truncation, {
      entries: false,
      entriesFields: false,
      unknownKind: false,
      tasks: false,
      ledger: false,
    });

    const both = await readFixture(fixture, {
      limits: { maxThreads: 4, maxEntriesPerThread: 10, maxTasksPerThread: 1 },
    });
    assert.deepEqual(
      both.issues.map((issue) => issue.code),
      ["ENTRIES_TRUNCATED", "TASKS_TRUNCATED"],
    );
    assert.deepEqual(both.threads[0].truncation, {
      entries: true,
      entriesFields: false,
      unknownKind: false,
      tasks: true,
      ledger: false,
    });
  } finally {
    await removeDir(dir);
  }
});

test("missing allowlisted thread is unknown with an issue, never an empty success", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const result = await readFixture(fixture, {
      allow: {
        threadIds: [fixture.mainId, "999999"],
        roles: { [fixture.mainId]: "main", "999999": "worker" },
      },
    });
    assert.equal(result.status, "partial");
    assert.equal(result.source.completeness, "partial");
    assert.deepEqual(result.issues, [{ code: "ALLOWED_THREAD_NOT_FOUND" }]);
    const main = result.threads.find((thread) => thread.id === fixture.mainId);
    assert.equal(main.completeness, "complete");
    assert.equal(main.present, true);
    const missing = result.threads.find((thread) => thread.id === "999999");
    assert.deepEqual(missing, {
      id: "999999",
      role: "worker",
      parentId: null,
      ownerConversationId: null,
      present: false,
      completeness: "unknown",
      truncation: { entries: false, entriesFields: false, unknownKind: false, tasks: false, ledger: false },
      entries: [],
      tasks: [],
      ledger: null,
    });
  } finally {
    await removeDir(dir);
  }
});


test("unknown entry kind marks only its thread partial and never leaks the raw kind", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const baseline = await readFixture(fixture);
    const rawKind = "pi.future.PI_AUDIT_CANARY_KIND";
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.inputPlugin), (record) => {
      record.kind = rawKind;
    });
    const result = await readFixture(fixture);
    assert.equal(result.status, "partial");
    assert.deepEqual(result.issues, [{ code: "UNKNOWN_ENTRY_KIND" }]);
    const main = result.threads.find((thread) => thread.id === fixture.mainId);
    const fork = result.threads.find((thread) => thread.id === fixture.forkId);
    assert.equal(main.completeness, "partial");
    assert.equal(fork.completeness, "complete");
    assert.deepEqual(main.truncation, {
      entries: false,
      entriesFields: false,
      unknownKind: true,
      tasks: false,
      ledger: false,
    });
    assert.deepEqual(fork.truncation, {
      entries: false,
      entriesFields: false,
      unknownKind: false,
      tasks: false,
      ledger: false,
    });
    assert.equal(main.entries.length, baseline.threads[0].entries.length);
    const unknown = main.entries.find((entry) => entry.id === fixture.entryIds.inputPlugin);
    assert.equal(unknown.kind, "unknown");
    assert.deepEqual(Object.keys(unknown).sort(), ["durationMs", "id", "kind", "timestamp"]);
    assert.equal(JSON.stringify(result).includes(rawKind), false);
    assertNoCanaries(result, CANARY_LIST);
  } finally {
    await removeDir(dir);
  }
});

test("unknown record fields are ignored safely and do not change metadata output", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const baseline = await readFixture(fixture);
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.inputPlugin), (record) => {
      record.unknownTopLevel = CANARIES.foreignSecret;
      record.data = { ...(record.data ?? {}), unknownNested: CANARIES.foreignSecret };
      record.model[0].unknownMessageField = CANARIES.foreignSecret;
    });
    const result = await readFixture(fixture);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.threads, baseline.threads);
    assertNoCanaries(result, CANARY_LIST);
  } finally {
    await removeDir(dir);
  }
});

test("manual task flags, invalid task status and invalid parent ids stay safe and explicit", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    mutateTaskRecord(fixture.dbPath, Number(fixture.taskIds.main[0]), (record) => {
      record.state.status = "/Users/PI_AUDIT_CANARY_TASK_STATUS";
      record.abortRequested = false;
      record.background = "yes";
    });
    mutTask2(fixture);
    mutateConversationRecord(fixture.dbPath, Number(fixture.forkId), (record) => {
      record.parent.conversationId = "UPPER_BAD_PARENT";
    });
    const result = await readFixture(fixture);
    assert.equal(result.status, "partial");
    assert.ok(result.issues.some((issue) => issue.code === "ENTRY_FIELDS_TRUNCATED"));
    const main = result.threads.find((thread) => thread.id === fixture.mainId);
    const fork = result.threads.find((thread) => thread.id === fixture.forkId);
    assert.equal(main.completeness, "partial");
    assert.equal(fork.completeness, "partial");
    assert.deepEqual(main.truncation, {
      entries: false,
      entriesFields: false,
      unknownKind: false,
      tasks: true,
      tasksFields: true,
      ledger: false,
    });
    assert.deepEqual(fork.truncation, {
      entries: false,
      entriesFields: true,
      unknownKind: false,
      tasks: false,
      ledger: false,
    });
    assert.equal(fork.parentId, null);
    const tasks = new Map(main.tasks.map((task) => [task.id, task]));
    assert.equal(tasks.get(fixture.taskIds.main[0]).status, "unknown");
    assert.equal(tasks.get(fixture.taskIds.main[0]).abortRequested, false);
    assert.equal(tasks.get(fixture.taskIds.main[0]).background, null);
    assert.equal(tasks.get(fixture.taskIds.main[1]).status, "unknown");
    assert.equal(tasks.get(fixture.taskIds.main[1]).abortRequested, true);
    assert.equal(tasks.get(fixture.taskIds.main[1]).background, true);
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes("PI_AUDIT_CANARY_TASK_STATUS"), false);
    assert.equal(serialized.includes("UPPER_BAD_PARENT"), false);
    assert.equal(serialized.includes("future-status"), false);
  } finally {
    await removeDir(dir);
  }
});

function mutTask2(fixture) {
  mutateTaskRecord(fixture.dbPath, Number(fixture.taskIds.main[1]), (record) => {
    record.state.status = "future-status";
    record.abortRequested = true;
    record.background = true;
  });
}

test("negative timestamps, usage numbers, task times and ledger values become null with partial", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.user), (record) => {
      record.model[0].timestamp = -5;
      record.model[0].durationMs = -1;
    });
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.assistant), (record) => {
      record.model[0].usage.input = -3;
      record.model[0].usage.cost.total = -0.5;
    });
    mutateTaskRecord(fixture.dbPath, Number(fixture.taskIds.main[0]), (record) => {
      record.startedAt = -5;
    });
    mutateUsageDocument(fixture.dbPath, Number(fixture.mainId), (value) => {
      value.models["synthetic-provider/synthetic-model"].input = -3;
      value.models["synthetic-provider/synthetic-model"].cost.total = -0.5;
    });
    const result = await readFixture(fixture, {
      allow: { threadIds: [fixture.mainId], roles: { [fixture.mainId]: "main" } },
    });
    assert.equal(result.status, "partial");
    assert.equal(result.source.completeness, "partial");
    assert.ok(result.issues.some((issue) => issue.code === "ENTRY_FIELDS_TRUNCATED"));
    assert.ok(result.issues.some((issue) => issue.code === "LEDGER_TRUNCATED"));
    assertNoNegativeNumbers(result);
    const thread = result.threads[0];
    assert.equal(thread.completeness, "partial");
    assert.deepEqual(thread.truncation, {
      entries: false,
      entriesFields: true,
      unknownKind: false,
      tasks: true,
      tasksFields: true,
      ledger: true,
    });

    const user = thread.entries.find((entry) => entry.id === fixture.entryIds.user);
    assert.equal(user.timestamp, null);
    assert.equal(user.durationMs, null);

    const assistant = thread.entries.find((entry) => entry.id === fixture.entryIds.assistant);
    assert.equal(assistant.usage.input, null);
    assert.equal(assistant.usage.costTotal, null);
    assert.equal(assistant.usage.output, 50);
    assert.equal(assistant.usage.totalTokens, 165);

    const task = thread.tasks.find((item) => item.id === fixture.taskIds.main[0]);
    assert.equal(task.startedAt, null);
    assert.equal(task.endedAt, 1766900000200);

    assert.equal(thread.ledger.modelUsages[0].input, null);
    assert.equal(thread.ledger.modelUsages[0].costTotal, null);
    assert.equal(thread.ledger.modelUsages[0].output, 56);
  } finally {
    await removeDir(dir);
  }
});

test("malformed ledger shape is explicit partial with LEDGER_INVALID and null ledger", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    mutateUsageDocument(fixture.dbPath, Number(fixture.mainId), (value) => {
      value.models = { broken: "not-a-usage" };
    });
    const result = await readFixture(fixture, {
      allow: { threadIds: [fixture.mainId] },
    });
    assert.equal(result.status, "partial");
    assert.deepEqual(result.issues, [{ code: "LEDGER_INVALID" }]);
    assert.equal(result.threads[0].completeness, "partial");
    assert.deepEqual(result.threads[0].truncation, {
      entries: false,
      entriesFields: false,
      unknownKind: false,
      tasks: false,
      ledger: true,
    });
    assert.equal(result.threads[0].ledger, null);
    assertNoCanaries(result, CANARY_LIST);
  } finally {
    await removeDir(dir);
  }
});

test("invalid stopReason, overlong tool ids and overlong nested caps mark entries field-truncated", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.assistant), (record) => {
      record.model[0].stopReason = "PI_AUDIT_CANARY_BAD_STOP";
      record.model[0].content.push({ type: "toolCall", id: "x".repeat(200), name: "bash", arguments: {} });
    });
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.toolResult), (record) => {
      record.model[0].toolCallId = "y".repeat(200);
      record.model[0].nestedCalls.calls = Array.from({ length: 10005 }, () => ({ name: "n" }));
    });
    const result = await readFixture(fixture, {
      allow: { threadIds: [fixture.mainId] },
    });
    assert.equal(result.status, "partial");
    assert.deepEqual(result.issues, [{ code: "ENTRY_FIELDS_TRUNCATED" }]);
    assert.deepEqual(result.threads[0].truncation, {
      entries: false,
      entriesFields: true,
      unknownKind: false,
      tasks: false,
      ledger: false,
    });
    const assistant = result.threads[0].entries.find((entry) => entry.id === fixture.entryIds.assistant);
    assert.equal(assistant.stopReason, null);
    assert.equal(assistant.toolCalls.length, 2);
    const toolResult = result.threads[0].entries.find((entry) => entry.id === fixture.entryIds.toolResult);
    assert.equal(toolResult.toolCallId, null);
    assert.equal(toolResult.nested.count, 10000);
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes("PI_AUDIT_CANARY_BAD_STOP"), false);
    assert.equal(serialized.includes("x".repeat(200)), false);
    assert.equal(serialized.includes("y".repeat(200)), false);
  } finally {
    await removeDir(dir);
  }
});
