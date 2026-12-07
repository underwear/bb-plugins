// bb-plugin-project-picker — frontend entry.
//
// Puts a grid of recent-project cards above the new-thread composer and keeps
// the composer locked until the user picks one. The pick goes through the
// composer's own project selector (`setSelection`), so bb still owns how the
// thread is created.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  definePluginApp,
  experimental_useSidebarThreads,
  useComposer,
  type PluginSidebarProject,
} from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/utils";

const COLLAPSED_CARD_COUNT = 6;

// bb pre-selects the last used project, so the composer's selection cannot
// tell us whether the user chose it. The choice lives here instead, outside
// React, because picking a project changes the composer's scope and remounts
// the banner. It resets when a thread is created from the composer.
let pickConfirmed = false;
const pickListeners = new Set<() => void>();

function setPickConfirmed(next: boolean) {
  if (pickConfirmed === next) return;
  pickConfirmed = next;
  for (const listener of pickListeners) listener();
}

function usePickConfirmed() {
  return useSyncExternalStore(
    (listener) => {
      pickListeners.add(listener);
      return () => pickListeners.delete(listener);
    },
    () => pickConfirmed,
  );
}

interface ProjectCard {
  project: PluginSidebarProject;
  lastActivityAt: number | null;
  threadCount: number;
}

function useRecentProjects() {
  const { status, threads, projects } = experimental_useSidebarThreads();
  return useMemo(() => {
    const stats = new Map<string, { lastActivityAt: number; threadCount: number }>();
    for (const thread of threads) {
      if (thread.isHidden || thread.isArchived) continue;
      const current = stats.get(thread.projectId);
      stats.set(thread.projectId, {
        lastActivityAt: Math.max(current?.lastActivityAt ?? 0, thread.updatedAt),
        threadCount: (current?.threadCount ?? 0) + 1,
      });
    }
    const cards: ProjectCard[] = projects
      .filter((project) => !project.isPersonal)
      .map((project) => ({
        project,
        lastActivityAt: stats.get(project.id)?.lastActivityAt ?? null,
        threadCount: stats.get(project.id)?.threadCount ?? 0,
      }))
      // Stable sort: projects without threads keep bb's sidebar order.
      .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
    const personalProject = projects.find((project) => project.isPersonal) ?? null;
    return { status, cards, personalProject };
  }, [status, threads, projects]);
}

function pluralRu(count: number, forms: readonly [string, string, string]) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return forms[1];
  return forms[2];
}

function formatAgo(timestamp: number, now: number) {
  const minutes = Math.floor((now - timestamp) / 60_000);
  if (minutes < 1) return "только что";
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ч назад`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "вчера";
  if (days < 7) return `${days} ${pluralRu(days, ["день", "дня", "дней"])} назад`;
  const weeks = Math.floor(days / 7);
  if (weeks === 1) return "неделю назад";
  if (weeks < 5) return `${weeks} ${pluralRu(weeks, ["неделю", "недели", "недель"])} назад`;
  return "давно";
}

function describeCard(card: ProjectCard, now: number) {
  if (card.lastActivityAt === null) return "нет тредов";
  const threads = `${card.threadCount} ${pluralRu(card.threadCount, ["тред", "треда", "тредов"])}`;
  return `${formatAgo(card.lastActivityAt, now)} · ${threads}`;
}

/** Same name, same colour, on every render and every machine. */
function avatarColor(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 62% 52%)`;
}

function ProjectAvatar({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-lg text-[13px] font-bold text-white",
        className,
      )}
      style={{ backgroundColor: avatarColor(name) }}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function KeyHint({ children, className }: { children: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "rounded border border-border px-1 font-mono text-[11px] leading-4 text-muted-foreground/70",
        className,
      )}
    >
      {children}
    </span>
  );
}

const cardClassName =
  "relative rounded-lg border border-border bg-card text-left transition duration-150 " +
  "hover:-translate-y-px hover:border-[color:var(--brand,var(--ring))] hover:shadow-sm " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

