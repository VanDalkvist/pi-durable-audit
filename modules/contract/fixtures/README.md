# Synthetic ATIF controls

These files are synthetic only. No real database, session, prompt, path or secret was opened or copied.

- `narrow-input.json`: frozen internal metadata-only input (`NormalizedAuditInput`) with one thread `1` and two phases: task `[1000,1200]` and follow-up `[2000,2150]`.
- `narrow.atif.jsonl`: metadata-only ATIF v2.0 `trajectories` document produced by:
  `readFrozenSnapshot`/`readHarnessSnapshot` -> `computeMetrics` -> `encodeAuditAtif` (for this fixture: `narrow-input.json` -> `computeMetrics` -> `encodeAuditAtif`).
- `narrow-system-section.atif.jsonl`: synthetic metadata-only document with a `pi.system` entry carrying `sectionCount: 2` (slash/path-like source keys are counted by the reader and never emitted; see reader strict-projection test). Decoded entry has `sectionCount` and no `sectionKeys`; official strict validation -> 0 findings.
- `narrow-chronology-positive.atif.jsonl`: synthetic metadata-only document with an out-of-order input timestamp and an orphan tool-result; ATIF step times remain non-decreasing (affected steps omit ATIF times, raw timestamps stay in extension entries); official `atif validate --strict` -> 0 findings.
- `narrow-chronology-negative.atif.jsonl`: same document mutated so step 3 `start_time` precedes step 2; public decoder and official strict CLI report `chronology-inversion`.
- `narrow-negative.atif.jsonl`: deterministic negative control derived from the positive document with three defects:
  1. unknown field on line-1 `meta` (with a canary value that must not be echoed),
  2. `step.metrics.input_tokens = 1` while `cache_read_tokens + cache_write_tokens = 3` (non-inclusive token accounting),
  3. a `step_id` gap (`4` changed to `5`).

## Expected results

- Public decoder `validateAtifAuditDocument` / `decodeAtifAuditDocument`:
  - positive: `{ ok: true }`, decoded `audit` with phases `phase-1`/`phase-2`, 125 thread/phase metric facts and 44 total metric facts (169 facts total);
  - negative: `{ ok: false, findings: [{code:"schema-violation",line:1},{code:"non-inclusive-tokens",line:4},{code:"non-contiguous-step-id",line:6}] }`, no canary in findings.
- Official ATIF Python CLI 2.0.0 (`harbor-framework/atif` commit `8fae085020bd737a3fc712cfbcae032cb8433c49`), strict validation:
  `uv run --python 3.12 --with 'atif[cli]==2.0.0' atif validate --strict --json narrow.atif.jsonl` -> 0 findings;
  negative -> findings `unknown-field`, `non-inclusive-tokens`, `non-contiguous-step-id`.
- Unsupported snapshots still produce a valid single-line ATIF document with `audit.status = "unsupported"` (also 0 official findings).
