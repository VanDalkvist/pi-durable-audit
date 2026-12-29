import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  makeTempDir,
  buildPagingSnapshot,
  buildMultiThreadPagingSnapshot,
  removeTempDir,
} from "../integration/helpers.mjs";
import { readFrozenSnapshot } from "../reader/index.mjs";
import { computeMetrics } from "../metrics/index.mjs";
import { encodeAuditAtif } from "../contract/encode.mjs";
import { decodeAtifAuditDocument, canonicalJson } from "../contract/index.mjs";
import { composePagedAudit, indexToolPairs, MAX_PAGED_CHAIN } from "./index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

function decodePage(page) {
  const decoded = decodeAtifAuditDocument(encodeAuditAtif(page, computeMetrics(page)));
  assert.equal(decoded.ok, true);
  return decoded.document.audit;
}

async function readAllPages(options) {
  const pages = [];
  let paging = {};
  for (let guard = 0; guard < 20; guard += 1) {
    const page = await readFrozenSnapshot({ ...options, paging });
    pages.push(page);
    if (page.paging.continuation === null) return pages;
    paging = { continuation: page.paging.continuation };
  }
  throw new Error("paging did not terminate");
}

test("composePagedAudit composes decoded >caps paging chain once: coverage, pairs, phases, ledger once and no ATIF encode", async () => {
  const dir = await makeTempDir();
  try {
    const fixture = await buildPagingSnapshot(dir, { entries: 1200, tasks: 1100 });
    const options = {
      snapshotPath: fixture.dbPath,
      allow: { threadIds: [fixture.threadId], roles: { [fixture.threadId]: "main" } },
      limits: { maxThreads: 1, maxEntriesPerThread: 500, maxTasksPerThread: 512 },
    };
    const rawPages = await readAllPages({ ...options, paging: {} });
    assert.equal(rawPages.length, 3);
    const decoded = rawPages.map(decodePage);
    const composed = composePagedAudit(decoded);
    assert.equal(composed.ok, true);
    const audit = composed.audit;
    assert.equal(audit.formatVersion, 1);
    assert.equal(audit.status, "ok");
    assert.deepEqual(audit.issues, []);
    assert.equal(audit.source.inputSha256, rawPages[0].source.inputSha256);
    assert.equal(audit.paging.version, 1);
    assert.equal(audit.paging.complete, true);
    assert.equal(audit.paging.continuation, null);
    assert.equal(audit.paging.ledgerPolicy, "once-first-page");
    assert.equal(audit.threads.length, 1);
    const thread = audit.threads[0];
    assert.equal(thread.id, fixture.threadId);
    assert.equal(thread.present, true);
    assert.equal(thread.completeness, "complete");
    assert.equal(thread.entries.length, 1200);
    assert.equal(thread.tasks.length, 1100);
    assert.deepEqual(thread.entries.map((e) => e.id), fixture.ids);
    assert.equal(new Set(thread.tasks.map((t) => t.id)).size, 1100);
    assert.equal(thread.window.entries.observed, 1200);
    assert.equal(thread.window.tasks.observed, 1100);
    assert.equal(thread.window.entries.threadComplete, true);
    assert.equal(thread.window.tasks.threadComplete, true);
    assert.equal(thread.window.ledger.included, true);
    assert.equal(thread.ledger !== null, true);
    assert.equal(thread.phases.length, 1);
    assert.equal(thread.phases[0].endStatus, "final-stop");
    assert.equal(thread.phases[0].endEntryId, fixture.phaseEndId);
    assert.equal(thread.phases[0].durationMs, fixture.expectedPhaseDurationMs);
    assert.ok(Array.isArray(thread.inputPhases));
    assert.ok(thread.metrics.some((cell) => cell.id === `thread:${fixture.threadId}:toolPairs.matched` && cell.value === 2));
    const pairs = indexToolPairs(audit);
    assert.equal(pairs.filter(p => p.state === "matched").length, 2);
    const pageFor = id => decoded.findIndex(page => page.threads[0].entries.some(e => e.id === id));
    assert.ok(pairs.some(p => p.state === "matched" && pageFor(p.callEntryId) !== pageFor(p.resultEntryId)), "actual pair crosses decoded page boundary");
    for (const pair of pairs.filter(p => p.state === "matched")) {
      assert.ok(thread.entries.find(e => e.id === pair.callEntryId).toolCalls.some(c => c.id === pair.toolCallId));
      assert.equal(thread.entries.find(e => e.id === pair.resultEntryId).toolCallId, pair.toolCallId);
    }
    assert.ok(audit.metrics.some((cell) => cell.id === "total:entries.total" && cell.value === 1200));
    assert.ok(audit.metrics.some((cell) => cell.id === "total:tasks.total" && cell.value === 1100));
    // Same producer merge via reader export gives identical canonical metrics.
    const { mergePagedInputs } = await import("../reader/src/paging.mjs");
    const merged = mergePagedInputs(rawPages);
    const mergedFacts = computeMetrics(merged);
    assert.equal(
      canonicalJson(audit.metrics),
      canonicalJson(mergedFacts.metrics.filter((cell) => cell.scope?.type === "total")),
    );
    assert.equal(
      canonicalJson(thread.metrics),
      canonicalJson(mergedFacts.metrics.filter(
        (cell) => (cell.scope?.type === "thread" || cell.scope?.type === "phase") && cell.scope.threadId === fixture.threadId,
      )),
    );
    // Compose never encodes; the composed >caps chain cannot be re-encoded as one ATIF extension.
    assert.throws(() => encodeAuditAtif(merged, mergedFacts), (error) => error.code === "ATIF_EXTENSION_LIMIT_EXCEEDED");
  } finally {
    await removeTempDir(dir);
  }
});

