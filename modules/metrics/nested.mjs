// Pure aggregation of reader-projected nested-call facts for thread/phase/total metrics.
// Input entries are EntryFacts from modules/reader/: `nested` is null (absence), an explicit
// empty record ({present:true, complete:true, count:0}), or a present record with safe
// aggregate counts/completeness/source/ambiguity/malformed flags. No raw arguments, results,
// ids, names or paths exist in this boundary.

export const NESTED_METHODS = Object.freeze({
  callCount: "sum-nested-count-v1",
  incompleteCount: "count-incomplete-nested-v1",
});

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Aggregates nested-call facts over tool-result entries. Keeps `callCount`/`incompleteCount`
 * compatible while exposing presence/absence, explicit-empty, completeness, status and
 * ambiguity coverage so metrics can distinguish absent metadata from an observed zero.
 */
export function summarizeNested(toolResultEntries) {
  let callCount = 0;
  let incompleteCount = 0;
  let entryCount = 0;
  let presentCount = 0;
  let explicitEmptyCount = 0;
  let finiteCount = 0;
  let completeTrueCount = 0;
  let unknownCompletenessCount = 0;
  let invalidCountCount = 0;
  let okCount = 0;
  let errorCount = 0;
  let incompleteCallCount = 0;
  let unknownStatusCount = 0;
  let ambiguousCount = 0;
  let malformedCount = 0;
  if (Array.isArray(toolResultEntries)) {
    entryCount = toolResultEntries.length;
    for (const entry of toolResultEntries) {
      if (entry === null || typeof entry !== "object") continue;
      const nested = entry.nested;
      if (nested === null || nested === undefined || typeof nested !== "object") continue;
      if (nested.present !== true) continue;
      presentCount += 1;
      if (isFiniteNumber(nested.count)) {
        finiteCount += 1;
        callCount += nested.count;
        if (nested.count === 0) explicitEmptyCount += 1;
      } else {
        invalidCountCount += 1;
      }
      if (nested.complete === true) completeTrueCount += 1;
      else if (nested.complete === false) incompleteCount += 1;
      else if (nested.complete === null) unknownCompletenessCount += 1;
      if (isFiniteNumber(nested.okCount)) okCount += nested.okCount;
      if (isFiniteNumber(nested.errorCount)) errorCount += nested.errorCount;
      if (isFiniteNumber(nested.incompleteCallCount)) incompleteCallCount += nested.incompleteCallCount;
      if (isFiniteNumber(nested.unknownStatusCount)) unknownStatusCount += nested.unknownStatusCount;
      if (nested.ambiguous === true) ambiguousCount += 1;
      if (nested.malformed === true) malformedCount += 1;
    }
  }
  return {
    callCount,
    incompleteCount,
    entryCount,
    presentCount,
    absentCount: entryCount - presentCount,
    explicitEmptyCount,
    finiteCount,
    completeTrueCount,
    unknownCompletenessCount,
    invalidCountCount,
    okCount,
    errorCount,
    incompleteCallCount,
    unknownStatusCount,
    ambiguousCount,
    malformedCount,
  };
}
