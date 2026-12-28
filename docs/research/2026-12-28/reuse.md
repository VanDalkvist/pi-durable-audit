# Reuse comparison and synthetic probes for Pi Durable Audit (ATIF v2.0)

Date: 2026-12-28. Role: durable-reuse-max (independent reuse engineering).

Arc Loop linkage (facts returned by message to the leading agent; this file is the protocol record):
- `pi-durable-audit`: `arc-000001/loop-000002/turn-000001/run-000003` (`sample: atif-reuse`, target `docs/research/2026-12-28/reuse.md`, plan revision `793d4f5193c19bd78b3626c6d6693fe19b620d9f`). Earlier `loop-000001/turn-000001/run-000001` (reuse comparison) was published while exploratory probes were already in progress; the ATIF turn plan and run-000003 assignment were published after the owner's 2026-12-28 ATIF v2.0 decision. This file does not present earlier probes as pre-assigned by a later plan.
- `arc-loop-audit`: `arc-000003` (contract/reuse boundary; pre-measurement assignment `arc-000003/loop-000001/turn-000001/run-000001`, and ATIF turns `turn-000002`). Findings were sent to `audit-plugin-max`; no file in that repository was touched.
- Only synthetic data, synthetic canaries and public sources were used. No real database, `server/store.sqlite`, `search.sqlite`, private transcript or live Pi Roam data was opened. Temporary work lived only under `/tmp/pi-audit-reuse`. This file is the only file owned by this role in this repository; no product file was changed.

## 0. Current decision and frozen public interface (from durable-owner-max)

Owner decision (relayed by main, 2026-12-28): **ATIF v2.0** (`https://atif.harborframework.com/spec/v2.0`) is the transfer format between Pi Durable Audit and Arc Loop Audit. A custom incompatible format must not be published as ATIF. ATIF has no native concepts for tasks, phases, ledger, coverage/basis/address/method; these live in a documented ATIF **extension namespace** (valid ATIF), and concrete losses are listed in §6.

Frozen interface announced by durable-owner-max (checked against official ATIF validator on synthetic positives/negatives in §3.4):

- Package `pi-durable-audit` (0.1.0 pre-release, tar/archive; no npm publish).
- Exports:
  - `./schema` → `modules/contract/index.mjs` — pure Node ESM; runtime dependencies only Effect 4.x and Ajv 8.x for the official ATIF JSON Schema 2020-12; **no `@earendil-works/*` imports** (Pi packages are optional peerDependencies and are not installed in a clean consumer).
  - `./atif.schema.json` → `modules/contract/atif-extension.schema.json` — JSON Schema 2020-12 generated from the single Effect Schema source of the audit extension.
  - `./reader`, `./durable` — Pi-dependent reader edge/extension (separate subpaths; `./schema` must not import them).
- Named exports of `./schema`:
  - `ATIF_SCHEMA_VERSION = "ATIF-v2.0"`.
  - `ATIF_AUDIT_EXTENSION_NAMESPACE = "https://github.com/VanDalkvist/pi-durable-audit/schema/audit/v1"`.
  - `ATIF_AUDIT_EXTENSION_SCHEMA` — Effect Schema, single source of extension fields.
  - `validateAtifAuditDocument(input)` → `{ ok: true } | { ok: false, findings: [{ code, line?, path? }] }`; `input` is NDJSON string or array of parsed record objects. Validates official ATIF v2.0 JSON Schema 2020-12 (official files from `harbor-framework/atif@8fae085020bd737a3fc712cfbcae032cb8433c49`, Apache-2.0, vendored unchanged) plus document/semantic rules (line 1 meta, `schema_version`, `document_type`, record types, unique `trajectory_id`, trajectory before step, contiguous `step_id`, inclusive token invariant, all-or-nothing final cost, `parent_trajectory_id` if present, audit extension via Effect Schema). Findings never echo raw values/paths/secrets.
  - `decodeAtifAuditDocument(input)` → `{ ok: true, document: { atif, audit } } | { ok: false, findings }`; never throws on invalid input. `audit` contains `formatVersion`, `status`, `issues`, `source`, `bounds`, `metrics` (total scope), `threads` (`phases`, `metrics`, `entries`, `tasks`, `ledger`), with `MetricFacts` carrying `id, scope, metric, state, basis, value, coverage, address, method`; non-data states have `value: null`. `PhaseFacts` carry `id, sequence, inputEntryId, startEntryId, endEntryId, endStatus, startTimestamp, endTimestamp, durationMs, completeness, method: "input-to-first-final-stop-v1", basis: "derived"`.
  - `canonicalJson(value)` — deterministic JSON (sorted keys) for hashing/comparison.
- ATIF document: consolidated `trajectories` NDJSON. Line 1: `{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}` (no `create_time`, for determinism). No `session` record, no `session_id` (verified accepted by official strict validator, §3.4). `trajectory_id` = thread id; `parent_trajectory_id` + `parent_reason: "fork"` for forks; `step_id` contiguous 1..N; `Step.source` is `system|user|agent`; stop-reason mapping (`stop→completed`, `toolUse→tools`, `error→errored`, `length→max_tokens`, `aborted→cancelled`, `deferred→deferred`); timestamps RFC 3339 from epoch ms when known. Actions built from `toolCalls` (`action_id`, `name`, `type: "tool"`, no arguments/output); tool results join by `toolCallId` (`errored: true` only when `isError === true`; orphan result → system step + extension metadata). `StepMetrics` uses the official Pi normalization formula (inclusive ATIF tokens; see §3.4). Error-placeholder zero usage omits token/cost fields (unknown), never zero. `FinalMetrics` only when complete coverage; `total_cost_usd`/`cost_source` only all-or-nothing, else omitted. `trajectory.agent = {"name":"unknown"}` when identity is not in the metadata allowlist. `modified_fields` redactions mark `Step.content` and `Action.arguments/output`: the value MUST be a FieldModification object `{ "redactions": [{"strategy":"omitted","reason":"policy","code":"METADATA_ONLY_ALLOWLIST"}] }` (not an array — verified §3.4). No raw content, args, results, summaries, thinking, error text, paths or DB rows are emitted.
- Extensions under the single namespace URL:
  - `meta.extensions[NS]`: `{ formatVersion: 1, status, issues, source, bounds, metrics: totalMetricFacts }`.
  - `trajectory.extensions[NS]`: `{ thread: {id, role, parentId, present, completeness}, phases, metrics: thread + phase fact cells, entries, tasks, ledger }`.
  - `step.extensions[NS]`: `{ entryId, kind, phaseId: string|null }`.
- Peer dependency check: Pi packages must be optional peerDependencies and absent from the clean consumer `node_modules` when installing the tarball; Effect must resolve to **one** copy (arc-loop-audit pins Effect 4.2.1; the announced `effect@4.*`/4.2.2 can create a second copy in the consumer tree — flagged to both leads; §7).

## 1. Sources, versions, licenses

| Source | Pinned version / revision | License | Used for |
|---|---|---|---|
| `@earendil-works/pi-durable` | 1.12.0 | MIT | clean public read-only Durable composition, `UsageDoc`, `DURABLE_TELEMETRY_SCHEMA` |
| `@earendil-works/chord` | 1.12.0 | MIT | `openNodeSqliteDatabase`, `openStore`, `sqliteBackend`, `BACKGROUND_CONTEXT`, `telemetry-sqlite` |
| `@earendil-works/pi-ai` | 1.12.0 | MIT | `createModels` for `Harness.open`, `AI_TELEMETRY_SCHEMA` |
| `@earendil-works/pi-schema` | 1.12.0 | MIT | zero-dependency JSON Schema validator alternative probe |
| `effect` | 4.2.1 (probed; 4.2.2 not probed) | MIT | Schema, `toJsonSchemaDocument`, Scope/acquireRelease, Cause/Exit |
| `@tokscale/cli` | 4.28.0 (+ `@tokscale/cli-darwin-arm64` 4.28.0) | MIT | ready analyzer probe |
| `arnim/pi-roam-session-breakdown` | 0.1.2 | MIT | ready Pi Roam plugin probe |
| `@opentelemetry/semantic-conventions` | 1.45.0 | Apache-2.0 | OTel vocabulary probe |
| `opentelemetry/semantic-conventions-genai` docs | main read 2026-12-28 | Apache-2.0 | GenAI metric names/content policy |
| `canonicalize` | 5.1.0 | Apache-2.0 | RFC 8785 canonical JSON probe |
| `ajv` | 8.21.0 | MIT | JSON Schema 2020-12 validation probe |
| `harbor-framework/atif` | commit `8fae085020bd737a3fc712cfbcae032cb8433c49` (v2.0) | Apache-2.0 | official JSON Schema 2020-12, spec, conformance rules |
| `atif` Python SDK/CLI | 2.0.0 (`uv run --python 3.12`, pydantic extra) | Apache-2.0 | official strict validator on positives/negatives |

Environment: Node `v26.13.1`, npm `12.2.3`, system Python `3.9.6` (the SDK declares `requires-python >=3.12`; run through `uv`). The local Pi source checkout available during probes was v1.5.0 and not 1.12.0; all probes installed pinned npm packages `@earendil-works/*@1.12.0` in a fresh `/tmp` directory, matching the installed 1.12.0 runtime packages. Official ATIF schema SHA-256 at the pinned commit:
- `atif-record.schema.json`: `6910641236e13b37c1b2cac9ad17d468c39d395cef778eaf7fb99533238c5262`
- `canonical-actions.schema.json`: `8a4fea5606868d569a97425ea63552ed29d901b37b1ca36759098bb69dedfd68`
- `common-defs.schema.json`: `d766d67d1b1c6647d29e2a7e8d83c54b6327520573a1b3e5696bdc24e996e8a2`
The ATIF repository at this commit has `LICENSE` (Apache-2.0) and no separate `NOTICE` file at repo root; vendoring the schema files should retain the license notice/attribution. Public control example used for the same example/counterexample comparison: `VanDalkvist/arc-loop-audit@2d4a796eccd2b73e09091fb5da279b8d46fe3328`, `docs/research/2026-12-28/control-examples/pi-durable-controls.json` (SHA-256 `38a3ad1d956530a0874766412f42adbdc970b995bf99eb9ab08121fe76bfeb6c`, synthetic; historical baseline names, not a new API).

