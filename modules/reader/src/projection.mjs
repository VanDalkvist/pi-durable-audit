import {
  COMPACTION_REASONS,
  ERROR_CODES,
  RECOGNIZED_ENTRY_KINDS,
  STOP_REASONS,
  TASK_STATUSES,
  THREAD_ID_PATTERN,
} from "./constants.mjs";
import { PiDurableReaderError } from "./errors.mjs";

const RECOGNIZED_KIND_SET = new Set(RECOGNIZED_ENTRY_KINDS);
const STOP_REASON_SET = new Set(STOP_REASONS);
const COMPACTION_REASON_SET = new Set(COMPACTION_REASONS);
const TASK_STATUS_SET = new Set(TASK_STATUSES);

const ENTRY_ID_MAX = 64;
const TASK_ID_MAX = 64;
const OPTIONAL_ID_MAX = 128;
const OPTIONAL_STRING_MAX = 128;
const STOP_REASON_MAX = 64;
const TOOL_CALLS_MAX = 32;
const SYSTEM_ARRAY_MAX = 64;
const NESTED_COUNT_MAX = 10000;
const NESTED_FINISHED_STATUSES = new Set(["ok", "error"]);
const NESTED_UNFINISHED_STATUSES = new Set(["running", "unfinished", "cancelled"]);
const LEDGER_ARRAY_MAX = 64;
const MAX_RFC3339_MS = 253402300799999;

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Rejects C0 controls, DEL and lone surrogate code units (invalid for ATIF strings). */
function hasForbiddenText(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        index += 1;
        continue;
      }
      return true;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
}

function nonNegativeFiniteResult(value) {
  if (value === null || value === undefined) return { value: null, truncated: false };
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return { value: value === 0 ? 0 : value, truncated: false };
  }
  return { value: null, truncated: true };
}

function tokenCountResult(value) {
  if (value === null || value === undefined) return { value: null, truncated: false };
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return { value: value === 0 ? 0 : value, truncated: false };
  }
  return { value: null, truncated: true };
}

/** Finite non-negative safe integer in the four-digit RFC3339 year range. */
function timestampResult(value) {
  if (value === null || value === undefined) return { value: null, truncated: false };
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_RFC3339_MS) {
    return { value: value === 0 ? 0 : value, truncated: false };
  }
  return { value: null, truncated: true };
}

function booleanOrNull(value) {
  return typeof value === "boolean" ? value : null;
}

/** Task flags: absent/null stays null without loss; a present non-boolean is truncated. */
function optionalBooleanResult(value) {
  if (value === null || value === undefined) return { value: null, truncated: false };
  if (typeof value === "boolean") return { value, truncated: false };
  return { value: null, truncated: true };
}

function corrupt() {
  throw new PiDurableReaderError(ERROR_CODES.SNAPSHOT_CORRUPT);
}

/**
 * Required identifier (entry/task id). Valid values within the bound are kept; overlong values are
 * deterministically truncated and reported as truncated, and any other shape falls back to a safe
 * placeholder so an invalid id can never break the metadata result.
 */
function requiredIdentifier(value, maxLength) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return { value: String(value), truncated: false };
  }
  if (typeof value === "string" && value.length > 0) {
    if (hasForbiddenText(value) || /\s/.test(value)) return { value: "unknown", truncated: true };
    if (value.length <= maxLength) return { value, truncated: false };
    return { value: value.slice(0, maxLength), truncated: true };
  }
  return { value: "unknown", truncated: true };
}

/** Optional string metadata: whitespace allowed; controls, lone surrogates, empty or overlong become null. */
function optionalString(value, maxLength) {
  if (value === null || value === undefined) return { value: null, truncated: false };
  if (typeof value === "string" && value.length > 0 && value.length <= maxLength && !hasForbiddenText(value)) {
    return { value, truncated: false };
  }
  return { value: null, truncated: true };
}

function optionalIdentifier(value, maxLength) {
  if (value === null || value === undefined) return { value: null, truncated: false };
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return { value: String(value), truncated: false };
  }
  if (typeof value === "string" && value.length > 0) {
    if (value.length <= maxLength && !hasForbiddenText(value)) {
      return { value, truncated: false };
    }
    return { value: null, truncated: true };
  }
  return { value: null, truncated: true };
}

