import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Harness, createRegistry, recordUsage } from "@earendil-works/pi-durable";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import { createModels } from "@earendil-works/pi-ai/models";
import { DatabaseSync } from "node:sqlite";

export const CANARIES = Object.freeze({
  userText: "SYNTH_CANARY_USER_TEXT_7a1f",
  toolArgs: "SYNTH_CANARY_TOOL_ARGS_3b2c",
  toolResult: "SYNTH_CANARY_TOOL_RESULT_9d4e",
  assistantText: "SYNTH_CANARY_ASSISTANT_TEXT_5c6f",
  followUp: "SYNTH_CANARY_FOLLOW_UP_2e8a",
  errorMessage: "SYNTH_CANARY_ERROR_MESSAGE_4f0b",
  thinking: "SYNTH_CANARY_THINKING_6a7d",
});

export const SYNTHETIC_USAGE_1 = Object.freeze({
  input: 100, output: 50, cacheRead: 10, cacheWrite: 5, reasoning: 7, totalTokens: 165,
  cost: { input: 0.001, output: 0.002, cacheRead: 0.0001, cacheWrite: 0.0002, total: 0.0033, totalFromProvider: false },
});
export const SYNTHETIC_USAGE_2 = Object.freeze({
  input: 10, output: 5, cacheRead: 2, cacheWrite: 1, reasoning: 1, totalTokens: 18,
  cost: { input: 0.0004, output: 0.0005, cacheRead: 0.00005, cacheWrite: 0.00005, total: 0.001, totalFromProvider: true },
});
export const SYNTHETIC_USAGE_3 = Object.freeze({
  input: 4, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 1, totalTokens: 6,
  cost: { input: 0.0001, output: 0.0001, cacheRead: 0, cacheWrite: 0, total: 0.0002, totalFromProvider: false },
});

function assistantMessage(content, { stopReason, usage, timestamp, durationMs }) {
  return {
    role: "assistant", content, api: "openai-completions", provider: "synthetic-provider",
    model: "synthetic-model", stopReason, usage, timestamp, ...(durationMs === undefined ? {} : { durationMs }),
  };
}

/**
 * Build a synthetic frozen Pi Roam 1.12.0 worker snapshot using only public Chord/Durable APIs.
 * Contains a task phase (input + toolUse + tool result + final stop) and a follow-up phase,
 * with canary text in every raw content position. Never reads any real database.
 */
