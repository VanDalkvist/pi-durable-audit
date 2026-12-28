import {
  ATIF_AUDIT_EXTENSION_NAMESPACE,
  ATIF_SCHEMA_VERSION,
  MAX_BOUNDS,
} from "./extension-schema.mjs";
import { canonicalJson } from "./index.mjs";

const STOP_REASON_MAP = Object.freeze({
  stop: "completed",
  toolUse: "tools",
  error: "errored",
  length: "max_tokens",
  aborted: "cancelled",
  deferred: "deferred",
});
const METADATA_ONLY_REDACTION = Object.freeze({
  redactions: [{ strategy: "omitted", reason: "policy", code: "METADATA_ONLY_ALLOWLIST" }],
});
const finite = (v) => typeof v === "number" && Number.isFinite(v);
const MAX_RFC3339_MS = 253402300799999;
const iso = (ms) => (finite(ms) && ms >= 0 && ms <= MAX_RFC3339_MS ? new Date(ms).toISOString() : undefined);

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = sortKeysDeep(value[key]);
    }
    return out;
  }
  return value;
}

function usageClass(entry) {
  if (entry.kind !== "pi.assistant") return null;
  const u = entry.usage;
  if (u === null || u === undefined) return "missing";
  const fields = ["input", "output", "cacheRead", "cacheWrite", "reasoning", "totalTokens", "costTotal"];
  const hasNumeric = fields.some((k) => finite(u[k]));
  if (!hasNumeric) return "missing";
  const zero = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"].every((k) => u[k] === 0);
  const reasoningAbsent = u.reasoning === null || u.reasoning === 0;
  const isError = entry.error === true || entry.stopReason === "error";
  if (isError && zero && reasoningAbsent) return "placeholder";
  return "present";
}

function atifStepMetrics(entry) {
  const cls = usageClass(entry);
  if (cls === "placeholder") return undefined;
  const metrics = {};
  if (finite(entry.durationMs)) metrics.duration_ms = entry.durationMs;
  const u = entry.usage;
  if (cls === "present" && u !== null && u !== undefined) {
    if (finite(u.input) && finite(u.cacheRead) && finite(u.cacheWrite)) {
      metrics.input_tokens = u.input + u.cacheRead + u.cacheWrite;
      metrics.cache_read_tokens = u.cacheRead;
      metrics.cache_write_tokens = u.cacheWrite;
    }
    if (finite(u.output)) metrics.output_tokens = u.output;
    if (finite(u.reasoning) && finite(u.output) && u.output >= u.reasoning) {
      metrics.reasoning_tokens = u.reasoning;
    }
    if (finite(u.costTotal)) {
      metrics.cost_usd = u.costTotal;
      if (u.totalFromProvider === true) metrics.cost_source = "reported";
      else if (u.totalFromProvider === false) metrics.cost_source = "estimated";
    }
  }
  return Object.keys(metrics).length === 0 ? undefined : metrics;
}

