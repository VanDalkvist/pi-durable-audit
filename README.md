# Pi Durable Audit

Standalone public **Pi Durable** session-audit plugin and explicit offline edge. It reads explicitly selected frozen sessions or an already-open public Pi Durable 1.12.0 `Harness` without Pi Roam or Arc Loop at runtime, and produces a deterministic **metadata-only ATIF v2.0 `trajectories` NDJSON** document with ready metrics, provenance, coverage and intra-thread phase boundaries (task vs follow-up).

Status: **0.5.0**, not published to npm (0.2.0/0.2.1 were pre-acceptance candidates; 0.2.2 made the schema decoder filesystem-free and added chronology validation; 0.2.3 replaced section keys with safe section counts; 0.3.0 added bounded paging/windows, nested-call coverage with absence≠zero, and metadata-native author/phase lineage; 0.3.1 was the independent-review follow-up candidate with complete packaged metrics modules, per-thread/domain paging merge fixes, merge validation and multi-thread paging coverage; 0.3.2 fixes the real-archive phase regression found by main replay (conversation main=false delegation, mid-task inputs splitting phases into null phases, ambiguous metadata). Tags v0.3.0 and v0.3.1 stay immutable at earlier candidates; 0.3.3 adds pure `./compose` paged-chain composition for consumer report and syncs phase docs/A-B pair control; 0.4.0 adds exact outer call/result identity indexing; 0.5.0 removes synthetic tests/fixtures from the active path and makes real authorized frozen SQLite+WAL replay the mandatory verification gate). Real authorized frozen SQLite(+WAL) snapshots and public sources are the only active audit inputs; synthetic tests, fixtures, mutations, constructed controls and synthetic-only gates are prohibited in the active path (historical records stay in Git history and are not counted as verification). No live-store discovery, network, LLM or telemetry. The explicit local offline reader opens a private copy of an owner-authorized frozen snapshot; never put real session databases or raw session content in Git, packages or public artifacts. The metadata-only ATIF export is a portable evidence surface, not a restriction on an authorized local source reader.

## Public surface

| Import | Path | Runtime dependencies | Purpose |
|---|---|---|---|
| `pi-durable-audit/schema` | `modules/contract/index.mjs` | `effect`, `ajv` only | Public ATIF v2.0 decoder/validator, extension namespace, canonical JSON. **No Pi imports.** |
| `pi-durable-audit/atif.schema.json` | `modules/contract/atif-extension.schema.json` | - | Generated JSON Schema 2020-12 of the Effect Schema audit extension. |
| `pi-durable-audit/durable` | `modules/extension/index.mjs` | optional peer `@earendil-works/pi-durable` (1.12.0) | Real Durable extension (`session_audit` tool) and `auditDurableConversation`. |
| `pi-durable-audit/reader` | `modules/reader/index.mjs` | optional peers `@earendil-works/chord`, `pi-ai`, `pi-durable` (1.12.0) | Explicit offline frozen-snapshot reader, public-Harness reader, and `mergePagedInputs` for paged documents. |
| `pi-durable-audit/compose` | `modules/compose/index.mjs` | pure producer modules only (no fs/network/Pi peers) | `composePagedAudit(pages)` composes an ordered decoded paged chain for one logical thread into one safe audit object with metrics/phases computed once; never encodes ATIF; merged entries/tasks may exceed caps in memory. `indexToolPairs(audit)` indexes exact outer tool-call/result identities over the same validated decoded or composed audit. |
| CLI `pi-durable-audit` | `modules/cli/bin.mjs` | same as reader | `audit` (with `--paged`, `--continuation`, `--range`), `validate`, `schema`, `--help`, `--version`. |

Pi packages are **optional peerDependencies**; a clean consumer can install the tarball and use `pi-durable-audit/schema` without installing any `@earendil-works/*` package. The single `effect` version used in development is `4.2.1` (declared `4.*` per workspace dependency policy); `ajv` is `8.*`.

## Public decoder (single schema/decoder source)