test("composePagedAudit validates one-thread chains and rejects malformed/mismatched/duplicate/ledger errors safely", async () => {
  const dir = await makeTempDir();
  try {
    const fixture = await buildMultiThreadPagingSnapshot(dir, { entriesA: 520, tasksA: 5, entriesB: 520, tasksB: 5 });
    const options = {
      snapshotPath: fixture.dbPath,
      allow: { threadIds: [fixture.threadIds[0]], roles: { [fixture.threadIds[0]]: "main" } },
      limits: { maxThreads: 1, maxEntriesPerThread: 500, maxTasksPerThread: 512 },
      paging: {},
    };
    const rawPages = await readAllPages(options);
    assert.equal(rawPages.length, 2);
    const pages = rawPages.map(decodePage);
    const clone = (value) => JSON.parse(JSON.stringify(value));
    const expectCode = (input, code) => assert.throws(
      () => composePagedAudit(input),
      (error) => error.name === "PagingMergeError" && error.code === code && error.message === code,
    );
    expectCode(null, "INVALID_PAGED_INPUT");
    expectCode([], "INVALID_PAGED_INPUT");
    expectCode(Array.from({ length: MAX_PAGED_CHAIN + 1 }, () => clone(pages[0])), "PAGE_LIMIT_EXCEEDED");
    expectCode([clone(pages[0]), { ...clone(pages[1]), paging: undefined }], "INVALID_PAGED_INPUT");
    let bad = [clone(pages[0]), clone(pages[1])];
    bad[1].source.inputSha256 = "0".repeat(64);
    expectCode(bad, "SOURCE_MISMATCH");
    bad = [clone(pages[0]), clone(pages[1])];
    bad[1].threads[0].role = "worker";
    expectCode(bad, "THREAD_MISMATCH");
    bad = [clone(pages[0]), clone(pages[1])];
    bad[1].threads.push(clone(bad[1].threads[0]));
    expectCode(bad, "THREAD_MISMATCH");
    const partialChain = composePagedAudit([clone(pages[0])]);
    assert.equal(partialChain.ok, true);
    assert.equal(partialChain.audit.paging.complete, false);
    assert.equal(partialChain.audit.status, "partial");
    bad = [clone(pages[0]), clone(pages[1])];
    bad[0].threads[0].window.ledger.included = false;
    bad[0].threads[0].ledger = null;
    expectCode(bad, "LEDGER_MISSING");
    bad = [clone(pages[0]), clone(pages[1])];
    bad[1].threads[0].window.ledger.included = true;
    expectCode(bad, "LEDGER_DUPLICATE");
    bad = [clone(pages[0]), clone(pages[1])];
    bad[1].threads[0].entries[0].id = bad[0].threads[0].entries[0].id;
    expectCode(bad, "DUPLICATE_ID");
    expectCode([clone(pages[0]), clone(pages[0])], "PAGE_CHAIN_MISMATCH");
    // Valid two-page chain composes.
    const ok = composePagedAudit(clone(pages));
    assert.equal(ok.ok, true);
    assert.equal(ok.audit.threads[0].entries.length, 520);
    assert.equal(ok.audit.paging.complete, true);
  } finally {
    await removeTempDir(dir);
  }
});

