import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { makeTempDir, buildSyntheticWorkerSnapshot, removeTempDir, CANARIES } from "../integration/helpers.mjs";
import { validateAtifAuditDocument, decodeAtifAuditDocument } from "../contract/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, "bin.mjs");
const run = (args, options = {}) => spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", ...options });

test("help, version and schema are offline, stdout-only and exit 0", () => {
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^pi-durable-audit 0\.2\.1/);
  assert.equal(help.stderr, "");
  const version = run(["--version"]);
  assert.equal(version.status, 0);
  assert.equal(version.stdout.trim(), "0.2.1");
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
