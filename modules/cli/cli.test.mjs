import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { makeTempDir, buildSyntheticWorkerSnapshot, buildPagingSnapshot, removeTempDir, CANARIES } from "../integration/helpers.mjs";
import { validateAtifAuditDocument, decodeAtifAuditDocument } from "../contract/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, "bin.mjs");
const VERSION = JSON.parse(readFileSync(join(HERE, "..", "..", "package.json"), "utf8")).version;
const run = (args, options = {}) => spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", ...options });

test("help, version and schema are offline, stdout-only and exit 0", () => {
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.ok(help.stdout.startsWith(`pi-durable-audit ${VERSION} —`));
  assert.equal(help.stderr, "");
  const version = run(["--version"]);
  assert.equal(version.status, 0);
  assert.equal(version.stdout.trim(), VERSION);
  const schema = run(["schema"]);
  assert.equal(schema.status, 0);
  assert.deepEqual(JSON.parse(schema.stdout), JSON.parse(readFileSync(join(HERE, "..", "contract", "atif-extension.schema.json"), "utf8")));
});

test("validate returns 0 for positive, 1 for negative without echoing values", () => {
  const positive = run(["validate", join(HERE, "..", "contract", "fixtures", "narrow.atif.jsonl")]);
  assert.equal(positive.status, 0);
  assert.deepEqual(JSON.parse(positive.stdout), { ok: true, trajectories: 1, status: "ok" });
  const negative = run(["validate", join(HERE, "..", "contract", "fixtures", "narrow-negative.atif.jsonl")]);
  assert.equal(negative.status, 1);
  const parsed = JSON.parse(negative.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(negative.stdout.includes("CANARY"), false);
});

test("audit emits a valid ATIF v2.0 document from an explicit synthetic snapshot; errors are safe", async () => {
  const dir = await makeTempDir();
  try {
    const fixture = await buildSyntheticWorkerSnapshot(dir);
    const result = run([
      "audit", "--json",
      "--snapshot", fixture.dbPath,
      "--thread", fixture.mainId,
      "--role", `${fixture.mainId}=main`,
      "--max-threads", "4",
      "--max-entries-per-thread", "100",
      "--max-tasks-per-thread", "10",
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(validateAtifAuditDocument(result.stdout), { ok: true });
    const decoded = decodeAtifAuditDocument(result.stdout);
    assert.equal(decoded.ok, true);
    assert.equal(decoded.document.audit.status, "ok");
    const thread = decoded.document.audit.threads[0];
    assert.equal(thread.id, fixture.mainId);
    assert.deepEqual(thread.phases.map((p) => [p.id, p.startTimestamp, p.endTimestamp, p.endStatus]), [
      ["phase-1", 1766900001000, 1766900003120, "final-stop"],
      ["phase-2", 1766900004000, 1766900004150, "final-stop"],
    ]);
    assert.equal(thread.metrics.find((c) => c.id === "thread:1:tokens.totalTokens").value, 189);
    assert.equal(thread.metrics.find((c) => c.id === "thread:1:toolPairs.matched").value, 1);
    for (const canary of Object.values(CANARIES)) assert.equal(result.stdout.includes(canary), false);

    const unknown = run(["audit", "--nope"]);
    assert.equal(unknown.status, 2);
    assert.deepEqual(JSON.parse(unknown.stderr), { error: { code: "unknown_option" } });
    assert.equal(unknown.stdout, "");

    const refused = run([
      "audit", "--snapshot", join(dir, "server", "store.sqlite"), "--thread", "1",
      "--max-threads", "4", "--max-entries-per-thread", "100", "--max-tasks-per-thread", "10",
    ]);
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, "");
    assert.deepEqual(JSON.parse(refused.stderr), { error: { code: "SERVER_STORE_REFUSED" } });
    assert.equal(refused.stderr.includes(dir), false);

    const viaStdin = spawnSync(process.execPath, [BIN, "validate", "-"], {
      encoding: "utf8", input: readFileSync(join(HERE, "..", "contract", "fixtures", "narrow.atif.jsonl"), "utf8"),
    });
    assert.equal(viaStdin.status, 0);
  } finally {
    await removeTempDir(dir);
  }
});

test("audit --paged/--continuation/--range emits bounded paging metadata and resumes deterministically", async () => {
  const dir = await makeTempDir();
  try {
    const fixture = await buildPagingSnapshot(dir, { entries: 1200, tasks: 1100 });
    const base = [
      "audit", "--json", "--paged",
      "--snapshot", fixture.dbPath,
      "--thread", fixture.threadId,
      "--role", `${fixture.threadId}=main`,
      "--max-threads", "1", "--max-entries-per-thread", "500", "--max-tasks-per-thread", "512",
    ];
    const first = run(base);
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(validateAtifAuditDocument(first.stdout), { ok: true });
    const decoded = decodeAtifAuditDocument(first.stdout);
    assert.equal(decoded.ok, true);
    const audit = decoded.document.audit;
    assert.equal(audit.paging.complete, false);
    assert.match(audit.paging.continuation, /^[A-Za-z0-9_-]+$/u);
    assert.equal(audit.paging.ledgerPolicy, "once-first-page");
    assert.equal(audit.threads[0].window.entries.count, 500);
    assert.equal(audit.threads[0].window.tasks.count, 512);
    assert.equal(audit.threads[0].window.entries.observed, 500);
    assert.equal(audit.threads[0].window.entries.missingReason, "more-pages");
    assert.equal(audit.threads[0].window.ledger.included, true);
    const baseNoPaged = base.filter((arg) => arg !== "--paged");
    const second = run(baseNoPaged.slice(0, 2).concat([
      "--continuation", audit.paging.continuation,
      ...baseNoPaged.slice(2),
    ]));
    assert.equal(second.status, 0, second.stderr);
    const decoded2 = decodeAtifAuditDocument(second.stdout);
    assert.equal(decoded2.ok, true);
    const audit2 = decoded2.document.audit;
    assert.equal(audit2.threads[0].window.entries.observed, 1000);
    assert.equal(audit2.threads[0].window.tasks.observed, 1024);
    assert.equal(audit2.threads[0].window.ledger.included, false);
    assert.equal(audit2.paging.sourceId, audit.paging.sourceId);

    const ranged = run([
      "audit", "--json",
      "--snapshot", fixture.dbPath,
      "--thread", fixture.threadId,
      "--role", `${fixture.threadId}=main`,
      "--max-threads", "1", "--max-entries-per-thread", "500", "--max-tasks-per-thread", "512",
      "--range", `${fixture.threadId}:entries:${fixture.ids[497]}:${fixture.ids[502]}`,
      "--range", `${fixture.threadId}:tasks:20000:20002`,
    ]);
    assert.equal(ranged.status, 0, ranged.stderr);
    const rangedAudit = decodeAtifAuditDocument(ranged.stdout);
    assert.equal(rangedAudit.ok, true);
    assert.equal(rangedAudit.document.audit.threads[0].window.entries.count, 5);
    assert.equal(rangedAudit.document.audit.threads[0].window.entries.missingReason, "range-end");
    assert.equal(rangedAudit.document.audit.threads[0].window.tasks.count, 2);
    assert.equal(rangedAudit.document.audit.paging.continuation, null);

    const bad = run([...base.filter((arg) => arg !== "--paged"), "--continuation", audit.paging.continuation, "--range", `${fixture.threadId}:entries:*:*`]);
    assert.equal(bad.status, 2);
    assert.deepEqual(JSON.parse(bad.stderr), { error: { code: "conflicting_paging_options" } });
  } finally {
    await removeTempDir(dir);
  }
});
