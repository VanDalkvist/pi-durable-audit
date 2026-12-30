# In-flight gaps ↔ ISC-10 applicability (arc-000024 ISC-4, real data only)

Producer: `pi-durable-audit` 0.5.0 (`7eea10e`, unchanged 0.4.0 reader/metrics/encoder), Node `v26.13.1`. No synthetic test, fixture, mutation or constructed control was run. Inputs were private read-only `/tmp` copies (`chmod 700`); the worker's live store was never opened directly and originals were not modified. Only safe aggregates, SHA-256 values, numeric ids, counts, durations and tool names are published here.

## Inputs and boundary

- **Saved frozen worker snapshot** (same as `producer-replay.md`): `store.sqlite` SHA-256 `5831a6b223020998845e94ac1e49e60f7c364e9dd30bba0238fd72a245c52384`, `store.sqlite-wal` SHA-256 `04e0cbf319a7ab2be3f9042807c2fce15a0de4cd9a84851716a4262f38fcd330`; captured about `2026-12-30 10:41 UTC`; `integrity_check` `ok`; 28677 entries / 105 conversations / max entry id `93119`. Hashes unchanged after all reads.
- **Fresh read-only worker copy** taken `2026-12-30` about `12:07 UTC` into another `0700` `/tmp` directory: main SHA-256 `b36d128f0776b27758b1b57cb3cd3fd6b9f6aa3e416550e2956ebde0ec178d04`, WAL SHA-256 `6f5646d6e3269bd3780867a661faf144a2b275f1c25bffef00d42bb71ea562ef`; `integrity_check` `ok`; 31937 entries / 105 conversations / max entry id `103099`. Originals untouched; hashes unchanged after reads.
- Both are ordinary WAL-mode snapshots (no `immutable=1`). The saved snapshot is the primary evidence; the fresh copy is used only to check whether the in-flight gaps closed later.

Command on the saved snapshot (bounds 8/500/512; the fresh copy was read with the same public CLI in `--paged` mode per affected thread because those threads grew past 500 entries / 512 tasks):

```sh
node modules/cli/bin.mjs audit --snapshot "$SAVED_FROZEN_STORE" \
  --thread 84258 --thread 84266 --thread 84274 --thread 84282 --thread 84344 --thread 89009 --thread 89017 --thread 89025 \
  --role 84258=worker --role 84266=worker --role 84274=worker --role 84282=reviewer --role 84344=worker --role 89009=reviewer --role 89017=reviewer --role 89025=reviewer \
  --max-threads 8 --max-entries-per-thread 500 --max-tasks-per-thread 512 > isc10-worker-snapshot.jsonl
# output sha256 3d976aac3936fa6b5f9ac4d3a62cc519a5b984fbf8b52d861a15f5ddefd46b22
# byte-identical to the documented 0.4.0 replay output on the same frozen copy
```

Output decodes (`decodeAtifAuditDocument` `ok: true`) and self-validates. Document: `status: ok`, `issues: []`, `source.kind: pi-roam-worker-snapshot`, `source.completeness: complete`, `source.inputSha256: 5831a6b2…`, `source.storeSchemaVersion: unknown`.

## How the three real in-flight gaps are represented (saved snapshot)

`indexToolPairs(audit)` returned 659 outer identity records: 656 `matched` + 3 `unmatched-call`; 0 `orphan-result`, 0 `unknown-id`, 0 `ambiguous`.

| Thread | Call entry | toolCallId (outer ID only) | tool name (from call) | Index state | callEntryIds | resultEntryIds | toolName / isError in index |
|---|---|---|---|---|---|---|---|
| 84258 | 93107 | `call_54429bcfea3e45f98ee4cc2e` | `codemode` | `unmatched-call` | `["93107"]` | `[]` | `null` / `null` |
| 89017 | 93115 | `call_d9ac4fb4c30546179eb3dc32` | `codemode` | `unmatched-call` | `["93115"]` | `[]` | `null` / `null` |
| 89025 | 93119 | `call_8c845f9203ac404bb48b2646` | `codemode` | `unmatched-call` | `["93119"]` | `[]` | `null` / `null` |

Index record shape: `callEntryId: null`, `resultEntryId: null`, `toolName: null`, `isError: null` for `unmatched-call`; no neighboring entry or repeated command was paired.

Metrics for those threads (thread scope; `matched` coverage shows the unmatched call):

| Thread | toolCalls.total | toolResults.total | toolPairs.matched | toolPairs.unmatchedCalls | toolPairs.orphanResults | toolResults.errorCount | toolResults.errorUnknownCount |
|---|---|---|---|---|---|---|---|
| 84258 | 135 | 134 | 134 (coverage 134/135) | 1 (coverage 135/135) | 0 (coverage 134/134) | 0 | 0 |
| 89017 | 65 | 64 | 64 (coverage 64/65) | 1 (coverage 65/65) | 0 (coverage 64/64) | 0 | 0 |
| 89025 | 65 | 64 | 64 (coverage 64/65) | 1 (coverage 65/65) | 0 (coverage 64/64) | 0 | 0 |

Phase boundary (last phase of each thread, exactly the phase containing the call):

| Thread | Last phase | inputEntryId | endEntryId | endStatus | endTimestamp | durationMs | completeness |
|---|---|---|---|---|---|---|---|
| 84258 | phase-6 | 90200 | null | `unterminated` | null | null | `partial` |
| 89017 | phase-4 | 90206 | null | `unterminated` | null | null | `partial` |
| 89025 | phase-3 | 90209 | null | `unterminated` | null | null | `partial` |