```js
import {
  ATIF_SCHEMA_VERSION,              // "ATIF-v2.0"
  ATIF_AUDIT_EXTENSION_NAMESPACE,   // "https://github.com/VanDalkvist/pi-durable-audit/schema/audit/v1"
  decodeAtifAuditDocument,
  validateAtifAuditDocument,
  canonicalJson,
} from "pi-durable-audit/schema";

const result = decodeAtifAuditDocument(ndjsonStringOrParsedRecords);
if (!result.ok) {
  console.error(result.findings); // [{ code, line? }] — never raw values/paths/secrets
} else {
  const { atif, audit } = result.document;
  // atif: { schemaVersion, documentType, trajectories: [{ trajectoryId, trajectory, steps }] }
  // audit: { formatVersion, status, issues, source, bounds, metrics, threads }
}
```

`validateAtifAuditDocument(input)` returns `{ ok: true }` or `{ ok: false, findings }`. Input is a NDJSON string or an array of parsed record objects. Validation combines:

- the **official ATIF v2.0 JSON Schema 2020-12** (vendored file copy under `modules/contract/atif-schema/` plus embedded ESM constants in `modules/contract/atif-schema-embedded.mjs`, unchanged from `harbor-framework/atif` commit `8fae085020bd737a3fc712cfbcae032cb8433c49`, Apache-2.0, see `LICENSE` there) compiled with Ajv2020 without any `node:fs` access;
- document/semantic rules absent from the per-line schema: line-1 `meta` with `schema_version: "ATIF-v2.0"` and `document_type: "trajectories"`, no later `meta`, allowed record types, unique `trajectory_id`, trajectory before its steps, contiguous ascending `step_id`, delta parent locality, duplicate action ids, lineage cycles, step-count agreement, inclusive token accounting, all-or-nothing `FinalMetrics` cost rollups and cost-source agreement, and extension conformity/matching;
- the **Effect Schema** audit extension single source (`modules/contract/extension-schema.mjs`), whose generated JSON Schema 2020-12 is committed as `modules/contract/atif-extension.schema.json` and verified against the generator by the static gate in `scripts/verify-real.mjs`.

## Transfer document: ATIF v2.0 trajectories (metadata-only)

The public transfer format is the owner-selected **ATIF v2.0** `trajectories` NDJSON document (`line 1 meta`, then `trajectory` + `step` records; deterministic, no `create_time`, no `session` record). Native ATIF fields are populated where metadata allows:

- Steps: `source` `user` (`pi.user`, `pi.harness.input`), `agent` (`pi.assistant`), `system` (`pi.system`, `pi.compaction`, `pi.reset`, unknown kinds, orphan tool results); RFC3339 timestamps from stored epoch milliseconds; `stop_reason` mapping `stop -> completed`, `toolUse -> tools`, `error -> errored`, `length -> max_tokens`, `aborted -> cancelled`, `deferred -> deferred`; `compaction.trigger` mapping; `Agent.name` is **`"unknown"`** because the metadata allowlist carries no agent/model identity (ATIF requires the field).
- Actions: one `Action` per tool call (`action_id`, `type: "tool"`, `name`), matched tool results joined by `toolCallId` (`errored` only when known; start/end times when available), **no `arguments` or `output`**. `modified_fields` records omitted `content`/`arguments`/`output` as `{ redactions: [{ strategy: "omitted", reason: "policy", code: "METADATA_ONLY_ALLOWLIST" }] }` (FieldModification objects, never arrays).
- ATIF `StepMetrics`: Pi usage is disjoint (`input` uncached, `output` includes `reasoning`, `cacheRead`/`cacheWrite` separate) while ATIF is inclusive; conversion is `input_tokens = input + cacheRead + cacheWrite`, `output_tokens = output`, `cache_read_tokens = cacheRead`, `cache_write_tokens = cacheWrite`, `reasoning_tokens = reasoning`. Fields are emitted only when the invariant is satisfiable from known numbers; error-placeholder zero usage (error/`stopReason=error` with all-zero usage and absent/zero reasoning) **omits metrics** rather than claiming measured zero. `cost_usd = costTotal`; `cost_source = "reported"` when `totalFromProvider === true`, `"estimated"` when `false`, omitted when unknown. Payment is never claimed.
- `Trajectory.final_metrics`: `total_steps`, `total_llm_calls`, token totals only when every counted LLM step has the field, `total_duration_ms = end_time - start_time`, `total_cost_usd` only when every counted LLM-calling/metric-bearing step/action has `cost_usd` (all-or-nothing), `cost_source` only when all non-null sources agree.

