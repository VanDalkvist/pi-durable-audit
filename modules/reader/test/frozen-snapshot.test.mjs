import assert from "node:assert/strict";
import test from "node:test";
import { chmod, copyFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  CANARY_LIST,
  buildSyntheticSnapshot,
  createTempDir,
  fileSha256,
  removeDir,
  snapshotDirState,
} from "./helpers/fixtures.mjs";
import { assertNoCanaries, assertNoNegativeNumbers, assertNormalizedShape } from "./helpers/assert-shape.mjs";
import { readFrozenSnapshot } from "../index.mjs";

const LIMITS = { maxThreads: 4, maxEntriesPerThread: 100, maxTasksPerThread: 10 };

test("frozen synthetic snapshot emits the strict metadata allowlist without canaries or source changes", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const before = await snapshotDirState(dir);
    const expectedSha = await fileSha256(fixture.dbPath);
    const options = {
      snapshotPath: fixture.dbPath,
      allow: { threadIds: [fixture.mainId, fixture.forkId], roles: { [fixture.mainId]: "main" } },
      limits: LIMITS,
    };
    const first = await readFrozenSnapshot(options);
    const second = await readFrozenSnapshot(options);
    assert.deepEqual(second, first, "repeated reads must be deterministic");
    assert.deepEqual(await snapshotDirState(dir), before, "source snapshot bytes and sidecars must stay unchanged");

    assertNormalizedShape(first);
    assertNoCanaries(first, CANARY_LIST);
    assertNoNegativeNumbers(first);
    const serialized = JSON.stringify(first);
    assert.equal(serialized.includes("synthetic-provider"), false);
    assert.equal(serialized.includes("synthetic-model"), false);
    assert.equal(first.threads.some((thread) => thread.id === fixture.disallowedId), false);
    assert.equal(first.status, "ok");
    assert.deepEqual(first.issues, []);
    assert.equal(first.source.kind, "pi-roam-worker-snapshot");
    assert.equal(first.source.inputFormatVersion, "pi-roam-1.12.0");
    assert.equal(first.source.storeSchemaVersion, "unknown");
    assert.equal(first.source.completeness, "complete");
    assert.equal(first.source.inputSha256, expectedSha);
    assert.deepEqual(first.bounds, LIMITS);

    assert.equal(first.threads.length, 2);
    const [main, fork] = first.threads;
    assert.equal(main.id, fixture.mainId);
    assert.equal(main.role, "main");
    assert.equal(main.parentId, null);
    assert.equal(main.present, true);
    assert.equal(main.completeness, "complete");
    assert.equal(fork.id, fixture.forkId);
    assert.equal(fork.role, "unknown");
    assert.equal(fork.parentId, fixture.mainId);
    assert.equal(fork.present, true);
    assert.equal(fork.completeness, "complete");

    // Fork contains only its own entry, never the parent prefix.
    assert.deepEqual(
      fork.entries.map((entry) => entry.id),
      [fixture.entryIds.forkEntry],
    );

    const byId = new Map(main.entries.map((entry) => [entry.id, entry]));
    assert.deepEqual(
      main.entries.map((entry) => entry.id),
      [
        fixture.entryIds.system,
        fixture.entryIds.user,
        fixture.entryIds.inputPlugin,
        fixture.entryIds.inputSubagent,
        fixture.entryIds.assistant,
        fixture.entryIds.toolResult,
        fixture.entryIds.toolResultError,
        fixture.entryIds.assistantError,
        fixture.entryIds.compaction,
        fixture.entryIds.resetHandoff,
        fixture.entryIds.resetPlain,
      ],
    );

    const system = byId.get(fixture.entryIds.system);
    assert.equal(system.kind, "pi.system");
    assert.equal(system.sectionCount, 2);
    assert.equal(Object.hasOwn(system, "sectionKeys"), false);
    assert.deepEqual(system.toolsAdded, ["bash", "codemode"]);
    assert.deepEqual(system.toolsRemoved, ["oldTool"]);
    assert.equal(JSON.stringify(first).includes("\"alpha\""), false);
    assert.equal(JSON.stringify(first).includes("\"beta\""), false);
    assert.equal(Object.hasOwn(system, "stopReason"), false);

    const user = byId.get(fixture.entryIds.user);
    assert.equal(user.kind, "pi.user");
    assert.deepEqual(Object.keys(user).sort(), ["durationMs", "id", "kind", "timestamp"]);
    assert.equal(user.timestamp, 1766900000010);

    const inputPlugin = byId.get(fixture.entryIds.inputPlugin);
    assert.equal(inputPlugin.kind, "pi.harness.input");
    assert.deepEqual(Object.keys(inputPlugin).sort(), [
      "authorConversationId",
      "authorKind",
      "authorMain",
      "authorOutcome",
      "durationMs",
      "id",
      "kind",
      "timestamp",
    ]);
    assert.equal(inputPlugin.authorKind, "plugin");
    assert.equal(inputPlugin.authorMain, false);
    assert.equal(inputPlugin.authorOutcome, null);
    assert.equal(inputPlugin.authorConversationId, null);
    const inputSubagent = byId.get(fixture.entryIds.inputSubagent);
    assert.equal(inputSubagent.kind, "pi.harness.input");
    assert.equal(inputSubagent.authorKind, "subagent");
    assert.equal(inputSubagent.authorMain, false);
    assert.equal(inputSubagent.authorOutcome, "answered");
    assert.equal(inputSubagent.authorConversationId, "conv-synthetic");

    const assistant = byId.get(fixture.entryIds.assistant);
    assert.equal(assistant.kind, "pi.assistant");
    assert.equal(assistant.stopReason, "toolUse");
    assert.deepEqual(assistant.usage, {
      input: 100,
      output: 50,
      cacheRead: 10,
      cacheWrite: 5,
      reasoning: 7,
      totalTokens: 165,
      costTotal: 0.0033,
      totalFromProvider: false,
    });
    assert.deepEqual(assistant.toolCalls, [
      { id: "call-1", name: "codemode" },
      { id: "call-2", name: "bash" },
    ]);
    assert.equal(assistant.error, false);

    const toolResult = byId.get(fixture.entryIds.toolResult);
    assert.equal(toolResult.toolCallId, "call-1");
    assert.equal(toolResult.toolName, "codemode");
    assert.equal(toolResult.isError, false);
    assert.deepEqual(toolResult.nested, {
      present: true,
      complete: false,
      count: 2,
      okCount: 1,
      errorCount: 1,
      incompleteCallCount: 0,
      unknownStatusCount: 0,
      source: "both",
      ambiguous: false,
      malformed: false,
    });

    const toolResultError = byId.get(fixture.entryIds.toolResultError);
    assert.equal(toolResultError.isError, true);
    assert.equal(toolResultError.nested, null);

    const assistantError = byId.get(fixture.entryIds.assistantError);
    assert.equal(assistantError.stopReason, "error");
    assert.equal(assistantError.error, true);
    assert.deepEqual(assistantError.usage, {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: null,
      totalTokens: 0,
      costTotal: 0,
      totalFromProvider: null,
    });
    assert.deepEqual(assistantError.toolCalls, []);

    const compaction = byId.get(fixture.entryIds.compaction);
    assert.equal(compaction.reason, "threshold");
    assert.equal(compaction.head, fixture.entryIds.system);
    assert.equal(Object.hasOwn(compaction, "stopReason"), false);

    const resetHandoff = byId.get(fixture.entryIds.resetHandoff);
    assert.equal(resetHandoff.hadHandoff, true);
    const resetPlain = byId.get(fixture.entryIds.resetPlain);
    assert.equal(resetPlain.hadHandoff, false);
    assert.equal(resetPlain.timestamp, null);

    assert.deepEqual(main.tasks, [
      {
        id: fixture.taskIds.main[0],
        status: "terminal",
        startedAt: 1766900000100,
        endedAt: 1766900000200,
        abortRequested: false,
        background: true,
      },
      {
        id: fixture.taskIds.main[1],
        status: "running",
        startedAt: 1766900000300,
        endedAt: null,
        abortRequested: true,
        background: false,
      },
    ]);
    assert.deepEqual(fork.tasks, [
      {
        id: fixture.taskIds.fork,
        status: "terminal",
        startedAt: 1766900000400,
        endedAt: 1766900000500,
        abortRequested: false,
        background: false,
      },
    ]);

    assert.deepEqual(main.ledger, {
      present: true,
      timeKnown: false,
      comparableToEntries: false,
      modelUsages: [
        {
          input: 105,
          output: 56,
          cacheRead: 10,
          cacheWrite: 5,
          reasoning: 7,
          totalTokens: 176,
          costTotal: 0.0037,
          totalFromProvider: false,
        },
      ],
      toolUsages: [
        {
          input: 1,
          output: 2,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: null,
          totalTokens: 3,
          costTotal: 0.0003,
          totalFromProvider: null,
        },
      ],
    });
    assert.deepEqual(fork.ledger, {
      present: true,
      timeKnown: false,
      comparableToEntries: false,
      modelUsages: [],
      toolUsages: [],
    });
  } finally {
    await removeDir(dir);
  }
});

test("snapshot in a read-only directory is copied and read without creating sidecars", async () => {
  const dir = await createTempDir();
  const roDir = await createTempDir();
  try {
    const fixture = await buildSyntheticSnapshot(dir);
    const roSnapshot = join(roDir, "frozen.sqlite");
    await copyFile(fixture.dbPath, roSnapshot);
    const before = await snapshotDirState(roDir);
    await chmod(roSnapshot, 0o444);
    await chmod(roDir, 0o555);
    try {
      const result = await readFrozenSnapshot({
        snapshotPath: roSnapshot,
        allow: { threadIds: [fixture.mainId], roles: { [fixture.mainId]: "main" } },
        limits: { maxThreads: 2, maxEntriesPerThread: 50, maxTasksPerThread: 5 },
      });
      assertNormalizedShape(result);
      assert.equal(result.status, "ok");
      assert.equal(result.threads[0].entries.length, 11);
      assert.deepEqual((await readdir(roDir)).sort(), ["frozen.sqlite"]);
      assert.deepEqual(await snapshotDirState(roDir), before);
    } finally {
      await chmod(roDir, 0o755);
      await chmod(roSnapshot, 0o600);
    }
  } finally {
    await removeDir(dir);
    await removeDir(roDir);
  }
});
