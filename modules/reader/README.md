# modules/reader

Offline edge for `pi-durable-audit`. Turns explicitly selected Pi Durable 1.12.0 session data into the frozen internal metadata-only form (`NormalizedAuditInput`, `formatVersion: 1`) consumed by `modules/metrics/**` and the public ATIF contract owned by `modules/contract/**`. This module does not define the public transfer format, metrics, phases, extension, CLI or package metadata.

## Exports (`pi-durable-audit/reader`)

- `readFrozenSnapshot(options)` → `Promise<NormalizedAuditInput>`
- `readHarnessSnapshot(harness, options)` → `Promise<NormalizedAuditInput>`
- `PiDurableReaderError` (safe `code`, safe `message`, optional `cause` preserving the original provider failure)

### `readFrozenSnapshot` options

```js
{
  snapshotPath: string, // one explicit frozen SQLite file; never a directory, live server store or auto-discovery
  allow: {
    threadIds: string[], // unique positive decimal Durable conversation ids; 1..min(16, limits.maxThreads)
    roles?: Record<string, "main" | "reviewer" | "worker" | "unknown">
  },
  limits: { maxThreads: number, maxEntriesPerThread: number, maxTasksPerThread: number } // 1..16 / 1..500 / 1..512
}
```

Options and limits are validated by Effect Schema (strict object shape, excess properties rejected) plus bounded semantic checks. No `mode` or SQL fallback exists.

### `readHarnessSnapshot(harness, options)`

`harness` is an already open public Pi Durable `Harness` (live or `readOnly: true`); this module never closes it. `options` is `{ threadIds, roles?, limits }` with the same bounds. Reads use only `harness.commit(tx => tx.conversation/scanTasks)` (reads only, no staged writes), `harness.conversation(id).entries(...)` and `harness.snapshot(UsageDoc, id, ctx)`.

## Frozen snapshot handling

1. Validates the explicit path: regular file, not in a refused `server/store.sqlite*` location (also after `realpath`), not a directory, SQLite 100-byte header with declared WAL mode when sidecars apply. Missing/unreadable/invalid files fail with safe codes.
2. Copies the main file and, only when the header declares WAL mode and `-wal` exists as a regular file, the `-wal` bytes into a private `0700` temporary directory (`0600` files) under Effect Scope (`Effect.acquireRelease`), so the source snapshot and its sidecars are never opened by SQLite or modified.
3. Opens the copy only through public Pi Durable 1.12.0 APIs: `openNodeSqliteDatabase(copy, { mode: "read-only" })` → `openStore(sqliteBackend(db), BACKGROUND_CONTEXT)` → `StoreStorage.open(store, "pi.harness.durable", BACKGROUND_CONTEXT)` → `Harness.open(storage, { models: createModels(), registry: createRegistry(), readOnly: true }, BACKGROUND_CONTEXT)`. Every resource (temp dir, DB, store, storage, harness) is released by Effect Scope on success and on failure.
4. Reads allowlisted conversations, tasks and the `pi.usage` ledger; fork prefixes are excluded via `minEntryId = parent.at + 1`; entries stay in storage order (ascending id). Projection is a strict metadata-only allowlist: no message text, thinking, summaries, handoffs, tool arguments/results, error text, paths, secrets, provider/model keys or DB rows. Unknown record fields are ignored safely.
5. Strict fact types for valid ATIF: usage token counters (`input`, `output`, `cacheRead`, `cacheWrite`, `reasoning`, `totalTokens`) are finite non-negative safe integers — fractional, unsafe or negative values become `null` + `truncated` (`ENTRY_FIELDS_TRUNCATED`); `costTotal` and `durationMs` are finite non-negative numbers (floats allowed); entry `timestamp` and task `startedAt`/`endedAt` are finite non-negative safe integers in the four-digit RFC3339 year range `0..253402300799999`. Optional metadata strings (`toolCalls[].id/name`, `toolCallId`, `toolName`, `compaction.head`, `toolsAdded`, `toolsRemoved`) accept spaces/whitespace but reject C0 controls (U+0000–U+001F), DEL (U+007F) and lone surrogates → `null` + `truncated`; required entry/task ids reject controls, lone surrogates and whitespace → safe `"unknown"` placeholder + `truncated` (overlong valid ids truncate to 64 chars). `pi.system` emits `sectionCount` (integer 0..64, number of `sections` keys capped at 64) and never copies or emits section key strings; a non-plain `sections` value or more than 64 keys marks the entry truncated. Discarded key spellings are not validated or copied: they cannot make an otherwise exact count incomplete.
6. Every thread carries `truncation: { entries, entriesFields, unknownKind, tasks, ledger }` (all `false` for a missing/not-present thread):
   - `entries` = entries cut at the entry limit;
   - `entriesFields` = entry field truncation or invalid fork parent metadata;
   - `unknownKind` = an unrecognized entry kind was mapped to `"unknown"`;
   - `tasks` = tasks cut at the task limit or malformed task fields;
   - `ledger` = invalid or truncated usage ledger.
   Thread `completeness` remains the general summary (`partial` when any flag is true, `unknown` when not present, `complete` otherwise); consumers can use `truncation.tasks` to keep entry/usage/time facts observed when only tasks were cut at the 512 bound.
