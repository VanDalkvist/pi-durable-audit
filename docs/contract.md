# Contract v1 — metadata-only ATIF v2.0 session audit

Status: `pi-durable-audit` 0.5.0. No old `arc-loop-audit.snapshot`/`projection` API is published as the new contract; no custom incompatible format is presented as ATIF.

## 1. Public package interface

Package `pi-durable-audit` (ESM, Node >= 22.19.0, MIT):

| Export | Path | Notes |
|---|---|---|
| `./schema` | `modules/contract/index.mjs` | Pure: only `effect` + `ajv` (+ Node stdlib). No `@earendil-works/*` imports. |
| `./atif.schema.json` | `modules/contract/atif-extension.schema.json` | Generated from the Effect Schema; same source as runtime decoding. |
| `./durable` | `modules/extension/index.mjs` | Pi Durable extension + direct harness audit (optional Pi peers). |
| `./reader` | `modules/reader/index.mjs` | Explicit frozen snapshot / public Harness reader (optional Pi peers); exports `readFrozenSnapshot`, `readHarnessSnapshot`, `PiDurableReaderError`, `mergePagedInputs`. |
| `./compose` | `modules/compose/index.mjs` | Pure composition of an ordered decoded producer-paged chain for one logical thread; no fs/network/Pi peers; exports `composePagedAudit(pages)` and `MAX_PAGED_CHAIN` (64). |
| CLI | `modules/cli/bin.mjs` (`pi-durable-audit`) | `audit` (incl. `--paged`, `--continuation`, `--range`), `validate`, `schema`. |

The `./schema` module has **no filesystem, path or URL imports**: official ATIF schemas are embedded as ESM constants in `modules/contract/atif-schema-embedded.mjs` (verified equal to the vendored official files by the static gate in `scripts/verify-real.mjs`), so it works in sandboxes without a readable package directory and never raises raw ENOENT path errors. `./schema` exports:

- `ATIF_SCHEMA_VERSION = "ATIF-v2.0"`
- `ATIF_AUDIT_EXTENSION_NAMESPACE = "https://github.com/VanDalkvist/pi-durable-audit/schema/audit/v1"`
- `ATIF_AUDIT_EXTENSION_SCHEMA` — Effect Schema union of the three extension payload shapes.
- `validateAtifAuditDocument(input)` → `{ ok: true } | { ok: false, findings: [{ code, line? }] }`.
- `decodeAtifAuditDocument(input)` → `{ ok: true, document: { atif, audit } } | { ok: false, findings }`. Never throws on malformed input; never echoes values or untrusted keys.
- `canonicalJson(value)` — deterministic sorted-key JSON; rejects non-finite numbers, lone surrogates and non-plain objects.

`input` is a NDJSON string (one ATIF record per line, optional trailing newline) or an array of parsed record objects.

### Findings codes

Framing/schema: `invalid-json`, `invalid-document-framing`, `schema-violation`.
ATIF document rules: `invalid-meta-header`, `invalid-schema-version`, `invalid-record-type`, `session-after-trajectory`, `duplicate-record-id`, `duplicate-action-id`, `step-before-trajectory`, `non-contiguous-step-id`, `step-count-mismatch`, `missing-delta-parent`, `lineage-cycle`, `non-inclusive-tokens`, `cost-rollup-incomplete`, `cost-source-mismatch`, `chronology-inversion` (start_time > end_time on session/trajectory/step/action, or step start_time moving backwards within a trajectory).
Audit extension: `audit-extension-missing`, `audit-extension-invalid`, `audit-extension-mismatch`.
Findings are deduplicated, sorted, bounded (200) and carry only code/line.

## 2. ATIF v2.0 trajectories document

Line 1: `{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories","extensions":{...}}}` (no `create_time` for determinism).

Then for each thread (sorted by `thread_id`): one `trajectory` record followed by its `step` records with contiguous `step_id` 1..N. No `session` record and no `session_id`; standalone trajectories are valid ATIF. `trajectory_id` is the thread id; `parent_trajectory_id` + `parent_reason: "fork"` are emitted when the thread has a parent id.

### Steps and actions

