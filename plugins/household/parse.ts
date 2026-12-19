// Parsers for the text output of the `house` CLI (it has no JSON mode yet).
// Pure functions, unit-tested in parse.test.ts against sample output.
// Unknown lines are kept, not dropped, so a format change shows up on the page.

/** Names `house` accepts for workspaces and bots; everything sent to it is checked against this. */
export const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export function isName(value: string): boolean {
  return NAME_PATTERN.test(value);
}

export interface StatusBot {
  workspace: string;
  bot: string;
  harness: string;
  state: string;
}

export interface HouseStatus {
  daemon: string | null;
  workspaces: string[];
  bots: StatusBot[];
}

/** `house status`. */
export function parseStatus(text: string): HouseStatus {
  let daemon: string | null = null;
  const workspaces: string[] = [];
  const bots: StatusBot[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const d = /^daemon:\s*(.+)$/.exec(line);
    if (d) {
      daemon = d[1]!.trim();
      continue;
    }
    const h = /^house (\S+)\s/.exec(line);
    if (h && isName(h[1]!)) {
      workspaces.push(h[1]!);
      continue;
    }
    const b = /^bot (\S+?)\/(\S+)\s+(\S+)\s+\S+\s+(\S+)$/.exec(line);
    if (b && isName(b[1]!) && isName(b[2]!)) {
      bots.push({ workspace: b[1]!, bot: b[2]!, harness: b[3]!, state: b[4]! });
    }
  }
  for (const bot of bots) if (!workspaces.includes(bot.workspace)) workspaces.push(bot.workspace);
  return { daemon, workspaces, bots };
}

export interface WorkspaceBot {
  name: string;
  title: string;
  state: string;
  harness: string;
  model: string;
  allocation: string;
}

export interface WorkspaceChannel {
  name: string;
  kind: string;
  bots: string[];
}

export interface WorkspaceInfo {
  name: string;
  bots: WorkspaceBot[];
  channels: WorkspaceChannel[];
  owners: number;
  allowCount: number;
  /** Lines the parser does not know (e.g. temporary access); shown as they are. */
  extra: string[];
}

/** `house workspace show <workspace>`. */
export function parseWorkspaceShow(name: string, text: string): WorkspaceInfo {
  const info: WorkspaceInfo = { name, bots: [], channels: [], owners: 0, allowCount: 0, extra: [] };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || /^workspace \S+$/.test(line)) continue;
    const b = /^bot (\S+)\s+"(.*?)"\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(line);
    if (b) {
      info.bots.push({ name: b[1]!, title: b[2]!, state: b[3]!, harness: b[4]!, model: b[5]!, allocation: b[6]!.trim() });
      continue;
    }
    const c = /^channel (.+?)\s{2,}(\S+)\s{2,}chat \S+(?:\s{2,}bots: (.*))?$/.exec(line);
    if (c) {
      const bots = (c[3] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      info.channels.push({ name: c[1]!, kind: c[2]!, bots });
      continue;
    }
    if (/^owner\s/.test(line)) {
      info.owners += 1;
      continue;
    }
    const a = /^allow:\s*(.*)$/.exec(line);
    if (a) {
      info.allowCount = a[1]!.split(",").map((s) => s.trim()).filter(Boolean).length;
      continue;
    }
    info.extra.push(line);
  }
  return info;
}

/** `house bot show <workspace> <bot>`: "key   value" lines. */
export function parseBotShow(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^([a-z][a-z -]*?)\s{2,}(.+)$/.exec(raw.trimEnd());
    if (m && !(m[1]! in fields)) fields[m[1]!] = m[2]!.trim();
  }
  return fields;
}

export interface Problem {
  at: string;
  kind: string;
  subject: string;
  level: string;
  text: string;
}

/** `house logs --problems`. */
export function parseProblems(text: string): Problem[] {
  const problems: Problem[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\s+(\S+)\s+(\S+)\s+(ERROR|WARN|WARNING|INFO|FATAL)\s+(.*)$/.exec(raw.trimEnd());
    if (m) problems.push({ at: m[1]!, kind: m[2]!, subject: m[3]!, level: m[4]!, text: m[5]! });
  }
  return problems;
}

