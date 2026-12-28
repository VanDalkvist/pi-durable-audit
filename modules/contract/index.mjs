import Ajv2020 from "ajv/dist/2020.js";
import { Schema as S } from "effect";
import {
  ATIF_RECORD_SCHEMA,
  CANONICAL_ACTIONS_SCHEMA,
  COMMON_DEFS_SCHEMA,
} from "./atif-schema-embedded.mjs";
import {
  ATIF_AUDIT_EXTENSION_NAMESPACE,
  ATIF_AUDIT_EXTENSION_SCHEMA,
  ATIF_AUDIT_EXTENSION_SCHEMA_ID,
  ATIF_SCHEMA_VERSION,
  DocumentExtensionSchema,
  ThreadExtensionSchema,
  StepExtensionSchema,
} from "./extension-schema.mjs";

export {
  ATIF_AUDIT_EXTENSION_NAMESPACE,
  ATIF_AUDIT_EXTENSION_SCHEMA,
  ATIF_AUDIT_EXTENSION_SCHEMA_ID,
  ATIF_SCHEMA_VERSION,
};

const decodeWithExcessError = (schema, value) =>
  S.decodeUnknownSync(schema, { onExcessProperty: "error" })(value);
const tryDecodeWithExcessError = (schema, value) =>
  S.decodeUnknownResult(schema, { onExcessProperty: "error" })(value);

let validateRecord = null;
function recordValidator() {
  if (validateRecord !== null) return validateRecord;
  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: true });
  ajv.addFormat(
    "date-time",
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u,
  );
  ajv.addSchema(COMMON_DEFS_SCHEMA);
  ajv.addSchema(CANONICAL_ACTIONS_SCHEMA);
  validateRecord = ajv.compile(ATIF_RECORD_SCHEMA);
  return validateRecord;
}

function checkWellFormedString(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) { i += 1; continue; }
      throw new TypeError("canonicalJson: lone surrogate");
    }
    if (code >= 0xdc00 && code <= 0xdfff) throw new TypeError("canonicalJson: lone surrogate");
  }
}

export function canonicalJson(value) {
  const visit = (node) => {
    if (typeof node === "number" && !Number.isFinite(node)) {
      throw new TypeError("canonicalJson: non-finite number");
    }
    if (typeof node === "string") { checkWellFormedString(node); return node; }
    if (Array.isArray(node)) return node.map(visit);
    if (node !== null && typeof node === "object") {
      if (Object.getPrototypeOf(node) !== Object.prototype && Object.getPrototypeOf(node) !== null) {
        throw new TypeError("canonicalJson: non-plain object");
      }
      const out = {};
      for (const key of Object.keys(node).sort()) {
        checkWellFormedString(key);
        if (node[key] !== undefined) out[key] = visit(node[key]);
      }
      return out;
    }
    return node;
  };
  return JSON.stringify(visit(value));
}

function pushFinding(findings, code, line) {
  const finding = line === undefined ? { code } : { code, line };
  findings.push(finding);
}

function parseInput(input) {
  if (Array.isArray(input)) return { records: input, findings: [] };
  if (typeof input !== "string") return { records: [], findings: [{ code: "invalid-json" }] };
  let text = input;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.length === 0) return { records: [], findings: [{ code: "invalid-document-framing", line: 1 }] };
  const rawLines = text.split("\n");
  if (rawLines.at(-1) === "") rawLines.pop();
  const records = [];
  const findings = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i].replace(/\r$/u, "");
    if (raw.length === 0) {
      pushFinding(findings, "invalid-json", i + 1);
      continue;
    }
    try {
      records.push(JSON.parse(raw));
    } catch {
      pushFinding(findings, "invalid-json", i + 1);
    }
  }
  return { records, findings };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const num = (v) => typeof v === "number" && Number.isFinite(v);

