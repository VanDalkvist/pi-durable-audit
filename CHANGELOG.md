# Changelog

## 0.2.0 (unreleased pre-release candidate)

- Initial public metadata-only session audit: explicit frozen snapshot (Pi Roam 1.12.0 worker layout) and live/read-only pure Pi Durable 1.12.0 `Harness` sources, read only through public Pi Durable/Chord APIs (`modules/reader`).
- Deterministic single analytics engine (`modules/metrics`): entry/tool/usage/token/cost/tasks/ledger metrics plus wall/active/wait interval metrics, with state/basis/value/coverage/address/method and intra-thread task/follow-up phases (`input-to-first-final-stop-v1`).
- Public transfer document is a valid metadata-only **ATIF v2.0 `trajectories` NDJSON** document built with the official Apache-2.0 ATIF JSON Schema 2020-12 (`modules/contract`); audit-specific facts live in the namespace `https://github.com/VanDalkvist/pi-durable-audit/schema/audit/v1`.
- One public schema/decoder source (`pi-durable-audit/schema`): Effect Schema for the extension plus generated JSON Schema 2020-12 (`./atif.schema.json`), official ATIF schemas reused unchanged, Ajv2020 validation and document/semantic rules; no Pi dependency on schema import.
- Real Pi Durable extension (`pi-durable-audit/durable`): `createAuditExtension({ harness })` registers the read-only `session_audit` tool via `defineExtension`/`defineTool`; install/uninstall through a public Durable `registry`. Pure-Durable faux-provider proof included.
- CLI `pi-durable-audit` (`audit`, `validate`, `schema`, `--help`, `--version`).
- Removed from the reader path: hand-written SQL schema/row-version gate, hand-written Chord delta decoder, metadata-SQL fallback, duplicate validation/count engine from `arc-loop-audit` baseline `ab5b2af`. See `docs/before-after.md` and known losses.
- Version 0.1.0 was an early skeleton tag and is left unchanged.

## 0.1.0

- Early scope skeleton only (`README.md`, `AGENTS.md`, `.gitignore`); no runtime code.
