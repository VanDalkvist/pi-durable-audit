# Producer replay on real authorized snapshots (0.4.0 → 0.5.0 gate)

Arc 8 (`arc-000008`, loop-000001, turn-000001, run-000001). Real authorized frozen SQLite(+WAL) snapshots were read through the public `pi-durable-audit` path (reader → metrics → ATIF v2.0 → decoder). No synthetic test, fixture, mutation or constructed control was run. Snapshots, extracted copies and specs stayed in private local `/tmp` directories (`chmod 700`); only safe aggregates, SHA-256 values, numeric ids, counts, durations and tool names are recorded here. No raw session text, prompts, secrets, private paths or personal identifiers are published.

## Versions and inputs

- Node `v26.13.1`; npm `12.2.3`; `pi-durable-audit` `0.4.0` for the replay (`89cb73e`; the 0.5.0 commit only changes docs/tests/gate/version, no reader/metrics/encoder code); `@earendil-works/chord` / `pi-durable` / `pi-ai` / `pi-schema` `1.12.0`; `effect` `4.2.1`; `ajv` `8.21.0`; `sqlite3` `3.54.0` used only for copy integrity/boundary checks.
- Archive `arc-loop-pi-raw-20261228-204633.zip`: SHA-256 `08ac75d3af791505da8b7e5c4129dafb8f9efa862d1ab72c3f3d701631febca4` (matches assignment). Extracted `store.sqlite` SHA-256 `59f0dc6fd68bf6bf8306a3707ccaa47c2c71d7d20ac576bbc26438c7aba99d1b`, `store.sqlite-wal` SHA-256 `67e433e66d17bf935829b9365e78c0ce92895964c306b7950377591bc1b3dcbd` (both match the archive README). `PRAGMA integrity_check` on a read-only copy: `ok`; `17714` entries, `68` conversations, min/max id `8..55387` — exactly matches `README.md`/`threads.csv`. SHA-256 of copy main/WAL unchanged before/after the integrity read and after all product reads.
- Archive `arc-loop-pi-raw-20261229-230722.zip`: SHA-256 `e85a644d63f8329e52571cac07e7623eba8a999f04504383e7b3385e1ab12041` (matches). Extracted `store.sqlite` SHA-256 `8e5962fc7cd1b877562a9d194130a74ca61eeaf93f1210dd2fb2dac8d20688cb`, `store.sqlite-wal` SHA-256 `922938bd388107d6a378c4b4053e71371128021c42ea3bc314c2225864f3340a` (both match README). `integrity_check`: `ok`; `25187` entries, `85` conversations, min/max id `8..80673` — matches `README.md`/`threads.csv`. Copy SHA-256 unchanged before/after.
- Newest worker snapshot: separate read-only copy of the current worker's `store.sqlite` + `store.sqlite-wal` taken `2026-12-30` about `13:41 MSK` (`10:41 UTC`) while the worker was live: main SHA-256 `5831a6b223020998845e94ac1e49e60f7c364e9dd30bba0238fd72a245c52384`, WAL SHA-256 `04e0cbf319a7ab2be3f9042807c2fce15a0de4cd9a84851716a4262f38fcd330`. On the copy: `integrity_check` `ok`; `28677` entries, `105` conversations, min/max id `8..93119`. The original worker store was not opened by the reader or by `sqlite3`; product copied the private `/tmp` copy again and left source hashes and directory listing unchanged.
- WAL boundary: all three snapshots are WAL-mode (`header[18..19]=2,2`); the reader copied main + `-wal` into its own `0700` temp directory and opened the copy read-only through public Pi Durable 1.12.0 APIs (no `immutable=1`, no source modification). A main-only copy without `-wal` fails to open read-only in `sqlite3` (`SQLITE_CANTOPEN`), confirming the WAL sidecar is required; the observed maximum entry ids (`55387`, `80673`, `93119`) were present in the reader output. No temp directories (`pi-durable-audit-reader-*`) remained after runs.

## Commands (private inputs referenced by variables; values reproducible by SHA-256)

