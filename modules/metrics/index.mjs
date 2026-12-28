// Deterministic, metadata-only session analytics for pi-durable-audit.
//
// Input: NormalizedAuditInput (the frozen internal reader -> metrics form).
// Output: neutral AuditFacts consumed by the lead-owned ATIF v2.0 adapter.
// Pure synchronous function: no IO, clock, randomness, environment or Pi imports.
// It never decodes Pi data, never validates the public document and never
// serializes a second portable format.

import { NESTED_METHODS, summarizeNested } from "./nested.mjs";
import {
  MAX_PHASES_PER_THREAD,
  PHASE_METHOD_LEGACY,
  PHASE_METHOD_TASK,
  buildPhases,
} from "./phases.mjs";

export {
  MAX_PHASES_PER_THREAD,
  PHASE_METHOD,
  PHASE_METHOD_LEGACY,
  PHASE_METHOD_TASK,
  PHASE_OPENING_UNKNOWN,
} from "./phases.mjs";

export const METRIC_METHODS = Object.freeze({
  entriesTotal: "count-entries-v1",
  entriesKind: "count-entries-by-kind-v1",
  toolCalls: "count-tool-calls-v1",
  toolResults: "count-tool-results-v1",
  toolPairs: "join-by-tool-call-id-v1",
  toolResultErrors: "count-errored-results-v1",
  toolResultErrorsUnknown: "count-unknown-error-results-v1",
  nestedCalls: NESTED_METHODS.callCount,
  nestedIncomplete: NESTED_METHODS.incompleteCount,
  usagePresent: "classify-assistant-usage-v1",
  usagePlaceholder: "error-placeholder-rule-v1",
  tokens: "sum-stored-usage-v1",
  tokensFormula: "check-total-equals-input-output-cache-v1",
  costTotal: "sum-stored-cost-v1",
  costCounts: "classify-cost-provenance-v1",
  costProvenance: "catalog-is-not-payment-v1",
  costPayment: "payment-not-derived-from-catalog-v1",
  tasksTotal: "count-tasks-v1",
  tasksByStatus: "count-tasks-by-status-v1",
  taskAbort: "count-task-abort-requested-v1",
  taskBackground: "count-task-background-v1",
  ledgerPresent: "ledger-presence-v1",
  ledgerCounts: "count-ledger-usages-v1",
  ledgerTotals: "sum-ledger-separate-v1",
  timeWall: "wall-max-end-minus-min-start-v1",
  timeActive: "union-assistant-tool-result-intervals-v1",
  timeWait: "wall-minus-active-v1",
});

const ENTRY_KINDS = Object.freeze([
  ["pi.user", "entries.user"],
  ["pi.assistant", "entries.assistant"],
  ["pi.tool-result", "entries.toolResult"],
  ["pi.system", "entries.system"],
  ["pi.compaction", "entries.compaction"],
  ["pi.reset", "entries.reset"],
  ["pi.harness.input", "entries.harnessInput"],
  ["unknown", "entries.unknown"],
]);

const TOKEN_FIELDS = Object.freeze([
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "reasoning",
  "totalTokens",
]);

const NUMERIC_USAGE_FIELDS = Object.freeze([
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "reasoning",
  "totalTokens",
  "costTotal",
]);

const ZERO_PLACEHOLDER_FIELDS = Object.freeze([
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "totalTokens",
]);

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeCompleteness(value) {
  return value === "complete" || value === "partial" ? value : "unknown";
}

function normalizeTruncation(thread) {
  const raw = thread && typeof thread === "object" ? thread.truncation : undefined;
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  return {
    entries: raw.entries === true,
    entriesFields: raw.entriesFields === true,
    unknownKind: raw.unknownKind === true,
    tasks: raw.tasks === true,
    ledger: raw.ledger === true,
  };
}

function domainsForThread(thread, effectiveCompleteness) {
  if (effectiveCompleteness === "unknown") {
    return { entries: "unknown", tasks: "unknown", ledger: "unknown" };
  }
  const truncation = normalizeTruncation(thread);
  if (truncation === null) {
    return { entries: effectiveCompleteness, tasks: effectiveCompleteness, ledger: effectiveCompleteness };
  }
  return {
    entries:
      truncation.entries || truncation.entriesFields || truncation.unknownKind
        ? "partial"
        : "complete",
    tasks: truncation.tasks ? "partial" : "complete",
    ledger: truncation.ledger ? "partial" : "complete",
  };
}

function aggregateDomain(domains) {
  if (domains.length === 0) return "unknown";
  if (domains.every((value) => value === "complete")) return "complete";
  if (domains.every((value) => value === "unknown")) return "unknown";
  return "partial";
}

function baseState(completeness) {
  if (completeness === "complete") return "observed";
  if (completeness === "partial") return "partial";
  return "unknown";
}

function scopeMeta(scope) {
  if (scope.type === "thread") {
    return {
      prefix: `thread:${scope.threadId}`,
      sourceId: scope.threadId,
      threadId: scope.threadId,
      phaseId: null,
    };
  }
  if (scope.type === "phase") {
    return {
      prefix: `phase:${scope.threadId}:${scope.phaseId}`,
      sourceId: `${scope.threadId}/${scope.phaseId}`,
      threadId: scope.threadId,
      phaseId: scope.phaseId,
    };
  }
  return {
    prefix: "total",
    sourceId: "total",
    threadId: null,
    phaseId: null,
  };
}

