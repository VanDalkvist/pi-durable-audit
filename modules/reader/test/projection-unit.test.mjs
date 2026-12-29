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
  assert.equal(system.entry.sectionCount, 64);
  assert.equal(Object.hasOwn(system.entry, "sectionKeys"), false);
  assert.equal(JSON.stringify(system).includes("section0"), false);
  assert.equal(system.entry.toolsAdded.length, 64);
  assert.equal(system.entry.toolsRemoved.length, 64);
  assert.equal(system.truncated, true);

  const pathSections = projectEntry({
    id: 21,
    kind: "pi.system",
    model: [
      {
        role: "system",
        sections: { "alpha/beta/path-like-key-PI_AUDIT_CANARY": "v", x: null },
        timestamp: 1,
      },
    ],
  });
  assert.equal(pathSections.entry.sectionCount, 2);
  assert.equal(pathSections.truncated, false);
  assert.equal(Object.hasOwn(pathSections.entry, "sectionKeys"), false);
  assert.equal(JSON.stringify(pathSections).includes("alpha/beta/path-like"), false);
  assert.equal(JSON.stringify(pathSections).includes("PI_AUDIT_CANARY"), false);

  const invalidKey = projectEntry({
    id: 22,
    kind: "pi.system",
    model: [{ role: "system", sections: { "": "v", ok: null }, timestamp: 1 }],
  });
  assert.equal(invalidKey.entry.sectionCount, 2);
  assert.equal(invalidKey.truncated, false);
  assert.equal(JSON.stringify(invalidKey).includes("ok"), false);

  const nonPlainSections = projectEntry({
    id: 23,
    kind: "pi.system",
    model: [{ role: "system", sections: ["a"], timestamp: 1 }],
  });
  assert.equal(nonPlainSections.entry.sectionCount, 0);
  assert.equal(nonPlainSections.truncated, true);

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
  assert.deepEqual(Object.keys(inputEntry.entry).sort(), [
    "authorConversationId",
    "authorKind",
    "authorMain",
    "authorOutcome",
    "durationMs",
    "id",
    "kind",
    "timestamp",
  ]);
  assert.equal(inputEntry.entry.authorKind, "subagent");
  assert.equal(inputEntry.entry.authorMain, false);
  assert.equal(inputEntry.entry.authorOutcome, null);
  assert.equal(inputEntry.entry.authorConversationId, null);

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

  const fractional = projectEntry({
    id: 10,
    kind: "pi.assistant",
    model: [
      {
        role: "assistant",
        content: [],
        timestamp: 10.5,
        durationMs: 12.5,
        usage: {
          input: 1.5,
          output: 2,
          cacheRead: Number.MAX_SAFE_INTEGER + 1,
          cacheWrite: 0,
          reasoning: 0.5,
          totalTokens: 4,
          cost: { total: 0.25, totalFromProvider: false },
        },
      },
    ],
  });
  assert.equal(fractional.entry.timestamp, null);
  assert.equal(fractional.entry.durationMs, 12.5);
  assert.equal(fractional.entry.usage.input, null);
  assert.equal(fractional.entry.usage.cacheRead, null);
  assert.equal(fractional.entry.usage.reasoning, null);
  assert.equal(fractional.entry.usage.output, 2);
  assert.equal(fractional.entry.usage.costTotal, 0.25);
  assert.equal(fractional.entry.usage.totalFromProvider, false);
  assert.equal(fractional.truncated, true);

  const boundary = projectEntry({
    id: 11,
    kind: "pi.assistant",
    model: [
      {
        role: "assistant",
        content: [],
        timestamp: 253402300799999,
        durationMs: 0,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0, cost: { total: 0 } },
      },
    ],
  });
  assert.equal(boundary.entry.timestamp, 253402300799999);
  assert.equal(boundary.entry.durationMs, 0);
  assert.equal(boundary.entry.usage.input, 0);
  assert.equal(boundary.truncated, false);

  const tooLate = projectEntry({
    id: 12,
    kind: "pi.user",
    model: [{ role: "user", content: "x", timestamp: 253402300800000, durationMs: 1e20 }],
  });
  assert.equal(tooLate.entry.timestamp, null);
  assert.equal(tooLate.entry.durationMs, 1e20, "finite non-negative duration stays a number");
  assert.equal(tooLate.truncated, true);

  const spaced = projectEntry({
    id: 13,
    kind: "pi.assistant",
    model: [
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "call 1", name: "my tool", arguments: {} },
          { type: "toolCall", id: "bad\u0000", name: "ok", arguments: {} },
          { type: "toolCall", id: "bad\uD800", name: "ok", arguments: {} },
        ],
        stopReason: "stop",
        timestamp: 1,
      },
    ],
  });
  assert.deepEqual(spaced.entry.toolCalls, [{ id: "call 1", name: "my tool" }]);
  assert.equal(spaced.truncated, true);

  const spacedTask = projectTask({
    id: 9,
    state: { status: "pending" },
    startedAt: 1.5,
    endedAt: 253402300799999,
    abortRequested: false,
    background: true,
  });
  assert.equal(spacedTask.task.startedAt, null);
  assert.equal(spacedTask.task.endedAt, 253402300799999);
  assert.equal(spacedTask.truncated, true);

  assert.deepEqual(projectParentId({ parent: { conversationId: 12 } }), { parentId: "12", truncated: false });
  assert.deepEqual(projectParentId({ parent: { conversationId: "BAD_ID" } }), { parentId: null, truncated: true });
});

