// Pure logic for Home Status: the check config schema, the `launchctl print`
// parser and the rules that turn a probe's raw outcome into 🟢/🟡/🔴.
// No I/O here, so everything in this file is unit-tested (checks.test.ts).
import { z } from "zod";

// ---------------------------------------------------------------------------
// Config

const name = z.string().trim().min(1).max(80);
const timeoutMs = z.number().int().min(100).max(120_000).optional();
/** Run this check at most once per this many seconds; in between the last result is reused. */
const everySeconds = z.number().int().min(10).max(86_400).optional();

const regexString = z
  .string()
  .min(1)
  .max(500)
  .refine((value) => {
    try {
      new RegExp(value);
      return true;
    } catch {
      return false;
    }
  }, "must be a valid regular expression");

const launchdCheck = z
  .object({
    type: z.literal("launchd"),
    name,
    timeoutMs,
    everySeconds,
    /** Service label, e.g. "com.example.backup". */
    label: z.string().regex(/^[A-Za-z0-9._-]+$/, "label: letters, digits, '.', '_' and '-' only"),
    /** launchd domain; "system" for LaunchDaemons. */
    domain: z
      .string()
      .regex(/^(system|gui\/\d+|user\/\d+)$/, "domain: system, gui/<uid> or user/<uid>")
      .optional(),
  })
  .strict();

const httpCheck = z
  .object({
    type: z.literal("http"),
    name,
    timeoutMs,
    everySeconds,
    url: z
      .string()
      .url()
      .refine((value) => /^https?:\/\//i.test(value), "url must be http:// or https://"),
    method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]).optional(),
    /** One code or a list; default 200. Redirects are not followed. */
    expectStatus: z
      .union([z.number().int().min(100).max(599), z.array(z.number().int().min(100).max(599)).min(1)])
      .optional(),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.string().max(10_000).optional(),
    /** Accept self-signed / untrusted TLS certificates. */
    insecure: z.boolean().optional(),
    /** Answer slower than this is 🟡. */
    slowMs: z.number().int().min(1).optional(),
  })
  .strict();

const commandCheck = z
  .object({
    type: z.literal("command"),
    name,
    timeoutMs,
    everySeconds,
    /** Program and arguments; run without a shell. */
    argv: z.array(z.string()).min(1),
    /** Show the first output line matching this regex instead of the last line. */
    detailMatch: z
      .string()
      .max(500)
      .refine((value) => {
        try {
          new RegExp(value);
          return true;
        } catch {
          return false;
        }
      }, "detailMatch must be a valid regular expression")
      .optional(),
    /**
     * Line rules: every stdout line matching `select` must also match `ok`
     * (e.g. select "^bot ", ok " (running|disabled)$"). No selected line is a failure.
     */
    expectLines: z.object({ select: regexString, ok: regexString }).strict().optional(),
    /** Parse stdout as JSON and require the value at a dotted path to equal `equals`. */
    expectJson: z
      .object({
        path: z.string().min(1),
        equals: z.union([z.string(), z.number(), z.boolean(), z.null()]),
      })
      .strict()
      .optional(),
  })
  .strict();

const diskCheck = z
  .object({
    type: z.literal("disk"),
    name,
    timeoutMs,
    everySeconds,
    path: z.string().startsWith("/"),
    /** Free space below this (GB, 10^9 bytes) is 🟡. */
    warnBelowGB: z.number().min(0),
    /** Free space below this is 🔴. */
    critBelowGB: z.number().min(0),
  })
  .strict();

export const checkSchema = z.discriminatedUnion("type", [launchdCheck, httpCheck, commandCheck, diskCheck]);
export const checksConfigSchema = z.array(checkSchema).max(100);

export type Check = z.infer<typeof checkSchema>;
export type LaunchdCheck = z.infer<typeof launchdCheck>;
export type HttpCheck = z.infer<typeof httpCheck>;
export type CommandCheck = z.infer<typeof commandCheck>;
export type DiskCheck = z.infer<typeof diskCheck>;

export const DEFAULT_TIMEOUT_MS = 10_000;

