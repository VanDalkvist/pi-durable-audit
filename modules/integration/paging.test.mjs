import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  makeTempDir,
  buildPagingSnapshot,
  buildMultiThreadPagingSnapshot,
  buildMixedFieldTruncationSnapshot,
  buildSyntheticWorkerSnapshot,
  removeTempDir,
} from "./helpers.mjs";
import { readFrozenSnapshot, mergePagedInputs, PiDurableReaderError } from "../reader/index.mjs";
import { computeMetrics } from "../metrics/index.mjs";
import { canonicalJson, validateAtifAuditDocument, decodeAtifAuditDocument } from "../contract/index.mjs";
import { encodeAuditAtif } from "../contract/encode.mjs";

const fileHash = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const metric = (cells, id) => cells.find((c) => c.id === id);

async function readAllPages(options) {
  const pages = [];
  let paging = {};
  for (let guard = 0; guard < 50; guard += 1) {
    const page = await readFrozenSnapshot({ ...options, paging });
    pages.push(page);
    if (page.paging.continuation === null) return pages;
    paging = { continuation: page.paging.continuation };
  }
  throw new Error("paging did not terminate");
}

test("bounded paging entries/tasks: multi-page coverage, continuation, source identity, ledger once and boundary pairs/phases", async () => {
  const dir = await makeTempDir();
  try {
    const fixture = await buildPagingSnapshot(dir, { entries: 1200, tasks: 1100 });
    const beforeHash = fileHash(fixture.dbPath);
    const options = {
      snapshotPath: fixture.dbPath,
      allow: { threadIds: [fixture.threadId], roles: { [fixture.threadId]: "main" } },
      limits: { maxThreads: 1, maxEntriesPerThread: 500, maxTasksPerThread: 512 },
      paging: {},
    };
    const page1 = await readFrozenSnapshot(options);
    assert.equal(page1.status, "partial");
    assert.equal(page1.source.inputSha256, beforeHash);
    assert.equal(page1.paging.version, 1);
    assert.equal(page1.paging.sourceId, beforeHash);
    assert.equal(page1.paging.complete, false);
    assert.equal(page1.paging.ledgerPolicy, "once-first-page");
    assert.match(page1.paging.continuation, /^[A-Za-z0-9_-]+$/u);
    const t1 = page1.threads[0];
    assert.equal(t1.entries.length, 500);
    assert.equal(t1.tasks.length, 512);
    assert.equal(t1.ledger !== null, true, "ledger included once on first page");
    assert.equal(t1.window.ledger.included, true);
    assert.deepEqual(
      [t1.window.entries.count, t1.window.entries.hasMore, t1.window.entries.complete, t1.window.entries.observed, t1.window.entries.total, t1.window.entries.missing, t1.window.entries.missingReason],
      [500, true, false, 500, null, null, "more-pages"],
    );
    assert.equal(t1.window.entries.firstId, fixture.ids[0]);
    assert.equal(t1.window.entries.lastId, fixture.boundaryCallId);
    assert.equal(t1.window.entries.nextAfter, fixture.boundaryCallId);
    assert.deepEqual(
      [t1.window.tasks.count, t1.window.tasks.hasMore, t1.window.tasks.observed, t1.window.tasks.missingReason],
      [512, true, 512, "more-pages"],
    );
    assert.equal(t1.truncation.entries, true);
    assert.equal(t1.truncation.tasks, true);

    // Same page read is byte-identical and source stays untouched.
    const repeat = await readFrozenSnapshot(options);
    assert.deepEqual(repeat, page1);
    assert.equal(fileHash(fixture.dbPath), beforeHash);

    const page2 = await readFrozenSnapshot({ ...options, paging: { continuation: page1.paging.continuation } });
    const t2 = page2.threads[0];
    assert.equal(t2.entries.length, 500);
    assert.equal(t2.entries[0].id, fixture.boundaryResultId, "result continues after boundary call in next page");
    assert.equal(t2.tasks.length, 512);
    assert.equal(t2.ledger, null);
    assert.equal(t2.window.ledger.included, false);
    assert.equal(t2.window.entries.after, fixture.boundaryCallId);
    assert.equal(t2.window.entries.observed, 1000);
    assert.equal(t2.window.tasks.observed, 1024);
    assert.equal(page2.paging.continuation !== null, true);

    const page3 = await readFrozenSnapshot({ ...options, paging: { continuation: page2.paging.continuation } });
    const t3 = page3.threads[0];
    assert.equal(t3.entries.length, 200);
    assert.equal(t3.tasks.length, 76);
    assert.equal(page3.paging.continuation, null);
    assert.equal(page3.paging.complete, true);
    assert.equal(t3.window.entries.count, 200);
    assert.equal(t3.window.entries.complete, true);
    assert.equal(t3.window.entries.threadComplete, true);
    assert.equal(t3.window.entries.observed, 1200);
    assert.equal(t3.window.entries.total, 1200);
    assert.equal(t3.window.entries.missing, 0);
    assert.equal(t3.window.entries.missingReason, "none");
    assert.equal(t3.window.tasks.count, 76);
    assert.equal(t3.window.tasks.complete, true);
    assert.equal(t3.window.tasks.threadComplete, true);
    assert.equal(t3.window.tasks.observed, 1100);
    assert.equal(t3.window.tasks.total, 1100);
    assert.equal(t3.window.tasks.missing, 0);
    assert.equal(t3.ledger, null);
    assert.equal(fileHash(fixture.dbPath), beforeHash);

    // Merge pages: lossless, duplicate-free, ledger once, boundary pair and phase reconciled.
    const merged = mergePagedInputs([page1, page2, page3]);
    assert.equal(merged.paging.complete, true);
    assert.equal(merged.paging.continuation, null);
    assert.equal(merged.status, "ok");
    assert.deepEqual(merged.issues, []);
    const mt = merged.threads[0];
    assert.equal(mt.entries.length, 1200);
    assert.equal(new Set(mt.entries.map((e) => e.id)).size, 1200);
    assert.deepEqual(mt.entries.map((e) => e.id), fixture.ids);
    assert.equal(mt.tasks.length, 1100);
    assert.equal(new Set(mt.tasks.map((t) => t.id)).size, 1100);
    assert.deepEqual(mt.ledger, page1.threads[0].ledger);
    assert.equal(mt.window.entries.threadComplete, true);
    assert.equal(mt.window.entries.observed, 1200);
    assert.equal(mt.window.tasks.observed, 1100);
    assert.equal(mt.completeness, "complete");
    assert.deepEqual(mt.truncation, { entries: false, entriesFields: false, unknownKind: false, tasks: false, ledger: false });

    const facts = computeMetrics(merged);
    assert.equal(facts.status, "ok");
    assert.deepEqual(facts.issues, []);
    const cells = facts.metrics;
    assert.equal(metric(cells, "thread:1:entries.total").value, 1200);
    assert.equal(metric(cells, "thread:1:entries.total").state, "observed");
    assert.equal(metric(cells, "thread:1:tasks.total").value, 1100);
    assert.equal(metric(cells, "thread:1:toolCalls.total").value, 2);
    assert.equal(metric(cells, "thread:1:toolPairs.matched").value, 2, "boundary call/result pair matched across pages");
    assert.equal(metric(cells, "thread:1:toolPairs.unmatchedCalls").value, 0);
    assert.equal(metric(cells, "thread:1:toolPairs.orphanResults").value, 0);
    assert.equal(metric(cells, "thread:1:tokens.totalTokens").value, fixture.expectedTokens);
    assert.equal(metric(cells, "thread:1:ledger.models.totalTokens").value, fixture.expectedLedgerTokens, "ledger counted once");
    assert.equal(metric(cells, "thread:1:ledger.present").value, true);
    const phase = facts.threads[0].phases[0];
    assert.equal(phase.endStatus, "final-stop");
    assert.equal(phase.endEntryId, fixture.phaseEndId);
    assert.equal(phase.startTimestamp, 1000);
    assert.equal(phase.endTimestamp, 8200);
    assert.equal(phase.durationMs, fixture.expectedPhaseDurationMs, "phase spans page boundary");
    assert.equal(phase.completeness, "complete");

    // Different page sizes produce identical facts (boundary independent).
    const smallPages = await readAllPages({
      ...options,
      limits: { maxThreads: 1, maxEntriesPerThread: 250, maxTasksPerThread: 400 },
    });
    assert.ok(smallPages.length >= 4);
    const mergedSmall = mergePagedInputs(smallPages);
    const factsSmall = computeMetrics(mergedSmall);
    assert.equal(canonicalJson(factsSmall.metrics), canonicalJson(facts.metrics));
    assert.deepEqual(factsSmall.issues, facts.issues);
    assert.deepEqual(factsSmall.threads, facts.threads);

    // Explicit bounded ranges: after/upTo honored, range-complete but thread partial with explicit reason.
    const pageRange = await readFrozenSnapshot({
      ...options,
      paging: {
        ranges: {
          [fixture.threadId]: {
            entries: { after: fixture.ids[497], upTo: fixture.ids[502] },
            tasks: { after: "20000", upTo: "20002" },
          },
        },
      },
    });
    const wr = pageRange.threads[0].window;
    assert.equal(wr.entries.count, 5);
    assert.equal(wr.entries.firstId, fixture.ids[498]);
    assert.equal(wr.entries.lastId, fixture.ids[502]);
    assert.equal(wr.entries.after, fixture.ids[497]);
    assert.equal(wr.entries.upTo, fixture.ids[502]);
    assert.equal(wr.entries.complete, true);
    assert.equal(wr.entries.rangeComplete, true);
    assert.equal(wr.entries.threadComplete, false);
    assert.equal(wr.entries.missingReason, "range-end");
    assert.equal(wr.tasks.count, 2);
    assert.equal(wr.tasks.firstId, "20001");
    assert.equal(wr.tasks.lastId, "20002");
    assert.equal(wr.tasks.threadComplete, false);
    assert.equal(pageRange.paging.continuation, null);
    assert.equal(pageRange.paging.complete, true);

    // Invalid / mismatched continuations fail safely without echoing tokens.
    await assert.rejects(
      () => readFrozenSnapshot({ ...options, paging: { continuation: "!!not-a-token!!" } }),
      (error) => error instanceof PiDurableReaderError && error.code === "INVALID_CONTINUATION",
    );
    await assert.rejects(
      () => readFrozenSnapshot({ ...options, paging: { continuation: page1.paging.continuation, ranges: {} } }),
      (error) => error instanceof PiDurableReaderError && error.code === "INVALID_OPTIONS",
    );
    const otherDir = await makeTempDir();
    try {
      const other = await buildSyntheticWorkerSnapshot(otherDir);
      await assert.rejects(
        () => readFrozenSnapshot({
          snapshotPath: other.dbPath,
          allow: { threadIds: [String(other.mainId)], roles: { [String(other.mainId)]: "main" } },
          limits: { maxThreads: 1, maxEntriesPerThread: 100, maxTasksPerThread: 100 },
          paging: { continuation: page1.paging.continuation },
        }),
        (error) => error instanceof PiDurableReaderError && error.code === "CONTINUATION_MISMATCH",
      );
    } finally {
      await removeTempDir(otherDir);
    }
    // Each bounded page is a valid ATIF document carrying additive window/paging metadata.
    for (const page of [page1, page2, page3]) {
      const pageFacts = computeMetrics(page);
      const pageNdjson = encodeAuditAtif(page, pageFacts);
      assert.equal(validateAtifAuditDocument(pageNdjson).ok, true);
      const decodedPage = decodeAtifAuditDocument(pageNdjson);
      assert.equal(decodedPage.ok, true);
      assert.equal(decodedPage.document.audit.paging.continuation, page.paging.continuation);
      assert.equal(decodedPage.document.audit.paging.ledgerPolicy, "once-first-page");
      assert.equal(decodedPage.document.audit.threads[0].window.ledger.included, page.threads[0].window.ledger.included);
      assert.equal(decodedPage.document.audit.threads[0].window.entries.observed, page.threads[0].window.entries.observed);
    }

    // P4: merged over-cap reference input must not be promised as a single ATIF document.
    assert.throws(
      () => encodeAuditAtif(merged, facts),
      (error) => error.code === "ATIF_EXTENSION_LIMIT_EXCEEDED"
        && error.message === "ATIF_EXTENSION_LIMIT_EXCEEDED"
        && !error.message.includes("1200"),
    );

    // P2: merge rejects missing ledger and invalid paging metadata/version/sourceId safely.
    const clone = (value) => JSON.parse(JSON.stringify(value));
    const expectMergeError = (pages, code) => assert.throws(
      () => mergePagedInputs(pages),
      (error) => error.name === "PagingMergeError" && error.code === code,
    );
    let badPages = [clone(page1), clone(page2), clone(page3)];
    badPages[0].paging.version = 2;
    expectMergeError(badPages, "INVALID_PAGED_INPUT");
    badPages = [clone(page1), clone(page2), clone(page3)];
    badPages[0].paging.sourceId = "0".repeat(64);
    expectMergeError(badPages, "SOURCE_MISMATCH");
    badPages = [clone(page1), clone(page2), clone(page3)];
    badPages[0].threads[0].window.ledger.included = false;
    badPages[0].threads[0].ledger = null;
    expectMergeError(badPages, "LEDGER_MISSING");
    badPages = [clone(page1), clone(page2), clone(page3)];
    badPages[1].threads[0].window.ledger.included = true;
    expectMergeError(badPages, "LEDGER_DUPLICATE");
    badPages = [clone(page1), clone(page2), clone(page3)];
    badPages[1].paging.complete = true;
    expectMergeError(badPages, "INVALID_PAGED_INPUT");
  } finally {
    await removeTempDir(dir);
  }
});


