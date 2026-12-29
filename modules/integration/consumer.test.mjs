import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir, removeTempDir } from "./helpers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;

test("packed archive is allowlisted, installs in a clean consumer without Pi peers and decodes ATIF", async () => {
  const work = await makeTempDir("pi-durable-audit-consumer-");
  try {
    const pack = spawnSync("npm", ["pack", "--silent", "--pack-destination", work], {
      cwd: ROOT, encoding: "utf8", env: { ...process.env, npm_config_ignore_scripts: "true" },
    });
    assert.equal(pack.status, 0, pack.stderr);
    const tgz = pack.stdout.trim().split("\n").at(-1);
    assert.equal(tgz, `pi-durable-audit-${VERSION}.tgz`);
    const archive = join(work, tgz);
    // package allowlist: no tests, fixtures, research or lockfiles in the archive
    const listing = spawnSync("tar", ["-tzf", archive], { encoding: "utf8" });
    assert.equal(listing.status, 0);
    const entries = listing.stdout.trim().split("\n").map((line) => line.replace(/^package\//u, ""));
    assert.ok(entries.includes("package.json"));
    assert.ok(entries.includes("modules/contract/index.mjs"));
    assert.ok(entries.includes("modules/contract/atif-extension.schema.json"));
    assert.ok(entries.includes("modules/contract/atif-schema/atif-record.schema.json"));
    assert.ok(entries.includes("modules/contract/atif-schema/LICENSE"));
    assert.ok(entries.includes("modules/reader/index.mjs"));
    assert.ok(entries.includes("modules/metrics/index.mjs"));
    assert.ok(entries.includes("modules/metrics/nested.mjs"));
    assert.ok(entries.includes("modules/metrics/phases.mjs"));
    assert.ok(entries.includes("modules/compose/index.mjs"));
    assert.ok(entries.includes("modules/extension/index.mjs"));
    assert.ok(entries.includes("modules/cli/bin.mjs"));
    for (const name of entries) {
      assert.doesNotMatch(name, /(^|\/)(test|tests|fixtures)(\/|$)/u);
      assert.doesNotMatch(name, /(^|\/)docs\/research\//u);
      assert.doesNotMatch(name, /package-lock\.json$|node_modules\/|\.test\.mjs$/u);
      assert.doesNotMatch(name, /\.(sqlite|db|tgz|log)$/u);
    }

    // Clean disposable consumer: only our tarball; Pi peer packages must not be installed.
    const consumer = join(work, "consumer");
    mkdirSync(consumer);
    writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "clean-audit-consumer", private: true, type: "module" }));
    copyFileSync(join(ROOT, "modules", "contract", "fixtures", "narrow.atif.jsonl"), join(consumer, "positive.atif.jsonl"));
    copyFileSync(join(ROOT, "modules", "contract", "fixtures", "narrow-negative.atif.jsonl"), join(consumer, "negative.atif.jsonl"));
    const install = spawnSync("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", archive], {
      cwd: consumer, encoding: "utf8",
    });
    assert.equal(install.status, 0, install.stderr);
    assert.equal(existsSync(join(consumer, "node_modules", "@earendil-works")), false, "Pi packages must not be installed");
    assert.equal(existsSync(join(consumer, "node_modules", "effect")), true);
    assert.equal(existsSync(join(consumer, "node_modules", "ajv")), true);

    // Every relative import in the installed package must resolve: catches omitted package files.
    const installedRoot = join(consumer, "node_modules", "pi-durable-audit");
    const installedModules = [];
    const collectModules = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) collectModules(full);
        else if (entry.name.endsWith(".mjs")) installedModules.push(full);
      }
    };
    collectModules(join(installedRoot, "modules"));
    assert.ok(installedModules.some((file) => file.endsWith(join("modules", "metrics", "nested.mjs"))));
    assert.ok(installedModules.some((file) => file.endsWith(join("modules", "metrics", "phases.mjs"))));
    for (const file of installedModules) {
      const source = readFileSync(file, "utf8");
      const specifiers = [...source.matchAll(/(?:from\s+|import\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/gu)].map((m) => m[1]);
      for (const specifier of specifiers) {
        assert.equal(
          existsSync(join(dirname(file), specifier)),
          true,
          `missing relative import ${specifier} from ${file}`,
        );
      }
    }
    // Installed CLI works without Pi peers; direct pure metrics import loads nested/phases modules.
    const cliRun = spawnSync(process.execPath, [join(installedRoot, "modules", "cli", "bin.mjs"), "--version"], {
      cwd: consumer, encoding: "utf8",
    });
    assert.equal(cliRun.status, 0, cliRun.stderr);
    assert.equal(cliRun.stdout.trim(), VERSION);
    const metricsRun = spawnSync(
      process.execPath,
      ["--input-type=module", "-e",
        `import { pathToFileURL } from "node:url"; const m = await import(pathToFileURL("./node_modules/pi-durable-audit/modules/metrics/index.mjs").href); console.log(typeof m.computeMetrics);`],
      { cwd: consumer, encoding: "utf8" },
    );
    assert.equal(metricsRun.status, 0, metricsRun.stderr);
    assert.equal(metricsRun.stdout.trim(), "function");

    const script = `
      import { readFileSync } from "node:fs";
      import {
        ATIF_AUDIT_EXTENSION_NAMESPACE,
        ATIF_SCHEMA_VERSION,
        decodeAtifAuditDocument,
        validateAtifAuditDocument,
      } from "pi-durable-audit/schema";
      import { composePagedAudit, indexToolPairs } from "pi-durable-audit/compose";
      const positive = readFileSync("positive.atif.jsonl", "utf8");
      const negative = readFileSync("negative.atif.jsonl", "utf8");
      const ok = validateAtifAuditDocument(positive);
      const bad = validateAtifAuditDocument(negative);
      const decoded = decodeAtifAuditDocument(positive);
      console.log(JSON.stringify({
        ok, badOk: bad.ok, codes: bad.findings?.map((f) => f.code),
        namespace: ATIF_AUDIT_EXTENSION_NAMESPACE, version: ATIF_SCHEMA_VERSION,
        decodedOk: decoded.ok,
        status: decoded.ok ? decoded.document.audit.status : null,
        phases: decoded.ok ? decoded.document.audit.threads[0].phases.map((p) => p.id) : null,
        cells: decoded.ok ? decoded.document.audit.threads[0].metrics.length : null,
        totalCells: decoded.ok ? decoded.document.audit.metrics.length : null,
        canaryEcho: JSON.stringify(bad).includes("CANARY"),
        compose: typeof composePagedAudit === "function",
        indexed: decoded.ok && Array.isArray(indexToolPairs(decoded.document.audit)) && indexToolPairs({formatVersion:1,threads:[{id:"t",entries:[{id:"1",kind:"pi.assistant",toolCalls:[{id:"c",name:"bash"}]},{id:"2",kind:"pi.tool-result",toolCallId:"c",toolName:"bash",isError:false}]}]}).some(p => p.state === "matched" && p.resultEntryId === "2"),
      }));
    `;
    // Pure decoder: removing the vendored official schema directory must not affect import/validation (no FS reads).
    const { rmSync } = await import("node:fs");
    rmSync(join(consumer, "node_modules", "pi-durable-audit", "modules", "contract", "atif-schema"), { recursive: true, force: true });
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: consumer, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const result = JSON.parse(run.stdout);
    assert.deepEqual(result.ok, { ok: true });
    assert.equal(result.badOk, false);
    assert.deepEqual(result.codes, ["schema-violation", "non-inclusive-tokens", "non-contiguous-step-id"]);
    assert.equal(result.namespace, "https://github.com/VanDalkvist/pi-durable-audit/schema/audit/v1");
    assert.equal(result.version, "ATIF-v2.0");
    assert.equal(result.decodedOk, true);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.phases, ["phase-1", "phase-2"]);
    assert.ok(result.cells > 100);
    assert.ok(result.totalCells > 30);
    assert.equal(result.canaryEcho, false);
    assert.equal(result.compose, true);
    assert.equal(result.indexed, true);
    // One copy of effect in the clean consumer tree.
    const effectDirs = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const full = join(dir, entry.name);
        if (entry.name === "effect" && existsSync(join(full, "package.json"))) effectDirs.push(full);
        else if (entry.name !== ".bin") walk(full);
      }
    };
    walk(join(consumer, "node_modules"));
    assert.equal(effectDirs.length, 1, "expected exactly one effect copy");
    assert.match(JSON.parse(readFileSync(join(effectDirs[0], "package.json"), "utf8")).version, /^4\./u);
  } finally {
    await removeTempDir(work);
  }
});
