#!/usr/bin/env node
// Real-path verification gate for pi-durable-audit.
//
// Synthetic inputs, fixtures, mutations and constructed controls are prohibited
// in the active path. This gate verifies the static contract invariants and
// then replays the public reader -> metrics -> ATIF -> decoder path on real
// authorized frozen SQLite(+WAL) snapshots named by an explicit local JSON spec.
// The spec and the snapshots stay outside Git; neither the spec path nor any
// snapshot path, raw content or identifier is printed.
//
// Usage:
//   PI_AUDIT_REAL_SPEC=/local/spec.json npm test
//   node scripts/verify-real.mjs --spec /local/spec.json
//
// Spec (local only, never committed):
//   { "cases": [
//       { "label": "safe-label",
//         "args": ["--snapshot", "/local/frozen/store.sqlite", "--thread", "1", ...],
//         "follow": false,
//         "expect": { "status": "ok", "issues": [], "inputSha256": "…",
//                     "threads": { "1": { "role": "main", "entries": 10, "tasks": 2 } } } }
//   ] }
//
// Exit 0 only when every static check and every real-snapshot case passes.
// Missing spec fails closed with REAL_SNAPSHOT_REQUIRED (no synthetic fallback).

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseAuditArgs, CLI_VERSION } from "../modules/cli/index.mjs";
import { readFrozenSnapshot, mergePagedInputs } from "../modules/reader/index.mjs";
import { computeMetrics } from "../modules/metrics/index.mjs";
import { encodeAuditAtif } from "../modules/contract/encode.mjs";
import { portableExtensionSchemaDocument } from "../modules/contract/extension-schema.mjs";
import { ATIF_RECORD_SCHEMA, CANONICAL_ACTIONS_SCHEMA, COMMON_DEFS_SCHEMA } from "../modules/contract/atif-schema-embedded.mjs";
import {
  ATIF_AUDIT_EXTENSION_NAMESPACE,
  ATIF_AUDIT_EXTENSION_SCHEMA_ID,
  ATIF_SCHEMA_VERSION,
  decodeAtifAuditDocument,
  validateAtifAuditDocument,
} from "../modules/contract/index.mjs";
import { composePagedAudit, indexToolPairs, MAX_PAGED_CHAIN } from "../modules/compose/index.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NAMESPACE = "https://github.com/VanDalkvist/pi-durable-audit/schema/audit/v1";
const MAX_PAGES = 64;
const TEMP_PREFIX = "pi-durable-audit-reader-";

