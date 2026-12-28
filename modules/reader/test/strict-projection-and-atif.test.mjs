import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSyntheticSnapshot,
  createTempDir,
  mutateEntryRecord,
  mutateTaskRecord,
  removeDir,
} from "./helpers/fixtures.mjs";
import { assertNoCanaries, assertNormalizedShape } from "./helpers/assert-shape.mjs";
import { CANARY_LIST } from "./helpers/fixtures.mjs";
import { readFrozenSnapshot } from "../index.mjs";
import { computeMetrics } from "../../metrics/index.mjs";
import { encodeAuditAtif } from "../../contract/encode.mjs";
import { decodeAtifAuditDocument, validateAtifAuditDocument } from "../../contract/index.mjs";

const LIMITS = { maxThreads: 4, maxEntriesPerThread: 100, maxTasksPerThread: 10 };

async function readFixture(fixture, overrides = {}) {
  const result = await readFrozenSnapshot({
    snapshotPath: fixture.dbPath,
    allow: { threadIds: [fixture.mainId, fixture.forkId], roles: { [fixture.mainId]: "main" } },
    limits: LIMITS,
    ...overrides,
  });
  assertNormalizedShape(result);
  assertNoCanaries(result, CANARY_LIST);
  return result;
}

function assertAtifValid(input) {
  const facts = computeMetrics(input);
  const ndjson = encodeAuditAtif(input, facts);
  const validation = validateAtifAuditDocument(ndjson);
  assert.equal(validation.ok, true, JSON.stringify(validation.findings));
  const decoded = decodeAtifAuditDocument(ndjson);
  assert.equal(decoded.ok, true, JSON.stringify(decoded.findings));
  return { facts, ndjson, decoded };
}

test("fractional usage token counts become null + partial and the encoded ATIF stays valid", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.assistant), (record) => {
      record.model[0].usage.input = 1.5;
      record.model[0].usage.reasoning = 0.25;
      record.model[0].usage.cost.total = 0.0033;
    });
    const result = await readFixture(fixture, { allow: { threadIds: [fixture.mainId] } });
    assert.equal(result.status, "partial");
    assert.equal(result.source.completeness, "partial");
    assert.deepEqual(result.issues, [{ code: "ENTRY_FIELDS_TRUNCATED" }]);
    assert.equal(result.threads[0].completeness, "partial");
    assert.deepEqual(result.threads[0].truncation, {
      entries: false,
      entriesFields: true,
      unknownKind: false,
      tasks: false,
      ledger: false,
    });
    const assistant = result.threads[0].entries.find((entry) => entry.id === fixture.entryIds.assistant);
    assert.equal(assistant.usage.input, null);
    assert.equal(assistant.usage.reasoning, null);
    assert.equal(assistant.usage.output, 50);
    assert.equal(assistant.usage.totalTokens, 165);
    assert.equal(assistant.usage.costTotal, 0.0033);

    const { decoded } = assertAtifValid(result);
    const decodedThread = decoded.document.audit.threads.find((thread) => thread.id === fixture.mainId);
    const decodedAssistant = decodedThread.entries.find((entry) => entry.id === fixture.entryIds.assistant);
    assert.equal(decodedAssistant.usage.input, null);
    assert.equal(decodedAssistant.usage.reasoning, null);
  } finally {
    await removeDir(dir);
  }
});

test("whitespace inside tool names, ids, section keys and heads is accepted metadata", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.assistant), (record) => {
      record.model[0].content[2] = {
        type: "toolCall",
        id: "call 1",
        name: "my tool",
        arguments: { secret: "dropped" },
      };
      record.model[0].content[3] = {
        type: "toolCall",
        id: "call 2",
        name: "second tool",
        arguments: {},
      };
    });
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.toolResult), (record) => {
      record.model[0].toolCallId = "call 1";
      record.model[0].toolName = "my tool";
    });
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.system), (record) => {
      record.model[0].sections["my section"] = "text";
      record.model[0].toolsAdded[0].name = "my tool";
    });
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.compaction), (record) => {
      record.head = "head with space";
    });
    const result = await readFixture(fixture);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.issues, []);
    const main = result.threads[0];
    assert.equal(main.completeness, "complete");
    assert.deepEqual(main.truncation, {
      entries: false,
      entriesFields: false,
      unknownKind: false,
      tasks: false,
      ledger: false,
    });
    const assistant = main.entries.find((entry) => entry.id === fixture.entryIds.assistant);
    assert.deepEqual(assistant.toolCalls, [
      { id: "call 1", name: "my tool" },
      { id: "call 2", name: "second tool" },
    ]);
    const toolResult = main.entries.find((entry) => entry.id === fixture.entryIds.toolResult);
    assert.equal(toolResult.toolCallId, "call 1");
    assert.equal(toolResult.toolName, "my tool");
    const system = main.entries.find((entry) => entry.id === fixture.entryIds.system);
    assert.ok(system.sectionKeys.includes("my section"));
    assert.ok(system.toolsAdded.includes("my tool"));
    const compaction = main.entries.find((entry) => entry.id === fixture.entryIds.compaction);
    assert.equal(compaction.head, "head with space");
    assertAtifValid(result);
  } finally {
    await removeDir(dir);
  }
});

