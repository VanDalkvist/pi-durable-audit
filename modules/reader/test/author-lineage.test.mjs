import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createTempDir, openWriter, removeDir } from "./helpers/fixtures.mjs";
import { assertNormalizedShape } from "./helpers/assert-shape.mjs";
import { projectEntry, projectOwnerId } from "../src/projection.mjs";
import { readFrozenSnapshot } from "../index.mjs";

const CANARIES = Object.freeze([
  "PI_AUDIT_AUTHOR_CANARY_NAME",
  "PI_AUDIT_AUTHOR_CANARY_PLUGIN",
  "PI_AUDIT_AUTHOR_CANARY_PERSON",
  "PI_AUDIT_AUTHOR_CANARY_SESSION",
  "PI_AUDIT_AUTHOR_CANARY_PATH",
  "PI_AUDIT_AUTHOR_CANARY_TEXT",
  "/Users/synthetic-private/PI_AUDIT_AUTHOR_PATH",
]);

test("pi.harness.input author projection emits only safe allowlisted metadata", () => {
  const cases = [
    [undefined, "unknown", false, null, null, false],
    [{}, "unknown", false, null, null, false],
    [{ kind: "PI_AUDIT_AUTHOR_CANARY_PATH" }, "unknown", false, null, null, false],
    [{ kind: "person", name: "PI_AUDIT_AUTHOR_CANARY_NAME", conversation: "42" }, "person", false, null, null, false],
    [{ kind: "agent", name: "PI_AUDIT_AUTHOR_CANARY_NAME" }, "agent", false, null, null, false],
    [
      { kind: "plugin", name: "PI_AUDIT_AUTHOR_CANARY_NAME", plugin: "PI_AUDIT_AUTHOR_CANARY_PLUGIN" },
      "plugin",
      false,
      null,
      null,
      false,
    ],
    [
      { kind: "conversation", main: true, conversation: "42", name: "PI_AUDIT_AUTHOR_CANARY_NAME" },
      "conversation",
      true,
      null,
      "42",
      false,
    ],
    [
      { kind: "conversation", conversation: "main-thread" },
      "conversation",
      false,
      null,
      "main-thread",
      false,
    ],
    [
      { kind: "conversation", main: "true", conversation: 7 },
      "conversation",
      false,
      null,
      "7",
      false,
    ],
    [
      { kind: "subagent", outcome: "answered", conversation: "conv-1", name: "PI_AUDIT_AUTHOR_CANARY_NAME" },
      "subagent",
      false,
      "answered",
      "conv-1",
      false,
    ],
    [{ kind: "subagent", outcome: "failed", conversation: 88 }, "subagent", false, "failed", "88", false],
    [{ kind: "subagent", outcome: "stopped" }, "subagent", false, "stopped", null, false],
    [{ kind: "subagent", outcome: "PI_AUDIT_AUTHOR_CANARY_TEXT" }, "subagent", false, null, null, false],
    [
      {
        kind: "conversation",
        main: true,
        conversation: "/Users/PI_AUDIT_AUTHOR_PATH/CANARY",
        name: "PI_AUDIT_AUTHOR_CANARY_NAME",
      },
      "conversation",
      true,
      null,
      null,
      true,
    ],
    [{ kind: "subagent", conversation: "BAD_UPPER" }, "subagent", false, null, null, true],
  ];
  for (const [author, kind, main, outcome, conversationId, truncated] of cases) {
    const record =
      author === undefined
        ? { id: 1, kind: "pi.harness.input", model: [{ role: "user", content: "hidden", timestamp: 10 }] }
        : {
            id: 1,
            kind: "pi.harness.input",
            model: [{ role: "user", content: "hidden", timestamp: 10 }],
            data: { author },
          };
    const result = projectEntry(record);
    assert.equal(result.entry.authorKind, kind, JSON.stringify(author));
    assert.equal(result.entry.authorMain, main, JSON.stringify(author));
    assert.equal(result.entry.authorOutcome, outcome, JSON.stringify(author));
    assert.equal(result.entry.authorConversationId, conversationId, JSON.stringify(author));
    assert.equal(result.truncated, truncated, JSON.stringify(author));
    const serialized = JSON.stringify(result);
    for (const canary of CANARIES) assert.equal(serialized.includes(canary), false, canary);
  }
  const nonInput = projectEntry({
    id: 2,
    kind: "pi.user",
    model: [{ role: "user", content: "hidden", timestamp: 1 }],
    data: { author: { kind: "conversation", main: true, conversation: "42" } },
  });
  assert.equal(Object.hasOwn(nonInput.entry, "authorKind"), false);
  assert.equal(nonInput.truncated, false);
});

async function buildAuthorSnapshot(dir, entries) {
  const dbPath = join(dir, "authors.sqlite");
  const writer = await openWriter(dbPath);
  try {
    const root = await writer.harness.root(BACKGROUND_CONTEXT);
    await writer.harness.commit(async (tx) => {
      for (const entry of entries) await tx.appendEntry(root.id, entry);
      return null;
    }, BACKGROUND_CONTEXT);
    return { dbPath, rootId: String(root.id) };
  } finally {
    await writer.close();
  }
}

