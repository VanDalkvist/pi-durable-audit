import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  ATIF_AUDIT_EXTENSION_NAMESPACE,
  ATIF_AUDIT_EXTENSION_SCHEMA_ID,
  ATIF_SCHEMA_VERSION,
  canonicalJson,
  decodeAtifAuditDocument,
  validateAtifAuditDocument,
} from "./index.mjs";
import { portableExtensionSchemaDocument } from "./extension-schema.mjs";
import { encodeAuditAtif } from "./encode.mjs";
import { computeMetrics } from "../metrics/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(join(HERE, "fixtures", name), "utf8");
const JSON_FIXTURE = JSON.parse(read("narrow-input.json"));
const POSITIVE = read("narrow.atif.jsonl");
const NEGATIVE = read("narrow-negative.atif.jsonl");
const CHRONOLOGY_POSITIVE = read("narrow-chronology-positive.atif.jsonl");
const SYSTEM_SECTION = read("narrow-system-section.atif.jsonl");
const CHRONOLOGY_NEGATIVE = read("narrow-chronology-negative.atif.jsonl");

test("committed extension JSON Schema equals the Effect Schema generated document", () => {
  const committed = JSON.parse(readFileSync(join(HERE, "atif-extension.schema.json"), "utf8"));
  assert.deepEqual(committed, portableExtensionSchemaDocument());
  assert.equal(committed.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(committed.$id, ATIF_AUDIT_EXTENSION_SCHEMA_ID);
  assert.equal(ATIF_SCHEMA_VERSION, "ATIF-v2.0");
  assert.equal(ATIF_AUDIT_EXTENSION_NAMESPACE, "https://github.com/VanDalkvist/pi-durable-audit/schema/audit/v1");
});

test("positive narrow ATIF document validates, decodes ready facts and is deterministic", () => {
  const checked = validateAtifAuditDocument(POSITIVE);
  assert.deepEqual(checked, { ok: true });
  const decoded = decodeAtifAuditDocument(POSITIVE);
  assert.equal(decoded.ok, true);
  const { atif, audit } = decoded.document;
  assert.equal(atif.schemaVersion, "ATIF-v2.0");
  assert.equal(atif.documentType, "trajectories");
  assert.equal(atif.trajectories.length, 1);
  assert.equal(atif.trajectories[0].trajectoryId, "1");
  assert.equal(atif.trajectories[0].trajectory.agent.name, "unknown");
  assert.equal(atif.trajectories[0].steps.length, 4);
  assert.equal(atif.trajectories[0].trajectory.final_metrics.total_input_tokens, 17);
  assert.equal(atif.trajectories[0].trajectory.final_metrics.total_cost_usd, 0.012);
  assert.equal(atif.trajectories[0].trajectory.final_metrics.cost_source, undefined);
  assert.deepEqual(audit.issues, []);
  assert.equal(audit.status, "ok");
  assert.equal(audit.source.storeSchemaVersion, "unknown");
  assert.equal(audit.threads.length, 1);
  const thread = audit.threads[0];
  assert.equal(thread.id, "1");
  assert.deepEqual(thread.phases.map((p) => [p.id, p.startTimestamp, p.endTimestamp, p.durationMs, p.endStatus]), [
    ["phase-1", 1000, 1200, 200, "final-stop"],
    ["phase-2", 2000, 2150, 150, "final-stop"],
  ]);
  const find = (list, id) => list.find((cell) => cell.id === id);
  assert.equal(find(thread.metrics, "phase:1:phase-1:time.wallMs").value, 200);
  assert.equal(find(thread.metrics, "phase:1:phase-1:time.activeMs").value, 100);
  assert.equal(find(thread.metrics, "phase:1:phase-2:time.wallMs").value, 150);
  assert.equal(find(thread.metrics, "thread:1:time.wallMs").value, 1150);
  assert.equal(find(thread.metrics, "thread:1:tokens.totalTokens").value, 24);
  assert.equal(find(thread.metrics, "thread:1:cost.payment").state, "unknown");
  assert.equal(find(thread.metrics, "thread:1:cost.payment").value, null);
  assert.equal(find(audit.metrics, "total:tokens.totalTokens").value, 24);
  // Reencoding the same input is byte-identical.
  const facts = computeMetrics(JSON_FIXTURE);
  assert.equal(encodeAuditAtif(JSON_FIXTURE, facts), POSITIVE);
  // Decoder accepts already parsed records too.
  const records = POSITIVE.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(decodeAtifAuditDocument(records).ok, true);
});

test("negative fixture is rejected with safe findings and no canary echo", () => {
  const validated = validateAtifAuditDocument(NEGATIVE);
  assert.equal(validated.ok, false);
  assert.deepEqual(validated.findings, [
    { code: "schema-violation", line: 1 },
    { code: "non-inclusive-tokens", line: 4 },
    { code: "non-contiguous-step-id", line: 6 },
  ]);
  const decoded = decodeAtifAuditDocument(NEGATIVE);
  assert.deepEqual(decoded, validated);
  assert.equal(JSON.stringify(decoded).includes("CANARY"), false);
});

test("unsupported snapshot yields a valid ATIF envelope with explicit unsupported status", () => {
  const input = {
    formatVersion: 1,
    source: { kind: "pi-roam-worker-snapshot", inputFormatVersion: "unknown", storeSchemaVersion: "unknown", completeness: "unknown", inputSha256: null },
    status: "unsupported",
    issues: [{ code: "UNSUPPORTED_STORE_SCHEMA" }],
    bounds: { maxThreads: 4, maxEntriesPerThread: 100, maxTasksPerThread: 10 },
    threads: [],
  };
  const ndjson = encodeAuditAtif(input, computeMetrics(input));
  assert.equal(ndjson.trim().split("\n").length, 1);
  assert.deepEqual(validateAtifAuditDocument(ndjson), { ok: true });
  const decoded = decodeAtifAuditDocument(ndjson);
  assert.equal(decoded.ok, true);
  assert.equal(decoded.document.audit.status, "unsupported");
  assert.deepEqual(decoded.document.audit.threads, []);
  assert.deepEqual(decoded.document.audit.metrics, []);
});

test("malformed input returns safe findings, canonicalJson is key-order independent and strict", () => {
  assert.deepEqual(validateAtifAuditDocument("{not json").findings, [{ code: "invalid-json", line: 1 }]);
  assert.deepEqual(validateAtifAuditDocument("").findings, [{ code: "invalid-document-framing", line: 1 }]);
  assert.deepEqual(decodeAtifAuditDocument(42), { ok: false, findings: [{ code: "invalid-json" }] });
  // Decode performs exactly the same validation, including malformed framing and chronology.
  for (const invalid of [42, "{not json", "", NEGATIVE, read("narrow-chronology-negative.atif.jsonl")]) {
    assert.deepEqual(decodeAtifAuditDocument(invalid), validateAtifAuditDocument(invalid));
  }
  assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] }), canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }));
  assert.throws(() => canonicalJson({ a: Number.NaN }), /non-finite/);
  assert.throws(() => canonicalJson({ a: "\ud800" }), /lone surrogate/);
});

