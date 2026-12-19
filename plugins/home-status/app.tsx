// bb-plugin-home-status — frontend entry: the "Дом" page in the sidebar.
//
// One row per check: status dot, name, a short "why", time of the check.
// The page asks the server for results not older than a minute, refreshes
// every minute while it is open and takes pushes from the server's
// background runs. The nav item gets a badge while something is red/yellow.
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  definePluginApp,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalBadge,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract, Snapshot } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

type Result = Snapshot["results"][number];

const REFRESH_MS = 60_000;
const DOT: Record<Result["status"], string> = { ok: "🟢", warn: "🟡", fail: "🔴" };
const STATUS_LABEL: Record<Result["status"], string> = { ok: "в порядке", warn: "внимание", fail: "не работает" };
const timeFormat = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const fullFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "medium" });

function isSnapshot(value: unknown): value is Snapshot {
  return typeof value === "object" && value !== null && Array.isArray((value as Snapshot).results);
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Latest snapshot: fetched on mount (and every `refreshMs`), updated by server pushes. */
function useSnapshot(maxAgeSec: number | undefined, refreshMs: number | null) {
  const rpc = useRpc<typeof rpcContract>();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    rpc.call("snapshot", maxAgeSec === undefined ? {} : { maxAgeSec }).then(
      (next) => {
        setSnapshot(next);
        setError(null);
      },
      (cause) => setError(errorText(cause)),
    );
  }, [rpc, maxAgeSec]);
  useEffect(() => {
    load();
    if (refreshMs === null) return;
    const timer = setInterval(load, refreshMs);
    return () => clearInterval(timer);
  }, [load, refreshMs]);
  useRealtime("updated", (payload) => {
    if (isSnapshot(payload)) setSnapshot(payload);
  });
  return { snapshot, error };
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function ago(epochMs: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - epochMs) / 1000));
  if (seconds < 60) return `${seconds} с назад`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} мин назад`;
  return `${Math.round(minutes / 60)} ч назад`;
}

function Notice({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "error" }) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "rounded-lg border px-4 py-3 text-sm",
        tone === "error"
          ? "border-destructive/40 text-destructive"
          : "border-dashed border-border text-center text-muted-foreground",
      )}
    >
      {children}
    </div>
  );
}

function ResultRow({ result }: { result: Result }) {
  return (
    <li className="flex items-start gap-3 px-3 py-2">
      <span className="text-xs leading-5" role="img" aria-label={STATUS_LABEL[result.status]}>
        {DOT[result.status]}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="truncate text-sm font-medium">{result.name}</span>
          <span className="shrink-0 text-[11px] text-muted-foreground">{result.type}</span>
        </div>
        <div
          className={cn(
            "truncate font-mono text-xs",
            result.status === "fail" ? "text-destructive" : "text-muted-foreground",
          )}
          title={result.detail}
        >
          {result.detail}
        </div>
      </div>
      <time
        className="shrink-0 text-xs leading-5 tabular-nums text-muted-foreground"
        dateTime={new Date(result.checkedAt).toISOString()}
        title={`${fullFormat.format(result.checkedAt)} · ${result.durationMs} мс`}
      >
        {timeFormat.format(result.checkedAt)}
      </time>
    </li>
  );
}

function Summary({ snapshot }: { snapshot: Snapshot }) {
  const now = useNow(10_000);
  const count = (status: Result["status"]) => snapshot.results.filter((r) => r.status === status).length;
  const fail = count("fail");
  const warn = count("warn");
  const headline =
    fail > 0 ? `${DOT.fail} не работает: ${fail}` : warn > 0 ? `${DOT.warn} внимание: ${warn}` : `${DOT.ok} всё работает`;
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="font-medium">
        {headline}
        {fail > 0 && warn > 0 ? <span className="text-muted-foreground"> · внимание: {warn}</span> : null}
      </span>
      {snapshot.checkedAt === null ? null : (
        <span className="text-xs text-muted-foreground" title={fullFormat.format(snapshot.checkedAt)}>
          проверено {ago(snapshot.checkedAt, now)}
        </span>
      )}
    </div>
  );
}

function HomePage() {
  const { snapshot, error } = useSnapshot(55, REFRESH_MS);
  const navigate = useBbNavigate();
  const openSettings = () => navigate.experimental_toSettings();
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl space-y-3 p-4 md:p-5">
        {error === null ? null : <Notice tone="error">Не удалось получить статусы: {error}</Notice>}
        {snapshot === null ? (
          error === null ? <Notice>Проверяю…</Notice> : null
        ) : snapshot.configError !== null ? (
          <Notice tone="error">
            Ошибка в настройках проверок: {snapshot.configError}.{" "}
            <button type="button" className="underline" onClick={openSettings}>
              Открыть настройки
            </button>
          </Notice>
        ) : snapshot.results.length === 0 ? (
          <Notice>
            Проверок нет. Добавьте их JSON-списком в{" "}
            <button type="button" className="underline" onClick={openSettings}>
              настройках плагина
            </button>
            .
          </Notice>
        ) : (
          <>
            <Summary snapshot={snapshot} />
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
              {snapshot.results.map((result) => (
                <ResultRow key={result.index} result={result} />
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

function CheckNowButton() {
  const rpc = useRpc<typeof rpcContract>();
  const [pending, setPending] = useState(false);
  const run = () => {
    if (pending) return;
    setPending(true);
    // The fresh results reach the page through the server's realtime push.
    rpc
      .call("runNow")
      .catch(() => undefined)
      .finally(() => setPending(false));
  };
  return (
    <Button variant="outline" size="sm" onClick={run} disabled={pending}>
      <Icon name="ArrowReloadHorizontal" className={cn("size-3.5", pending && "animate-spin")} />
      Проверить сейчас
    </Button>
  );
}

function useHomeBadge(): ExperimentalBadge | null {
  const { snapshot } = useSnapshot(undefined, null);
  if (snapshot === null) return null;
  const fail = snapshot.results.filter((r) => r.status === "fail").length;
  if (fail > 0) return { count: fail, tone: "critical", label: `не работает: ${fail}` };
  const warn = snapshot.results.filter((r) => r.status === "warn").length;
  if (warn > 0) return { count: warn, tone: "warning", label: `требует внимания: ${warn}` };
  if (snapshot.configError !== null) return { text: "!", tone: "warning", label: "ошибка в настройках" };
  return null;
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "home",
    title: "Дом",
    icon: "Home",
    path: "home",
    component: HomePage,
    headerContent: CheckNowButton,
    experimental_useBadge: useHomeBadge,
  });
});