function harnessInput(timestamp, author) {
  const data = author === undefined ? undefined : { author };
  return {
    kind: "pi.harness.input",
    model: [{ role: "user", content: "PI_AUDIT_AUTHOR_CANARY_TEXT", timestamp }],
    ...(data === undefined ? {} : { data }),
  };
}

test("reader author facts keep legacy entries explicit unknown and never leak names or paths", async () => {
  const dir = await createTempDir();
  try {
    const fixture = await buildAuthorSnapshot(dir, [
      harnessInput(10, {
        kind: "conversation",
        main: true,
        conversation: "10",
        name: "PI_AUDIT_AUTHOR_CANARY_NAME",
      }),
      harnessInput(20, {
        kind: "subagent",
        outcome: "answered",
        conversation: "11",
        name: "PI_AUDIT_AUTHOR_CANARY_NAME",
        session: "PI_AUDIT_AUTHOR_CANARY_SESSION",
      }),
      harnessInput(30),
      {
        kind: "pi.user",
        model: [{ role: "user", content: "PI_AUDIT_AUTHOR_CANARY_TEXT", timestamp: 40 }],
        data: { author: { kind: "conversation", main: true, conversation: "42" } },
      },
    ]);
    const result = await readFrozenSnapshot({
      snapshotPath: fixture.dbPath,
      allow: { threadIds: [fixture.rootId] },
      limits: { maxThreads: 2, maxEntriesPerThread: 10, maxTasksPerThread: 10 },
    });
    assertNormalizedShape(result);
    assert.equal(result.status, "ok");
    const [conversation, subagent, legacy, user] = result.threads[0].entries;
    assert.equal(conversation.authorKind, "conversation");
    assert.equal(conversation.authorMain, true);
    assert.equal(conversation.authorOutcome, null);
    assert.equal(conversation.authorConversationId, "10");
    assert.equal(subagent.authorKind, "subagent");
    assert.equal(subagent.authorMain, false);
    assert.equal(subagent.authorOutcome, "answered");
    assert.equal(subagent.authorConversationId, "11");
    assert.equal(legacy.authorKind, "unknown");
    assert.equal(legacy.authorMain, false);
    assert.equal(legacy.authorOutcome, null);
    assert.equal(legacy.authorConversationId, null);
    assert.equal(Object.hasOwn(user, "authorKind"), false);
    const serialized = JSON.stringify(result);
    for (const canary of CANARIES) assert.equal(serialized.includes(canary), false, canary);

    const invalidDir = await createTempDir();
    try {
      const invalidFixture = await buildAuthorSnapshot(invalidDir, [
        harnessInput(10, {
          kind: "conversation",
          main: true,
          conversation: "/Users/PI_AUDIT_AUTHOR_PATH/CANARY",
          name: "PI_AUDIT_AUTHOR_CANARY_NAME",
        }),
      ]);
      const invalid = await readFrozenSnapshot({
        snapshotPath: invalidFixture.dbPath,
        allow: { threadIds: [invalidFixture.rootId] },
        limits: { maxThreads: 2, maxEntriesPerThread: 10, maxTasksPerThread: 10 },
      });
      assertNormalizedShape(invalid);
      assert.equal(invalid.status, "partial");
      assert.deepEqual(invalid.issues, [{ code: "ENTRY_FIELDS_TRUNCATED" }]);
      const entry = invalid.threads[0].entries[0];
      assert.equal(entry.authorKind, "conversation");
      assert.equal(entry.authorMain, true);
      assert.equal(entry.authorConversationId, null);
      const serializedInvalid = JSON.stringify(invalid);
      for (const canary of CANARIES) assert.equal(serializedInvalid.includes(canary), false, canary);
    } finally {
      await removeDir(invalidDir);
    }
  } finally {
    await removeDir(dir);
  }
});

test("projectOwnerId normalizes structural owner lineage without leaking raw identifiers", () => {
  assert.deepEqual(projectOwnerId({ owner: { conversationId: 42 } }), {
    ownerConversationId: "42",
    truncated: false,
  });
  assert.deepEqual(projectOwnerId({ owner: { conversationId: "main-thread" } }), {
    ownerConversationId: "main-thread",
    truncated: false,
  });
  assert.deepEqual(projectOwnerId({}), { ownerConversationId: null, truncated: false });
  assert.deepEqual(projectOwnerId({ owner: null }), { ownerConversationId: null, truncated: false });
  assert.deepEqual(projectOwnerId({ owner: {} }), { ownerConversationId: null, truncated: false });
  assert.deepEqual(projectOwnerId(null), { ownerConversationId: null, truncated: false });
  for (const invalid of ["BAD_UPPER", "/Users/PI_AUDIT_AUTHOR_PATH", "a".repeat(70), "bad id", "bad\u0000id"]) {
    const result = projectOwnerId({ owner: { conversationId: invalid } });
    assert.deepEqual(result, { ownerConversationId: null, truncated: true });
    assert.equal(JSON.stringify(result).includes("PI_AUDIT_AUTHOR_PATH"), false);
  }
});