```sh
shasum -a 256 "$HOME/Downloads/arc-loop-pi-raw-20261228-204633.zip"   # 08ac75d3…
shasum -a 256 "$HOME/Downloads/arc-loop-pi-raw-20261229-230722.zip"   # e85a644d…
# private extraction/copies (chmod 700 dir; originals untouched; no immutable=1):
#   /tmp/pda-arc8/a28/store.sqlite(+wal)   -> SNAP28   (sha 59f0dc6f… / 67e433e6…)
#   /tmp/pda-arc8/a29/store.sqlite(+wal)   -> SNAP29   (sha 8e5962fc… / 922938bd…)
#   /tmp/pda-arc8/worker/store.sqlite(+wal)-> SNAPW    (sha 5831a6b2… / 04e0cbf3…)
sqlite3 "file:/tmp/pda-arc8/check28/store.sqlite?mode=ro" "PRAGMA query_only=ON; PRAGMA integrity_check; SELECT count(*), count(DISTINCT conversation_id), min(id), max(id) FROM \"pi.harness.durable:entries\";"

# 1) 28.12, Arc 48 threads (7 threads)
node modules/cli/bin.mjs audit --snapshot "$SNAP28" \
  --thread 27951 --thread 27937 --thread 28302 --thread 28336 --thread 30203 --thread 30217 --thread 30231 \
  --role 27951=main --role 27937=reviewer --role 28302=worker --role 28336=worker --role 30203=worker --role 30217=worker --role 30231=worker \
  --max-threads 7 --max-entries-per-thread 500 --max-tasks-per-thread 512 > /tmp/pda-arc8/out/arc48-28.jsonl

# 2) 29.12, Arc 51 windows from audit-scope.csv (after = first-1; upTo inclusive)
node modules/cli/bin.mjs audit --snapshot "$SNAP29" \
  --thread 72287 --thread 72249 --thread 72257 --thread 72265 \
  --role 72287=main --role 72249=worker --role 72257=worker --role 72265=reviewer \
  --max-threads 4 --max-entries-per-thread 500 --max-tasks-per-thread 512 \
  --range 72287:entries:72293:74880 --range 72249:entries:72271:73691 --range 72257:entries:72274:73689 --range 72265:entries:72277:74775 \
  > /tmp/pda-arc8/out/arc51-29.jsonl

# 3) 29.12, Arc 54 windows
node modules/cli/bin.mjs audit --snapshot "$SNAP29" \
  --thread 72287 --thread 74924 --thread 74932 \
  --role 72287=main --role 74924=reviewer --role 74932=reviewer \
  --max-threads 3 --max-entries-per-thread 500 --max-tasks-per-thread 512 \
  --range 72287:entries:74949:80241 --range 74924:entries:75370:80134 --range 74932:entries:75373:80132 \
  > /tmp/pda-arc8/out/arc54-29.jsonl

# 4) newest worker snapshot, new Arc 19/20-related conversations
node modules/cli/bin.mjs audit --snapshot "$SNAPW" \
  --thread 84258 --thread 84266 --thread 84274 --thread 84282 --thread 84344 --thread 89009 --thread 89017 --thread 89025 \
  --role 84258=worker --role 84266=worker --role 84274=worker --role 84282=reviewer --role 84344=worker --role 89009=reviewer --role 89017=reviewer --role 89025=reviewer \
  --max-threads 8 --max-entries-per-thread 500 --max-tasks-per-thread 512 > /tmp/pda-arc8/out/arc19-20-worker.jsonl

# 5) pointwise Arc 48 events in thread 1 (example entry 28286; same for the nine listed ids)
node modules/cli/bin.mjs audit --snapshot "$SNAP28" --thread 1 --role 1=main \
  --max-threads 1 --max-entries-per-thread 500 --max-tasks-per-thread 512 \
  --range 1:entries:28285:28286 --range 1:tasks:0:1 > /tmp/pda-arc8/out/t1-28286.jsonl

# continuation example (same allowlist/limits; ranges are carried by the token)
TOKEN=$(node -e '…decoded.paging.continuation…') # local extract; printed only into argv, not published
node modules/cli/bin.mjs audit --snapshot "$SNAP29" --thread 72287 --role 72287=main \
  --max-threads 1 --max-entries-per-thread 500 --max-tasks-per-thread 512 --continuation "$TOKEN"

# 0.5.0 real-path gate
PI_AUDIT_REAL_SPEC=/tmp/pda-arc8/spec.json npm test
```

`CLI audit` self-validates each document (`validateAtifAuditDocument`), exit 0; every saved output was also decoded with `decodeAtifAuditDocument` (`ok: true`). The local spec (7 cases) and snapshot paths never enter Git; the gate prints only safe case summaries, SHA-256 values and counts.

