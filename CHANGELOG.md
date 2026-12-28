# Changelog

## 0.2.3 (unreleased pre-release candidate)

- Release-blocker follow-up from real A/B aggregate check: arbitrary `sectionKeys` string array in `pi.system` entry facts could contain path-like strings rejected by the consumer privacy/path filter. `sectionKeys` is removed completely from reader projection, extension schema and generated JSON Schema; replaced by safe structural `sectionCount` (integer 0..64; excess/invalid section maps keep the previous truncation flag). No raw section key strings or hashes are emitted. Consumer path/credential filter is unchanged and not weakened; toolsAdded/toolsRemoved and all other controls remain. Synthetic control with slash/path-like section keys proves only `sectionCount` appears. Version 0.2.3; tag `v0.2.2` is not moved. Separate independent review and consumer update required.

## 0.2.2 (unreleased pre-release candidate)

- Independent review follow-up (M8 + consumer no-filesystem blocker):
  - Public `pi-durable-audit/schema` is fully filesystem-free: official ATIF v2.0 JSON Schemas are embedded as ESM constants (`modules/contract/atif-schema-embedded.mjs`, verified equal to vendored Apache-2.0 files); no `node:fs`/`node:path`/`node:url` imports or `readFileSync`; deleting the package's `atif-schema/` directory no longer affects decoding and cannot leak a raw ENOENT path.
  - Chronology guarantee: encoder keeps ATIF `step.start_time` non-decreasing (orphan tool results become point-time system steps; out-of-order entry timestamps omit ATIF step times while raw facts remain in extension entries); decoder validates `chronology-inversion` (start>end on session/trajectory/step/action or backwards step start_time) and reports safe `chronology-inversion` findings. New synthetic fixtures `narrow-chronology-positive.atif.jsonl` / `narrow-chronology-negative.atif.jsonl` validated with official `atif validate --strict` (0 findings / chronology-inversion rejection).
  - Tags: repository automation creates version tags on push, so `v0.2.0` (a004203), `v0.2.1` (b9306b9) and `v0.2.2` (af3680a, the candidate that passed independent code re-review) exist as immutable candidate tags and are not moved; tag timing is recorded honestly in the Arc Loop assessment.

## 0.2.1 (unreleased pre-release candidate)

- Fixes from independent review and real-snapshot aggregate check:
  - `normalized` thread facts now carry `truncation: { entries, entriesFields, unknownKind, tasks, ledger }`; independent metrics/phases use their own domain completeness, so `TASKS_TRUNCATED` keeps overall `status: partial`, thread completeness `partial` and task metrics `partial` without degrading entries/time/token/tool/phase metrics. Counterexample with `ENTRIES_TRUNCATED` still degrades entry-derived metrics and phase completeness.
  - Safe tasks bound raised from 64 to 512 (explicit `maxTasksPerThread` 1..512) so real cases with 150/80 tasks fit; extension schema `bounds.maxTasksPerThread` updated; extension default limit 512.
  - Reader projection rejects fractional/unsafe token counts, out-of-RFC3339-range timestamps and control characters in string identifiers (null + partial), instead of producing ATIF-invalid documents; whitespace tool names remain accepted; timestamp ISO conversion is range-guarded.
  - CLI `audit` self-validates the generated ATIF document and fails safely (`ATIF_SELF_VALIDATION_FAILED`, exit 1) instead of printing an invalid document with exit 0.
  - Metrics: cost provenance distinguishes `totalFromProvider: null` (`cost.provenanceUnknownCount`; provenance `unknown`/`mixed`, never `catalog-estimate`); `tokens.totalFormulaMismatchCount` is `not-applicable` with zero assistants.
  - Encoder cleanup; Changelog/tag history clarified; version 0.2.1 (tag `v0.2.0` remains the pre-review candidate `a004203` and is not moved).

## 0.2.0

- Initial public metadata-only session audit candidate (tag `v0.2.0` at `a004203`): explicit frozen snapshot and live/read-only pure Pi Durable 1.12.0 `Harness` sources, deterministic metrics/phases, valid metadata-only ATIF v2.0 `trajectories` NDJSON transfer with official schemas and extension namespace, real Durable extension (`session_audit`), CLI, clean-consumer proof, official Python CLI validation. Superseded by 0.2.1 fixes.

## 0.1.0

- Early scope skeleton only (scope README/AGENTS, `.gitignore`, package skeleton/fixture); no runtime code. Tag `v0.1.0` points at `36fca0d`.