test("official ATIF schemas are embedded (no filesystem access) and match vendored files", async () => {
  const { readFileSync: readFs } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const dir = join(dirname(fileURLToPath(import.meta.url)), "atif-schema");
  const embedded = await import("./atif-schema-embedded.mjs");
  assert.deepEqual(embedded.COMMON_DEFS_SCHEMA, JSON.parse(readFs(join(dir, "common-defs.schema.json"), "utf8")));
  assert.deepEqual(embedded.CANONICAL_ACTIONS_SCHEMA, JSON.parse(readFs(join(dir, "canonical-actions.schema.json"), "utf8")));
  assert.deepEqual(embedded.ATIF_RECORD_SCHEMA, JSON.parse(readFs(join(dir, "atif-record.schema.json"), "utf8")));
  const indexSource = readFs(join(HERE, "index.mjs"), "utf8");
  const extensionSource = readFs(join(HERE, "extension-schema.mjs"), "utf8");
  for (const source of [indexSource, extensionSource]) {
    assert.doesNotMatch(source, /node:fs|node:path|node:url|readFileSync|readFile\b|node:fs\/promises/u);
  }
});

test("chronology: encoder keeps ATIF step starts non-decreasing; decoder rejects chronology-inversion", () => {
  assert.deepEqual(validateAtifAuditDocument(CHRONOLOGY_POSITIVE), { ok: true });
  const decoded = decodeAtifAuditDocument(CHRONOLOGY_POSITIVE);
  assert.equal(decoded.ok, true);
  const steps = decoded.document.atif.trajectories[0].steps;
  // out-of-order user step and orphan tool-result keep raw facts in the extension but omit ATIF times
  assert.equal(steps[2].start_time, undefined);
  assert.equal(steps[3].start_time, undefined);
  assert.equal(decoded.document.audit.threads[0].entries.find((e) => e.id === "3").timestamp, 500);
  assert.equal(decoded.document.audit.threads[0].entries.find((e) => e.id === "4").durationMs, 400);
  let previous = -1;
  for (const step of steps) {
    if (step.start_time === undefined) continue;
    const ms = Date.parse(step.start_time);
    assert.ok(ms >= previous, "step start_time must not move backwards");
    previous = ms;
  }
  const negative = validateAtifAuditDocument(CHRONOLOGY_NEGATIVE);
  assert.equal(negative.ok, false);
  assert.ok(negative.findings.some((f) => f.code === "chronology-inversion"));
});

test("system prompt entries expose structural sectionCount only, never sectionKeys strings", () => {
  assert.deepEqual(validateAtifAuditDocument(SYSTEM_SECTION), { ok: true });
  assert.equal(SYSTEM_SECTION.includes("sectionKeys"), false);
  const decoded = decodeAtifAuditDocument(SYSTEM_SECTION);
  assert.equal(decoded.ok, true);
  const system = decoded.document.audit.threads[0].entries.find((e) => e.kind === "pi.system");
  assert.deepEqual(system, {
    id: "0", kind: "pi.system", timestamp: 900, durationMs: null,
    sectionCount: 2, toolsAdded: ["bash"], toolsRemoved: ["oldTool"],
  });
});

test("additive 0.3.0 fields: 0.2.3-shaped documents without new optional fields still validate and decode", () => {
  const records = POSITIVE.trim().split("\n").map((line) => JSON.parse(line));
  const ns = ATIF_AUDIT_EXTENSION_NAMESPACE;
  for (const record of records) {
    if (record.type === "meta") {
      delete record.meta.extensions[ns].paging;
    }
    if (record.type === "trajectory") {
      const ext = record.trajectory.extensions[ns];
      delete ext.thread.ownerConversationId;
      delete ext.inputPhases;
      delete ext.window;
      for (const phase of ext.phases) assert.equal(phase.method, "input-to-first-final-stop-v1");
    }
  }
  const oldShaped = records.map((r) => canonicalJson(r)).join("\n") + "\n";
  assert.deepEqual(validateAtifAuditDocument(oldShaped), { ok: true });
  const decoded = decodeAtifAuditDocument(oldShaped);
  assert.equal(decoded.ok, true);
  assert.equal("paging" in decoded.document.audit, false);
  assert.equal("window" in decoded.document.audit.threads[0], false);
  assert.equal("inputPhases" in decoded.document.audit.threads[0], false);
});