export async function buildSyntheticWorkerSnapshot(dir, { name = "snapshot.sqlite", wal = false } = {}) {
  const dbPath = join(dir, name);
  const db = await openNodeSqliteDatabase(dbPath);
  if (wal) await db.exec("PRAGMA journal_mode=WAL");
  const store = await openStore(sqliteBackend(db), BACKGROUND_CONTEXT, { outbox: false });
  const storage = await StoreStorage.open(store, "pi.harness.durable", BACKGROUND_CONTEXT);
  const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry() }, BACKGROUND_CONTEXT);
  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    const ids = {};
    await harness.commit(async (tx) => {
      ids.input1 = (await tx.appendEntry(root.id, {
        kind: "pi.harness.input",
        model: [{ role: "user", content: [{ type: "text", text: CANARIES.userText }], timestamp: 1766900001000 }],
        data: { author: { kind: "person", name: "synthetic" } },
      })).id;
      ids.assistant1 = (await tx.appendEntry(root.id, {
        kind: "pi.assistant",
        model: [assistantMessage([
          { type: "text", text: CANARIES.assistantText },
          { type: "thinking", thinking: CANARIES.thinking },
          { type: "toolCall", id: "call-1", name: "bash", arguments: { command: CANARIES.toolArgs } },
        ], { stopReason: "toolUse", usage: SYNTHETIC_USAGE_1, timestamp: 1766900001100, durationMs: 100 })],
      })).id;
      ids.result1 = (await tx.appendEntry(root.id, {
        kind: "pi.tool-result",
        model: [{
          role: "toolResult", toolCallId: "call-1", toolName: "bash",
          content: [{ type: "text", text: CANARIES.toolResult }], isError: false,
          timestamp: 1766900002000, durationMs: 950,
          nestedCalls: { calls: [{ id: "call-1/1", name: "bash", status: "ok", durationMs: 12 }], complete: false },
        }],
        data: { diagnostics: [{ code: "SYNTH_DIAG", message: CANARIES.errorMessage }] },
      })).id;
      ids.assistant2 = (await tx.appendEntry(root.id, {
        kind: "pi.assistant",
        model: [assistantMessage([{ type: "text", text: CANARIES.assistantText }], {
          stopReason: "stop", usage: SYNTHETIC_USAGE_2, timestamp: 1766900003000, durationMs: 120,
        })],
      })).id;
      ids.input2 = (await tx.appendEntry(root.id, {
        kind: "pi.harness.input",
        model: [{ role: "user", content: [{ type: "text", text: CANARIES.followUp }], timestamp: 1766900004000 }],
        data: { author: { kind: "person", name: "synthetic" } },
      })).id;
      ids.assistant3 = (await tx.appendEntry(root.id, {
        kind: "pi.assistant",
        model: [assistantMessage([{ type: "text", text: CANARIES.assistantText }], {
          stopReason: "stop", usage: SYNTHETIC_USAGE_3, timestamp: 1766900004100, durationMs: 50,
        })],
      })).id;
      await recordUsage(tx, root.id, "models", "synthetic/synthetic-model", SYNTHETIC_USAGE_1);
      return null;
    }, BACKGROUND_CONTEXT);
    const fork = await harness.commit(
      (tx) => tx.forkConversation(root.id, ids.assistant1, { ownership: { kind: "ownerless" } }),
      BACKGROUND_CONTEXT,
    );
    return { dbPath, mainId: String(root.id), forkId: String(fork.id), ids };
  } finally {
    try { await harness.close(BACKGROUND_CONTEXT); } catch {}
    try { await store.close(BACKGROUND_CONTEXT); } catch {}
    try { await db.close(); } catch {}
  }
}

export async function makeTempDir(prefix = "pi-durable-audit-test-") {
  return mkdtemp(join(tmpdir(), prefix));
}
export async function removeTempDir(dir) {
  await rm(dir, { recursive: true, force: true });
}

/**
 * Test-only instrumentation: append synthetic task rows to a synthetic worker snapshot
 * (never used by product code; keeps table definition/version stamps consistent).
 */
export function addSyntheticTasks(dbPath, countsByConversation, startId = 9000) {
  const db = new DatabaseSync(dbPath);
  try {
    const insert = db.prepare(
      'INSERT INTO "pi.harness.durable:tasks" (id, conversation_id, kind, status, abort_requested, background, record, "record$v", "$v") VALUES (?, ?, ?, ?, ?, ?, ?, 1, 2)',
    );
    let id = startId;
    for (const [conversationId, count] of Object.entries(countsByConversation)) {
      for (let i = 0; i < count; i += 1) {
        const record = {
          id, conversationId: Number(conversationId), kind: "pi.synthetic", state: { status: i % 2 ? "terminal" : "running" },
          startedAt: 1766900000000 + i, endedAt: i % 2 ? 1766900000000 + i + 10 : null,
          abortRequested: i % 5 === 0, background: i % 3 === 0,
        };
        insert.run(id, Number(conversationId), "pi.synthetic", record.state.status, record.abortRequested ? 1 : 0, record.background ? 1 : 0, JSON.stringify(record));
        id += 1;
      }
    }
  } finally {
    db.close();
  }
}


/**
 * Synthetic multi-page worker snapshot for bounded paging tests (public APIs only).
 * 1200 entries and 1100 tasks in one thread; a tool call/result pair straddles the 500-entry
 * page boundary (entry #500/#501), the task phase spans it (input #1, final stop #511),
 * and the cumulative UsageDoc ledger is added once.
 */
