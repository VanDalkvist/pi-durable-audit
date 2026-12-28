# metrics module

Pure, synchronous, deterministic analytics for the frozen internal input
`NormalizedAuditInput` (formatVersion 1). It does not read Pi data, validate the
public document or serialize a portable format; the lead-owned ATIF v2.0 adapter
consumes its neutral facts.

## Entry point

`modules/metrics/index.mjs` exports `computeMetrics(input)` → `AuditFacts`:

- `status`: `"ok" | "partial" | "unsupported"` (input status is downgraded to
  `partial` on any non-complete/present-false thread, unknown entry kind, phase
  truncation or empty thread list; `unsupported` stays explicit with no metrics).
- `issues`: input codes plus added codes (`NO_THREADS_PRESENT`,
  `PHASES_TRUNCATED`), deduplicated and sorted.
- `bounds`: input bounds plus `maxPhasesPerThread: 32`.
- `threads`: same ids/order as input, each with its `phases`.
- `metrics`: all thread, phase and total `MetricFact`s sorted by id. Every fact
  carries `state`, `basis` (`exact | derived | heuristic | judgment`), `value`,
  `coverage {observed,total} | null`, `address` (`audit-document` source,
  thread/phase/entry/field) and `method`. Missing/unknown/not-observed/
  not-applicable values are `null`, never `0` or success.

## Phase rule

Markers are `pi.harness.input` entries when present, otherwise `pi.user`, in
stored entry order. Each marker starts `phase-N` (`input-to-first-final-stop-v1`,
basis `derived`). The phase range ends before the next marker or at the thread
end. The first `pi.assistant` with `stopReason: "stop"` in that range closes the
phase (`endStatus: "final-stop"`, `endTimestamp = timestamp + durationMs` only
when both are finite, `durationMs = end - start` only when ordered and both
known). Otherwise `endEntryId` is null and `endStatus` is
`no-final-stop-before-next-input` (another marker follows) or `unterminated`.
Missing timestamps/duration, out-of-order timestamps, negative spans or
non-complete coverage mark the boundary `partial`/`unknown` with null values
instead of invented times. At most 32 phases per thread are emitted; extra
markers add issue `PHASES_TRUNCATED` and make the result `partial`.

## Analytics

- Entry/kind counts; exact multiset `toolCallId` pairs, unmatched calls and
  orphan results; tool error/unknown counts; nested call and incomplete counts.
- Assistant usage classified as `present`, `missing` (no numeric fields) or
  `placeholder` (error/stopReason=error with zero input/output/cache/total and
  absent reasoning). Placeholders are excluded from token and cost sums and are
  never measured zeros. `reasoning` is a subset of `output` and is never added
  again; `cacheRead`/`cacheWrite` stay separate; `totalTokens` is checked against
  `input + output + cacheRead + cacheWrite` (`tokens.totalFormulaMismatchCount`).
- Cost is stored `costTotal` with provenance (`provider` only when
  `totalFromProvider === true`, otherwise catalog estimate; `mixed` when both);
  `cost.payment` is always `unknown`/null. Catalog cost is never payment.
- Tasks: total, byStatus, abortRequested/background true and unknown counts.
- Ledger: separate thread-only facts; never merged into entries or total.
  Absent ledger emits all ledger facts as `not-observed`/null.
- Time: wall is `max(end) - min(start)` over non-system entries (points for
  user/input/compaction/reset/unknown, `[ts, ts+durationMs]` for assistant,
  `[ts-durationMs, ts]` for tool-result); active is the union length of
  assistant and tool-result intervals (parallel calls are not double-counted);
  wait is `wall - active` and is not proven human wait. Time facts only report a
  numeric value when the domain is complete and every required timestamp/duration
  is finite; otherwise state is `partial`/`unknown`/`not-applicable` with null
  value and explicit coverage.
- Phase-scoped facts cover the phase's entry range; tasks and ledger are never
  phase-scoped. Phase time facts additionally require a complete phase boundary.
- Totals flatten entries/tasks across threads with aggregated completeness; total
  time is the global interval span/union, and no ledger facts are emitted.