function convertEntryToStep(entry, toolResultsById, usedResults, actionIds, phaseId) {
  const kind = entry.kind;
  let source = "system";
  if (kind === "pi.user" || kind === "pi.harness.input") source = "user";
  else if (kind === "pi.assistant") source = "agent";
  const step = { source };
  if (finite(entry.timestamp)) {
    step.start_time = iso(entry.timestamp);
    if (kind === "pi.assistant") {
      if (finite(entry.durationMs)) step.end_time = iso(entry.timestamp + entry.durationMs);
    } else if (kind === "pi.tool-result" && finite(entry.durationMs)) {
      // Orphan tool results are emitted as point-time system steps; the raw result interval
      // (timestamp-durationMs..timestamp) stays in extension EntryFacts so step start_time
      // never moves backwards within a trajectory.
      step.start_time = iso(entry.timestamp);
      step.end_time = iso(entry.timestamp);
    } else {
      step.end_time = step.start_time;
    }
  }
  if (kind !== "unknown") step.modified_fields = { content: METADATA_ONLY_REDACTION };
  if (kind === "pi.assistant") {
    const mapped = STOP_REASON_MAP[entry.stopReason];
    if (mapped !== undefined) step.stop_reason = mapped;
    const metrics = atifStepMetrics(entry);
    if (metrics !== undefined) step.metrics = metrics;
    const actions = [];
    for (const call of Array.isArray(entry.toolCalls) ? entry.toolCalls : []) {
      let actionId = call.id;
      if (actionIds.has(actionId)) {
        let n = 2;
        while (actionIds.has(`${call.id}#${n}`)) n += 1;
        actionId = `${call.id}#${n}`;
      }
      actionIds.add(actionId);
      const action = {
        action_id: actionId,
        type: "tool",
        name: call.name,
        modified_fields: { arguments: METADATA_ONLY_REDACTION },
        extensions: {
          [ATIF_AUDIT_EXTENSION_NAMESPACE]: { entryId: entry.id, kind, phaseId },
        },
      };
      const result = toolResultsById.get(call.id);
      if (result !== undefined && !usedResults.has(result.entry.id)) {
        usedResults.add(result.entry.id);
        action.modified_fields.output = METADATA_ONLY_REDACTION;
        if (result.entry.isError === true) action.errored = true;
        else if (result.entry.isError === false) action.errored = false;
        if (finite(result.entry.timestamp)) {
          action.end_time = iso(result.entry.timestamp);
          if (finite(result.entry.durationMs)) {
            action.start_time = iso(result.entry.timestamp - result.entry.durationMs);
          }
        }
      }
      actions.push(action);
    }
    if (actions.length > 0) step.actions = actions;
  } else if (kind === "pi.compaction") {
    const compaction = {};
    if (entry.reason === "manual") compaction.trigger = "manual";
    else if (entry.reason === "threshold" || entry.reason === "overflow") compaction.trigger = "limit";
    step.compaction = compaction;
  }
  step.extensions = {
    [ATIF_AUDIT_EXTENSION_NAMESPACE]: { entryId: entry.id, kind, phaseId },
  };
  return step;
}

function computeAtifFinalMetrics(steps, startMs, endMs) {
  if (steps.length === 0) return undefined;
  const counted = steps.filter((step) =>
    step.metrics !== undefined || (step.source === "agent" && step.stop_reason !== undefined),
  );
  const final = { total_steps: steps.length, total_llm_calls: counted.length };
  const tokenFields = [
    ["input_tokens", "total_input_tokens"],
    ["output_tokens", "total_output_tokens"],
    ["cache_read_tokens", "total_cache_read_tokens"],
    ["cache_write_tokens", "total_cache_write_tokens"],
    ["reasoning_tokens", "total_reasoning_tokens"],
  ];
  if (counted.length > 0) {
    for (const [from, to] of tokenFields) {
      if (counted.every((step) => finite(step.metrics?.[from]))) {
        final[to] = counted.reduce((sum, step) => sum + step.metrics[from], 0);
      }
    }
    const actionMetrics = steps.flatMap((step) =>
      Array.isArray(step.actions) ? step.actions.filter((a) => a.metrics !== undefined).map((a) => a.metrics) : [],
    );
    if (counted.every((step) => finite(step.metrics?.cost_usd)) &&
        actionMetrics.every((m) => finite(m.cost_usd))) {
      final.total_cost_usd = counted.reduce((sum, step) => sum + step.metrics.cost_usd, 0) +
        actionMetrics.reduce((sum, m) => sum + m.cost_usd, 0);
      const sources = new Set();
      for (const m of [...counted.map((step) => step.metrics), ...actionMetrics]) {
        if (typeof m.cost_source === "string") sources.add(m.cost_source);
      }
      if (sources.size === 1) final.cost_source = [...sources][0];
    }
  }
  if (finite(startMs) && finite(endMs)) final.total_duration_ms = endMs - startMs;
  return final;
}

/**
 * Encode normalized metadata + deterministic audit facts as a metadata-only ATIF v2.0
 * "trajectories" NDJSON document. Pure and deterministic; no clock/random/IO.
 */
