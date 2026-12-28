// Deterministic task-phase boundaries from metadata-only input facts.
//
// Pure module: no IO, clock, randomness, Pi imports or text parsing.
// Task-opening inputs use native author/lineage metadata when present; entries
// without known author kinds keep the legacy input-marker rule so existing
// controls stay byte-identical. A thread also exposes additive inputPhases
// (the legacy all-input-marker view) beside the metadata-aware phases.

export const MAX_PHASES_PER_THREAD = 32;

export const PHASE_METHOD_LEGACY = "input-to-first-final-stop-v1";
export const PHASE_METHOD_TASK = "task-input-to-first-final-stop-v1";
export const PHASE_METHOD = PHASE_METHOD_LEGACY;

export const PHASE_OPENING_UNKNOWN = "PHASE_OPENING_UNKNOWN";
export const ISSUE_PHASES_TRUNCATED = "PHASES_TRUNCATED";
export const ISSUE_INPUT_PHASES_TRUNCATED = "INPUT_PHASES_TRUNCATED";

export const AUTHOR_KINDS = Object.freeze([
  "person",
  "agent",
  "subagent",
  "conversation",
  "plugin",
  "unknown",
]);

const KNOWN_AUTHOR_KINDS = new Set([
  "person",
  "agent",
  "subagent",
  "conversation",
  "plugin",
]);

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/** True only when an input carries a known native author.kind (not missing/unknown). */
export function hasKnownAuthorKind(entry) {
  if (entry === null || typeof entry !== "object") return false;
  return KNOWN_AUTHOR_KINDS.has(entry.authorKind);
}

function lineageIds(thread) {
  const ids = [];
  if (thread && typeof thread === "object") {
    if (typeof thread.parentId === "string" && thread.parentId.length > 0) {
      ids.push(thread.parentId);
    }
    if (
      typeof thread.ownerConversationId === "string" &&
      thread.ownerConversationId.length > 0 &&
      !ids.includes(thread.ownerConversationId)
    ) {
      ids.push(thread.ownerConversationId);
    }
  }
  return ids;
}

/**
 * Classify one `pi.harness.input` entry when native author metadata exists:
 * - "task": opens a task/follow-up phase (person, agent, or a main-conversation
 *   message whose author conversation is this thread's parent/owner lineage);
 * - "notification": never opens a phase (subagent report, plugin notice, or a
 *   conversation return/message without the main flag);
 * - "ambiguous": metadata present but insufficient to decide honestly.
 */
export function classifyPhaseOpening(entry, thread) {
  if (!entry || typeof entry !== "object") return "ambiguous";
  const kind = entry.authorKind;
  if (kind === "person" || kind === "agent") return "task";
  if (kind === "subagent" || kind === "plugin") return "notification";
  if (kind === "conversation") {
    if (entry.authorMain !== true) return "notification";
    const authorConversationId =
      typeof entry.authorConversationId === "string" && entry.authorConversationId.length > 0
        ? entry.authorConversationId
        : null;
    if (authorConversationId === null) return "ambiguous";
    if (lineageIds(thread).includes(authorConversationId)) return "task";
    return "ambiguous";
  }
  return "ambiguous";
}

function indexEntries(entries) {
  const harnessIndexes = [];
  const userIndexes = [];
  for (let index = 0; index < entries.length; index += 1) {
    const kind = entries[index]?.kind;
    if (kind === "pi.harness.input") harnessIndexes.push(index);
    else if (kind === "pi.user") userIndexes.push(index);
  }
  return { harnessIndexes, userIndexes };
}

/** Legacy input-marker indexes: all pi.harness.input, else all pi.user. */
export function legacyInputMarkerIndexes(entries) {
  const { harnessIndexes, userIndexes } = indexEntries(entries);
  const indexes = harnessIndexes.length > 0 ? harnessIndexes : userIndexes;
  return indexes.map((index) => ({ index, kind: "task" }));
}

/** Author-aware marker indexes for a thread in metadata mode. */
export function taskOpeningMarkerIndexes(entries, thread) {
  const { harnessIndexes } = indexEntries(entries);
  if (harnessIndexes.length === 0) return [];
  const markers = [];
  for (const index of harnessIndexes) {
    const classification = classifyPhaseOpening(entries[index], thread);
    if (classification === "task") markers.push({ index, kind: "task" });
    else if (classification === "ambiguous") markers.push({ index, kind: "ambiguous" });
  }
  return markers;
}

/** Legacy ("input") or native-author ("metadata") mode for a thread. */
export function threadPhaseMode(entries) {
  const { harnessIndexes } = indexEntries(entries);
  if (harnessIndexes.length === 0) return "legacy";
  return harnessIndexes.some((index) => hasKnownAuthorKind(entries[index]))
    ? "metadata"
    : "legacy";
}

