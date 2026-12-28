import { Schema as S } from "effect";

export const ATIF_AUDIT_EXTENSION_NAMESPACE =
  "https://github.com/VanDalkvist/pi-durable-audit/schema/audit/v1";
export const ATIF_AUDIT_EXTENSION_SCHEMA_ID =
  "https://github.com/VanDalkvist/pi-durable-audit/schema/audit/v1/atif-extension.schema.json";
export const ATIF_SCHEMA_VERSION = "ATIF-v2.0";
export const MAX_BOUNDS = Object.freeze({ maxThreads: 16, maxEntriesPerThread: 500, maxTasksPerThread: 512, maxPhasesPerThread: 32 });

const named = (name, schema) => schema.annotate({ identifier: name });
const nonneg = S.Finite.check(S.isGreaterThanOrEqualTo(0));
const nullableNonneg = S.NullOr(nonneg);
const digest = S.String.check(S.isPattern(/^[a-f0-9]{64}$/u));
const token = (max) => S.String.check(S.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u), S.isMaxLength(max));
const safeCode = S.String.check(S.isPattern(/^[A-Z][A-Z0-9_]{1,63}$/u));
const fieldPath = S.String.check(S.isPattern(/^[A-Za-z][A-Za-z0-9_.+\-\[\]]{0,127}$/u));
const printable = (max) => S.String.check(S.isPattern(new RegExp("^[^\\u0000-\\u001F\\u007F]{1," + max + "}$", "u")));

export const ENTRY_KINDS = [
  "pi.user", "pi.assistant", "pi.tool-result", "pi.system",
  "pi.compaction", "pi.reset", "pi.harness.input", "unknown",
];
export const STOP_REASONS = ["pending", "stop", "length", "toolUse", "error", "aborted", "deferred", "unknown"];
export const COMPACTION_REASONS = ["manual", "threshold", "overflow", "unknown"];
export const TASK_STATUSES = [
  "pending", "running", "waiting", "sleeping", "completing",
  "terminal", "completed", "failed", "aborted", "cancelled", "unknown",
];
export const THREAD_ROLES = ["main", "reviewer", "worker", "unknown"];
export const COMPLETENESS = ["complete", "partial", "unknown"];
export const DOCUMENT_STATUS = ["ok", "partial", "unsupported"];
export const METRIC_STATES = [
  "observed", "partial", "not-observed", "unavailable", "unknown", "not-applicable", "unsupported",
];
export const BASIS = ["exact", "derived", "heuristic", "judgment"];
export const PHASE_END_STATUSES = ["final-stop", "unterminated", "no-final-stop-before-next-input", "unknown"];

