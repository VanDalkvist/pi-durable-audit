import { createHash } from "node:crypto";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { readHarnessSnapshot } from "../reader/index.mjs";
import { computeMetrics } from "../metrics/index.mjs";
import { encodeAuditAtif } from "../contract/encode.mjs";
import { validateAtifAuditDocument, decodeAtifAuditDocument } from "../contract/index.mjs";

export const AUDIT_EXTENSION_NAME = "pi-durable-audit";
export const AUDIT_TOOL_NAME = "session_audit";
export const AUDIT_TOOL_RESULT_SCHEMA = "pi-durable-audit.tool-result";
export const DEFAULT_LIMITS = Object.freeze({
  maxThreads: 1,
  maxEntriesPerThread: 500,
  maxTasksPerThread: 512,
});

function isHarnessLike(harness) {
  return (
    harness !== null && typeof harness === "object" &&
    typeof harness.commit === "function" &&
    typeof harness.conversation === "function" &&
    typeof harness.snapshot === "function"
  );
}

/**
 * Audit explicit conversations from an already open public Pi Durable Harness.
 * Returns the metadata-only ATIF v2.0 NDJSON, the decoded audit facts, and their sha256.
 */
export async function auditDurableConversation(harness, options) {
  if (!isHarnessLike(harness)) throw new TypeError("harness must be an open public Pi Durable Harness");
  if (options === null || typeof options !== "object" || !Array.isArray(options.threadIds) || options.threadIds.length === 0) {
    throw new TypeError("options.threadIds must be a non-empty array");
  }
  const input = await readHarnessSnapshot(harness, options);
  const facts = computeMetrics(input);
  const ndjson = encodeAuditAtif(input, facts);
  const check = validateAtifAuditDocument(ndjson);
  if (!check.ok) {
    const error = new Error("Generated ATIF document failed self-validation");
    error.code = "ATIF_SELF_VALIDATION_FAILED";
    error.findings = check.findings;
    throw error;
  }
  const decoded = decodeAtifAuditDocument(ndjson);
  if (!decoded.ok) {
    const error = new Error("Generated ATIF document could not be decoded");
    error.code = "ATIF_SELF_DECODE_FAILED";
    throw error;
  }
  return {
    input,
    facts,
    ndjson,
    document: decoded.document,
    sha256: createHash("sha256").update(ndjson).digest("hex"),
  };
}

/**
 * Real Pi Durable extension (defineExtension/defineTool) exposing the read-only
 * `session_audit` tool for the current conversation. Install it with
 * registry.install(createAuditExtension({ harness })), remove it with registry.uninstall().
 */
export function createAuditExtension({ harness, limits } = {}) {
  if (!isHarnessLike(harness)) throw new TypeError("createAuditExtension requires an open public Pi Durable Harness");
  const tool = defineTool({
    name: AUDIT_TOOL_NAME,
    description:
      "Audit the current conversation's metadata only: deterministic counts, time, task/follow-up phases, tool pairs, token/usage accounting and cost provenance as ATIF v2.0. Never returns message text, prompts, thinking, tool arguments or results.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    callers: ["model", "tools"],
    replay: "safe",
    execute: async (_args, api, _context) => {
      const conversationId = String(api.conversationId);
      const role = "main";
      try {
        const audited = await auditDurableConversation(harness, {
          threadIds: [conversationId],
          roles: { [conversationId]: role },
          limits: { ...DEFAULT_LIMITS, ...(limits ?? {}), maxThreads: 1 },
        });
        const thread = audited.document.audit.threads[0];
        const phaseCount = Array.isArray(thread?.phases) ? thread.phases.length : 0;
        return {
          output: [{
            type: "text",
            text: `session audit ${audited.document.audit.status}: thread ${conversationId}, ${phaseCount} phase(s), ${thread?.metrics?.length ?? 0} thread/phase metric(s), ${audited.document.audit.metrics.length} total metric(s), sha256 ${audited.sha256}`,
          }],
          details: {
            schema: AUDIT_TOOL_RESULT_SCHEMA,
            formatVersion: 1,
            status: audited.document.audit.status,
            threadId: conversationId,
            atifSha256: audited.sha256,
            atif: audited.ndjson,
          },
          isError: false,
        };
      } catch (error) {
        const code = typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/u.test(error.code)
          ? error.code
          : "AUDIT_FAILED";
        return {
          output: [{ type: "text", text: `session audit failed: ${code}` }],
          details: { schema: AUDIT_TOOL_RESULT_SCHEMA, formatVersion: 1, status: "error", threadId: conversationId, code },
          isError: true,
        };
      }
    },
  });
  return defineExtension({ name: AUDIT_EXTENSION_NAME, tools: [tool] });
}
