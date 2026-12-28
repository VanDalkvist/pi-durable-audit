import { FORMAT_VERSION, ISSUE_CODES, PAGE_SIZE } from "./constants.mjs";
import { isPlainObject, projectEntry, projectLedger, projectOwnerId, projectParentId, projectTask } from "./projection.mjs";
import {
  absentWindow, advanceWindow, completedWindow, createPagingSession, encodeContinuation,
} from "./paging.mjs";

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
        ownerConversationId: null,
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
    const owner = projectOwnerId(item.conversation);
    const projectedTasks = item.tasks.map((task) => projectTask(task));
    const tasks = projectedTasks.map((projected) => projected.task);
    const tasksFieldsTruncated = projectedTasks.some((projected) => projected.truncated);
    const ledgerState = await harness.snapshot(UsageDoc, item.id, context);
    const ledgerProjection = projectLedger(ledgerState);
    const fieldsTruncated = entryResult.fieldsTruncated || parent.truncated || owner.truncated;
    const truncation = {
      entries: entryResult.entriesTruncated,
      entriesFields: fieldsTruncated,
      unknownKind: entryResult.unknownKind,
      tasks: item.tasksTruncated || tasksFieldsTruncated,
      ...(tasksFieldsTruncated ? { tasksFields: true } : {}),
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
      ownerConversationId: owner.ownerConversationId,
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

export function assembleResult({ normalized, source, threads, issues, paging }) {
  const codes = [...new Set(issues)].sort();
  const pagingComplete = paging === undefined || (paging.complete === true && paging.continuation === null);
  const complete =
    threads.length > 0 &&
    codes.length === 0 &&
    pagingComplete &&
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
    ...(paging === undefined ? {} : { paging }),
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


async function readPagedEntries(harness, context, id, conversation, maxEntries, state) {
  if (state.complete) {
    return {
      window: completedWindow(state),
      entries: [],
      fieldsTruncated: false,
      unknownKind: false,
      priorObserved: state.observed,
      nextState: state,
    };
  }
  const handle = await harness.conversation(id, context);
  if (handle === undefined) {
    return {
      window: absentWindow(state),
      entries: [],
      fieldsTruncated: false,
      unknownKind: false,
      priorObserved: state.observed,
      nextState: state,
    };
  }
  let minEntryId = 1;
  if (isPlainObject(conversation) && isPlainObject(conversation.parent)) {
    const at = conversation.parent.at;
    if (Number.isSafeInteger(at) && at >= 0) minEntryId = at + 1;
  }
  if (state.after !== null) minEntryId = Math.max(minEntryId, Number(state.after) + 1);
  const maxEntryId = state.upTo !== null ? Number(state.upTo) : undefined;
  if (maxEntryId !== undefined && minEntryId > maxEntryId) {
    const advanced = advanceWindow(state, [], false);
    return {
      window: advanced.window,
      entries: [],
      fieldsTruncated: false,
      unknownKind: false,
      priorObserved: state.observed,
      nextState: advanced.state,
    };
  }
  const query = { order: "ascending", minEntryId };
  if (maxEntryId !== undefined) query.maxEntryId = maxEntryId;
  const rawEntries = [];
  let cursor;
  let hasMore = false;
  while (true) {
    const remaining = maxEntries + 1 - rawEntries.length;
    const page = await handle.entries(query, Math.min(remaining, PAGE_SIZE), cursor, context);
    for (const entry of page.items) {
      if (!isPlainObject(entry) || entry.conversationId !== id) continue;
      rawEntries.push(entry);
      if (rawEntries.length > maxEntries) {
        hasMore = true;
        break;
      }
    }
    if (hasMore || page.next === undefined || page.items.length === 0) break;
    cursor = page.next;
  }
  if (hasMore) rawEntries.length = maxEntries;
  const entries = [];
  let fieldsTruncated = false;
  let unknownKind = false;
  for (const rawEntry of rawEntries) {
    const projected = projectEntry(rawEntry);
    if (projected.truncated) fieldsTruncated = true;
    if (projected.unknownKind) unknownKind = true;
    entries.push(projected.entry);
  }
  const advanced = advanceWindow(state, entries.map((entry) => entry.id), hasMore);
  return {
    window: advanced.window,
    entries,
    fieldsTruncated,
    unknownKind,
    priorObserved: state.observed,
    nextState: advanced.state,
  };
}

async function readPagedTasks(harness, context, id, maxTasks, state) {
  if (state.complete) {
    return {
      window: completedWindow(state),
      tasks: [],
      tasksFieldsTruncated: false,
      priorObserved: state.observed,
      nextState: state,
    };
  }
  const upToNumber = state.upTo !== null ? Number(state.upTo) : undefined;
  const afterNumber = state.after !== null ? Number(state.after) : undefined;
  const rawTasks = await harness.commit(async (tx) => {
    const raw = [];
    let cursor = afterNumber !== undefined
      ? { after: afterNumber, order: "ascending" }
      : undefined;
    let hasMore = false;
    let rangeStopped = false;
    while (true) {
      const remaining = maxTasks + 1 - raw.length;
      const page = await tx.scanTasks(
        { conversationId: id, order: "ascending" },
        Math.min(remaining, PAGE_SIZE),
        cursor,
      );
      for (const task of page.items) {
        if (!isPlainObject(task) || (task.conversationId !== undefined && task.conversationId !== id)) continue;
        const taskIdNumber = typeof task.id === "number" ? task.id : Number(task.id);
        if (upToNumber !== undefined && Number.isSafeInteger(taskIdNumber) && taskIdNumber > upToNumber) {
          rangeStopped = true;
          break;
        }
        if (afterNumber !== undefined && Number.isSafeInteger(taskIdNumber) && taskIdNumber <= afterNumber) continue;
        raw.push(task);
        if (raw.length > maxTasks) {
          hasMore = true;
          break;
        }
      }
      if (hasMore || rangeStopped || page.next === undefined || page.items.length === 0) break;
      cursor = page.next;
    }
    return { raw, hasMore };
  }, context);
  const rawTasksFinal = rawTasks.hasMore ? rawTasks.raw.slice(0, maxTasks) : rawTasks.raw;
  const projectedTasks = rawTasksFinal.map((task) => projectTask(task));
  const tasks = projectedTasks.map((item) => item.task);
  const tasksFieldsTruncated = projectedTasks.some((item) => item.truncated);
  const advanced = advanceWindow(state, tasks.map((task) => task.id), rawTasks.hasMore);
  return {
    window: advanced.window,
    tasks,
    tasksFieldsTruncated,
    priorObserved: state.observed,
    nextState: advanced.state,
  };
}

/**
 * Bounded paging path: each call reads at most limits.maxEntriesPerThread entries and
 * limits.maxTasksPerThread tasks per thread from explicit ranges/continuation. A continuation token
 * carries only metadata cursors/coverage; ledger is included once on the first page of a chain.
 */
export async function readThreadsFromHarnessPaged(harness, context, normalized, UsageDoc, sourceId) {
  const states = createPagingSession(normalized.threadIds, normalized.paging, sourceId ?? null);
  const includeLedger = normalized.paging?.continuation === undefined;
  const records = await harness.commit(async (tx) => {
    const out = [];
    for (const idText of normalized.threadIds) {
      const id = Number(idText);
      out.push({ idText, id, conversation: await tx.conversation(id) });
    }
    return out;
  }, context);
  const threads = [];
  const issues = [];
  for (const item of records) {
    const role = normalized.roles[item.idText] ?? "unknown";
    const state = states.get(item.idText);
    if (item.conversation === undefined) {
      issues.push(ISSUE_CODES.ALLOWED_THREAD_NOT_FOUND);
      threads.push({
        id: item.idText,
        role,
        parentId: null,
        ownerConversationId: null,
        present: false,
        completeness: "unknown",
        truncation: { entries: false, entriesFields: false, unknownKind: false, tasks: false, ledger: false },
        window: {
          entries: absentWindow(state.entries),
          tasks: absentWindow(state.tasks),
          ledger: { included: false },
        },
        entries: [],
        tasks: [],
        ledger: null,
      });
      continue;
    }
    const entryResult = await readPagedEntries(
      harness, context, item.id, item.conversation, normalized.limits.maxEntriesPerThread, state.entries,
    );
    state.entries = entryResult.nextState;
    const taskResult = await readPagedTasks(
      harness, context, item.id, normalized.limits.maxTasksPerThread, state.tasks,
    );
    state.tasks = taskResult.nextState;
    const parent = projectParentId(item.conversation);
    const owner = projectOwnerId(item.conversation);
    let ledger = null;
    let ledgerInvalid = false;
    let ledgerTruncated = false;
    if (includeLedger) {
      try {
        const ledgerState = await harness.snapshot(UsageDoc, item.id, context);
        const ledgerProjection = projectLedger(ledgerState);
        ledger = ledgerProjection.ledger;
        ledgerInvalid = ledgerProjection.invalid;
        ledgerTruncated = ledgerProjection.truncated;
      } catch {
        ledgerInvalid = true;
      }
    }
    const fieldsTruncated = entryResult.fieldsTruncated || parent.truncated || owner.truncated;
    const tasksFieldsTruncated = taskResult.tasksFieldsTruncated;
    const fullEntries = entryResult.window.threadComplete && entryResult.priorObserved === 0;
    const fullTasks = taskResult.window.threadComplete && taskResult.priorObserved === 0;
    const truncation = {
      entries: !fullEntries,
      entriesFields: fieldsTruncated,
      unknownKind: entryResult.unknownKind,
      tasks: !fullTasks || tasksFieldsTruncated,
      ...(tasksFieldsTruncated ? { tasksFields: true } : {}),
      ledger: includeLedger && (ledgerInvalid || ledgerTruncated),
    };
    if (entryResult.unknownKind) issues.push(ISSUE_CODES.UNKNOWN_ENTRY_KIND);
    if (fieldsTruncated || tasksFieldsTruncated) issues.push(ISSUE_CODES.ENTRY_FIELDS_TRUNCATED);
    if (includeLedger && ledgerInvalid) issues.push(ISSUE_CODES.LEDGER_INVALID);
    if (includeLedger && ledgerTruncated) issues.push(ISSUE_CODES.LEDGER_TRUNCATED);
    const partial = Object.values(truncation).some(Boolean)
      || entryResult.unknownKind || fieldsTruncated || tasksFieldsTruncated
      || (includeLedger && (ledgerInvalid || ledgerTruncated));
    threads.push({
      id: item.idText,
      role,
      parentId: parent.parentId,
      ownerConversationId: owner.ownerConversationId,
      present: true,
      completeness: partial ? "partial" : "complete",
      truncation,
      window: {
        entries: entryResult.window,
        tasks: taskResult.window,
        ledger: { included: includeLedger },
      },
      entries: entryResult.entries,
      tasks: taskResult.tasks,
      ledger: includeLedger ? ledger : null,
    });
  }
  const needsContinuation = threads.some(
    (thread) => thread.present && (thread.window.entries.hasMore || thread.window.tasks.hasMore),
  );
  const continuation = needsContinuation
    ? encodeContinuation(normalized.threadIds, states, sourceId ?? null)
    : null;
  const paging = {
    version: 1,
    sourceId: sourceId ?? null,
    continuation,
    complete: continuation === null,
    ledgerPolicy: "once-first-page",
  };
  return { threads, issues, paging };
}