## 2. Verdict of the comparison

1. **Transfer format:** official **ATIF v2.0 `trajectories` NDJSON** is usable for a metadata-only audit trajectory without content: a synthetic consolidated document (from the published control snapshot) with omitted content/args/output/error/summary, `modified_fields` redactions, `agent.name = "unknown"`, fork lineage, per-step metrics, and the audit extension namespace passed the official `atif 2.0.0` CLI `validate --strict --json` with **0 findings**. A second positive with task/follow-up phase boundaries in the extension also passed strict.
2. **No ready standard covers the audit semantics natively.** ATIF v2.0 has no task, phase, ledger, coverage, basis, address or method fields; Pi `UsageDoc` is a cumulative ledger without time/cause; OTel GenAI is a live spans/metrics vocabulary without an offline document schema; tokscale and `arnim.session-breakdown` are usage-only readers over the private layout. Therefore ATIF native fields carry standard trajectory facts, and audit-specific facts live in one documented extension namespace; nothing is claimed as native ATIF semantics.
3. **Single public schema/decoder:** the lead froze `pi-durable-audit/schema` (pure, no Pi imports) with vendored official ATIF JSON Schema + document rules + Effect Schema extension + Ajv, exported as `validateAtifAuditDocument` / `decodeAtifAuditDocument` / `ATIF_AUDIT_EXTENSION_SCHEMA` / `canonicalJson`. Probes confirm vending official schemas unchanged works with both Ajv 2020 and `@earendil-works/pi-schema@1.12.0`; pi-schema (zero deps, ~1.1 MB unpacked, 8.5 KB minified+gzip per its README, 9 ms compile) is a tested lighter alternative, while Ajv 8.21.0 (2.3 MB) was selected by the lead. Consumer must not re-describe ATIF or extension fields.
4. **Official ATIF schema is record-level only.** It says so in `$comment`, and probes confirm document-level and semantic rules must be enforced separately: bad version, unknown fields, missing line-1 meta, step-id gaps and non-inclusive tokens were rejected by official CLI; naive Pi token mapping, dangling `parent_trajectory_id`, all-or-nothing cost violations and content canaries were **accepted silently** by the official validator. No official Node/TypeScript validator package exists (Python SDK 2.0.0 only; TypeScript SDK is planned); the Node decoder's added rules must be tested against official CLI/conformance fixtures.
5. **Effect:** Effect 4.2.1 Schema generates JSON Schema draft 2020-12 via `toJsonSchemaDocument` with strict excess-property rejection and value-free error paths; Scope `acquireRelease` releases LIFO on success, typed failure and defect; Exit distinguishes failure from defect. Effect 4.2.1 is 86 MB unpacked, zero npm dependencies, ~215 ms import; the consumer should receive one shared copy (align versions).
6. **Pi Durable clean surface:** public read-only composition (`openNodeSqliteDatabase(read-only) → openStore → StoreStorage.open → Harness.open({readOnly:true})`) reads a current worker-layout snapshot without Roam imports, leaves the main file hash unchanged, refuses writes/resume with `ReadOnlySession`, and returns entries/tasks/ledger. Limits verified: it creates `-wal`/`-shm` sidecars in the writable working directory; it **does not** reject row-level `$v`/`record$v` mismatches or a `staging` table state; old/new/incomplete store schemas are detected only through a readonly-write failure during `openStore`; corrupt inputs are distinguishable via `file is not a database` / `database disk image is malformed` / `SyntaxError` causes. Standalone Durable cannot be opened with `mode:"read-only"` (current schema still fails); opening a worker store with standalone storage writable silently adds 9 standalone tables. Row-version gate guarantee from `ab5b2af` is lost and cannot be restored without forbidden SQL.

## 3. Probe protocols and observed results

### 3.1 Clean Pi Durable 1.12.0 surface (synthetic worker store, UsageDoc, compatibility)

Setup: `/tmp/pi-audit-reuse/pi` with `@earendil-works/pi-durable@1.12.0`, `@earendil-works/chord@1.12.0`, `@earendil-works/pi-ai@1.12.0` (92 npm packages installed). Synthetic store built through Chord/Durable public APIs: root conversation 1, empty conversation 7, fork 17 (parent 1 at assistant entry), entries `pi.system, pi.user, pi.harness.input, pi.assistant (toolUse, usage 100/50/10/5/7, cost 0.0033 catalog estimate), pi.tool-result (nested calls complete=false), pi.assistant error (zero placeholder usage), pi.compaction, pi.reset×2, pi.user`; `recordUsage` models/tools for main and fork; one submission. No content is printed by probes; only metadata counts/keys.

Observed (reproduce with §8.1):
- Read-only composition on the worker copy:
  - conversations `[1 (entries 9), 7 (0), 17 (parent 1, view entries 5 including parent prefix, own entries 1)]`;
  - tasks readable; fork ledger is its own `{models, tools}` starting at 0; main ledger models `input 105, output 56, cacheRead 10, cacheWrite 5, reasoning 7, totalTokens 176, cost 0.0037, totalFromProvider false`, tools `bash 1/2/0/0/3, cost 0.0003`; empty conversation 7 returns `{models:{}, tools:{}}` (not undefined);
  - `harness.usage()` = sum of conversations: models 125/86/10/5/7/226, cost 0.004; tools unchanged. Fork prefix entries are not re-recorded in the fork ledger, so the session sum does not double count the parent prefix;
  - write commit refused `ReadOnlySession: Read-only Harness: a commit with writes refused`; `resume()` refused `ReadOnlySession: Read-only Harness: running tasks refused`;
  - SHA-256 of `worker.sqlite` unchanged (`37c8fc55…`), but `worker.sqlite-wal` and `worker.sqlite-shm` appeared in the writable directory (sidecars required even for read-only; a read-only directory fails).
- Compatibility / negative controls on copies (read-only composition):
  - `chord_store_schema` version 2, 3 or 5; `DROP TABLE chord_store_schema`; empty file → `Error` `ERR_SQLITE_ERROR` `attempt to write a readonly database` (openStore creates/migrates). A writable open of schema v3 **migrates** it to v4 and changes the file hash; writable open of v5 fails with `SQLite schema version 5 is newer than supported version 4` and leaves hash unchanged. Never open writable to classify.
  - `DROP TABLE "pi.harness.durable:tasks"` / `entries` → `ChordError` code `unavailable`, cause `no such table: pi.harness.durable:…` (at StoreStorage.open).
  - removed `chord_tables` definition row → `Error: table "pi.harness.durable:tasks" already exists`; table definition version 1 (vs rows v2) → readonly-write error at `openStore`.
  - corrupted JSON record → `ChordError` code `unavailable`, cause `SyntaxError`; corrupted `pi.usage` revision → same `ChordError`/`SyntaxError` on `harness.snapshot(UsageDoc)`.
  - non-SQLite file → `Error: file is not a database`; truncated 100/4096 bytes and corrupt page → `Error: database disk image is malformed`.
  - `entries.$v = 7`, `entries.record$v = 2`, task rows `$v = 1` alongside a valid v2 row, and `chord_tables` `state:"staging"` → **read succeeds unchanged**; no row-version/table-state enforcement in the public read path.
  - `store.export()` on a read-only current store works (94 parts; manifest `{kind:"manifest", format:1, schema:4, lastSeq:9, nextId:30}`); an alternative public export exists, not needed for direct read.
- UsageDoc facts: keys are only `models` and `tools`; it is cumulative per conversation, includes failed/aborted attempts and non-entry spend if recorded via `recordUsage`, has **no timestamp, count or cause**; fork starts at zero; empty conversation returns `{models:{}, tools:{}}`. `harness.snapshot(UsageDoc, id)` is the public read.
- Standalone Durable (`openNodeSqliteStorage`): tables `conversations, document_revisions, documents, durable_metadata, durable_schema, entries, record_ids, submissions, tasks`; `durable_schema.version = 3`. Reopening with `{mode:"read-only"}` plus `Harness.open({readOnly:true})` fails with `attempt to write a readonly database` even on the current schema. Writable open of a copy + Harness readOnly works, reads 1 conversation/2 entries/ledger, refuses writes, hash unchanged. Version 999 errors `SQLite schema version 999 is newer than supported version 3`. **Do not open a worker store with `openNodeSqliteStorage`**: writable mode silently added 9 standalone tables and read 0 conversations; read-only mode failed with readonly-write. Opening a standalone store with the worker composition fails readonly-write. Reader must choose format explicitly; no auto-probe.
- `DURABLE_TELEMETRY_SCHEMA` and `AI_TELEMETRY_SCHEMA` have `{version, spans, metrics}` describing live spans/metrics with IDs/control attributes; no content; Chord `telemetry-sqlite` exports `createSqliteTelemetry` (live buffered telemetry with 7-day default retention per docs/research, not enabled in Pi Roam 1.12.0); not an offline history source.

### 3.2 Effect 4.2.1: Schema → JSON Schema 2020-12, strict decode, Scope/Cause

