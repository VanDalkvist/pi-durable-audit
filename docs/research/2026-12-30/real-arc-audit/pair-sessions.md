# Arc 26 ISC-6 · real paired sessions presence check (read-only)

Scope: read-only verification that the new real paired sessions `paired-latest` and `paired-old` exist and are retained in the worker store, with their model, threads, time boundaries, statuses and volume, and that `paired-old` did not write to the live project's `.agent-tools` / `.arc-loop`. Only real data was used; no synthetic test, fixture or constructed control was run. Only safe aggregates, hashes, ids, timestamps, counts, model/tool names and conclusions are published; no raw content, prompts, secrets or personal paths.

## Input: consistent read-only copy

- Source: current worker `store.sqlite` + `store.sqlite-wal`, copied read-only (`mode=ro`, no `immutable=1`) into a private `/tmp` directory (`chmod 700`, files `600`); original never opened directly and not modified.
- Accepted copy: `store.sqlite` SHA-256 `9b9469190ebfcba0ca94d48cef3d9d4bd62bca80d2b4916bfbff55a305710700`, `store.sqlite-wal` SHA-256 `e1190bf4600aded457ed2ba30cfe02c0109b653c60abe295fed48759d2b95e84`; copied about `2026-12-30 13:20 UTC`; `PRAGMA integrity_check` = `ok`; 33659 entries / 109 conversations / min–max entry id `8..108332`; both hashes unchanged after all reads.
- Method note: a first concurrent `cp` while the worker was writing produced a torn copy that failed `integrity_check` (freelist/index/tree inconsistencies) and was discarded; a retry captured a consistent pair whose `integrity_check` is `ok`. A torn copy is not used as evidence here.
- Producer run: `pi-durable-audit` 0.5.0 CLI, Node `v26.13.1`:

```sh
node modules/cli/bin.mjs audit --snapshot "$COPY/store.sqlite" \
  --thread 106738 --thread 106746 --role 106738=worker --role 106746=worker \
  --max-threads 2 --max-entries-per-thread 500 --max-tasks-per-thread 512 > pair-sessions.jsonl
# output sha256 cdcde96514750abecdb85b073219e90dd8872232e08eaf233a1f8143c9ff54e6
```

Decoded (`decodeAtifAuditDocument` ok), self-validated: document `status: ok`, `issues: []`, `source.kind: pi-roam-worker-snapshot`, `source.completeness: complete`, `source.inputSha256: 9b946919…` (= main copy SHA-256), `source.storeSchemaVersion: unknown`.

## Identification and threads

- Both ids are real Pi `conversation_id`s in `pi.harness.durable:conversations` and in `pi.harness.durable:entries` (`conversation_id`). No fallback search was needed; each id resolves to exactly one conversation with 99 entries.
- **106738 = paired-latest** (session assignment metadata: uses product 0.43.1 via the installed live CLI; does not read paired-old output). **106746 = paired-old** (uses preserved product 0.41.1 from the shared `.arc-loop-cli` backup archive, frozen input copy, writes under `/tmp`; does not read paired-latest output). The mapping comes from the session's own assignment metadata (not published).
- Thread facts: both `owner_conversation_id = 1`, `owner_task_id` = `106737` (106738) / `106745` (106746), `parentId: null`, producer role label `worker`, producer `ownerConversationId: "1"`.
- Inputs: 106738 has 3 `pi.harness.input` entries (first author `conversation` id `1` `main=true`; then lead conversation `80702` `main=false` ×2); 106746 has 5 inputs (first `1` main; then `80702` ×4, two of them mid-phase nudges). Both are conversation-authored tasks; no subagent/plugin input opened phases.

## Model

Both sessions: provider `opencode-go`, model `deepseek-v4.1-flash`, API `openai-completions` — identical for every assistant entry (49/49 for 106738, 48/48 for 106746).

## Volume, statuses, time boundaries

| Thread | Label | Entries | assistant / tool-result / input / system | Tasks | Tool calls / matched / unmatched / orphan | Errors | Phases (complete final-stop) | Tokens total | Cost total (catalog estimate, not payment) | Wall / active / wait ms |
|---|---|---|---|---|---|---|---|---|---|---|
| 106738 | paired-latest | 99 | 49 / 46 / 3 / 1 | 137 (137 terminal) | 46 / 46 / 0 / 0 | 0 | 3 / 3 | 5 301 393 | 0.072540078 | 688 666 / 431 239 / 257 427 |
| 106746 | paired-old | 99 | 48 / 45 / 5 / 1 | 142 (140 terminal + 2 sleeping) | 45 / 45 / 0 / 0 | 0 | 3 / 3 | 5 443 272 | 0.135772032 | 846 366 / 689 487 / 156 879 |