function checkInclusiveMetrics(metrics, line, findings) {
  if (!isObj(metrics)) return;
  const check = (m, inputKey, outputKey, cacheReadKey, cacheWriteKey, reasoningKey) => {
    const input = m[inputKey];
    const output = m[outputKey];
    const cacheRead = m[cacheReadKey] ?? 0;
    const cacheWrite = m[cacheWriteKey] ?? 0;
    const reasoning = m[reasoningKey];
    if ((m[cacheReadKey] !== undefined || m[cacheWriteKey] !== undefined) &&
        !(num(input) && input >= cacheRead + cacheWrite)) {
      pushFinding(findings, "non-inclusive-tokens", line);
    }
    if (reasoning !== undefined && !(num(output) && output >= reasoning)) {
      pushFinding(findings, "non-inclusive-tokens", line);
    }
  };
  check(metrics, "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "reasoning_tokens");
  if (Array.isArray(metrics.granular)) {
    for (const g of metrics.granular) {
      if (!isObj(g)) continue;
      check(g, "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "reasoning_tokens");
    }
  }
}

function checkFinalInclusive(finalMetrics, line, findings) {
  if (!isObj(finalMetrics)) return;
  const check = (m, p) => {
    const input = m[p + "input_tokens"];
    const output = m[p + "output_tokens"];
    const cr = m[p + "cache_read_tokens"];
    const cw = m[p + "cache_write_tokens"];
    const rs = m[p + "reasoning_tokens"];
    if ((cr !== undefined || cw !== undefined) && !(num(input) && input >= (cr ?? 0) + (cw ?? 0))) {
      pushFinding(findings, "non-inclusive-tokens", line);
    }
    if (rs !== undefined && !(num(output) && output >= rs)) {
      pushFinding(findings, "non-inclusive-tokens", line);
    }
  };
  check(finalMetrics, "total_");
  if (Array.isArray(finalMetrics.granular)) {
    for (const g of finalMetrics.granular) {
      if (!isObj(g)) continue;
      checkInclusiveMetrics(g, line, findings);
    }
  }
}

function parseTime(value) {
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function chronologyCheck(start, end, line, findings) {
  const s = parseTime(start);
  const e = parseTime(end);
  if (s !== undefined && e !== undefined && s > e) pushFinding(findings, "chronology-inversion", line);
  return s;
}

function semanticValidation(records, findings) {
  const lineOf = (index) => index + 1;
  if (records.length === 0) return;
  const first = records[0];
  if (!isObj(first) || first.type !== "meta") {
    pushFinding(findings, "invalid-meta-header", 1);
  }
  let docType = null;
  const seenSessions = new Set();
  const trajectoryRecords = new Map();
  const trajectoryOrder = [];
  const pureActionContent = (step) => {
    if (!Array.isArray(step.content) || step.content.length === 0) return false;
    return step.content.every((part) => part && part.type === "action" && typeof part.action_id === "string");
  };
  const countedLlmStep = (step) => {
    if (!isObj(step)) return false;
    if (step.metrics !== undefined) return true;
    if (step.source === "agent" && step.stop_reason !== undefined) return true;
    const ext = isObj(step.extensions) ? step.extensions["com.harborframework.v1"] : undefined;
    return isObj(ext) && typeof ext.llm_call_count === "number" && ext.llm_call_count > 0;
  };
  const stepsByTrajectory = new Map();
  const seenActionIds = new Map();
  const seenSessionIds = new Set();
  let sawTrajectory = false;
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const line = lineOf(i);
    if (!isObj(rec)) continue;
    const type = rec.type;
    if (i > 0 && type === "meta") {
      pushFinding(findings, "invalid-meta-header", line);
      continue;
    }
    if (i === 0 && type === "meta" && isObj(rec.meta)) {
      if (typeof rec.meta.schema_version !== "string" || !/^ATIF-v2\.(0|[1-9][0-9]*)$/u.test(rec.meta.schema_version)) {
        pushFinding(findings, "invalid-schema-version", line);
      }
      docType = rec.meta.document_type;
      if (docType !== "trajectories") pushFinding(findings, "invalid-record-type", line);
    }
    if (i > 0) {
      if (type === "event" || !["session", "trajectory", "step", "extension"].includes(type)) {
        pushFinding(findings, "invalid-record-type", line);
      }
    }
    if (type === "session" && typeof rec.session_id === "string") {
      if (trajectoryRecords.size > 0 && trajectoryOrder.some((id) => trajectoryRecords.get(id).sessionId === rec.session_id)) {
        pushFinding(findings, "session-after-trajectory", line);
      }
      if (seenSessionIds.has(rec.session_id)) pushFinding(findings, "duplicate-record-id", line);
      seenSessionIds.add(rec.session_id);
      if (isObj(rec.session)) chronologyCheck(rec.session.start_time, rec.session.end_time, line, findings);
    }
    if (type === "trajectory") {
      sawTrajectory = true;
      const id = rec.trajectory_id;
      if (typeof id === "string") {
        if (trajectoryRecords.has(id)) {
          pushFinding(findings, "duplicate-record-id", line);
        } else {
          const tr = isObj(rec.trajectory) ? rec.trajectory : {};
          chronologyCheck(tr.start_time, tr.end_time, line, findings);
          trajectoryRecords.set(id, {
            line, sessionId: rec.session_id, trajectory: tr,
            declaredStepCount: tr.step_count, declaredFirstStepId: tr.first_step_id,
            parentId: tr.parent_trajectory_id, parentStepsExcluded: tr.parent_steps_excluded === true,
          });
          trajectoryOrder.push(id);
          stepsByTrajectory.set(id, []);
          seenActionIds.set(id, new Set());
        }
      }
      if (rec.session_id !== undefined && !seenSessionIds.has(rec.session_id)) {
        // sessions are optional; record the id so later session records are still ordered
        seenSessionIds.add(rec.session_id);
        seenSessions.add(rec.session_id);
      }
    }
    if (type === "step") {
      const id = rec.trajectory_id;
      const step = isObj(rec.step) ? rec.step : null;
      if (typeof id !== "string" || !trajectoryRecords.has(id)) {
        pushFinding(findings, "step-before-trajectory", line);
      } else if (step !== null) {
        const list = stepsByTrajectory.get(id);
        const expected = list.length === 0
          ? (Number.isInteger(trajectoryRecords.get(id).declaredFirstStepId) ? trajectoryRecords.get(id).declaredFirstStepId : 1)
          : list.at(-1).step_id + 1;
        if (step.step_id !== expected) pushFinding(findings, "non-contiguous-step-id", line);
        list.push(step);
        if (Array.isArray(step.actions)) {
          for (const action of step.actions) {
            if (!isObj(action) || typeof action.action_id !== "string") continue;
            const seen = seenActionIds.get(id);
            if (seen.has(action.action_id)) pushFinding(findings, "duplicate-action-id", line);
            seen.add(action.action_id);
          }
        }
      }
      if (step !== null) {
        chronologyCheck(step.start_time, step.end_time, line, findings);
        checkInclusiveMetrics(step.metrics, line, findings);
        if (Array.isArray(step.actions)) {
          for (const action of step.actions) {
            if (isObj(action)) {
              chronologyCheck(action.start_time, action.end_time, line, findings);
              checkInclusiveMetrics(action.metrics, line, findings);
            }
          }
        }
      }
    }
    if (type === "extension" && isObj(rec.extension)) {
      const ext = rec.extension;
      if (ext.namespace === ATIF_AUDIT_EXTENSION_NAMESPACE) {
        pushFinding(findings, "audit-extension-invalid", line);
      }
    }
  }
  if (!sawTrajectory && docType === "trajectories") {
    // An all-unsupported snapshot may have zero trajectories; extension status decides.
    // Document framing still allows it.
  }
  for (const id of trajectoryOrder) {
    const tr = trajectoryRecords.get(id);
    if (tr.parentStepsExcluded) {
      const parent = tr.parentId;
      const parentRecord = typeof parent === "string" ? trajectoryRecords.get(parent) : undefined;
      if (parentRecord === undefined || parentRecord.line >= tr.line) {
        pushFinding(findings, "missing-delta-parent", tr.line);
      }
    }
    const steps = stepsByTrajectory.get(id);
    let previousStepStart;
    for (const step of steps) {
      const stepStart = parseTime(step.start_time);
      if (stepStart !== undefined) {
        if (previousStepStart !== undefined && stepStart < previousStepStart) {
          pushFinding(findings, "chronology-inversion", tr.line);
        }
        previousStepStart = stepStart;
      }
    }
    if (num(tr.declaredStepCount) && tr.declaredStepCount !== steps.length) {
      pushFinding(findings, "step-count-mismatch", tr.line);
    }
    if (tr.declaredFirstStepId !== undefined && (!num(tr.declaredStepCount) || tr.declaredStepCount === 0)) {
      pushFinding(findings, "step-count-mismatch", tr.line);
    }
    if (steps.length === 0 && tr.declaredStepCount !== undefined && tr.declaredStepCount !== 0) {
      pushFinding(findings, "step-count-mismatch", tr.line);
    }
    checkFinalInclusive(tr.trajectory.final_metrics, tr.line, findings);
    const finalMetrics = tr.trajectory.final_metrics;
    if (isObj(finalMetrics) && finalMetrics.total_cost_usd !== undefined) {
      let incomplete = false;
      const costSources = [];
      for (const step of steps) {
        if (countedLlmStep(step)) {
          if (!isObj(step.metrics) || !num(step.metrics.cost_usd)) incomplete = true;
          else if (typeof step.metrics.cost_source === "string") costSources.push(step.metrics.cost_source);
        }
        if (Array.isArray(step.actions)) {
          for (const action of step.actions) {
            if (!isObj(action) || action.metrics === undefined) continue;
            if (!isObj(action.metrics) || !num(action.metrics.cost_usd)) incomplete = true;
            else if (typeof action.metrics.cost_source === "string") costSources.push(action.metrics.cost_source);
          }
        }
      }
      if (incomplete) pushFinding(findings, "cost-rollup-incomplete", tr.line);
      const uniq = [...new Set(costSources)];
      if (typeof finalMetrics.cost_source === "string") {
        if (uniq.length !== 1 || uniq[0] !== finalMetrics.cost_source) {
          pushFinding(findings, "cost-source-mismatch", tr.line);
        }
      }
    }
    // lineage cycle detection
    const trail = new Set([id]);
    let cursor = tr.parentId;
    while (typeof cursor === "string" && trajectoryRecords.has(cursor)) {
      if (trail.has(cursor)) { pushFinding(findings, "lineage-cycle", tr.line); break; }
      trail.add(cursor);
      cursor = trajectoryRecords.get(cursor).parentId;
    }
  }
}

function validateExtensionPlacement(records, findings) {
  const decodeDocument = (value, line) => {
    const result = tryDecodeWithExcessError(DocumentExtensionSchema, value);
    if (result._tag !== "Success") pushFinding(findings, "audit-extension-invalid", line);
    return result._tag === "Success" ? result.success : null;
  };
  const decodeThread = (value, line) => {
    const result = tryDecodeWithExcessError(ThreadExtensionSchema, value);
    if (result._tag !== "Success") pushFinding(findings, "audit-extension-invalid", line);
    return result._tag === "Success" ? result.success : null;
  };
  const decodeStep = (value, line) => {
    const result = tryDecodeWithExcessError(StepExtensionSchema, value);
    if (result._tag !== "Success") pushFinding(findings, "audit-extension-invalid", line);
    return result._tag === "Success" ? result.success : null;
  };
  let metaExt = null;
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const line = i + 1;
    if (!isObj(rec)) continue;
    if (rec.type === "meta" && isObj(rec.meta) && isObj(rec.meta.extensions)) {
      const raw = rec.meta.extensions[ATIF_AUDIT_EXTENSION_NAMESPACE];
      if (raw !== undefined) metaExt = decodeDocument(raw, line);
    }
    if (rec.type === "trajectory" && isObj(rec.trajectory) && isObj(rec.trajectory.extensions)) {
      const raw = rec.trajectory.extensions[ATIF_AUDIT_EXTENSION_NAMESPACE];
      if (raw !== undefined) {
        const ext = decodeThread(raw, line);
        if (ext !== null && ext.thread.id !== rec.trajectory_id) {
          pushFinding(findings, "audit-extension-mismatch", line);
        }
      }
    }
    if (rec.type === "step" && isObj(rec.step) && isObj(rec.step.extensions)) {
      const raw = rec.step.extensions[ATIF_AUDIT_EXTENSION_NAMESPACE];
      if (raw !== undefined) decodeStep(raw, line);
    }
  }
  if (metaExt === null) pushFinding(findings, "audit-extension-missing", 1);
}

function validateRecordsInternal(records) {
  const findings = [];
  const validate = recordValidator();
  for (let i = 0; i < records.length; i += 1) {
    const ok = validate(records[i]);
    if (!ok) pushFinding(findings, "schema-violation", i + 1);
  }
  semanticValidation(records, findings);
  validateExtensionPlacement(records, findings);
  const unique = new Map();
  for (const f of findings) unique.set(`${f.line ?? 0}:${f.code}`, f);
  return [...unique.values()].sort((a, b) =>
    (a.line ?? 0) - (b.line ?? 0) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0),
  ).slice(0, 200);
}