- Recipe verified: `Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" })` returns `{dialect: "draft-2020-12", schema, definitions}`. Put `.annotate({identifier: "Name"})` on the root; publish `{ $schema: "https://json-schema.org/draft/2020-12/schema", $id: "...", ...doc.schema, $defs: doc.definitions }`. Generated objects contain `additionalProperties:false`, `required`, `enum`, `pattern`, `minLength/maxLength`, `minimum`, `anyOf` for nullable; numeric `Literal(1)` becomes `{type:"number", enum:[1]}` (use `S.Int` if an integer is needed).
- Strict decoding (`Schema.decodeUnknownResult(schema, { onExcessProperty: "error" })`) agreed with Ajv 2020 and pi-schema on one positive and 8 negatives (extra top-level/nested field, bad literal, negative number, bad pattern, missing field, bad version, malformed entry): all rejected; messages/paths did not include synthetic canary values (e.g. `Expected no excess property` + path; `Expected string`; `Expected 1`).
- pi-schema (`@earendil-works/pi-schema@1.12.0`) compiled the generated schema in 2.48 ms and matched Ajv/Effect results; `compile(record, { formats, schemas: { [common.$id]: common, [canonical.$id]: canonical } })` compiled the official ATIF record schema in 9.01 ms. Ajv 2020 with `addSchema` also validates the official schema; Ajv errors contain raw data values, so any public findings mapper must keep only `code`/`line`/`path`.
- Scope/Cause verified with `Effect.acquireRelease` + `Effect.scoped` + `Effect.runPromiseExit`: releases ran LIFO (`acquire-A, acquire-B, release-B, release-A`) on success, typed `Effect.fail`, and `Effect.die`; Exit failure distinguished `hasFails:true, hasDies:false` vs `hasFails:false, hasDies:true`; `Cause.pretty` included the original error/cause. Exit shape in 4.2.1 is `{_tag:"Success"|"Failure"}`; typed failures are not JS `Error` unless failed with one; boundary should fail with Error or map Cause explicitly.
- Cost: effect 4.2.1 package is 86 MB unpacked, zero dependencies, import ~215 ms; pi-schema package 1.1 MB unpacked, zero deps, import ~0.1 ms; Ajv 2.3 MB unpacked. Lead selected Effect 4.x + Ajv 8.x for `./schema`.

### 3.3 Official ATIF v2.0 schemas and Python validator on synthetic positives/negatives

Official files at commit `8fae085…`; CLI `atif 2.0.0` via uv Python 3.12. Fixtures generated from the public control snapshot (§1) with metadata only, plus a phase example and a fixture matching durable-owner-max's frozen shape. Commands in §8.4.

Positive documents:
- `positive.atif.jsonl` (14 lines): meta + session + main trajectory `1` + steps + fork trajectory `19` (`parent_trajectory_id:"1"`, `parent_reason:"fork"`) with steps; metadata-only steps omit content/arguments/output; actions for tool calls; tool results joined into actions (`errored`, extension); compaction/reset as system steps with extension metadata; error-placeholder assistant omits metrics; `final_metrics` omits `total_cost_usd`/`cost_source` (all-or-nothing; error step counts as an LLM call without cost); audit facts/ledger/tasks/phases/source proof in namespace `https://github.com/VanDalkvist/pi-durable-audit/schema/audit/v1`. Official strict validator: **0 findings**.
- `phase-positive.atif.jsonl`: 5 steps, task phase steps 1–3 (input → assistant tools → final completed stop) and follow-up steps 4–5 excluded, phase metrics only in extension; official strict validator: **0 findings**.
- `frozen-contract-positive.atif.jsonl` (frozen interface shape): no session record and no `session_id`; `meta.extensions[NS]`, `trajectory.extensions[NS]` (thread/phases/metrics/entries/tasks/ledger), `step.extensions[NS]`, `trajectory.agent = {"name":"unknown"}`, `Step.modified_fields` and `Action.modified_fields` as FieldModification objects; official strict validator: **0 findings**. With an array instead of `{redactions:[…]}` it reports `schema-violation: Expected FieldModification object at 'step.modified_fields.content', got list`; with non-string strategy it reports `Expected string at '…redactions[0].strategy'`.

Negative controls (official strict validator):
| Fixture | Official CLI result |
|---|---|
| bad `schema_version` (`ATIF-v1.9`) | ERROR `Invalid ATIF v2 meta.schema_version` |
| extra top-level Session field + unexpected trajectory field | ERROR `Unknown field 'extra' …`, `Unknown field 'trajectory.unexpectedField' …` |
| missing meta first + duplicate meta at end | ERROR line 1 must be meta; duplicate meta not allowed |
| step_id gap (1 then 3) | ERROR `Non-contiguous step_id 3 after 1` |
| `input_tokens: 1` with `cache_read 10 + cache_write 5` | ERROR `input_tokens (1) must be >= cache_read_tokens + cache_write_tokens (15)` |
| naive Pi mapping (`input_tokens: 100` instead of inclusive 115) | **accepted, 0 findings** (silent semantic undercount; producer must apply spec Pi formula) |
| `total_cost_usd` set despite error step missing cost | **accepted, 0 findings** (all-or-nothing rule not in schema/validator; producer/decoder rule needed) |
| `parent_trajectory_id` referencing missing parent | **accepted, 0 findings** (producer/decoder rule) |
| synthetic canary placed in `Step.content` and `Action.arguments` | **accepted, 0 findings** (ATIF permits content; metadata-only is producer allowlist + canary test, not schema enforcement) |

Node record-schema validation (pi-schema + official schema files) matched schema-level negatives only: bad version (1 invalid line), extra fields (2 invalid lines); positive, missing-meta-first, step-gap, non-inclusive tokens, naive tokens, cost gap, parent missing and privacy canary were all record-schema-valid (document/semantic rules need the decoder layer). Official conformance rules list (`conformance/rules.json`) includes `invalid-meta-header`, `invalid-schema-version`, `invalid-record-type`, `unknown-field`, `non-contiguous-step-id`, `non-inclusive-tokens`, `duplicate-record-id`, `duplicate-action-id`, `step-before-trajectory`, `session-after-trajectory`, `step-count-mismatch`, `lineage-cycle`, `chronology-inversion` (WARNING, fails `--strict`); it has no cost-rollup/dangling-parent/canary rule.

### 3.4 Ready plugins and analyzers

- **`arnim/pi-roam-session-breakdown` 0.1.2** (MIT, peer `pi-roam ^1.10.0`; files pulled to `/tmp` via raw GitHub). `durable.ts`/`usage.ts` are pure `node:sqlite` + type-only imports and were executed against the synthetic worker store. Output: `{ok:true, replies:2, different:false, toolCost:0.0003, backgroundCost:0.0007, backgroundTokens:61, unpriced:0}`, reply keys `[at, provider, model, agent, input, output, cacheRead, cacheWrite, cost]`. On mutated copies: row `$v=7` accepted; `record$v=2` rejected `Unsupported Durable record version`; schema v3 accepted (supports Chord 3/4); bad JSON rejected `malformed JSON`; dropped tasks table accepted. It is a hand-written private-layout SQL usage reader (`validateLayout`, `record$v` checks, JSON shape parsing); no entries/tasks/phases/metrics provenance, no metadata allowlist. Not reusable as the audit engine or dependency; its ledger-vs-entry difference idea is already covered by producer ledger facts.
- **`@tokscale/cli` 4.28.0** (MIT; wrapper package + optional platform binary `@tokscale/cli-darwin-arm64` ~24 MB). `tokscale --help` lists `--offline`, `--home`, `--json`, `--client pi`; `sessions --home` is unsupported. Source (`crates/tokscale-core/src/sessions/pi_roam.rs` at repo HEAD `92aa6de…`) reads `<home>/Library/Application Support/Pi/pis/<pi>/workers/<session>/store.sqlite` via raw SQL `JOIN "pi.harness.durable:entries"/"conversations"`, checks `MAX("$v","record$v")=1`, keeps assistant/toolResult messages with usage and positive timestamp, skips compaction/cache-warm/nested tool spend, never opens server store. Synthetic probe with fake `--home`: output `input 100, output 50, cacheRead 10, cacheWrite 5, reasoning 0, messageCount 2, cost 0.0033, totalMessages 2, totalCost 0.0033, duration 800 ms`. It misses ledger background (fork + tool + cache-warming/compaction; ledger models 105/56, fork 20/30, tool 1/2), tasks, phases and all provenance/coverage, and uses private SQL. Suitable only as an independent usage cross-check (no dependency, no engine).
- Other Pi Roam plugins from prior research (`forge.stats` live/main-only, `rcarmo.usage/telemetry` live ledger/external metrics, `allen.roamtap` live hook, `nicabar.otel` live OTLP, `kapdon/pi-roam-stats` no license) are not offline readers and were not adopted; no plugin was installed into the product.

### 3.5 Standards and vocabulary

- **OTel GenAI (`semantic-conventions-genai`, split from `@opentelemetry/semantic-conventions` 1.45.0)**: status Development; live spans/events/metrics (`gen_ai.client.inference.usage.input_tokens` including cached tokens, `output_tokens` including reasoning, `cache_read/cache_write`, `reasoning.output_tokens`, duration/tool-call metrics); content capture opt-in via `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`, default `NO_CONTENT`; no offline document schema or SQLite archive. Useful only as naming/units and content-policy vocabulary; not a transfer contract or storage.
- **Pi telemetry**: `DURABLE_TELEMETRY_SCHEMA`/`AI_TELEMETRY_SCHEMA` describe live span/metric contracts (IDs/control metadata, no content); `chord/telemetry-sqlite` is a buffered live telemetry store, not enabled in Pi Roam 1.12.0 and not historical evidence.
- **JSON Schema 2020-12** describes structure, not metric semantics (confirmed by ATIF probes: schema accepts naive tokens/cost gaps): the audit semantics are owned by the producer engine and extension Schema; the wire structure uses the official ATIF schema + generated extension schema.
- **RFC 8785 canonical JSON (`canonicalize` 5.1.0, Apache-2.0) vs baseline `canonicalJson`**: identical output on valid JSON keys/numbers/strings/unicode/RFC-8785 example; baseline silently emits `null` for `NaN`/`Infinity`, `{}` for a `Date`, and `"\ud800"` for a lone surrogate, while canonicalize throws `NaN is not allowed` / `Infinity is not allowed` / `Lone surrogate is not allowed` (Date becomes ISO string; both drop `undefined` properties/functions; both throw on BigInt/cycles). Recommendation: guard input with the Effect JSON schema then call canonicalize (or the frozen `canonicalJson` with explicit validation); do not hash arbitrary JS values silently.

### 3.6 Comparison on the same positive example and counterexample

Example: public synthetic control snapshot (`pi-durable-controls.json`) with compaction/reset/fork/error placeholder/tool calls/nested incomplete/task rows/ledger; counterexample: same document with a semantic violation (naive non-inclusive token value, or cost rollup gap/canary, plus structural negatives above).