export function encodeAuditAtif(input, facts) {
  // A merged paging chain may legitimately exceed the per-thread ATIF extension caps for
  // metrics/reference comparison; the paged chain is the ATIF transfer. Never emit an
  // extension document that our own schema/decoder would reject.
  for (const thread of input.threads ?? []) {
    if (
      (thread.entries?.length ?? 0) > MAX_BOUNDS.maxEntriesPerThread ||
      (thread.tasks?.length ?? 0) > MAX_BOUNDS.maxTasksPerThread
    ) {
      const error = new Error("ATIF_EXTENSION_LIMIT_EXCEEDED");
      error.code = "ATIF_EXTENSION_LIMIT_EXCEEDED";
      throw error;
    }
  }
  const factsByThread = new Map(facts.threads.map((t) => [t.id, t]));
  const metrics = Array.isArray(facts.metrics) ? facts.metrics : [];
  const totalMetrics = metrics.filter((cell) => cell.scope?.type === "total");
  const documentExtension = sortKeysDeep({
    formatVersion: 1,
    status: facts.status,
    issues: facts.issues,
    source: input.source,
    bounds: facts.bounds,
    metrics: totalMetrics,
    ...(input.paging === undefined ? {} : { paging: input.paging }),
  });
  const records = [{
    type: "meta",
    meta: {
      schema_version: ATIF_SCHEMA_VERSION,
      document_type: "trajectories",
      extensions: { [ATIF_AUDIT_EXTENSION_NAMESPACE]: documentExtension },
    },
  }];
  const threads = [...input.threads].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const thread of threads) {
    const threadFacts = factsByThread.get(thread.id) ?? { id: thread.id, phases: [] };
    const phases = Array.isArray(threadFacts.phases) ? threadFacts.phases : [];
    const entryIds = thread.entries.map((e) => e.id);
    const indexOfEntry = new Map(entryIds.map((id, i) => [id, i]));
    const hasHarnessInput = thread.entries.some((e) => e.kind === "pi.harness.input");
    const markerEntryIndexes = [];
    for (let i = 0; i < thread.entries.length; i += 1) {
      const kind = thread.entries[i].kind;
      if (hasHarnessInput ? kind === "pi.harness.input" : kind === "pi.user") markerEntryIndexes.push(i);
    }
    const markerIndexByEntryIndex = new Map(markerEntryIndexes.map((entryIndex, mIndex) => [entryIndex, mIndex]));
    const phaseByEntryIndex = new Array(thread.entries.length).fill(null);
    phases.forEach((phase) => {
      const start = indexOfEntry.get(phase.startEntryId);
      if (start === undefined) return;
      let end;
      if (phase.endEntryId !== null && phase.endEntryId !== undefined) {
        end = indexOfEntry.get(phase.endEntryId);
        if (end === undefined) end = start;
      } else {
        const markerIndex = markerIndexByEntryIndex.get(start);
        const nextMarkerEntry = markerIndex === undefined ? undefined : markerEntryIndexes[markerIndex + 1];
        end = nextMarkerEntry === undefined ? thread.entries.length - 1 : nextMarkerEntry - 1;
      }
      for (let i = start; i <= end; i += 1) phaseByEntryIndex[i] = phase.id;
    });
    const assistantCallIds = new Set();
    for (const entry of thread.entries) {
      if (entry.kind === "pi.assistant" && Array.isArray(entry.toolCalls)) {
        for (const call of entry.toolCalls) assistantCallIds.add(call.id);
      }
    }
    const toolResultsById = new Map();
    for (const entry of thread.entries) {
      if (entry.kind === "pi.tool-result" && typeof entry.toolCallId === "string" &&
          assistantCallIds.has(entry.toolCallId) && !toolResultsById.has(entry.toolCallId)) {
        toolResultsById.set(entry.toolCallId, { entry });
      }
    }
    const usedResults = new Set();
    const actionIds = new Set();
    const steps = [];
    let previousStepStartMs;
    for (let i = 0; i < thread.entries.length; i += 1) {
      const entry = thread.entries[i];
      if (entry.kind === "pi.tool-result" && toolResultsById.get(entry.toolCallId)?.entry.id === entry.id) {
        continue;
      }
      const step = convertEntryToStep(entry, toolResultsById, usedResults, actionIds, phaseByEntryIndex[i]);
      // Keep ATIF step start_time non-decreasing for strict chronology validation. If the stored
      // entry timestamp is earlier than the previous emitted step, omit ATIF times for this step
      // (raw timestamps stay in the extension entries); never invent or clamp times.
      const startMs = step.start_time === undefined ? undefined : Date.parse(step.start_time);
      if (startMs !== undefined && Number.isFinite(startMs)) {
        if (previousStepStartMs !== undefined && startMs < previousStepStartMs) {
          delete step.start_time;
          delete step.end_time;
        } else {
          previousStepStartMs = startMs;
          const endMs = step.end_time === undefined ? undefined : Date.parse(step.end_time);
          if (endMs !== undefined && Number.isFinite(endMs) && endMs < startMs) delete step.end_time;
        }
      }
      if (Array.isArray(step.actions)) {
        for (const action of step.actions) {
          if (action.start_time === undefined || action.end_time === undefined) continue;
          const aStart = Date.parse(action.start_time);
          const aEnd = Date.parse(action.end_time);
          if (Number.isFinite(aStart) && Number.isFinite(aEnd) && aStart > aEnd) delete action.start_time;
        }
      }
      steps.push(step);
    }
    steps.forEach((step, index) => { step.step_id = index + 1; });
    let startMs;
    let endMs;
    for (const step of steps) {
      const s = step.start_time === undefined ? undefined : Date.parse(step.start_time);
      const e = Date.parse(step.end_time ?? step.start_time ?? "");
      if (finite(s) && (startMs === undefined || s < startMs)) startMs = s;
      if (finite(e) && (endMs === undefined || e > endMs)) endMs = e;
    }
    const trajectory = {
      step_count: steps.length,
      agent: { name: "unknown" },
      extensions: {
        [ATIF_AUDIT_EXTENSION_NAMESPACE]: sortKeysDeep({
          thread: {
            id: thread.id,
            role: thread.role,
            parentId: thread.parentId,
            ownerConversationId: thread.ownerConversationId ?? null,
            present: thread.present,
            completeness: thread.completeness,
          },
          truncation: thread.truncation ?? {
            entries: false, entriesFields: false, unknownKind: false, tasks: false, ledger: false,
          },
          ...(thread.window === undefined ? {} : { window: thread.window }),
          phases,
          ...(Array.isArray(threadFacts.inputPhases) ? { inputPhases: threadFacts.inputPhases } : {}),
          metrics: metrics.filter((cell) => cell.scope?.threadId === thread.id),
          entries: thread.entries,
          tasks: thread.tasks,
          ledger: thread.ledger,
        }),
      },
    };
    if (steps.length > 0) trajectory.first_step_id = 1;
    if (startMs !== undefined) trajectory.start_time = iso(startMs);
    if (endMs !== undefined) trajectory.end_time = iso(endMs);
    if (thread.parentId !== null && thread.parentId !== undefined) {
      trajectory.parent_trajectory_id = thread.parentId;
      trajectory.parent_reason = "fork";
    }
    const finalMetrics = computeAtifFinalMetrics(steps, startMs, endMs);
    if (finalMetrics !== undefined) trajectory.final_metrics = finalMetrics;
    const trajectoryRecord = sortKeysDeep({
      type: "trajectory",
      trajectory_id: thread.id,
      trajectory,
    });
    records.push(trajectoryRecord);
    for (const step of steps) {
      records.push(sortKeysDeep({ type: "step", trajectory_id: thread.id, step }));
    }
  }
  return records.map((record) => canonicalJson(record)).join("\n") + "\n";
}