export function validateAtifAuditDocument(input) {
  const parsed = parseInput(input);
  if (parsed.findings.length > 0) {
    return { ok: false, findings: parsed.findings.slice(0, 200) };
  }
  const findings = validateRecordsInternal(parsed.records);
  return findings.length === 0 ? { ok: true } : { ok: false, findings };
}

export function decodeAtifAuditDocument(input) {
  const parsed = parseInput(input);
  if (parsed.findings.length > 0) {
    return { ok: false, findings: parsed.findings.slice(0, 200) };
  }
  const findings = validateRecordsInternal(parsed.records);
  if (findings.length > 0) return { ok: false, findings };

  const records = parsed.records;
  const meta = records[0].meta;
  const metaExt = decodeWithExcessError(DocumentExtensionSchema, meta.extensions[ATIF_AUDIT_EXTENSION_NAMESPACE]);
  const trajectoriesById = new Map();
  const trajectoryOrder = [];
  const stepsByTrajectory = new Map();
  for (const rec of records) {
    if (rec.type === "trajectory") {
      const id = rec.trajectory_id;
      trajectoryOrder.push(id);
      stepsByTrajectory.set(id, []);
      trajectoriesById.set(id, {
        trajectoryId: id,
        ...(rec.session_id === undefined ? {} : { sessionId: rec.session_id }),
        trajectory: rec.trajectory,
      });
    } else if (rec.type === "step") {
      stepsByTrajectory.get(rec.trajectory_id).push(rec.step);
    }
  }
  const trajectories = trajectoryOrder.map((id) => {
    const entry = trajectoriesById.get(id);
    return { ...entry, steps: stepsByTrajectory.get(id) };
  });
  const threads = [];
  for (const rec of records) {
    if (rec.type !== "trajectory") continue;
    const ext = decodeWithExcessError(
      ThreadExtensionSchema,
      rec.trajectory.extensions[ATIF_AUDIT_EXTENSION_NAMESPACE],
    );
    threads.push({
      id: ext.thread.id,
      role: ext.thread.role,
      parentId: ext.thread.parentId,
      ownerConversationId: ext.thread.ownerConversationId ?? null,
      present: ext.thread.present,
      completeness: ext.thread.completeness,
      truncation: ext.truncation,
      ...(ext.window === undefined ? {} : { window: ext.window }),
      phases: ext.phases,
      ...(ext.inputPhases === undefined ? {} : { inputPhases: ext.inputPhases }),
      metrics: ext.metrics,
      entries: ext.entries,
      tasks: ext.tasks,
      ledger: ext.ledger,
    });
  }
  return {
    ok: true,
    document: {
      atif: {
        schemaVersion: meta.schema_version,
        documentType: meta.document_type,
        trajectories,
      },
      audit: {
        formatVersion: metaExt.formatVersion,
        status: metaExt.status,
        issues: metaExt.issues,
        source: metaExt.source,
        bounds: metaExt.bounds,
        metrics: metaExt.metrics,
        ...(metaExt.paging === undefined ? {} : { paging: metaExt.paging }),
        threads,
      },
    },
  };
}