export async function buildPagingSnapshot(dir, { entries = 1200, tasks = 1100, name = "paging.sqlite" } = {}) {
  const dbPath = join(dir, name);
  const db = await openNodeSqliteDatabase(dbPath);
  const store = await openStore(sqliteBackend(db), BACKGROUND_CONTEXT, { outbox: false });
  const storage = await StoreStorage.open(store, "pi.harness.durable", BACKGROUND_CONTEXT);
  const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry() }, BACKGROUND_CONTEXT);
  const usageA = {
    input: 11, output: 7, cacheRead: 3, cacheWrite: 1, reasoning: 2, totalTokens: 22,
    cost: { input: 0.001, output: 0.002, cacheRead: 0.0001, cacheWrite: 0.0001, total: 0.0032, totalFromProvider: false },
  };
  const usageB = {
    input: 13, output: 5, cacheRead: 2, cacheWrite: 1, reasoning: 1, totalTokens: 21,
    cost: { input: 0.0011, output: 0.0015, cacheRead: 0.0001, cacheWrite: 0.0001, total: 0.0028, totalFromProvider: false },
  };
  const usageC = {
    input: 17, output: 6, cacheRead: 4, cacheWrite: 2, reasoning: 2, totalTokens: 29,
    cost: { input: 0.0012, output: 0.0018, cacheRead: 0.0002, cacheWrite: 0.0002, total: 0.0034, totalFromProvider: true },
  };
  const msg = (content, opts) => ({
    role: "assistant", content, api: "openai-completions", provider: "synthetic-provider",
    model: "synthetic-model", ...opts,
  });
  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    const specs = [];
    specs.push({ kind: "pi.harness.input", model: [{ role: "user", content: [{ type: "text", text: CANARIES.userText }], timestamp: 1000 }], data: { author: { kind: "person", name: "synthetic" } } });
    specs.push({ kind: "pi.assistant", model: [msg([{ type: "text", text: CANARIES.assistantText }, { type: "toolCall", id: "call-1", name: "bash", arguments: { command: CANARIES.toolArgs } }], { stopReason: "toolUse", usage: usageA, timestamp: 1100, durationMs: 100 }) ] });
    specs.push({ kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "call-1", toolName: "bash", content: [{ type: "text", text: CANARIES.toolResult }], isError: false, timestamp: 1200, durationMs: 50 }], data: { diagnostics: [] } });
    for (let i = 3; i < 499; i += 1) {
      specs.push({ kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: CANARIES.userText }], timestamp: 1200 + i * 3 }] });
    }
    // entries #500 and #501 (1-based): boundary tool call / result
    specs.push({ kind: "pi.assistant", model: [msg([{ type: "text", text: CANARIES.assistantText }, { type: "toolCall", id: "boundary-call", name: "read", arguments: { path: CANARIES.toolArgs } }], { stopReason: "toolUse", usage: usageB, timestamp: 7000, durationMs: 100 }) ] });
    specs.push({ kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "boundary-call", toolName: "read", content: [{ type: "text", text: CANARIES.toolResult }], isError: false, timestamp: 7100, durationMs: 50 }], data: { diagnostics: [] } });
    for (let i = 501; i < 510; i += 1) {
      specs.push({ kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: CANARIES.userText }], timestamp: 7150 + (i - 501) * 5 }] });
    }
    specs.push({ kind: "pi.assistant", model: [msg([{ type: "text", text: CANARIES.assistantText }], { stopReason: "stop", usage: usageC, timestamp: 8000, durationMs: 200 })] });
    for (let i = 511; i < entries; i += 1) {
      specs.push({ kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: CANARIES.userText }], timestamp: 9000 + (i - 511) * 10 }] });
    }
    if (specs.length !== entries) throw new Error("paging fixture entry count mismatch");
    const ids = [];
    for (let offset = 0; offset < specs.length; offset += 200) {
      const chunk = specs.slice(offset, offset + 200);
      await harness.commit(async (tx) => {
        for (const spec of chunk) {
          const entry = await tx.appendEntry(root.id, spec);
          ids.push(String(entry.id));
        }
        if (offset === 0) {
          await recordUsage(tx, root.id, "models", "synthetic/synthetic-model", usageA);
        }
        return null;
      }, BACKGROUND_CONTEXT);
    }
    if (tasks > 0) addSyntheticTasks(dbPath, { [String(root.id)]: tasks }, 20000);
    return {
      dbPath,
      threadId: String(root.id),
      ids,
      boundaryCallId: ids[499],
      boundaryResultId: ids[500],
      phaseEndId: ids[510],
      expectedTokens: usageA.totalTokens + usageB.totalTokens + usageC.totalTokens,
      expectedLedgerTokens: usageA.totalTokens,
      expectedPhaseDurationMs: 8200 - 1000,
    };
  } finally {
    try { await harness.close(BACKGROUND_CONTEXT); } catch {}
    try { await store.close(BACKGROUND_CONTEXT); } catch {}
    try { await db.close(); } catch {}
  }
}