const Usage = named("UsageFacts", S.Struct({
  input: nullableNonneg, output: nullableNonneg, cacheRead: nullableNonneg, cacheWrite: nullableNonneg,
  reasoning: nullableNonneg, totalTokens: nullableNonneg, costTotal: nullableNonneg,
  totalFromProvider: S.NullOr(S.Boolean),
}));
const ToolCall = named("ToolCallFact", S.Struct({
  id: printable(128), name: printable(128),
}));
const nestedCount = S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(0), S.isLessThanOrEqualTo(10000));
const NestedSource = S.Literals(["nestedCalls", "details.calls", "both", "unknown"]);
const Nested = named("NestedFact", S.Struct({
  present: S.Boolean, complete: S.NullOr(S.Boolean), count: nestedCount,
  okCount: S.optionalKey(nestedCount), errorCount: S.optionalKey(nestedCount),
  incompleteCallCount: S.optionalKey(nestedCount), unknownStatusCount: S.optionalKey(nestedCount),
  source: S.optionalKey(NestedSource), ambiguous: S.optionalKey(S.Boolean), malformed: S.optionalKey(S.Boolean),
}));
const baseEntryFields = {
  id: S.String.check(S.isPattern(/^\S{1,64}$/u)),
  timestamp: nullableNonneg,
  durationMs: nullableNonneg,
  stopReason: S.optionalKey(S.NullOr(S.Literals(STOP_REASONS))),
};
const entryCommon = (kind) => S.Struct({ ...baseEntryFields, kind: S.Literal(kind) });
const EntryUser = named("EntryUser", entryCommon("pi.user"));
const InputAuthorKind = S.Literals(["person", "agent", "subagent", "conversation", "plugin", "unknown"]);
const EntryHarnessInput = named("EntryHarnessInput", S.Struct({
  ...baseEntryFields, kind: S.Literal("pi.harness.input"),
  authorKind: S.optionalKey(InputAuthorKind), authorMain: S.optionalKey(S.Boolean),
  authorOutcome: S.optionalKey(S.NullOr(S.Literals(["answered", "failed", "stopped"]))),
  authorConversationId: S.optionalKey(S.NullOr(token(64))),
}));
const EntryUnknown = named("EntryUnknown", entryCommon("unknown"));
const EntryAssistant = named("EntryAssistant", S.Struct({
  ...baseEntryFields, kind: S.Literal("pi.assistant"),
  usage: S.NullOr(Usage), toolCalls: S.Array(ToolCall).check(S.isMaxLength(32)), error: S.Boolean,
}));
const EntryToolResult = named("EntryToolResult", S.Struct({
  ...baseEntryFields, kind: S.Literal("pi.tool-result"),
  toolCallId: S.NullOr(printable(128)),
  toolName: S.NullOr(printable(128)),
  isError: S.NullOr(S.Boolean), nested: S.NullOr(Nested),
}));
const EntrySystem = named("EntrySystem", S.Struct({
  ...baseEntryFields, kind: S.Literal("pi.system"),
  sectionCount: S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(0), S.isLessThanOrEqualTo(64)),
  toolsAdded: S.Array(printable(128)).check(S.isMaxLength(64)),
  toolsRemoved: S.Array(printable(128)).check(S.isMaxLength(64)),
}));
const EntryCompaction = named("EntryCompaction", S.Struct({
  ...baseEntryFields, kind: S.Literal("pi.compaction"),
  reason: S.NullOr(S.Literals(COMPACTION_REASONS)),
  head: S.NullOr(printable(128)),
}));
const EntryReset = named("EntryReset", S.Struct({
  ...baseEntryFields, kind: S.Literal("pi.reset"), hadHandoff: S.Boolean,
}));
export const EntryFactsSchema = named("EntryFacts", S.Union(
  [EntryUser, EntryHarnessInput, EntryUnknown, EntryAssistant, EntryToolResult, EntrySystem, EntryCompaction, EntryReset],
  { mode: "oneOf" },
));

export const TaskFactsSchema = named("TaskFacts", S.Struct({
  id: S.String.check(S.isPattern(/^\S{1,64}$/u)),
  status: S.Literals(TASK_STATUSES),
  startedAt: nullableNonneg, endedAt: nullableNonneg,
  abortRequested: S.NullOr(S.Boolean), background: S.NullOr(S.Boolean),
}));

export const LedgerFactsSchema = named("LedgerFacts", S.NullOr(S.Struct({
  present: S.Literal(true), timeKnown: S.Literal(false), comparableToEntries: S.Literal(false),
  modelUsages: S.Array(Usage).check(S.isMaxLength(64)),
  toolUsages: S.Array(Usage).check(S.isMaxLength(64)),
})));

export const SourceSchema = named("AuditSource", S.Struct({
  kind: S.Literals(["pi-roam-worker-snapshot", "pi-durable-session", "synthetic-fixture"]),
  inputFormatVersion: S.Literals(["pi-roam-1.12.0", "pi-durable-1.12.0", "unknown"]),
  storeSchemaVersion: S.Literal("unknown"),
  completeness: S.Literals(COMPLETENESS),
  inputSha256: S.NullOr(digest),
}));

export const IssueSchema = named("AuditIssue", S.Struct({ code: safeCode }));
export const BoundsSchema = named("AuditBounds", S.Struct({
  maxThreads: S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(MAX_BOUNDS.maxThreads)),
  maxEntriesPerThread: S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(MAX_BOUNDS.maxEntriesPerThread)),
  maxTasksPerThread: S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(MAX_BOUNDS.maxTasksPerThread)),
  maxPhasesPerThread: S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(MAX_BOUNDS.maxPhasesPerThread)),
}));

