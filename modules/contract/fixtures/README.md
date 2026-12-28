# Synthetic ATIF controls

These files are synthetic only. No real database, session, prompt, path or secret was opened or copied.

- `narrow-input.json`: frozen internal metadata-only input (`NormalizedAuditInput`) with one thread `1` and two phases: task `[1000,1200]` and follow-up `[2000,2150]`.
- `narrow.atif.jsonl`: metadata-only ATIF v2.0 `trajectories` document produced by:
  `readFrozenSnapshot`/`readHarnessSnapshot` -> `computeMetrics` -> `encodeAuditAtif` (for this fixture: `narrow-input.json` -> `computeMetrics` -> `encodeAuditAtif`).
- `narrow-negative.atif.jsonl`: deterministic negative control derived from the positive document with three defects:
  1. unknown field on line-1 `meta` (with a canary value that must not be echoed),
  2. `step.metrics.input_tokens = 1` while `cache_read_tokens + cache_write_tokens = 3` (non-inclusive token accounting),
  3. a `step_id` gap (`4` changed to `5`).

## Expected results

- Public decoder `validateAtifAuditDocument` / `decodeAtifAuditDocument`:
  - positive: `{ ok: true }`, decoded `audit` with phases `phase-1`/`phase-2`, 122 thread/phase metric facts and 43 total metric facts (165 facts total);
  - negative: `{ ok: false, findings: [{code:"schema-violation",line:1},{code:"non-inclusive-tokens",line:4},{code:"non-contiguous-step-id",line:6}] }`, no canary in findings.
- Official ATIF Python CLI 2.0.0 (`harbor-framework/atif` commit `8fae085020bd737a3fc712cfbcae032cb8433c49`), strict validation:
  `uv run --python 3.12 --with 'atif[cli]==2.0.0' atif validate --strict --json narrow.atif.jsonl` -> 0 findings;
  negative -> findings `unknown-field`, `non-inclusive-tokens`, `non-contiguous-step-id`.
- Unsupported snapshots still produce a valid single-line ATIF document with `audit.status = "unsupported"` (also 0 official findings).
