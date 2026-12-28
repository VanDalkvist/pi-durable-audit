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

/**
 * Sums nested call counts over entries whose `nested.present === true` and counts entries whose
 * nested record is explicitly incomplete (`complete === false`). Absent (`nested: null`),
 * explicit empty (`count: 0, complete: true`) and unknown completeness (`complete: null`) are
 * handled without inventing or conflating values.
 */
export function summarizeNested(toolResultEntries) {
  let callCount = 0;
  let incompleteCount = 0;
  if (!Array.isArray(toolResultEntries)) return { callCount, incompleteCount };
  for (const entry of toolResultEntries) {
    if (entry === null || typeof entry !== "object") continue;
    const nested = entry.nested;
    if (nested === null || nested === undefined || typeof nested !== "object") continue;
    if (nested.present !== true) continue;
    if (isFiniteNumber(nested.count)) callCount += nested.count;
    if (nested.complete === false) incompleteCount += 1;
  }
  return { callCount, incompleteCount };
}
