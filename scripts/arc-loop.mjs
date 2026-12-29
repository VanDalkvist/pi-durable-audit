#!/usr/bin/env node
// Project-local entry for starting NEW Arc Loop work in pi-durable-audit.
// It checks the latest stable Git tag of VanDalkvist/arc-loop through the shared
// projects-home tool and refuses to silently run a stale or missing local CLI.
// Between works a newer stable tag is installed into this project's .agent-tools
// (old CLI is backed up by the shared tool). Every check, install and CLI call
// uses this project's root as cwd, so it is safe to invoke from any directory.
// This wrapper has no pinned/bypass mode: continuing an already-assigned run with
// its exact recorded CLI is documented in AGENTS.md.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const shared = process.env.ARC_LOOP_CLI_TOOL
  ?? join(homedir(), "Projects", "tools", "setup", "arc-loop-cli.sh");
const cliArgs = process.argv.slice(2);
const cliJs = join(root, ".agent-tools", "node_modules", "arc-loop", "dist", "composition", "arc-loop.js");

function run(cmd, argv) {
  return spawnSync(cmd, argv, { cwd: root, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
}

function runCli() {
  if (!existsSync(cliJs)) {
    console.error(`arc-loop: missing local CLI at ${cliJs}; run: bash ${shared} install ${root}`);
    process.exit(4);
  }
  const result = spawnSync(process.execPath, [cliJs, ...cliArgs], { cwd: root, stdio: "inherit" });
  process.exit(result.status ?? 1);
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
if (checked.status !== 0) {
  process.stderr.write(checked.stdout + checked.stderr);
  console.error("arc-loop: could not confirm installed CLI matches the latest stable tag; refusing to run");
  process.exit(checked.status || 1);
}
runCli();
