// The I/O half of Home Status: run each configured check once, read-only,
// with a timeout. Every probe resolves to a Verdict and never throws.
import { spawn } from "node:child_process";
import { statfs } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import {
  DEFAULT_TIMEOUT_MS,
  evaluateCommand,
  evaluateDisk,
  evaluateHttp,
  checkKey,
  evaluateLaunchd,
  reusable,
  nextRunsHistory,
  parseLaunchctlPrint,
  truncate,
  type Check,
  type CheckResult,
  type CommandCheck,
  type CommandOutcome,
  type DiskCheck,
  type HttpCheck,
  type LaunchdCheck,
  type RunsHistory,
  type Verdict,
} from "./checks.ts";

const MAX_OUTPUT = 256 * 1024;
const LAUNCHCTL = "/bin/launchctl";

/** Run a program without a shell; kill it on timeout or abort. */
export function runProcess(argv: string[], timeoutMs: number, signal?: AbortSignal): Promise<CommandOutcome> {
  return new Promise((resolve) => {
    const [file, ...args] = argv;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const finish = (outcome: CommandOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const child = spawn(file!, args, { stdio: ["ignore", "pipe", "pipe"], shell: false });
    const kill = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    const onAbort = () => kill();
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk) => {
      if (stdout.length < MAX_OUTPUT) stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < MAX_OUTPUT) stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      finish({
        exitCode: null,
        signal: null,
        stdout,
        stderr,
        timedOut: false,
        spawnError: error.code === "ENOENT" ? `не найдено: ${file}` : error.message,
      });
    });
    child.on("close", (exitCode, exitSignal) => {
      finish({ exitCode, signal: exitSignal, stdout, stderr, timedOut });
    });
  });
}

export async function probeLaunchd(
  check: LaunchdCheck,
  history: Map<string, RunsHistory>,
  now: () => number,
): Promise<Verdict> {
  const target = `${check.domain ?? "system"}/${check.label}`;
  const outcome = await runProcess([LAUNCHCTL, "print", target], check.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (outcome.spawnError) return { status: "fail", short: "ошибка launchctl", detail: outcome.spawnError };
  if (outcome.timedOut) return { status: "fail", short: "таймаут", detail: "launchctl не ответил вовремя" };
  const text = `${outcome.stdout}\n${outcome.stderr}`;
  if (outcome.exitCode !== 0) {
    if (/could not find service/i.test(text)) {
      history.delete(target);
      return { status: "fail", short: "не загружен", detail: "сервис не загружен в launchd" };
    }
    return {
      status: "fail",
      short: "ошибка launchctl",
      detail: truncate(text.trim().split("\n").at(-1) ?? `exit ${outcome.exitCode}`, 200),
    };
  }
  const info = parseLaunchctlPrint(outcome.stdout);
  const at = now();
  const next = nextRunsHistory(history.get(target), info.runs, at);
  if (next) history.set(target, next);
  return evaluateLaunchd(info, next, at);
}

export function probeHttp(check: HttpCheck): Promise<Verdict> {
  const timeout = check.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolve) => {
    const url = new URL(check.url);
    const client = url.protocol === "https:" ? https : http;
    const started = performance.now();
    let settled = false;
    const done = (verdict: Verdict) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(verdict);
    };
    const body = check.body;
    const headers: Record<string, string> = { "user-agent": "bb-home-status", ...check.headers };
    if (body !== undefined && !Object.keys(headers).some((key) => key.toLowerCase() === "content-length")) {
      headers["content-length"] = String(Buffer.byteLength(body));
    }
    const request = client.request(
      url,
      {
        method: check.method ?? "GET",
        headers,
        rejectUnauthorized: check.insecure !== true,
      },
      (response) => {
        const ms = performance.now() - started;
        response.resume();
        response.destroy();
        done(evaluateHttp(check, { statusCode: response.statusCode ?? 0, ms }));
      },
    );
    const timer = setTimeout(() => {
      request.destroy();
      done({ status: "fail", short: "нет ответа", detail: `нет ответа за ${Math.round(timeout / 1000)} с` });
    }, timeout);
    request.on("error", (error: NodeJS.ErrnoException) => {
      done(evaluateHttp(check, describeNetError(error)));
    });
    request.end(body);
  });
}

