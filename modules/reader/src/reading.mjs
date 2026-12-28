import { FORMAT_VERSION, ISSUE_CODES, PAGE_SIZE } from "./constants.mjs";
import { isPlainObject, projectEntry, projectLedger, projectParentId, projectTask } from "./projection.mjs";

function boundsOf(normalized) {
  return {
    maxThreads: normalized.limits.maxThreads,
    maxEntriesPerThread: normalized.limits.maxEntriesPerThread,
    maxTasksPerThread: normalized.limits.maxTasksPerThread,
  };
}

async function readConversationMetaAndTasks(harness, context, normalized) {
  return harness.commit(async (tx) => {
    const out = [];
    for (const idText of normalized.threadIds) {
      const id = Number(idText);
      const conversation = await tx.conversation(id);
      const tasks = [];
      let tasksTruncated = false;
      if (conversation !== undefined) {
        const maxTasks = normalized.limits.maxTasksPerThread;
        let cursor;
        while (true) {
          const remaining = maxTasks + 1 - tasks.length;
          const page = await tx.scanTasks(
            { conversationId: id, order: "ascending" },
            Math.min(remaining, PAGE_SIZE),
            cursor,
          );
          for (const task of page.items) {
            if (isPlainObject(task) && task.conversationId !== undefined && task.conversationId !== id) continue;
            tasks.push(task);
            if (tasks.length > maxTasks) {
              tasksTruncated = true;
              break;
            }
          }
          if (tasksTruncated || page.next === undefined || page.items.length === 0) break;
          cursor = page.next;
        }
        if (tasksTruncated) tasks.length = maxTasks;
      }
      out.push({ idText, id, conversation, tasks, tasksTruncated });
    }
    return out;
  }, context);
}

async function readThreadEntries(harness, context, id, conversation, maxEntries) {
  const handle = await harness.conversation(id, context);
  if (handle === undefined) {
    return { entries: [], unknownKind: false, fieldsTruncated: false, entriesTruncated: false };
  }
  const query = { order: "ascending" };
  if (isPlainObject(conversation) && isPlainObject(conversation.parent)) {
    const at = conversation.parent.at;
    if (Number.isSafeInteger(at) && at >= 0) query.minEntryId = at + 1;
  }
  const rawEntries = [];
  let cursor;
  let truncated = false;
  while (true) {
    const remaining = maxEntries + 1 - rawEntries.length;
    const page = await handle.entries(query, Math.min(remaining, PAGE_SIZE), cursor, context);
    for (const entry of page.items) {
      if (!isPlainObject(entry) || entry.conversationId !== id) continue;
      rawEntries.push(entry);
      if (rawEntries.length > maxEntries) {
        truncated = true;
        break;
      }
    }
    if (truncated || page.next === undefined || page.items.length === 0) break;
    cursor = page.next;
  }
  if (truncated) rawEntries.length = maxEntries;

  const entries = [];
  let unknownKind = false;
  let fieldsTruncated = false;
  for (const rawEntry of rawEntries) {
    const projected = projectEntry(rawEntry);
    if (projected.unknownKind) unknownKind = true;
    if (projected.truncated) fieldsTruncated = true;
    entries.push(projected.entry);
  }
  return { entries, unknownKind, fieldsTruncated, entriesTruncated: truncated };
}

/**
 * Reads explicit allowlisted conversations through one public Durable Harness (read-only or live).
 * Only reads: the one commit callback reads conversation records and scans tasks without staging writes.
 * Returns the metadata-only thread facts and issue codes; throws raw provider errors for the caller to map.
 */
export async function readThreadsFromHarness(harness, context, normalized, UsageDoc) {
  const metaList = await readConversationMetaAndTasks(harness, context, normalized);
  const threads = [];
  const issues = [];
  for (const item of metaList) {
    const role = normalized.roles[item.idText] ?? "unknown";
    if (item.conversation === undefined) {
      issues.push(ISSUE_CODES.ALLOWED_THREAD_NOT_FOUND);
      threads.push({
        id: item.idText,
        role,
        parentId: null,
        present: false,
        completeness: "unknown",
        truncation: { entries: false, entriesFields: false, unknownKind: false, tasks: false, ledger: false },
        entries: [],
        tasks: [],
        ledger: null,
      });
      continue;
    }
    const entryResult = await readThreadEntries(
      harness,
      context,
      item.id,
      item.conversation,
      normalized.limits.maxEntriesPerThread,
    );
    const parent = projectParentId(item.conversation);
    const projectedTasks = item.tasks.map((task) => projectTask(task));
    const tasks = projectedTasks.map((projected) => projected.task);
    const tasksFieldsTruncated = projectedTasks.some((projected) => projected.truncated);
    const ledgerState = await harness.snapshot(UsageDoc, item.id, context);
    const ledgerProjection = projectLedger(ledgerState);
    const fieldsTruncated = entryResult.fieldsTruncated || parent.truncated;
    const truncation = {
      entries: entryResult.entriesTruncated,
      entriesFields: fieldsTruncated,
      unknownKind: entryResult.unknownKind,
      tasks: item.tasksTruncated || tasksFieldsTruncated,
      ledger: ledgerProjection.invalid || ledgerProjection.truncated,
    };

    if (entryResult.entriesTruncated) issues.push(ISSUE_CODES.ENTRIES_TRUNCATED);
    if (item.tasksTruncated) issues.push(ISSUE_CODES.TASKS_TRUNCATED);
    if (entryResult.unknownKind) issues.push(ISSUE_CODES.UNKNOWN_ENTRY_KIND);
    if (fieldsTruncated || tasksFieldsTruncated) issues.push(ISSUE_CODES.ENTRY_FIELDS_TRUNCATED);
    if (ledgerProjection.invalid) issues.push(ISSUE_CODES.LEDGER_INVALID);
    if (ledgerProjection.truncated) issues.push(ISSUE_CODES.LEDGER_TRUNCATED);

    const partial = Object.values(truncation).some(Boolean);
    threads.push({
      id: item.idText,
      role,
      parentId: parent.parentId,
      present: true,
      completeness: partial ? "partial" : "complete",
      truncation,
      entries: entryResult.entries,
      tasks,
      ledger: ledgerProjection.ledger,
    });
  }
  return { threads, issues };
}

export function assembleResult({ normalized, source, threads, issues }) {
  const codes = [...new Set(issues)].sort();
  const complete =
    threads.length > 0 &&
    codes.length === 0 &&
    threads.every((thread) => thread.completeness === "complete");
  return {
    formatVersion: FORMAT_VERSION,
    source: {
      ...source,
      completeness: complete ? "complete" : "partial",
    },
    status: complete ? "ok" : "partial",
    issues: codes.map((code) => ({ code })),
    bounds: boundsOf(normalized),
    threads,
  };
}

export function buildUnsupportedResult(normalized, kind, issueCode) {
  return {
    formatVersion: FORMAT_VERSION,
    source: {
      kind,
      inputFormatVersion: "unknown",
      storeSchemaVersion: "unknown",
      completeness: "unknown",
      inputSha256: null,
    },
    status: "unsupported",
    issues: [{ code: issueCode }],
    bounds: boundsOf(normalized),
    threads: [],
  };
}
