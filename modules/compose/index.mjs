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