class GateError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function check(condition, code) {
  if (!condition) throw new GateError(code);
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function listDirNames(dir) {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function readerTempEntries() {
  try {
    return readdirSync(tmpdir()).filter((name) => name.startsWith(TEMP_PREFIX)).sort();
  } catch {
    return [];
  }
}

function staticChecks() {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

  // Contract constants and generated extension schema equal their Effect Schema source.
  const committed = JSON.parse(readFileSync(join(ROOT, "modules/contract/atif-extension.schema.json"), "utf8"));
  check(JSON.stringify(committed) === JSON.stringify(portableExtensionSchemaDocument()), "EXTENSION_SCHEMA_MISMATCH");
  check(committed.$schema === "https://json-schema.org/draft/2020-12/schema", "EXTENSION_SCHEMA_DIALECT");
  check(committed.$id === ATIF_AUDIT_EXTENSION_SCHEMA_ID, "EXTENSION_SCHEMA_ID");
  check(ATIF_SCHEMA_VERSION === "ATIF-v2.0", "ATIF_SCHEMA_VERSION");
  check(ATIF_AUDIT_EXTENSION_NAMESPACE === NAMESPACE, "AUDIT_NAMESPACE");
  const embeddedSchemas = {
    "atif-record.schema.json": ATIF_RECORD_SCHEMA,
    "canonical-actions.schema.json": CANONICAL_ACTIONS_SCHEMA,
    "common-defs.schema.json": COMMON_DEFS_SCHEMA,
  };
  for (const [file, embeddedSchema] of Object.entries(embeddedSchemas)) {
    const vendored = JSON.parse(readFileSync(join(ROOT, "modules/contract/atif-schema", file), "utf8"));
    check(JSON.stringify(embeddedSchema) === JSON.stringify(vendored), "EMBEDDED_SCHEMA_MISMATCH");
  }

  // Public schema/decoder stays filesystem-free.
  for (const rel of [
    "modules/contract/index.mjs",
    "modules/contract/encode.mjs",
    "modules/contract/extension-schema.mjs",
    "modules/contract/atif-schema-embedded.mjs",
  ]) {
    const source = readFileSync(join(ROOT, rel), "utf8");
    for (const marker of ["node:fs", "node:path", "node:url", "readFileSync", "writeFileSync", "node:child_process"]) {
      check(!source.includes(marker), "SCHEMA_FILESYSTEM_IMPORT");
    }
  }

  // Reader product sources contain no hand-written SQL/SQLite decoder/Chord delta/fallback.
  const readerDir = join(ROOT, "modules/reader");
  const readerFiles = ["index.mjs", ...readdirSync(join(readerDir, "src")).map((name) => `src/${name}`)];
  const readerSources = new Map();
  let allReader = "";
  for (const relative of readerFiles) {
    if (!relative.endsWith(".mjs")) continue;
    const source = readFileSync(join(readerDir, relative), "utf8");
    readerSources.set(relative, source);
    allReader += `\n${source}`;
  }
  const forbidden = [
    "node:sqlite", "DatabaseSync", "StatementSync", "applyChordDelta", "chord-delta",
    "metadata-sql", "read-metadata-sql", "readMetadataSql", "chord_revisions",
    "chord_documents", "chord_tables", "chord_store_schema", "SELECT ", "PRAGMA",
    "CREATE TABLE", "ALTER TABLE", "INSERT INTO", "UPDATE ", "DELETE FROM",
    "sqlite_master", "read-write",
  ];
  for (const marker of forbidden) check(!allReader.includes(marker), "READER_FORBIDDEN_MARKER");
  check(allReader.includes("read-only"), "READER_READ_ONLY_OPEN_MISSING");
  check(!/^\s*import\s+[^;]*from\s+["']@earendil-works\//m.test(allReader), "READER_STATIC_PI_IMPORT");
  check(!/require\s*\(/.test(allReader), "READER_REQUIRE");
  check(!/\beval\s*\(/.test(allReader), "READER_EVAL");
  check(!/new\s+Function\s*\(/.test(allReader), "READER_FUNCTION_CONSTRUCTOR");
  for (const [relative, source] of readerSources) {
    check(!source.includes("child_process"), "READER_PROCESS_IMPORT");
    check(!source.includes("node:http"), "READER_HTTP_IMPORT");
    check(!source.includes("fetch("), "READER_FETCH");
  }

  // Packed allowlist stays product-only: no tests, fixtures, research, lockfiles or data files.
  const pack = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  check(pack.status === 0, "PACK_DRY_RUN_FAILED");
  let parsed;
  try {
    parsed = JSON.parse(pack.stdout);
  } catch {
    throw new GateError("PACK_OUTPUT_UNREADABLE");
  }
  const entry = parsed[pkg.name] ?? Object.values(parsed)[0];
  check(entry !== null && typeof entry === "object" && Array.isArray(entry.files), "PACK_OUTPUT_UNREADABLE");
  const packed = entry.files.map((file) => file.path);
  check(packed.includes("modules/contract/atif-extension.schema.json"), "PACK_MISSING_SCHEMA");
  check(packed.includes("modules/reader/index.mjs") && packed.includes("modules/cli/bin.mjs"), "PACK_MISSING_ENTRY");
  for (const name of packed) {
    check(!/(^|\/)(test|tests|fixtures)(\/|$)/u.test(name), "PACK_CONTAINS_TEST_OR_FIXTURE");
    check(!/(^|\/)docs\/research\//u.test(name), "PACK_CONTAINS_RESEARCH");
    check(!/(^|\/)scripts\//u.test(name), "PACK_CONTAINS_SCRIPTS");
    check(!/package-lock\.json$|node_modules\/|\.test\.mjs$/u.test(name), "PACK_CONTAINS_NON_PRODUCT");
    check(!/\.(sqlite|db|tgz|log)$/u.test(name), "PACK_CONTAINS_DATA_FILE");
  }

  // CLI identity and offline help stay unchanged.
  const version = spawnSync(process.execPath, [join(ROOT, "modules/cli/bin.mjs"), "--version"], { encoding: "utf8" });
  check(version.status === 0 && version.stdout.trim() === pkg.version && CLI_VERSION === pkg.version, "CLI_VERSION_MISMATCH");
  const help = spawnSync(process.execPath, [join(ROOT, "modules/cli/bin.mjs"), "--help"], { encoding: "utf8" });
  check(help.status === 0 && help.stdout.includes("pi-durable-audit"), "CLI_HELP_FAILED");

  return { version: pkg.version, packedFiles: packed.length };
}

function threadMetric(thread, metric) {
  const fact = thread.metrics.find((item) => item.metric === metric && item.scope?.type === "thread");
  return fact === undefined ? null : fact;
}

function assertCaseInvariants(decodedAudit, ndjson) {
  // ATIF metadata-only guarantees: no content/arguments/output are present; redactions are declared.
  const checkDocument = (doc) => {
    const { atif, audit } = doc;
    for (const traj of atif.trajectories) {
      for (const step of traj.steps) {
        check(!("content" in step), "ATIF_STEP_CONTENT_PRESENT");
        for (const [field, modification] of Object.entries(step.modified_fields ?? {})) {
          check(field === "content" || field === "thinking" || field === "message" || field === "summary", "ATIF_STEP_REDACTION_FIELD");
          check(Array.isArray(modification?.redactions) && modification.redactions.length > 0, "ATIF_REDACTION_MISSING");
          for (const redaction of modification.redactions) {
            check(
              redaction.strategy === "omitted" && redaction.reason === "policy" && redaction.code === "METADATA_ONLY_ALLOWLIST",
              "ATIF_REDACTION_UNEXPECTED",
            );
          }
        }
        for (const action of step.actions ?? []) {
          check(!("arguments" in action) && !("output" in action), "ATIF_ACTION_RAW_PAYLOAD_PRESENT");
          check(action.type === "tool" && typeof action.name === "string", "ATIF_ACTION_SHAPE");
          check(typeof action.action_id === "string" && action.action_id.length > 0, "ATIF_ACTION_ID");
        }
      }
    }
    for (const thread of audit.threads) {
      for (const entry of thread.entries) {
        for (const forbiddenKey of ["content", "text", "thinking", "summary", "arguments", "output", "errorMessage", "diagnostics"]) {
          check(!(forbiddenKey in entry), "EXTENSION_RAW_FIELD");
        }
      }
    }
  };
  checkDocument(decodedAudit.document);

  // Metrics and exact outer identity agree with the observed extension facts.
  const audit = decodedAudit.document.audit;
  const pairs = indexToolPairs(audit);
  for (const thread of audit.threads) {
    const total = threadMetric(thread, "entries.total");
    if (total) check(total.value === thread.entries.length, "METRIC_ENTRIES_TOTAL_MISMATCH");
    const toolCalls = threadMetric(thread, "toolCalls.total");
    const callsFromEntries = thread.entries.reduce((sum, entry) => sum + (entry.toolCalls?.length ?? 0), 0);
    if (toolCalls) check(toolCalls.value === callsFromEntries, "METRIC_TOOL_CALLS_MISMATCH");
    const toolResults = threadMetric(thread, "toolResults.total");
    const resultsFromEntries = thread.entries.filter((entry) => entry.kind === "pi.tool-result").length;
    if (toolResults) check(toolResults.value === resultsFromEntries, "METRIC_TOOL_RESULTS_MISMATCH");
    const threadPairs = pairs.filter((record) => record.threadId === thread.id);
    const matched = threadPairs.filter((record) => record.state === "matched").length;
    const unmatched = threadPairs.filter((record) => record.state === "unmatched-call" || record.state === "unknown-id").length;
    const orphans = threadPairs.filter((record) => record.state === "orphan-result").length;
    const matchedMetric = threadMetric(thread, "toolPairs.matched");
    const unmatchedMetric = threadMetric(thread, "toolPairs.unmatchedCalls");
    const orphanMetric = threadMetric(thread, "toolPairs.orphanResults");
    if (matchedMetric) check(matchedMetric.value === matched, "METRIC_MATCHED_PAIRS_MISMATCH");
    if (unmatchedMetric) check(unmatchedMetric.value === unmatched, "METRIC_UNMATCHED_CALLS_MISMATCH");
    if (orphanMetric) check(orphanMetric.value === orphans, "METRIC_ORPHAN_RESULTS_MISMATCH");

    for (const phase of thread.phases) {
      check(["final-stop", "unterminated", "no-final-stop-before-next-input", "unknown"].includes(phase.endStatus), "PHASE_STATUS_INVALID");
      if (phase.endStatus === "final-stop") {
        check(phase.startTimestamp !== null && phase.endTimestamp !== null && phase.durationMs === phase.endTimestamp - phase.startTimestamp, "PHASE_DURATION_MISMATCH");
      }
    }
  }
  check(typeof ndjson === "string" && ndjson.endsWith("\n"), "NDJSON_SHAPE");
}

function safeThreadSummary(decodedAudit) {
  const audit = decodedAudit.document.audit;
  return {
    status: audit.status,
    issues: audit.issues.map((issue) => issue.code),
    inputSha256: audit.source.inputSha256,
    threads: audit.threads.map((thread) => {
      const metric = (name) => threadMetric(thread, name)?.value ?? null;
      return {
        id: thread.id,
        role: thread.role,
        entries: thread.entries.length,
        tasks: thread.tasks.length,
        completeness: thread.completeness,
        phases: thread.phases.length,
        toolCalls: metric("toolCalls.total"),
        toolResults: metric("toolResults.total"),
        matchedPairs: metric("toolPairs.matched"),
        unmatchedCalls: metric("toolPairs.unmatchedCalls"),
        orphanResults: metric("toolPairs.orphanResults"),
        tokensTotal: metric("tokens.totalTokens"),
        costTotal: metric("cost.total"),
      };
    }),
  };
}

function readAndEncode(options) {
  return (async () => {
    const input = await readFrozenSnapshot(options);
    const facts = computeMetrics(input);
    const ndjson = encodeAuditAtif(input, facts);
    const validation = validateAtifAuditDocument(ndjson);
    check(validation.ok === true, "ATIF_SELF_VALIDATION_FAILED");
    const decoded = decodeAtifAuditDocument(ndjson);
    check(decoded.ok === true, "ATIF_DECODE_FAILED");
    assertCaseInvariants(decoded, ndjson);
    return { input, ndjson, decoded };
  })();
}

function assertExpectations(expect, summary) {
  if (expect === undefined) return;
  check(expect !== null && typeof expect === "object" && !Array.isArray(expect), "SPEC_EXPECT_INVALID");
  if (expect.status !== undefined) check(summary.status === expect.status, "EXPECT_STATUS_MISMATCH");
  if (expect.issues !== undefined) {
    check(Array.isArray(expect.issues), "SPEC_EXPECT_INVALID");
    check(JSON.stringify([...summary.issues].sort()) === JSON.stringify([...expect.issues].sort()), "EXPECT_ISSUES_MISMATCH");
  }
  if (expect.inputSha256 !== undefined) check(summary.inputSha256 === expect.inputSha256, "EXPECT_INPUT_SHA256_MISMATCH");
  if (expect.threads !== undefined) {
    check(expect.threads !== null && typeof expect.threads === "object" && !Array.isArray(expect.threads), "SPEC_EXPECT_INVALID");
    for (const [id, wanted] of Object.entries(expect.threads)) {
      const thread = summary.threads.find((item) => item.id === id);
      check(thread !== undefined, "EXPECT_THREAD_MISSING");
      if (wanted.role !== undefined) check(thread.role === wanted.role, "EXPECT_THREAD_ROLE_MISMATCH");
      if (wanted.entries !== undefined) check(thread.entries === wanted.entries, "EXPECT_THREAD_ENTRIES_MISMATCH");
      if (wanted.tasks !== undefined) check(thread.tasks === wanted.tasks, "EXPECT_THREAD_TASKS_MISMATCH");
      if (wanted.completeness !== undefined) check(thread.completeness === wanted.completeness, "EXPECT_THREAD_COMPLETENESS_MISMATCH");
      if (wanted.phases !== undefined) check(thread.phases === wanted.phases, "EXPECT_THREAD_PHASES_MISMATCH");
    }
  }
}

async function runCase(specCase) {
  check(specCase !== null && typeof specCase === "object" && !Array.isArray(specCase), "SPEC_CASE_INVALID");
  const { label, args, follow = false, expect } = specCase;
  check(typeof label === "string" && label.length > 0 && label.length <= 80, "SPEC_LABEL_INVALID");
  check(Array.isArray(args) && args.length > 0 && args.every((value) => typeof value === "string"), "SPEC_ARGS_INVALID");
  let parsed;
  try {
    parsed = parseAuditArgs(args);
  } catch {
    throw new GateError("SPEC_ARGS_INVALID");
  }
  check(parsed && parsed.options !== undefined, "SPEC_ARGS_INVALID");
  const firstOptions = parsed.options;
  const snapshotPath = firstOptions.snapshotPath;
  const snapshotDir = dirname(resolve(snapshotPath));
  const walPath = `${resolve(snapshotPath)}-wal`;
  const before = {
    main: sha256File(resolve(snapshotPath)),
    wal: existsSync(walPath) ? sha256File(walPath) : null,
    dir: listDirNames(snapshotDir),
    temp: readerTempEntries(),
  };

  // First page (determinism: a second independent read must produce identical bytes).
  const first = await readAndEncode(firstOptions);
  const second = await readAndEncode(firstOptions);
  check(first.ndjson === second.ndjson, "NONDETERMINISTIC_OUTPUT");
  check(first.input.source.inputSha256 === before.main, "SOURCE_SHA256_MISMATCH");
  check(first.decoded.document.audit.source.inputSha256 === before.main, "SOURCE_DOCUMENT_SHA256_MISMATCH");

  let finalAudit = first.decoded;
  let pages = [first.decoded.document.audit];
  if (follow === true) {
    check(first.decoded.document.audit.paging !== undefined, "FOLLOW_REQUIRES_PAGED_READ");
    let continuation = first.decoded.document.audit.paging.continuation;
    let pageCount = 1;
    while (continuation !== null) {
      check(pageCount < MAX_PAGES, "PAGE_LIMIT_EXCEEDED");
      const nextOptions = {
        snapshotPath: firstOptions.snapshotPath,
        allow: firstOptions.allow,
        limits: firstOptions.limits,
        paging: { continuation },
      };
      const next = await readAndEncode(nextOptions);
      check(next.input.source.inputSha256 === before.main, "SOURCE_SHA256_MISMATCH");
      pages.push(next.decoded.document.audit);
      continuation = next.decoded.document.audit.paging?.continuation ?? null;
      pageCount += 1;
    }
    const merged = mergePagedInputs(pages);
    const mergedThreads = merged.threads.map((thread) => ({
      id: thread.id,
      role: thread.role,
      entries: thread.entries.length,
      tasks: thread.tasks.length,
      completeness: thread.completeness,
      truncation: thread.truncation,
    }));
    check(mergedThreads.length === pages[0].threads.length, "MERGED_THREAD_COUNT_MISMATCH");
    let composed = null;
    if (mergedThreads.length === 1) {
      const result = composePagedAudit(pages);
      check(result.ok === true && result.audit.threads.length === 1, "COMPOSE_FAILED");
      composed = result.audit.threads[0];
      check(composed.entries.length === mergedThreads[0].entries && composed.tasks.length === mergedThreads[0].tasks, "COMPOSE_COUNT_MISMATCH");
    }
    finalAudit = {
      summary: {
        status: merged.status,
        issues: (merged.issues ?? []).map((issue) => issue.code ?? issue),
        inputSha256: first.decoded.document.audit.source.inputSha256,
        threads: mergedThreads.map((thread) => ({
          ...thread,
          phases: composed && composed.id === thread.id ? composed.phases.length : null,
          toolCalls: null, toolResults: null, matchedPairs: null, unmatchedCalls: null, orphanResults: null,
          tokensTotal: null, costTotal: null,
        })),
      },
      pages: pageCount,
      composed,
    };
  } else {
    finalAudit = { summary: safeThreadSummary(first.decoded), pages: 1, composed: null };
  }

  assertExpectations(expect, finalAudit.summary);

  const after = {
    main: sha256File(resolve(snapshotPath)),
    wal: existsSync(walPath) ? sha256File(walPath) : null,
    dir: listDirNames(snapshotDir),
    temp: readerTempEntries(),
  };
  check(after.main === before.main && after.wal === before.wal, "SOURCE_MODIFIED_BY_READ");
  check(JSON.stringify(after.dir) === JSON.stringify(before.dir), "SOURCE_DIRECTORY_MODIFIED");
  check(JSON.stringify(after.temp) === JSON.stringify(before.temp), "TEMP_DIRECTORY_LEAKED");

  return {
    label,
    pages: finalAudit.pages,
    ...finalAudit.summary,
    composed: finalAudit.composed === null ? null : {
      entries: finalAudit.composed.entries.length,
      tasks: finalAudit.composed.tasks.length,
      phases: finalAudit.composed.phases.length,
      completeness: finalAudit.composed.completeness,
    },
  };
}

function readSpec(argv) {
  let specPath = process.env.PI_AUDIT_REAL_SPEC;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--spec") {
      if (specPath !== undefined || i + 1 >= argv.length) throw new GateError("SPEC_ARGUMENT_INVALID");
      specPath = argv[i + 1];
      i += 1;
    } else {
      throw new GateError("SPEC_ARGUMENT_INVALID");
    }
  }
  if (specPath === undefined || specPath.length === 0) return null;
  let text;
  try {
    text = readFileSync(specPath, "utf8");
  } catch {
    throw new GateError("SPEC_UNREADABLE");
  }
  let spec;
  try {
    spec = JSON.parse(text);
  } catch {
    throw new GateError("SPEC_INVALID_JSON");
  }
  check(spec !== null && typeof spec === "object" && Array.isArray(spec.cases) && spec.cases.length > 0, "SPEC_INVALID");
  return spec;
}

async function main() {
  const argv = process.argv.slice(2);
  let staticResult;
  try {
    staticResult = staticChecks();
  } catch (error) {
    const code = error instanceof GateError ? error.code : "STATIC_CHECK_FAILED";
    process.stdout.write(JSON.stringify({ ok: false, error: { code } }) + "\n");
    return 1;
  }
  let spec;
  try {
    spec = readSpec(argv);
  } catch (error) {
    const code = error instanceof GateError ? error.code : "SPEC_INVALID";
    process.stdout.write(JSON.stringify({ ok: false, error: { code } }) + "\n");
    return 1;
  }
  if (spec === null) {
    process.stdout.write(JSON.stringify({
      ok: false,
      static: staticResult,
      error: { code: "REAL_SNAPSHOT_REQUIRED" },
    }) + "\n");
    return 1;
  }
  const cases = [];
  for (const specCase of spec.cases) {
    const label = typeof specCase?.label === "string" && specCase.label.length <= 80 ? specCase.label : "case";
    try {
      const result = await runCase(specCase);
      cases.push({ ok: true, ...result });
    } catch (error) {
      const code = error instanceof GateError
        ? error.code
        : (error && typeof error.code === "string" && /^[A-Z0-9_]+$/u.test(error.code) ? error.code : "CASE_FAILED");
      process.stdout.write(JSON.stringify({ ok: false, static: staticResult, failedLabel: label, error: { code } }) + "\n");
      return 1;
    }
  }
  process.stdout.write(JSON.stringify({ ok: true, static: staticResult, cases }, null, 1) + "\n");
  return 0;
}

process.exitCode = await main();