| Pi entry kind | ATIF step source | Notes |
|---|---|---|
| `pi.user`, `pi.harness.input` | `user` | point timestamps; content omitted |
| `pi.assistant` | `agent` | `stop_reason` mapping below; actions from `toolCalls` |
| `pi.system` | `system` | section count/tool names only in extension facts |
| `pi.compaction` | `system` | `compaction.trigger`: manual→manual, threshold/overflow→limit; summary omitted |
| `pi.reset` | `system` | `hadHandoff` only in extension facts |
| `unknown` | `system` | raw kind never leaked; extension kind `unknown` |
| `pi.tool-result` (matched by `toolCallId`) | folded into the matching `Action` | no separate step; `errored` true/false only when known; `start_time=timestamp-durationMs`, `end_time=timestamp` when finite |
| `pi.tool-result` (orphan) | `system` | extension facts keep toolCallId/toolName/isError |

`stop_reason`: `stop→completed`, `toolUse→tools`, `error→errored`, `length→max_tokens`, `aborted→cancelled`, `deferred→deferred`; `pending`/`unknown` omitted. Timestamps are RFC3339 UTC from stored epoch milliseconds; missing timestamps/durations are omitted (unknown), never invented.

`Action.action_id` is the Pi `toolCallId` when unique within the trajectory; collisions get a deterministic `#n` suffix. `Action.name` is the tool name. `Action.arguments`/`output` are never written. Each `Step`/`Action` records `modified_fields` redactions:

```json
{"content":{"redactions":[{"strategy":"omitted","reason":"policy","code":"METADATA_ONLY_ALLOWLIST"}]}}
```

(and `arguments`/`output` objects on actions). ATIF step timestamps are emitted only while non-decreasing within a trajectory; an out-of-order entry timestamp or an orphan tool-result interval that would move `step.start_time` backwards omits ATIF step times for that step (raw timestamps/durations remain in extension `entries`), and orphan tool results are emitted as point-time system steps. `Trajectory.agent = {"name":"unknown"}` because the metadata allowlist contains no agent/model identity (ATIF requires `name`).

### ATIF metrics

- Inclusive token conversion: `input_tokens = input + cacheRead + cacheWrite`, `output_tokens = output`, `cache_read_tokens = cacheRead`, `cache_write_tokens = cacheWrite`, `reasoning_tokens = reasoning`.
- Token fields are emitted only when the inclusive invariant is known/satisfiable; cache fields are emitted only together with enclosing `input_tokens`; reasoning only with `output_tokens >= reasoning`.
- Error-placeholder zero usage (error/`stopReason=error`, zero input/output/cacheRead/cacheWrite/totalTokens, absent/zero reasoning) omits `Step.metrics` (never a measured zero).
- `cost_usd = costTotal`; `cost_source = "reported"` iff `totalFromProvider === true`, `"estimated"` iff `false`, omitted if unknown/null. Catalog estimates are never called payment; `cost.payment` extension fact is always `state: "unknown", value: null`.
- `Trajectory.final_metrics`: `total_steps`, `total_llm_calls`; token totals only when every counted LLM step has that token field; `total_duration_ms = end_time - start_time` when both known; `total_cost_usd` only when every counted LLM-calling/metric-bearing step and action has `cost_usd` (all-or-nothing); `cost_source` only when all non-null `cost_source` values agree.

## 3. Audit extension (`ATIF_AUDIT_EXTENSION_NAMESPACE`)

ATIF v2.0 has no native tasks, ledger, phase boundaries, coverage, basis, address or method; this proven remainder is stored in the single extension namespace:

- `meta.extensions[NS]`: `{ formatVersion: 1, status, issues, source, bounds, metrics, paging? }` — total-scope `MetricFacts`; optional `paging` (`{ version: 1, sourceId, continuation, complete, ledgerPolicy: "once-first-page" }`) is emitted in paged mode only.
- `trajectory.extensions[NS]`: `{ thread: { id, role, parentId, ownerConversationId?, present, completeness }, truncation: { entries, entriesFields, unknownKind, tasks, ledger }, window?, phases, inputPhases?, metrics, entries, tasks, ledger }` — `metrics` holds thread and phase scoped `MetricFacts`; optional `window` is emitted in paged mode; optional `inputPhases` is the additive legacy all-input view. `truncation` records domain losses without hiding overall thread `completeness: "partial"` (optional additive `tasksFields: true` records task-field truncation separately from `entriesFields` so paged merge never taints clean threads/tasks); entry-derived metrics use entries-domain completeness, tasks metrics use tasks-domain completeness, ledger metrics use ledger-domain completeness, and phases use entries-domain completeness plus boundary timestamps. `ENTRIES_TRUNCATED` degrades entry-derived facts; `TASKS_TRUNCATED` does not.
- `step.extensions[NS]`: `{ entryId, kind, phaseId }` (the same tiny shape is used on actions).