function makeFact(scope, metric, spec) {
  const meta = scopeMeta(scope);
  const terminal =
    spec.state === "unknown" ||
    spec.state === "not-applicable" ||
    spec.state === "unsupported" ||
    spec.state === "not-observed";
  const value = terminal
    ? null
    : spec.value === undefined
      ? null
      : spec.value;
  return {
    id: `${meta.prefix}:${metric}`,
    scope,
    metric,
    state: spec.state,
    basis: spec.basis,
    value,
    coverage: spec.coverage ?? null,
    address: {
      sourceKind: "audit-document",
      sourceId: meta.sourceId,
      threadId: meta.threadId,
      phaseId: meta.phaseId,
      entryId: spec.entryId ?? null,
      field: spec.field,
    },
    method: spec.method,
  };
}

function countFact(scope, metric, count, completeness, field, method, basis = "exact") {
  const state = baseState(completeness);
  return makeFact(scope, metric, {
    state,
    basis,
    value: state === "unknown" ? null : count,
    coverage:
      completeness === "complete"
        ? { observed: count, total: count }
        : { observed: count, total: null },
    field,
    method,
  });
}

function classCountFact(
  scope,
  metric,
  count,
  denominator,
  completeness,
  field,
  method,
  basis = "exact",
) {
  const state = baseState(completeness);
  return makeFact(scope, metric, {
    state,
    basis,
    value: state === "unknown" ? null : count,
    coverage:
      completeness === "complete"
        ? { observed: count, total: denominator }
        : { observed: count, total: null },
    field,
    method,
  });
}

function sortedCounts(values) {
  const keys = [...values.keys()].sort(compareText);
  const out = {};
  for (const key of keys) out[key] = values.get(key);
  return out;
}

function usageClass(entry) {
  if (entry.kind !== "pi.assistant") return null;
  const usage = entry.usage;
  if (usage === null || usage === undefined || typeof usage !== "object") return "missing";
  const hasNumeric = NUMERIC_USAGE_FIELDS.some((key) => isFiniteNumber(usage[key]));
  if (!hasNumeric) return "missing";
  const zero = ZERO_PLACEHOLDER_FIELDS.every((key) => usage[key] === 0);
  const reasoningAbsent =
    usage.reasoning === null || usage.reasoning === undefined || usage.reasoning === 0;
  const isError = entry.error === true || entry.stopReason === "error";
  if (isError && zero && reasoningAbsent) return "placeholder";
  return "present";
}