Metadata-only is a **producer allowlist** (ATIF schema permits content). Raw prompts, thinking, summaries, handoffs, tool arguments/results, error text, diagnostics text, section key strings, paths, DB rows and secrets are never read into the document; system prompt changes are represented structurally by `sectionCount` (0..64), tool additions/removals and entry metadata only. Omitted optional ATIF fields mean unknown, not zero.

### Audit extension namespace

ATIF has no native phase/task/ledger/coverage/basis/address/method concepts, so the proven remainder lives in one namespaced extension:

`ATIF_AUDIT_EXTENSION_NAMESPACE = "https://github.com/VanDalkvist/pi-durable-audit/schema/audit/v1"`

- `meta.extensions[NS]`: `{ formatVersion: 1, status, issues, source, bounds, metrics }` (total-scope `MetricFacts`).
- `trajectory.extensions[NS]`: `{ thread: { id, role, parentId, ownerConversationId?, present, completeness }, truncation: { entries, entriesFields, unknownKind, tasks, ledger }, window?, phases, inputPhases?, metrics, entries, tasks, ledger }` (`metrics` = thread + phase scope facts; `entries`/`tasks`/`ledger` are the metadata-only frozen facts; `window` and `paging` appear only in paged mode; `inputPhases` is the additive legacy all-input view).
- **Nested calls:** `pi.tool-result.nested` recognizes native `nestedCalls` and `details.calls` only for `toolName === "codemode"`; emits safe `{present, complete, count, okCount, errorCount, incompleteCallCount, unknownStatusCount, source, ambiguous, malformed}` counts (cap 10000, both-shape dedupe/conflict → ambiguous); raw ids/names/args/errors/subjects/paths/text are never emitted. Nested metrics distinguish `not-applicable` (no tool results), `not-observed` (`presentCount === 0`, value `null`), explicit empty observed `0`, and `partial`, with denominator `presentCount`; new `nested.*` coverage/status metrics are additive.
- **Metadata-native phases & lineage:** `pi.harness.input` carries safe `authorKind`, `authorMain` (`conversation && author.main === true`), `authorOutcome`, `authorConversationId`; thread carries `ownerConversationId`. In metadata mode `subagent` outcome reports and `plugin` notifications never open phases; `person | agent | conversation` with a safe conversation token are task-like (conversation `main=false` sibling/executor delegation opens, e.g. 27951→30203/30217); a new phase opens only from idle after a final stop, and inputs arriving while a phase is open stay inside it without splitting into null phases; ambiguous unknown/missing author or conversation without safe token yields `endStatus: "unknown"`/partial and `PHASE_OPENING_UNKNOWN` (never false complete); method `task-input-to-first-final-stop-v1`; legacy unknown-author threads keep `input-to-first-final-stop-v1`. `inputPhases` exposes the legacy view (`INPUT_PHASES_TRUNCATED` when >32), true task phases cap 32 (`PHASES_TRUNCATED`).
- **Bounded paging/windows:** reader `paging` option (`{ continuation }` or `{ ranges: { [threadId]: { entries?, tasks?: { after?, upTo? } } } }`) and CLI `--paged`, `--continuation <token>`, `--range <thread>:<entries|tasks>:<after|*>:<upTo|*>`; hard caps stay 16/500/512/32. Windows `{after, upTo, firstId, lastId, count, hasMore, complete, nextAfter, observed, rangeComplete, threadComplete, total, missing, missingReason}` and document `paging` `{version:1, sourceId, continuation, complete, ledgerPolicy:"once-first-page"}`; ledger included only on page 1; continuation canonical-JSON base64url validated against source/allowlist (`INVALID_CONTINUATION`, `CONTINUATION_MISMATCH`); `mergePagedInputs(pages)` merges/validates chains (`PagingMergeError`: `INVALID_PAGED_INPUT`, `PAGE_CHAIN_MISMATCH`, `SOURCE_MISMATCH`, `DUPLICATE_ID`, `LEDGER_DUPLICATE`, `LEDGER_MISSING`). Merged reference inputs are for metrics/comparison; encoding a merged thread above the 500-entry/512-task extension caps throws safe `ATIF_EXTENSION_LIMIT_EXCEEDED` (the paged chain is the ATIF transfer). `readHarnessSnapshot` has no stable source digest (`paging.sourceId` null), so its continuation is bound to allowlist/order/cursors only, not to a specific Harness instance; use `readFrozenSnapshot` for source-bound continuations.