function projectUsageResult(raw) {
  if (raw === null || raw === undefined) return { usage: null, truncated: false };
  if (!isPlainObject(raw)) return { usage: null, truncated: true };
  let truncated = false;
  if (raw.cost !== null && raw.cost !== undefined && !isPlainObject(raw.cost)) truncated = true;
  const cost = isPlainObject(raw.cost) ? raw.cost : {};
  const tokenField = (value) => {
    const result = tokenCountResult(value);
    if (result.truncated) truncated = true;
    return result.value;
  };
  const costField = (value) => {
    const result = nonNegativeFiniteResult(value);
    if (result.truncated) truncated = true;
    return result.value;
  };
  let totalFromProvider = null;
  if (cost.totalFromProvider !== null && cost.totalFromProvider !== undefined) {
    if (typeof cost.totalFromProvider === "boolean") {
      totalFromProvider = cost.totalFromProvider;
    } else {
      truncated = true;
    }
  }
  return {
    usage: {
      input: tokenField(raw.input),
      output: tokenField(raw.output),
      cacheRead: tokenField(raw.cacheRead),
      cacheWrite: tokenField(raw.cacheWrite),
      reasoning: tokenField(raw.reasoning),
      totalTokens: tokenField(raw.totalTokens),
      costTotal: costField(cost.total),
      totalFromProvider,
    },
    truncated,
  };
}