/** `house capability drafts` / `house scout drafts`: number of drafts waiting for review. */
export function countDrafts(text: string): number {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  if (lines.length === 0 || lines.some((l) => /^no drafts\b/i.test(l))) return 0;
  // One draft per unindented line; indented lines continue the one above.
  return lines.filter((l) => !/^\s/.test(l)).length;
}

/** States a bot is expected to be in; anything else is a problem. */
export function botHealth(state: string): "ok" | "off" | "bad" {
  if (state === "running") return "ok";
  if (state === "disabled") return "off";
  return "bad";
}

// ---------------------------------------------------------------------------
// Remote command batch: several `house` invocations in one SSH round trip.

export interface BatchItem {
  id: string;
  args: string[];
}

/** POSIX single-quote a word. */
export function shellQuote(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/** Build a shell script that runs each item and frames its output with markers. */
export function buildBatchScript(bin: string, items: BatchItem[]): string {
  return items
    .map((item) => {
      if (!/^[A-Za-z0-9_-]+$/.test(item.id)) throw new Error(`bad batch id ${item.id}`);
      const cmd = [bin, ...item.args].map(shellQuote).join(" ");
      return `echo '@@@BEGIN ${item.id}'; ${cmd} 2>&1 </dev/null; echo "@@@END ${item.id} $?"`;
    })
    .join("\n");
}

export interface BatchOutput {
  output: string;
  exitCode: number | null;
}

export function parseBatchOutput(text: string): Map<string, BatchOutput> {
  const result = new Map<string, BatchOutput>();
  let current: string | null = null;
  let lines: string[] = [];
  for (const line of text.split("\n")) {
    const begin = /^@@@BEGIN ([A-Za-z0-9_-]+)$/.exec(line);
    if (begin) {
      current = begin[1]!;
      lines = [];
      continue;
    }
    const end = /^@@@END ([A-Za-z0-9_-]+) (\d+)$/.exec(line);
    if (end && end[1] === current) {
      result.set(current, { output: lines.join("\n"), exitCode: Number(end[2]) });
      current = null;
      continue;
    }
    if (current !== null) lines.push(line);
  }
  if (current !== null) result.set(current, { output: lines.join("\n"), exitCode: null });
  return result;
}

// ---------------------------------------------------------------------------
// Resource numbers for the bars.

export interface BotMetrics {
  /** As `house` prints it; 100 = one core (assumed, like `docker stats`). */
  cpuPercent: number | null;
  vcpus: number | null;
  ramUsedGiB: number | null;
  ramAllocGiB: number | null;
  diskUsedGiB: number | null;
  diskTotalGiB: number | null;
}

function toGiB(value: string, unit: string): number {
  const n = Number(value);
  return unit === "MiB" ? n / 1024 : unit === "TiB" ? n * 1024 : n;
}

/**
 * `now` from `house bot show` ("CPU 0.2%  RAM 0.12 GiB  disk 0.65 GiB of 3.87 GiB") and the
 * bot's allocation ("2 vCPU, 3 GiB" or "2 vCPU, 3 GiB RAM (…)").
 */
export function parseMetrics(now: string | null, allocation: string): BotMetrics {
  const num = (re: RegExp, text: string | null) => {
    const m = text === null ? null : re.exec(text);
    return m ? Number(m[1]) : null;
  };
  const ram = now === null ? null : /RAM ([\d.]+) ([MGT]iB)/.exec(now);
  const disk = now === null ? null : /disk ([\d.]+) ([MGT]iB) of ([\d.]+) ([MGT]iB)/.exec(now);
  const alloc = /([\d.]+) ([MGT]iB)/.exec(allocation);
  return {
    cpuPercent: num(/CPU ([\d.]+)%/, now),
    vcpus: num(/([\d.]+) vCPU/, allocation),
    ramUsedGiB: ram ? toGiB(ram[1]!, ram[2]!) : null,
    ramAllocGiB: alloc ? toGiB(alloc[1]!, alloc[2]!) : null,
    diskUsedGiB: disk ? toGiB(disk[1]!, disk[2]!) : null,
    diskTotalGiB: disk ? toGiB(disk[3]!, disk[4]!) : null,
  };
}