test("C0 control chars, DEL and lone surrogates become null + partial", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.assistant), (record) => {
      record.model[0].content.push(
        { type: "toolCall", id: "bad\u0000id", name: "bad\nname", arguments: {} },
        { type: "toolCall", id: "bad\uD800id", name: "bad\u007fname", arguments: {} },
      );
    });
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.toolResult), (record) => {
      record.model[0].toolCallId = "bad\u0000call";
      record.model[0].toolName = "bad\u0007tool";
    });
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.system), (record) => {
      record.model[0].sections["bad\u0000key"] = "text";
      record.model[0].toolsAdded.push({ name: "bad\u001Ftool" });
      record.model[0].toolsRemoved.push({ name: "bad\uD800tool" });
    });
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.compaction), (record) => {
      record.head = "bad\u007fhead";
    });
    const result = await readFixture(fixture);
    assert.equal(result.status, "partial");
    assert.deepEqual(result.issues, [{ code: "ENTRY_FIELDS_TRUNCATED" }]);
    const main = result.threads[0];
    assert.equal(main.completeness, "partial");
    assert.deepEqual(main.truncation, {
      entries: false,
      entriesFields: true,
      unknownKind: false,
      tasks: false,
      ledger: false,
    });
    const assistant = main.entries.find((entry) => entry.id === fixture.entryIds.assistant);
    assert.deepEqual(assistant.toolCalls, [
      { id: "call-1", name: "codemode" },
      { id: "call-2", name: "bash" },
    ]);
    const toolResult = main.entries.find((entry) => entry.id === fixture.entryIds.toolResult);
    assert.equal(toolResult.toolCallId, null);
    assert.equal(toolResult.toolName, null);
    const system = main.entries.find((entry) => entry.id === fixture.entryIds.system);
    assert.deepEqual(system.sectionKeys, ["alpha", "beta"]);
    assert.deepEqual(system.toolsAdded, ["bash", "codemode"]);
    assert.deepEqual(system.toolsRemoved, ["oldTool"]);
    const compaction = main.entries.find((entry) => entry.id === fixture.entryIds.compaction);
    assert.equal(compaction.head, null);
    for (const raw of ["\u0000", "\u0007", "\u001f", "\u007f", "\uD800"]) {
      assert.equal(JSON.stringify(result).includes(raw), false);
    }
    assertAtifValid(result);
  } finally {
    await removeDir(dir);
  }
});

test("out-of-range timestamp 1e20 and fractional timestamps become null + partial without breaking encode", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.user), (record) => {
      record.model[0].timestamp = 1e20;
      record.model[0].durationMs = 12.5;
    });
    mutateEntryRecord(fixture.dbPath, Number(fixture.entryIds.assistant), (record) => {
      record.model[0].timestamp = 12.5;
    });
    mutateTaskRecord(fixture.dbPath, Number(fixture.taskIds.main[0]), (record) => {
      record.startedAt = 253402300800000;
      record.endedAt = 253402300799999;
    });
    const result = await readFixture(fixture, { allow: { threadIds: [fixture.mainId] } });
    assert.equal(result.status, "partial");
    assert.deepEqual(result.issues, [{ code: "ENTRY_FIELDS_TRUNCATED" }]);
    const main = result.threads[0];
    assert.equal(main.completeness, "partial");
    assert.deepEqual(main.truncation, {
      entries: false,
      entriesFields: true,
      unknownKind: false,
      tasks: true,
      ledger: false,
    });
    const user = main.entries.find((entry) => entry.id === fixture.entryIds.user);
    assert.equal(user.timestamp, null);
    assert.equal(user.durationMs, 12.5);
    const assistant = main.entries.find((entry) => entry.id === fixture.entryIds.assistant);
    assert.equal(assistant.timestamp, null);
    const task = main.tasks.find((item) => item.id === fixture.taskIds.main[0]);
    assert.equal(task.startedAt, null);
    assert.equal(task.endedAt, 253402300799999);

    const { facts, ndjson } = assertAtifValid(result);
    assert.equal(typeof ndjson, "string");
    assert.ok(facts.status === "partial" || facts.status === "ok");
  } finally {
    await removeDir(dir);
  }
});