Effect Schema defines these shapes; `modules/contract/atif-extension.schema.json` is generated mechanically from it and checked for equality by the static gate in `scripts/verify-real.mjs`. Max bounds: 16 threads, 500 entries/thread, 512 tasks/thread, 32 phases/thread, 4096 metric facts per extension payload, ledger arrays max 64.

### `MetricFact`

```json
{
  "id": "phase:1:phase-1:time.wallMs",
  "scope": { "type": "phase", "threadId": "1", "phaseId": "phase-1" },
  "metric": "time.wallMs",
  "state": "observed",
  "basis": "derived",
  "value": 200,
  "coverage": { "observed": 2, "total": 2 },
  "address": {
    "sourceKind": "audit-document", "sourceId": "1/phase-1",
    "threadId": "1", "phaseId": "phase-1", "entryId": null,
    "field": "entries[].timestamp+durationMs"
  },
  "method": "wall-max-end-minus-min-start-v1"
}
```

Scopes: `thread`, `phase` (`threadId` + `phaseId`), `total`. `id` formats: `thread:<id>:<metric>`, `phase:<threadId>:<phaseId>:<metric>`, `total:<metric>`. All cells are sorted by `id`.

Metric catalog (thread/total; phase omits `tasks.*` and `ledger.*`; total omits `ledger.*`):

- entries: `entries.total`, `entries.user`, `entries.assistant`, `entries.toolResult`, `entries.system`, `entries.compaction`, `entries.reset`, `entries.harnessInput`, `entries.unknown`
- tools: `toolCalls.total`, `toolResults.total`, `toolPairs.matched`, `toolPairs.unmatchedCalls`, `toolPairs.orphanResults`, `toolResults.errorCount`, `toolResults.errorUnknownCount`, `nested.callCount`, `nested.incompleteCount`, `nested.presentCount`, `nested.absentCount`, `nested.explicitEmptyCount`, `nested.okCount`, `nested.errorCount`, `nested.incompleteCallCount`, `nested.unknownStatusCount`, `nested.unknownCompletenessCount`, `nested.ambiguousCount`, `nested.malformedCount`
- usage: `usage.presentCount`, `usage.missingCount`, `usage.placeholderCount`
- tokens: `tokens.input`, `tokens.output`, `tokens.cacheRead`, `tokens.cacheWrite`, `tokens.reasoning`, `tokens.totalTokens`, `tokens.totalFormulaMismatchCount` (with zero assistants: `not-applicable`, value null)
- time: `time.wallMs` (max end − min start over non-system entries; assistant `[ts, ts+durationMs]`, tool-result `[ts−durationMs, ts]`, point otherwise), `time.activeMs` (union of assistant+tool-result intervals), `time.waitMs` (`wall-active`, **not** human wait)
- cost: `cost.total`, `cost.providerReportedCount` (true), `cost.catalogEstimateCount` (false), `cost.provenanceUnknownCount` (`null`), `cost.missingCount`, `cost.provenance` (`provider|catalog-estimate|mixed|unknown`; `unknown` when all cost-bearing entries have null provenance and never labeled catalog estimate), `cost.payment` (always `unknown`/null)
- tasks (thread/total): `tasks.total`, `tasks.byStatus`, `tasks.abortRequestedCount`, `tasks.abortRequestedUnknownCount`, `tasks.backgroundCount`, `tasks.backgroundUnknownCount`
- ledger (thread only; ledger separate from entries; absent → all five `not-observed`/null): `ledger.present`, `ledger.modelUsages.count`, `ledger.toolUsages.count`, `ledger.models.totalTokens`, `ledger.tools.totalTokens`