function sumFinite(values) {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

function unionLength(intervals) {
  if (intervals.length === 0) return 0;
  const sorted = intervals.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let curStart = sorted[0][0];
  let curEnd = sorted[0][1];
  let total = 0;
  for (let index = 1; index < sorted.length; index += 1) {
    const [start, end] = sorted[index];
    if (start <= curEnd) {
      if (end > curEnd) curEnd = end;
    } else {
      total += curEnd - curStart;
      curStart = start;
      curEnd = end;
    }
  }
  total += curEnd - curStart;
  return total;
}

function entryInterval(entry) {
  if (entry.kind === "pi.system") return { eligible: false, interval: null };
  if (!isFiniteNumber(entry.timestamp)) return { eligible: true, interval: null };
  if (entry.kind === "pi.assistant") {
    return {
      eligible: true,
      interval: isFiniteNumber(entry.durationMs)
        ? [entry.timestamp, entry.timestamp + entry.durationMs]
        : null,
    };
  }
  if (entry.kind === "pi.tool-result") {
    return {
      eligible: true,
      interval: isFiniteNumber(entry.durationMs)
        ? [entry.timestamp - entry.durationMs, entry.timestamp]
        : null,
    };
  }
  return { eligible: true, interval: [entry.timestamp, entry.timestamp] };
}

function timestampsOrdered(entries) {
  let previous = null;
  for (const entry of entries) {
    if (isFiniteNumber(entry.timestamp)) {
      if (previous !== null && entry.timestamp < previous) return false;
      previous = entry.timestamp;
    }
  }
  return true;
}

function timeFactBase(scope, metric, eligible, completeness, ordered, field, method) {
  const observed = eligible.filter((item) => item.interval !== null).length;
  const totalEligible = eligible.length;
  if (completeness === "unknown") {
    return {
      fact: makeFact(scope, metric, {
        state: "unknown",
        basis: "derived",
        value: null,
        coverage: { observed, total: null },
        field,
        method,
      }),
    };
  }
  if (totalEligible === 0) {
    return {
      fact: makeFact(scope, metric, {
        state: "not-applicable",
        basis: "derived",
        value: null,
        coverage: { observed: 0, total: 0 },
        field,
        method,
      }),
    };
  }
  const total = completeness === "complete" ? totalEligible : null;
  if (observed < totalEligible || !ordered) {
    return {
      fact: makeFact(scope, metric, {
        state: "partial",
        basis: "derived",
        value: null,
        coverage: { observed, total },
        field,
        method,
      }),
    };
  }
  return {
    state: completeness === "complete" ? "observed" : "partial",
    coverage: { observed, total },
  };
}

function computeTimeFacts(scope, completeness, entries, options = {}) {
  const singleTimeline = options.singleTimeline !== false;
  const ordered = singleTimeline ? timestampsOrdered(entries) : true;
  const all = entries.map((entry) => ({ entry, ...entryInterval(entry) }));
  const wallEligible = all.filter((item) => item.eligible);
  const activeEligible = wallEligible.filter(
    (item) => item.entry.kind === "pi.assistant" || item.entry.kind === "pi.tool-result",
  );

  const wallField = "entries[].timestamp.durationMs";
  const activeField = "entries[].timestamp.durationMs";
  const waitField = "entries[].timestamp.durationMs";

  const facts = [];
  const wallBase = timeFactBase(
    scope,
    "time.wallMs",
    wallEligible,
    completeness,
    ordered,
    wallField,
    METRIC_METHODS.timeWall,
  );
  let wall;
  if (wallBase.fact !== undefined) {
    wall = wallBase.fact;
  } else {
    const intervals = wallEligible.map((item) => item.interval);
    let min = Infinity;
    let max = -Infinity;
    for (const [start, end] of intervals) {
      if (start < min) min = start;
      if (end > max) max = end;
    }
    wall = makeFact(scope, "time.wallMs", {
      state: wallBase.state,
      basis: "derived",
      value: max - min,
      coverage: wallBase.coverage,
      field: wallField,
      method: METRIC_METHODS.timeWall,
    });
  }
  facts.push(wall);

  const activeBase = timeFactBase(
    scope,
    "time.activeMs",
    activeEligible,
    completeness,
    ordered,
    activeField,
    METRIC_METHODS.timeActive,
  );
  let active;
  if (activeBase.fact !== undefined) {
    active = activeBase.fact;
  } else {
    const intervals = activeEligible.map((item) => item.interval);
    active = makeFact(scope, "time.activeMs", {
      state: activeBase.state,
      basis: "derived",
      value: unionLength(intervals),
      coverage: activeBase.coverage,
      field: activeField,
      method: METRIC_METHODS.timeActive,
    });
  }
  facts.push(active);

  let wait;
  if (wall.state === "not-applicable" || active.state === "not-applicable") {
    wait = makeFact(scope, "time.waitMs", {
      state: "not-applicable",
      basis: "derived",
      value: null,
      coverage:
        wall.state === "not-applicable"
          ? wall.coverage
          : { observed: 0, total: completeness === "complete" ? 0 : null },
      field: waitField,
      method: METRIC_METHODS.timeWait,
    });
  } else if (wall.state === "unknown" || active.state === "unknown" || completeness === "unknown") {
    wait = makeFact(scope, "time.waitMs", {
      state: "unknown",
      basis: "derived",
      value: null,
      coverage: wall.coverage ?? { observed: 0, total: null },
      field: waitField,
      method: METRIC_METHODS.timeWait,
    });
  } else if (wall.value !== null && active.value !== null) {
    const partial =
      wall.state === "partial" || active.state === "partial" || completeness === "partial";
    wait = makeFact(scope, "time.waitMs", {
      state: partial ? "partial" : "observed",
      basis: "derived",
      value: wall.value - active.value,
      coverage: wall.coverage,
      field: waitField,
      method: METRIC_METHODS.timeWait,
    });
  } else {
    wait = makeFact(scope, "time.waitMs", {
      state: "partial",
      basis: "derived",
      value: null,
      coverage: wall.coverage,
      field: waitField,
      method: METRIC_METHODS.timeWait,
    });
  }
  facts.push(wait);
  return facts;
}

const NESTED_EXTRA_METHODS = Object.freeze({
  presence: "count-nested-presence-v1",
  explicitEmptyCount: "count-nested-explicit-empty-v1",
  okCount: "sum-nested-ok-v1",
  errorCount: "sum-nested-error-v1",
  incompleteCallCount: "sum-nested-incomplete-call-v1",
  unknownStatusCount: "sum-nested-unknown-status-v1",
  unknownCompletenessCount: "count-nested-unknown-completeness-v1",
  ambiguousCount: "count-nested-ambiguous-v1",
  malformedCount: "count-nested-malformed-v1",
});

function finiteOrZero(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function appendNestedFacts(facts, scope, completeness, toolResults) {
  const summary = summarizeNested(toolResults) ?? {};
  const integerOr = (value, fallback) =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : fallback;
  const entryCount = integerOr(summary.entryCount, toolResults.length);
  const presentCount = integerOr(summary.presentCount, 0);
  const absentCount = integerOr(summary.absentCount, Math.max(0, entryCount - presentCount));
  const finiteCount = integerOr(summary.finiteCount, 0);
  const completeTrueCount = integerOr(summary.completeTrueCount, 0);
  const incompleteCount = integerOr(summary.incompleteCount, 0);
  const unknownCompletenessCount = integerOr(summary.unknownCompletenessCount, 0);
  const invalidCountCount = integerOr(summary.invalidCountCount, 0);
  const completeKnownCount = Math.min(presentCount, completeTrueCount + incompleteCount);

  const presenceFact = (metric, count) => {
    if (completeness === "unknown") {
      return makeFact(scope, metric, {
        state: "unknown",
        basis: "exact",
        value: null,
        coverage: null,
        field: "entries[].nested",
        method: NESTED_EXTRA_METHODS.presence,
      });
    }
    const state = completeness === "partial" ? "partial" : "observed";
    return makeFact(scope, metric, {
      state,
      basis: "exact",
      value: count,
      coverage:
        completeness === "complete"
          ? { observed: count, total: count }
          : { observed: count, total: null },
      field: "entries[].nested",
      method: NESTED_EXTRA_METHODS.presence,
    });
  };
  facts.push(presenceFact("nested.presentCount", presentCount));
  facts.push(presenceFact("nested.absentCount", absentCount));

  const valueSpecs = [
    {
      metric: "nested.callCount",
      value: finiteOrZero(summary.callCount),
      field: "entries[].nested.count",
      method: NESTED_METHODS.callCount,
      observed: finiteCount,
    },
    {
      metric: "nested.incompleteCount",
      value: incompleteCount,
      field: "entries[].nested.complete",
      method: NESTED_METHODS.incompleteCount,
      observed: completeKnownCount,
    },
    {
      metric: "nested.explicitEmptyCount",
      value: integerOr(summary.explicitEmptyCount, 0),
      field: "entries[].nested.count",
      method: NESTED_EXTRA_METHODS.explicitEmptyCount,
      observed: finiteCount,
    },
    {
      metric: "nested.okCount",
      value: finiteOrZero(summary.okCount),
      field: "entries[].nested.okCount",
      method: NESTED_EXTRA_METHODS.okCount,
      observed: presentCount,
    },
    {
      metric: "nested.errorCount",
      value: finiteOrZero(summary.errorCount),
      field: "entries[].nested.errorCount",
      method: NESTED_EXTRA_METHODS.errorCount,
      observed: presentCount,
    },
    {
      metric: "nested.incompleteCallCount",
      value: finiteOrZero(summary.incompleteCallCount),
      field: "entries[].nested.incompleteCallCount",
      method: NESTED_EXTRA_METHODS.incompleteCallCount,
      observed: presentCount,
    },
    {
      metric: "nested.unknownStatusCount",
      value: finiteOrZero(summary.unknownStatusCount),
      field: "entries[].nested.unknownStatusCount",
      method: NESTED_EXTRA_METHODS.unknownStatusCount,
      observed: presentCount,
    },
    {
      metric: "nested.unknownCompletenessCount",
      value: unknownCompletenessCount,
      field: "entries[].nested.complete",
      method: NESTED_EXTRA_METHODS.unknownCompletenessCount,
      observed: presentCount,
    },
    {
      metric: "nested.ambiguousCount",
      value: integerOr(summary.ambiguousCount, 0),
      field: "entries[].nested.ambiguous",
      method: NESTED_EXTRA_METHODS.ambiguousCount,
      observed: presentCount,
    },
    {
      metric: "nested.malformedCount",
      value: integerOr(summary.malformedCount, 0),
      field: "entries[].nested.malformed",
      method: NESTED_EXTRA_METHODS.malformedCount,
      observed: presentCount,
    },
  ];

  for (const spec of valueSpecs) {
    let state;
    let value = null;
    let coverage;
    if (completeness === "unknown") {
      state = "unknown";
      coverage = null;
    } else if (entryCount === 0) {
      state = "not-applicable";
      coverage = { observed: 0, total: 0 };
    } else if (presentCount === 0) {
      state = "not-observed";
      coverage = { observed: 0, total: null };
    } else {
      const partial =
        completeness === "partial" || unknownCompletenessCount > 0 || invalidCountCount > 0;
      state = partial ? "partial" : "observed";
      value = spec.value;
      coverage = {
        observed: Math.min(spec.observed, presentCount),
        total: completeness === "complete" ? presentCount : null,
      };
    }
    facts.push(
      makeFact(scope, spec.metric, {
        state,
        basis: "exact",
        value,
        coverage,
        field: spec.field,
        method: spec.method,
      }),
    );
  }
}

function computeScopeFacts(scope, domains, entries, tasks, ledger, options) {
  const completeness = domains.entries;
  const taskCompleteness = domains.tasks;
  const ledgerCompleteness = domains.ledger;
  const includeTasks = options.includeTasks === true;
  const includeLedger = options.includeLedger === true;
  const includeTime = options.includeTime !== false;
  const facts = [];

  const assistants = entries.filter((entry) => entry.kind === "pi.assistant");
  const toolResults = entries.filter((entry) => entry.kind === "pi.tool-result");

  // Entry and kind counts.
  facts.push(
    countFact(
      scope,
      "entries.total",
      entries.length,
      completeness,
      "entries",
      METRIC_METHODS.entriesTotal,
    ),
  );
  for (const [kind, metric] of ENTRY_KINDS) {
    const count = entries.filter((entry) => entry.kind === kind).length;
    facts.push(
      countFact(scope, metric, count, completeness, "entries[].kind", METRIC_METHODS.entriesKind),
    );
  }

  // Exact toolCallId pairs, unmatched calls and orphan results (multiset join).
  const calls = [];
  for (const assistant of assistants) {
    const toolCalls = Array.isArray(assistant.toolCalls) ? assistant.toolCalls : [];
    for (const call of toolCalls) {
      if (call && typeof call.id === "string" && call.id.length > 0) calls.push(call.id);
    }
  }
  const resultsWithId = toolResults.filter(
    (entry) => typeof entry.toolCallId === "string" && entry.toolCallId.length > 0,
  );
  const resultCounts = new Map();
  for (const entry of resultsWithId) {
    resultCounts.set(entry.toolCallId, (resultCounts.get(entry.toolCallId) ?? 0) + 1);
  }
  let matched = 0;
  for (const callId of calls) {
    const available = resultCounts.get(callId) ?? 0;
    if (available > 0) {
      matched += 1;
      resultCounts.set(callId, available - 1);
    }
  }
  const unmatchedCalls = calls.length - matched;
  const orphanResults = resultsWithId.length - matched;

  facts.push(
    countFact(
      scope,
      "toolCalls.total",
      calls.length,
      completeness,
      "entries[].toolCalls",
      METRIC_METHODS.toolCalls,
    ),
  );
  facts.push(
    countFact(
      scope,
      "toolResults.total",
      toolResults.length,
      completeness,
      "entries[].kind",
      METRIC_METHODS.toolResults,
    ),
  );

  const pairState = baseState(completeness);
  facts.push(
    makeFact(scope, "toolPairs.matched", {
      state: pairState,
      basis: "exact",
      value: pairState === "unknown" ? null : matched,
      coverage:
        completeness === "complete"
          ? { observed: matched, total: calls.length }
          : { observed: matched, total: null },
      field: "entries[].toolCalls[].id",
      method: METRIC_METHODS.toolPairs,
    }),
  );
  facts.push(
    makeFact(scope, "toolPairs.unmatchedCalls", {
      state: pairState,
      basis: "exact",
      value: pairState === "unknown" ? null : unmatchedCalls,
      coverage:
        completeness === "complete"
          ? { observed: calls.length, total: calls.length }
          : { observed: calls.length, total: null },
      field: "entries[].toolCalls[].id",
      method: METRIC_METHODS.toolPairs,
    }),
  );
  facts.push(
    makeFact(scope, "toolPairs.orphanResults", {
      state: pairState,
      basis: "exact",
      value: pairState === "unknown" ? null : orphanResults,
      coverage:
        completeness === "complete"
          ? { observed: resultsWithId.length, total: resultsWithId.length }
          : { observed: resultsWithId.length, total: null },
      field: "entries[].toolCallId",
      method: METRIC_METHODS.toolPairs,
    }),
  );

  const errorResults = toolResults.filter((entry) => entry.isError === true).length;
  const unknownErrorResults = toolResults.filter(
    (entry) => entry.isError !== true && entry.isError !== false,
  ).length;
  facts.push(
    countFact(
      scope,
      "toolResults.errorCount",
      errorResults,
      completeness,
      "entries[].isError",
      METRIC_METHODS.toolResultErrors,
    ),
  );
  facts.push(
    countFact(
      scope,
      "toolResults.errorUnknownCount",
      unknownErrorResults,
      completeness,
      "entries[].isError",
      METRIC_METHODS.toolResultErrorsUnknown,
    ),
  );

  appendNestedFacts(facts, scope, completeness, toolResults);

  // Usage classification and token accounting.
  const classified = assistants.map((entry) => ({ entry, cls: usageClass(entry) }));
  const presentEntries = classified.filter((item) => item.cls === "present").map((item) => item.entry);
  const presentCount = presentEntries.length;
  const missingCount = classified.filter((item) => item.cls === "missing").length;
  const placeholderCount = classified.filter((item) => item.cls === "placeholder").length;

  facts.push(
    classCountFact(
      scope,
      "usage.presentCount",
      presentCount,
      assistants.length,
      completeness,
      "entries[].usage",
      METRIC_METHODS.usagePresent,
    ),
  );
  facts.push(
    classCountFact(
      scope,
      "usage.missingCount",
      missingCount,
      assistants.length,
      completeness,
      "entries[].usage",
      METRIC_METHODS.usagePresent,
    ),
  );
  facts.push(
    classCountFact(
      scope,
      "usage.placeholderCount",
      placeholderCount,
      assistants.length,
      completeness,
      "entries[].usage",
      METRIC_METHODS.usagePlaceholder,
      "derived",
    ),
  );

  for (const field of TOKEN_FIELDS) {
    const values = presentEntries
      .map((entry) => entry.usage[field])
      .filter((value) => isFiniteNumber(value));
    const observed = values.length;
    let state;
    let value = null;
    let coverage;
    if (completeness === "unknown") {
      state = "unknown";
      coverage = assistants.length === 0 ? null : { observed, total: null };
    } else if (assistants.length === 0) {
      state = "not-applicable";
      coverage = { observed: 0, total: 0 };
    } else {
      const total = completeness === "complete" ? assistants.length : null;
      if (observed === 0) {
        state = "unknown";
        coverage = { observed: 0, total };
      } else if (completeness === "partial" || observed < assistants.length) {
        state = "partial";
        value = sumFinite(values);
        coverage = { observed, total };
      } else {
        state = "observed";
        value = sumFinite(values);
        coverage = { observed: assistants.length, total: assistants.length };
      }
    }
    facts.push(
      makeFact(scope, `tokens.${field}`, {
        state,
        basis: "derived",
        value,
        coverage,
        field: `entries[].usage.${field}`,
        method: METRIC_METHODS.tokens,
      }),
    );
  }

  const presentWithTotal = presentEntries.filter((entry) =>
    isFiniteNumber(entry.usage.totalTokens),
  );
  const mismatchCount = presentWithTotal.filter((entry) => {
    const usage = entry.usage;
    const parts = ["input", "output", "cacheRead", "cacheWrite"].map((key) => usage[key]);
    if (parts.some((part) => !isFiniteNumber(part))) return true;
    return usage.totalTokens !== sumFinite(parts);
  }).length;
  let mismatchState;
  let mismatchCoverage;
  if (completeness === "unknown") {
    mismatchState = "unknown";
    mismatchCoverage = { observed: presentWithTotal.length, total: null };
  } else if (assistants.length === 0) {
    mismatchState = "not-applicable";
    mismatchCoverage = { observed: 0, total: 0 };
  } else if (presentWithTotal.length === 0) {
    mismatchState = "unknown";
    mismatchCoverage = {
      observed: 0,
      total: completeness === "complete" ? assistants.length : null,
    };
  } else if (completeness === "partial" || presentWithTotal.length < assistants.length) {
    mismatchState = "partial";
    mismatchCoverage = {
      observed: presentWithTotal.length,
      total: completeness === "complete" ? assistants.length : null,
    };
  } else {
    mismatchState = "observed";
    mismatchCoverage = { observed: assistants.length, total: assistants.length };
  }
  facts.push(
    makeFact(scope, "tokens.totalFormulaMismatchCount", {
      state: mismatchState,
      basis: "derived",
      value:
        mismatchState === "observed" || mismatchState === "partial" ? mismatchCount : null,
      coverage: mismatchCoverage,
      field: "entries[].usage.totalTokens",
      method: METRIC_METHODS.tokensFormula,
    }),
  );

  // Cost provenance; catalog estimates are never payment.
  const costValues = presentEntries
    .map((entry) => entry.usage.costTotal)
    .filter((value) => isFiniteNumber(value));
  let costTotalState;
  if (assistants.length === 0) {
    costTotalState = completeness === "unknown" ? "unknown" : "not-applicable";
  } else if (completeness === "unknown" || costValues.length === 0) {
    costTotalState = "unknown";
  } else if (completeness === "partial" || costValues.length < assistants.length) {
    costTotalState = "partial";
  } else {
    costTotalState = "observed";
  }
  facts.push(
    makeFact(scope, "cost.total", {
      state: costTotalState,
      basis: "derived",
      value:
        costTotalState === "observed" || costTotalState === "partial"
          ? sumFinite(costValues)
          : null,
      coverage: {
        observed: costValues.length,
        total: completeness === "complete" ? assistants.length : null,
      },
      field: "entries[].usage.costTotal",
      method: METRIC_METHODS.costTotal,
    }),
  );

  let providerReported = 0;
  let catalogEstimate = 0;
  let provenanceUnknown = 0;
  let costMissing = 0;
  for (const entry of assistants) {
    const cls = usageClass(entry);
    if (cls !== "present") {
      costMissing += 1;
      continue;
    }
    const costValue = entry.usage.costTotal;
    if (!isFiniteNumber(costValue)) {
      costMissing += 1;
      continue;
    }
    if (entry.usage.totalFromProvider === true) providerReported += 1;
    else if (entry.usage.totalFromProvider === false) catalogEstimate += 1;
    else provenanceUnknown += 1;
  }
  const presentCostCount = providerReported + catalogEstimate + provenanceUnknown;
  const costCountState =
    assistants.length === 0
      ? completeness === "unknown"
        ? "unknown"
        : "not-applicable"
      : completeness === "unknown"
        ? "unknown"
        : completeness === "partial" || presentCostCount < assistants.length
          ? "partial"
          : "observed";
  const costCountCoverage = (observed) =>
    costCountState === "not-applicable"
      ? { observed: 0, total: 0 }
      : { observed, total: completeness === "complete" ? assistants.length : null };
  for (const [metric, count, field] of [
    [
      "cost.providerReportedCount",
      providerReported,
      "entries[].usage.totalFromProvider",
    ],
    ["cost.catalogEstimateCount", catalogEstimate, "entries[].usage.totalFromProvider"],
    ["cost.provenanceUnknownCount", provenanceUnknown, "entries[].usage.totalFromProvider"],
    ["cost.missingCount", costMissing, "entries[].usage.costTotal"],
  ]) {
    facts.push(
      makeFact(scope, metric, {
        state: costCountState,
        basis: "exact",
        value:
          costCountState === "observed" || costCountState === "partial" ? count : null,
        coverage: costCountCoverage(count),
        field,
        method: METRIC_METHODS.costCounts,
      }),
    );
  }

  let provenance = null;
  let provenanceState = "unknown";
  if (assistants.length === 0) {
    provenanceState = completeness === "unknown" ? "unknown" : "not-applicable";
  } else if (completeness !== "unknown" && presentCostCount > 0) {
    if (providerReported === 0 && catalogEstimate === 0 && provenanceUnknown > 0) {
      provenance = null;
      provenanceState = "unknown";
    } else {
      if (
        providerReported > 0 &&
        catalogEstimate === 0 &&
        provenanceUnknown === 0
      ) {
        provenance = "provider";
      } else if (
        catalogEstimate > 0 &&
        providerReported === 0 &&
        provenanceUnknown === 0
      ) {
        provenance = "catalog-estimate";
      } else {
        provenance = "mixed";
      }
      provenanceState =
        completeness === "partial" || costMissing > 0 || provenanceUnknown > 0
          ? "partial"
          : "observed";
    }
  }
  facts.push(
    makeFact(scope, "cost.provenance", {
      state: provenanceState,
      basis: "derived",
      value:
        provenanceState === "observed" || provenanceState === "partial" ? provenance : null,
      coverage: {
        observed: presentCostCount,
        total: completeness === "complete" ? assistants.length : null,
      },
      field: "entries[].usage.totalFromProvider",
      method: METRIC_METHODS.costProvenance,
    }),
  );
  facts.push(
    makeFact(scope, "cost.payment", {
      state: "unknown",
      basis: "derived",
      value: null,
      coverage: null,
      field: "entries[].usage.costTotal",
      method: METRIC_METHODS.costPayment,
    }),
  );

  // Time from interval union (explicit methods; never human wait).
  if (includeTime) {
    facts.push(
      ...computeTimeFacts(scope, completeness, entries, {
        singleTimeline: options.singleTimeline !== false,
      }),
    );
  }

  if (includeTasks) {
    const taskList = Array.isArray(tasks) ? tasks : [];
    facts.push(
      countFact(
        scope,
        "tasks.total",
        taskList.length,
        taskCompleteness,
        "tasks",
        METRIC_METHODS.tasksTotal,
      ),
    );
    const statuses = new Map();
    for (const task of taskList) {
      const status = typeof task?.status === "string" && task.status.length > 0 ? task.status : "unknown";
      statuses.set(status, (statuses.get(status) ?? 0) + 1);
    }
    const taskState = baseState(taskCompleteness);
    facts.push(
      makeFact(scope, "tasks.byStatus", {
        state: taskState,
        basis: "exact",
        value: taskState === "unknown" ? null : sortedCounts(statuses),
        coverage:
          taskCompleteness === "complete"
            ? { observed: taskList.length, total: taskList.length }
            : { observed: taskList.length, total: null },
        field: "tasks[].status",
        method: METRIC_METHODS.tasksByStatus,
      }),
    );
    const abortRequested = taskList.filter((task) => task?.abortRequested === true).length;
    const abortUnknown = taskList.filter(
      (task) => task?.abortRequested !== true && task?.abortRequested !== false,
    ).length;
    const background = taskList.filter((task) => task?.background === true).length;
    const backgroundUnknown = taskList.filter(
      (task) => task?.background !== true && task?.background !== false,
    ).length;
    for (const [metric, count, field] of [
      ["tasks.abortRequestedCount", abortRequested, "tasks[].abortRequested"],
      ["tasks.abortRequestedUnknownCount", abortUnknown, "tasks[].abortRequested"],
      ["tasks.backgroundCount", background, "tasks[].background"],
      ["tasks.backgroundUnknownCount", backgroundUnknown, "tasks[].background"],
    ]) {
      facts.push(
        classCountFact(
          scope,
          metric,
          count,
          taskList.length,
          taskCompleteness,
          field,
          metric.startsWith("tasks.abortRequested")
            ? METRIC_METHODS.taskAbort
            : METRIC_METHODS.taskBackground,
        ),
      );
    }
  }

  if (includeLedger) {
    if (ledger === null || ledger === undefined) {
      for (const [metric, field, method] of [
        ["ledger.present", "ledger", METRIC_METHODS.ledgerPresent],
        ["ledger.modelUsages.count", "ledger.modelUsages", METRIC_METHODS.ledgerCounts],
        ["ledger.toolUsages.count", "ledger.toolUsages", METRIC_METHODS.ledgerCounts],
        [
          "ledger.models.totalTokens",
          "ledger.modelUsages[].totalTokens",
          METRIC_METHODS.ledgerTotals,
        ],
        [
          "ledger.tools.totalTokens",
          "ledger.toolUsages[].totalTokens",
          METRIC_METHODS.ledgerTotals,
        ],
      ]) {
        facts.push(
          makeFact(scope, metric, {
            state: "not-observed",
            basis: "exact",
            value: null,
            coverage: null,
            field,
            method,
          }),
        );
      }
    } else {
      const modelUsages = Array.isArray(ledger.modelUsages) ? ledger.modelUsages : [];
      const toolUsages = Array.isArray(ledger.toolUsages) ? ledger.toolUsages : [];
      const ledgerState = baseState(ledgerCompleteness);
      facts.push(
        makeFact(scope, "ledger.present", {
          state: ledgerState,
          basis: "exact",
          value: ledgerState === "unknown" ? null : true,
          coverage:
            ledgerCompleteness === "complete"
              ? { observed: 1, total: 1 }
              : { observed: 1, total: null },
          field: "ledger",
          method: METRIC_METHODS.ledgerPresent,
        }),
      );
      facts.push(
        countFact(
          scope,
          "ledger.modelUsages.count",
          modelUsages.length,
          ledgerCompleteness,
          "ledger.modelUsages",
          METRIC_METHODS.ledgerCounts,
        ),
      );
      facts.push(
        countFact(
          scope,
          "ledger.toolUsages.count",
          toolUsages.length,
          ledgerCompleteness,
          "ledger.toolUsages",
          METRIC_METHODS.ledgerCounts,
        ),
      );
      for (const [key, label] of [
        ["modelUsages", "models"],
        ["toolUsages", "tools"],
      ]) {
        const usages = key === "modelUsages" ? modelUsages : toolUsages;
        const values = usages
          .map((usage) => usage?.totalTokens)
          .filter((value) => isFiniteNumber(value));
        const total = usages.length;
        let state;
        if (ledgerCompleteness === "unknown") state = "unknown";
        else if (total === 0) state = "not-applicable";
        else if (values.length === 0) state = "unknown";
        else if (values.length < total || ledgerCompleteness === "partial") state = "partial";
        else state = "observed";
        facts.push(
          makeFact(scope, `ledger.${label}.totalTokens`, {
            state,
            basis: "derived",
            value:
              state === "observed" || state === "partial" ? sumFinite(values) : null,
            coverage: {
              observed: values.length,
              total: ledgerCompleteness === "complete" ? total : null,
            },
            field: `ledger.${key}[].totalTokens`,
            method: METRIC_METHODS.ledgerTotals,
          }),
        );
      }
    }
  }

  return facts;
}

function normalizeIssues(inputIssues, extraCodes) {
  const codes = new Set();
  if (Array.isArray(inputIssues)) {
    for (const issue of inputIssues) {
      if (issue && typeof issue.code === "string" && issue.code.length > 0) {
        codes.add(issue.code);
      }
    }
  }
  for (const code of extraCodes) codes.add(code);
  return [...codes].sort(compareText).map((code) => ({ code }));
}

function sortFacts(facts) {
  return facts.sort((left, right) => compareText(left.id, right.id));
}

/**
 * Compute deterministic metadata-only metrics and intra-thread phases.
 *
 * @param {object} input NormalizedAuditInput (formatVersion 1)
 * @returns {object} AuditFacts { status, issues, bounds, threads, metrics }
 */
export function computeMetrics(input) {
  const bounds = {
    maxThreads: input.bounds?.maxThreads ?? null,
    maxEntriesPerThread: input.bounds?.maxEntriesPerThread ?? null,
    maxTasksPerThread: input.bounds?.maxTasksPerThread ?? null,
    maxPhasesPerThread: MAX_PHASES_PER_THREAD,
  };
  const rawThreads = Array.isArray(input.threads) ? input.threads : [];

  if (input.status === "unsupported") {
    return {
      status: "unsupported",
      issues: normalizeIssues(input.issues, []),
      bounds,
      threads: rawThreads.map((thread) => ({ id: thread.id, phases: [], inputPhases: [] })),
      metrics: [],
    };
  }

  const facts = [];
  const threadSummaries = [];
  const threadDomains = [];
  const allEntries = [];
  const allTasks = [];
  let anyNonCompleteThread = false;
  let anyUnknownEntryKind = false;
  const phaseIssueCodes = new Set();

  for (const thread of rawThreads) {
    const entries = Array.isArray(thread.entries) ? thread.entries : [];
    const tasks = Array.isArray(thread.tasks) ? thread.tasks : [];
    const effectiveCompleteness =
      thread.present === true ? normalizeCompleteness(thread.completeness) : "unknown";
    if (effectiveCompleteness !== "complete") anyNonCompleteThread = true;
    if (entries.some((entry) => entry?.kind === "unknown")) anyUnknownEntryKind = true;
    const domains = domainsForThread(thread, effectiveCompleteness);
    threadDomains.push(domains);
    allEntries.push(...entries);
    allTasks.push(...tasks);

    const threadScope = { type: "thread", threadId: thread.id };
    facts.push(
      ...computeScopeFacts(threadScope, domains, entries, tasks, thread.ledger ?? null, {
        includeTasks: true,
        includeLedger: true,
        includeTime: true,
        singleTimeline: true,
      }),
    );

    const {
      phases,
      phaseEntries,
      issues: threadPhaseIssues = [],
      inputPhases,
    } = buildPhases(thread, domains.entries);
    for (const code of threadPhaseIssues) phaseIssueCodes.add(code);
    for (let index = 0; index < phases.length; index += 1) {
      const phase = phases[index];
      const phaseScope = { type: "phase", threadId: thread.id, phaseId: phase.id };
      const phaseDomains = {
        entries: phase.endStatus === "unknown" ? "unknown" : domains.entries,
        tasks: "complete",
        ledger: "complete",
      };
      const nonTimeFacts = computeScopeFacts(
        phaseScope,
        phaseDomains,
        phaseEntries[index],
        [],
        null,
        {
          includeTasks: false,
          includeLedger: false,
          includeTime: false,
          singleTimeline: true,
        },
      );
      const timeFacts = computeTimeFacts(
        phaseScope,
        phase.completeness,
        phaseEntries[index],
        { singleTimeline: true },
      );
      facts.push(...nonTimeFacts, ...timeFacts);
    }
    threadSummaries.push({ id: thread.id, phases, inputPhases });
  }

  // Overall totals: entries/tasks flattened; domains aggregated separately.
  const totalEntriesDomain = aggregateDomain(threadDomains.map((domain) => domain.entries));
  const totalTasksDomain = aggregateDomain(threadDomains.map((domain) => domain.tasks));
  facts.push(
    ...computeScopeFacts(
      { type: "total" },
      { entries: totalEntriesDomain, tasks: totalTasksDomain, ledger: "unknown" },
      allEntries,
      allTasks,
      null,
      {
        includeTasks: true,
        includeLedger: false,
        includeTime: true,
        singleTimeline: false,
      },
    ),
  );

  const noThreads = rawThreads.length === 0;
  const status =
    input.status === "partial" ||
    noThreads ||
    anyNonCompleteThread ||
    anyUnknownEntryKind ||
    phaseIssueCodes.size > 0
      ? "partial"
      : "ok";
  const extraCodes = [];
  if (noThreads) extraCodes.push("NO_THREADS_PRESENT");
  for (const code of phaseIssueCodes) extraCodes.push(code);

  return {
    status,
    issues: normalizeIssues(input.issues, extraCodes),
    bounds,
    threads: threadSummaries,
    metrics: sortFacts(facts),
  };
}

export default computeMetrics;
