// Pure public composition of an ordered producer paged chain into one safe
// composed audit object for downstream reporting.
//
// No filesystem, network, Pi peer imports, second decoder or second analytics
// engine: chain validation/merge is delegated to the same mergePagedInputs
// used by the reader, and metrics/phases are computed once with computeMetrics.
// Input pages are decoded audit objects (e.g. decodeAtifAuditDocument(page).document.audit).
// The composed entries/tasks arrays may exceed the ATIF extension caps in memory;
// this module never encodes ATIF.

import { mergePagedInputs } from "../reader/src/paging.mjs";
import { computeMetrics } from "../metrics/index.mjs";

export const MAX_PAGED_CHAIN = 64;

function composeError(code) {
  const error = new Error(code);
  error.name = "PagingMergeError";
  error.code = code;
  return error;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validatePage(page) {
  if (!isPlainObject(page) || page.formatVersion !== 1) {
    throw composeError("INVALID_PAGED_INPUT");
  }
  if (!isPlainObject(page.paging) || !isPlainObject(page.source)) {
    throw composeError("INVALID_PAGED_INPUT");
  }
  if (!Array.isArray(page.threads) || page.threads.length === 0) {
    throw composeError("INVALID_PAGED_INPUT");
  }
  if (page.threads.length !== 1) {
    throw composeError("THREAD_MISMATCH");
  }
  const thread = page.threads[0];
  if (!isPlainObject(thread) || !isPlainObject(thread.window)) {
    throw composeError("INVALID_PAGED_INPUT");
  }
  if (!Array.isArray(thread.entries) || !Array.isArray(thread.tasks)) {
    throw composeError("INVALID_PAGED_INPUT");
  }
  if (typeof thread.id !== "string" || typeof thread.role !== "string") {
    throw composeError("INVALID_PAGED_INPUT");
  }
  if (typeof thread.present !== "boolean" || !isPlainObject(thread.truncation)) {
    throw composeError("INVALID_PAGED_INPUT");
  }
  if (!isPlainObject(thread.window.entries) || !isPlainObject(thread.window.tasks)) {
    throw composeError("INVALID_PAGED_INPUT");
  }
}

function assertThreadIdentity(first, page) {
  const a = first.threads[0];
  const b = page.threads[0];
  const aOwner = a.ownerConversationId ?? null;
  const bOwner = b.ownerConversationId ?? null;
  if (
    b.id !== a.id ||
    b.role !== a.role ||
    b.parentId !== a.parentId ||
    bOwner !== aOwner ||
    b.present !== a.present
  ) {
    throw composeError("THREAD_MISMATCH");
  }
}

/**
 * Compose an ordered non-empty chain of decoded producer-paged audit documents for one logical
 * thread (<=64 pages). Returns `{ ok: true, audit }` where `audit` has the same public fields as a
 * decoded audit document (`formatVersion/status/issues/source/bounds/paging/metrics/threads` with
 * `phases/inputPhases/metrics/window/truncation/entries/tasks/ledger` on the single composed thread).
 * Throws an Error with name "PagingMergeError" and a safe `.code` on invalid input:
 * INVALID_PAGED_INPUT | PAGE_CHAIN_MISMATCH | SOURCE_MISMATCH | DUPLICATE_ID | LEDGER_DUPLICATE |
 * LEDGER_MISSING | PAGE_LIMIT_EXCEEDED | THREAD_MISMATCH. Errors never echo values or tokens.
 */
export function composePagedAudit(pages) {
  if (!Array.isArray(pages) || pages.length === 0) throw composeError("INVALID_PAGED_INPUT");
  if (pages.length > MAX_PAGED_CHAIN) throw composeError("PAGE_LIMIT_EXCEEDED");
  for (const page of pages) validatePage(page);
  for (let index = 1; index < pages.length; index += 1) {
    assertThreadIdentity(pages[0], pages[index]);
  }
  // Decoded pages carry page-local computed phase issues/status. They are not chain-level
  // reader observations: computeMetrics on the merged chain recomputes phases and their
  // issues once, so strip computed phase issue codes before merging.
  const pageLocalComputed = new Set(["PHASES_TRUNCATED", "INPUT_PHASES_TRUNCATED", "PHASE_OPENING_UNKNOWN"]);
  const mergeInputs = pages.map((page) => ({
    ...page,
    issues: Array.isArray(page.issues)
      ? page.issues.filter((issue) => !pageLocalComputed.has(issue?.code))
      : [],
  }));
  const merged = mergePagedInputs(mergeInputs);
  const facts = computeMetrics(merged);
  const thread = merged.threads[0];
  const threadFacts = Array.isArray(facts.threads)
    ? facts.threads.find((item) => item.id === thread.id)
    : undefined;
  const phases = Array.isArray(threadFacts?.phases) ? threadFacts.phases : [];
  const inputPhases = Array.isArray(threadFacts?.inputPhases) ? threadFacts.inputPhases : undefined;
  const metrics = Array.isArray(facts.metrics) ? facts.metrics : [];
  const totalMetrics = metrics.filter((cell) => cell.scope?.type === "total");
  const threadMetrics = metrics.filter(
    (cell) =>
      (cell.scope?.type === "thread" || cell.scope?.type === "phase") &&
      cell.scope.threadId === thread.id,
  );
  const composedThread = {
    id: thread.id,
    role: thread.role,
    parentId: thread.parentId,
    ...(thread.ownerConversationId === undefined
      ? {}
      : { ownerConversationId: thread.ownerConversationId }),
    present: thread.present,
    completeness: thread.completeness,
    truncation: thread.truncation,
    window: thread.window,
    phases,
    ...(inputPhases === undefined ? {} : { inputPhases }),
    metrics: threadMetrics,
    entries: thread.entries,
    tasks: thread.tasks,
    ledger: thread.ledger,
  };
  return {
    ok: true,
    audit: {
      formatVersion: 1,
      status: facts.status,
      issues: facts.issues,
      source: merged.source,
      bounds: facts.bounds,
      paging: merged.paging,
      metrics: totalMetrics,
      threads: [composedThread],
    },
  };
}

/**
 * Index exact outer tool-call identities in a validated decoded or composed audit.
 * No payload, nested child result, semantic outcome or cross-thread join is inferred.
 * Only a unique call and unique corresponding result are a matched pair.
 */
export function indexToolPairs(audit) {
  const invalid = () => { throw Object.assign(new Error("INVALID_PAIR_INPUT"), { code: "INVALID_PAIR_INPUT" }); };
  const hasId = value => typeof value === "string" && value.length > 0;
  if (!isPlainObject(audit) || audit.formatVersion !== 1 || !Array.isArray(audit.threads)) invalid();
  const pairs = [];
  const seenThreads = new Set();
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  for (const thread of audit.threads) {
    if (!isPlainObject(thread) || !hasId(thread.id) || seenThreads.has(thread.id) || !Array.isArray(thread.entries)) invalid();
    seenThreads.add(thread.id);
    const seenEntries = new Set();
    const groups = new Map();
    const group = id => {
      if (!groups.has(id)) groups.set(id, { calls: [], results: [] });
      return groups.get(id);
    };
    for (const entry of thread.entries) {
      if (!isPlainObject(entry) || !hasId(entry.id) || seenEntries.has(entry.id)) invalid();
      seenEntries.add(entry.id);
      if (entry.kind === "pi.assistant") {
        if (!Array.isArray(entry.toolCalls)) invalid();
        for (const call of entry.toolCalls) {
          if (!isPlainObject(call) || !hasId(call.id) || !hasId(call.name)) invalid();
          group(call.id).calls.push({ entryId: entry.id, name: call.name });
        }
      } else if (entry.kind === "pi.tool-result") {
        if (entry.toolCallId === null) {
          pairs.push({ threadId: thread.id, toolCallId: null, state: "unknown-id", callEntryId: null, resultEntryId: null, callEntryIds: [], resultEntryIds: [entry.id], toolName: null, isError: null });
        } else {
          if (!hasId(entry.toolCallId)) invalid();
          group(entry.toolCallId).results.push({ entryId: entry.id, name: entry.toolName, isError: entry.isError });
        }
      }
    }
    for (const [toolCallId, { calls, results }] of groups) {
      const call = calls[0], result = results[0];
      const state = calls.length > 1 || results.length > 1 ||
        (call && result && hasId(result.name) && call.name !== result.name) ? "ambiguous"
        : calls.length === 0 ? "orphan-result"
        : results.length === 0 ? "unmatched-call" : "matched";
      pairs.push({
        threadId: thread.id, toolCallId, state,
        callEntryId: state === "matched" ? call.entryId : null,
        resultEntryId: state === "matched" ? result.entryId : null,
        callEntryIds: calls.map(c => c.entryId).sort(compare),
        resultEntryIds: results.map(r => r.entryId).sort(compare),
        toolName: state === "matched" ? call.name : null,
        isError: state === "matched" && typeof result.isError === "boolean" ? result.isError : null,
      });
    }
  }
  return pairs.sort((a, b) => compare(a.threadId, b.threadId) || compare(a.toolCallId ?? "", b.toolCallId ?? "") || compare(a.resultEntryIds[0] ?? "", b.resultEntryIds[0] ?? ""));
}