function describeNetError(error: NodeJS.ErrnoException): { error: string; short: string } {
  const known: Record<string, [string, string]> = {
    ECONNREFUSED: ["соединение отклонено (ECONNREFUSED)", "отказ соединения"],
    ENOTFOUND: ["имя не резолвится (ENOTFOUND)", "DNS не резолвит"],
    ETIMEDOUT: ["таймаут соединения (ETIMEDOUT)", "нет ответа"],
    ECONNRESET: ["соединение сброшено (ECONNRESET)", "соединение сброшено"],
  };
  const hit = error.code ? known[error.code] : undefined;
  if (hit) return { error: hit[0], short: hit[1] };
  const detail = truncate(error.code ? `${error.code}: ${error.message}` : error.message, 200);
  const tls = /CERT|SSL|TLS|SELF_SIGNED/i.test(error.code ?? "");
  return { error: detail, short: tls ? "ошибка TLS" : "ошибка сети" };
}

export async function probeCommand(check: CommandCheck): Promise<Verdict> {
  const timeout = check.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return evaluateCommand(check, await runProcess(check.argv, timeout), timeout);
}

export async function probeDisk(check: DiskCheck): Promise<Verdict> {
  try {
    const stats = await statfs(check.path);
    return evaluateDisk(check, stats.bavail * stats.bsize, stats.blocks * stats.bsize);
  } catch (error) {
    return { status: "fail", short: "недоступен", detail: error instanceof Error ? error.message : String(error) };
  }
}

function withDeadline(promise: Promise<Verdict>, ms: number): Promise<Verdict> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<Verdict>((resolve) => {
    timer = setTimeout(() => resolve({ status: "fail", short: "зависла", detail: "проверка зависла" }), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/** Run every check in parallel. One failing or hanging check never affects the others. */
export async function runChecks(
  checks: Check[],
  history: Map<string, RunsHistory>,
  now: () => number = Date.now,
  /** Last results by checkKey(), for checks with `everySeconds`. */
  previous: Map<string, CheckResult> = new Map(),
): Promise<CheckResult[]> {
  return Promise.all(
    checks.map(async (check, index) => {
      const cached = reusable(check, previous.get(checkKey(check)), now());
      if (cached) return { ...cached, index, name: check.name };
      const started = performance.now();
      let verdict: Verdict;
      try {
        const probe =
          check.type === "launchd"
            ? probeLaunchd(check, history, now)
            : check.type === "http"
              ? probeHttp(check)
              : check.type === "command"
                ? probeCommand(check)
                : probeDisk(check);
        verdict = await withDeadline(probe, (check.timeoutMs ?? DEFAULT_TIMEOUT_MS) + 2_000);
      } catch (error) {
        verdict = { status: "fail", short: "ошибка", detail: error instanceof Error ? error.message : String(error) };
      }
      return {
        index,
        name: check.name,
        type: check.type,
        status: verdict.status,
        short: verdict.short,
        detail: verdict.detail,
        ...(verdict.disk ? { disk: verdict.disk } : {}),
        checkedAt: now(),
        durationMs: Math.round(performance.now() - started),
      };
    }),
  );
}

export interface DeviceInfo {
  uptimeSec: number;
  /** 1, 5 and 15 minute load averages. */
  loadavg: number[];
  cpus: number;
}

export function deviceInfo(): DeviceInfo {
  return { uptimeSec: Math.round(os.uptime()), loadavg: os.loadavg().map((n) => Math.round(n * 100) / 100), cpus: os.availableParallelism() };
}
