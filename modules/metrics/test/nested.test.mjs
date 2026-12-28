import assert from "node:assert/strict";
import test from "node:test";
import { NESTED_METHODS, summarizeNested } from "../nested.mjs";

const EMPTY_SUMMARY = Object.freeze({
  callCount: 0,
  incompleteCount: 0,
  entryCount: 0,
  presentCount: 0,
  absentCount: 0,
  explicitEmptyCount: 0,
  finiteCount: 0,
  completeTrueCount: 0,
  unknownCompletenessCount: 0,
  invalidCountCount: 0,
  okCount: 0,
  errorCount: 0,
  incompleteCallCount: 0,
  unknownStatusCount: 0,
  ambiguousCount: 0,
  malformedCount: 0,
});

test("summarizeNested covers present, absent, explicit-empty, unknown and invalid records", () => {
  const entries = [
    { nested: { present: true, complete: false, count: 3 } },
    { nested: { present: true, complete: true, count: 2 } },
    { nested: { present: true, complete: true, count: 0 } }, // explicit empty
    { nested: { present: true, complete: null, count: 1 } }, // unknown completeness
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
  assert.deepEqual(first, {
    ...EMPTY_SUMMARY,
    callCount: 7,
    incompleteCount: 3,
    entryCount: 14,
    presentCount: 8,
    absentCount: 6,
    explicitEmptyCount: 1,
    finiteCount: 5,
    completeTrueCount: 4,
    unknownCompletenessCount: 1,
    invalidCountCount: 3,
  });
  assert.deepEqual(second, first);
  assert.equal(JSON.stringify(entries), before, "summarizeNested must not mutate its input");
});

test("summarizeNested keeps absence, explicit empty, incomplete, unknown, ambiguity and malformed distinct", () => {
  assert.deepEqual(summarizeNested([]), EMPTY_SUMMARY);
  assert.deepEqual(summarizeNested([{ nested: null }, {}]), {
    ...EMPTY_SUMMARY,
    entryCount: 2,
    absentCount: 2,
  });
  assert.deepEqual(summarizeNested([{ nested: { present: true, complete: true, count: 0 } }]), {
    ...EMPTY_SUMMARY,
    entryCount: 1,
    presentCount: 1,
    explicitEmptyCount: 1,
    finiteCount: 1,
    completeTrueCount: 1,
  });
  assert.deepEqual(
    summarizeNested([
      { nested: null },
      {
        nested: {
          present: true,
          complete: true,
          count: 0,
          okCount: 0,
          errorCount: 0,
          incompleteCallCount: 0,
          unknownStatusCount: 0,
          source: "details.calls",
          ambiguous: false,
          malformed: false,
        },
      },
      {
        nested: {
          present: true,
          complete: false,
          count: 2,
          okCount: 1,
          errorCount: 0,
          incompleteCallCount: 1,
          unknownStatusCount: 0,
          source: "details.calls",
          ambiguous: false,
          malformed: false,
        },
      },
      {
        nested: {
          present: true,
          complete: null,
          count: 1,
          okCount: 0,
          errorCount: 0,
          incompleteCallCount: 0,
          unknownStatusCount: 1,
          source: "both",
          ambiguous: true,
          malformed: true,
        },
      },
      {
        nested: {
          present: true,
          complete: true,
          count: 3,
          okCount: 2,
          errorCount: 1,
          incompleteCallCount: 0,
          unknownStatusCount: 0,
          source: "details.calls",
          ambiguous: false,
          malformed: false,
        },
      },
    ]),
    {
      ...EMPTY_SUMMARY,
      callCount: 6,
      incompleteCount: 1,
      entryCount: 5,
      presentCount: 4,
      absentCount: 1,
      explicitEmptyCount: 1,
      finiteCount: 4,
      completeTrueCount: 2,
      unknownCompletenessCount: 1,
      okCount: 3,
      errorCount: 1,
      incompleteCallCount: 1,
      unknownStatusCount: 1,
      ambiguousCount: 1,
      malformedCount: 1,
    },
  );
  assert.deepEqual(summarizeNested(null), EMPTY_SUMMARY);
});

test("nested metric methods remain the published ids", () => {
  assert.deepEqual(NESTED_METHODS, {
    callCount: "sum-nested-count-v1",
    incompleteCount: "count-incomplete-nested-v1",
  });
});
