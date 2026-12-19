// bb-plugin-household — frontend entry: the Household panel in the sidebar.
//
// One card per workspace with its bots (state, model, load now) and three
// actions per bot: restart, enable/disable, plus read-only views of its
// terminal screen and logs. Below, the latest problems from Household's log.
// Refreshes every 30 seconds while open and after every action.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  definePluginApp,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalBadge,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { Overview, rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

type Workspace = Overview["workspaces"][number];
type Bot = Workspace["bots"][number];
type Problem = Overview["problems"][number];

const REFRESH_MS = 30_000;

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function botHealth(state: string): "ok" | "off" | "bad" {
  if (state === "running") return "ok";
  if (state === "disabled") return "off";
  return "bad";
}

const STATE_LABEL: Record<string, string> = { running: "работает", disabled: "выключен" };

/** The overview, kept fresh by polling and by the server's realtime pushes. */
function useOverview(refreshMs: number | null) {
  const rpc = useRpc<typeof rpcContract>();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    (force = false) => {
      rpc.call("overview", force ? { force: true } : {}).then(
        (next) => {
          setOverview(next);
          setError(null);
        },
        (cause) => setError(errorText(cause)),
      );
    },
    [rpc],
  );
  useEffect(() => {
    load();
    if (refreshMs === null) return;
    const timer = setInterval(() => load(), refreshMs);
    return () => clearInterval(timer);
  }, [load, refreshMs]);
  useRealtime("overview", (payload) => {
    if (typeof payload === "object" && payload !== null && Array.isArray((payload as Overview).workspaces)) {
      setOverview(payload as Overview);
      setError(null);
    }
  });
  return { overview, error, reload: load };
}

function Dot({ health, className }: { health: "ok" | "off" | "bad"; className?: string }) {
  return (
    <span
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        health === "ok" ? "bg-emerald-500" : health === "bad" ? "bg-red-500" : "bg-muted-foreground/40",
        className,
      )}
    />
  );
}

const LABEL_CLASS = {
  ok: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  off: "bg-muted text-muted-foreground",
  bad: "bg-red-500/15 text-red-600 dark:text-red-400",
} as const;

/** The bot's state as a small colored pill. */
function StateLabel({ state }: { state: string }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4",
        LABEL_CLASS[botHealth(state)],
      )}
    >
      {STATE_LABEL[state] ?? state}
    </span>
  );
}

function Notice({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "error" }) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "rounded-lg border px-4 py-3 text-sm",
        tone === "error"
          ? "border-red-500/40 text-red-500"
          : "border-dashed border-border text-center text-muted-foreground",
      )}
    >
      {children}
    </div>
  );
}