Rules: completeness for independent metrics is domain-specific; `TASKS_TRUNCATED` leaves overall `status: "partial"` and thread `completeness: "partial"` but keeps entries/time/token/tool/cost/phase facts complete and values populated (including `time.wallMs`); `ENTRIES_TRUNCATED` degrades entry-derived facts and phase completeness while task metrics untainted by entries remain observed. `reasoning` is a subset of `output` and never added again; `cacheRead`/`cacheWrite` are separate from `output`; error placeholders are excluded from token sums; totals of threads/phases only aggregate observed values with explicit coverage; missing values stay `null` with an explicit non-data state, never `0` or success. `state` is one of `observed|partial|not-observed|unavailable|unknown|not-applicable|unsupported`; `basis` is `exact|derived|heuristic|judgment`.

### `PhaseFacts`

```json
{
  "id": "phase-1", "sequence": 1,
  "inputEntryId": "7", "startEntryId": "7", "endEntryId": "10",
  "endStatus": "final-stop",
  "startTimestamp": 1766900001000, "endTimestamp": 1766900003120, "durationMs": 2120,
  "completeness": "complete",
  "method": "task-input-to-first-final-stop-v1", "basis": "derived"
}
```

- Input markers: `pi.harness.input` entries when present, otherwise `pi.user` (pure Durable), in stored entry order.
- A phase starts at its input marker and ends at the first `pi.assistant` with `stopReason === "stop"` before the next marker/end in the same thread (inclusive). The next marker starts a follow-up phase and is excluded from the previous phase; phase-scoped `MetricFacts` use exactly the phase range.
- `endStatus`: `final-stop`, `unterminated`, `no-final-stop-before-next-input`, or `unknown`; missing timestamps/durations produce `null` end/duration and `partial`/`unknown` completeness — never invented times.
- Phases truncated to 32 per thread add issue `PHASES_TRUNCATED` and status `partial`.

- **Metadata-native phase rule (0.3.x):** `pi.harness.input` entries project `authorKind` (`person|agent|subagent|conversation|plugin|unknown`), `authorMain` (true only `conversation && data.author.main === true`), `authorOutcome` (`answered|failed|stopped|null`) and `authorConversationId` (safe token from `author.conversation` for conversation/subagent; invalid present → `null` + partial/truncated). Threads project `ownerConversationId`. When known author kinds are present (metadata mode): `subagent` outcome reports and `plugin` notifications never open phases; `person`, `agent`, and `conversation` messages with a safe `authorConversationId` are task-like (including `conversation` with `authorMain=false` from a sibling/executor conversation, such as real delegation 27951→30203/30217; lineage/main flags are not a gate). A new task phase opens only from idle (previous phase closed by final stop); task-like or notification inputs arriving while a task phase is open remain inside its range and never split it into null-length phases, while a task input after a final stop opens a follow-up phase. Ambiguous metadata (`unknown`/missing author kind or `conversation` with null safe conversation token) at idle yields an unknown phase (`endStatus: "unknown"`, `null` end/duration, `unknown` completeness and `PHASE_OPENING_UNKNOWN`); the same ambiguity inside an open phase makes that phase `partial`/unknown rather than falsely complete. `method` is `task-input-to-first-final-stop-v1`. Real-replay observations: A/B windows 30394→30845 (606022 ms, 85 pairs) and 30397→30714 (264164 ms, 46 pairs) open from conversation `27951` `main=false` (re-observed on the authorized 28.12 snapshot, see `docs/research/2026-12-30/real-arc-audit/producer-replay.md`). Earlier 44497-like and 513-entry/64-input controls were synthetic and were removed from the active path in 0.5.0 (historical results stay in Git history only). Legacy threads without known author kinds keep the 0.2.x rule and `input-to-first-final-stop-v1`; additive `inputPhases` always carries that legacy all-input view (capped 32, `INPUT_PHASES_TRUNCATED`). True task phases above 32 still emit `PHASES_TRUNCATED` and status partial. `endStatus` values remain `final-stop | unterminated | no-final-stop-before-next-input | unknown`. (`PhaseFacts.method` is `task-input-to-first-final-stop-v1` in metadata mode and `input-to-first-final-stop-v1` for legacy threads/`inputPhases`; both are in the schema union.)


### Nested calls (`NestedFact`) and absence≠zero