Completeness is domain-specific for independent metrics: a thread truncated only in `tasks` keeps overall `completeness: "partial"` and `status: "partial"` with `TASKS_TRUNCATED`, while entries/time/token/tool/phase metrics remain `observed`/`complete`; tasks metrics are `partial`. Conversely `ENTRIES_TRUNCATED` degrades entry-derived metrics and phase completeness, while task metrics unaffected by entries remain observed. Bounds: 16 threads, 500 entries/thread, **512 tasks/thread**, 32 phases/thread.
- `step.extensions[NS]`: `{ entryId, kind, phaseId }` (same shape on actions).

Every `MetricFact` carries `id`, `scope`, `metric`, `state` (`observed|partial|not-observed|unavailable|unknown|not-applicable|unsupported`), `basis` (`exact|derived|heuristic|judgment`), `value`, `coverage`, `address` `{ sourceKind: "audit-document", sourceId, threadId, phaseId, entryId, field }` and `method`. Non-data states have `value: null`, never `0`/success. `PhaseFacts` carry boundary entry ids/timestamps, `endStatus`, `durationMs`, `completeness`, `method` (`task-input-to-first-final-stop-v1` in metadata mode, `input-to-first-final-stop-v1` for legacy threads/`inputPhases`), `basis: "derived"`.

Phase rule: in metadata mode (known author kinds present), `subagent` reports and `plugin` inputs are notifications that never open phases; `person`, `agent`, and `conversation` messages with a safe `authorConversationId` are task-like (conversation `main=false` sibling/executor delegation opens; `main`/lineage are not a gate). A new phase opens only from idle (after a final stop) and ends at the first `pi.assistant` with `stopReason === "stop"` (inclusive); task-like/notification inputs while a phase is open stay inside its range and never split it into null-length phases; a task input after a final stop opens a follow-up phase. Unterminated phases remain explicit partial/unknown. Ambiguous metadata (`unknown`/missing author or conversation with null safe token) at idle emits an unknown phase; inside an open phase it makes that phase partial/unknown (never false complete), with `PHASE_OPENING_UNKNOWN`. Legacy threads (no known author fields) keep the 0.2.x all-input marker rule and method `input-to-first-final-stop-v1`; metadata mode uses `task-input-to-first-final-stop-v1`. At most 32 task phases per thread (`PHASES_TRUNCATED`); additive `inputPhases` is the legacy all-input view (`INPUT_PHASES_TRUNCATED` if >32).

`composePagedAudit(pages)` from `pi-durable-audit/compose` (pure; max 64 pages, one thread per chain) validates an ordered decoded paged chain via `mergePagedInputs` and returns `{ ok: true, audit }` with metrics/phases computed once across the merged timeline (`paging`, `window`, `truncation`, coverage, entries/tasks in memory, no ATIF encode; safe `PagingMergeError` codes including `PAGE_LIMIT_EXCEEDED`/`THREAD_MISMATCH`/`LEDGER_MISSING`). It is the native producer API for consumer report composition; merged entries/tasks may exceed 500/512 in memory and must not be re-encoded as one ATIF document.

`indexToolPairs(audit)` from that same pure subpath accepts a validated decoded single audit or composed audit, not a raw session. It returns sorted outer identity records keyed by `threadId` and `toolCallId`: `matched` only for one call and one result with matching ID within the thread (and no conflicting observed tool name), otherwise `ambiguous`, `unmatched-call`, `orphan-result` or `unknown-id` (null result call ID). Only `matched` records have non-null `callEntryId`/`resultEntryId`, `toolName` and known wrapper `isError`; candidate address arrays retain the evidence for ambiguous or unmatched cases. Lookup by all of thread, call ID and both entry IDs; never use neighboring entries or repeated command names. An unmatched record inside partial coverage is not proof of no result. This index does not expose nested raw child IDs/results, distinguish semantic failure from wrapper status, or turn a later captured log read into a direct response. Reopen the exact native pair locally to interpret content. The 0.3.3 tag remains unchanged; this function is included in 0.4.0.

The decoded `audit` object returned by `decodeAtifAuditDocument` flattens this to `{ formatVersion, status, issues, source, bounds, metrics, threads, paging? }`; each thread has `{ id, role, parentId, ownerConversationId?, present, completeness, truncation, window?, phases, inputPhases?, metrics, entries, tasks, ledger }`. All new fields are optional in the extension schema so 0.2.3 documents still validate/decode. Consumers must use these ready facts/cells and must not recompute analytics or declare a second field schema.