/**
 * Synthetic multi-thread paging fixture: two independent conversations with >500 entries and
 * >512 tasks total (thread A 1200 entries/700 tasks, thread B 600 entries/520 tasks), public APIs only.
 */
export async function buildMultiThreadPagingSnapshot(
  dir,
  { entriesA = 1200, tasksA = 700, entriesB = 600, tasksB = 520, name = "paging-multi.sqlite" } = {},
) {
  const dbPath = join(dir, name);
  const db = await openNodeSqliteDatabase(dbPath);
  const store = await openStore(sqliteBackend(db), BACKGROUND_CONTEXT, { outbox: false });
  const storage = await StoreStorage.open(store, "pi.harness.durable", BACKGROUND_CONTEXT);
  const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry() }, BACKGROUND_CONTEXT);
  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    const second = await harness.commit(
      (tx) => tx.createConversation({ ownership: { kind: "ownerless" } }),
      BACKGROUND_CONTEXT,
    );
    const buildSpecs = (count, baseTs) => {
      const specs = [{
        kind: "pi.harness.input",
        model: [{ role: "user", content: [{ type: "text", text: CANARIES.userText }], timestamp: baseTs }],
        data: { author: { kind: "person", name: "synthetic" } },
      }];
      for (let i = 1; i < count - 1; i += 1) {
        specs.push({
          kind: "pi.user",
          model: [{ role: "user", content: [{ type: "text", text: CANARIES.userText }], timestamp: baseTs + i * 10 }],
        });
      }
      specs.push({
        kind: "pi.assistant",
        model: [assistantMessage([{ type: "text", text: CANARIES.assistantText }], {
          stopReason: "stop", usage: SYNTHETIC_USAGE_2, timestamp: baseTs + (count - 1) * 10, durationMs: 10,
        })],
      });
      return specs;
    };
    const appendSpecs = async (conversationId, specs) => {
      const ids = [];
      for (let offset = 0; offset < specs.length; offset += 200) {
        const chunk = specs.slice(offset, offset + 200);
        await harness.commit(async (tx) => {
          for (const spec of chunk) {
            const entry = await tx.appendEntry(conversationId, spec);
            ids.push(String(entry.id));
          }
          if (offset === 0) await recordUsage(tx, conversationId, "models", "synthetic/synthetic-model", SYNTHETIC_USAGE_2);
          return null;
        }, BACKGROUND_CONTEXT);
      }
      return ids;
    };
    const specsA = buildSpecs(entriesA, 1766900000000);
    const specsB = buildSpecs(entriesB, 1766901000000);
    if (specsA.length !== entriesA || specsB.length !== entriesB) throw new Error("multi-thread paging fixture count mismatch");
    const idsA = await appendSpecs(root.id, specsA);
    const idsB = await appendSpecs(second.id, specsB);
    addSyntheticTasks(dbPath, { [String(root.id)]: tasksA, [String(second.id)]: tasksB }, 20000);
    return {
      dbPath,
      threadIds: [String(root.id), String(second.id)],
      idsByThread: { [String(root.id)]: idsA, [String(second.id)]: idsB },
      entriesById: { [String(root.id)]: entriesA, [String(second.id)]: entriesB },
      tasksById: { [String(root.id)]: tasksA, [String(second.id)]: tasksB },
    };
  } finally {
    try { await harness.close(BACKGROUND_CONTEXT); } catch {}
    try { await store.close(BACKGROUND_CONTEXT); } catch {}
    try { await db.close(); } catch {}
  }
}

