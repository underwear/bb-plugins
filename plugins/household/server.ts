// bb-plugin-household — backend entry.
//
// A small control panel for Household (the bot service). Reads its state with
// the `house` CLI over SSH (or locally) and offers three actions per bot:
// restart, enable, disable. Nothing else is changed: config, keys, secrets,
// allowlists and instructions stay in Household's own admin.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { BIN_PATTERN, runHouse, SSH_TARGET_PATTERN, type HouseTarget } from "./house.ts";
import {
  countDrafts,
  isName,
  NAME_PATTERN,
  parseBotShow,
  parseMetrics,
  parseProblems,
  parseStatus,
  parseWorkspaceShow,
  type BatchItem,
} from "./parse.ts";

const name = z.string().regex(NAME_PATTERN);

const botSchema = z.object({
  name: z.string(),
  title: z.string(),
  state: z.string(),
  harness: z.string(),
  model: z.string(),
  allocation: z.string(),
  /** "CPU 0.2%  RAM 0.12 GiB  disk …" from `bot show`, while it runs. */
  now: z.string().nullable(),
  metrics: z.object({
    cpuPercent: z.number().nullable(),
    vcpus: z.number().nullable(),
    ramUsedGiB: z.number().nullable(),
    ramAllocGiB: z.number().nullable(),
    diskUsedGiB: z.number().nullable(),
    diskTotalGiB: z.number().nullable(),
  }),
});

const workspaceSchema = z.object({
  name: z.string(),
  bots: z.array(botSchema),
  channels: z.array(z.object({ name: z.string(), kind: z.string(), bots: z.array(z.string()) })),
  owners: z.number(),
  allowCount: z.number(),
  extra: z.array(z.string()),
  drafts: z.number(),
});

const overviewSchema = z.object({
  fetchedAt: z.number(),
  error: z.string().nullable(),
  version: z.string().nullable(),
  daemon: z.string().nullable(),
  workspaces: z.array(workspaceSchema),
  problems: z.array(
    z.object({ at: z.string(), kind: z.string(), subject: z.string(), level: z.string(), text: z.string() }),
  ),
});
export type Overview = z.infer<typeof overviewSchema>;

export const rpcContract = defineRpcContract({
  overview: {
    input: z.object({ force: z.boolean().optional() }).strict(),
    output: overviewSchema,
  },
  botView: {
    input: z.object({ workspace: name, bot: name, view: z.enum(["screen", "logs"]) }).strict(),
    output: z.object({ output: z.string() }),
  },
  botAction: {
    input: z
      .object({
        workspace: name,
        bot: name,
        action: z.enum(["restart", "enable", "disable"]),
        now: z.boolean().optional(),
      })
      .strict(),
    output: z.object({ ok: z.boolean(), output: z.string() }),
  },
});

/** Realtime channel; the payload is a fresh Overview. */
export const OVERVIEW_CHANNEL = "overview";

const READ_TIMEOUT_MS = 30_000;
const ACTION_TIMEOUT_MS = 180_000;
const CACHE_MS = 10_000;

