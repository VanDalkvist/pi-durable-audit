import test from "node:test";
import assert from "node:assert/strict";
import {
  computeMetrics,
  MAX_PHASES_PER_THREAD,
  PHASE_METHOD_TASK,
} from "../index.mjs";

const clone = (value) => JSON.parse(JSON.stringify(value));
const byId = (result) => new Map(result.metrics.map((metric) => [metric.id, metric]));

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

function authorInput(id, timestamp, author) {
  return {
    id,
    kind: "pi.harness.input",
    timestamp,
    durationMs: null,
    authorKind: "unknown",
    authorMain: false,
    authorOutcome: null,
    authorConversationId: null,
    ...author,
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

test("author-aware A/B control keeps the published task boundary and excludes follow-up", () => {
  const task = { authorKind: "conversation", authorMain: true, authorConversationId: "main-1" };
  const entries = [
    authorInput("a1", 0, task),
    assistant("a2", 10, 10),
    authorInput("a3", 100, task),
    assistant("a4", 110, 40, {
      stopReason: "toolUse",
      toolCalls: [{ id: "call-1", name: "bash" }],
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
    authorInput("a7", 1000, task),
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
  const result = computeMetrics(
    makeInput([
      thread("abmeta", entries, {
        parentId: null,
        ownerConversationId: "main-1",
        role: "worker",
      }),
    ]),
  );
  assert.equal(result.status, "ok");
  assert.deepEqual(result.issues, []);
  const phases = result.threads[0].phases;
  assert.equal(phases.length, 3);
  assert.deepEqual(
    phases.map((phase) => [phase.id, phase.inputEntryId, phase.endStatus, phase.startTimestamp, phase.endTimestamp, phase.durationMs]),
    [
      ["phase-1", "a1", "final-stop", 0, 20, 20],
      ["phase-2", "a3", "final-stop", 100, 220, 120],
      ["phase-3", "a7", "final-stop", 1000, 1030, 30],
    ],
  );
  const facts = byId(result);
  assert.equal(facts.get("phase:abmeta:phase-2:entries.total").value, 4);
  assert.equal(facts.get("phase:abmeta:phase-2:toolPairs.matched").value, 1);
  assert.equal(facts.get("phase:abmeta:phase-2:tokens.input").value, 30);
  assert.equal(facts.get("phase:abmeta:phase-2:tokens.output").value, 15);
  assert.equal(facts.get("phase:abmeta:phase-2:tokens.reasoning").value, 5);
  assert.equal(facts.get("phase:abmeta:phase-2:tokens.totalTokens").value, 54);
  assert.equal(facts.get("phase:abmeta:phase-2:time.wallMs").value, 120);
  assert.equal(facts.get("phase:abmeta:phase-2:time.activeMs").value, 100);
  assert.equal(facts.get("phase:abmeta:phase-3:tokens.input").value, 100);
});

test("notifications never open phases and stay inside the current phase range", () => {
  const entries = [
    authorInput("e0", 0, { authorKind: "plugin", authorOutcome: null }),
    authorInput("e1", 10, {
      authorKind: "subagent",
      authorOutcome: "answered",
      authorConversationId: "77",
    }),
    authorInput("e2", 20, {
      authorKind: "conversation",
      authorMain: false,
      authorConversationId: "parent-1",
    }),
    authorInput("e3", 100, {
      authorKind: "conversation",
      authorMain: true,
      authorConversationId: "parent-1",
    }),
    assistant("e4", 110, 10, { stopReason: "toolUse" }),
    authorInput("e5", 120, {
      authorKind: "subagent",
      authorOutcome: "answered",
      authorConversationId: "77",
    }),
    assistant("e6", 130, 10),
    authorInput("e7", 300, { authorKind: "person" }),
    assistant("e8", 310, 20),
    authorInput("e9", 500, { authorKind: "agent" }),
    assistant("e10", 510, 5),
  ];
  const result = computeMetrics(
    makeInput([thread("notif", entries, { parentId: "parent-1", ownerConversationId: "parent-1" })]),
  );
  assert.equal(result.status, "ok");
  assert.deepEqual(result.issues, []);
  const phases = result.threads[0].phases;
  assert.deepEqual(
    phases.map((phase) => [phase.id, phase.inputEntryId, phase.endStatus, phase.durationMs, phase.completeness]),
    [
      ["phase-1", "e3", "final-stop", 40, "complete"],
      ["phase-2", "e7", "final-stop", 30, "complete"],
      ["phase-3", "e9", "final-stop", 15, "complete"],
    ],
  );
  const facts = byId(result);
  // Phase 1 range includes the notification e5 but notification e0-e2 precede the first task.
  assert.equal(facts.get("phase:notif:phase-1:entries.total").value, 4);
  assert.equal(facts.get("phase:notif:phase-1:entries.assistant").value, 2);
  assert.equal(facts.get("phase:notif:phase-2:entries.total").value, 2);
  assert.equal(facts.get("phase:notif:phase-3:entries.total").value, 2);
  assert.equal(facts.get("thread:notif:entries.total").value, 11);
});

test("ambiguous or missing author metadata yields explicit unknown boundaries, never invented tasks or times", () => {
  const entries = [
    authorInput("u0", 0, { authorKind: "unknown" }),
    assistant("u1", 10, 10),
    authorInput("u2", 100, {
      authorKind: "conversation",
      authorMain: true,
      authorConversationId: "other-99",
    }),
    assistant("u3", 110, 10),
    // Missing author fields entirely while metadata mode is active for this thread.
    { id: "u4", kind: "pi.harness.input", timestamp: 200, durationMs: null },
    assistant("u5", 210, 10),
    authorInput("u6", 300, {
      authorKind: "conversation",
      authorMain: true,
      authorConversationId: "parent-1",
    }),
    assistant("u7", 310, 10),
  ];
  const result = computeMetrics(
    makeInput([thread("amb", entries, { parentId: "parent-1", ownerConversationId: "parent-1" })]),
  );
  assert.equal(result.status, "partial");
  assert.deepEqual(result.issues, [{ code: "PHASE_OPENING_UNKNOWN" }]);
  const phases = result.threads[0].phases;
  assert.equal(phases.length, 4);
  for (const [id, inputEntryId, startTimestamp] of [
    ["phase-1", "u0", 0],
    ["phase-2", "u2", 100],
    ["phase-3", "u4", 200],
  ]) {
    assert.deepEqual(phases.find((phase) => phase.id === id), {
      id,
      sequence: Number(id.slice("phase-".length)),
      inputEntryId,
      startEntryId: inputEntryId,
      endEntryId: null,
      endStatus: "unknown",
      startTimestamp,
      endTimestamp: null,
      durationMs: null,
      completeness: "unknown",
      method: PHASE_METHOD_TASK,
      basis: "derived",
    });
  }
  assert.equal(phases[3].id, "phase-4");
  assert.equal(phases[3].inputEntryId, "u6");
  assert.equal(phases[3].endStatus, "final-stop");
  assert.equal(phases[3].durationMs, 20);
  assert.equal(phases[3].completeness, "complete");

  const facts = byId(result);
  // Thread counts are still observed from entries; ambiguous phase facts do not invent values.
  assert.equal(facts.get("thread:amb:entries.total").state, "observed");
  assert.equal(facts.get("thread:amb:entries.total").value, 8);
  for (const metric of [
    "entries.total",
    "tokens.input",
    "time.wallMs",
    "time.waitMs",
    "cost.total",
  ]) {
    const fact = facts.get(`phase:amb:phase-1:${metric}`);
    assert.equal(fact.state, "unknown", metric);
    assert.equal(fact.value, null, metric);
    assert.equal(fact.endAddress, undefined);
  }
  assert.equal(facts.get("phase:amb:phase-4:entries.total").state, "observed");
  assert.equal(facts.get("phase:amb:phase-4:entries.total").value, 2);
  assert.equal(facts.get("phase:amb:phase-4:time.wallMs").value, 20);
});

test("metadata mode caps only real task openings; notifications do not consume the 32-phase cap", () => {
  const entries = [];
  let id = 0;
  for (let index = 0; index < 40; index += 1) {
    entries.push(
      authorInput(`n${id++}`, index, { authorKind: "plugin", authorOutcome: null }),
    );
  }
  for (let index = 0; index < 33; index += 1) {
    entries.push(
      authorInput(`t${index}`, 100 + index * 100, { authorKind: "person" }),
    );
    entries.push(assistant(`s${index}`, 150 + index * 100, 10));
  }
  const result = computeMetrics(makeInput([thread("cap", entries)]));
  assert.equal(result.status, "partial");
  assert.equal(result.threads[0].phases.length, MAX_PHASES_PER_THREAD);
  assert.ok(result.issues.some((issue) => issue.code === "PHASES_TRUNCATED"));
  assert.ok(result.issues.some((issue) => issue.code === "INPUT_PHASES_TRUNCATED"));
  assert.equal(result.threads[0].phases[0].inputEntryId, "t0");
  assert.equal(result.threads[0].phases[31].inputEntryId, "t31");
  assert.equal(result.threads[0].inputPhases.length, MAX_PHASES_PER_THREAD);

  const notificationsOnly = [];
  for (let index = 0; index < 20; index += 1) {
    notificationsOnly.push(
      authorInput(`only${index}`, index, { authorKind: "plugin", authorOutcome: null }),
    );
  }
  const noTasks = computeMetrics(makeInput([thread("none", notificationsOnly)]));
  assert.equal(noTasks.status, "ok");
  assert.deepEqual(noTasks.issues, []);
  assert.deepEqual(noTasks.threads[0].phases, []);
  assert.equal(noTasks.threads[0].inputPhases.length, 20); // legacy input view unchanged
  assert.equal(noTasks.threads[0].inputPhases[0].method, "input-to-first-final-stop-v1");
});

test("threads with only unknown/missing author kinds keep the legacy input-marker rule", () => {
  const entries = [
    authorInput("u0", 0, { authorKind: "unknown" }),
    { id: "u1", kind: "pi.harness.input", timestamp: 10, durationMs: null },
    assistant("u2", 20, 10),
  ];
  const result = computeMetrics(makeInput([thread("legacy-unknown", entries)]));
  assert.equal(result.status, "ok");
  assert.deepEqual(result.issues, []);
  const summary = result.threads[0];
  assert.deepEqual(summary.phases, summary.inputPhases);
  assert.deepEqual(
    summary.phases.map((phase) => [phase.id, phase.method, phase.endStatus, phase.completeness]),
    [
      ["phase-1", "input-to-first-final-stop-v1", "no-final-stop-before-next-input", "partial"],
      ["phase-2", "input-to-first-final-stop-v1", "final-stop", "complete"],
    ],
  );
});

test("full-size 513-entry / 64-input synthetic thread avoids 32 bogus phases and zero final stops", () => {
  const conversationNoMain = (index) => ({
    authorKind: "conversation",
    authorMain: false,
    authorOutcome: null,
    authorConversationId: index % 2 === 0 ? "parent-1" : null,
  });
  const subagentReport = { authorKind: "subagent", authorOutcome: "answered", authorConversationId: "9001" };
  const mainTask = (id) => ({
    authorKind: "conversation",
    authorMain: true,
    authorOutcome: null,
    authorConversationId: "parent-1",
  });

  const entries = [];
  let conversationCount = 0;
  let subagentCount = 0;
  // 40 notifications before the first final stop: old rule capped at 32 bogus phases, 0 final-stop.
  for (let index = 0; index < 32; index += 1) {
    entries.push(authorInput(`c${index}`, entries.length * 10, conversationNoMain(index)));
    conversationCount += 1;
  }
  for (let index = 0; index < 8; index += 1) {
    entries.push(authorInput(`r${index}`, entries.length * 10, subagentReport));
    subagentCount += 1;
  }
  entries.push(authorInput("task-1", entries.length * 10, mainTask()));
  conversationCount += 1;
  // 22 more notifications inside the first task range.
  for (let index = 0; index < 15; index += 1) {
    entries.push(authorInput(`c-mid-${index}`, entries.length * 10, conversationNoMain(index)));
    conversationCount += 1;
  }
  for (let index = 0; index < 7; index += 1) {
    entries.push(authorInput(`r-mid-${index}`, entries.length * 10, subagentReport));
    subagentCount += 1;
  }
  for (let index = 0; index < 400; index += 1) {
    entries.push(assistant(`fill-1-${index}`, entries.length * 10, 1, { stopReason: "toolUse" }));
  }
  entries.push(assistant("stop-1", entries.length * 10, 5));
  entries.push(authorInput("task-2", entries.length * 10, mainTask()));
  conversationCount += 1;
  for (let index = 0; index < 46; index += 1) {
    entries.push(assistant(`fill-2-${index}`, entries.length * 10, 1, { stopReason: "toolUse" }));
  }
  entries.push(assistant("stop-2", entries.length * 10, 5));
  entries.push(assistant("fill-tail", entries.length * 10, 1, { stopReason: "toolUse" }));

  assert.equal(entries.length, 513);
  assert.equal(conversationCount + subagentCount, 64);
  assert.equal(conversationCount, 49);
  assert.equal(subagentCount, 15);

  const result = computeMetrics(
    makeInput([
      thread("producer-lead", entries, {
        role: "main",
        parentId: null,
        ownerConversationId: "parent-1",
      }),
    ]),
  );
  // Legacy input-marker view is truncated at 32 and reported separately; task phases stay complete.
  assert.equal(result.status, "partial");
  assert.deepEqual(result.issues, [{ code: "INPUT_PHASES_TRUNCATED" }]);
  const phases = result.threads[0].phases;
  assert.equal(phases.length, 2);
  assert.equal(result.threads[0].inputPhases.length, 32);
  assert.equal(result.threads[0].inputPhases[0].method, "input-to-first-final-stop-v1");
  assert.equal(result.threads[0].inputPhases[0].endStatus, "no-final-stop-before-next-input");
  assert.deepEqual(
    phases.map((phase) => [phase.id, phase.inputEntryId, phase.endEntryId, phase.endStatus, phase.completeness]),
    [
      ["phase-1", "task-1", "stop-1", "final-stop", "complete"],
      ["phase-2", "task-2", "stop-2", "final-stop", "complete"],
    ],
  );
  assert.equal(phases[0].durationMs, 4235);
  assert.equal(phases[1].durationMs, 475);
  const facts = byId(result);
  assert.equal(facts.get("thread:producer-lead:entries.total").value, 513);
  assert.equal(facts.get("thread:producer-lead:entries.harnessInput").value, 64);
  assert.equal(facts.get("phase:producer-lead:phase-1:entries.total").state, "observed");
  assert.equal(facts.get("phase:producer-lead:phase-1:entries.total").value, 424);
  assert.equal(facts.get("phase:producer-lead:phase-2:entries.total").value, 48);
  assert.equal(facts.get("phase:producer-lead:phase-1:time.wallMs").state, "observed");
  assert.equal(facts.get("phase:producer-lead:phase-1:time.wallMs").value, 4235);
  assert.equal(facts.get("phase:producer-lead:phase-2:time.wallMs").state, "observed");
  assert.equal(facts.get("phase:producer-lead:phase-1:entries.assistant").value, 401);
  assert.equal(facts.get("phase:producer-lead:phase-2:entries.assistant").value, 47);
  assert.equal(facts.has("phase:producer-lead:phase-3"), false);
  const canonical = JSON.stringify(result);
  assert.equal(canonical, JSON.stringify(computeMetrics(clone(resultInput()))));
  function resultInput() {
    return makeInput([
      thread("producer-lead", entries, {
        role: "main",
        parentId: null,
        ownerConversationId: "parent-1",
      }),
    ]);
  }
});
