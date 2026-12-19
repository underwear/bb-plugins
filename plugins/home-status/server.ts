// bb-plugin-home-status — backend entry.
//
// Runs the checks from the plugin settings on the bb server machine (read-only:
// launchctl print, HTTP requests, configured commands, statfs), keeps the last
// results in memory and serves them to the Home page over RPC. A background
// loop re-checks every `intervalSeconds`; every run is pushed to open pages
// over realtime. Nothing here restarts or repairs anything.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { checkKey, parseChecksConfig, worst, type CheckResult, type RunsHistory } from "./checks.ts";
import { deviceInfo, runChecks } from "./probes.ts";

const resultSchema = z.object({
  index: z.number(),
  name: z.string(),
  type: z.enum(["launchd", "http", "command", "disk"]),
  status: z.enum(["ok", "warn", "fail"]),
  short: z.string(),
  detail: z.string(),
  disk: z
    .object({ freeBytes: z.number(), totalBytes: z.number(), warnBelowGB: z.number(), critBelowGB: z.number() })
    .optional(),
  checkedAt: z.number(),
  durationMs: z.number(),
});

const snapshotSchema = z.object({
  results: z.array(resultSchema),
  /** When the last full run finished; null before the first one. */
  checkedAt: z.number().nullable(),
  running: z.boolean(),
  configError: z.string().nullable(),
  /** The bb server machine itself. */
  device: z.object({ uptimeSec: z.number(), loadavg: z.array(z.number()), cpus: z.number() }),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const rpcContract = defineRpcContract({
  /** Last results; runs the checks first when they are older than `maxAgeSec`. */
  snapshot: {
    input: z.object({ maxAgeSec: z.number().min(0).max(86_400).optional() }).strict(),
    output: snapshotSchema,
  },
  /** Run every check now and return the fresh results. */
  runNow: {
    input: z.null(),
    output: snapshotSchema,
  },
});

/** Realtime channel; the payload is a Snapshot. */
export const UPDATED_CHANNEL = "updated";

const HISTORY_KEY = "launchd-history";

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    checks: {
      type: "string",
      label: "Checks (JSON array)",
      experimental_multiline: true,
      experimental_schema: z.string().superRefine((value, ctx) => {
        const parsed = parseChecksConfig(value);
        if ("error" in parsed) ctx.addIssue({ code: "custom", message: parsed.error });
      }),
      default: "[]",
    },
    intervalSeconds: {
      type: "number",
      label: "Background check interval, seconds (0 = only while the Home page is open)",
      experimental_schema: z.number().int().min(0).max(3600),
      default: 60,
    },
  });

  const history = new Map<string, RunsHistory>(
    Object.entries((await bb.storage.kv.get<Record<string, RunsHistory>>(HISTORY_KEY)) ?? {}),
  );

  let results: CheckResult[] = [];
  /** checkKey() of the check behind each current result. */
  let resultKeys = new Map<CheckResult, string>();
  let checkedAt: number | null = null;
  let configError: string | null = null;
  let inflight: Promise<void> | null = null;
  let disposed = false;

  const snapshot = (): Snapshot => ({ results, checkedAt, running: inflight !== null, configError, device: deviceInfo() });

  function runAll(): Promise<void> {
    inflight ??= (async () => {
      try {
        const parsed = parseChecksConfig((await settings.get()).checks);
        if ("error" in parsed) {
          configError = parsed.error;
          results = [];
        } else {
          configError = null;
          const previous = new Map(results.map((r) => [resultKeys.get(r) ?? "", r]));
          results = await runChecks(parsed.checks, history, Date.now, previous);
          resultKeys = new Map(results.map((r, i) => [r, checkKey(parsed.checks[i]!)]));
        }
        checkedAt = Date.now();
        await bb.storage.kv.set(HISTORY_KEY, Object.fromEntries(history));
      } catch (error) {
        bb.log.error(`check run failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        inflight = null;
      }
      if (!disposed) bb.realtime.publish(UPDATED_CHANNEL, snapshot());
    })();
    return inflight;
  }

  /** A run that starts after this call: waits out one already in flight (it may predate a settings change). */
  async function runFresh(): Promise<void> {
    if (inflight) await inflight;
    await runAll();
  }

  bb.rpc.register(rpcContract, {
    async snapshot({ maxAgeSec }) {
      const age = checkedAt === null ? Infinity : (Date.now() - checkedAt) / 1000;
      if (age > (maxAgeSec ?? Infinity) || checkedAt === null) await runAll();
      return snapshot();
    },
    async runNow() {
      await runFresh();
      return snapshot();
    },
  });

  settings.onChange(() => {
    void runAll();
  });

  bb.background.service("poller", {
    async start(signal) {
      while (!signal.aborted) {
        const { intervalSeconds } = await settings.get();
        const stale = checkedAt === null || Date.now() - checkedAt >= intervalSeconds * 1000 - 1000;
        if (intervalSeconds > 0 && stale) await runAll();
        await sleep(Math.max(intervalSeconds || 60, 10) * 1000, signal);
      }
    },
  });

  const DOT = { ok: "🟢", warn: "🟡", fail: "🔴" } as const;
  bb.cli.register({
    name: "home-status",
    summary: "Show the Home Status checks: launchd services, HTTP endpoints, commands, disk space",
    commands: [
      {
        name: "show",
        summary: "Print the latest results (re-checks when older than a minute)",
        usage: "bb home-status [show] [--now] [--json]",
      },
    ],
    async run(argv) {
      const json = argv.includes("--json");
      const rest = argv.filter((arg) => arg !== "--json" && arg !== "--now" && arg !== "show");
      if (rest.length > 0) return { exitCode: 1, stderr: "Usage: bb home-status [show] [--now] [--json]" };
      if (argv.includes("--now")) await runFresh();
      else if (checkedAt === null || Date.now() - checkedAt > 60_000) await runAll();
      const current = snapshot();
      if (json) return { exitCode: 0, stdout: JSON.stringify(current) };
      if (current.configError) return { exitCode: 1, stderr: `Config error: ${current.configError}` };
      if (current.results.length === 0) {
        return { exitCode: 0, stdout: "No checks configured (bb plugin config home-status set checks '<json>')." };
      }
      const lines = current.results.map((r) => `${DOT[r.status]} ${r.name} [${r.type}] — ${r.detail.replace(/\n/g, "; ")}`);
      lines.push(`overall: ${worst(current.results.map((r) => r.status))}`);
      return { exitCode: 0, stdout: lines.join("\n") };
    },
  });

  bb.onDispose(() => {
    disposed = true;
  });
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}