`Entries` of kind `pi.tool-result` carry `nested: null | NestedFact`. Only `details.calls` with `toolName === "codemode"` and native `nestedCalls` are recognized; arbitrary non-codemode `details.calls` and other tool-result metadata stay absent (`nested: null`). `NestedFact` = `{ present, complete, count, okCount?, errorCount?, incompleteCallCount?, unknownStatusCount?, source?, ambiguous?, malformed? }` (all status/source/ambiguity fields are emitted by the current producer; optional in the additive schema so old 0.2.3 documents still decode). `count <= 10000`; length above cap/truncation makes `complete: null`; explicit empty is `present: true, complete: true, count: 0`; status classes are `ok`/`error`/incomplete (`running|unfinished|cancelled`)/unknown; malformed/missing-id/unverifiable items count as unknown/malformed, never guessed; both shapes dedupe by verifiable scalar id, with same-id status/name conflict → `ambiguous: true, complete: null` and what cannot be verified is not summed twice. Raw id/name/args/error/subject/path/text are never emitted.

Absence≠zero metric semantics: no tool results → `not-applicable`; tool results exist but `presentCount === 0` → `not-observed` (value `null`); explicit empty `[]` → observed `0`; unknown completeness/invalid counts/partial entries domain → `partial` (denominator only `presentCount`). Absent `nestedCalls` on bash/read/etc. does not make other present nested metrics partial.

### Metadata-only facts

`entries`, `tasks` and `ledger` inside the trajectory extension are the strict allowlisted facts produced by the reader: entry ids/kinds/timestamps/durations/stopReason/usage/toolCalls/error/toolCallId/toolName/isError/nested counts/section counts/tool names/compaction reason/head/hadHandoff; optional tasksFields truncation flag; harness-input author metadata (kind/main/outcome/safe conversation token) and thread ownerConversationId; nested call counts; paging window/continuation metadata; task ids/status/times/abortRequested/background; anonymous ledger usage arrays (`timeKnown:false`, `comparableToEntries:false`). No text, content, thinking, summary, handoff, arguments, results, error/diagnostic text, paths, DB rows or secrets are present.


### Optional bounded paging/windows (0.3.0)

Hard caps are unchanged (16 threads, 500 entries/thread, 512 tasks/thread, 32 phases/thread); paging adds explicit bounded windows and continuation instead of raising limits. Reader options accept `paging: undefined | { continuation: string } | { ranges: { [threadId]: { entries?: { after?, upTo? }, tasks?: { after?, upTo? } } } }`; CLI exposes `--paged`, `--continuation <token>`, and repeatable `--range <thread>:<entries|tasks>:<after|*>:<upTo|*>`. `after` is exclusive numeric cursor, `upTo` inclusive upper bound (`*` = open). A fresh paged read sets windows from the beginning (or defined ranges); a continued read resumes after each window's `nextAfter`. In paged mode each thread carries `window: { entries, tasks, ledger: { included } }`, where each domain is `{ after, upTo, firstId, lastId, count, hasMore, complete, nextAfter, observed, rangeComplete, threadComplete, total, missing, missingReason: "none"|"more-pages"|"range-end"|"unknown" }`; `observed` is cumulative within the paged chain, `count` is this page's items. `ledgerPolicy: "once-first-page"` includes the ledger only on page 1 (`window.ledger.included`), never again in subsequent pages. Document `paging` is `{ version: 1, sourceId, continuation, complete, ledgerPolicy }`; `sourceId` is `source.inputSha256` (or `null` for synthetic inputs without digest); continuation is canonical-JSON base64url of `{ v: 1, sourceId, threads: [{ id, entries: { after, upTo, observed, startedAtBeginning, complete }, tasks: {...} }] }`, validated against allowlist/source (`INVALID_CONTINUATION`, `CONTINUATION_MISMATCH`). Without `paging` the document omits `paging`/`window` (backward compatible 0.2.x shape).