test("details.calls projection caps counts, derives completeness and dedupes both shapes", () => {
  const detailsCapped = projectEntry({
    id: 31,
    kind: "pi.tool-result",
    model: [
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "codemode",
        content: [],
        details: {
          calls: Array.from({ length: 10005 }, (_, index) => ({
            id: index + 1,
            name: "bash",
            status: "ok",
          })),
        },
        isError: false,
        timestamp: 1,
      },
    ],
  });
  assert.deepEqual(detailsCapped.entry.nested, {
    present: true,
    complete: null,
    count: 10000,
    okCount: 10000,
    errorCount: 0,
    incompleteCallCount: 0,
    unknownStatusCount: 0,
    source: "details.calls",
    ambiguous: false,
    malformed: false,
  });
  assert.equal(detailsCapped.truncated, true);

  const bothUnion = projectEntry({
    id: 32,
    kind: "pi.tool-result",
    model: [
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "codemode",
        content: [],
        nestedCalls: {
          calls: [
            { id: "a", name: "bash", status: "ok" },
            { id: "b", name: "read", status: "error" },
          ],
          complete: true,
        },
        details: {
          calls: [
            { id: "a", name: "bash", status: "ok" },
            { id: "b", name: "read", status: "error" },
            { id: "c", name: "edit", status: "running" },
          ],
        },
        isError: false,
        timestamp: 1,
      },
    ],
  });
  assert.deepEqual(bothUnion.entry.nested, {
    present: true,
    complete: false,
    count: 3,
    okCount: 1,
    errorCount: 1,
    incompleteCallCount: 1,
    unknownStatusCount: 0,
    source: "both",
    ambiguous: false,
    malformed: false,
  });
  assert.equal(bothUnion.truncated, false);

  const incomplete = projectEntry({
    id: 33,
    kind: "pi.tool-result",
    model: [
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "codemode",
        content: [],
        details: {
          calls: [
            { id: 1, name: "bash", status: "ok" },
            { id: 2, name: "read", status: "cancelled" },
            { id: 3, name: "edit", status: "running" },
          ],
        },
        isError: false,
        timestamp: 1,
      },
    ],
  });
  assert.deepEqual(incomplete.entry.nested, {
    present: true,
    complete: false,
    count: 3,
    okCount: 1,
    errorCount: 0,
    incompleteCallCount: 2,
    unknownStatusCount: 0,
    source: "details.calls",
    ambiguous: false,
    malformed: false,
  });
  assert.equal(incomplete.truncated, false);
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

  const fractionalLedger = projectLedger({
    models: {
      m: {
        input: 1.5,
        output: 2,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 4,
        cost: { total: 0.5 },
      },
    },
    tools: {},
  });
  assert.equal(fractionalLedger.invalid, false);
  assert.equal(fractionalLedger.truncated, true);
  assert.equal(fractionalLedger.ledger.modelUsages[0].input, null);
  assert.equal(fractionalLedger.ledger.modelUsages[0].output, 2);
  assert.equal(fractionalLedger.ledger.modelUsages[0].costTotal, 0.5);
});
