// Adds "<project> · <last activity>" to each thread row's metadata line in
// bb's sidebar (Organize → Rows → Metadata must be on).
import { useEffect, useMemo, useState } from "react";
import { definePluginApp, experimental_useSidebarThreads } from "@get-bb/plugin-sdk/app";
import type {
  ExperimentalThreadRowMetadataDataInput,
  ExperimentalThreadRowMetadataProps,
} from "@get-bb/plugin-sdk/app";

type RowData = {
  projectNames: ReadonlyMap<string, string>;
  /** Shared clock so relative times ("5 минут назад") stay current. */
  now: number;
};

const TICK_MS = 30_000;

function useRowData(_input: ExperimentalThreadRowMetadataDataInput): RowData {
  const { projects } = experimental_useSidebarThreads();
  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return useMemo(() => ({ projectNames, now }), [projectNames, now]);
}

const relativeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const dayFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const yearFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const fullFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

function startOfDay(epochMs: number): number {
  const date = new Date(epochMs);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** "сейчас", "5 минут назад", "2 часа назад", "вчера", then "28 нояб.". */
function formatWhen(epochMs: number, now: number): string {
  const elapsed = Math.max(0, now - epochMs);
  if (elapsed < MINUTE_MS) return relativeFormat.format(0, "second");
  if (elapsed < HOUR_MS) return relativeFormat.format(-Math.floor(elapsed / MINUTE_MS), "minute");
  const today = startOfDay(now);
  if (epochMs >= today) return relativeFormat.format(-Math.floor(elapsed / HOUR_MS), "hour");
  if (epochMs >= startOfDay(today - 1)) return relativeFormat.format(-1, "day");
  const date = new Date(epochMs);
  return date.getFullYear() === new Date(now).getFullYear()
    ? dayFormat.format(date)
    : yearFormat.format(date);
}

function ProjectLabel({ thread, data }: ExperimentalThreadRowMetadataProps<RowData>) {
  const project = data.projectNames.get(thread.projectId) ?? thread.projectId;
  return (
    <span
      className="flex min-w-0 items-center gap-1.5 text-[11px] leading-4 text-muted-foreground"
      title={`${project} · ${fullFormat.format(new Date(thread.updatedAt))}`}
    >
      <span className="truncate rounded bg-muted px-1.5 font-medium">{project}</span>
      <span className="shrink-0 tabular-nums">{formatWhen(thread.updatedAt, data.now)}</span>
    </span>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadRowMetadata<RowData>({
    id: "project-label",
    order: 0,
    useData: useRowData,
    component: ProjectLabel,
  });
});