| Candidate | On positive | On counterexample | Verdict |
|---|---|---|---|
| ATIF v2.0 official schema + Python validator | Metadata-only trajectory + extension validates strict; fork lineage and steps native; no content required | Rejects structural errors; accepts naive tokens/cost gap/parent gap/canary (rules outside schema) | **Adopt** as transfer format with producer allowlist, extension, and documented decoder rules |
| ATIF native fields alone (no extension) | Loses phases, tasks, ledger separation, coverage/basis/address/method; cannot put cumulative ledger into FinalMetrics without double counting/invented times | Unknown/partial cannot be distinguished from omission | Reject alone; use documented extension namespace |
| Effect Schema + JSON Schema 2020-12 (lead choice) | Single source for audit extension; strict decode; generated schema validated by Ajv/pi-schema; no value echo | Rejects extra/malformed fields; semantic cross-field rules require explicit checks | **Adopt** for extension contract/validation; align one Effect version |
| Pi Durable `UsageDoc` | Exact cumulative ledger and per-conversation split, fork zero-start, session sum verified | No time/count/cause; includes background spend; cannot back entries/tasks/phases | Read as separate ledger fact in extension, never as step/phase total |
| Old `arc-loop-audit.snapshot`/projection (ab5b2af) | Historical controls only | Custom name/semantics; hand validators; would be a second engine/API | **Do not publish** as new contract; analytics move to producer |
| tokscale / arnim plugin | Usage numbers on synthetic store | Usage-only, private SQL schema, skip ledger background, no metadata/tasks/phases | Cross-check/reference only; no dependency/engine |
| OTel GenAI / Pi telemetry | Vocabulary/units/content policy | No offline document or validator | Names/units only; no live exporter now |
| `canonicalize` RFC 8785 | Same canonical bytes as baseline for valid JSON | Rejects invalid JSON values instead of silently mangling | Adopt with schema guard; verify frozen-map hashes on controls |

## 4. What to delete / displace (baseline `ab5b2af` ledger)

Baseline files (all public, `VanDalkvist/arc-loop-audit@ab5b2af`): `modules/pi-reader/src/sqlite-gate.mjs` (243 lines), `read-metadata-sql.mjs` (198), `chord-delta.mjs` (150), `read-durable.mjs` (227), `source.mjs` (155), `projection.mjs` (475), `options.mjs` (84), `snapshot.mjs` (102), `constants.mjs` (136), `errors.mjs` (31), `modules/pi-reader/index.mjs` (79), `offline.mjs` (114), `modules/pi-reader/package.json` + lock; `modules/projection/index.mjs` (1225) analytics/validation; `modules/project-tool/schema.mjs` (206) hand schema; `modules/release/index.mjs` (124) allowlist check.

- **Delete in `arc-loop-audit` (owner: audit-plugin-max/audit-map-impl-max) after transfer:** entire `modules/pi-reader/**` + Pi dependencies/package/lock + `./pi-reader` export; the Pi session analytics engine `modules/projection/**` (all counts/tool pairs/usage/cost/tasks/time/phase computations) so no second engine remains; hand-written snapshot validation replaced by the public `pi-durable-audit/schema` decoder (or generated schema) without re-describing fields. Keep only Arc Loop consumption/comparison: `modules/report/**` (frozen map, renderer), strict sensor adapter, release/integration updated to ATIF, historical control examples.
- **Do not port into `pi-durable-audit`:** raw SQL schema/row-version gate, Chord delta decoder, metadata-SQL fallback, hand-written snapshot validator, duplicate analytics in consumer, independent neutral custom format. Replace reader with public Pi Durable 1.12.0 read-only composition; replace validator with official ATIF schema + Effect Schema extension; replace HTML? (no UI here).
- **Retained/displaced inside producer:** reader edge still needs explicit path/allowlist/bounds, WAL-safe copy into private dir under Effect Scope, refusal of server paths/directories/auto-discovery, and `ReadOnlySession`/read-only use; all raw record shaping moves from SQL to public API; canonical JSON via RFC 8785 or validated `canonicalJson`.
- **Reference-only, not dependency:** `arnim.session-breakdown` (usage reconciliation idea), `tokscale` (external cross-check), `pi-roam-session-format` (checklist), OTel GenAI names/units, Pi telemetry schemas, old baseline controls. No `@tokscale/*`, `pi-schema`, or plugin dependency is required by the frozen interface (pi-schema was only probed as an alternative).

## 5. Concrete losses / conflicts escalated to main (not silently substituted)

1. **ATIF has no native task/phase/ledger/coverage/basis/address/method.** They must live in the documented extension namespace; native Step/Final metrics stay whole-trajectory. Phase boundaries are producer-owned extension facts (`input-to-first-final-stop-v1`), not standard ATIF fields.
2. **ATIF requires `trajectory.agent.name` (non-empty).** Offline worker metadata may lack agent identity/name; frozen interface emits `{"name":"unknown"}` (verified accepted) rather than inventing names/models. Session/user names in server store are unavailable and must not be opened.
3. **Token accounting differs.** Pi `Usage.input` excludes cache; ATIF requires inclusive `input_tokens = Pi.input + cacheRead + cacheWrite`, `output_tokens` inclusive of `reasoning`. Naive mapping (`input_tokens=100` instead of 115) passes the official validator silently. Standard ATIF fields lose the `cacheWrite1h` split; raw Pi usage is preserved in the extension.
4. **All-or-nothing cost.** A trajectory with any counted LLM-calling step without measured cost (error placeholder with zero usage) cannot carry `total_cost_usd`/`cost_source` in standard `FinalMetrics`; the control snapshot must omit it even though other steps have cost 0.0033. Official validator does not detect violations; producer/decoder rule required. Detailed totals stay extension facts with state/coverage (never measured zero for placeholders; payment stays unknown).
5. **Official ATIF JSON Schema is record-level only; no official Node validator.** Python SDK 2.0.0 requires Python ≥3.12 (CLI works via uv); TypeScript SDK is planned. Node decoder must add document/semantic rules from `conformance/rules.json` and be compared with official CLI; official validator itself misses dangling `parent_trajectory_id`, cost rollup, naive tokens and content.
6. **Metadata-only is not schema-enforced.** ATIF permits content/arguments/output and arbitrary extensions; the strict validator accepted a synthetic canary in `Step.content`/`Action.arguments`. Privacy depends on the producer allowlist, omission/redaction metadata, and canary tests. `modified_fields` values must be FieldModification objects `{redactions:[…]}`, not arrays.
7. **Clean Pi Durable public surface loses guarantees:** public read-only reads ignore per-row `$v`/`record$v` and `staging` table state (old row-version gate from ab5b2af cannot be preserved without SQL, which ISC-1 forbids); old/new/incomplete store schemas are detected only as `attempt to write a readonly database` (same class as empty file) vs corrupt `file is not a database`/`database disk image is malformed`/`SyntaxError`; `storeSchemaVersion` cannot be read without SQL (do not fabricate 4); standalone Durable has no working public `mode:"read-only"` path; cross-format opens mutate writable copies; read-only open creates `-wal`/`-shm` sidecars (working dir must be writable private temp).
8. **Dependency/interface risks to verify at candidate:** Effect 4.2.1 (consumer pin) vs `effect@4.*`/4.2.2 — ensure one deduped copy in clean consumer; `./schema` must have zero `@earendil-works/*` imports and Pi peers must not install for consumer (`npm pack`, clean temp install, inspect `npm ls`); Ajv findings must not leak data values; official schema vendoring must carry Apache-2.0 attribution.

## 6. Not verified / limitations

- No real Pi Roam database, live worker, server store, real session or user data was opened; all Pi Durable/ATIF fixtures are synthetic. Real snapshot verification remains the owner's step.
- Effect 4.2.2 was not probed (only 4.2.1); Ajv was used at 8.21.0; frozen interface's actual implementation and clean-consumer test are pending durable-owner-max's candidate (review by durable-review-max).
- ATIF conformance was checked against the official Python CLI strict and official JSON Schema via Ajv/pi-schema on the synthetic fixtures listed here, not against the full official conformance corpus.
- Phase-boundary rule was tested only on constructed synthetic phases and the control snapshot (which has no final `stop`); real A/B boundary control belongs to producer/metrics tests.
- Tokscale probe used only the synthetic store placed in a fake home; no network/cloud submission and no real `~/.pi` data; `sessions --home` was unsupported.
- No npm publish, deploy, or other-repository edits were performed.

## 7. Reproduction commands (pinned, synthetic only)

All commands use a fresh temp root; no real data paths.

```sh
set -eu
W=/tmp/pi-audit-reuse
rm -rf "$W"; mkdir -p "$W"
```

### 7.1 Pi Durable 1.12.0 clean-surface probe

