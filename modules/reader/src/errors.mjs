import { ERROR_CODES, ISSUE_CODES } from "./constants.mjs";

/** Safe messages: codes only, never raw paths, values, SQL, rows or SDK payloads. */
const SAFE_MESSAGES = Object.freeze({
  [ERROR_CODES.INVALID_OPTIONS]: "Invalid reader options",
  [ERROR_CODES.INVALID_HARNESS]: "Invalid Durable harness",
  [ERROR_CODES.SNAPSHOT_PATH_INVALID]: "Invalid snapshot path",
  [ERROR_CODES.SERVER_STORE_REFUSED]: "Server store paths are refused",
  [ERROR_CODES.SNAPSHOT_NOT_FOUND]: "Snapshot file not found",
  [ERROR_CODES.SNAPSHOT_NOT_FILE]: "Snapshot path is not a regular file",
  [ERROR_CODES.SNAPSHOT_UNREADABLE]: "Snapshot file is not readable",
  [ERROR_CODES.INVALID_SNAPSHOT_FILE]: "Not a valid SQLite snapshot",
  [ERROR_CODES.SNAPSHOT_CORRUPT]: "Snapshot is corrupt",
  [ERROR_CODES.THREAD_LIMIT_EXCEEDED]: "Allowed threads exceed the thread limit",
  [ERROR_CODES.LIMIT_OUT_OF_RANGE]: "Limit is outside the allowed range",
  [ERROR_CODES.PI_DURABLE_UNAVAILABLE]: "Pi Durable public modules are unavailable",
  [ERROR_CODES.INVALID_CONTINUATION]: "Invalid paging continuation",
  [ERROR_CODES.CONTINUATION_MISMATCH]: "Paging continuation does not match the source or allowlist",
  [ERROR_CODES.READ_FAILED]: "Snapshot could not be read",
});

export class PiDurableReaderError extends Error {
  constructor(code, options) {
    const safeCode =
      typeof code === "string" && Object.hasOwn(SAFE_MESSAGES, code) ? code : ERROR_CODES.READ_FAILED;
    const hasCause = options !== null && typeof options === "object" && options.cause !== undefined;
    super(SAFE_MESSAGES[safeCode], hasCause ? { cause: options.cause } : undefined);
    this.name = "PiDurableReaderError";
    this.code = safeCode;
  }
}

/** Internal signal: valid SQLite/Chord/Durable whose schema the public 1.12.0 path cannot use read-only. */
export class UnsupportedSchemaError extends Error {
  constructor(issueCode) {
    super("Unsupported schema");
    this.name = "UnsupportedSchemaError";
    this.issueCode = issueCode;
  }
}

function errorChain(error) {
  const chain = [];
  const seen = new Set();
  let current = error;
  while (current !== null && current !== undefined && chain.length < 8 && !seen.has(current)) {
    chain.push(current);
    seen.add(current);
    if (typeof current !== "object") break;
    current = current.cause;
  }
  return chain;
}

function findErrcode(error) {
  for (const item of errorChain(error)) {
    if (item !== null && typeof item === "object" && typeof item.errcode === "number") {
      return item.errcode;
    }
  }
  return undefined;
}

function chainMessages(error) {
  const messages = [];
  for (const item of errorChain(error)) {
    if (item instanceof Error) messages.push(item.message);
    else if (item !== null && typeof item === "object" && typeof item.message === "string") messages.push(item.message);
  }
  return messages.join(" | ");
}

function hasSyntaxError(error) {
  return errorChain(error).some((item) => item instanceof SyntaxError);
}

/**
 * Maps a failure raised while reading through the public Durable APIs to a safe reader error,
 * preserving the original failure as `cause`. SQLite 11 (corrupt) / 26 (not a database) and
 * malformed JSON cells are corrupt input; 14 is unreadable.
 */
export function classifyReadError(error) {
  if (error instanceof PiDurableReaderError || error instanceof UnsupportedSchemaError) return error;
  const errcode = findErrcode(error);
  const messages = chainMessages(error);
  if (errcode === 1 && /no such (table|column)/i.test(messages)) {
    return new UnsupportedSchemaError(
      /chord_/i.test(messages) ? ISSUE_CODES.UNSUPPORTED_STORE_SCHEMA : ISSUE_CODES.UNSUPPORTED_DURABLE_TABLES,
    );
  }
  if (errcode === 11 || errcode === 26 || hasSyntaxError(error)) {
    return new PiDurableReaderError(ERROR_CODES.SNAPSHOT_CORRUPT, { cause: error });
  }
  if (errcode === 14) return new PiDurableReaderError(ERROR_CODES.SNAPSHOT_UNREADABLE, { cause: error });
  return new PiDurableReaderError(ERROR_CODES.READ_FAILED, { cause: error });
}

/**
 * Maps a failure of the public read-only open chain (`openStore` → `StoreStorage.open` → `Harness.open`).
 * Public Pi Durable 1.12.0 read-only rejects any schema needing creation/migration with SQLite
 * `SQLITE_READONLY` (errcode 8), and reports table/version/encoding incompatibilities with its own
 * errors; those become an explicit `unsupported` result instead of a zero/success snapshot.
 * SQLite 11/26 and everything unclassified become safe errors with the original cause.
 */
export function classifyOpenFailure(stage, error) {
  if (error instanceof PiDurableReaderError || error instanceof UnsupportedSchemaError) return error;
  const errcode = findErrcode(error);
  const messages = chainMessages(error);
  const storeSchema = () => new UnsupportedSchemaError(ISSUE_CODES.UNSUPPORTED_STORE_SCHEMA);
  const durableTables = () => new UnsupportedSchemaError(ISSUE_CODES.UNSUPPORTED_DURABLE_TABLES);
  const tableVersion = () => new UnsupportedSchemaError(ISSUE_CODES.UNSUPPORTED_TABLE_VERSION);

  if (errcode === 8) return stage === "store" ? storeSchema() : durableTables();
  if (/SQLite schema version \d+ is newer than supported version/i.test(messages)) return storeSchema();
  if (/database encoding is .+, not UTF-8/i.test(messages)) return storeSchema();
  if (/the store has version \d+, newer than the code's|older than the history's base/i.test(messages)) {
    return tableVersion();
  }
  if (/is recorded with another definition|is recorded migrating/i.test(messages)) return durableTables();
  if (/StoreStorage: document .* cannot be migrated/i.test(messages)) return durableTables();
  if (errcode === 1 && /no such (table|column)/i.test(messages)) {
    return stage === "store" || /chord_/i.test(messages) ? storeSchema() : durableTables();
  }
  if (/the metadata row is missing|schema metadata is missing/i.test(messages)) {
    return new PiDurableReaderError(ERROR_CODES.SNAPSHOT_CORRUPT, { cause: error });
  }
  if (errcode === 11 || errcode === 26) {
    return new PiDurableReaderError(ERROR_CODES.SNAPSHOT_CORRUPT, { cause: error });
  }
  if (errcode === 14) {
    return new PiDurableReaderError(ERROR_CODES.SNAPSHOT_UNREADABLE, { cause: error });
  }
  return new PiDurableReaderError(ERROR_CODES.READ_FAILED, { cause: error });
}
