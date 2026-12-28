import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFrozenSnapshot, PiDurableReaderError } from "../reader/index.mjs";
import { computeMetrics } from "../metrics/index.mjs";
import { encodeAuditAtif } from "../contract/encode.mjs";
import { decodeAtifAuditDocument, validateAtifAuditDocument, ATIF_AUDIT_EXTENSION_NAMESPACE } from "../contract/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(readFileSync(join(HERE, "..", "..", "package.json"), "utf8"));
export const CLI_VERSION = PKG.version;

export const HELP = `pi-durable-audit ${PKG.version} — metadata-only Pi Durable session audit to ATIF v2.0

Usage:
  pi-durable-audit audit --snapshot <file> --thread <id>... [options]
  pi-durable-audit validate <file|->
  pi-durable-audit schema
  pi-durable-audit --help | --version

audit options:
  --snapshot <file>              explicit frozen snapshot file (regular file only; never a server store)
  --thread <id>                  allowlisted conversation id (repeatable)
  --role <id=role>               role for an allowlisted thread: main|reviewer|worker|unknown
  --max-threads <n>              1..16 (required bound)
  --max-entries-per-thread <n>   1..500 (required page bound)
  --max-tasks-per-thread <n>     1..512 (required page bound)
  --paged                        enable bounded paging mode (window/coverage/continuation metadata)
  --continuation <token>         resume a paged read from a previous continuation token
  --range <thread>:<entries|tasks>:<after|*>:<upTo|*>  explicit safe range (repeatable)
  --json                         emit only the ATIF v2.0 NDJSON document on stdout (same as default)

Output: ATIF v2.0 trajectories NDJSON on stdout; diagnostics on stderr. Exit 0 when a document is produced
(ok|partial|unsupported is inside the document), 1 on failure, 2 on usage error.
Extension namespace: ${ATIF_AUDIT_EXTENSION_NAMESPACE}
`;

export const COMMAND_HELP = {
  audit: `Usage: pi-durable-audit audit --snapshot <file> --thread <id>... --max-threads <n> --max-entries-per-thread <n> --max-tasks-per-thread <n> [--role <id=role>] [--json]\n`,
  validate: `Usage: pi-durable-audit validate <file|->\nValidates an ATIF v2.0 audit document with the public decoder; prints {ok, findings} JSON; exit 0 if ok, 1 otherwise.\n`,
  schema: `Usage: pi-durable-audit schema\nPrints the JSON Schema 2020-12 of the audit extension namespace.\n`,
};

export function parseAuditArgs(argv) {
  let snapshot;
  let json = false;
  let help = false;
  let paged = false;
  let continuation;
  const ranges = {};
  const threads = [];
  const roles = {};
  let maxThreads;
  let maxEntriesPerThread;
  let maxTasksPerThread;
  const seen = new Set();
  const takeValue = (i, inline) => {
    if (inline !== undefined) return { value: inline, next: i };
    if (i + 1 >= argv.length) throw usage("missing_value");
    return { value: argv[i + 1], next: i + 1 };
  };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (raw === "--help" || raw === "-h") { help = true; continue; }
    if (raw === "--json") { json = true; continue; }
    if (raw === "--paged") { paged = true; continue; }
    if (!raw.startsWith("--")) throw usage("unexpected_argument");
    const eq = raw.indexOf("=");
    const flag = eq === -1 ? raw : raw.slice(0, eq);
    const inline = eq === -1 ? undefined : raw.slice(eq + 1);
    if (flag === "--thread") {
      const taken = takeValue(i, inline); i = taken.next;
      threads.push(taken.value);
      continue;
    }
    if (flag === "--role") {
      const taken = takeValue(i, inline); i = taken.next;
      const sep = taken.value.indexOf("=");
      if (sep <= 0 || sep === taken.value.length - 1) throw usage("invalid_role");
      const id = taken.value.slice(0, sep);
      if (Object.hasOwn(roles, id)) throw usage("duplicate_role");
      roles[id] = taken.value.slice(sep + 1);
      continue;
    }
    if (flag === "--continuation") {
      if (seen.has("--continuation")) throw usage("duplicate_option");
      seen.add("--continuation");
      const taken = takeValue(i, inline); i = taken.next;
      if (!/^[A-Za-z0-9_-]{1,60000}$/u.test(taken.value)) throw usage("invalid_continuation");
      continuation = taken.value;
      continue;
    }
    if (flag === "--range") {
      const taken = takeValue(i, inline); i = taken.next;
      const parts = taken.value.split(":");
      if (parts.length !== 4) throw usage("invalid_range");
      const [threadId, domain, afterRaw, upToRaw] = parts;
      if (!/^[1-9][0-9]{0,15}$/u.test(threadId) || !["entries", "tasks"].includes(domain)) throw usage("invalid_range");
      if (!/^[0-9]{1,16}$/u.test(afterRaw) && afterRaw !== "*") throw usage("invalid_range");
      if (!/^[0-9]{1,16}$/u.test(upToRaw) && upToRaw !== "*") throw usage("invalid_range");
      if (ranges[threadId]?.[domain] !== undefined) throw usage("duplicate_range");
      if (ranges[threadId] === undefined) ranges[threadId] = {};
      ranges[threadId][domain] = {
        after: afterRaw === "*" ? null : afterRaw,
        upTo: upToRaw === "*" ? null : upToRaw,
      };
      continue;
    }
    if (flag === "--snapshot" || flag === "--max-threads" || flag === "--max-entries-per-thread" || flag === "--max-tasks-per-thread") {
      if (seen.has(flag)) throw usage("duplicate_option");
      seen.add(flag);
      const taken = takeValue(i, inline); i = taken.next;
      if (flag === "--snapshot") snapshot = taken.value;
      else {
        if (!/^[0-9]+$/u.test(taken.value)) throw usage("invalid_integer");
        const n = Number(taken.value);
        if (!Number.isSafeInteger(n)) throw usage("invalid_integer");
        if (flag === "--max-threads") maxThreads = n;
        else if (flag === "--max-entries-per-thread") maxEntriesPerThread = n;
        else maxTasksPerThread = n;
      }
      continue;
    }
    throw usage("unknown_option");
  }
  if (help) return { help: true };
  if (typeof snapshot !== "string" || snapshot.length === 0 || threads.length === 0) throw usage("missing_required_option");
  if (continuation !== undefined && Object.keys(ranges).length > 0) throw usage("conflicting_paging_options");
  if (continuation !== undefined && paged) throw usage("conflicting_paging_options");
  const allow = { threadIds: threads };
  if (Object.keys(roles).length > 0) allow.roles = roles;
  let paging;
  if (continuation !== undefined) paging = { continuation };
  else if (paged || Object.keys(ranges).length > 0) {
    for (const threadId of Object.keys(ranges)) {
      if (!threads.includes(threadId)) throw usage("invalid_range");
    }
    paging = { ranges };
  }
  return {
    json,
    options: {
      snapshotPath: snapshot,
      allow,
      limits: { maxThreads, maxEntriesPerThread, maxTasksPerThread },
      ...(paging === undefined ? {} : { paging }),
    },
  };
}

