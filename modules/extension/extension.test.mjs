import test from "node:test";
import assert from "node:assert/strict";
import { Harness, MemoryStorage, createRegistry } from "@earendil-works/pi-durable";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  AUDIT_EXTENSION_NAME,
  AUDIT_TOOL_NAME,
  auditDurableConversation,
  createAuditExtension,
} from "./index.mjs";
import { decodeAtifAuditDocument, validateAtifAuditDocument } from "../contract/index.mjs";

const CANARY = "PURE_DURABLE_CANARY_USER_TEXT_8b3f";

test("real Durable extension installs, audits the current conversation, and uninstalls in a pure Durable process", async () => {
  const registry = createRegistry();
  const faux = fauxProvider({ models: [{ id: "faux-1" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
  try {
    assert.equal(registry.snapshot().extension(AUDIT_EXTENSION_NAME), undefined);
    assert.deepEqual(registry.snapshot().tools(), []);
    const extension = createAuditExtension({ harness });
    registry.install(extension);
    assert.equal(registry.snapshot().extension(AUDIT_EXTENSION_NAME), extension);
    assert.deepEqual(registry.snapshot().tools().map(({ tool }) => tool.name), [AUDIT_TOOL_NAME]);

    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall(AUDIT_TOOL_NAME, {}, { id: "call-audit-1" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("audited"),
    ]);
    const settled = await root.submit({ type: "input", content: CANARY }, BACKGROUND_CONTEXT);
    assert.equal((await settled.wait(BACKGROUND_CONTEXT)).status, "done");

    const page = await root.entries({ order: "ascending" }, 30, undefined, BACKGROUND_CONTEXT);
    const toolResult = page.items.find((entry) => entry.kind === "pi.tool-result");
    assert.ok(toolResult, "tool result committed");
    const message = toolResult.model[0];
    assert.equal(message.isError, false);
    assert.equal(message.details.schema, "pi-durable-audit.tool-result");
    assert.equal(message.details.status, "ok");
    assert.match(message.details.atifSha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(validateAtifAuditDocument(message.details.atif), { ok: true });
    const decoded = decodeAtifAuditDocument(message.details.atif);
    assert.equal(decoded.ok, true);
    assert.equal(decoded.document.atif.trajectories.length, 1);
    assert.equal(decoded.document.audit.status, "ok");
    assert.equal(decoded.document.audit.threads[0].id, String(root.id));
    assert.ok(decoded.document.audit.threads[0].metrics.length > 20);
    assert.ok(decoded.document.audit.metrics.length > 10);
    assert.equal(message.details.atif.includes(CANARY), false);
    assert.equal(message.details.atif.includes("please audit"), false);
    const outputText = message.content.map((part) => part.text ?? "").join("");
    assert.equal(outputText.includes(CANARY), false);
    assert.match(outputText, /^session audit ok:/);

    const auditedA = await auditDurableConversation(harness, {
      threadIds: [String(root.id)], roles: { [String(root.id)]: "main" },
      limits: { maxThreads: 1, maxEntriesPerThread: 500, maxTasksPerThread: 64 },
    });
    const auditedB = await auditDurableConversation(harness, {
      threadIds: [String(root.id)], roles: { [String(root.id)]: "main" },
      limits: { maxThreads: 1, maxEntriesPerThread: 500, maxTasksPerThread: 64 },
    });
    assert.equal(auditedA.ndjson, auditedB.ndjson);
    assert.equal(auditedA.sha256, auditedB.sha256);
    const phases = auditedA.document.audit.threads[0].phases;
    assert.equal(phases.length, 1);
    assert.equal(phases[0].endStatus, "final-stop");
    assert.equal(phases[0].endEntryId, String(page.items.find((e) => e.kind === "pi.assistant").id ? page.items.filter((e) => e.kind === "pi.assistant").at(-1).id : ""));

    // Uninstall/disable: extension and tool disappear, existing conversation/state stays intact.
    const beforeCount = page.items.length;
    registry.uninstall(extension);
    assert.equal(registry.snapshot().extension(AUDIT_EXTENSION_NAME), undefined);
    assert.deepEqual(registry.snapshot().tools(), []);
    const agent = await root.agent(BACKGROUND_CONTEXT);
    assert.equal((agent.tools ?? []).some((tool) => tool.name === AUDIT_TOOL_NAME), false);
    const afterPage = await root.entries({ order: "ascending" }, 30, undefined, BACKGROUND_CONTEXT);
    assert.equal(afterPage.items.length, beforeCount);
    assert.equal(JSON.stringify(afterPage.items).includes(message.details.atifSha256), true);

    // Negative control: a later model call cannot reach the removed tool.
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall(AUDIT_TOOL_NAME, {}, { id: "call-audit-2" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    const second = await root.submit({ type: "input", content: "audit again" }, BACKGROUND_CONTEXT);
    assert.equal((await second.wait(BACKGROUND_CONTEXT)).status, "done");
    const page2 = await root.entries({ order: "ascending" }, 50, undefined, BACKGROUND_CONTEXT);
    const failed = page2.items.filter((entry) => entry.kind === "pi.tool-result").at(-1);
    assert.equal(failed.model[0].isError, true);
    assert.ok(failed.data.diagnostics.some((d) => d.code === "tool_unavailable"));
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});
