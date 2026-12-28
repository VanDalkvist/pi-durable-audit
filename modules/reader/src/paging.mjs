import { canonicalJson } from "../../contract/index.mjs";
import { ERROR_CODES } from "./constants.mjs";
import { PiDurableReaderError } from "./errors.mjs";

const DIGITS = /^[0-9]{1,16}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,60000}$/;
const PAGE_DOMAINS = ["entries", "tasks"];

function fail(code) {
  throw new PiDurableReaderError(code);
}

function validId(value) {
  return typeof value === "string" && DIGITS.test(value);
}

function validState(state) {
  if (state === null || typeof state !== "object" || Array.isArray(state)) return false;
  if (state.after !== null && !validId(state.after)) return false;
  if (state.upTo !== null && !validId(state.upTo)) return false;
  if (!Number.isSafeInteger(state.observed) || state.observed < 0) return false;
  if (typeof state.startedAtBeginning !== "boolean" || typeof state.complete !== "boolean") return false;
  return true;
}

function normalizeDomain(range) {
  if (range === undefined || range === null) return { after: null, upTo: null };
  if (typeof range !== "object" || Array.isArray(range)) fail(ERROR_CODES.INVALID_OPTIONS);
  const after = range.after ?? null;
  const upTo = range.upTo ?? null;
  if (after !== null && !validId(after)) fail(ERROR_CODES.INVALID_OPTIONS);
  if (upTo !== null && !validId(upTo)) fail(ERROR_CODES.INVALID_OPTIONS);
  if (after !== null && upTo !== null && Number(after) >= Number(upTo)) fail(ERROR_CODES.INVALID_OPTIONS);
  return { after, upTo };
}

export function normalizePagingOptions(rawPaging, threadIds) {
  if (rawPaging === undefined || rawPaging === null) return undefined;
  if (typeof rawPaging !== "object" || Array.isArray(rawPaging)) fail(ERROR_CODES.INVALID_OPTIONS);
  const hasContinuation = rawPaging.continuation !== undefined;
  const hasRanges = rawPaging.ranges !== undefined;
  if (hasContinuation && hasRanges) fail(ERROR_CODES.INVALID_OPTIONS);
  if (hasContinuation) {
    if (typeof rawPaging.continuation !== "string" || !TOKEN_PATTERN.test(rawPaging.continuation)) {
      fail(ERROR_CODES.INVALID_CONTINUATION);
    }
    return { continuation: rawPaging.continuation };
  }
  const ranges = {};
  if (hasRanges) {
    if (rawPaging.ranges === null || typeof rawPaging.ranges !== "object" || Array.isArray(rawPaging.ranges)) {
      fail(ERROR_CODES.INVALID_OPTIONS);
    }
    const allowed = new Set(threadIds);
    for (const [id, value] of Object.entries(rawPaging.ranges)) {
      if (!allowed.has(id)) fail(ERROR_CODES.INVALID_OPTIONS);
      if (value === null || typeof value !== "object" || Array.isArray(value)) fail(ERROR_CODES.INVALID_OPTIONS);
      for (const key of Object.keys(value)) if (!PAGE_DOMAINS.includes(key)) fail(ERROR_CODES.INVALID_OPTIONS);
      ranges[id] = {
        entries: normalizeDomain(value.entries),
        tasks: normalizeDomain(value.tasks),
      };
    }
  }
  return { ranges };
}

function decodeContinuation(token, threadIds, sourceId) {
  let payload;
  try {
    const text = Buffer.from(token, "base64url").toString("utf8");
    payload = JSON.parse(text);
  } catch {
    fail(ERROR_CODES.INVALID_CONTINUATION);
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) fail(ERROR_CODES.INVALID_CONTINUATION);
  if (Object.keys(payload).sort().join(",") !== "sourceId,threads,v") fail(ERROR_CODES.INVALID_CONTINUATION);
  if (payload.v !== 1) fail(ERROR_CODES.INVALID_CONTINUATION);
  if (payload.sourceId !== null && typeof payload.sourceId !== "string") fail(ERROR_CODES.INVALID_CONTINUATION);
  if (!Array.isArray(payload.threads) || payload.threads.length !== threadIds.length) {
    fail(ERROR_CODES.INVALID_CONTINUATION);
  }
  const states = new Map();
  for (let i = 0; i < threadIds.length; i += 1) {
    const item = payload.threads[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) fail(ERROR_CODES.INVALID_CONTINUATION);
    if (Object.keys(item).sort().join(",") !== "entries,id,tasks" || item.id !== threadIds[i]) {
      fail(ERROR_CODES.INVALID_CONTINUATION);
    }
    for (const domain of PAGE_DOMAINS) {
      if (!validState(item[domain])) fail(ERROR_CODES.INVALID_CONTINUATION);
      if (Object.keys(item[domain]).sort().join(",") !== "after,complete,observed,startedAtBeginning,upTo") {
        fail(ERROR_CODES.INVALID_CONTINUATION);
      }
    }
    states.set(item.id, {
      entries: { ...item.entries },
      tasks: { ...item.tasks },
    });
  }
  if (payload.sourceId !== sourceId) fail(ERROR_CODES.CONTINUATION_MISMATCH);
  return states;
}