function usage(code) {
  const error = new Error(code);
  error.code = code;
  error.usage = true;
  return error;
}

function writeStderrJson(value) {
  process.stderr.write(JSON.stringify(value) + "\n");
}

export async function runCli(argv, io = { stdout: process.stdout, stderr: process.stderr, stdin: process.stdin }) {
  const args = [...argv];
  const command = args.shift();
  try {
    if (command === undefined || command === "--help" || command === "-h" || command === "help") {
      io.stdout.write(HELP);
      return 0;
    }
    if (command === "--version" || command === "-v") {
      io.stdout.write(CLI_VERSION + "\n");
      return 0;
    }
    if (command === "audit") {
      const parsed = parseAuditArgs(args);
      if (parsed.help) { io.stdout.write(COMMAND_HELP.audit); return 0; }
      const input = await readFrozenSnapshot(parsed.options);
      const facts = computeMetrics(input);
      const ndjson = encodeAuditAtif(input, facts);
      const selfCheck = validateAtifAuditDocument(ndjson);
      if (!selfCheck.ok) {
        throw Object.assign(new Error("ATIF_SELF_VALIDATION_FAILED"), { code: "ATIF_SELF_VALIDATION_FAILED" });
      }
      io.stdout.write(ndjson);
      return 0;
    }
    if (command === "validate") {
      const target = args[0];
      if (target === undefined || args.length > 1) throw usage("invalid_arguments");
      let text;
      if (target === "-") {
        const chunks = [];
        for await (const chunk of io.stdin) chunks.push(Buffer.from(chunk));
        text = Buffer.concat(chunks).toString("utf8");
      } else {
        try { text = readFileSync(target, "utf8"); } catch { throw Object.assign(new Error("read_failed"), { code: "read_failed" }); }
      }
      const result = decodeAtifAuditDocument(text);
      io.stdout.write(JSON.stringify(result.ok
        ? { ok: true, trajectories: result.document.atif.trajectories.length, status: result.document.audit.status }
        : { ok: false, findings: result.findings }) + "\n");
      return result.ok ? 0 : 1;
    }
    if (command === "schema") {
      const schemaPath = join(HERE, "..", "contract", "atif-extension.schema.json");
      io.stdout.write(readFileSync(schemaPath));
      return 0;
    }
    throw usage("unknown_command");
  } catch (error) {
    if (error && error.usage) {
      writeStderrJson({ error: { code: error.code ?? "invalid_arguments" } });
      return 2;
    }
    const code = error instanceof PiDurableReaderError ? error.code : (typeof error?.code === "string" && /^[A-Z0-9_]+$/u.test(error.code) ? error.code : "READ_FAILED");
    writeStderrJson({ error: { code } });
    return 1;
  }
}
