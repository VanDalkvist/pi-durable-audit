import { DatabaseSync } from "node:sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineTask, Harness, createRegistry, recordUsage } from "@earendil-works/pi-durable";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import { createModels } from "@earendil-works/pi-ai";
import { mkdtemp, copyFile, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

/** Synthetic canaries: any appearance in a reader result would be a privacy leak. */
export const CANARIES = Object.freeze({
  systemPrompt: "PI_AUDIT_CANARY_SYSTEM_PROMPT_9f2a",
  sectionValue: "PI_AUDIT_CANARY_SECTION_VALUE_31bc",
  toolDescription: "PI_AUDIT_CANARY_TOOL_DESCRIPTION_7d1e",
  userText: "PI_AUDIT_CANARY_USER_TEXT_52aa",
  imageData: "PI_AUDIT_CANARY_IMAGE_BASE64_47c0",
  inputText: "PI_AUDIT_CANARY_INPUT_TEXT_feb1",
  pluginName: "PI_AUDIT_CANARY_PLUGIN_NAME_2b6c",
  subagentName: "PI_AUDIT_CANARY_SUBAGENT_NAME_81df",
  assistantText: "PI_AUDIT_CANARY_ASSISTANT_TEXT_0a4d",
  thinking: "PI_AUDIT_CANARY_THINKING_5710",
  toolArgs: "PI_AUDIT_CANARY_TOOL_ARGS_e7b3",
  toolResult: "PI_AUDIT_CANARY_TOOL_RESULT_6c9e",
  toolDetails: "PI_AUDIT_CANARY_TOOL_DETAILS_d2a5",
  nestedArgs: "PI_AUDIT_CANARY_NESTED_ARGS_90f4",
  nestedError: "PI_AUDIT_CANARY_NESTED_ERROR_a188",
  diagnostics: "PI_AUDIT_CANARY_DIAGNOSTICS_4b2f",
  errorMessage: "PI_AUDIT_CANARY_ERROR_MESSAGE_cc03",
  summary: "PI_AUDIT_CANARY_SUMMARY_1e78",
  handoff: "PI_AUDIT_CANARY_HANDOFF_6a90",
  taskInput: "PI_AUDIT_CANARY_TASK_INPUT_3f55",
  taskOutcome: "PI_AUDIT_CANARY_TASK_OUTCOME_8d71",
  disallowedThread: "PI_AUDIT_CANARY_DISALLOWED_THREAD_b624",
  foreignSecret: "PI_AUDIT_CANARY_FOREIGN_SECRET_1029",
  pathText: "/Users/synthetic-private/PI_AUDIT_CANARY_PATH/secret.txt",
  secretText: "sk-PI_AUDIT_CANARY_SECRET_7f4d9a2c",
});

export const CANARY_LIST = Object.freeze(Object.values(CANARIES));

export const SYNTHETIC_TASK = defineTask({
  name: "synthetic.audit.task",
  version: 1,
  initial: () => ({ phase: "work" }),
  phases: {
    work: async () => {},
  },
  abort: async () => {},
});

export async function createTempDir(prefix = "pi-durable-audit-reader-test-") {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function removeDir(path) {
  await rm(path, { recursive: true, force: true });
}

export async function fileSha256(path) {
  const bytes = await readFile(path);
  return createHash("sha256").update(bytes).digest("hex");
}

export async function snapshotDirState(dir) {
  const names = (await readdir(dir)).sort();
  const entries = [];
  for (const name of names) {
    const bytes = await readFile(join(dir, name));
    entries.push({
      name,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return entries;
}

async function cleanStoreFiles(dbPath) {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    await rm(dbPath + suffix, { force: true });
  }
}

export async function openWriter(dbPath) {
  const db = await openNodeSqliteDatabase(dbPath);
  const store = await openStore(sqliteBackend(db), BACKGROUND_CONTEXT, { outbox: false });
  const storage = await StoreStorage.open(store, "pi.harness.durable", BACKGROUND_CONTEXT);
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    BACKGROUND_CONTEXT,
  );
  return {
    db,
    store,
    harness,
    async close() {
      try {
        await harness.close(BACKGROUND_CONTEXT);
      } catch {
        // ignore
      }
      try {
        await store.close(BACKGROUND_CONTEXT);
      } catch {
        // ignore
      }
      try {
        await db.close();
      } catch {
        // ignore
      }
    },
  };
}

function mutateRecord(dbPath, table, id, mutate) {
  const db = new DatabaseSync(dbPath);
  const row = db.prepare(`SELECT record FROM "${table}" WHERE id = ?`).get(id);
  if (row === undefined) {
    db.close();
    throw new Error(`missing synthetic fixture row ${table}`);
  }
  const record = JSON.parse(row.record);
  mutate(record);
  db.prepare(`UPDATE "${table}" SET record = ? WHERE id = ?`).run(JSON.stringify(record), id);
  db.close();
}

export function mutateEntryRecord(dbPath, entryId, mutate) {
  mutateRecord(dbPath, "pi.harness.durable:entries", entryId, mutate);
}

export function mutateTaskRecord(dbPath, taskId, mutate) {
  mutateRecord(dbPath, "pi.harness.durable:tasks", taskId, mutate);
}

export function mutateConversationRecord(dbPath, conversationId, mutate) {
  mutateRecord(dbPath, "pi.harness.durable:conversations", conversationId, mutate);
}

/** Test-only mutation of a synthetic usage document's stored base revision. */
export function mutateUsageDocument(dbPath, conversationId, mutate) {
  const db = new DatabaseSync(dbPath);
  const document = db
    .prepare(
      "SELECT id FROM chord_documents WHERE owner = 'pi.harness.durable' AND namespace = ? AND kind = 'pi.usage' AND key = '' AND retired_at IS NULL ORDER BY id DESC LIMIT 1",
    )
    .get(`conversation:${conversationId}`);
  if (document === undefined) {
    db.close();
    throw new Error("missing synthetic usage document");
  }
  const revision = db
    .prepare(
      "SELECT seq, content FROM chord_revisions WHERE document_id = ? AND kind = 'base' ORDER BY seq DESC LIMIT 1",
    )
    .get(document.id);
  const value = JSON.parse(revision.content);
  mutate(value);
  db.prepare("UPDATE chord_revisions SET content = ? WHERE document_id = ? AND seq = ?").run(
    JSON.stringify(value),
    document.id,
    revision.seq,
  );
  db.close();
}

/** Test-only SQLite mutation of a synthetic fixture to produce unsupported-schema controls. */
export function mutateRawSqlite(dbPath, statement, ...params) {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare(statement).run(...params);
  } finally {
    db.close();
  }
}

export async function buildSyntheticSnapshot(dir, { name = "snapshot.sqlite" } = {}) {
  const dbPath = join(dir, name);
  await cleanStoreFiles(dbPath);
  const writer = await openWriter(dbPath);
  const { harness } = writer;

  const now = 1766900000000;
  const ids = {};
  const main = await harness.root(BACKGROUND_CONTEXT);
  const other = await harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);

  const taskIds = [];
  await harness.commit(async (tx) => {
    await tx.appendEntry(other.id, {
      kind: "pi.user",
      model: [{ role: "user", content: CANARIES.disallowedThread, timestamp: now - 5000 }],
    });

    const sys = await tx.appendEntry(main.id, {
      kind: "pi.system",
      model: [
        {
          role: "system",
          content: CANARIES.systemPrompt,
          sections: { alpha: CANARIES.sectionValue, beta: null },
          toolsAdded: [
            { name: "bash", description: CANARIES.toolDescription, parameters: {} },
            { name: "codemode", description: "synthetic", parameters: {} },
          ],
          toolsRemoved: [{ name: "oldTool" }],
          timestamp: now,
        },
      ],
    });
    ids.system = sys.id;

    const user = await tx.appendEntry(main.id, {
      kind: "pi.user",
      model: [
        {
          role: "user",
          content: [
            { type: "text", text: `${CANARIES.userText} ${CANARIES.pathText} ${CANARIES.secretText}` },
            { type: "image", data: CANARIES.imageData, mimeType: "image/png" },
          ],
          timestamp: now + 10,
        },
      ],
    });
    ids.user = user.id;

    const inputPlugin = await tx.appendEntry(main.id, {
      kind: "pi.harness.input",
      model: [{ role: "user", content: CANARIES.inputText, timestamp: now + 20 }],
      data: { author: { kind: "plugin", plugin: CANARIES.pluginName, name: CANARIES.pluginName } },
    });
    ids.inputPlugin = inputPlugin.id;

    const inputSubagent = await tx.appendEntry(main.id, {
      kind: "pi.harness.input",
      model: [{ role: "user", content: CANARIES.inputText, timestamp: now + 30 }],
      data: {
        author: {
          kind: "subagent",
          conversation: "conv-synthetic",
          name: CANARIES.subagentName,
          outcome: "answered",
        },
      },
    });
    ids.inputSubagent = inputSubagent.id;

    const assistant = await tx.appendEntry(main.id, {
      kind: "pi.assistant",
      model: [
        {
          role: "assistant",
          content: [
            { type: "text", text: CANARIES.assistantText },
            { type: "thinking", thinking: CANARIES.thinking },
            { type: "toolCall", id: "call-1", name: "codemode", arguments: { script: CANARIES.toolArgs } },
            { type: "toolCall", id: "call-2", name: "bash", arguments: { command: CANARIES.toolArgs } },
          ],
          api: "openai-completions",
          provider: "synthetic-provider",
          model: "synthetic-model",
          thinkingLevel: "high",
          stopReason: "toolUse",
          usage: {
            input: 100,
            output: 50,
            cacheRead: 10,
            cacheWrite: 5,
            cacheWrite1h: 1,
            reasoning: 7,
            imageOutput: 2,
            totalTokens: 165,
            cost: {
              input: 0.001,
              output: 0.002,
              cacheRead: 0.0001,
              cacheWrite: 0.0002,
              total: 0.0033,
              totalFromProvider: false,
            },
          },
          timestamp: now + 1000,
          durationMs: 800,
        },
      ],
    });
    ids.assistant = assistant.id;

    const task1 = await tx.createTask(
      SYNTHETIC_TASK,
      { secret: CANARIES.taskInput, kind: "first" },
      { ownership: { kind: "conversation" }, conversationId: main.id, background: true },
    );
    const task2 = await tx.createTask(
      SYNTHETIC_TASK,
      { secret: CANARIES.taskInput, kind: "second" },
      { ownership: { kind: "conversation" }, conversationId: main.id, background: false },
    );
    taskIds.push({ id: task1, thread: "main" }, { id: task2, thread: "main" });
    return null;
  }, BACKGROUND_CONTEXT);

  const forkRecord = await harness.commit(
    (tx) => tx.forkConversation(main.id, ids.assistant, { ownership: { kind: "ownerless" } }),
    BACKGROUND_CONTEXT,
  );
  const forkId = forkRecord.id;

  const forkEntry = await harness.commit(
    (tx) =>
      tx.appendEntry(forkId, {
        kind: "pi.user",
        model: [{ role: "user", content: `${CANARIES.userText}_fork_own`, timestamp: now + 1500 }],
      }),
    BACKGROUND_CONTEXT,
  );
  ids.forkEntry = forkEntry.id;

  const forkTask = await harness.commit(
    (tx) =>
      tx.createTask(
        SYNTHETIC_TASK,
        { secret: CANARIES.taskInput },
        { ownership: { kind: "conversation" }, conversationId: forkId, background: false },
      ),
    BACKGROUND_CONTEXT,
  );
  taskIds.push({ id: forkTask, thread: "fork" });

  const otherTask = await harness.commit(
    (tx) =>
      tx.createTask(
        SYNTHETIC_TASK,
        { secret: CANARIES.disallowedThread },
        { ownership: { kind: "conversation" }, conversationId: other.id, background: false },
      ),
    BACKGROUND_CONTEXT,
  );
  taskIds.push({ id: otherTask, thread: "other" });

  await harness.commit(async (tx) => {
    const toolResult = await tx.appendEntry(main.id, {
      kind: "pi.tool-result",
      model: [
        {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "codemode",
          content: [
            { type: "text", text: CANARIES.toolResult },
            { type: "image", data: CANARIES.imageData, mimeType: "image/png" },
          ],
          details: {
            calls: [{ id: "call-1/1", name: "bash", args: CANARIES.toolDetails, status: "ok" }],
          },
          nestedCalls: {
            calls: [
              {
                id: "call-1/1",
                name: "bash",
                arguments: { command: CANARIES.nestedArgs },
                status: "ok",
                durationMs: 12,
              },
              {
                id: "call-1/2",
                name: "read",
                argumentsBytes: 42,
                status: "error",
                durationMs: 5,
                error: CANARIES.nestedError,
              },
            ],
            complete: false,
          },
          isError: false,
          timestamp: now + 2000,
          durationMs: 950,
        },
      ],
      data: { diagnostics: [{ code: CANARIES.diagnostics }] },
    });
    ids.toolResult = toolResult.id;

    const toolResultError = await tx.appendEntry(main.id, {
      kind: "pi.tool-result",
      model: [
        {
          role: "toolResult",
          toolCallId: "call-2",
          toolName: "bash",
          content: [{ type: "text", text: CANARIES.toolResult }],
          isError: true,
          timestamp: now + 2100,
          durationMs: 50,
        },
      ],
    });
    ids.toolResultError = toolResultError.id;

    const assistantError = await tx.appendEntry(main.id, {
      kind: "pi.assistant",
      model: [
        {
          role: "assistant",
          content: [{ type: "text", text: CANARIES.assistantText }],
          api: "openai-completions",
          provider: "synthetic-provider",
          model: "synthetic-model",
          stopReason: "error",
          errorMessage: CANARIES.errorMessage,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          timestamp: now + 3000,
          durationMs: 120,
        },
      ],
    });
    ids.assistantError = assistantError.id;

    const compaction = await tx.appendEntry(main.id, {
      kind: "pi.compaction",
      head: ids.system,
      model: [{ role: "user", content: CANARIES.summary, timestamp: now + 4000 }],
      data: { reason: "threshold" },
    });
    ids.compaction = compaction.id;

    const resetHandoff = await tx.appendEntry(main.id, {
      kind: "pi.reset",
      model: [{ role: "user", content: CANARIES.handoff, timestamp: now + 5000 }],
    });
    ids.resetHandoff = resetHandoff.id;

    const resetPlain = await tx.appendEntry(main.id, { kind: "pi.reset" });
    ids.resetPlain = resetPlain.id;

    await recordUsage(tx, main.id, "models", "synthetic-provider/synthetic-model", {
      input: 100,
      output: 50,
      cacheRead: 10,
      cacheWrite: 5,
      reasoning: 7,
      totalTokens: 165,
      cost: {
        input: 0.001,
        output: 0.002,
        cacheRead: 0.0001,
        cacheWrite: 0.0002,
        total: 0.0033,
        totalFromProvider: false,
      },
    });
    await recordUsage(tx, main.id, "tools", "bash", {
      input: 1,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 3,
      cost: { input: 0.0001, output: 0.0002, cacheRead: 0, cacheWrite: 0, total: 0.0003 },
    });
    return null;
  }, BACKGROUND_CONTEXT);

  await harness.commit(async (tx) => {
    await recordUsage(tx, main.id, "models", "synthetic-provider/synthetic-model", {
      input: 5,
      output: 6,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 11,
      cost: { input: 0.0001, output: 0.0002, cacheRead: 0, cacheWrite: 0, total: 0.0004, totalFromProvider: false },
    });
    return null;
  }, BACKGROUND_CONTEXT);

  await harness.commit(
    (tx) =>
      tx.createSubmission({
        conversationId: main.id,
        type: "write",
        status: "done",
        entry: ids.user,
      }),
    BACKGROUND_CONTEXT,
  );

  await writer.close();

  const byThread = (thread) => taskIds.filter((item) => item.thread === thread).map((item) => item.id);
  const [mainTask1, mainTask2] = byThread("main");
  const [forkTaskId] = byThread("fork");
  const [otherTaskId] = byThread("other");
  mutateTaskRecord(dbPath, mainTask1, (record) => {
    record.state = { status: "terminal", outcome: CANARIES.taskOutcome };
    record.startedAt = now + 100;
    record.endedAt = now + 200;
    record.abortRequested = false;
    record.background = true;
  });
  mutateTaskRecord(dbPath, mainTask2, (record) => {
    record.state = { status: "running", checkpoint: { phase: "work" } };
    record.startedAt = now + 300;
    delete record.endedAt;
    record.abortRequested = true;
    record.background = false;
  });
  mutateTaskRecord(dbPath, forkTaskId, (record) => {
    record.state = { status: "terminal", outcome: CANARIES.taskOutcome };
    record.startedAt = now + 400;
    record.endedAt = now + 500;
    record.abortRequested = false;
    record.background = false;
  });
  mutateTaskRecord(dbPath, otherTaskId, (record) => {
    record.state = { status: "terminal", outcome: CANARIES.disallowedThread };
    record.startedAt = now + 600;
    record.endedAt = now + 700;
    record.abortRequested = false;
    record.background = false;
  });

  return {
    dbPath,
    mainId: String(main.id),
    forkId: String(forkId),
    disallowedId: String(other.id),
    entryIds: Object.fromEntries(Object.entries(ids).map(([key, value]) => [key, String(value)])),
    taskIds: {
      main: [String(mainTask1), String(mainTask2)],
      fork: String(forkTaskId),
      disallowed: String(otherTaskId),
    },
  };
}

/** Builds a synthetic snapshot with many public-API tasks on two conversations. */
export async function buildManyTasksSnapshot(dir, counts = [150, 80]) {
  const dbPath = join(dir, "many-tasks.sqlite");
  await cleanStoreFiles(dbPath);
  const writer = await openWriter(dbPath);
  const { harness } = writer;
  const root = await harness.root(BACKGROUND_CONTEXT);
  const other = await harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
  await harness.commit(async (tx) => {
    for (let index = 0; index < counts[0]; index += 1) {
      await tx.createTask(
        SYNTHETIC_TASK,
        { index, secret: CANARIES.taskInput },
        { ownership: { kind: "conversation" }, conversationId: root.id, background: index % 2 === 0 },
      );
    }
    for (let index = 0; index < counts[1]; index += 1) {
      await tx.createTask(
        SYNTHETIC_TASK,
        { index, secret: CANARIES.taskInput },
        { ownership: { kind: "conversation" }, conversationId: other.id, background: false },
      );
    }
    return null;
  }, BACKGROUND_CONTEXT);
  await writer.close();
  return {
    dbPath,
    rootId: String(root.id),
    otherId: String(other.id),
    counts,
  };
}

/** Builds a WAL-mode store with an open writer and copies main + -wal bytes into a frozen snapshot dir. */
export async function buildWalSnapshotFixture(sourceDir, snapshotDir) {
  const sourcePath = join(sourceDir, "live.sqlite");
  await cleanStoreFiles(sourcePath);
  const writer = await openWriter(sourcePath);
  const { harness } = writer;
  const now = 1766900100000;
  const root = await harness.root(BACKGROUND_CONTEXT);
  const count = 24;
  await harness.commit(async (tx) => {
    for (let i = 0; i < count; i += 1) {
      await tx.appendEntry(root.id, {
        kind: "pi.user",
        model: [
          {
            role: "user",
            content: [{ type: "text", text: `${CANARIES.userText}_wal_${i}` }],
            timestamp: now + i,
          },
        ],
      });
    }
    return null;
  }, BACKGROUND_CONTEXT);

  const walPath = sourcePath + "-wal";
  const walInfo = await stat(walPath).catch(() => null);
  if (!walInfo || walInfo.size === 0) {
    await writer.close();
    throw new Error("synthetic WAL fixture did not create a non-empty WAL");
  }
  const snapshotPath = join(snapshotDir, "snapshot.sqlite");
  await cleanStoreFiles(snapshotPath);
  await copyFile(sourcePath, snapshotPath);
  await copyFile(walPath, snapshotPath + "-wal");
  return {
    snapshotPath,
    sourcePath,
    walPath,
    count,
    threadId: String(root.id),
    close: () => writer.close(),
  };
}

