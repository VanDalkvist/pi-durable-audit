// Pure aggregation of reader-projected nested-call facts for thread/phase/total metrics.
// Input entries are EntryFacts from modules/reader/: `nested` is null (absence), an explicit
// empty record ({present:true, complete:true, count:0}), or a present count with completeness
// boolean/null. No raw arguments, results, ids, names or paths exist in this boundary.

export const NESTED_METHODS = Object.freeze({
  callCount: "sum-nested-count-v1",
  incompleteCount: "count-incomplete-nested-v1",
});

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function scanNested(toolResultEntries) {
  let presentCount = 0;
  let finiteCount = 0;
  let callCount = 0;
  let incompleteCount = 0;
  let unknownCompletenessCount = 0;
  let explicitEmptyCount = 0;
  if (!Array.isArray(toolResultEntries)) {
    return {
      presentCount,
      finiteCount,
      callCount,
      incompleteCount,
      unknownCompletenessCount,
      explicitEmptyCount,
    };
  }
  for (const entry of toolResultEntries) {
    if (entry === null || typeof entry !== "object") continue;
    const nested = entry.nested;
    if (nested === null || nested === undefined || typeof nested !== "object") continue;
    if (nested.present !== true) continue;
    presentCount += 1;
    if (isFiniteNumber(nested.count)) {
      finiteCount += 1;
      callCount += nested.count;
    }
    if (nested.complete === false) {
      incompleteCount += 1;
    } else if (nested.complete !== true) {
      unknownCompletenessCount += 1;
    } else if (nested.count === 0) {
      explicitEmptyCount += 1;
    }
  }
  return {
    presentCount,
    finiteCount,
    callCount,
    incompleteCount,
    unknownCompletenessCount,
    explicitEmptyCount,
  };
}

/**
 * Sums nested call counts over entries whose `nested.present === true` and counts entries whose
 * nested record is explicitly incomplete (`complete === false`). Absent (`nested: null`),
 * explicit empty (`count: 0, complete: true`) and unknown completeness (`complete: null`) are
 * handled without inventing or conflating values.
 */
export function summarizeNested(toolResultEntries) {
  const { callCount, incompleteCount } = scanNested(toolResultEntries);
  return { callCount, incompleteCount };
}

/**
 * Coverage facts over present nested records for metric state/coverage selection.
 * `presentCount === 0` over non-empty tool results means metadata is absent (not observed zero);
 * explicit empty records are counted in `presentCount`, `finiteCount` and `explicitEmptyCount`.
 */
export function summarizeNestedCoverage(toolResultEntries) {
  const { presentCount, finiteCount, unknownCompletenessCount, incompleteCount, explicitEmptyCount } =
    scanNested(toolResultEntries);
  return {
    presentCount,
    finiteCount,
    unknownCompletenessCount,
    incompleteCount,
    explicitEmptyCount,
  };
}