7. `source.inputSha256` is the SHA-256 of the copied main file (hex) for supported frozen reads and `null` for unsupported results; `source.storeSchemaVersion` is always `"unknown"` (the public read path does not expose the store schema version).

## Classification

- **Explicit `unsupported` result**: valid SQLite that the public 1.12.0 read-only path cannot use as-is — SQLite `SQLITE_READONLY` (errcode 8) during store/table open (old/new/missing store schema, table creation/migration, new/old/altered table definition), Chord schema-version/encoding errors, or `no such table/column` (errcode 1) for Chord/Durable tables during read. Returns `status: "unsupported"`, `threads: []`, `source` with `inputFormatVersion: "unknown"`, `storeSchemaVersion: "unknown"`, `completeness: "unknown"`, `inputSha256: null`, and an issue (`UNSUPPORTED_STORE_SCHEMA` | `UNSUPPORTED_TABLE_VERSION` | `UNSUPPORTED_DURABLE_TABLES`). Never zero or success.
- **Safe errors with cause**: corrupt/not-a-database SQLite (errcode 11/26), malformed JSON cells, unreadable files (errcode 14 / fs errors) → `SNAPSHOT_CORRUPT` / `SNAPSHOT_UNREADABLE` / `INVALID_SNAPSHOT_FILE`; all other provider failures → `READ_FAILED`; missing Pi Durable modules → `PI_DURABLE_UNAVAILABLE`; invalid harness → `INVALID_HARNESS`. The original thrown provider error is kept as `Error.cause`. Messages never include paths, values, SQL or payloads.
- **Partial / issues**: `ALLOWED_THREAD_NOT_FOUND` (`present: false`, `completeness: "unknown"`, empty entries/tasks, `ledger: null`), `ENTRIES_TRUNCATED`, `TASKS_TRUNCATED`, `UNKNOWN_ENTRY_KIND` (kind becomes `"unknown"`, thread partial, other threads unaffected), `ENTRY_FIELDS_TRUNCATED`, `LEDGER_INVALID`, `LEDGER_TRUNCATED`. Any issue makes `status` and `source.completeness` `partial`; missing values are `null`, never invented zero.

## Known public-API limitations (reported facts)

- The Pi Durable 1.12.0 public read path ignores row-level `$v` and `record$v` values on read; this module intentionally does not add a hand-written SQL/row-version gate, so such rows are read rather than rejected (historical documenting test removed from the active tree in 0.5.0; not re-verified on real data).
- A corrupt or missing `-wal` sidecar on a WAL-mode frozen snapshot surfaces as explicit `unsupported` (`UNSUPPORTED_STORE_SCHEMA`) when the public read-only path fails on schema/migration access; it is never treated as a successful smaller snapshot.

## Tests

The former synthetic fixture suite (`node --test modules/reader/test/*.test.mjs`) was removed from the active tree in 0.5.0 and remains only in Git history; synthetic fixtures/negative mutations are not active verification. Active verification is `scripts/verify-real.mjs` on explicitly authorized real frozen SQLite(+WAL) snapshots; its static checks still assert product sources contain no `node:sqlite`, hand-written SQL, Chord delta decoder or metadata-SQL fallback.
