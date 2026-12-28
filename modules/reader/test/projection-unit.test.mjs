import assert from "node:assert/strict";
import test from "node:test";
import {
  projectEntry,
  projectLedger,
  projectParentId,
  projectTask,
  projectUsage,
} from "../src/projection.mjs";

test("projection enforces field caps and flags truncation without copying content", () => {
  const calls = Array.from({ length: 40 }, (_, index) => ({
    type: "toolCall",
    id: `call-${index}`,
    name: "bash",
    arguments: { secret: "dropped" },
  }));
  const assistant = projectEntry({
    id: 1,
    kind: "pi.assistant",
    model: [{ role: "assistant", content: calls, timestamp: 10, durationMs: 5, usage: null }],
  });
  assert.equal(assistant.entry.toolCalls.length, 32);
  assert.equal(assistant.entry.stopReason, null);
  assert.equal(assistant.truncated, true);
  assert.equal(JSON.stringify(assistant).includes("dropped"), false);

  const sections = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`section${index}`, "text"]));
  const tools = Array.from({ length: 70 }, (_, index) => ({
    name: `tool${index}`,
    description: "x",
    parameters: {},
  }));
  const system = projectEntry({
    id: 2,
    kind: "pi.system",
    model: [{ role: "system", content: "hidden", sections, toolsAdded: tools, toolsRemoved: tools, timestamp: 11 }],
  });
  assert.equal(system.entry.sectionKeys.length, 64);
  assert.equal(system.entry.toolsAdded.length, 64);
  assert.equal(system.entry.toolsRemoved.length, 64);
  assert.equal(system.truncated, true);

  const nested = projectEntry({
    id: 3,
    kind: "pi.tool-result",
    model: [
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "bash",
        content: [],
        nestedCalls: { calls: Array.from({ length: 10005 }, () => ({})), complete: true },
        isError: false,
        timestamp: 12,
      },
    ],
  });
  assert.equal(nested.entry.nested.count, 10000);
  assert.equal(nested.truncated, true);

  const models = Object.fromEntries(
    Array.from({ length: 70 }, (_, index) => [
      `provider/model-${index}`,
      {
        input: index,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        totalTokens: index,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    ]),
  );
  const ledger = projectLedger({ models, tools: {} });
  assert.equal(ledger.ledger.modelUsages.length, 64);
  assert.equal(ledger.truncated, true);
  assert.equal(ledger.invalid, false);
});

test("usage and task projection preserve zero and absence, never invent numbers", () => {
  assert.equal(projectUsage(undefined), null);
  assert.deepEqual(projectUsage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: {} }), {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: null,
    totalTokens: 0,
    costTotal: null,
    totalFromProvider: null,
  });
  assert.deepEqual(
    projectUsage({
      input: -1,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { total: 0.5, totalFromProvider: "provider" },
    }),
    {
      input: null,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: null,
      totalTokens: 2,
      costTotal: 0.5,
      totalFromProvider: null,
    },
  );
  assert.equal(projectUsage("bad"), null);

  assert.deepEqual(
    projectTask({
      id: 9,
      kind: "synthetic.task",
      state: { status: "terminal" },
      startedAt: 1,
      endedAt: 2,
      abortRequested: true,
      background: false,
    }),
    {
      task: { id: "9", status: "terminal", startedAt: 1, endedAt: 2, abortRequested: true, background: false },
      truncated: false,
    },
  );
  const badTask = projectTask({
    id: 9,
    state: { status: "/secret" },
    abortRequested: "yes",
  });
  assert.equal(badTask.task.status, "unknown");
  assert.equal(badTask.task.abortRequested, null);
  assert.equal(badTask.task.background, null);
  assert.equal(badTask.truncated, true);
});

test("entry projection recognizes kinds, unknown kinds and stop/compaction allowlists", () => {
  const unknown = projectEntry({ id: 5, kind: "pi.future.secret", model: [{ timestamp: 1 }] });
  assert.equal(unknown.entry.kind, "unknown");
  assert.equal(unknown.unknownKind, true);
  assert.equal(JSON.stringify(unknown).includes("pi.future.secret"), false);

  const inputEntry = projectEntry({
    id: 6,
    kind: "pi.harness.input",
    model: [{ role: "user", content: "hidden", timestamp: 1 }],
    data: { author: { kind: "subagent", name: "hidden" } },
  });
  assert.equal(inputEntry.entry.kind, "pi.harness.input");
  assert.equal(inputEntry.unknownKind, false);
  assert.deepEqual(Object.keys(inputEntry.entry).sort(), ["durationMs", "id", "kind", "timestamp"]);

  const badStop = projectEntry({
    id: 7,
    kind: "pi.assistant",
    model: [{ role: "assistant", content: [], stopReason: "future", timestamp: 2 }],
  });
  assert.equal(badStop.entry.stopReason, null);
  assert.equal(badStop.truncated, true);

  const compaction = projectEntry({
    id: 8,
    kind: "pi.compaction",
    head: 1,
    data: { reason: "/secret" },
    model: [{ role: "user", content: "summary" }],
  });
  assert.equal(compaction.entry.reason, null);
  assert.equal(compaction.entry.head, "1");
  assert.equal(compaction.truncated, true);

  const reset = projectEntry({
    id: 9,
    kind: "pi.reset",
    model: [{ role: "user", content: "handoff" }],
  });
  assert.equal(reset.entry.hadHandoff, true);

  assert.deepEqual(projectParentId({ parent: { conversationId: 12 } }), { parentId: "12", truncated: false });
  assert.deepEqual(projectParentId({ parent: { conversationId: "BAD_ID" } }), { parentId: null, truncated: true });
});

test("ledger projection rejects malformed shapes explicitly", () => {
  assert.deepEqual(projectLedger(null), { ledger: null, invalid: false, truncated: false });
  assert.deepEqual(projectLedger({ models: [], tools: {} }), { ledger: null, invalid: true, truncated: false });
  assert.deepEqual(projectLedger({ models: { m: "bad" }, tools: {} }), {
    ledger: null,
    invalid: true,
    truncated: false,
  });
  const missingCost = projectLedger({
    models: {
      m: {
        input: 1,
        output: 2,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 3,
        cost: { total: -0.5 },
      },
    },
    tools: {},
  });
  assert.equal(missingCost.invalid, false);
  assert.equal(missingCost.truncated, true);
  assert.equal(missingCost.ledger.modelUsages[0].costTotal, null);
});