const ThreadRef = named("ThreadRef", S.Struct({
  id: token(64), role: S.Literals(THREAD_ROLES), parentId: S.NullOr(token(64)),
  ownerConversationId: S.optionalKey(S.NullOr(token(64))),
  present: S.Boolean, completeness: S.Literals(COMPLETENESS),
}));

export const PhaseFactsSchema = named("PhaseFacts", S.Struct({
  id: S.String.check(S.isPattern(/^phase-[1-9][0-9]*$/u)),
  sequence: S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(1)),
  inputEntryId: S.String.check(S.isPattern(/^\S{1,64}$/u)),
  startEntryId: S.String.check(S.isPattern(/^\S{1,64}$/u)),
  endEntryId: S.NullOr(S.String.check(S.isPattern(/^\S{1,64}$/u))),
  endStatus: S.Literals(PHASE_END_STATUSES),
  startTimestamp: nullableNonneg, endTimestamp: nullableNonneg, durationMs: nullableNonneg,
  completeness: S.Literals(COMPLETENESS),
  method: S.Union([S.Literal("input-to-first-final-stop-v1"), S.Literal("task-input-to-first-final-stop-v1")], { mode: "oneOf" }),
  basis: S.Literal("derived"),
}));

const MetricValue = named("MetricValue", S.Union([
  S.Null, S.Finite, S.String.check(S.isMaxLength(256)), S.Boolean,
  S.Array(S.String.check(S.isMaxLength(128))).check(S.isMaxLength(64)),
  S.Record(S.String.check(S.isMaxLength(64)), S.Finite),
], { mode: "oneOf" }));
const Scope = named("MetricScope", S.Union([
  S.Struct({ type: S.Literal("thread"), threadId: token(64) }),
  S.Struct({ type: S.Literal("phase"), threadId: token(64), phaseId: S.String.check(S.isPattern(/^phase-[1-9][0-9]*$/u)) }),
  S.Struct({ type: S.Literal("total") }),
], { mode: "oneOf" }));
const Coverage = named("MetricCoverage", S.Struct({
  observed: S.NullOr(S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(0))),
  total: S.NullOr(S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(0))),
}));
const Address = named("MetricAddress", S.Struct({
  sourceKind: S.Literal("audit-document"),
  sourceId: S.String.check(S.isPattern(/^\S{1,128}$/u)),
  threadId: S.NullOr(token(64)), phaseId: S.NullOr(S.String.check(S.isPattern(/^phase-[1-9][0-9]*$/u))),
  entryId: S.NullOr(S.String.check(S.isPattern(/^\S{1,64}$/u))),
  field: fieldPath,
}));
export const MetricFactSchema = named("MetricFact", S.Struct({
  id: S.String.check(S.isPattern(/^\S{1,200}$/u)),
  scope: Scope,
  metric: S.String.check(S.isPattern(/^[a-zA-Z][a-zA-Z0-9.]{0,63}$/u)),
  state: S.Literals(METRIC_STATES),
  basis: S.Literals(BASIS),
  value: MetricValue,
  coverage: S.NullOr(Coverage),
  address: Address,
  method: S.String.check(S.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u)),
}));
const Metrics = S.Array(MetricFactSchema).check(S.isMaxLength(4096));


const decimalId = S.String.check(S.isPattern(/^[0-9]{1,16}$/u));
const WindowDomain = named("AuditWindowDomain", S.Struct({
  after: S.NullOr(decimalId), upTo: S.NullOr(decimalId),
  firstId: S.NullOr(S.String.check(S.isPattern(/^\S{1,64}$/u))),
  lastId: S.NullOr(S.String.check(S.isPattern(/^\S{1,64}$/u))),
  count: S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(0)),
  hasMore: S.Boolean, complete: S.Boolean, nextAfter: S.NullOr(decimalId),
  observed: S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(0)),
  rangeComplete: S.Boolean, threadComplete: S.Boolean,
  total: S.NullOr(S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(0))),
  missing: S.NullOr(S.Finite.check(S.isMultipleOf(1), S.isGreaterThanOrEqualTo(0))),
  missingReason: S.Literals(["none", "more-pages", "range-end", "unknown"]),
}));
export const ThreadWindowSchema = named("AuditThreadWindow", S.Struct({
  entries: WindowDomain, tasks: WindowDomain, ledger: S.Struct({ included: S.Boolean }),
}));
export const PagingMetaSchema = named("AuditPagingMeta", S.Struct({
  version: S.Literal(1),
  sourceId: S.NullOr(digest),
  continuation: S.NullOr(S.String.check(S.isPattern(/^[A-Za-z0-9_-]{1,60000}$/u))),
  complete: S.Boolean,
  ledgerPolicy: S.Literal("once-first-page"),
}));