## Pi Durable extension (plugin) — pure Durable proof

```js
import { Harness, MemoryStorage, createRegistry } from "@earendil-works/pi-durable";
import { createAuditExtension } from "pi-durable-audit/durable";

const registry = createRegistry();
const harness = await Harness.open(storage, { models, registry }, context);
const extension = createAuditExtension({ harness });
registry.install(extension);     // real defineExtension/defineTool, tool "session_audit"
// ... submit input; the model calls "session_audit"; details contains the ATIF document + sha256
registry.uninstall(extension);   // tool/extension disappears; existing Durable state remains readable
```

`createAuditExtension` uses public `@earendil-works/pi-durable` APIs (`defineExtension`, `defineTool`) and the public `Harness` read surface through `readHarnessSnapshot`; no Pi Roam or Arc Loop modules are imported. The earlier synthetic `faux`-provider test of install/invocation/uninstall was removed from the active tree in 0.5.0 (Git history only); no real live-Harness install/uninstall case was replayed, so that guarantee is currently unverified rather than covered by a constructed synthetic control.

`auditDurableConversation(harness, { threadIds, roles?, limits })` returns `{ input, facts, ndjson, document, sha256 }` for direct programmatic use on an open harness.

## Explicit offline frozen snapshot reader

```js
import { readFrozenSnapshot } from "pi-durable-audit/reader";

const input = await readFrozenSnapshot({
  snapshotPath: "/explicit/frozen/worker-store.sqlite",
  allow: { threadIds: ["1"], roles: { "1": "main" } },
  limits: { maxThreads: 4, maxEntriesPerThread: 100, maxTasksPerThread: 10 },
});
```

- Only one explicit regular file path; directories, `server/store.sqlite`-like server stores and auto-discovery are refused.
- WAL-safe private copy (`main` + existing `-wal` when WAL header) in a `0700` temp directory under Effect Scope; the source file is never opened with SQLite, and source/sidecars are never modified; cleanup runs on success and failure.
- Read only through public Pi Durable 1.12.0 APIs: `openNodeSqliteDatabase(copy, { mode: "read-only" })` → `openStore(sqliteBackend(db), BACKGROUND_CONTEXT)` → `StoreStorage.open(store, "pi.harness.durable", context)` → `Harness.open(storage, { models: createModels(), registry: createRegistry(), readOnly: true }, context)`.
- **No hand-written SQL schema/row-version gate, no Chord delta decoder and no metadata-SQL fallback.**

CLI:

```sh
pi-durable-audit audit --snapshot frozen.sqlite --thread 1 --role 1=main \
  --max-threads 4 --max-entries-per-thread 100 --max-tasks-per-thread 256 > audit.atif.jsonl
pi-durable-audit audit --paged --snapshot frozen.sqlite --thread 1 --role 1=main \
  --max-threads 1 --max-entries-per-thread 500 --max-tasks-per-thread 512 > page1.atif.jsonl
# TOKEN is decodeAtifAuditDocument(page1Text).document.audit.paging.continuation.
# Resume only when TOKEN is non-null, and repeat the same explicit bounds.
pi-durable-audit audit --continuation "$TOKEN" --snapshot frozen.sqlite --thread 1 --role 1=main \
  --max-threads 1 --max-entries-per-thread 500 --max-tasks-per-thread 512 > page2.atif.jsonl
pi-durable-audit validate audit.atif.jsonl
pi-durable-audit schema
```

`audit` prints ATIF v2.0 NDJSON on stdout (exit 0 when a document is produced; `status ok|partial|unsupported` is inside the document). Errors print a safe JSON code on stderr (exit 1 failure, exit 2 usage) without echoing paths/values.

### Authorized local primary source reading

For the meaning of a specific result, use the existing public Pi Durable SDK locally on an authorized frozen copy or an already-open read-only Harness: `harness.conversation(conversationId, context)` and `conversation.entries({ minEntryId: id, maxEntryId: id, order: "ascending" }, 1, undefined, context)`. Check both the returned conversation and entry identity; for a tool pair also match the call ID against the result's tool-call ID. This is a separate local evidence read, not another audit export or a new collector. The SDK returns retained original content rather than sanitized metadata. Keep it in the authorized local environment and publish only reviewed safe evidence; an omitted or truncated source remains unknown. This does not change `session_audit` or the metadata-only ATIF contract.

