// Run with `npm test`. Samples follow the `house` output format; all names are made up.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";
import {
  botHealth,
  buildBatchScript,
  countDrafts,
  isName,
  parseBatchOutput,
  parseBotShow,
  parseMetrics,
  parseProblems,
  parseStatus,
  parseWorkspaceShow,
  shellQuote,
} from "./parse.ts";

const STATUS = `daemon: running
web UI: http://127.0.0.1:8780 (sign in: house dashboard)
house home  allow: github.com:443, api.example.com:443
house work  allow: api.example.org:443
bot home/alpha  claude-code-tmux  household.home.alpha  running
bot home/beta  codex-app-server  household.home.beta  disabled
bot work/gamma  codex-app-server  household.work.gamma  crashed
`;

const WORKSPACE = `workspace home
  bot alpha  "🦊 Alpha"  running  claude-code-tmux opus  2 vCPU, 3 GiB
  bot beta  "🐢 Beta Bot"  disabled  codex-app-server some-model  1 vCPU, 0.75 GiB
  channel Family chat (threaded)  telegram-private  chat 1234567  bots: alpha, beta
  channel Kitchen speaker  http-endpoint  chat speaker  bots: alpha
  owner telegram 1234567
  owner http speaker
  allow: github.com, api.example.com, *.example.net
  temporary access: alpha → shop.example.com:443 until 18:30
`;

const BOT_SHOW = `bot         alpha  "🦊 Alpha"
state       running
harness     claude-code-tmux  model opus  effort default  mode bypassPermissions
key         main
allocation  2 vCPU, 3 GiB RAM (changes apply on the next restart)
now         CPU 1.5%  RAM 0.8 GiB  disk 2.1 GiB of 8 GiB
channels    Family chat
`;

const PROBLEMS = `2026-01-02 10:00:01  daemon   -            ERROR HTTP endpoint /hook: a request without its token was refused
2026-01-02 10:05:00  harness  home/alpha   WARN  tool household.cron_create failed (4 ms)
some unrelated line
2026-01-02 10:06:00  network  home/alpha   WARN  GET api.example.com:443/v1 → 401
`;

describe("parseStatus", () => {
  it("reads the daemon, workspaces and bots", () => {
    const status = parseStatus(STATUS);
    assert.equal(status.daemon, "running");
    assert.deepEqual(status.workspaces, ["home", "work"]);
    assert.deepEqual(status.bots, [
      { workspace: "home", bot: "alpha", harness: "claude-code-tmux", state: "running" },
      { workspace: "home", bot: "beta", harness: "codex-app-server", state: "disabled" },
      { workspace: "work", bot: "gamma", harness: "codex-app-server", state: "crashed" },
    ]);
  });

  it("copes with a stopped daemon and no output", () => {
    assert.equal(parseStatus("daemon: stopped\n").daemon, "stopped");
    assert.deepEqual(parseStatus(""), { daemon: null, workspaces: [], bots: [] });
  });
});

describe("parseWorkspaceShow", () => {
  it("reads bots, channels, owners and the allowlist size, keeps unknown lines", () => {
    const ws = parseWorkspaceShow("home", WORKSPACE);
    assert.deepEqual(ws.bots[1], {
      name: "beta",
      title: "🐢 Beta Bot",
      state: "disabled",
      harness: "codex-app-server",
      model: "some-model",
      allocation: "1 vCPU, 0.75 GiB",
    });
    assert.equal(ws.bots[0]!.title, "🦊 Alpha");
    assert.deepEqual(ws.channels, [
      { name: "Family chat (threaded)", kind: "telegram-private", bots: ["alpha", "beta"] },
      { name: "Kitchen speaker", kind: "http-endpoint", bots: ["alpha"] },
    ]);
    assert.equal(ws.owners, 2);
    assert.equal(ws.allowCount, 3);
    assert.deepEqual(ws.extra, ["temporary access: alpha → shop.example.com:443 until 18:30"]);
  });
});