## 1) 28.12 · Arc 48 · 7 authorized threads

`status: ok`, `issues: []`, `source.kind: pi-roam-worker-snapshot`, `source.inputSha256: 59f0dc6f…`, bounds `7 / 500 / 512`. Every thread `completeness: complete`, `truncation` all false.

| Thread | Role | Entries | Tasks | Phases (complete) | Tool calls | Matched pairs | Tool results | Tokens total | Cost total (catalog estimate, not payment) |
|---|---|---|---|---|---|---|---|---|---|
| 27951 | main | 436 | 465 | 1 (1) | 239 | 239 | 239 | 72 383 178 | 0.431717028 |
| 27937 | reviewer | 283 | 279 | 3 (3) | 178 | 178 | 178 | 22 209 890 | 0.220468188 |
| 28302 | worker | 201 | 195 | 5 (5) | 95 | 95 | 95 | 11 127 780 | 0.114039096 |
| 28336 | worker | 181 | 263 | 4 (4) | 86 | 86 | 86 | 9 887 088 | 0.111810972 |
| 30203 | worker | 154 | 150 | 3 (3) | 86 | 86 | 86 | 6 973 227 | 0.115144920 |
| 30217 | worker | 84 | 80 | 3 (3) | 46 | 46 | 46 | 2 406 731 | 0.054183252 |
| 30231 | worker | 13 | 10 | 2 (2) | 4 | 4 | 4 | 95 051 | 0.007898526 |
| **Total** | | **1352** | **1442** | **21 (21)** | **734** | **734** | **734** | **125 082 945** | **1.055261982** |

- Totals: entries assistant 587, tool-result 734, harness-input 24, system 7, user 0, unknown 0; `unmatchedCalls=0`, `orphanResults=0`, `errorCount=24`, `errorUnknownCount=0`; nested `presentCount=104`, `callCount=107`.
- Call names (734): `bash` 590, `codemode` 104, `read` 28, `write` 11, `edit` 1.
- Entry counts per thread match `threads.csv` (436/283/201/181/154/84/13).
- A/B delegation windows: `30203 phase-2` entries `30394..30845`, `final-stop`, `606022 ms`, `complete`, 85 matched pairs, 1 harness-input, 85 tool-results, tokens `6 560 781`, cost `0.096859908`, method `task-input-to-first-final-stop-v1`; `30217 phase-2` entries `30397..30714`, `final-stop`, `264164 ms`, `complete`, 46 matched pairs, 1 harness-input, 46 tool-results, tokens `2 266 059`, cost `0.043535994` (46 results include 1 error). These reproduce the previously documented real A/B numbers from the producer side.
- Lead phase: `27951 phase-1` entries `27958..31248`, `final-stop`, `6 770 853 ms`, `complete`.

## 2) 29.12 · Arc 51 and Arc 54 windows

Selection is the owner-authorized `audit-scope.csv` (window boundaries inclusive; reader `after = first-1`, `upTo = last`). Roles: lead→`main`, review/review-schema/review-store→`reviewer`, artifact-store/generation→`worker`. All outputs `issues: []`, `status: partial` because ranged windows are not complete threads and the lead's tasks exceeded one 512 page.

| Arc | Role | Thread | Window (entry ids) | Entries expected/observed | Tool results expected/observed | Tasks observed | Phases | Matched pairs | Tokens total | Cost total |
|---|---|---|---|---|---|---|---|---|---|---|
| 51 | lead | 72287 | 72294–74880 | 341 / 341 | 164 / 164 | 512 → 754 (2 pages) | 1 | 164 | 33 785 639 | 0.254084982 |
| 51 | artifact-store | 72249 | 72272–73691 | 100 / 100 | 53 / 53 | 138 | 4 | 53 | 3 583 258 | 0.078564480 |
| 51 | generation | 72257 | 72275–73689 | 117 / 117 | 60 / 60 | 112 | 3 | 60 | 4 285 912 | 0.058486302 |
| 51 | review | 72265 | 72278–74775 | 159 / 159 | 89 / 89 | 153 | 4 | 89 | 6 042 721 | 0.078487446 |
| 54 | lead | 72287 | 74950–80241 | 142 / 142 | 66 / 66 | 512 → 754 (2 pages) | 1 | 66 | 29 125 200 | 0.149321118 |
| 54 | review-schema | 74924 | 75371–80134 | 142 / 142 | 96 / 96 | 140 | 3 | 96 | 5 335 135 | 0.090132420 |
| 54 | review-store | 74932 | 75374–80132 | 120 / 120 | 72 / 72 | 118 | 3 | 72 | 3 760 100 | 0.055452247 |