`mergePagedInputs(pages)` (exported from `./reader`) merges decoded paged documents' audit sections in order, validates source identity (`paging.sourceId`/`source.inputSha256`), paging version/complete/ledgerPolicy, chain continuity, ledger included exactly once on page 1, duplicates and per-thread/domain truncation; rejects duplicate/missing ledger/overlap with `Error` name `PagingMergeError` and safe codes `INVALID_PAGED_INPUT | PAGE_CHAIN_MISMATCH | SOURCE_MISMATCH | DUPLICATE_ID | LEDGER_DUPLICATE | LEDGER_MISSING`; merged entries/tasks preserve order, per-thread field-truncation flags and retuned window coverage (`threadComplete`, `rangeComplete`, `missingReason`). No raw values are included in errors. The merged reference input is intended for `computeMetrics`/comparison; a merged chain can exceed the public ATIF extension caps (500 entries / 512 tasks per thread), while the paged chain itself is the ATIF transfer. `encodeAuditAtif(merged, facts)` throws safe `ATIF_EXTENSION_LIMIT_EXCEEDED` when any merged thread exceeds those caps (never emits a document its own decoder rejects). `readHarnessSnapshot` has no stable source digest: its `paging.sourceId` is `null` and continuation is validated against allowlist/thread order/cursors only (cannot distinguish two different live Harness instances); use `readFrozenSnapshot` for source-bound continuations.

## 4. Source, status, issues, bounds

- `source`: `{ kind: "pi-roam-worker-snapshot"|"pi-durable-session"|"synthetic-fixture", inputFormatVersion: "pi-roam-1.12.0"|"pi-durable-1.12.0"|"unknown", storeSchemaVersion: "unknown", completeness: "complete"|"partial"|"unknown", inputSha256: <64 hex>|null }`. `storeSchemaVersion` is always `"unknown"` because public Durable 1.12.0 does not expose it after removing the SQL gate. `inputSha256` is the sha256 of the copied frozen input main file when available.
- `status`: `ok | partial | unsupported`. `unsupported` produces a valid meta-only ATIF document with empty threads/metrics and explicit issue code(s).
- `issues`: safe codes only (`ALLOWED_THREAD_NOT_FOUND`, `ENTRIES_TRUNCATED`, `TASKS_TRUNCATED`, `UNKNOWN_ENTRY_KIND`, `ENTRY_FIELDS_TRUNCATED`, `LEDGER_INVALID`, `LEDGER_TRUNCATED`, `UNSUPPORTED_STORE_SCHEMA`, `UNSUPPORTED_TABLE_VERSION`, `UNSUPPORTED_DURABLE_TABLES`, `PHASES_TRUNCATED`, `INPUT_PHASES_TRUNCATED`, `PHASE_OPENING_UNKNOWN`, `NO_THREADS_PRESENT`).
- `bounds`: `{ maxThreads (<=16), maxEntriesPerThread (<=500), maxTasksPerThread (<=512), maxPhasesPerThread (<=32) }`.

## 5. Errors

Reader errors are `PiDurableReaderError` with safe `code` and optional original `cause`: `INVALID_OPTIONS`, `INVALID_HARNESS`, `SNAPSHOT_PATH_INVALID`, `SERVER_STORE_REFUSED`, `SNAPSHOT_NOT_FOUND`, `SNAPSHOT_NOT_FILE`, `SNAPSHOT_UNREADABLE`, `INVALID_SNAPSHOT_FILE`, `SNAPSHOT_CORRUPT`, `THREAD_LIMIT_EXCEEDED`, `LIMIT_OUT_OF_RANGE`, `PI_DURABLE_UNAVAILABLE`, `INVALID_CONTINUATION`, `CONTINUATION_MISMATCH`, `READ_FAILED`. `mergePagedInputs` throws `PagingMergeError` (safe codes listed in §3). Messages never contain paths, values, SQL or SDK payloads. An incompatible store/table schema yields `status:"unsupported"` (not a thrown raw error); corrupt/not-a-database/truncated input throws a safe error preserving the provider failure as `cause`.

### Composed paged chains (`pi-durable-audit/compose`)