/** Usage allowlist: exactly eight non-negative fields, preserving zero and unknown (null) without inventing values. */
export function projectUsage(raw) {
  return projectUsageResult(raw).usage;
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (isPlainObject(value)) {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalValue(value[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalStringify(value) {
  return JSON.stringify(canonicalValue(value));
}

function projectStopReason(value) {
  if (value === null || value === undefined) return { value: null, truncated: false };
  if (typeof value === "string" && value.length === 0) return { value: null, truncated: false };
  if (typeof value === "string" && value.length <= STOP_REASON_MAX && STOP_REASON_SET.has(value)) {
    return { value, truncated: false };
  }
  return { value: null, truncated: true };
}

function projectAssistantFields(entry, first, stopReason) {
  const content = first && Array.isArray(first.content) ? first.content : [];
  const toolCalls = [];
  let truncated = false;
  for (const item of content) {
    if (!isPlainObject(item) || item.type !== "toolCall") continue;
    const id = optionalString(item.id, OPTIONAL_STRING_MAX);
    const name = optionalString(item.name, OPTIONAL_STRING_MAX);
    if (id.value === null || name.value === null) {
      truncated = true;
      continue;
    }
    if (toolCalls.length >= TOOL_CALLS_MAX) {
      truncated = true;
      continue;
    }
    toolCalls.push({ id: id.value, name: name.value });
  }
  const error = Boolean(
    first &&
      ((first.errorMessage !== undefined && first.errorMessage !== null) ||
        (first.error !== undefined && first.error !== null && first.error !== false)),
  );
  const usageResult = projectUsageResult(first ? first.usage : undefined);
  if (usageResult.truncated) truncated = true;
  entry.stopReason = stopReason.value;
  entry.usage = usageResult.usage;
  entry.toolCalls = toolCalls;
  entry.error = error;
  return truncated || stopReason.truncated;
}

// Metadata-only nested-call projection from public Pi 1.12.0 tool-result messages.
// Precedence: native `nestedCalls` ({calls, complete}) wins over `details.calls` (CodemodeNestedCall[])
// so the same calls are never counted twice. Only structural facts are returned: absence (`null`),
// explicit empty (`present:true, complete:true, count:0`), count capped at NESTED_COUNT_MAX, and
// completeness (true/false/null unknown). Call ids, names, arguments, errors, subjects, paths and
// output paths are never copied or emitted.
function projectNestedCalls(raw) {
  if (!isPlainObject(raw)) return { nested: null, truncated: true };
  let truncated = false;
  let complete = null;
  if (raw.complete !== undefined && raw.complete !== null) {
    if (typeof raw.complete === "boolean") complete = raw.complete;
    else truncated = true;
  }
  let rawCount = 0;
  if (Array.isArray(raw.calls)) {
    rawCount = raw.calls.length;
  } else if (raw.calls !== undefined && raw.calls !== null) {
    truncated = true;
  }
  const count = Math.min(rawCount, NESTED_COUNT_MAX);
  if (rawCount > NESTED_COUNT_MAX) truncated = true;
  return { nested: { present: true, complete, count }, truncated };
}

function projectDetailsCalls(calls) {
  if (!Array.isArray(calls)) return { nested: null, truncated: true };
  const rawCount = calls.length;
  let truncated = rawCount > NESTED_COUNT_MAX;
  let hasUnfinished = false;
  let hasUnknown = false;
  for (const call of calls) {
    if (!isPlainObject(call)) {
      truncated = true;
      hasUnknown = true;
      continue;
    }
    const status = call.status;
    if (typeof status === "string" && NESTED_FINISHED_STATUSES.has(status)) continue;
    if (typeof status === "string" && NESTED_UNFINISHED_STATUSES.has(status)) {
      hasUnfinished = true;
      continue;
    }
    truncated = true;
    hasUnknown = true;
  }
  const complete = hasUnfinished ? false : hasUnknown ? null : true;
  return {
    nested: {
      present: true,
      complete,
      count: Math.min(rawCount, NESTED_COUNT_MAX),
    },
    truncated,
  };
}

function projectNested(first) {
  if (!isPlainObject(first)) return { nested: null, truncated: false };
  if (first.nestedCalls !== undefined && first.nestedCalls !== null) {
    return projectNestedCalls(first.nestedCalls);
  }
  if (isPlainObject(first.details)) {
    const calls = first.details.calls;
    if (calls !== undefined && calls !== null) return projectDetailsCalls(calls);
  }
  return { nested: null, truncated: false };
}

function projectToolResultFields(entry, first) {
  let truncated = false;
  const toolCallId = optionalString(first ? first.toolCallId : undefined, OPTIONAL_STRING_MAX);
  const toolName = optionalString(first ? first.toolName : undefined, OPTIONAL_STRING_MAX);
  if (toolCallId.truncated || toolName.truncated) truncated = true;
  entry.toolCallId = toolCallId.value;
  entry.toolName = toolName.value;
  if (first && first.isError !== undefined && first.isError !== null && typeof first.isError !== "boolean") {
    truncated = true;
  }
  entry.isError = first ? booleanOrNull(first.isError) : null;
  const nestedProjection = projectNested(first);
  entry.nested = nestedProjection.nested;
  if (nestedProjection.truncated) truncated = true;
  return truncated;
}

function projectSystemFields(entry, first) {
  let truncated = false;
  const rawSections = first ? first.sections : undefined;
  let rawKeyCount = 0;
  if (rawSections !== undefined && rawSections !== null) {
    if (!isPlainObject(rawSections)) {
      truncated = true;
    } else {
      const rawKeys = Object.keys(rawSections);
      rawKeyCount = rawKeys.length;
      for (const key of rawKeys) {
        if (optionalString(key, OPTIONAL_STRING_MAX).value === null) truncated = true;
      }
      if (rawKeyCount > SYSTEM_ARRAY_MAX) truncated = true;
    }
  }
  entry.sectionCount = Math.min(rawKeyCount, SYSTEM_ARRAY_MAX);
  const added = [];
  if (first && first.toolsAdded !== undefined && first.toolsAdded !== null && !Array.isArray(first.toolsAdded)) {
    truncated = true;
  }
  if (first && Array.isArray(first.toolsAdded)) {
    for (const tool of first.toolsAdded) {
      if (!isPlainObject(tool)) {
        truncated = true;
        continue;
      }
      const name = optionalString(tool.name, OPTIONAL_STRING_MAX);
      if (name.value === null) {
        truncated = true;
        continue;
      }
      if (added.length >= SYSTEM_ARRAY_MAX) {
        truncated = true;
        continue;
      }
      added.push(name.value);
    }
  }
  const removed = [];
  if (
    first &&
    first.toolsRemoved !== undefined &&
    first.toolsRemoved !== null &&
    !Array.isArray(first.toolsRemoved)
  ) {
    truncated = true;
  }
  if (first && Array.isArray(first.toolsRemoved)) {
    for (const tool of first.toolsRemoved) {
      const raw = typeof tool === "string" ? tool : isPlainObject(tool) ? tool.name : undefined;
      const name = optionalString(raw, OPTIONAL_STRING_MAX);
      if (name.value === null) {
        truncated = true;
        continue;
      }
      if (removed.length >= SYSTEM_ARRAY_MAX) {
        truncated = true;
        continue;
      }
      removed.push(name.value);
    }
  }
  entry.toolsAdded = added;
  entry.toolsRemoved = removed;
  return truncated;
}

function projectCompactionFields(entry, record) {
  let truncated = false;
  const data = isPlainObject(record.data) ? record.data : undefined;
  let reason = null;
  if (data && data.reason !== undefined && data.reason !== null) {
    if (typeof data.reason === "string" && COMPACTION_REASON_SET.has(data.reason)) {
      reason = data.reason;
    } else {
      truncated = true;
    }
  }
  const head = optionalIdentifier(record.head, OPTIONAL_ID_MAX);
  if (head.truncated) truncated = true;
  entry.reason = reason;
  entry.head = head.value;
  return truncated;
}

function projectResetFields(entry, record) {
  const messages = Array.isArray(record.model) ? record.model : [];
  entry.hadHandoff = messages.some((message) => isPlainObject(message) && message.role === "user");
}

/**
 * Projects one Durable EntryRecord to the strict metadata-only allowlist. Never reads message text,
 * thinking, arguments, tool result content, summaries, handoffs or any arbitrary string field.
 * Any length/cap loss sets truncated so the thread becomes partial with ENTRY_FIELDS_TRUNCATED.
 */
export function projectEntry(record) {
  if (!isPlainObject(record)) corrupt();
  const id = requiredIdentifier(record.id, ENTRY_ID_MAX);
  let truncated = id.truncated;
  const rawKind = typeof record.kind === "string" ? record.kind : "";
  const messages = Array.isArray(record.model) ? record.model : [];
  const first = isPlainObject(messages[0]) ? messages[0] : undefined;
  const kind = RECOGNIZED_KIND_SET.has(rawKind) ? rawKind : "unknown";
  const unknownKind = kind === "unknown";

  const timestamp = timestampResult(first ? first.timestamp : undefined);
  const duration = nonNegativeFiniteResult(first ? first.durationMs : undefined);
  if (timestamp.truncated || duration.truncated) truncated = true;
  const entry = {
    id: id.value,
    kind,
    timestamp: timestamp.value,
    durationMs: duration.value,
  };

  switch (kind) {
    case "pi.assistant":
      if (projectAssistantFields(entry, first, projectStopReason(first ? first.stopReason : undefined))) {
        truncated = true;
      }
      break;
    case "pi.tool-result":
      if (projectToolResultFields(entry, first)) truncated = true;
      break;
    case "pi.system":
      if (projectSystemFields(entry, first)) truncated = true;
      break;
    case "pi.compaction":
      if (projectCompactionFields(entry, record)) truncated = true;
      break;
    case "pi.reset":
      projectResetFields(entry, record);
      break;
    case "pi.user":
    case "pi.harness.input":
    default:
      break;
  }
  return { entry, unknownKind, truncated };
}

export function projectTask(record) {
  if (!isPlainObject(record)) corrupt();
  const id = requiredIdentifier(record.id, TASK_ID_MAX);
  let truncated = id.truncated;
  const rawStatus = isPlainObject(record.state) ? record.state.status : undefined;
  let status = "unknown";
  if (rawStatus !== undefined && rawStatus !== null) {
    if (typeof rawStatus === "string" && TASK_STATUS_SET.has(rawStatus)) {
      status = rawStatus;
    } else {
      status = "unknown";
      truncated = true;
    }
  }
  const startedAt = timestampResult(record.startedAt);
  const endedAt = timestampResult(record.endedAt);
  const abortRequested = optionalBooleanResult(record.abortRequested);
  const background = optionalBooleanResult(record.background);
  if (startedAt.truncated || endedAt.truncated || abortRequested.truncated || background.truncated) {
    truncated = true;
  }
  return {
    task: {
      id: id.value,
      status,
      startedAt: startedAt.value,
      endedAt: endedAt.value,
      abortRequested: abortRequested.value,
      background: background.value,
    },
    truncated,
  };
}

/** Ledger projection: anonymous Usage arrays (no provider/model or tool names), deterministically sorted. */
export function projectLedger(state) {
  if (state === null || state === undefined) return { ledger: null, invalid: false, truncated: false };
  if (!isPlainObject(state) || !isPlainObject(state.models) || !isPlainObject(state.tools)) {
    return { ledger: null, invalid: true, truncated: false };
  }
  let truncated = false;
  const collect = (bucket) => {
    const projected = [];
    for (const raw of Object.values(bucket)) {
      const result = projectUsageResult(raw);
      if (result.usage === null) return null;
      if (result.truncated) truncated = true;
      projected.push(result.usage);
    }
    projected.sort((a, b) => {
      const left = canonicalStringify(a);
      const right = canonicalStringify(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
    if (projected.length > LEDGER_ARRAY_MAX) {
      truncated = true;
      return projected.slice(0, LEDGER_ARRAY_MAX);
    }
    return projected;
  };
  const modelUsages = collect(state.models);
  const toolUsages = collect(state.tools);
  if (modelUsages === null || toolUsages === null) {
    return { ledger: null, invalid: true, truncated: false };
  }
  return {
    ledger: {
      present: true,
      timeKnown: false,
      comparableToEntries: false,
      modelUsages,
      toolUsages,
    },
    invalid: false,
    truncated,
  };
}

function threadIdentifier(value) {
  if (value === null || value === undefined) return { value: null, truncated: false };
  let text;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    text = String(value);
  } else if (typeof value === "string") {
    text = value;
  } else {
    return { value: null, truncated: true };
  }
  if (text.length > 0 && text.length <= 64 && THREAD_ID_PATTERN.test(text)) {
    return { value: text, truncated: false };
  }
  return { value: null, truncated: true };
}

export function projectParentId(conversationRecord) {
  if (!isPlainObject(conversationRecord)) return { parentId: null, truncated: false };
  if (!isPlainObject(conversationRecord.parent)) return { parentId: null, truncated: false };
  const parentId = threadIdentifier(conversationRecord.parent.conversationId);
  return { parentId: parentId.value, truncated: parentId.truncated };
}
