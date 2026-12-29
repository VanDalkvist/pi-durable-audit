#!/usr/bin/env node
// Project-local entry for starting NEW Arc Loop work in pi-durable-audit.
// It checks the latest stable Git tag of VanDalkvist/arc-loop through the shared
// projects-home tool and refuses to silently run a stale, absent or identity-
// mismatched local CLI. Between works a newer stable tag is installed into this
// project's .agent-tools (old CLI is backed up by the shared tool).
// Every check, install and CLI call is anchored by the shared tool at this
// project's Git root, so the wrapper is safe to invoke from any directory.
// This wrapper has no pinned/bypass mode: continuing an already-assigned run with
// its exact recorded CLI is documented in AGENTS.md (shared assigned/restore/run).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const shared = process.env.ARC_LOOP_CLI_TOOL
  ?? join(homedir(), "Projects", "tools", "setup", "arc-loop-cli.sh");
const cliArgs = process.argv.slice(2);

function run(cmd, argv) {
  return spawnSync(cmd, argv, { cwd: root, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
}

if (!existsSync(shared)) {
  console.error(`arc-loop: shared CLI tool not found at ${shared}; cannot verify latest stable tag`);
  process.exit(1);
}

let checked = run("bash", [shared, "check", root]);
if (checked.status === 3 || checked.status === 4) {
  process.stderr.write(checked.stdout + checked.stderr);
  const installed = run("bash", [shared, "install", root]);
  process.stderr.write(installed.stdout + installed.stderr);
  if (installed.status !== 0) {
    console.error("arc-loop: install of latest stable failed; refusing to run a stale CLI");
    process.exit(installed.status ?? 1);
  }
  checked = run("bash", [shared, "check", root]);
}
if (checked.status === 5) {
  process.stderr.write(checked.stdout + checked.stderr);
  console.error(`arc-loop: installed CLI build identity does not match the verified release; refusing to run. Repair between works with: bash ${shared} install ${root}`);
  process.exit(5);
}
if (checked.status !== 0) {
  process.stderr.write(checked.stdout + checked.stderr);
  console.error("arc-loop: could not confirm installed CLI matches the latest stable tag; refusing to run");
  process.exit(checked.status || 1);
}

// Shared run re-verifies installed identity, anchors cwd to the project root and
// executes the verified dist entry; stdout/stderr/exit status belong to the CLI.
const result = spawnSync("bash", [shared, "run", root, "--", ...cliArgs], { cwd: root, stdio: "inherit" });
process.exit(result.status ?? 1);