Phase time metrics are explicit `partial` (e.g. 84258 phase-6 `time.wallMs` 287315 with coverage `{observed: 50, total: null}`, `time.activeMs` partial 286706, `time.waitMs` partial 609); phase counts/tokens/cost from recorded entries remain observed. The thread itself keeps `completeness: complete`, all `truncation` flags false, and the document stays `status: ok` / `issues: []` — thread completeness here means the frozen read exposed the recorded thread without truncation, not that the live task had finished. Incomplete boundary is carried by `endStatus: unterminated` + phase `completeness: partial` and by `toolPairs.unmatchedCalls` / index `unmatched-call`.

ATIF representation of the last assistant step (e.g. entry 93107): `source: agent`, `stop_reason: tools` (from `toolUse`), one action `{type: "tool", action_id: "call_54429…", name: "codemode"}` with `modified_fields.arguments` = `{redactions:[{strategy:"omitted",reason:"policy",code:"METADATA_ONLY_ALLOWLIST"}]}`. The action has **no** `end_time`, **no** `errored` field, **no** `output` — absence stays absent (not `false`, not `0`, not an error). The step has no `content`. Raw NDJSON contains `content`/`arguments`/`output` only as redaction field names, no `text` key and no raw values; extension entries expose only the allowlisted metadata fields.

## Fresh snapshot: the in-flight gaps closed later

In the fresh copy (`b36d128f…`), the same outer calls already have result entries: `93107 → 93129`, `93115 → 93181`, `93119 → 93127`. Producer 0.5.0 paged runs on the three threads:

| Thread | Pages | Entries | Tasks | Phases | Calls / matched / unmatched / orphan | Former in-flight phase now |
|---|---|---|---|---|---|---|
| 84258 | 2 | 526 | 714 | 10 | 245 / 245 / 0 / 0 | phase-6 `90200..96366`, `final-stop`, 1012570 ms, complete |
| 89017 | 1 | 356 | 503 | 6 | 165 / 165 / 0 / 0 | phase-4 `90206..94734`, `final-stop`, 501113 ms, complete |
| 89025 | 2 | 471 | 676 | 5 | 225 / 225 / 0 / 0 | phase-3 `90209..96196`, `final-stop`, 921430 ms, complete |

All three composed documents: `status: ok`, `issues: []`, `completeness: complete`. So the old gaps were real in-flight boundaries at capture time, not corruption and not permanent losses; the saved snapshot stays as the immutable incomplete-boundary receipt and is not backfilled.

## Applicability to ISC-10

**Applicable — as a real observed incomplete boundary, not as a corrupted boundary.** ISC-10 asks for deterministic frozen processing that preserves identity/boundaries/exact own call-result pairs/order/negatives without publishing raw, and its threshold explicitly includes a real "повреждённой или неполной границы". This snapshot supplies the *incomplete* side from real data:

- **Own pair preserved, no false link:** the three calls have no result at capture; `indexToolPairs` returns `unmatched-call` with both direct ids null and empty `resultEntryIds`; no neighbor, repeated command name or other thread is substituted; 0 `ambiguous`, 0 `unknown-id`, 0 `orphan-result`.
- **Absence is not error and not zero call:** `toolCalls.total` still counts the call (135/65/65), `toolResults.total` does not (134/64/64), `toolPairs.unmatchedCalls` is observed 1 with coverage 135/135, `errorCount`/`errorUnknownCount` are 0 and no error step/action is invented; the unmatched action has no `errored`/`end_time`/`output`.
- **Boundary explicit:** the containing phase is `unterminated`/`partial` with null end/duration, and its time metrics are `partial`; no final-stop is claimed.
- **Identity/determinism/privacy:** `source.inputSha256` equals the frozen main SHA-256; main/WAL hashes and originals unchanged; 0.5.0 output is byte-identical to the documented 0.4.0 output (`3d976aac…`); no raw content/arguments/output/text published. All 656 real matched pairs and 3 real unmatched calls checked; no real `ambiguous`/`orphan`/`unknown-id`/cross-thread/neighbor/order-inversion case occurred in this slice, so those remain **Unknown** rather than simulated.
- **Not corrupted boundary:** `integrity_check` is `ok`, the read returns `status: ok` with `issues: []` (no `UNSUPPORTED_*`, no `SNAPSHOT_CORRUPT`), and the later real snapshot closes the same calls. A real corrupted-boundary case was not observed in available authorized data → stays Unknown (no synthetic construction); the same holds for real cross-thread/neighbor/order-inversion negatives.

**Return condition.** (1) The in-flight gap returns when a later authorized frozen snapshot contains the result entry for the same thread + toolCallId and a final stop closes the phase — observed here (`93107→93129`, `93115→93181`, `93119→93127`; phases `final-stop`; `unmatchedCalls=0`); the old snapshot is not rewritten. (2) Unobserved ISC-10 negatives (corrupted boundary, cross-thread/neighbor/order-inversion ambiguity) return only if such a case is encountered in an authorized real snapshot; otherwise they remain explicit Unknown.

**Consumer note / limit.** Because the read itself is complete and untruncated, document `status` is `ok` and thread `completeness` is `complete` even with in-flight gaps; a consumer must read phase `endStatus`/`completeness` and `toolPairs.unmatchedCalls` (or `indexToolPairs`) to see the incomplete boundary and must not treat `ok` as "all tool calls completed".