/**
 * Synthetic mixed field-truncation fixture: main thread has one fractional usage input (entry fields
 * truncated) while a clean fork has no field truncation; tasks exist on both threads.
 */
export async function buildMixedFieldTruncationSnapshot(dir, { name = "mixed-truncation.sqlite" } = {}) {
  const dbPath = join(dir, name);
  const db = await openNodeSqliteDatabase(dbPath);
  const store = await openStore(sqliteBackend(db), BACKGROUND_CONTEXT, { outbox: false });
  const storage = await StoreStorage.open(store, "pi.harness.durable", BACKGROUND_CONTEXT);
  const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry() }, BACKGROUND_CONTEXT);
  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    const input1 = await harness.commit(
      (tx) => tx.appendEntry(root.id, {
        kind: "pi.harness.input",
        model: [{ role: "user", content: [{ type: "text", text: CANARIES.userText }], timestamp: 1766900001000 }],
        data: { author: { kind: "person", name: "synthetic" } },
      }),
      BACKGROUND_CONTEXT,
    );
    const assistant1 = await harness.commit(
      (tx) => tx.appendEntry(root.id, {
        kind: "pi.assistant",
        model: [assistantMessage([{ type: "text", text: CANARIES.assistantText }], {
          stopReason: "toolUse", usage: SYNTHETIC_USAGE_1, timestamp: 1766900001100, durationMs: 100,
        })],
      }),
      BACKGROUND_CONTEXT,
    );
    const fork = await harness.commit(
      (tx) => tx.forkConversation(root.id, assistant1.id, { ownership: { kind: "ownerless" } }),
      BACKGROUND_CONTEXT,
    );
    await harness.commit(async (tx) => {
      await tx.appendEntry(fork.id, {
        kind: "pi.user",
        model: [{ role: "user", content: [{ type: "text", text: CANARIES.followUp }], timestamp: 1766900002000 }],
      });
      await tx.appendEntry(fork.id, {
        kind: "pi.assistant",
        model: [assistantMessage([{ type: "text", text: CANARIES.assistantText }], {
          stopReason: "stop", usage: SYNTHETIC_USAGE_2, timestamp: 1766900002100, durationMs: 10,
        })],
      });
      const fractional = { ...SYNTHETIC_USAGE_1, input: 1.5 };
      await tx.appendEntry(root.id, {
        kind: "pi.assistant",
        model: [assistantMessage([{ type: "text", text: CANARIES.assistantText }], {
          stopReason: "stop", usage: fractional, timestamp: 1766900001200, durationMs: 10,
        })],
      });
      await recordUsage(tx, root.id, "models", "synthetic/synthetic-model", SYNTHETIC_USAGE_1);
      await recordUsage(tx, fork.id, "models", "synthetic/synthetic-model", SYNTHETIC_USAGE_2);
      return null;
    }, BACKGROUND_CONTEXT);
    addSyntheticTasks(dbPath, { [String(root.id)]: 2, [String(fork.id)]: 1 }, 30000);
    return {
      dbPath,
      mainId: String(root.id),
      forkId: String(fork.id),
      threadIds: [String(root.id), String(fork.id)],
      ids: { input1: String(input1.id), assistant1: String(assistant1.id) },
    };
  } finally {
    try { await harness.close(BACKGROUND_CONTEXT); } catch {}
    try { await store.close(BACKGROUND_CONTEXT); } catch {}
    try { await db.close(); } catch {}
  }
}
