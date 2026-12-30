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

## Domain completeness and truncation

Thread `completeness` remains the overall status/thread flag. Metrics use its
`truncation` object so one truncated domain does not lower the others:

- `entriesDomain`: `!present || completeness === "unknown"` → `unknown`;
  otherwise `partial` when `truncation.entries`, `truncation.entriesFields` or
  `truncation.unknownKind` is true, else `complete`.
- `tasksDomain`: `!present || completeness === "unknown"` → `unknown`;
  otherwise `partial` when `truncation.tasks` is true, else `complete`.
- `ledgerDomain`: `!present || completeness === "unknown"` → `unknown`;
  otherwise `partial` when `truncation.ledger` is true, else `complete`.

Entry/tool/usage/token/cost/time facts use `entriesDomain`; `tasks.*` uses
`tasksDomain`; `ledger.*` uses `ledgerDomain` (absent ledger still emits all five
ledger facts as `not-observed`/null). Phase non-time facts use the thread
`entriesDomain`; phase time facts use `phase.completeness` (boundary +
`entriesDomain`). Hence a tasks-only truncation keeps entries, tokens, cost and
time observed, phases complete, while `tasks.*` and overall status stay partial.
For legacy unit inputs without `truncation`, the overall completeness is used for
all three domains.

Total scope aggregates each domain independently: all contributors complete →
`complete`; all unknown / no threads → `unknown`; otherwise `partial`. Entry/time
totals therefore stay observed when only tasks were truncated, while `tasks.*`
total is partial; ledger facts are never emitted in total scope.

## Phase rule

Phases use stored entry order and never parse text. Two rules coexist:

- **Legacy fallback (`input-to-first-final-stop-v1`)**: when a thread has no
  `pi.harness.input` entry with a known native `authorKind`, markers are all
  `pi.harness.input` entries when present, otherwise all `pi.user` entries. This
  keeps legacy records decode-compatible; historical narrow/AB synthetic
  controls remain in Git history only and are not active verification since 0.5.0.
- **Metadata mode (`task-input-to-first-final-stop-v1`)**: when at least one
  `pi.harness.input` has a known `authorKind` (`person|agent|subagent|conversation|plugin`),
  `subagent` run-outcome reports and `plugin` notifications never open phases.
  `person`, `agent`, and `conversation` messages with a safe `authorConversationId`
  are task-like; `authorMain` and thread lineage are not a gate, so a sibling
  executor conversation with `main=false` (e.g. 27951 delegating to 30203/30217)
  opens its real task. A missing/`unknown` author kind or a `conversation` without
  a safe conversation token is ambiguous: at idle it yields an explicit
  unknown-boundary `PhaseFacts` (`endStatus:"unknown"`, null end/timestamp/duration,
  `completeness:"unknown"`), `PHASE_OPENING_UNKNOWN`, `status:"partial"` and
  unknown/null phase metrics; inside an open phase it marks that phase
  `partial`/unknown (never false complete).

A metadata-mode phase opens only from idle (no phase currently open). The first
`pi.assistant` with `stopReason: "stop"` after the opener closes a task phase
(`endStatus:"final-stop"`, `endTimestamp = timestamp + durationMs` only when both
finite, `durationMs = end - start` only when ordered and both known). Task-like or
notification inputs that arrive while a phase is open stay inside its range and
never split it into null-length phases; a task input after a final stop opens a
follow-up phase. A phase never closed by a stop ends `unterminated` with
partial/unknown coverage. Missing timestamps/duration, out-of-order timestamps,
negative spans or non-complete entries coverage mark the boundary
`partial`/`unknown` with null values instead of invented times. At most 32 phases
per thread are emitted; extra task phases add `PHASES_TRUNCATED` and
`status:"partial"`. Notifications do not consume the cap.

Threads also carry additive `inputPhases`: the legacy all-input-marker boundary
view (`input-to-first-final-stop-v1`, cap 32) computed beside metadata-aware
phases. In legacy mode `phases` and `inputPhases` coincide; phase-scoped metrics
are emitted for `phases` only. When `inputPhases` exceeds 32 markers the result
adds `INPUT_PHASES_TRUNCATED` and overall status becomes `partial`; truncation
itself is never hidden.

## Analytics

- Entry/kind counts; exact multiset `toolCallId` pairs, unmatched calls and
  orphan results; tool error/unknown counts. Nested calls are aggregated from
  the reader's present-only `nested` facts: `nested.callCount`,
  `nested.incompleteCount`, `nested.presentCount`, `nested.absentCount`,
  `nested.explicitEmptyCount`, `nested.okCount`, `nested.errorCount`,
  `nested.incompleteCallCount`, `nested.unknownStatusCount`,
  `nested.unknownCompletenessCount`, `nested.ambiguousCount`,
  `nested.malformedCount`. With no tool results a value metric is
  `not-applicable`/null; with tool results but no present nested metadata it is
  `not-observed`/null (never observed zero); an explicit empty record is
  observed zero. Present records use only present entries as denominator, so
  absent nested metadata on ordinary tools (bash/read) never makes the metric
  partial; unknown completeness or invalid counts mark present facts partial.
- Assistant usage classified as `present`, `missing` (no numeric fields) or
  `placeholder` (error/stopReason=error with zero input/output/cache/total and
  absent reasoning). Placeholders are excluded from token and cost sums and are
  never measured zeros. `reasoning` is a subset of `output` and is never added
  again; `cacheRead`/`cacheWrite` stay separate; `totalTokens` is checked against
  `input + output + cacheRead + cacheWrite` (`tokens.totalFormulaMismatchCount`;
  with zero assistant entries and known completeness it is `not-applicable`,
  null with coverage `0/0`).
- Cost is stored `costTotal`. Provenance counts are separate:
  `cost.providerReportedCount` (`totalFromProvider === true`),
  `cost.catalogEstimateCount` (`=== false`), `cost.provenanceUnknownCount`
  (null/absent) and `cost.missingCount` (missing usage/cost). `cost.provenance`
  is `provider` only when all cost-bearing entries are provider-reported,
  `catalog-estimate` only when all are false, `mixed` when at least two classes
  are present, and `unknown` (null, state `unknown`) when all cost-bearing
  entries have null provenance; state is `partial` for completeness partial,
  missing cost or mixed/unknown provenance with other classes. `cost.payment` is
  always `unknown`/null; catalog cost is never payment.
- Tasks: total, byStatus, abortRequested/background true and unknown counts.
- Ledger: separate thread-only facts; never merged into entries or total.
- Time: wall is `max(end) - min(start)` over non-system entries (points for
  user/input/compaction/reset/unknown, `[ts, ts+durationMs]` for assistant,
  `[ts-durationMs, ts]` for tool-result); active is the union length of assistant
  and tool-result intervals (parallel calls are not double-counted); wait is
  `wall - active` and is not proven human wait. Values are computed whenever the
  entry domain is complete or partial and all covered timestamps/durations are
  finite (state `partial` with coverage total null for partial coverage); value
  stays null when timestamps/durations are missing, ordering is ambiguous or
  completeness is unknown. Time facts are derived with explicit methods.
- Phase-scoped facts cover the phase's entry range; tasks and ledger are never
  phase-scoped.
- Totals flatten entries/tasks across threads with per-domain completeness; total
  time is the global interval span/union, and no ledger facts are emitted.
