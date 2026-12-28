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