/** Parse the settings string. Returns the checks or a readable error. */
export function parseChecksConfig(text: string): { checks: Check[] } | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text.trim() === "" ? "[]" : text);
  } catch (cause) {
    return { error: `Not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
  const parsed = checksConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `[${issue.path.join(".")}] ` : "";
    return { error: `${where}${issue?.message ?? "invalid config"}` };
  }
  return { checks: parsed.data };
}

// ---------------------------------------------------------------------------
// Results

export type Status = "ok" | "warn" | "fail";

export interface DiskUsage {
  freeBytes: number;
  totalBytes: number;
  warnBelowGB: number;
  critBelowGB: number;
}

export interface Verdict {
  status: Status;
  /** One or two words for the dashboard tile: "работает", "200 · 24 мс". */
  short: string;
  /** Full technical reason, shown on hover and in the CLI. */
  detail: string;
  disk?: DiskUsage;
}

export interface CheckResult extends Verdict {
  index: number;
  name: string;
  type: Check["type"];
  checkedAt: number;
  durationMs: number;
}

export function worst(statuses: Iterable<Status>): Status {
  let result: Status = "ok";
  for (const status of statuses) {
    if (status === "fail") return "fail";
    if (status === "warn") result = "warn";
  }
  return result;
}

// ---------------------------------------------------------------------------
// launchd

export interface LaunchdInfo {
  state?: string;
  pid?: number;
  runs?: number;
  /** Numeric code, "never" for "(never exited)", undefined when absent. */
  lastExitCode?: number | "never";
  lastExitText?: string;
  lastSignal?: string;
  runIntervalSec?: number;
  properties: string[];
  keepAlive: boolean;
}

/**
 * Read the top-level `key = value` lines of `launchctl print <domain>/<label>`.
 * Nested blocks (arguments, environment, …) are indented deeper and ignored.
 */
export function parseLaunchctlPrint(text: string): LaunchdInfo {
  const fields = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = /^\t([^\t=][^=]*?) = (.*)$/.exec(line.replace(/\r$/, ""));
    if (match && !fields.has(match[1]!)) fields.set(match[1]!, match[2]!.trim());
  }
  const int = (value: string | undefined) => {
    const parsed = value === undefined ? NaN : Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  };
  const exitText = fields.get("last exit code");
  let lastExitCode: LaunchdInfo["lastExitCode"];
  if (exitText !== undefined) lastExitCode = /never exited/i.test(exitText) ? "never" : int(exitText);
  const properties = (fields.get("properties") ?? "")
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);
  const interval = /^(\d+) seconds?$/.exec(fields.get("run interval") ?? "");
  return {
    state: fields.get("state"),
    pid: int(fields.get("pid")),
    runs: int(fields.get("runs")),
    lastExitCode,
    lastExitText: exitText,
    lastSignal: fields.get("last terminating signal"),
    runIntervalSec: interval ? Number(interval[1]) : undefined,
    properties,
    keepAlive: properties.includes("keepalive"),
  };
}

/** What the plugin remembers about a service between checks. */
export interface RunsHistory {
  runs: number;
  /** When this `runs` value was first seen. */
  since: number;
  /** True once `runs` was seen to change, so `since` ≈ the last start. */
  changed: boolean;
}

export function nextRunsHistory(prev: RunsHistory | undefined, runs: number | undefined, now: number): RunsHistory | undefined {
  if (runs === undefined) return prev;
  if (prev === undefined) return { runs, since: now, changed: false };
  if (prev.runs === runs) return prev;
  // A lower count means launchd reloaded the job: start over.
  return { runs, since: now, changed: runs > prev.runs };
}

export function evaluateLaunchd(info: LaunchdInfo, history: RunsHistory | undefined, now: number): Verdict {
  const parts: string[] = [];
  const running = info.state === "running";
  parts.push(`state = ${info.state ?? "?"}`);
  if (running && info.pid !== undefined) parts.push(`pid ${info.pid}`);
  const exitCode = typeof info.lastExitCode === "number" ? info.lastExitCode : undefined;
  const failure = () => {
    if (exitCode !== undefined) parts.push(`last exit ${info.lastExitText ?? exitCode}`);
    if (info.lastSignal) parts.push(info.lastSignal);
    return exitCode !== undefined ? `exit ${exitCode}` : info.lastSignal ?? "";
  };
  const ranAgo = history?.changed ? formatAgo(now - history.since) : undefined;

  let status: Status;
  let short: string;
  if (running) {
    status = "ok";
    short = "работает";
  } else if (info.keepAlive) {
    // A KeepAlive service is supposed to be up all the time.
    status = "fail";
    const why = failure();
    short = why ? `остановлен · ${why}` : "остановлен";
  } else if (exitCode === 0) {
    status = "ok";
    parts.push("last exit 0");
    short = ranAgo
      ? `запуск ${ranAgo}`
      : info.runIntervalSec !== undefined
        ? `ок · раз в ${formatSeconds(info.runIntervalSec)}`
        : "ок";
  } else if (exitCode === undefined) {
    status = "warn";
    parts.push("ещё не запускался");
    short = "не запускался";
  } else {
    status = "fail";
    short = `ошибка · ${failure()}`;
  }

  if (info.runIntervalSec !== undefined) parts.push(`раз в ${formatSeconds(info.runIntervalSec)}`);
  if (ranAgo) parts.push(`последний запуск ${ranAgo}`);
  else if (info.runs !== undefined && !running) parts.push(`runs ${info.runs}`);

  // A timer that stopped firing: no new run for 3 intervals while we watched.
  if (status === "ok" && !running && info.runIntervalSec !== undefined && history !== undefined) {
    const silentMs = now - history.since;
    if (silentMs > (info.runIntervalSec * 3 + 60) * 1000) {
      status = "warn";
      const silent = formatAgo(silentMs).replace(/ назад$/, "");
      parts.push(`не запускался ${silent}`);
      short = `нет запусков ${silent}`;
    }
  }
  return { status, short, detail: parts.join(", ") };
}

// ---------------------------------------------------------------------------
// http

export function expectedStatuses(check: HttpCheck): number[] {
  if (check.expectStatus === undefined) return [200];
  return Array.isArray(check.expectStatus) ? check.expectStatus : [check.expectStatus];
}

export type HttpOutcome = { statusCode: number; ms: number } | { error: string; short: string };

export function evaluateHttp(check: HttpCheck, outcome: HttpOutcome): Verdict {
  if ("error" in outcome) return { status: "fail", short: outcome.short, detail: outcome.error };
  const expected = expectedStatuses(check);
  const ms = Math.round(outcome.ms);
  const time = `HTTP ${outcome.statusCode} за ${ms} мс`;
  if (!expected.includes(outcome.statusCode)) {
    return {
      status: "fail",
      short: `${outcome.statusCode} вместо ${expected.join("/")}`,
      detail: `${time} (ожидали ${expected.join("/")})`,
    };
  }
  const short = `${outcome.statusCode} · ${ms} мс`;
  if (check.slowMs !== undefined && outcome.ms > check.slowMs) {
    return { status: "warn", short: `медленно · ${ms} мс`, detail: `${time} (медленнее ${check.slowMs} мс)` };
  }
  return { status: "ok", short, detail: time };
}

// ---------------------------------------------------------------------------
// command

export interface CommandOutcome {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: string;
}

function outputLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** `time=… level=info msg="vm is running"` → `vm is running`; other lines as they are. */
export function readableLine(line: string): string {
  const msg = /(?:^|\s)msg="((?:[^"\\]|\\.)*)"/.exec(line);
  return truncate(msg ? msg[1]!.replace(/\\"/g, '"') : line, 200);
}

export function lastLine(text: string): string {
  return readableLine(outputLines(text).at(-1) ?? "");
}

/** The line to show for a command: the first one matching `pattern`, else the last one. */
export function pickLine(stdout: string, stderr: string, pattern?: string): string {
  if (pattern !== undefined) {
    const regex = new RegExp(pattern);
    const match = [...outputLines(stdout), ...outputLines(stderr)].find((line) => regex.test(line));
    if (match !== undefined) return readableLine(match);
  }
  return lastLine(stdout) || lastLine(stderr);
}

/** Read `a.b.0.c` out of parsed JSON. */
export function getPath(value: unknown, path: string): unknown {
  let current = value;
  for (const key of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

export function evaluateCommand(check: CommandCheck, outcome: CommandOutcome, timeout: number): Verdict {
  if (outcome.spawnError) return { status: "fail", short: "не запускается", detail: outcome.spawnError };
  if (outcome.timedOut) {
    return { status: "fail", short: "таймаут", detail: `таймаут ${formatSeconds(timeout / 1000)}` };
  }
  const tail = pickLine(outcome.stdout, outcome.stderr, check.detailMatch);
  if (outcome.exitCode !== 0) {
    const code = outcome.exitCode === null ? `signal ${outcome.signal ?? "?"}` : `exit ${outcome.exitCode}`;
    return { status: "fail", short: `ошибка · ${code}`, detail: tail ? `${code}: ${tail}` : code };
  }
  if (check.expectLines) {
    const select = new RegExp(check.expectLines.select);
    const ok = new RegExp(check.expectLines.ok);
    const selected = outputLines(outcome.stdout).filter((line) => select.test(line));
    const bad = selected.filter((line) => !ok.test(line));
    if (selected.length === 0) {
      return { status: "fail", short: "нет строк для проверки", detail: `в выводе нет строк по /${check.expectLines.select}/` };
    }
    if (bad.length > 0) {
      return {
        status: "fail",
        short: `${bad.length} из ${selected.length} не в порядке`,
        detail: truncate(bad.map(readableLine).join("; "), 500),
      };
    }
    return {
      status: "ok",
      short: `${selected.length} из ${selected.length} в порядке`,
      detail: truncate(selected.map(readableLine).join("\n"), 1000),
    };
  }
  if (check.expectJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(outcome.stdout);
    } catch {
      return { status: "fail", short: "вывод не JSON", detail: "вывод не JSON" };
    }
    const actual = getPath(parsed, check.expectJson.path);
    const shown = `${check.expectJson.path} = ${actual === undefined ? "нет поля" : JSON.stringify(actual)}`;
    return actual === check.expectJson.equals
      ? { status: "ok", short: "ок", detail: shown }
      : {
          status: "fail",
          short: truncate(shown, 40),
          detail: `${shown} (ожидали ${JSON.stringify(check.expectJson.equals)})`,
        };
  }
  return { status: "ok", short: "ок", detail: tail || "exit 0" };
}

// ---------------------------------------------------------------------------
// disk

const GB = 1e9;

export function evaluateDisk(check: DiskCheck, freeBytes: number, totalBytes: number): Verdict {
  const free = freeBytes / GB;
  const disk: DiskUsage = { freeBytes, totalBytes, warnBelowGB: check.warnBelowGB, critBelowGB: check.critBelowGB };
  const short = `${formatGB(free)} свободно`;
  const detail = `свободно ${formatGB(free)} из ${formatGB(totalBytes / GB)}`;
  if (free < check.critBelowGB) return { status: "fail", short, detail: `${detail} (< ${check.critBelowGB} ГБ)`, disk };
  if (free < check.warnBelowGB) return { status: "warn", short, detail: `${detail} (< ${check.warnBelowGB} ГБ)`, disk };
  return { status: "ok", short, detail, disk };
}

// ---------------------------------------------------------------------------
// formatting

export function formatGB(gb: number): string {
  return `${gb >= 100 ? Math.round(gb) : gb.toFixed(1)} ГБ`;
}

export function formatSeconds(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} с`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} мин`;
  if (seconds < 86_400) return `${+(seconds / 3600).toFixed(1)} ч`;
  return `${+(seconds / 86_400).toFixed(1)} д`;
}

export function formatAgo(ms: number): string {
  if (ms < 60_000) return "меньше минуты назад";
  return `${formatSeconds(ms / 1000)} назад`;
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Identity of a check's config, so a cached result is reused only for the same check. */
export function checkKey(check: Check): string {
  return JSON.stringify(check);
}

/** A previous non-failed result that is still fresh enough for a check with `everySeconds`. */
export function reusable(check: Check, previous: CheckResult | undefined, now: number): CheckResult | undefined {
  // A failure is re-checked on the next run: a one-off glitch must not stay red for `everySeconds`.
  if (check.everySeconds === undefined || previous === undefined || previous.status === "fail") return undefined;
  return now - previous.checkedAt < check.everySeconds * 1000 ? previous : undefined;
}