function tail(text: string, max: number): string {
  return text.length > max ? `…${text.slice(-max)}` : text;
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    sshTarget: {
      type: "string",
      label: "SSH target (user@host of the Household account; empty = run house locally)",
      experimental_schema: z
        .string()
        .refine((v) => v === "" || SSH_TARGET_PATTERN.test(v), "user@host, letters, digits, '.', '_', '-'"),
      default: "",
    },
    houseBin: {
      type: "string",
      label: "Path of the house binary on that side",
      experimental_schema: z.string().regex(BIN_PATTERN, "a plain path: letters, digits, '.', '_', '-', '/'"),
      default: "house",
    },
  });

  async function target(): Promise<HouseTarget> {
    const { sshTarget, houseBin } = await settings.get();
    return { sshTarget, houseBin };
  }

  let cached: Overview | null = null;
  let inflight: Promise<Overview> | null = null;

  async function loadOverview(): Promise<Overview> {
    const t = await target();
    const empty: Overview = {
      fetchedAt: Date.now(),
      error: null,
      version: null,
      daemon: null,
      workspaces: [],
      problems: [],
    };
    try {
      const first = await runHouse(
        t,
        [
          { id: "version", args: ["--version"] },
          { id: "status", args: ["status"] },
          { id: "problems", args: ["logs", "--problems", "-n", "20"] },
        ],
        READ_TIMEOUT_MS,
      );
      const statusOut = first.get("status");
      if (!statusOut || statusOut.exitCode === null) throw new Error("no answer from `house status`");
      const status = parseStatus(statusOut.output);
      if (status.daemon === null && status.workspaces.length === 0) {
        throw new Error(statusOut.output.trim().split("\n").at(-1) || "`house status` printed nothing");
      }
      const liveState = new Map(status.bots.map((b) => [`${b.workspace}/${b.bot}`, b.state]));

      const second: BatchItem[] = [];
      status.workspaces.forEach((ws, i) => {
        second.push({ id: `ws${i}`, args: ["workspace", "show", ws] });
        second.push({ id: `cd${i}`, args: ["capability", "drafts", ws] });
        second.push({ id: `sd${i}`, args: ["scout", "drafts", ws] });
      });
      status.bots.forEach((b, i) => {
        if (b.state === "running") second.push({ id: `bot${i}`, args: ["bot", "show", b.workspace, b.bot] });
      });
      const rest = await runHouse(t, second, READ_TIMEOUT_MS);

      const nowByBot = new Map<string, string>();
      status.bots.forEach((b, i) => {
        const out = rest.get(`bot${i}`);
        const now = out ? parseBotShow(out.output).now : undefined;
        if (now) nowByBot.set(`${b.workspace}/${b.bot}`, now);
      });

      const workspaces = status.workspaces.map((ws, i) => {
        const info = parseWorkspaceShow(ws, rest.get(`ws${i}`)?.output ?? "");
        const drafts =
          countDrafts(rest.get(`cd${i}`)?.output ?? "") + countDrafts(rest.get(`sd${i}`)?.output ?? "");
        return {
          ...info,
          drafts,
          bots: info.bots.map((bot) => {
            const key = `${ws}/${bot.name}`;
            const now = nowByBot.get(key) ?? null;
            return { ...bot, state: liveState.get(key) ?? bot.state, now, metrics: parseMetrics(now, bot.allocation) };
          }),
        };
      });

      return {
        ...empty,
        version: first.get("version")?.output.trim().split("\n")[0] ?? null,
        daemon: status.daemon,
        workspaces,
        problems: parseProblems(first.get("problems")?.output ?? "").reverse(),
      };
    } catch (error) {
      return { ...empty, error: error instanceof Error ? error.message : String(error) };
    }
  }

  function overview(force: boolean): Promise<Overview> {
    if (!force && cached && Date.now() - cached.fetchedAt < CACHE_MS) return Promise.resolve(cached);
    inflight ??= loadOverview()
      .then((next) => {
        cached = next;
        bb.realtime.publish(OVERVIEW_CHANNEL, next);
        return next;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  /** Only bots Household itself listed can be acted on. */
  async function assertKnownBot(workspace: string, bot: string): Promise<void> {
    if (!isName(workspace) || !isName(bot)) throw new Error("invalid name");
    let current = await overview(false);
    const known = (o: Overview) =>
      o.workspaces.some((ws) => ws.name === workspace && ws.bots.some((b) => b.name === bot));
    if (!known(current)) current = await overview(true);
    if (!known(current)) throw new Error(`no bot ${workspace}/${bot} in household`);
  }

  bb.rpc.register(rpcContract, {
    overview: ({ force }) => overview(force === true),

    async botView({ workspace, bot, view }) {
      await assertKnownBot(workspace, bot);
      const args = view === "screen" ? ["bot", "screen", workspace, bot] : ["bot", "logs", workspace, bot, "-n", "80"];
      const out = (await runHouse(await target(), [{ id: "view", args }], READ_TIMEOUT_MS)).get("view");
      return { output: tail(out?.output ?? "", 64 * 1024) };
    },

    async botAction({ workspace, bot, action, now }) {
      await assertKnownBot(workspace, bot);
      const args = ["bot", action, workspace, bot];
      if (now === true && action !== "enable") args.push("--now");
      bb.log.info(`house ${args.join(" ")}`);
      const out = (await runHouse(await target(), [{ id: "action", args }], ACTION_TIMEOUT_MS)).get("action");
      const ok = out?.exitCode === 0;
      if (!ok) bb.log.warn(`house ${args.join(" ")} failed: ${tail(out?.output ?? "no output", 500)}`);
      cached = null;
      // Fresh state reaches every open page through OVERVIEW_CHANNEL.
      void overview(true);
      return { ok, output: tail(out?.output.trim() ?? "", 4000) };
    },
  });
}