`composePagedAudit(pages)` is a pure ESM subpath export (no `node:fs`, network, Pi peer imports, second decoder or second metrics engine). `pages` is an ordered non-empty array of decoded paged audit objects (`decodeAtifAuditDocument(pageNdjson).document.audit`) for **one logical thread**, at most `MAX_PAGED_CHAIN = 64` pages. Every page must carry `paging` and exactly one thread; page thread identity/role/parent/ownerConversationId must agree across the chain. The function delegates chain validation to the same `mergePagedInputs`, strips page-local computed phase issues (`PHASES_TRUNCATED`, `INPUT_PHASES_TRUNCATED`, `PHASE_OPENING_UNKNOWN`) so phases/metrics are computed once across the merged timeline with `computeMetrics`, and returns `{ ok: true, audit }`. Errors throw `Error` with `name: "PagingMergeError"` and safe `.code` (no values/tokens): `INVALID_PAGED_INPUT`, `PAGE_CHAIN_MISMATCH`, `SOURCE_MISMATCH`, `DUPLICATE_ID`, `LEDGER_DUPLICATE`, `LEDGER_MISSING`, `PAGE_LIMIT_EXCEEDED`, `THREAD_MISMATCH`.

The returned `audit` has the same public shape as a decoded audit: `formatVersion`, `status`, `issues: [{code}]`, `source`, `bounds`, `paging`, `metrics` (total scope), and `threads: [{ id, role, parentId, ownerConversationId?, present, completeness, truncation, window, phases, inputPhases?, metrics, entries, tasks, ledger }]`. `entries`/`tasks` are the full deterministic merged arrays and may exceed the ATIF extension caps (500/512) in memory; `composePagedAudit` never calls `encodeAuditAtif` and does not emit ATIF. The paged chain remains the ATIF transfer; consumers keep exact details/drill-down and must not blindly sum page metrics. Old 0.2.3/0.3.1/0.3.2 documents remain decode-compatible.

## 6. Installation and consumer

```sh
npm pack --silent
npm install --ignore-scripts ./pi-durable-audit-0.5.0.tgz
```

The tarball installs only `effect` and `ajv`; optional Pi peers are not installed and `import "pi-durable-audit/schema"` never imports `@earendil-works/*`. A consumer (for example Arc Loop Audit's report/adapter) depends on `pi-durable-audit` and calls `decodeAtifAuditDocument`; it defines no second field schema, no second metric engine and no ATIF reimplementation. Official ATIF v2.0 validation can additionally be run with the Python CLI `atif` 2.0.0.

### Exact outer pair identity (0.4.0, schema unchanged in 0.5.0)

The existing `pi-durable-audit/compose` pure subpath also exports `indexToolPairs(audit)` for a validated decoded single or composed audit. It groups by exact `threadId` + `toolCallId`, emits deterministic address arrays and only gives `matched` with direct call/result entry IDs for unique pairs without contradictory observed tool names. Other states are `ambiguous`, `unmatched-call`, `orphan-result`, `unknown-id`; null IDs and incomplete coverage never establish absence or execution success. Duplicate thread/entry IDs or malformed identity input fail closed with `INVALID_PAIR_INPUT` without echo. The function emits only explicit outer identity/status fields and does not change ATIF, metrics, schemas, paging or CLI. `isError` describes the outer wrapper; child status/result and semantic consequence require separately authorized native source inspection. The immutable v0.3.3 tag is not modified.

## 7. Verification gate (0.5.0)

`npm test` runs `scripts/verify-real.mjs`. It performs static invariants (generated extension JSON Schema equal to the Effect Schema document; filesystem-free `./schema`; reader sources without SQL gate, SQLite decoder, Chord delta or metadata-SQL fallback; packed tarball allowlist excluding tests/fixtures/research/scripts/lockfiles/data; CLI version and help) and replays the public path on real authorized frozen SQLite(+WAL) snapshots supplied by an explicit local JSON spec (`PI_AUDIT_REAL_SPEC=/local/spec.json npm test` or `--spec`). Each case checks source SHA-256 and directory listing before/after (source and `-wal` unmodified, no temp leaks), metadata-only redaction/allowlist, deterministic byte-identical output, decoder self-validation, metric vs. outer call/result identity consistency, and optional bounded continuation (`mergePagedInputs`, single-thread `composePagedAudit`). Snapshot paths, raw values and private identifiers are never printed; the spec and snapshots stay outside Git. Without a spec the gate fails closed with safe `REAL_SNAPSHOT_REQUIRED`; there is no synthetic fallback. Synthetic tests and fixtures were removed from the active tree in 0.5.0 and remain only in Git history.