test("multi-thread bounded paging: two threads >500 entries and >512 tasks reconstruct losslessly per thread", async () => {
  const dir = await makeTempDir();
  try {
    const fixture = await buildMultiThreadPagingSnapshot(dir);
    const beforeHash = fileHash(fixture.dbPath);
    const roles = Object.fromEntries(fixture.threadIds.map((id, index) => [id, index === 0 ? "main" : "worker"]));
    const options = {
      snapshotPath: fixture.dbPath,
      allow: { threadIds: fixture.threadIds, roles },
      limits: { maxThreads: 2, maxEntriesPerThread: 500, maxTasksPerThread: 512 },
      paging: {},
    };
    const pages = await readAllPages(options);
    assert.equal(pages.length, 3);
    assert.equal(fileHash(fixture.dbPath), beforeHash);
    for (const page of pages) {
      assert.equal(page.source.inputSha256, beforeHash);
      assert.equal(page.threads.length, 2);
      for (const thread of page.threads) {
        assert.equal(thread.window.ledger.included, page === pages[0]);
        assert.equal(thread.ledger !== null, page === pages[0]);
      }
      assert.equal(validateAtifAuditDocument(encodeAuditAtif(page, computeMetrics(page))).ok, true);
    }
    assert.deepEqual(
      pages[0].threads.map((thread) => [thread.entries.length, thread.tasks.length]),
      [[500, 512], [500, 512]],
    );
    assert.deepEqual(
      pages[1].threads.map((thread) => [thread.entries.length, thread.tasks.length]),
      [[500, 188], [100, 8]],
    );
    assert.deepEqual(
      pages[2].threads.map((thread) => [thread.entries.length, thread.tasks.length]),
      [[200, 0], [0, 0]],
    );
    assert.equal(pages[2].paging.continuation, null);
    assert.equal(pages[2].paging.complete, true);

    const merged = mergePagedInputs(pages);
    assert.equal(merged.status, "ok");
    assert.deepEqual(merged.issues, []);
    for (const thread of merged.threads) {
      assert.equal(thread.completeness, "complete");
      assert.equal(thread.entries.length, fixture.entriesById[thread.id]);
      assert.equal(thread.tasks.length, fixture.tasksById[thread.id]);
      assert.deepEqual(thread.entries.map((entry) => entry.id), fixture.idsByThread[thread.id]);
      assert.equal(new Set(thread.tasks.map((task) => task.id)).size, fixture.tasksById[thread.id]);
      assert.equal(thread.window.entries.threadComplete, true);
      assert.equal(thread.window.tasks.threadComplete, true);
      assert.equal(thread.window.entries.observed, fixture.entriesById[thread.id]);
      assert.equal(thread.window.tasks.observed, fixture.tasksById[thread.id]);
    }
    const facts = computeMetrics(merged);
    for (const [index, id] of fixture.threadIds.entries()) {
      assert.equal(metric(facts.metrics, `thread:${id}:entries.total`).value, fixture.entriesById[id]);
      assert.equal(metric(facts.metrics, `thread:${id}:entries.total`).state, "observed");
      assert.equal(metric(facts.metrics, `thread:${id}:tasks.total`).value, fixture.tasksById[id]);
      assert.equal(metric(facts.metrics, `thread:${id}:tasks.total`).state, "observed");
      assert.equal(metric(facts.metrics, `thread:${id}:ledger.present`).value, true);
    }
    assert.equal(metric(facts.metrics, "total:entries.total").value, 1800);
    assert.equal(metric(facts.metrics, "total:tasks.total").value, 1220);
    assert.equal(fileHash(fixture.dbPath), beforeHash);
  } finally {
    await removeTempDir(dir);
  }
});