/** A button that asks "точно?" on the first click and acts on the second (within 4 s). */
function ConfirmButton({
  label,
  confirmLabel,
  busy,
  onConfirm,
  destructive,
}: {
  label: string;
  confirmLabel: string;
  busy: boolean;
  onConfirm: () => void;
  destructive?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return (
    <Button
      variant={armed ? (destructive ? "destructive" : "default") : "ghost"}
      size="sm"
      className="h-7 px-2 text-xs"
      disabled={busy}
      onClick={() => {
        if (armed) {
          setArmed(false);
          if (timer.current) clearTimeout(timer.current);
          onConfirm();
          return;
        }
        setArmed(true);
        timer.current = setTimeout(() => setArmed(false), 4000);
      }}
    >
      {armed ? confirmLabel : label}
    </Button>
  );
}

type View = "screen" | "logs";

function BotRow({ workspace, bot }: { workspace: string; bot: Bot }) {
  const rpc = useRpc<typeof rpcContract>();
  const [busy, setBusy] = useState<string | null>(null);
  const [view, setView] = useState<{ kind: View; text: string | null } | null>(null);
  const health = botHealth(bot.state);
  const label = `${bot.title || bot.name}`;
  // Only terminal (tmux) harnesses have a screen; app-server ones answer "no terminal screen".
  const hasScreen = /tmux/.test(bot.harness);

  const act = (action: "restart" | "enable" | "disable", now = false) => {
    setBusy(action);
    const verb = { restart: "перезапуск", enable: "включение", disable: "выключение" }[action];
    rpc
      .call("botAction", { workspace, bot: bot.name, action, now })
      .then(
        (result) => {
          if (result.ok) toast.success(`${label}: ${verb} — готово`);
          else toast.error(`${label}: ${verb} не удался`, { description: result.output.slice(-300) });
        },
        (cause) => toast.error(`${label}: ${verb} не удался`, { description: errorText(cause) }),
      )
      .finally(() => setBusy(null));
  };

  const show = (kind: View) => {
    if (view?.kind === kind) {
      setView(null);
      return;
    }
    setView({ kind, text: null });
    rpc.call("botView", { workspace, bot: bot.name, view: kind }).then(
      (result) => setView({ kind, text: result.output.trimEnd() || "(пусто)" }),
      (cause) => setView({ kind, text: `Ошибка: ${errorText(cause)}` }),
    );
  };

  return (
    <li
      className={cn(
        "rounded-md border bg-background px-3 pb-1.5 pt-2",
        health === "bad" ? "border-red-500/50" : "border-border",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 truncate text-sm font-medium">{label}</span>
        <StateLabel state={bot.state} />
      </div>
      <div className="truncate text-xs text-muted-foreground" title={`${bot.harness} · ${bot.allocation}`}>
        {bot.model}
      </div>
      {bot.now ? (
        <div className="break-words text-xs tabular-nums text-muted-foreground sm:truncate">{formatNow(bot.now)}</div>
      ) : null}
      <div className="-ml-2 mt-1 flex flex-wrap items-center gap-0.5">
        {busy ? (
          <span className="px-2 text-xs text-muted-foreground">
            {busy === "restart" ? "перезапуск…" : busy === "enable" ? "включаю…" : "выключаю…"}
          </span>
        ) : (
          <>
            {hasScreen ? (
              <Button
                variant={view?.kind === "screen" ? "secondary" : "ghost"}
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => show("screen")}
                disabled={health !== "ok"}
              >
                Экран
              </Button>
            ) : null}
            <Button
              variant={view?.kind === "logs" ? "secondary" : "ghost"}
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => show("logs")}
            >
              Логи
            </Button>
            {health === "off" ? (
              <ConfirmButton label="Включить" confirmLabel="Включить?" busy={false} onConfirm={() => act("enable")} />
            ) : (
              <>
                <ConfirmButton
                  label="Перезапуск"
                  confirmLabel="Перезапустить?"
                  busy={false}
                  onConfirm={() => act("restart")}
                />
                <ConfirmButton
                  label="Выкл"
                  confirmLabel="Выключить?"
                  busy={false}
                  destructive
                  onConfirm={() => act("disable")}
                />
              </>
            )}
          </>
        )}
      </div>
      {view ? (
        <div className="mb-1 mt-1">
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted px-3 py-2 font-mono text-[11px] leading-4">
            {view.text ?? "Загружаю…"}
          </pre>
          {health === "ok" ? (
            <div className="mt-1 text-right">
              <ConfirmButton
                label="Перезапустить сразу (--now)"
                confirmLabel="Без сохранения работы — точно?"
                busy={busy !== null}
                destructive
                onConfirm={() => act("restart", true)}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** "CPU 0.1%  RAM 0.19 GiB  disk 1.35 GiB of 3.87 GiB" → "CPU 0.1% · RAM 0.19 GiB · disk 1.35/3.87 GiB". */
function formatNow(now: string): string {
  return now.replace(/disk (\S+) GiB of (\S+) GiB/, "disk $1/$2 GiB").replace(/\s{2,}/g, " · ");
}

function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} ${one}`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} ${few}`;
  return `${n} ${many}`;
}

function WorkspaceCard({ workspace }: { workspace: Workspace }) {
  const bad = workspace.bots.filter((b) => botHealth(b.state) === "bad").length;
  const meta = [
    plural(workspace.channels.length, "канал", "канала", "каналов"),
    `${workspace.allowCount} в белом списке`,
  ];
  return (
    <section
      className={cn("min-w-0 rounded-lg border bg-card p-3", bad > 0 ? "border-red-500/50" : "border-border")}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="min-w-0 truncate text-sm font-semibold">{workspace.name}</h2>
        <span className="text-xs text-muted-foreground" title={workspace.channels.map((c) => `${c.name} (${c.kind})`).join("\n")}>
          {meta.join(" · ")}
        </span>
      </div>
      {workspace.drafts > 0 ? (
        <div className="mt-1 text-xs text-amber-600 dark:text-amber-400">
          Ждут ревью в админке: {workspace.drafts}
        </div>
      ) : null}
      {workspace.extra.map((line) => (
        <div key={line} className="mt-1 truncate text-xs text-amber-600 dark:text-amber-400" title={line}>
          {line}
        </div>
      ))}
      {workspace.bots.length === 0 ? (
        <div className="py-2 text-xs text-muted-foreground">Ботов нет</div>
      ) : (
        <ul className="mt-2 space-y-2 pb-1">
          {workspace.bots.map((bot) => (
            <BotRow key={bot.name} workspace={workspace.name} bot={bot} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ProblemsList({ problems }: { problems: Problem[] }) {
  if (problems.length === 0) return <Notice>Проблем в логе нет</Notice>;
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
      {problems.map((p, i) => (
        <li
          key={`${p.at}-${i}`}
          className="flex flex-col gap-0.5 px-3 py-1.5 text-xs sm:flex-row sm:items-baseline sm:gap-3"
          title={p.text}
        >
          <div className="flex min-w-0 shrink-0 items-baseline gap-2 sm:gap-3">
            <span className="shrink-0 tabular-nums text-muted-foreground">{p.at.slice(5, 16)}</span>
            <span
              className={cn(
                "shrink-0 font-medium sm:w-12",
                p.level === "ERROR" || p.level === "FATAL" ? "text-red-500" : "text-amber-600 dark:text-amber-400",
              )}
            >
              {p.level}
            </span>
            <span className="min-w-0 truncate text-muted-foreground sm:w-36 sm:shrink-0">
              {p.subject === "-" ? p.kind : p.subject}
            </span>
          </div>
          <span className="line-clamp-2 min-w-0 flex-1 break-words sm:truncate">{p.text}</span>
        </li>
      ))}
    </ul>
  );
}

function Summary({ overview }: { overview: Overview }) {
  const bots = overview.workspaces.flatMap((w) => w.bots);
  const running = bots.filter((b) => botHealth(b.state) === "ok").length;
  const off = bots.filter((b) => botHealth(b.state) === "off").length;
  const bad = bots.filter((b) => botHealth(b.state) === "bad");
  const daemonOk = overview.daemon === "running";
  const health = !daemonOk || bad.length > 0 ? "bad" : "ok";
  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-lg border px-4 py-3",
        health === "bad" ? "border-red-500/50" : "border-border",
      )}
    >
      <Dot health={health} className="size-2.5" />
      <div className="min-w-0 flex-1 text-sm">
        <span className="font-medium">
          {daemonOk
            ? bad.length > 0
              ? `Не работают: ${bad.map((b) => b.title || b.name).join(", ")}`
              : "Демон работает"
            : `Демон: ${overview.daemon ?? "нет ответа"}`}
        </span>
        <span className="text-muted-foreground">
          {" "}
          · ботов работает {running} из {bots.length}
          {off > 0 ? `, выключено ${off}` : ""}
        </span>
      </div>
      {overview.version ? (
        <span className="shrink-0 text-xs text-muted-foreground">{overview.version.replace(/^household\s+/i, "v")}</span>
      ) : null}
    </div>
  );
}

function HouseholdPage() {
  const { overview, error } = useOverview(REFRESH_MS);
  const navigate = useBbNavigate();
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-5">
        {error !== null ? <Notice tone="error">Панель не получила данные: {error}</Notice> : null}
        {overview === null ? (
          error === null ? <Notice>Спрашиваю household…</Notice> : null
        ) : overview.error !== null ? (
          <Notice tone="error">
            Household не ответил: {overview.error}.{" "}
            <button type="button" className="underline" onClick={() => navigate.experimental_toSettings()}>
              Настройки плагина
            </button>
          </Notice>
        ) : (
          <>
            <Summary overview={overview} />
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {overview.workspaces.map((workspace) => (
                <WorkspaceCard key={workspace.name} workspace={workspace} />
              ))}
            </div>
            <section className="space-y-2">
              <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Последние проблемы</h2>
              <ProblemsList problems={overview.problems} />
            </section>
          </>
        )}
      </div>
    </div>
  );
}

function RefreshButton() {
  const rpc = useRpc<typeof rpcContract>();
  const [pending, setPending] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() => {
        setPending(true);
        // The fresh overview reaches the page through the server's realtime push.
        rpc
          .call("overview", { force: true })
          .catch(() => undefined)
          .finally(() => setPending(false));
      }}
    >
      <Icon name="ArrowReloadHorizontal" className={cn("size-3.5", pending && "animate-spin")} />
      Обновить
    </Button>
  );
}

function useHouseholdBadge(): ExperimentalBadge | null {
  const { overview } = useOverview(60_000);
  if (overview === null) return null;
  if (overview.error !== null || (overview.daemon !== null && overview.daemon !== "running")) {
    return { text: "!", tone: "critical", label: "household не отвечает" };
  }
  const bad = overview.workspaces.flatMap((w) => w.bots).filter((b) => botHealth(b.state) === "bad").length;
  if (bad > 0) return { count: bad, tone: "critical", label: `ботов не работает: ${bad}` };
  const drafts = overview.workspaces.reduce((sum, w) => sum + w.drafts, 0);
  if (drafts > 0) return { count: drafts, tone: "neutral", label: `ждут ревью: ${drafts}` };
  return null;
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "household",
    title: "Household",
    icon: "Bot",
    path: "household",
    component: HouseholdPage,
    headerContent: RefreshButton,
    experimental_useBadge: useHouseholdBadge,
  });
});