```sh
mkdir -p "$W/pi" && cd "$W/pi"
printf '{"name":"reuse-pi-probe","private":true,"type":"module"}\n' > package.json
npm install --ignore-scripts --no-audit --no-fund \
  @earendil-works/pi-durable@1.12.0 @earendil-works/chord@1.12.0 @earendil-works/pi-ai@1.12.0
cat > probe.mjs <<'EOF'
import { createHash } from "node:crypto";
import { copyFile, readFile, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Harness, createRegistry, recordUsage, UsageDoc } from "@earendil-works/pi-durable";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import { createModels } from "@earendil-works/pi-ai";
const DIR = process.argv[2] ?? "/tmp/pi-audit-reuse/pi/run"; const ctx = BACKGROUND_CONTEXT;
const sha = async (p) => createHash("sha256").update(await readFile(p)).digest("hex");
const errInfo = (e) => ({ name: e?.name, message: e?.message, code: e?.code, cause: e?.cause ? { name: e.cause.name, message: e.cause.message, code: e.cause.code } : undefined });
const clean = async (p) => { for (const s of ["", "-wal", "-shm", "-journal"]) await rm(p + s, { force: true }); };
async function openWriter(path) {
  const db = await openNodeSqliteDatabase(path);
  const store = await openStore(sqliteBackend(db), ctx, { outbox: false });
  const storage = await StoreStorage.open(store, "pi.harness.durable", ctx);
  const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry() }, ctx);
  return { db, store, harness, async close() { try { await harness.close(ctx); } catch {} try { await store.close(ctx); } catch {} try { await db.close(); } catch {} } };
}
async function openReadOnly(path) {
  const db = await openNodeSqliteDatabase(path, { mode: "read-only" });
  const store = await openStore(sqliteBackend(db), ctx, { outbox: false });
  const storage = await StoreStorage.open(store, "pi.harness.durable", ctx);
  const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry(), readOnly: true }, ctx);
  return { db, store, harness, async close() { try { await harness.close(ctx); } catch {} try { await store.close(ctx); } catch {} try { await db.close(); } catch {} } };
}
async function build(path) {
  await clean(path); const w = await openWriter(path); const { harness } = w; const now = 1766900000000;
  const main = await harness.root(ctx); await harness.createConversation({ ownership: { kind: "ownerless" } }, ctx);
  const ids = await harness.commit(async (tx) => {
    const sys = await tx.appendEntry(main.id, { kind: "pi.system", model: [{ role: "system", content: "SYNTH_SYSTEM", sections: { alpha: "SYNTH_SECTION", beta: null }, toolsAdded: [{ name: "bash", description: "d", parameters: {} }], timestamp: now }] });
    const user = await tx.appendEntry(main.id, { kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: "SYNTH_USER" }, { type: "image", data: "SYNTH_IMAGE", mimeType: "image/png" }], timestamp: now + 10 }] });
    await tx.appendEntry(main.id, { kind: "pi.harness.input", model: [{ role: "user", content: "SYNTH_INPUT", timestamp: now + 20 }], data: { author: { kind: "subagent", conversation: "conv-synth", name: "SYNTH_SUBAGENT", outcome: "answered" } } });
    const assistant = await tx.appendEntry(main.id, { kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "SYNTH_ASSISTANT" }, { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "SYNTH_ARGS" } }], api: "openai-completions", provider: "synthetic-provider", model: "synthetic-model", stopReason: "toolUse", usage: { input: 100, output: 50, cacheRead: 10, cacheWrite: 5, reasoning: 7, totalTokens: 165, cost: { input: 0.001, output: 0.002, cacheRead: 0.0001, cacheWrite: 0.0002, total: 0.0033, totalFromProvider: false } }, timestamp: now + 1000, durationMs: 800 }] });
    return { sys: sys.id, user: user.id, assistant: assistant.id };
  }, ctx);
  const fork = await harness.commit((tx) => tx.forkConversation(main.id, ids.assistant, { ownership: { kind: "ownerless" } }), ctx);
  await harness.commit(async (tx) => {
    await tx.appendEntry(main.id, { kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "call-1", toolName: "bash", content: [{ type: "text", text: "SYNTH_RESULT" }], nestedCalls: { calls: [{ id: "call-1/1", name: "bash", argumentsBytes: 10, status: "ok", durationMs: 12 }], complete: false }, isError: false, timestamp: now + 2000, durationMs: 950 }], data: { diagnostics: [{ code: "SYNTH_DIAG" }] } });
    await tx.appendEntry(main.id, { kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "SYNTH_ERR" }], api: "openai-completions", provider: "synthetic-provider", model: "synthetic-model", stopReason: "error", errorMessage: "SYNTH_ERROR", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: now + 3000, durationMs: 120 }] });
    await tx.appendEntry(main.id, { kind: "pi.compaction", head: ids.sys, model: [{ role: "user", content: "SYNTH_SUMMARY", timestamp: now + 4000 }], data: { reason: "threshold" } });
    await tx.appendEntry(main.id, { kind: "pi.reset", model: [{ role: "user", content: "SYNTH_HANDOFF", timestamp: now + 5000 }] });
    await tx.appendEntry(main.id, { kind: "pi.reset" });
    await recordUsage(tx, main.id, "models", "synthetic-provider/synthetic-model", { input: 100, output: 50, cacheRead: 10, cacheWrite: 5, reasoning: 7, totalTokens: 165, cost: { input: 0.001, output: 0.002, cacheRead: 0.0001, cacheWrite: 0.0002, total: 0.0033, totalFromProvider: false } });
    await recordUsage(tx, main.id, "tools", "bash", { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { input: 0.0001, output: 0.0002, cacheRead: 0, cacheWrite: 0, total: 0.0003 } });
    return null;
  }, ctx);
  await harness.commit((tx) => tx.appendEntry(fork.id, { kind: "pi.user", model: [{ role: "user", content: "SYNTH_FORK", timestamp: now + 6000 }] }), ctx);
  await harness.commit((tx) => tx.createSubmission({ conversationId: main.id, type: "write", status: "done", entry: ids.user }), ctx);
  await harness.commit(async (tx) => {
    await recordUsage(tx, main.id, "models", "synthetic-provider/synthetic-model", { input: 5, output: 6, cacheRead: 0, cacheWrite: 0, totalTokens: 11, cost: { input: 0.0001, output: 0.0002, cacheRead: 0, cacheWrite: 0, total: 0.0004, totalFromProvider: false } });
    await recordUsage(tx, fork.id, "models", "synthetic-provider/synthetic-model", { input: 20, output: 30, cacheRead: 0, cacheWrite: 0, totalTokens: 50, cost: { input: 0.0001, output: 0.0002, cacheRead: 0, cacheWrite: 0, total: 0.0003 } });
  }, ctx);
  await w.close(); return { mainId: main.id, forkId: fork.id };
}
async function read(path) {
  const r = await openReadOnly(path);
  try {
    const convs = await r.harness.commit(async (tx) => (await tx.scanConversations({ order: "ascending" }, 10)).items.map(c => ({ id: c.id, parent: c.parent?.conversationId ?? null })), ctx);
    const threads = [];
    for (const c of convs) {
      const h = await r.harness.conversation(c.id, ctx); const entries = [];
      let cur; while (true) { const p = await h.entries({ order: "ascending" }, 50, cur, ctx); entries.push(...p.items); if (p.next === undefined) break; cur = p.next; }
      const ledger = await r.harness.snapshot(UsageDoc, c.id, ctx);
      threads.push({ id: c.id, parent: c.parent, entries: entries.length, own: entries.filter(e => e.conversationId === c.id).length, kinds: entries.map(e => e.kind), ledger });
    }
    const usage = await r.harness.usage(ctx);
    let writeErr, resumeErr;
    try { const h = await r.harness.conversation(1, ctx); await h.commit(async (tx) => tx.appendEntry(1, { kind: "pi.user", model: [{ role: "user", content: "X", timestamp: 1 }] }), ctx); } catch (e) { writeErr = errInfo(e); }
    try { r.harness.resume(); } catch (e) { resumeErr = errInfo(e); }
    return { threads, usage, writeErr, resumeErr };
  } finally { await r.close(); }
}
const DIR = process.argv[2]; await mkdir(DIR, { recursive: true });
const store = join(DIR, "worker.sqlite"); const built = await build(store);
const h0 = await sha(store); const read0 = await read(store); const h1 = await sha(store);
console.log(JSON.stringify({ stage: "worker-readonly", built, sameHash: h0 === h1, files: await readdir(DIR), read: read0 }, null, 2));
async function mutateCase(label, fn) {
  const p = join(DIR, label + ".sqlite"); await copyFile(store, p); await rm(p + "-wal", { force: true }); await rm(p + "-shm", { force: true });
  if (fn) { const d = new DatabaseSync(p); try { fn(d); } finally { d.close(); } }
  const b = await sha(p);
  try { const r = await read(p); console.log(JSON.stringify({ case: label, ok: true, sameHash: b === await sha(p), threads: r.threads.map(t => ({ id: t.id, entries: t.entries })) })); }
  catch (e) { console.log(JSON.stringify({ case: label, ok: false, sameHash: b === await sha(p), error: errInfo(e) })); }
}
await mutateCase("schema-v3", d => d.prepare("UPDATE chord_store_schema SET version = 3").run());
await mutateCase("schema-v5", d => d.prepare("UPDATE chord_store_schema SET version = 5").run());
await mutateCase("drop-tasks", d => d.exec('DROP TABLE "pi.harness.durable:tasks"'));
await mutateCase("row-v-mismatch", d => d.exec('UPDATE "pi.harness.durable:entries" SET "$v" = 7'));
await mutateCase("record-v-mismatch", d => d.exec('UPDATE "pi.harness.durable:entries" SET "record$v" = 2'));
await mutateCase("bad-json", d => d.exec('UPDATE "pi.harness.durable:entries" SET record = \'{bad\' WHERE id = (SELECT MIN(id) FROM "pi.harness.durable:entries")'));
for (const [label, content] of [["empty-file", ""], ["non-sqlite", "not a sqlite file\n"]]) {
  const p = join(DIR, label + ".sqlite"); await writeFile(p, content);
  try { await read(p); } catch (e) { console.log(JSON.stringify({ case: label, ok: false, error: errInfo(e) })); }
}
EOF
node probe.mjs "$W/pi/run" > "$W/pi/worker.out" 2>&1; tail -30 "$W/pi/worker.out"
```

