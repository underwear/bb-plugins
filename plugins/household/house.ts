// Runs `house` commands for the panel: over SSH to the Household account, or
// locally when no SSH target is set. Every argument is validated before it
// gets here (parse.ts NAME_PATTERN) and is single-quoted in the script.
import { spawn } from "node:child_process";
import { buildBatchScript, parseBatchOutput, type BatchItem, type BatchOutput } from "./parse.ts";

const MAX_OUTPUT = 2 * 1024 * 1024;

export interface HouseTarget {
  /** user@host for SSH, or "" to run locally. */
  sshTarget: string;
  /** Path of the `house` binary on that side. */
  houseBin: string;
}

export const SSH_TARGET_PATTERN = /^[A-Za-z0-9._-]+@[A-Za-z0-9._:-]+$/;
export const BIN_PATTERN = /^[A-Za-z0-9._/-]+$/;

function runScript(target: HouseTarget, script: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const argv = target.sshTarget
      ? ["/usr/bin/ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", target.sshTarget, script]
      : ["/bin/sh", "-c", script];
    const child = spawn(argv[0]!, argv.slice(1), { stdio: ["ignore", "pipe", "pipe"], shell: false });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => {
      if (stdout.length < MAX_OUTPUT) stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 64 * 1024) stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal === "SIGKILL") return reject(new Error(`no answer from household in ${Math.round(timeoutMs / 1000)} s`));
      // ssh itself exits 255 when it cannot connect or log in.
      if (target.sshTarget && code === 255) {
        return reject(new Error(`ssh ${target.sshTarget}: ${stderr.trim().split("\n").at(-1) ?? "connection failed"}`));
      }
      resolve(stdout);
    });
  });
}

/** Run several `house` commands in one round trip; each gets its output and exit code. */
export async function runHouse(
  target: HouseTarget,
  items: BatchItem[],
  timeoutMs: number,
): Promise<Map<string, BatchOutput>> {
  if (items.length === 0) return new Map();
  return parseBatchOutput(await runScript(target, buildBatchScript(target.houseBin, items), timeoutMs));
}