function ProjectPickerBanner() {
  const composer = useComposer();
  const confirmed = usePickConfirmed();
  const { status, cards, personalProject } = useRecentProjects();
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // A restored draft (reload, coming back to the screen) was already aimed
  // at a project; don't lock what the user has been typing.
  useEffect(() => {
    if (!composer.isEmpty) setPickConfirmed(true);
    // Only on mount: typing after the pick must not re-confirm anything.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => composer.onSubmitted(() => setPickConfirmed(false)), [composer]);

  useEffect(() => {
    composer.setInputLock(!confirmed);
    if (confirmed) composer.focus();
  }, [composer, confirmed]);

  // bb has no visual state for a plugin input lock, so dim the root compose
  // box ourselves while it waits for a pick. Purely cosmetic: if bb's markup
  // changes the selector just stops matching and the lock still holds.
  useEffect(() => {
    if (confirmed) return;
    const style = document.createElement("style");
    style.dataset.bbPlugin = "project-picker";
    style.textContent =
      "form[data-promptbox]:has(#root-compose-prompt){opacity:.45;pointer-events:none;transition:opacity .2s}";
    document.head.appendChild(style);
    return () => style.remove();
  }, [confirmed]);

  useEffect(() => {
    if (confirmed) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [confirmed]);

  // When collapsing, the "ещё" card takes the last slot so the grid stays even.
  const collapses = !expanded && cards.length > COLLAPSED_CARD_COUNT;
  const visibleCards = collapses ? cards.slice(0, COLLAPSED_CARD_COUNT - 1) : cards;
  const hiddenCount = cards.length - visibleCards.length;

  const pick = async (projectId: string) => {
    await composer.setSelection({ projectId });
    setPickConfirmed(true);
  };

  useEffect(() => {
    if (confirmed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      if (isTypingTarget(event.target)) return;
      if (event.key === "0" && personalProject !== null) {
        event.preventDefault();
        void pick(personalProject.id);
        return;
      }
      const index = Number(event.key) - 1;
      const card = Number.isInteger(index) && index >= 0 && index < 9 ? visibleCards[index] : undefined;
      if (card === undefined) return;
      event.preventDefault();
      void pick(card.project.id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (composer.scope.kind !== "new-thread") return null;

  if (confirmed) {
    const selectedId = composer.selection?.projectId ?? composer.scope.projectId;
    const selected =
      cards.find((card) => card.project.id === selectedId)?.project ??
      (personalProject?.id === selectedId ? personalProject : null);
    if (selected === null) return null;
    return (
      <div className="flex items-center gap-2 px-1 text-[13px]">
        {selected.isPersonal ? null : <ProjectAvatar name={selected.name} className="size-5 rounded-md text-[11px]" />}
        <span className="font-semibold">{selected.isPersonal ? "Без проекта" : selected.name}</span>
        <button
          type="button"
          className="text-xs text-[color:var(--brand,var(--ring))] hover:underline"
          onClick={() => setPickConfirmed(false)}
        >
          сменить
        </button>
      </div>
    );
  }

  if (status !== "ready" && cards.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <div className="px-1 text-[15px] font-semibold">Где работаем?</div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {visibleCards.map((card, index) => (
          <button
            key={card.project.id}
            type="button"
            className={cn(cardClassName, "flex flex-col gap-1.5 p-3")}
            onClick={() => void pick(card.project.id)}
          >
            {index < 9 ? <KeyHint className="absolute right-2 top-2">{String(index + 1)}</KeyHint> : null}
            <ProjectAvatar name={card.project.name} />
            <span className="truncate pr-5 text-[13px] font-semibold">{card.project.name}</span>
            <span className="truncate text-[11px] text-muted-foreground">{describeCard(card, now)}</span>
          </button>
        ))}
        {hiddenCount > 0 ? (
          <button
            type="button"
            className={cn(
              cardClassName,
              "grid place-items-center border-dashed bg-transparent p-3 text-[13px] text-muted-foreground",
            )}
            onClick={() => setExpanded(true)}
          >
            ещё {hiddenCount}…
          </button>
        ) : null}
      </div>
      {personalProject === null ? null : (
        <button
          type="button"
          className={cn(
            cardClassName,
            "border-dashed bg-transparent px-3 py-2 text-center text-[13px] font-semibold text-muted-foreground hover:text-foreground",
          )}
          onClick={() => void pick(personalProject.id)}
        >
          Без проекта
          <KeyHint className="absolute right-2 top-1/2 -translate-y-1/2 font-normal">0</KeyHint>
        </button>
      )}
    </div>
  );
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "project-picker",
    scopes: ["new-thread"],
    banners: [{ id: "project-picker", chrome: "bare", component: ProjectPickerBanner }],
  });
});