/**
 * Build per-thread paging cursors for a fresh or continued paged read. The continuation token is
 * metadata-only (source digest, thread ids, numeric cursors/cumulative counts), deterministic and
 * strictly validated against the current allowlist and source.
 */
export function createPagingSession(threadIds, paging, sourceId) {
  if (paging === undefined) return null;
  if (paging.continuation !== undefined) {
    return decodeContinuation(paging.continuation, threadIds, sourceId ?? null);
  }
  const states = new Map();
  for (const id of threadIds) {
    const range = paging.ranges?.[id];
    const entries = normalizeDomain(range?.entries);
    const tasks = normalizeDomain(range?.tasks);
    states.set(id, {
      entries: { ...entries, observed: 0, startedAtBeginning: entries.after === null, complete: false },
      tasks: { ...tasks, observed: 0, startedAtBeginning: tasks.after === null, complete: false },
    });
  }
  return states;
}

export function completedWindow(state) {
  const threadComplete = state.startedAtBeginning && state.upTo === null;
  return {
    after: state.after,
    upTo: state.upTo,
    firstId: null,
    lastId: null,
    count: 0,
    hasMore: false,
    complete: state.complete === true,
    nextAfter: null,
    observed: state.observed,
    rangeComplete: state.complete === true,
    threadComplete: state.complete === true && threadComplete,
    total: state.complete === true ? state.observed : null,
    missing: state.complete === true && threadComplete ? 0 : null,
    missingReason: state.complete === true ? (threadComplete ? "none" : "range-end") : "unknown",
  };
}

export function absentWindow(state) {
  return {
    after: state.after,
    upTo: state.upTo,
    firstId: null,
    lastId: null,
    count: 0,
    hasMore: false,
    complete: false,
    nextAfter: null,
    observed: state.observed,
    rangeComplete: false,
    threadComplete: false,
    total: null,
    missing: null,
    missingReason: "unknown",
  };
}

export function advanceWindow(state, ids, hasMore) {
  const count = ids.length;
  const observed = state.observed + count;
  const lastId = count > 0 ? ids[count - 1] : null;
  const threadComplete = !hasMore && state.upTo === null && state.startedAtBeginning;
  const window = {
    after: state.after,
    upTo: state.upTo,
    firstId: count > 0 ? ids[0] : null,
    lastId,
    count,
    hasMore,
    complete: !hasMore,
    nextAfter: hasMore ? lastId : null,
    observed,
    rangeComplete: !hasMore,
    threadComplete,
    total: !hasMore ? observed : null,
    missing: threadComplete ? 0 : null,
    missingReason: threadComplete ? "none" : (!hasMore ? "range-end" : "more-pages"),
  };
  const nextState = {
    ...state,
    after: hasMore ? lastId : (lastId ?? state.after),
    observed,
    complete: !hasMore,
  };
  return { window, state: nextState };
}

export function encodeContinuation(threadIds, states, sourceId) {
  const payload = {
    v: 1,
    sourceId: sourceId ?? null,
    threads: threadIds.map((id) => {
      const state = states.get(id);
      return {
        id,
        entries: {
          after: state.entries.after,
          upTo: state.entries.upTo,
          observed: state.entries.observed,
          startedAtBeginning: state.entries.startedAtBeginning,
          complete: state.entries.complete,
        },
        tasks: {
          after: state.tasks.after,
          upTo: state.tasks.upTo,
          observed: state.tasks.observed,
          startedAtBeginning: state.tasks.startedAtBeginning,
          complete: state.tasks.complete,
        },
      };
    }),
  };
  return Buffer.from(canonicalJson(payload), "utf8").toString("base64url");
}