test("paged merge preserves per-thread/domain field truncation without tainting clean threads", async () => {
  const dir = await makeTempDir();
  try {
    const fixture = await buildMixedFieldTruncationSnapshot(dir);
    const options = {
      snapshotPath: fixture.dbPath,
      allow: {
        threadIds: fixture.threadIds,
        roles: { [fixture.mainId]: "main", [fixture.forkId]: "worker" },
      },
      limits: { maxThreads: 2, maxEntriesPerThread: 500, maxTasksPerThread: 512 },
    };
    const nonPaged = await readFrozenSnapshot(options);
    const page = await readFrozenSnapshot({ ...options, paging: {} });
    assert.equal(page.paging.complete, true);
    const merged = mergePagedInputs([page]);

    const findThread = (input, id) => input.threads.find((thread) => thread.id === id);
    const mainNonPaged = findThread(nonPaged, fixture.mainId);
    const forkNonPaged = findThread(nonPaged, fixture.forkId);
    const mainMerged = findThread(merged, fixture.mainId);
    const forkMerged = findThread(merged, fixture.forkId);
    assert.deepEqual(mainNonPaged.truncation, {
      entries: false, entriesFields: true, unknownKind: false, tasks: false, ledger: false,
    });
    assert.deepEqual(forkNonPaged.truncation, {
      entries: false, entriesFields: false, unknownKind: false, tasks: false, ledger: false,
    });
    assert.deepEqual(mainMerged.truncation, mainNonPaged.truncation);
    assert.deepEqual(forkMerged.truncation, forkNonPaged.truncation);
    assert.equal(mainMerged.completeness, "partial");
    assert.equal(forkMerged.completeness, "complete");
    assert.equal(nonPaged.issues.some((issue) => issue.code === "ENTRY_FIELDS_TRUNCATED"), true);
    assert.equal(merged.issues.some((issue) => issue.code === "ENTRY_FIELDS_TRUNCATED"), true);

    const nonPagedFacts = computeMetrics(nonPaged);
    const mergedFacts = computeMetrics(merged);
    for (const id of fixture.threadIds) {
      assert.equal(metric(mergedFacts.metrics, `thread:${id}:tasks.total`).state, "observed");
      assert.equal(
        metric(mergedFacts.metrics, `thread:${id}:tasks.total`).value,
        metric(nonPagedFacts.metrics, `thread:${id}:tasks.total`).value,
      );
      assert.equal(
        metric(mergedFacts.metrics, `thread:${id}:entries.total`).state,
        id === fixture.mainId ? "partial" : "observed",
      );
    }
    assert.equal(metric(mergedFacts.metrics, `thread:${fixture.forkId}:tasks.total`).value, 1);
    assert.equal(metric(mergedFacts.metrics, `thread:${fixture.forkId}:tasks.total`).coverage.observed, 1);
  } finally {
    await removeTempDir(dir);
  }
});