test("compose subpath stays pure (no fs/network/Pi imports) and is exported by package.json", () => {
  const source = readFileSync(join(HERE, "index.mjs"), "utf8");
  assert.doesNotMatch(source, /node:fs|node:path|node:url|readFileSync|@earendil-works|fetch\(/u);
  const pkg = JSON.parse(readFileSync(join(HERE, "..", "..", "package.json"), "utf8"));
  assert.equal(pkg.exports["./compose"], "./modules/compose/index.mjs");
  assert.ok(pkg.files.includes("modules/compose/index.mjs"));
});


test("indexToolPairs scopes exact tool IDs, never pairs repeated command text or adjacent results", () => {
  const assistant = (id, ...ids) => ({ id, kind: "pi.assistant", toolCalls: ids.map(id => ({ id, name: "bash" })) });
  const result = (id, toolCallId, isError = false, extra = {}) => ({ id, kind: "pi.tool-result", toolCallId, toolName: "bash", isError, ...extra });
  const audit = { formatVersion: 1, threads: [
    { id: "A", entries: [assistant("1", "x", "y"), result("2", "y"), assistant("3", "z"), result("4", "z", true), result("5", "x")] },
    { id: "B", entries: [assistant("1", "x"), result("2", "x")] },
  ] };
  const pairs = indexToolPairs(audit);
  assert.deepEqual(pairs.map(p => [p.threadId, p.toolCallId, p.callEntryId, p.resultEntryId, p.state, p.isError]), [
    ["A", "x", "1", "5", "matched", false], ["A", "y", "1", "2", "matched", false], ["A", "z", "3", "4", "matched", true], ["B", "x", "1", "2", "matched", false],
  ]);
  assert.equal(pairs.some(p => p.threadId === "A" && p.callEntryId === "1" && p.resultEntryId === "2" && p.toolCallId === "x"), false);
  assert.equal(pairs.some(p => p.threadId === "B" && p.callEntryId === "1" && p.resultEntryId === "5"), false);
  assert.deepEqual(indexToolPairs({ ...audit, threads: [...audit.threads].reverse().map(t => ({ ...t, entries: [...t.entries].reverse() })) }), pairs);
});

test("indexToolPairs preserves duplicate, missing, orphan and nested wrapper boundaries; no payload copied", () => {
  const call = (id, toolId, name = "bash") => ({ id, kind: "pi.assistant", toolCalls: [{ id: toolId, name, arguments: { secret: "synthetic-only" } }] });
  const result = (id, toolCallId, toolName = "bash", extra = {}) => ({ id, kind: "pi.tool-result", toolCallId, toolName, isError: false, ...extra });
  const audit = { formatVersion: 1, threads: [{ id: "A", entries: [
    call("1", "duplicate-call"), call("2", "duplicate-call"), result("3", "duplicate-call"),
    call("4", "duplicate-result"), result("5", "duplicate-result"), result("6", "duplicate-result"),
    call("7", "missing"), result("8", "orphan"), result("9", null),
    call("10", "wrapper", "codemode"), result("11", "wrapper", "codemode", { nested: { present: true, count: 1, errorCount: 1 }, content: "synthetic-only" }),
  ] }] };
  const pairs = indexToolPairs(audit);
  const by = id => pairs.find(p => p.toolCallId === id);
  assert.equal(by("duplicate-call").state, "ambiguous");
  assert.equal(by("duplicate-result").state, "ambiguous");
  assert.equal(by("duplicate-call").callEntryId, null);
  assert.equal(by("duplicate-result").resultEntryId, null);
  assert.equal(by("missing").state, "unmatched-call");
  assert.equal(by("orphan").state, "orphan-result");
  assert.equal(by(null).state, "unknown-id");
  assert.equal(by("wrapper").state, "matched");
  assert.equal(by("wrapper").isError, false);
  assert.equal(pairs.length, 6);
  const mismatch = indexToolPairs({ formatVersion: 1, threads: [{ id: "A", entries: [call("1", "x"), result("2", "x", "other")] }] })[0];
  assert.equal(mismatch.state, "ambiguous");
  assert.equal(mismatch.resultEntryId, null);
  assert.doesNotMatch(JSON.stringify(pairs), /synthetic-only|arguments|content|nested/);
  assert.throws(() => indexToolPairs({ formatVersion: 1, threads: [audit.threads[0], audit.threads[0]] }), e => e.code === "INVALID_PAIR_INPUT");
  assert.throws(() => indexToolPairs({ formatVersion: 1, threads: [{ id: "A", entries: [audit.threads[0].entries[0], audit.threads[0].entries[0]] }] }), e => e.code === "INVALID_PAIR_INPUT");
});