Standalone and cross-format probe (separate script; same temp node_modules):
```sh
cd "$W/pi"
cat > standalone.mjs <<'EOF'
import { copyFile, readFile, readdir, rm, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Harness, createRegistry, recordUsage, UsageDoc } from "@earendil-works/pi-durable";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai";
const DIR = process.argv[2]; const ctx = BACKGROUND_CONTEXT;
const sha = async p => createHash("sha256").update(await readFile(p)).digest("hex");
const errInfo = e => ({ name: e?.name, message: e?.message, code: e?.code });
const tables = p => new DatabaseSync(p, { readOnly: true }).prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
await mkdir(DIR, { recursive: true });
const sp = join(DIR, "standalone.sqlite");
let st = await openNodeSqliteStorage(sp);
let h = await Harness.open(st, { models: createModels(), registry: createRegistry() }, ctx);
const root = await h.root(ctx);
await h.commit(async tx => {
  await tx.appendEntry(root.id, { kind: "pi.user", model: [{ role: "user", content: "SYNTH_U", timestamp: 1766900000000 }] });
  await tx.appendEntry(root.id, { kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "SYNTH_A" }], api: "openai-completions", provider: "synthetic-provider", model: "synthetic-model", stopReason: "stop", usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0.0001, output: 0.0002, cacheRead: 0, cacheWrite: 0, total: 0.0003, totalFromProvider: false } }, timestamp: 1766900000100, durationMs: 50 }] });
  await recordUsage(tx, root.id, "models", "synthetic-provider/synthetic-model", { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0.0001, output: 0.0002, cacheRead: 0, cacheWrite: 0, total: 0.0003, totalFromProvider: false } });
  return null;
}, ctx);
await h.close(ctx);
console.log(JSON.stringify({ standaloneTables: tables(sp), schema: new DatabaseSync(sp, { readOnly: true }).prepare("SELECT * FROM durable_schema").all() }));
for (const [label, opts] of [["standalone-readonly-mode", { mode: "read-only" }], ["standalone-writable-readonly-harness", undefined]]) {
  const cp = join(DIR, label + ".sqlite"); await copyFile(sp, cp); for (const s of ["-wal","-shm"]) await rm(cp + s, { force: true });
  const before = await sha(cp);
  try {
    const s = await openNodeSqliteStorage(cp, opts);
    const hh = await Harness.open(s, { models: createModels(), registry: createRegistry(), readOnly: true }, ctx);
    const n = await hh.commit(async tx => (await tx.scanConversations({ order: "ascending" }, 10)).items.length, ctx);
    let writeErr; try { const c = await hh.conversation(1, ctx); await c.commit(async tx => tx.appendEntry(1, { kind: "pi.user", model: [{ role: "user", content: "X", timestamp: 1 }] }), ctx); } catch (e) { writeErr = errInfo(e); }
    await hh.close(ctx); await s.close();
    console.log(JSON.stringify({ case: label, ok: true, conversations: n, sameHash: before === await sha(cp), writeErr }));
  } catch (e) { console.log(JSON.stringify({ case: label, ok: false, error: errInfo(e), sameHash: before === await sha(cp) })); }
}
// cross-format hazards
const wp = process.argv[3];
for (const [label, fn] of [
  ["worker-as-standalone-writable", async () => { const cp = join(DIR, "wa.sqlite"); await copyFile(wp, cp); for (const s of ["-wal","-shm"]) await rm(cp + s, { force: true }); const b = await sha(cp); const tb = tables(cp); const s = await openNodeSqliteStorage(cp); const hh = await Harness.open(s, { models: createModels(), registry: createRegistry(), readOnly: true }, ctx); const n = await hh.commit(async tx => (await tx.scanConversations({ order: "ascending" }, 10)).items.length, ctx); await hh.close(ctx); await s.close(); return { conversations: n, sameHash: b === await sha(cp), tablesAdded: tables(cp).filter(t => !tb.includes(t)) }; }],
  ["standalone-as-worker-readonly", async () => { const db = await openNodeSqliteDatabase(sp, { mode: "read-only" }); try { const store = await openStore(sqliteBackend(db), ctx, { outbox: false }); try { await StoreStorage.open(store, "pi.harness.durable", ctx); return "opened"; } finally { await store.close(ctx); } } finally { await db.close(); } }],
]) { try { console.log(JSON.stringify({ case: label, ok: true, result: await fn() })); } catch (e) { console.log(JSON.stringify({ case: label, ok: false, error: errInfo(e) })); } }
EOF
node standalone.mjs "$W/pi/run2" "$W/pi/run/worker.sqlite" > "$W/pi/standalone.out" 2>&1; cat "$W/pi/standalone.out"
```

### 7.2 Effect 4.2.1 Schema/Scope, Ajv/pi-schema, canonicalize

```sh
mkdir -p "$W/effect" "$W/std"
cd "$W/effect"; printf '{"name":"reuse-effect-probe","private":true,"type":"module"}\n' > package.json
npm install --ignore-scripts --no-audit --no-fund effect@4.2.1
cd "$W/std"; printf '{"name":"reuse-std-probe","private":true,"type":"module"}\n' > package.json
npm install --ignore-scripts --no-audit --no-fund ajv@8.21.0 canonicalize@5.1.0 @earendil-works/pi-schema@1.12.0
du -sh "$W/effect/node_modules/effect" "$W/std/node_modules/@earendil-works/pi-schema" "$W/std/node_modules/ajv" "$W/std/node_modules/canonicalize"
```

Effect Schema/Scope probe (writes generated JSON Schema for Ajv/pi-schema):
```sh
cd "$W/effect"
cat > probe.mjs <<'EOF'
import { writeFileSync } from "node:fs";
import { Schema as S, Effect, Exit, Cause } from "effect";
const strict = { onExcessProperty: "error" };
const text = S.String.check(S.isBetweenLength(1, 64));
const usage = S.Struct({ input: S.Finite.check(S.isGreaterThanOrEqualTo(0)), output: S.Finite.check(S.isGreaterThanOrEqualTo(0)), cacheRead: S.Finite.check(S.isGreaterThanOrEqualTo(0)), costTotal: S.Finite.check(S.isGreaterThanOrEqualTo(0)), costSource: S.Literals(["provider-reported", "catalog-estimate", "unknown"]) });
const entry = S.Struct({ id: text, kind: S.Literals(["pi.user", "pi.assistant", "pi.tool-result", "pi.harness.input", "pi.compaction", "pi.reset", "pi.system", "unknown"]), timestamp: S.Union([S.Finite.check(S.isGreaterThanOrEqualTo(0)), S.Null]), stopReason: S.optionalKey(S.Union([S.String.check(S.isPattern(/^[a-z-]{1,32}$/u)), S.Null])), usage: S.optionalKey(usage) });
const thread = S.Struct({ id: text, parentId: S.Union([text, S.Null]), entries: S.Array(entry).check(S.isMaxLength(500)), ledger: S.optionalKey(S.Union([S.Struct({ models: S.Record(S.String, usage), tools: S.Record(S.String, usage) }), S.Null])) });
export const AuditDoc = S.Struct({ schema: S.Literal("pi-durable-audit.audit"), schemaVersion: S.Literal(1), status: S.Literals(["ok", "partial", "unsupported"]), issues: S.Array(S.Struct({ code: S.String.check(S.isPattern(/^[A-Z0-9_]{2,48}$/u)) })).check(S.isMaxLength(64)), threads: S.Array(thread).check(S.isMaxLength(16)) }).annotate({ identifier: "PiDurableAudit" });
const doc = S.toJsonSchemaDocument(AuditDoc, strict);
writeFileSync("/tmp/pi-audit-reuse/std/generated.schema.json", JSON.stringify({ $schema: "https://json-schema.org/draft/2020-12/schema", ...doc.schema, $defs: doc.definitions }, null, 2));
const positive = { schema: "pi-durable-audit.audit", schemaVersion: 1, status: "partial", issues: [{ code: "MISSING_THREAD" }], threads: [{ id: "1", parentId: null, entries: [{ id: "7", kind: "pi.user", timestamp: 1 }, { id: "8", kind: "pi.assistant", timestamp: 2, stopReason: "stop", usage: { input: 100, output: 50, cacheRead: 10, costTotal: 0.0033, costSource: "catalog-estimate" } }] }] };
const CANARY = "CANARY_SECRET_VALUE_9f2a";
const negatives = { "extra-top": { ...positive, extra: CANARY }, "extra-nested": { ...positive, threads: [{ ...positive.threads[0], entries: [{ ...positive.threads[0].entries[0], extra: CANARY }] }] }, "bad-status": { ...positive, status: CANARY }, "negative": { ...positive, threads: [{ ...positive.threads[0], entries: [{ ...positive.threads[0].entries[0], usage: { input: -1, output: 0, cacheRead: 0, costTotal: 0, costSource: "unknown" } }] }] }, "pattern": { ...positive, threads: [{ ...positive.threads[0], entries: [{ ...positive.threads[0].entries[0], stopReason: "Bad!" }] }] }, "missing": { schema: "pi-durable-audit.audit", schemaVersion: 1, issues: [], threads: [] }, "version": { ...positive, schemaVersion: 2 }, "malformed": { ...positive, threads: [{ ...positive.threads[0], entries: [{ id: 1 }] }] } };
const decode = S.decodeUnknownResult(AuditDoc, strict); const out = {};
for (const [k, v] of Object.entries({ positive, ...negatives })) { const r = decode(v); const ok = r._tag === "Success"; const msg = ok ? "" : String(r.failure?.message ?? ""); out[k] = { ok, echo: msg.includes(CANARY), msg: msg.slice(0, 100) }; }
console.log(JSON.stringify({ keys: Object.keys(doc), dialect: doc.dialect, results: out }, null, 2));
const events = []; const program = (fail, die) => Effect.scoped(Effect.gen(function* () { yield* Effect.acquireRelease(Effect.sync(() => { events.push("acquire-A"); return "A"; }), () => Effect.sync(() => { events.push("release-A"); })); yield* Effect.acquireRelease(Effect.sync(() => { events.push("acquire-B"); return "B"; }), () => Effect.sync(() => { events.push("release-B"); })); if (fail) { if (die) return yield* Effect.die(new Error("SYNTH_DEFECT")); return yield* Effect.fail({ _tag: "UnsupportedSchema", cause: new Error("SYNTH_CAUSE") }); } return "ok"; }));
const ok = await Effect.runPromiseExit(program(false, false)); const fail = await Effect.runPromiseExit(program(true, false)); const die = await Effect.runPromiseExit(program(true, true));
const d = e => e._tag === "Failure" ? { tag: e._tag, hasFails: Cause.hasFails(e.cause), hasDies: Cause.hasDies(e.cause), pretty: String(Cause.pretty(e.cause)).slice(0, 120) } : { tag: e._tag, value: e.value };
console.log(JSON.stringify({ events, ok: d(ok), fail: d(fail), die: d(die) }, null, 2));
EOF
node probe.mjs > "$W/effect/out.json" 2>&1; head -60 "$W/effect/out.json"
```