- Every expected count equals the observed count in `threads.csv`/`audit-scope.csv` (entries/tool_results columns); `unmatchedCalls=0`, `orphanResults=0` in every window.
- Call names: Arc 51 windows `codemode` 208, `bash` 131, `read` 15, `write` 8, `edit` 4; Arc 54 windows `bash` 168, `codemode` 66.
- Continuation/merge: lead thread `72287` has 754 tasks (`512` + `242`); page 2 continuation succeeded with the same allowlist/limits, `mergePagedInputs` merged the chain and single-thread `composePagedAudit` succeeded (`entries 491`, `tasks 754` for the full thread). Ranged lead windows compose to `entries 341 / tasks 754` (Arc 51) and `entries 142 / tasks 754` (Arc 54), each with one phase (`72294..74880` `3 774 942 ms` and `74950..80241` `3 108 436 ms`), `completeness: partial` as documented for an incomplete thread window.
- Full thread `72287` read (`--paged`, 2 pages): `status: ok`, `issues: []`, `entries 491`, `tasks 754`, `completeness: complete`, 4 complete phases: `72294–74880` `3 774 942 ms`; `74950–80241` `3 108 436 ms`; `80288–80299` `7 546 ms`; `80522–80529` `6 756 ms`.

## 3) Newest worker snapshot · Arc 19/20-related new conversations (8 threads)

The 29.12 archive ends at entry id `80673`. The current worker snapshot contains newer conversations created after that slice; the eight below are the post-archive conversations whose records reference `arc-loop-audit` arcs 19/20 and which fit the caps. `status: ok`, `issues: []`, `source.inputSha256: 5831a6b2…`. `completeness: complete`, `truncation` all false.

| Thread | Role | Entries | Tasks | Phases (complete) | Tool calls | Matched pairs | Unmatched calls | Tool results | Tokens total | Cost total |
|---|---|---|---|---|---|---|---|---|---|---|
| 84258 | worker | 288 | 396 | 6 (5) | 135 | 134 | 1 | 134 | 33 998 917 | 0.327921936 |
| 84266 | worker | 135 | 133 | 6 (5) | 64 | 64 | 0 | 64 | 6 998 174 | 0.117062790 |
| 84274 | worker | 118 | 158 | 5 (4) | 53 | 53 | 0 | 53 | 6 126 139 | 0.080537220 |
| 84282 | reviewer | 275 | 391 | 9 (8) | 125 | 125 | 0 | 125 | 24 069 282 | 0.226917846 |
| 84344 | worker | 158 | 158 | 4 (3) | 109 | 109 | 0 | 109 | 3 211 050 | 0.049805724 |
| 89009 | reviewer | 95 | 133 | 4 (3) | 43 | 43 | 0 | 43 | 4 086 366 | 0.053900250 |
| 89017 | reviewer | 137 | 195 | 4 (3) | 65 | 64 | 1 | 64 | 4 753 874 | 0.052332990 |
| 89025 | reviewer | 136 | 189 | 3 (2) | 65 | 64 | 1 | 64 | 7 033 209 | 0.063381144 |
| **Total** | | **1342** | **1753** | **41 (33)** | **659** | **656** | **3** | **656** | **90 277 011** | **0.971859900** |

- Call names (659): `codemode` 469, `bash` 145, `edit` 23, `read` 14, `write` 7, `code` 1. Errors 5 (`errorUnknownCount=0`); nested `presentCount=466`, `callCount=446`.
- Real gaps preserved, not invented: three calls have no result in the snapshot (in-flight at copy time): thread `84258` call entry `93107`, thread `89017` call entry `93115`, thread `89025` call entry `93119` → `unmatched-call`, no `toolName`/`resultEntryId`. The final phase of every thread is `unterminated`/`partial` because these conversations were still live at the copy instant. This is honest unknown/partial, not a reader defect.

## 4) Thread 1 · pointwise Arc 48 events (28.12)

