// bb-plugin-home-status — frontend entry: the "Дом" dashboard in the sidebar.
//
// A status strip on top, then compact tiles for services and addresses, and a
// device card (disk bars, uptime, load). Tiles show one or two words; the
// full technical reason is in the tooltip. The page asks the server for
// results not older than a minute, refreshes every minute while it is open
// and takes pushes from the server's background runs. The nav item gets a
// badge while something is red or yellow.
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
type Status = Result["status"];

const REFRESH_MS = 60_000;
const GB = 1e9;
const STATUS_LABEL: Record<Status, string> = { ok: "в порядке", warn: "внимание", fail: "не работает" };
const DOT_CLASS: Record<Status, string> = { ok: "bg-emerald-500", warn: "bg-amber-500", fail: "bg-red-500" };
const BAR_CLASS: Record<Status, string> = { ok: "bg-foreground/60", warn: "bg-amber-500", fail: "bg-red-500" };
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

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days} д ${hours} ч`;
  if (hours > 0) return `${hours} ч ${minutes} мин`;
  return `${minutes} мин`;
}

function formatGB(bytes: number): string {
  const gb = bytes / GB;
  return `${gb >= 100 ? Math.round(gb) : gb.toFixed(1)} ГБ`;
}

function Dot({ status, className }: { status: Status; className?: string }) {
  return (
    <span
      role="img"
      aria-label={STATUS_LABEL[status]}
      className={cn("inline-block size-2 shrink-0 rounded-full", DOT_CLASS[status], className)}
    />
  );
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

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function SectionCount({ results }: { results: Result[] }) {
  const bad = results.filter((r) => r.status !== "ok").length;
  return (
    <span className={cn("text-xs tabular-nums", bad > 0 ? "text-destructive" : "text-muted-foreground")}>
      {bad > 0 ? `${bad} из ${results.length} с проблемой` : `${results.length} из ${results.length}`}
    </span>
  );
}

function Tile({ result }: { result: Result }) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-lg border bg-card px-3 py-2",
        result.status === "fail" ? "border-red-500/50" : result.status === "warn" ? "border-amber-500/50" : "border-border",
      )}
      title={`${result.detail}\n${fullFormat.format(result.checkedAt)} · ${result.durationMs} мс`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Dot status={result.status} />
        <span className="truncate text-sm font-medium">{result.name}</span>
      </div>
      <div
        className={cn(
          "mt-0.5 truncate pl-4 text-xs",
          result.status === "fail" ? "text-red-500" : "text-muted-foreground",
        )}
      >
        {result.short}
      </div>
    </div>
  );
}

function TileGrid({ results }: { results: Result[] }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
      {results.map((result) => (
        <Tile key={result.index} result={result} />
      ))}
    </div>
  );
}

function DiskRow({ result }: { result: Result }) {
  const disk = result.disk;
  if (disk === undefined) return <Tile result={result} />;
  const used = Math.max(0, disk.totalBytes - disk.freeBytes);
  const percent = disk.totalBytes > 0 ? Math.round((used / disk.totalBytes) * 100) : 0;
  return (
    <div className="space-y-1.5" title={result.detail}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="flex min-w-0 items-center gap-2">
          <Dot status={result.status} />
          <span className="truncate font-medium">{result.name}</span>
        </span>
        <span className={cn("shrink-0 tabular-nums", result.status === "ok" ? "" : "text-red-500")}>
          {formatGB(disk.freeBytes)} свободно
        </span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-muted"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-label={`${result.name}: занято ${percent}%`}
      >
        <div className={cn("h-full rounded-full", BAR_CLASS[result.status])} style={{ width: `${percent}%` }} />
      </div>
      <div className="text-xs tabular-nums text-muted-foreground">
        занято {formatGB(used)} из {formatGB(disk.totalBytes)} · {percent}%
      </div>
    </div>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0" title={hint}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="truncate text-sm font-medium tabular-nums">{value}</div>
    </div>
  );
}

function DeviceCard({ snapshot, disks }: { snapshot: Snapshot; disks: Result[] }) {
  const { device } = snapshot;
  const [load1, load5, load15] = device.loadavg;
  return (
    <div className="space-y-4 rounded-lg border border-border bg-card p-4">
      {disks.map((result) => (
        <DiskRow key={result.index} result={result} />
      ))}
      <div className={cn("grid grid-cols-2 gap-3", disks.length > 0 && "border-t border-border pt-3")}>
        <Metric label="Работает без перезагрузки" value={formatUptime(device.uptimeSec)} />
        <Metric
          label="Нагрузка"
          value={`${load1?.toFixed(2) ?? "?"} · ${load5?.toFixed(2) ?? "?"} · ${load15?.toFixed(2) ?? "?"}`}
          hint={`Средняя нагрузка за 1, 5 и 15 минут; ядер: ${device.cpus}`}
        />
      </div>
    </div>
  );
}

function StatusStrip({ snapshot }: { snapshot: Snapshot }) {
  const now = useNow(10_000);
  const failing = snapshot.results.filter((r) => r.status === "fail");
  const warning = snapshot.results.filter((r) => r.status === "warn");
  const status: Status = failing.length > 0 ? "fail" : warning.length > 0 ? "warn" : "ok";
  const names = (list: Result[]) => list.map((r) => r.name).join(", ");
  const headline =
    failing.length > 0
      ? `Не работает: ${names(failing)}`
      : warning.length > 0
        ? `Внимание: ${names(warning)}`
        : "Всё работает";
  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-lg border px-4 py-3",
        status === "fail" ? "border-red-500/50" : status === "warn" ? "border-amber-500/50" : "border-border",
      )}
    >
      <Dot status={status} className="size-2.5" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{headline}</div>
        {failing.length > 0 && warning.length > 0 ? (
          <div className="truncate text-xs text-muted-foreground">Внимание: {names(warning)}</div>
        ) : null}
      </div>
      {snapshot.checkedAt === null ? null : (
        <span className="shrink-0 text-xs text-muted-foreground" title={fullFormat.format(snapshot.checkedAt)}>
          проверено {ago(snapshot.checkedAt, now)}
        </span>
      )}
    </div>
  );
}

function Dashboard({ snapshot }: { snapshot: Snapshot }) {
  const services = snapshot.results.filter((r) => r.type === "launchd" || r.type === "command");
  const addresses = snapshot.results.filter((r) => r.type === "http");
  const disks = snapshot.results.filter((r) => r.type === "disk");
  return (
    <>
      <StatusStrip snapshot={snapshot} />
      {services.length > 0 ? (
        <Section title="Службы" aside={<SectionCount results={services} />}>
          <TileGrid results={services} />
        </Section>
      ) : null}
      {addresses.length > 0 ? (
        <Section title="Адреса" aside={<SectionCount results={addresses} />}>
          <TileGrid results={addresses} />
        </Section>
      ) : null}
      <Section title="Устройство">
        <DeviceCard snapshot={snapshot} disks={disks} />
      </Section>
    </>
  );
}

function HomePage() {
  const { snapshot, error } = useSnapshot(55, REFRESH_MS);
  const navigate = useBbNavigate();
  const openSettings = () => navigate.experimental_toSettings();
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-5">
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
          <Dashboard snapshot={snapshot} />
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
    icon: "home-status/server",
    path: "home",
    component: HomePage,
    headerContent: CheckNowButton,
    experimental_useBadge: useHomeBadge,
  });
});