function mergeError(code) {
  const error = new Error(code);
  error.name = "PagingMergeError";
  error.code = code;
  return error;
}

function mergeDomain(pages, threadId, domain) {
  let observed = 0;
  let last = null;
  const seen = new Set();
  const ids = [];
  let priorHasMore = false;
  let priorLastId = null;
  let firstPage = null;
  for (let i = 0; i < pages.length; i += 1) {
    const thread = pages[i].threads.find((item) => item.id === threadId);
    const window = thread?.window?.[domain];
    if (window === undefined) throw mergeError("INVALID_PAGED_INPUT");
    if (i === 0) firstPage = window;
    if (window.observed !== observed + window.count) throw mergeError("PAGE_CHAIN_MISMATCH");
    if (i > 0) {
      if (priorHasMore) {
        if (window.count === 0) throw mergeError("PAGE_CHAIN_MISMATCH");
        if (window.after !== priorLastId) throw mergeError("PAGE_CHAIN_MISMATCH");
      } else {
        if (window.count !== 0) throw mergeError("PAGE_CHAIN_MISMATCH");
        if (window.after !== priorLastId) throw mergeError("PAGE_CHAIN_MISMATCH");
      }
    }
    const items = thread[domain];
    if (!Array.isArray(items) || items.length !== window.count) throw mergeError("INVALID_PAGED_INPUT");
    for (const item of items) {
      const id = String(item.id);
      if (seen.has(id)) throw mergeError("DUPLICATE_ID");
      seen.add(id);
      ids.push(item);
    }
    if (window.hasMore && window.nextAfter !== window.lastId) throw mergeError("PAGE_CHAIN_MISMATCH");
    observed += window.count;
    priorHasMore = window.hasMore;
    priorLastId = window.lastId ?? window.after;
    last = window;
  }
  const mergedWindow = {
    after: firstPage.after,
    upTo: last.upTo,
    firstId: ids.length > 0 ? String(ids[0].id) : null,
    lastId: ids.length > 0 ? String(ids[ids.length - 1].id) : null,
    count: ids.length,
    hasMore: last.hasMore,
    complete: last.complete,
    nextAfter: last.nextAfter,
    observed,
    rangeComplete: last.rangeComplete,
    threadComplete: last.threadComplete,
    total: last.total,
    missing: last.missing,
    missingReason: last.missingReason,
  };
  return { items: ids, window: mergedWindow };
}

/**
 * Pure deterministic composition of an ordered page chain from readFrozenSnapshot/readHarnessSnapshot
 * paging. Reconstructs full ordered entries/tasks without duplicates, takes the cumulative ledger
 * once (never sums it per page), validates continuation chain/source identity/paging metadata/coverage
 * and returns a NormalizedAuditInput for computeMetrics/reference comparison.
 *
 * Note: a merged chain can exceed the public ATIF extension per-thread caps (500 entries / 512 tasks).
 * The paged chain itself is the ATIF transfer; encodeAuditAtif(merged, facts) is only valid when every
 * merged thread is within those caps and otherwise throws ATIF_EXTENSION_LIMIT_EXCEEDED.
 */
