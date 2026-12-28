import assert from "node:assert/strict";
import test from "node:test";
import { NESTED_METHODS, summarizeNested, summarizeNestedCoverage } from "../nested.mjs";

test("summarizeNested counts present finite counts and explicit incomplete records only", () => {
  const entries = [
    { nested: { present: true, complete: false, count: 3 } },
    { nested: { present: true, complete: true, count: 2 } },
    { nested: { present: true, complete: true, count: 0 } }, // explicit empty
    { nested: { present: true, complete: null, count: 1 } }, // unknown completeness, observed count
    { nested: { present: true, complete: false, count: 1 } },
    { nested: null }, // absence
    { nested: undefined },
    {},
    null,
    "not-an-entry",
    { nested: { present: false, complete: false, count: 9 } },
    { nested: { present: true, complete: false, count: Number.NaN } },
    { nested: { present: true, complete: true, count: Number.POSITIVE_INFINITY } },
    { nested: { present: true, complete: true, count: "4" } },
  ];
  const before = JSON.stringify(entries);
  const first = summarizeNested(entries);
  const second = summarizeNested(entries);
  assert.deepEqual(first, { callCount: 7, incompleteCount: 3 });
  assert.deepEqual(second, first);
  assert.equal(JSON.stringify(entries), before, "summarizeNested must not mutate its input");
});

test("summarizeNested distinguishes absence, explicit empty and incomplete without inventing counts", () => {
  assert.deepEqual(summarizeNested([]), { callCount: 0, incompleteCount: 0 });
  assert.deepEqual(summarizeNested([{ nested: null }, {}]), { callCount: 0, incompleteCount: 0 });
  assert.deepEqual(
    summarizeNested([{ nested: { present: true, complete: true, count: 0 } }]),
    { callCount: 0, incompleteCount: 0 },
  );
  assert.deepEqual(
    summarizeNested([{ nested: { present: true, complete: false, count: 0 } }]),
    { callCount: 0, incompleteCount: 1 },
  );
  assert.deepEqual(
    summarizeNested([{ nested: { present: true, complete: null, count: 2 } }]),
    { callCount: 2, incompleteCount: 0 },
  );
  assert.deepEqual(summarizeNested(null), { callCount: 0, incompleteCount: 0 });
});

test("nested metric methods remain the published ids", () => {
  assert.deepEqual(NESTED_METHODS, {
    callCount: "sum-nested-count-v1",
    incompleteCount: "count-incomplete-nested-v1",
  });
});

test("summarizeNestedCoverage separates absence, explicit empty, incomplete and unknown records", () => {
  assert.deepEqual(summarizeNestedCoverage([]), {
    presentCount: 0,
    finiteCount: 0,
    unknownCompletenessCount: 0,
    incompleteCount: 0,
    explicitEmptyCount: 0,
  });
  assert.deepEqual(summarizeNestedCoverage([{ nested: null }, {}]), {
    presentCount: 0,
    finiteCount: 0,
    unknownCompletenessCount: 0,
    incompleteCount: 0,
    explicitEmptyCount: 0,
  });
  assert.deepEqual(
    summarizeNestedCoverage([{ nested: { present: true, complete: true, count: 0 } }]),
    { presentCount: 1, finiteCount: 1, unknownCompletenessCount: 0, incompleteCount: 0, explicitEmptyCount: 1 },
  );
  assert.deepEqual(
    summarizeNestedCoverage([
      { nested: { present: true, complete: false, count: 3 } },
      { nested: { present: true, complete: true, count: 2 } },
      { nested: { present: true, complete: null, count: 1 } },
      { nested: { present: true, complete: true, count: Number.NaN } },
      { nested: null },
    ]),
    { presentCount: 4, finiteCount: 3, unknownCompletenessCount: 1, incompleteCount: 1, explicitEmptyCount: 0 },
  );
  assert.deepEqual(summarizeNestedCoverage(null), {
    presentCount: 0,
    finiteCount: 0,
    unknownCompletenessCount: 0,
    incompleteCount: 0,
    explicitEmptyCount: 0,
  });
});
