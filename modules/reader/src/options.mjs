import { Schema } from "effect";
import { ALLOWED_ROLES, ERROR_CODES, HARD_LIMITS } from "./constants.mjs";
import { PiDurableReaderError } from "./errors.mjs";
import { normalizePagingOptions } from "./paging.mjs";

const ROLE = Schema.Literals(ALLOWED_ROLES);
const THREAD_ID_STRING = Schema.String.check(Schema.isPattern(/^[1-9][0-9]{0,15}$/));
const FINITE = Schema.Finite;
const NUMERIC_ID = Schema.String.check(Schema.isPattern(/^[0-9]{1,16}$/));
const PAGING_RANGE = Schema.Struct({
  after: Schema.optional(Schema.NullOr(NUMERIC_ID)),
  upTo: Schema.optional(Schema.NullOr(NUMERIC_ID)),
});
const PAGING_THREAD = Schema.Struct({
  entries: Schema.optional(PAGING_RANGE),
  tasks: Schema.optional(PAGING_RANGE),
});
const PAGING_SHAPE = Schema.Struct({
  continuation: Schema.optional(Schema.String),
  ranges: Schema.optional(Schema.Record(THREAD_ID_STRING, PAGING_THREAD)),
});

const LIMITS_SHAPE = Schema.Struct({
  maxThreads: FINITE,
  maxEntriesPerThread: FINITE,
  maxTasksPerThread: FINITE,
});

const ROLES_SHAPE = Schema.Record(Schema.String, ROLE);

const FROZEN_OPTIONS_SHAPE = Schema.Struct({
  snapshotPath: Schema.String,
  allow: Schema.Struct({
    threadIds: Schema.Array(THREAD_ID_STRING),
    roles: Schema.optional(ROLES_SHAPE),
  }),
  limits: LIMITS_SHAPE,
  paging: Schema.optional(PAGING_SHAPE),
});

const HARNESS_OPTIONS_SHAPE = Schema.Struct({
  threadIds: Schema.Array(THREAD_ID_STRING),
  roles: Schema.optional(ROLES_SHAPE),
  limits: LIMITS_SHAPE,
  paging: Schema.optional(PAGING_SHAPE),
});

const FROZEN_KEYS = new Set(["snapshotPath", "allow", "limits", "paging"]);
const DECODE_OPTIONS = { onExcessProperty: "error" };
const MAX_INPUT_THREAD_IDS = 4096;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalid() {
  throw new PiDurableReaderError(ERROR_CODES.INVALID_OPTIONS);
}

function decode(schema, input) {
  try {
    return Schema.decodeUnknownSync(schema)(input, DECODE_OPTIONS);
  } catch {
    invalid();
  }
}

function validSnapshotPath(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 4096 &&
    !value.includes("\u0000")
  );
}

function precheckSnapshotPath(input) {
  if (!isPlainObject(input)) return;
  const keys = Object.keys(input);
  if (!keys.every((key) => FROZEN_KEYS.has(key))) return;
  if (!Object.hasOwn(input, "snapshotPath")) return;
  if (!validSnapshotPath(input.snapshotPath)) {
    throw new PiDurableReaderError(ERROR_CODES.SNAPSHOT_PATH_INVALID);
  }
}

function precheckThreadCount(input, nested) {
  if (!isPlainObject(input)) return;
  const container = nested && isPlainObject(input.allow) ? input.allow : input;
  if (Array.isArray(container.threadIds) && container.threadIds.length > MAX_INPUT_THREAD_IDS) {
    throw new PiDurableReaderError(ERROR_CODES.THREAD_LIMIT_EXCEEDED);
  }
}

function normalizeScope(rawThreadIds, rawRoles, rawLimits) {
  if (!Array.isArray(rawThreadIds) || rawThreadIds.length === 0) invalid();
  const threadIds = [];
  const seen = new Set();
  for (const value of rawThreadIds) {
    if (typeof value !== "string" || !/^[1-9][0-9]{0,15}$/.test(value)) invalid();
    const numeric = Number(value);
    if (!Number.isSafeInteger(numeric) || numeric <= 0) invalid();
    if (seen.has(value)) invalid();
    seen.add(value);
    threadIds.push(value);
  }
  if (threadIds.length > HARD_LIMITS.maxThreads) {
    throw new PiDurableReaderError(ERROR_CODES.THREAD_LIMIT_EXCEEDED);
  }
  const roles = {};
  if (rawRoles !== undefined) {
    if (!isPlainObject(rawRoles)) invalid();
    for (const [id, role] of Object.entries(rawRoles)) {
      if (!seen.has(id)) invalid();
      if (typeof role !== "string" || !ALLOWED_ROLES.includes(role)) invalid();
      roles[id] = role;
    }
  }
  if (!isPlainObject(rawLimits)) invalid();
  const limits = {};
  for (const key of ["maxThreads", "maxEntriesPerThread", "maxTasksPerThread"]) {
    const value = rawLimits[key];
    if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) invalid();
    if (value < 1 || value > HARD_LIMITS[key]) {
      throw new PiDurableReaderError(ERROR_CODES.LIMIT_OUT_OF_RANGE);
    }
    limits[key] = value;
  }
  if (threadIds.length > limits.maxThreads) {
    throw new PiDurableReaderError(ERROR_CODES.THREAD_LIMIT_EXCEEDED);
  }
  return { threadIds, roles, limits };
}

export function validateFrozenOptions(input) {
  precheckSnapshotPath(input);
  precheckThreadCount(input, true);
  if (input === null || input === undefined || typeof input !== "object") invalid();
  const decoded = decode(FROZEN_OPTIONS_SHAPE, input);
  if (!validSnapshotPath(decoded.snapshotPath)) {
    throw new PiDurableReaderError(ERROR_CODES.SNAPSHOT_PATH_INVALID);
  }
  const scope = normalizeScope(decoded.allow.threadIds, decoded.allow.roles, decoded.limits);
  const paging = normalizePagingOptions(decoded.paging, scope.threadIds);
  return { snapshotPath: decoded.snapshotPath, ...scope, ...(paging === undefined ? {} : { paging }) };
}

export function validateHarnessOptions(input) {
  precheckThreadCount(input, false);
  if (!isPlainObject(input)) invalid();
  const decoded = decode(HARNESS_OPTIONS_SHAPE, input);
  const scope = normalizeScope(decoded.threadIds, decoded.roles, decoded.limits);
  const paging = normalizePagingOptions(decoded.paging, scope.threadIds);
  return { ...scope, ...(paging === undefined ? {} : { paging }) };
}