export const DocumentExtensionSchema = named("AuditDocumentExtension", S.Struct({
  formatVersion: S.Literal(1),
  status: S.Literals(DOCUMENT_STATUS),
  issues: S.Array(IssueSchema).check(S.isMaxLength(64)),
  source: SourceSchema,
  bounds: BoundsSchema,
  metrics: Metrics,
  paging: S.optionalKey(PagingMetaSchema),
}));
export const TruncationSchema = named("AuditTruncation", S.Struct({
  entries: S.Boolean, entriesFields: S.Boolean, unknownKind: S.Boolean, tasks: S.Boolean,
  tasksFields: S.optionalKey(S.Boolean),
  ledger: S.Boolean,
}));
export const ThreadExtensionSchema = named("AuditThreadExtension", S.Struct({
  thread: ThreadRef,
  truncation: TruncationSchema,
  window: S.optionalKey(ThreadWindowSchema),
  phases: S.Array(PhaseFactsSchema).check(S.isMaxLength(MAX_BOUNDS.maxPhasesPerThread)),
  inputPhases: S.optionalKey(S.Array(PhaseFactsSchema).check(S.isMaxLength(MAX_BOUNDS.maxPhasesPerThread))),
  metrics: Metrics,
  entries: S.Array(EntryFactsSchema).check(S.isMaxLength(MAX_BOUNDS.maxEntriesPerThread)),
  tasks: S.Array(TaskFactsSchema).check(S.isMaxLength(MAX_BOUNDS.maxTasksPerThread)),
  ledger: LedgerFactsSchema,
}));
export const StepExtensionSchema = named("AuditStepExtension", S.Struct({
  entryId: S.String.check(S.isPattern(/^\S{1,64}$/u)),
  kind: S.Literals(ENTRY_KINDS),
  phaseId: S.NullOr(S.String.check(S.isPattern(/^phase-[1-9][0-9]*$/u))),
}));

export const ATIF_AUDIT_EXTENSION_SCHEMA = named("AtifAuditExtension", S.Union(
  [DocumentExtensionSchema, ThreadExtensionSchema, StepExtensionSchema], { mode: "oneOf" },
));

/** JSON Schema 2020-12 document derived mechanically from the Effect Schema above. */
export function portableExtensionSchemaDocument() {
  const doc = S.toJsonSchemaDocument(DocumentExtensionSchema, { onExcessProperty: "error" });
  const thread = S.toJsonSchemaDocument(ThreadExtensionSchema, { onExcessProperty: "error" });
  const step = S.toJsonSchemaDocument(StepExtensionSchema, { onExcessProperty: "error" });
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: ATIF_AUDIT_EXTENSION_SCHEMA_ID,
    title: "pi-durable-audit ATIF v2.0 metadata-only audit extension (namespace " + ATIF_AUDIT_EXTENSION_NAMESPACE + ")",
    description: "Generated from the Effect Schema in modules/contract/extension-schema.mjs. One of document/thread/step extension payload shapes keyed by ATIF extensions namespace.",
    oneOf: [{ $ref: "#/$defs/DocumentExtension" }, { $ref: "#/$defs/ThreadExtension" }, { $ref: "#/$defs/StepExtension" }],
    $defs: { ...doc.definitions, ...thread.definitions, ...step.definitions, DocumentExtension: doc.schema, ThreadExtension: thread.schema, StepExtension: step.schema },
  };
}