export function mergePagedInputs(pages) {
  if (!Array.isArray(pages) || pages.length === 0) throw mergeError("INVALID_PAGED_INPUT");
  const first = pages[0];
  if (first?.formatVersion !== 1 || !Array.isArray(first.threads)) throw mergeError("INVALID_PAGED_INPUT");
  if (first.paging === undefined) throw mergeError("INVALID_PAGED_INPUT");
  const threadIds = first.threads.map((thread) => thread.id);
  const sourceId = first.source?.inputSha256 ?? null;
  const sourceKind = first.source?.kind;
  if (first.paging.version !== 1 || first.paging.ledgerPolicy !== "once-first-page") {
    throw mergeError("INVALID_PAGED_INPUT");
  }
  if ((first.paging.sourceId ?? null) !== sourceId) throw mergeError("SOURCE_MISMATCH");
  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    if (page?.formatVersion !== 1 || page.paging === undefined) throw mergeError("INVALID_PAGED_INPUT");
    if (page.paging.version !== 1 || page.paging.ledgerPolicy !== "once-first-page") {
      throw mergeError("INVALID_PAGED_INPUT");
    }
    if (typeof page.paging.complete !== "boolean" || page.paging.complete !== (page.paging.continuation === null)) {
      throw mergeError("INVALID_PAGED_INPUT");
    }
    if ((page.source?.inputSha256 ?? null) !== sourceId || page.source?.kind !== sourceKind) {
      throw mergeError("SOURCE_MISMATCH");
    }
    if ((page.paging.sourceId ?? null) !== sourceId) throw mergeError("SOURCE_MISMATCH");
    if (!Array.isArray(page.threads) || page.threads.length !== threadIds.length) throw mergeError("PAGE_CHAIN_MISMATCH");
    for (let t = 0; t < threadIds.length; t += 1) {
      if (page.threads[t]?.id !== threadIds[t] || page.threads[t]?.window === undefined) {
        throw mergeError("PAGE_CHAIN_MISMATCH");
      }
      if (typeof page.threads[t].window.ledger?.included !== "boolean") {
        throw mergeError("INVALID_PAGED_INPUT");
      }
    }
    if (i < pages.length - 1 && page.paging.continuation === null) throw mergeError("PAGE_CHAIN_MISMATCH");
  }
  const issues = new Set();
  for (const page of pages) for (const issue of page.issues ?? []) issues.add(issue.code);
  let ledgerThreadId = null;
  const mergedThreads = [];
  for (let t = 0; t < threadIds.length; t += 1) {
    const id = threadIds[t];
    const entries = mergeDomain(pages, id, "entries");
    const tasks = mergeDomain(pages, id, "tasks");
    const base = pages[0].threads[t];
    let ledger = null;
    let ledgerIncluded = false;
    const includedIndexes = [];
    for (let i = 0; i < pages.length; i += 1) {
      const thread = pages[i].threads.find((item) => item.id === id);
      if (typeof thread.window.ledger?.included !== "boolean" || thread.window.ledger.included !== true) continue;
      if (typeof thread.window.ledger?.included !== "boolean") throw mergeError("INVALID_PAGED_INPUT");
      includedIndexes.push(i);
    }
    if (includedIndexes.length > 1) throw mergeError("LEDGER_DUPLICATE");
    if (base.present) {
      if (includedIndexes.length === 0) throw mergeError("LEDGER_MISSING");
      if (includedIndexes[0] !== 0) throw mergeError("INVALID_PAGED_INPUT");
      ledger = pages[0].threads.find((item) => item.id === id).ledger;
      ledgerIncluded = true;
      ledgerThreadId = id;
    } else if (includedIndexes.length > 0) {
      throw mergeError("INVALID_PAGED_INPUT");
    }
    const unknownKind = pages.some((page) => page.threads[t].truncation?.unknownKind === true);
    const entriesFields = pages.some((page) => page.threads[t].truncation?.entriesFields === true);
    const tasksFields = pages.some((page) => page.threads[t].truncation?.tasksFields === true);
    const ledgerInvalid = pages.some((page) => page.threads[t].truncation?.ledger === true);
    const truncation = {
      entries: base.present ? !entries.window.threadComplete : false,
      entriesFields,
      unknownKind,
      tasks: base.present ? (!tasks.window.threadComplete || tasksFields) : false,
      ...(tasksFields ? { tasksFields: true } : {}),
      ledger: ledgerInvalid,
    };
    const partial = Object.values(truncation).some(Boolean);
    const completeness = !base.present ? "unknown" : (partial ? "partial" : "complete");
    mergedThreads.push({
      id,
      role: base.role,
      parentId: base.parentId,
      ...(base.ownerConversationId === undefined ? {} : { ownerConversationId: base.ownerConversationId }),
      present: base.present,
      completeness,
      truncation,
      window: {
        entries: entries.window,
        tasks: tasks.window,
        ledger: { included: ledgerIncluded },
      },
      entries: entries.items,
      tasks: tasks.items,
      ledger: ledgerIncluded ? ledger : null,
    });
  }
  const complete = mergedThreads.length > 0 && issues.size === 0
    && mergedThreads.every((thread) => thread.completeness === "complete");
  return {
    formatVersion: 1,
    source: {
      ...first.source,
      completeness: complete ? "complete" : "partial",
    },
    status: complete ? "ok" : "partial",
    issues: [...issues].sort().map((code) => ({ code })),
    bounds: first.bounds,
    paging: {
      version: 1,
      sourceId,
      continuation: pages.at(-1).paging.continuation,
      complete: pages.at(-1).paging.complete,
      ledgerPolicy: "once-first-page",
    },
    threads: mergedThreads,
  };
}