Selection rule (recorded before reading): thread-1 `pi.harness.input` entries whose author conversation is one of the seven Arc 48 threads (`27937, 27951, 28302, 28336, 30203, 30217, 30231`). Exactly nine entries match; no other thread-1 message content was read. Each was read as a one-entry window (`after=id-1`, `upTo=id`) with the thread-1 `tasks` range explicitly suppressed (`0:1`), so `status: partial`, `issues: []`, `window.entries observed=1, complete=true`, `tasks` unknown/partial (out of scope). The other 32 thread-1 entries in the span `27988..31250` could not be confidently attributed to Arc 48 and were not read (Unknown); nearby person input `25105` is a different subject and was excluded/unread.

| Entry id | Timestamp (UTC) | Kind | authorKind | authorConversationId | authorOutcome | Window |
|---|---|---|---|---|---|---|
| 27988 | 2026-12-27T23:54:30Z | pi.harness.input | subagent | 27937 | answered | 1/1 |
| 28286 | 2026-12-28T00:07:24Z | pi.harness.input | conversation | 27951 | — | 1/1 |
| 28327 | 2026-12-28T00:07:39Z | pi.harness.input | subagent | 28302 | answered | 1/1 |
| 28358 | 2026-12-28T00:07:56Z | pi.harness.input | subagent | 28336 | answered | 1/1 |
| 30190 | 2026-12-28T01:04:05Z | pi.harness.input | conversation | 27951 | — | 1/1 |
| 30266 | 2026-12-28T01:04:23Z | pi.harness.input | subagent | 30231 | answered | 1/1 |
| 30267 | 2026-12-28T01:04:23Z | pi.harness.input | subagent | 30203 | answered | 1/1 |
| 30268 | 2026-12-28T01:04:23Z | pi.harness.input | subagent | 30217 | answered | 1/1 |
| 31250 | 2026-12-28T01:47:11Z | pi.harness.input | subagent | 27951 | answered | 1/1 |

The two `conversation` inputs (`28286`, `30190`) open an unterminated task phase (`method: task-input-to-first-final-stop-v1`, `completeness: partial`, null end/duration) in the one-entry window; the seven `subagent` outcome reports do not open phases, as designed.

## 5) Verification gate result (0.5.0)

`node scripts/verify-real.mjs --spec /tmp/pda-arc8/spec.json` → exit 0, `ok: true`, `static: {version: "0.5.0", packedFiles: 31}`, 7/7 real cases passed in about 22 s: 28.12 seven threads; 29.12 Arc 51 multi-thread window; Arc 51 lead continuation/compose; Arc 54 multi-thread window; Arc 54 lead continuation/compose; full thread `72287` continuation/compose; newest worker snapshot 8 threads. Each case checks source/main/WAL SHA-256 and snapshot-directory listing before/after (unchanged), no `pi-durable-audit-reader-*` temp leak, metadata-only redaction/allowlist in ATIF steps/actions and extension entries, byte-identical repeated reads, decoder self-validation, metrics vs. actual entries and `indexToolPairs` consistency, and phase duration consistency. `npm test` without a spec fails closed with `REAL_SNAPSHOT_REQUIRED` (no synthetic fallback).

## Findings, gaps and boundaries

- **No WAL/data reading defect observed.** The unchanged 0.4.0 reader/encoder read all three real snapshots; counts match the archives' own boundary files exactly (`threads.csv`, `audit-scope.csv`, README totals); all outputs self-validate and decode; source copies and originals were not modified; temp copies cleaned up; continuations and composition work on real overflow (`72287` tasks 754 > 512) and on full/ranged windows.
- **Observed limits (honest gaps):** paged `entries` ranges do not bound `tasks` (tasks use an entry-independent id space; a shared thread's tasks cover the whole thread); ranged windows are `partial` and their phases `partial` by design; the live worker snapshot had in-flight unpaired calls and unterminated phases; thread-1 non-attributable events and the 32 other span entries remain Unknown; the pointwise thread-1 reads intentionally exclude thread-1 tasks.
- **Not re-verified without synthetic inputs:** corrupt/malformed WAL or schema negatives, refusal paths, live Harness `readHarnessSnapshot` and the pure-Durable extension install/uninstall. These previously had synthetic tests only; those tests/fixtures were removed from the active path in 0.5.0 (they remain in Git history and are not counted). Without a real observed case they stay unverified rather than being covered by constructed synthetic controls.
- **Privacy:** no raw content, prompts, secrets, personal paths or private identifiers are recorded here; all snapshot copies and the local spec stayed under private `/tmp` with `chmod 700` and were never committed.