describe("parseBotShow", () => {
  it("reads key-value lines", () => {
    const fields = parseBotShow(BOT_SHOW);
    assert.equal(fields.state, "running");
    assert.equal(fields.now, "CPU 1.5%  RAM 0.8 GiB  disk 2.1 GiB of 8 GiB");
    assert.equal(fields.allocation, "2 vCPU, 3 GiB RAM (changes apply on the next restart)");
  });
});

describe("parseMetrics", () => {
  it("reads usage and allocation", () => {
    assert.deepEqual(parseMetrics("CPU 1.5%  RAM 0.8 GiB  disk 2.1 GiB of 8 GiB", "2 vCPU, 3 GiB"), {
      cpuPercent: 1.5,
      vcpus: 2,
      ramUsedGiB: 0.8,
      ramAllocGiB: 3,
      diskUsedGiB: 2.1,
      diskTotalGiB: 8,
    });
  });

  it("converts MiB and copes with a stopped bot", () => {
    const m = parseMetrics("CPU 120.5%  RAM 512 MiB  disk 0.00 GiB of 3.87 GiB", "1 vCPU, 0.75 GiB");
    assert.equal(m.cpuPercent, 120.5);
    assert.equal(m.ramUsedGiB, 0.5);
    assert.deepEqual(parseMetrics(null, "1 vCPU, 1 GiB"), {
      cpuPercent: null,
      vcpus: 1,
      ramUsedGiB: null,
      ramAllocGiB: 1,
      diskUsedGiB: null,
      diskTotalGiB: null,
    });
  });
});

describe("parseProblems", () => {
  it("reads problem lines and skips others", () => {
    const problems = parseProblems(PROBLEMS);
    assert.equal(problems.length, 3);
    assert.deepEqual(problems[1], {
      at: "2026-01-02 10:05:00",
      kind: "harness",
      subject: "home/alpha",
      level: "WARN",
      text: "tool household.cron_create failed (4 ms)",
    });
  });
});

describe("countDrafts / botHealth / isName", () => {
  it("counts drafts", () => {
    assert.equal(countDrafts("no drafts\n"), 0);
    assert.equal(countDrafts(""), 0);
    assert.equal(countDrafts("d1  browser-plus  by alpha\n  details\nd2  other  by beta\n"), 2);
  });

  it("classifies bot states", () => {
    assert.equal(botHealth("running"), "ok");
    assert.equal(botHealth("disabled"), "off");
    assert.equal(botHealth("crashed"), "bad");
    assert.equal(botHealth("starting"), "bad");
  });

  it("accepts only plain names", () => {
    assert.ok(isName("team-space"));
    assert.ok(isName("night_watch"));
    for (const bad of ["", "-rf", "a b", "a;b", "a'b", "$(x)", "a/b", "x".repeat(65)]) assert.equal(isName(bad), false, bad);
  });
});

describe("batch script", () => {
  it("quotes words so the shell sees them literally", () => {
    assert.equal(shellQuote("it's"), `'it'\\''s'`);
    const out = execFileSync("/bin/sh", ["-c", `printf '%s|' ${shellQuote("a b")} ${shellQuote("$(echo x)")} ${shellQuote("it's")}`]);
    assert.equal(out.toString(), "a b|$(echo x)|it's|");
  });

  it("frames each command's output and exit code", () => {
    // /bin/sh stands in for `house`; the second item fails on purpose.
    const script = buildBatchScript("/bin/sh", [
      { id: "one", args: ["-c", "echo hello; echo world"] },
      { id: "two", args: ["-c", "echo boom >&2; exit 3"] },
    ]);
    const result = parseBatchOutput(execFileSync("/bin/sh", ["-c", script]).toString());
    assert.deepEqual(result.get("one"), { output: "hello\nworld", exitCode: 0 });
    assert.deepEqual(result.get("two"), { output: "boom", exitCode: 3 });
  });

  it("rejects unsafe ids and marks truncated output", () => {
    assert.throws(() => buildBatchScript("house", [{ id: "a;b", args: [] }]));
    assert.deepEqual(parseBatchOutput("@@@BEGIN x\npartial").get("x"), { output: "partial", exitCode: null });
  });
});