- Tool calls: 106738 = `codemode` 42, `read` 2, `write` 2; 106746 = `codemode` 45 (all via codemode). `indexToolPairs`: 91 records = 91 `matched`, 0 `unmatched-call`/`orphan-result`/`unknown-id`/`ambiguous`. No tool-result errors (`errorCount 0`, `errorUnknownCount 0`). Nested metadata: 106738 present 42/calls 42; 106746 present 45/calls 47.
- Assistant stop reasons: 106738 3 `stop` + 46 `toolUse`; 106746 3 `stop` + 45 `toolUse`.
- Task kinds/statuses: 106738 `pi.generation` terminal 49, `pi.tool` terminal 88. 106746 `pi.generation` terminal 48, `pi.tool` terminal 92, `pi.subagents.reporter` **sleeping** 2 (background: true, abortRequested: false, endedAt null; task ids 107828 started 13:13:21 UTC and 108222 started 13:18:28 UTC). Thread truncation flags all false; both thread `completeness: complete`.
- Cost provenance: all assistant entries `totalFromProvider: false` → `cost.provenance: catalog-estimate`; `cost.payment: unknown`; not a payment. Ledger present for both (`modelUsages` one entry each, `timeKnown:false`, `comparableToEntries:false`); `toolUsages: []`.

Time boundaries (UTC, `2026-12-30`; machine id root owner `1`, author `80702`):

| Thread | First entry | Last entry timestamp | Last phase end (ts+duration) | First→last wall | Phases (input→end entry, final-stop, ms) |
|---|---|---|---|---|---|
| 106738 | 13:04:32.359 (entry 106759) | 13:15:52.263 | 13:16:01.025 | 688 666 ms | p1 106759→106775 1 640; p2 106839→107714 314 398; p3 107889→108076 116 140 |
| 106746 | 13:04:32.361 (entry 106762) | 13:18:28.139 | 13:18:38.727 | 846 366 ms | p1 106762→106781 2 075; p2 106842→107840 414 379; p3 107892→108228 273 841 |

- Both sessions started within 2 ms at `13:04:32` and their first three input timestamps align at `13:04:32` (entry 106759/106762), `13:06:34` (106839/106842) and `13:14:04` (107889/107892): the reserve prompt, the main paired run, and the shared-slice repeat. 106746 additionally received mid-phase inputs at 13:07:49.898 (entry 107160, inside phase-2) and 13:15:00.731 (entry 107982, inside phase-3) without splitting phases.
- All 6 phases are `endStatus: final-stop`, `completeness: complete`, method `task-input-to-first-final-stop-v1`; no unterminated/unknown phases, no `PHASES_TRUNCATED`/`PHASE_OPENING_UNKNOWN` issues.

## Did paired-old write to live `.agent-tools` / `.arc-loop`?

Evidence from the real 106746 session's own metadata and the live checkouts (all read-only):

- 106746 made 45 `codemode` calls (no other top-level tool). Analysis of all its tool-call arguments/commands: **0 occurrences of the live arc-loop-audit checkout path**; all write-like operations (`mkdir`, `tar -xzf -C`, `cp -a`, output redirections) target only `/tmp/arc26-pair-old-work/**`, `/tmp/arc26-pair-old-output/**` and `/tmp/arc26-pair-common-work/**`. The preserved 0.41.1 backup archive in the shared `.arc-loop-cli` cache and the frozen input copy `/tmp/arc26-pair-old-input` were read-only (`ls`/`shasum`/`tar -tzf`/`tar -xOzf`/`tar -xzf -C /tmp/...`); the session's own manifest re-check printed `SNAPSHOT_UNCHANGED_AFTER_READ_CMDS`.
- CLI verbs used by 106746: `arc list`, `arc show`, `vision show`, `vision compare`, `vision show/compare --help`, `history vision`, `prepare --moment`, `--version` — read-only only; no `arc observe/plan/assign/check/assess/create`, no `vision review/change`.
- Live checkout check just after the session (~13:22 UTC): `.agent-tools` — 0 files with mtime newer than the 13:04 UTC start; `.arc-loop` — 5 files changed in 13:04–13:07 UTC: arc-000026 `arc.json`, `loop.json`, `plan.json`, `assignment.json` (run-000001) and `vision/reviews/review-842963/criterionReview.json`. These are the Arc 26 setup records and the review-842963 confound named in the repeat assignments, not writes from paired-old (which has zero live-checkout path references and no write outside `/tmp`). The pi-durable-audit checkout also had 0 `.agent-tools`/`.arc-loop` files newer than 13:04 UTC.
- Conclusion: **paired-old did not write to the live `.agent-tools` or `.arc-loop`.** It used the preserved 0.41.1 backup archive read-only and copied/extracted only into `/tmp`; its own tasks are generation/tool records plus two sleeping background reporter tasks, none a write to live checkouts.

## Conclusion

Both real paired sessions are present and retained in the current worker store as Pi conversations `106738` (paired-latest) and `106746` (paired-old), both on `opencode-go/deepseek-v4.1-flash`, with owner conversation `1`, 99 entries each, three aligned complete final-stop phases between 13:04:32 and 13:18:38 UTC, and paired volumes (entries 99/99, tasks 137/142, tool calls 46/45, tokens 5.30M/5.44M). `paired-old` operated on the preserved 0.41.1 backup and `/tmp` copies only; it did not write the live `.agent-tools` or `.arc-loop` (the live `.arc-loop` changes in the window are the Arc 26 setup records and the review-842963 confound, not paired-old output).