Ajv/pi-schema/canonicalize probe (uses generated schema above; ATIF schema section adds official schema files):
```sh
cd "$W/std"
cat > probe.mjs <<'EOF'
import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import canonicalize from "canonicalize";
import { compile } from "@earendil-works/pi-schema";
const schema = JSON.parse(readFileSync("/tmp/pi-audit-reuse/std/generated.schema.json", "utf8"));
const positive = { schema: "pi-durable-audit.audit", schemaVersion: 1, status: "partial", issues: [{ code: "MISSING_THREAD" }], threads: [{ id: "1", parentId: null, entries: [{ id: "7", kind: "pi.user", timestamp: 1 }, { id: "8", kind: "pi.assistant", timestamp: 2, stopReason: "stop", usage: { input: 100, output: 50, cacheRead: 10, costTotal: 0.0033, costSource: "catalog-estimate" } }] }] };
const CANARY = "CANARY_SECRET_VALUE_9f2a";
const negatives = { "extra-top": { ...positive, extra: CANARY }, "bad-status": { ...positive, status: CANARY }, "negative": { ...positive, threads: [{ ...positive.threads[0], entries: [{ ...positive.threads[0].entries[0], usage: { input: -1, output: 0, cacheRead: 0, costTotal: 0, costSource: "unknown" } }] }] }, "missing": { schema: "pi-durable-audit.audit", schemaVersion: 1, issues: [], threads: [] }, "version": { ...positive, schemaVersion: 2 } };
const ajv = new Ajv2020({ allErrors: true, strict: false }); const av = ajv.compile(schema); const ps = compile(schema);
const out = {}; for (const [k, v] of Object.entries({ positive, ...negatives })) { const a = av(v); const pe = ps.errors(v); out[k] = { ajvOk: a, piOk: pe.length === 0, ajvEcho: JSON.stringify(av.errors ?? []).includes(CANARY), piEcho: JSON.stringify(pe).includes(CANARY) }; }
console.log(JSON.stringify({ ajvPi: out }, null, 2));
function sortValue(v) { if (Array.isArray(v)) return v.map(sortValue); if (v !== null && typeof v === "object") { const o = {}; for (const k of Object.keys(v).sort()) o[k] = sortValue(v[k]); return o; } return v; }
const base = v => JSON.stringify(sortValue(v));
const valid = { keys: { b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }, nums: { negZero: -0, big: 1e21, small: 1e-7, third: 1 / 3, int: 1.0 }, strings: { ctrl: "\u0000\u001f", quote: 'a"b\\c', lineSep: "\u2028", unicode: "é😀" }, jcs: { numbers: [333333333.33333329, 1E30, 4.50, 2e-3, 1e-27], string: "€$\u000F\u000A\u0009\"\\/", literals: [null, true, false] } };
const canon = {}; for (const [k, v] of Object.entries(valid)) { const b = base(v), c = canonicalize(v); canon[k] = { equal: b === c }; }
const invalid = { nan: { x: NaN }, inf: { x: Infinity }, date: { d: new Date("2026-12-28T00:00:00Z") }, lone: { s: "\ud800" } }; const inv = {};
for (const [k, v] of Object.entries(invalid)) { let b, c; try { b = base(v); } catch (e) { b = { error: e.message }; } try { c = canonicalize(v); } catch (e) { c = { error: e.message }; } inv[k] = { baseline: b, rfc8785: c }; }
console.log(JSON.stringify({ canonical: canon, invalid: inv }, null, 2));
EOF
node probe.mjs > "$W/std/out.json" 2>&1; head -80 "$W/std/out.json"
```

### 7.3 Official ATIF v2.0 schema/tools and positive/negative fixtures

```sh
mkdir -p "$W/atif" && cd "$W/atif"
git clone -q https://github.com/harbor-framework/atif atif-repo
git -C atif-repo checkout -q 8fae085020bd737a3fc712cfbcae032cb8433c49
sha256sum atif-repo/spec/v2.0/schema/*.schema.json
curl -sL https://raw.githubusercontent.com/VanDalkvist/arc-loop-audit/2d4a796eccd2b73e09091fb5da279b8d46fe3328/docs/research/2026-12-28/control-examples/pi-durable-controls.json -o controls.json
sha256sum controls.json   # expect 38a3ad1d956530a0874766412f42adbdc970b995bf99eb9ab08121fe76bfeb6c
# Official CLI (Python >=3.12 through uv; downloads/runs pydantic extra in uv cache)
cd atif-repo/sdks/python && uv run --quiet --python 3.12 --with pydantic atif --version
```

Fixture generator (metadata-only mapping of the public control snapshot; `NS` is the frozen extension namespace; produces `positive.atif.jsonl` and the 9 negatives used above; paste into `$W/atif/build-docs.mjs`, adjusting the controls path to `$W/atif/controls.json` and output dir to `$W/atif/docs`):
```js
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const OUT = "/tmp/pi-audit-reuse/atif/docs"; mkdirSync(OUT, { recursive: true });
const snap = JSON.parse(readFileSync("/tmp/pi-audit-reuse/atif/controls.json", "utf8")).syntheticPortableSnapshot;
const NS = "https://github.com/VanDalkvist/pi-durable-audit/schema/audit/v1";
const SESSION = "synthetic-session";
const iso = (ms) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : undefined);
const clean = (o) => { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };
const meta = (version = "ATIF-v2.0", documentType = "trajectories") => ({ type: "meta", meta: { schema_version: version, document_type: documentType } });
const mapStop = (r) => ({ toolUse: "tools", error: "errored", stop: "completed", aborted: "cancelled", length: "max_tokens" }[r] ?? r);
const mapCompaction = (r) => ({ manual: "manual", threshold: "limit", overflow: "limit" }[r] ?? "limit");
function mapMetrics(u) {
  if (!u || (u.totalTokens === 0 && u.input === 0 && u.output === 0 && u.cacheRead === 0 && u.cacheWrite === 0)) return undefined;
  return clean({ input_tokens: u.input + u.cacheRead + u.cacheWrite, output_tokens: u.output, cache_read_tokens: u.cacheRead, cache_write_tokens: u.cacheWrite, reasoning_tokens: typeof u.reasoning === "number" ? u.reasoning : undefined, cost_usd: u.costTotal, cost_source: u.totalFromProvider === true ? "reported" : "estimated" });
}
const rawUsage = (u) => u ? clean({ input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, reasoning: u.reasoning, totalTokens: u.totalTokens, costTotal: u.costTotal, totalFromProvider: u.totalFromProvider }) : null;
const auditBase = (extra = {}) => ({ schema: "pi-durable-audit.atif-extension", schemaVersion: 1, privacy: { contentPolicy: "metadata-only-allowlist" }, ...extra });
const ext = (obj) => ({ [NS]: obj });
function buildPositive() {
  const lines = [meta(), { type: "session", session_id: SESSION, session: { extensions: ext({ schema: "pi-durable-audit.atif-extension", schemaVersion: 1, source: snap.source, issues: snap.issues, limits: snap.source?.bounds, privacy: { contentPolicy: "metadata-only-allowlist" } }) } }];
  const mainSteps = []; let stepId = 0; const actionsById = new Map();
  for (const e of snap.threads[0].entries) {
    if (e.kind === "pi.tool-result") {
      const action = actionsById.get(e.toolCallId);
      if (action) { if (typeof e.isError === "boolean") action.errored = e.isError; action.extensions = ext({ resultEntryId: e.id, kind: e.kind, toolName: e.toolName, durationMs: e.durationMs ?? null, nested: e.nested ?? null, startedAt: e.timestamp ?? null }); }
      continue;
    }
    stepId += 1;
    const step = { step_id: stepId, source: "system", start_time: iso(e.timestamp), end_time: iso(e.durationMs != null ? e.timestamp + e.durationMs : undefined) };
    if (e.kind === "pi.user" || e.kind === "pi.harness.input") step.source = "user";
    if (e.kind === "pi.assistant") {
      step.source = "agent"; if (e.stopReason) step.stop_reason = mapStop(e.stopReason);
      const metrics = mapMetrics(e.usage); if (metrics) step.metrics = metrics;
      if (Array.isArray(e.toolCalls) && e.toolCalls.length) step.actions = e.toolCalls.map((c) => { const a = { action_id: c.id, name: c.name, type: "tool" }; actionsById.set(c.id, a); return a; });
      step.extensions = ext({ entryId: e.id, kind: e.kind, rawStopReason: e.stopReason ?? null, rawPiUsage: rawUsage(e.usage), usageState: metrics ? "observed" : "not-observed", error: e.error ?? null });
    } else if (e.kind === "pi.compaction") {
      step.compaction = clean({ trigger: mapCompaction(e.reason), boundary: "replace" });
      step.extensions = ext({ entryId: e.id, kind: e.kind, rawReason: e.reason ?? null, headEntryId: e.head ?? null });
    } else step.extensions = ext(clean({ entryId: e.id, kind: e.kind, hadHandoff: e.hadHandoff, sectionKeys: e.sectionKeys, toolsAdded: e.toolsAdded, toolsRemoved: e.toolsRemoved }));
    mainSteps.push(step);
  }
  const finalMetrics = { total_input_tokens: 115, total_output_tokens: 50, total_cache_read_tokens: 10, total_cache_write_tokens: 5, total_reasoning_tokens: 7, total_steps: mainSteps.length, total_llm_calls: 2 };
  const mainAudit = auditBase({ threadId: "1", role: snap.threads[0].role, completeness: snap.threads[0].completeness,
    facts: [{ metric: "entries.count", state: "observed", basis: "exact", value: snap.threads[0].entries.length, coverage: { observed: snap.threads[0].entries.length, total: snap.threads[0].entries.length }, address: { threadId: "1", field: "entries" }, method: "count allowlisted entries" }, { metric: "usage.cost.total", state: "partial", basis: "derived", value: null, coverage: { observed: 1, total: 2 }, address: { threadId: "1", field: "entries[].usage.costTotal" }, method: "ATIF all-or-nothing" }],
    ledger: snap.threads[0].ledger ? { separateFromSteps: true, timeKnown: snap.threads[0].ledger.timeKnown, comparableToEntries: snap.threads[0].ledger.comparableToEntries, modelUsages: snap.threads[0].ledger.modelUsages, toolUsages: snap.threads[0].ledger.toolUsages } : null,
    tasks: snap.threads[0].tasks, phases: [{ phaseId: "task-1", startEntryId: "16", endEntryId: null, endStatus: "unknown", reason: "no assistant stopReason=stop in control snapshot", followUpInputIds: ["17"] }] });
  lines.push({ type: "trajectory", session_id: SESSION, trajectory_id: "1", trajectory: clean({ status: "completed", agent: { name: "pi-roam" }, start_time: iso(snap.threads[0].entries[0]?.timestamp), end_time: iso(snap.threads[0].entries.at(-1)?.timestamp), step_count: mainSteps.length, final_metrics: finalMetrics, extensions: ext(mainAudit) }) });
  for (const s of mainSteps) lines.push({ type: "step", session_id: SESSION, trajectory_id: "1", step: s });
  const fork = snap.threads[1]; let fid = 0; const fsteps = fork.entries.map((e) => ({ step_id: ++fid, source: e.kind === "pi.user" ? "user" : "system", start_time: iso(e.timestamp), extensions: ext(clean({ entryId: e.id, kind: e.kind })) }));
  lines.push({ type: "trajectory", session_id: SESSION, trajectory_id: fork.id, trajectory: clean({ agent: { name: "pi-roam" }, parent_trajectory_id: snap.threads[0].id, parent_reason: "fork", step_count: fsteps.length, extensions: ext(auditBase({ threadId: fork.id, role: fork.role, completeness: fork.completeness, ledger: fork.ledger ? { separateFromSteps: true, ...fork.ledger } : null })) }) });
  for (const s of fsteps) lines.push({ type: "step", session_id: SESSION, trajectory_id: fork.id, step: s });
  return lines;
}
const positive = buildPositive(); const write = (n, lines) => writeFileSync(join(OUT, n), lines.map(l => JSON.stringify(l)).join("\n") + "\n");
write("positive.atif.jsonl", positive);
write("neg-bad-version.atif.jsonl", [meta("ATIF-v1.9"), ...positive.slice(1)]);
write("neg-missing-meta-first.atif.jsonl", positive.slice(1).concat([meta()]));
write("neg-extra-field.atif.jsonl", positive.map((l, i) => i === 1 ? { ...l, extra: "SYNTHETIC_EXTRA" } : i === 2 ? { ...l, trajectory: { ...l.trajectory, unexpectedField: true } } : l));
write("neg-step-id-gap.atif.jsonl", positive.map(l => { if (l.type !== "step" || l.trajectory_id !== "1") return l; const n = structuredClone(l); if (n.step.step_id >= 2) n.step.step_id += 1; return n; }));
write("neg-non-inclusive-tokens.atif.jsonl", positive.map(l => { if (l.type === "step" && l.step.extensions?.[NS]?.entryId === "18") { const n = structuredClone(l); n.step.metrics = { ...n.step.metrics, input_tokens: 1, cache_read_tokens: 10, cache_write_tokens: 5 }; return n; } return l; }));
write("neg-naive-pi-input.atif.jsonl", positive.map(l => { if (l.type === "step" && l.step.extensions?.[NS]?.entryId === "18") { const n = structuredClone(l); n.step.metrics = { ...n.step.metrics, input_tokens: 100 }; return n; } return l; }));
write("neg-all-or-nothing-cost.atif.jsonl", positive.map(l => { if (l.type === "trajectory" && l.trajectory_id === "1") { const n = structuredClone(l); n.trajectory.final_metrics = { ...n.trajectory.final_metrics, total_cost_usd: 0.0033, cost_source: "estimated" }; return n; } return l; }));
const CANARY = "SYNTHETIC_ATIF_PRIVACY_CANARY_7f2a";
write("neg-privacy-canary.atif.jsonl", positive.map(l => { if (l.type === "step" && l.step.extensions?.[NS]?.entryId === "18") { const n = structuredClone(l); n.step.content = [{ type: "text", text: CANARY }]; n.step.actions[0].arguments = { command: CANARY }; return n; } return l; }));
write("neg-parent-missing.atif.jsonl", positive.map(l => l.type === "trajectory" && l.trajectory_id === "19" ? { ...l, trajectory: { ...l.trajectory, parent_trajectory_id: "999" } } : l));
console.log("written");
```
Run official strict validation:
```sh
node "$W/atif/build-docs.mjs"
cd "$W/atif/atif-repo/sdks/python"
uv run --quiet --python 3.12 --with pydantic atif validate --strict --json "$W/atif/docs/"*.atif.jsonl > "$W/atif/official-validation.json" || true
node -e 'const j=require(process.argv[1]); for (const f of j.files) console.log(f.path.split("/").pop(), f.findings.map(x => x.severity + ": " + x.message));' "$W/atif/official-validation.json"
```
Expected: `positive.atif.jsonl []`; bad-version/extra-field/missing-meta-first/step-id-gap/non-inclusive-tokens rejected; naive-pi-input, all-or-nothing-cost, parent-missing, privacy-canary accepted silently. The frozen-contract positive and phase positive scripts are the same shape described in §3.4/§0 (no session/session_id; meta/trajectory/step extensions; FieldModification objects; phase steps 1–3 vs 4–5); they were validated with the same command and returned `findings: []`.