function buildPhaseList(entries, entriesDomain, markers, method) {
  if (entriesDomain === "unknown" || markers.length === 0) {
    return { phases: [], phaseEntries: [], phaseKinds: [], truncated: false };
  }
  const truncated = markers.length > MAX_PHASES_PER_THREAD;
  const kept = markers.slice(0, MAX_PHASES_PER_THREAD);
  const phases = [];
  const phaseEntries = [];
  const phaseKinds = [];

  for (let index = 0; index < kept.length; index += 1) {
    const inputIndex = kept[index].index;
    const inputEntry = entries[inputIndex];
    const nextMarkerIndex =
      index + 1 < markers.length ? markers[index + 1].index : entries.length;
    const startTimestamp = isFiniteNumber(inputEntry?.timestamp) ? inputEntry.timestamp : null;

    if (kept[index].kind === "ambiguous") {
      phases.push({
        id: `phase-${index + 1}`,
        sequence: index + 1,
        inputEntryId: inputEntry.id,
        startEntryId: inputEntry.id,
        endEntryId: null,
        endStatus: "unknown",
        startTimestamp,
        endTimestamp: null,
        durationMs: null,
        completeness: "unknown",
        method,
        basis: "derived",
      });
      phaseEntries.push(entries.slice(inputIndex, nextMarkerIndex));
      phaseKinds.push("ambiguous");
      continue;
    }

    let endIndex = -1;
    for (let cursor = inputIndex; cursor < nextMarkerIndex; cursor += 1) {
      const candidate = entries[cursor];
      if (candidate?.kind === "pi.assistant" && candidate.stopReason === "stop") {
        endIndex = cursor;
        break;
      }
    }

    let endEntryId = null;
    let endStatus;
    let endTimestamp = null;
    let selectedEntries;
    if (endIndex >= 0) {
      const endEntry = entries[endIndex];
      endEntryId = endEntry.id;
      endStatus = "final-stop";
      if (isFiniteNumber(endEntry.timestamp) && isFiniteNumber(endEntry.durationMs)) {
        endTimestamp = endEntry.timestamp + endEntry.durationMs;
      }
      selectedEntries = entries.slice(inputIndex, endIndex + 1);
    } else {
      endStatus =
        index + 1 < markers.length
          ? "no-final-stop-before-next-input"
          : "unterminated";
      selectedEntries = entries.slice(inputIndex, nextMarkerIndex);
    }

    let ordered = true;
    let previous = null;
    for (const entry of selectedEntries) {
      if (isFiniteNumber(entry.timestamp)) {
        if (previous !== null && entry.timestamp < previous) ordered = false;
        previous = entry.timestamp;
      }
    }
    if (
      endTimestamp !== null &&
      startTimestamp !== null &&
      endTimestamp < startTimestamp
    ) {
      endTimestamp = null;
      ordered = false;
    }
    const durationMs =
      startTimestamp !== null && endTimestamp !== null && ordered
        ? endTimestamp - startTimestamp
        : null;

    let completeness;
    if (
      endStatus === "final-stop" &&
      startTimestamp !== null &&
      endTimestamp !== null &&
      ordered &&
      entriesDomain === "complete"
    ) {
      completeness = "complete";
    } else if (startTimestamp === null && endTimestamp === null) {
      completeness = "unknown";
    } else {
      completeness = "partial";
    }

    phases.push({
      id: `phase-${index + 1}`,
      sequence: index + 1,
      inputEntryId: inputEntry.id,
      startEntryId: inputEntry.id,
      endEntryId,
      endStatus,
      startTimestamp,
      endTimestamp,
      durationMs,
      completeness,
      method,
      basis: "derived",
    });
    phaseEntries.push(selectedEntries);
    phaseKinds.push("task");
  }

  return { phases, phaseEntries, phaseKinds, truncated };
}

/** Legacy all-input-marker phases (additive `inputPhases` facts). */
export function buildLegacyInputPhases(thread, entriesDomain) {
  if (entriesDomain === "unknown") {
    return { phases: [], phaseEntries: [], phaseKinds: [], truncated: false };
  }
  const entries = Array.isArray(thread?.entries) ? thread.entries : [];
  return buildPhaseList(
    entries,
    entriesDomain,
    legacyInputMarkerIndexes(entries),
    PHASE_METHOD_LEGACY,
  );
}

/**
 * Build deterministic phases for a thread.
 *
 * @param {object} thread NormalizedAuditInput thread (with entries)
 * @param {"complete"|"partial"|"unknown"} entriesDomain entry-domain completeness
 * @returns {{phases: object[], phaseEntries: object[][], phaseKinds: string[], truncated: boolean, issues: string[], mode: string, inputPhases: object[], inputPhasesTruncated: boolean}}
 */
export function buildPhases(thread, entriesDomain) {
  if (entriesDomain === "unknown") {
    return {
      phases: [],
      phaseEntries: [],
      phaseKinds: [],
      truncated: false,
      issues: [],
      mode: "unknown",
      inputPhases: [],
      inputPhasesTruncated: false,
    };
  }
  const entries = Array.isArray(thread?.entries) ? thread.entries : [];
  const legacy = buildLegacyInputPhases(thread, entriesDomain);
  const mode = threadPhaseMode(entries);
  let main;
  if (mode === "legacy") {
    main = legacy;
  } else {
    main = buildPhaseList(
      entries,
      entriesDomain,
      taskOpeningMarkerIndexes(entries, thread),
      PHASE_METHOD_TASK,
    );
  }

  const issues = [];
  if (mode === "metadata" && main.phaseKinds.includes("ambiguous")) {
    issues.push(PHASE_OPENING_UNKNOWN);
  }
  if (main.truncated) issues.push(ISSUE_PHASES_TRUNCATED);
  if (legacy.truncated) issues.push(ISSUE_INPUT_PHASES_TRUNCATED);

  return {
    phases: main.phases,
    phaseEntries: main.phaseEntries,
    phaseKinds: main.phaseKinds,
    truncated: main.truncated,
    issues,
    mode,
    inputPhases: legacy.phases,
    inputPhasesTruncated: legacy.truncated,
  };
}
