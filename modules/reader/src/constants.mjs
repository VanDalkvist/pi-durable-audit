export const FORMAT_VERSION = 1;
export const DURABLE_OWNER = "pi.harness.durable";
export const TEMP_PREFIX = "pi-durable-audit-reader-";
export const PAGE_SIZE = 50;

export const HARD_LIMITS = Object.freeze({
  maxThreads: 16,
  maxEntriesPerThread: 500,
  maxTasksPerThread: 512,
});

export const ALLOWED_ROLES = Object.freeze(["main", "reviewer", "worker", "unknown"]);
export const THREAD_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const RECOGNIZED_ENTRY_KINDS = Object.freeze([
  "pi.user",
  "pi.assistant",
  "pi.tool-result",
  "pi.system",
  "pi.compaction",
  "pi.reset",
  "pi.harness.input",
]);

export const STOP_REASONS = Object.freeze([
  "pending",
  "stop",
  "length",
  "toolUse",
  "error",
  "aborted",
  "deferred",
  "unknown",
]);

export const COMPACTION_REASONS = Object.freeze(["manual", "threshold", "overflow", "unknown"]);

export const TASK_STATUSES = Object.freeze([
  "pending",
  "running",
  "waiting",
  "sleeping",
  "completing",
  "terminal",
  "completed",
  "failed",
  "aborted",
  "cancelled",
  "unknown",
]);

export const ISSUE_CODES = Object.freeze({
  UNSUPPORTED_STORE_SCHEMA: "UNSUPPORTED_STORE_SCHEMA",
  UNSUPPORTED_DURABLE_TABLES: "UNSUPPORTED_DURABLE_TABLES",
  UNSUPPORTED_TABLE_VERSION: "UNSUPPORTED_TABLE_VERSION",
  ALLOWED_THREAD_NOT_FOUND: "ALLOWED_THREAD_NOT_FOUND",
  ENTRIES_TRUNCATED: "ENTRIES_TRUNCATED",
  TASKS_TRUNCATED: "TASKS_TRUNCATED",
  UNKNOWN_ENTRY_KIND: "UNKNOWN_ENTRY_KIND",
  LEDGER_INVALID: "LEDGER_INVALID",
  ENTRY_FIELDS_TRUNCATED: "ENTRY_FIELDS_TRUNCATED",
  LEDGER_TRUNCATED: "LEDGER_TRUNCATED",
});

export const ERROR_CODES = Object.freeze({
  INVALID_OPTIONS: "INVALID_OPTIONS",
  INVALID_HARNESS: "INVALID_HARNESS",
  SNAPSHOT_PATH_INVALID: "SNAPSHOT_PATH_INVALID",
  SERVER_STORE_REFUSED: "SERVER_STORE_REFUSED",
  SNAPSHOT_NOT_FOUND: "SNAPSHOT_NOT_FOUND",
  SNAPSHOT_NOT_FILE: "SNAPSHOT_NOT_FILE",
  SNAPSHOT_UNREADABLE: "SNAPSHOT_UNREADABLE",
  INVALID_SNAPSHOT_FILE: "INVALID_SNAPSHOT_FILE",
  SNAPSHOT_CORRUPT: "SNAPSHOT_CORRUPT",
  THREAD_LIMIT_EXCEEDED: "THREAD_LIMIT_EXCEEDED",
  LIMIT_OUT_OF_RANGE: "LIMIT_OUT_OF_RANGE",
  PI_DURABLE_UNAVAILABLE: "PI_DURABLE_UNAVAILABLE",
  INVALID_CONTINUATION: "INVALID_CONTINUATION",
  CONTINUATION_MISMATCH: "CONTINUATION_MISMATCH",
  READ_FAILED: "READ_FAILED",
});