### 7.4 Tokscale and arnim plugin probes

```sh
# tokscale 4.28.0
mkdir -p "$W/tok/home/Library/Application Support/Pi/pis/work/workers/sess-1"
cp "$W/pi/run/worker.sqlite" "$W/tok/home/Library/Application Support/Pi/pis/work/workers/sess-1/store.sqlite"
mkdir -p "$W/tok/run" && cd "$W/tok/run"
printf '{"name":"reuse-tokscale","private":true}\n' > package.json
npm install --ignore-scripts --no-audit --no-fund @tokscale/cli@4.28.0
HOME="$W/tok/home" ./node_modules/.bin/tokscale --home "$W/tok/home" --offline --json --no-spinner --client pi
# expected synthetic output: input 100, output 50, cacheRead 10, cacheWrite 5, messageCount 2, cost 0.0033, totalCost 0.0033

# arnim/pi-roam-session-breakdown 0.1.2 (raw public sources; MIT)
mkdir -p "$W/plugin" && cd "$W/plugin"
for f in durable.ts usage.ts; do curl -sL "https://raw.githubusercontent.com/arnim/pi-roam-session-breakdown/main/$f" -o "$f"; done
cp "$W/pi/run/worker.sqlite" worker.sqlite
cat > probe.mjs <<'EOF'
import { DatabaseSync } from "node:sqlite";
import { readDurableUsage } from "./durable.ts";
const db = new DatabaseSync(process.argv[2], { readOnly: true });
try { const r = readDurableUsage(db); console.log(JSON.stringify({ ok: true, replies: r.replies.length, different: r.different, toolCost: r.toolCost, backgroundCost: r.backgroundCost, backgroundTokens: r.backgroundTokens, unpriced: r.unpriced, replyKeys: r.replies[0] ? Object.keys(r.replies[0]) : [] })); } catch (e) { console.log(JSON.stringify({ ok: false, message: e?.message })); } finally { db.close(); }
EOF
node probe.mjs worker.sqlite
# expected: replies 2, different false, toolCost 0.0003, backgroundCost 0.0007, backgroundTokens 61, unpriced 0
```
(For the mutated cases, copy `worker.sqlite` and apply the single SQL updates from §7.1: `$v=7` accepted; `record$v=2` → `Unsupported Durable record version`; bad JSON → `malformed JSON`; schema v3 and dropped tasks table accepted.)

### 7.5 OTel GenAI vocabulary check

```sh
mkdir -p "$W/otel" && cd "$W/otel" && npm pack @opentelemetry/semantic-conventions@1.45.0 >/dev/null && tar -xzf *.tgz
grep -ril 'gen_ai' package/ | wc -l   # 22 files in 1.45.0 (incubating/experimental maps)
curl -sL https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/docs/README.md -o genai-readme.md
grep -n -E 'NO_CONTENT|CAPTURE_CONTENT|gen_ai\\.usage|input_tokens|output_tokens' genai-readme.md | head
curl -sL https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/docs/gen-ai/registry/README.md | grep -E 'gen_ai\\.client\\.inference\\.usage|gen_ai\\.client\\.inference\\.duration' | head
```

## 8. Sources and contact points

- ATIF v2.0 spec and schema: `harbor-framework/atif@8fae085020bd737a3fc712cfbcae032cb8433c49` (`spec/v2.0/SPEC.md`, `spec/v2.0/schema/{atif-record,common-defs,canonical-actions}.schema.json`, `conformance/rules.json`, `sdks/python`, Apache-2.0); spec: https://atif.harborframework.com/spec/v2.0
- Pi Durable/Chord/pi-ai/pi-schema 1.12.0 (MIT), installed/public npm packages; clean public composition verified in §3.1.
- Effect 4.2.1 (MIT): `Schema.toJsonSchemaDocument`, `Effect.acquireRelease`/`Effect.scoped`/`Effect.runPromiseExit`, `Cause.hasFails/hasDies`.
- `@tokscale/cli` 4.28.0 (MIT) and `crates/tokscale-core/src/sessions/pi_roam.rs` (repo HEAD `92aa6de…`); `arnim/pi-roam-session-breakdown` 0.1.2 (MIT); `@opentelemetry/semantic-conventions` 1.45.0 / `semantic-conventions-genai` docs (Apache-2.0); `canonicalize` 5.1.0 (Apache-2.0); `ajv` 8.21.0 (MIT); `@earendil-works/pi-schema` 1.12.0 (MIT).
- Public control snapshot: `VanDalkvist/arc-loop-audit@2d4a796eccd2b73e09091fb5da279b8d46fe3328`, `docs/research/2026-12-28/control-examples/pi-durable-controls.json` (synthetic, historical baseline).
- Handoff: interface and losses were sent directly to `durable-owner-max` and `audit-plugin-max` (and status note to main before main requested no interim confirmations). No product file changed here.