## Known losses and limits

Detailed ledger in [`docs/before-after.md`](docs/before-after.md) and reuse research in [`docs/research/2026-12-28/reuse.md`](docs/research/2026-12-28/reuse.md) (not packed).

- The public Durable 1.12.0 read path does not expose `chord_store_schema` and ignores row-level `$v`/`record$v` on read; `source.storeSchemaVersion` is always `"unknown"`. Old/new/missing table schema is rejected as unsupported via structured SQLite read-only/open errors; per-row version mismatches are no longer rejected (old hand-written SQL gate guarantee lost); no `PRAGMA quick_check`.
- ATIF has no native tasks/ledger/phases/coverage/basis/address/method — these live in the extension namespace, not in ATIF core `FinalMetrics`.
- `Trajectory.agent.name` is required by ATIF but not in the metadata allowlist → `"unknown"`.
- Pi usage vs ATIF inclusive token accounting may omit ATIF token fields when components are unknown; raw Pi usage numbers and `totalFromProvider` remain in the extension entries. `cacheWrite1h` is not represented in ATIF metrics.
- `FinalMetrics.total_cost_usd` is omitted whenever any counted LLM-calling step lacks cost (for example error placeholders); detailed cost metrics remain in the extension with catalog/provider provenance; payment is always unknown.
- `readHarnessSnapshot` (live/open Harness) exposes no stable source digest, so paging continuations carry `sourceId: null` and cannot bind to a specific Harness instance; frozen snapshot paging binds continuations to `source.inputSha256` (`CONTINUATION_MISMATCH` on another snapshot).
- The official ATIF validator/schema does not enforce several document rules and has no official Node SDK; this package implements documented rules and verifies against the official Python CLI in development, while shipping an offline Ajv2020 + Effect decoder.
- Paged `entries` ranges bound entries only; `tasks` has its own entry-independent id space, so a ranged read without a `tasks` range pages the whole thread's tasks and may include tasks outside the entries window. Ranged windows report `completeness: "partial"` and partial phase completeness by design (the window is not the complete thread).
- Synthetic test corpora are removed from the active tree in 0.5.0; guarantees without a real observed case (for example corrupt-WAL refusals, malformed-input negatives, live Harness extension install/uninstall) stay unverified rather than tested on constructed synthetic inputs.

## Verification

```sh
PI_AUDIT_REAL_SPEC=/local/real-arc-spec.json npm test
# or
node scripts/verify-real.mjs --spec /local/real-arc-spec.json
```

`npm test` runs `scripts/verify-real.mjs`. Static checks cover: generated extension JSON Schema equals the Effect Schema document; `./schema` stays filesystem-free; reader sources contain no SQL gate, SQLite decoder, Chord delta or metadata-SQL fallback; the packed tarball allowlist excludes tests, fixtures, research, scripts, lockfiles and data files; CLI `--version`/`--help`. Real replay cases come from an explicit local JSON spec (never committed): each case accepts CLI `audit` arguments for one explicitly authorized frozen SQLite(+WAL) snapshot and verifies source SHA-256 and directory listing before/after (originals and `-wal` never modified, no temp-directory leftovers), metadata-only redaction/allowlist in ATIF and extension entries, deterministic byte-identical repeated reads, decoder/self-validation, metric vs. outer call/result identity consistency, optional bounded continuation (`mergePagedInputs`, and `composePagedAudit` for one thread). No path, raw value or private identifier is printed. Without a spec the gate fails closed (`REAL_SNAPSHOT_REQUIRED`); there is no synthetic fallback.

Historical synthetic suites and narrow fixtures were removed from the active tree in 0.5.0 and remain only in Git history; past synthetic results are not current verification. Real replay evidence for 0.4.0/0.5.0 is in [`docs/research/2026-12-30/real-arc-audit/producer-replay.md`](docs/research/2026-12-30/real-arc-audit/producer-replay.md) (safe aggregates; snapshots and spec stay local).

Development policy/CLI UX reference: Vercel CLI design system at `vercel/vercel@155eacfa16840e68ae54bc50ee72fc8e16733857` (`packages/cli/.agents/skills/cli-ux/SKILL.md`, invariants and What to Read); intentional deviation: JSON/NDJSON-first output with no prompts/color, because this is a deterministic machine/agent command.
