// Run with `npm test` (node --test, native TypeScript stripping).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkKey,
  evaluateCommand,
  evaluateDisk,
  evaluateHttp,
  evaluateLaunchd,
  getPath,
  lastLine,
  nextRunsHistory,
  parseChecksConfig,
  parseLaunchctlPrint,
  reusable,
  worst,
  type CommandCheck,
  type DiskCheck,
  type HttpCheck,
} from "./checks.ts";
import { runChecks } from "./probes.ts";

const KEEPALIVE_RUNNING = `system/com.example.web = {
	active count = 1
	path = /Library/LaunchDaemons/com.example.web.plist
	type = LaunchDaemon
	state = running

	program = /usr/local/bin/web
	arguments = {
		/usr/local/bin/web
		--port
		8080
	}

	environment = {
		PATH => /usr/bin:/bin
		state => nested-should-be-ignored
	}

	domain = system
	runs = 3
	pid = 2617
	immediate reason = speculative
	last exit code = (never exited)

	spawn type = daemon (3)
	properties = keepalive | runatload | inferred program
}
`;

const TIMER_IDLE = `system/com.example.sync = {
	active count = 0
	path = /Library/LaunchDaemons/com.example.sync.plist
	type = LaunchDaemon
	state = not running

	program = /usr/bin/python3
	arguments = {
		/usr/bin/python3
		-I
		/usr/local/libexec/sync.py
	}

	runs = 378
	last exit code = 0

	spawn type = background (5)
	run interval = 300 seconds
	properties = runatload | inferred program
}
`;

const KEEPALIVE_DOWN = `system/com.example.proxy = {
	state = not running
	runs = 12
	last exit code = 78: Function not implemented
	last terminating signal = Killed: 9
	properties = keepalive | runatload
}
`;

describe("parseLaunchctlPrint", () => {
  it("reads a running KeepAlive service and ignores nested blocks", () => {
    const info = parseLaunchctlPrint(KEEPALIVE_RUNNING);
    assert.equal(info.state, "running");
    assert.equal(info.pid, 2617);
    assert.equal(info.runs, 3);
    assert.equal(info.lastExitCode, "never");
    assert.equal(info.keepAlive, true);
    assert.equal(info.runIntervalSec, undefined);
    assert.deepEqual(info.properties, ["keepalive", "runatload", "inferred program"]);
  });

  it("reads a StartInterval timer", () => {
    const info = parseLaunchctlPrint(TIMER_IDLE);
    assert.equal(info.state, "not running");
    assert.equal(info.pid, undefined);
    assert.equal(info.runs, 378);
    assert.equal(info.lastExitCode, 0);
    assert.equal(info.runIntervalSec, 300);
    assert.equal(info.keepAlive, false);
  });

  it("reads a non-zero exit with its description and signal", () => {
    const info = parseLaunchctlPrint(KEEPALIVE_DOWN);
    assert.equal(info.lastExitCode, 78);
    assert.equal(info.lastExitText, "78: Function not implemented");
    assert.equal(info.lastSignal, "Killed: 9");
  });

  it("copes with CRLF and empty input", () => {
    assert.equal(parseLaunchctlPrint(TIMER_IDLE.replace(/\n/g, "\r\n")).runs, 378);
    assert.deepEqual(parseLaunchctlPrint(""), {
      state: undefined,
      pid: undefined,
      runs: undefined,
      lastExitCode: undefined,
      lastExitText: undefined,
      lastSignal: undefined,
      runIntervalSec: undefined,
      properties: [],
      keepAlive: false,
    });
  });
});

describe("evaluateLaunchd", () => {
  const now = 1_000_000_000;

  it("running service is green with pid", () => {
    const verdict = evaluateLaunchd(parseLaunchctlPrint(KEEPALIVE_RUNNING), undefined, now);
    assert.equal(verdict.status, "ok");
    assert.match(verdict.detail, /^state = running, pid 2617/);
    assert.equal(verdict.short, "работает");
  });

  it("KeepAlive service that is down is red with the exit reason", () => {
    const verdict = evaluateLaunchd(parseLaunchctlPrint(KEEPALIVE_DOWN), undefined, now);
    assert.equal(verdict.status, "fail");
    assert.match(verdict.detail, /last exit 78: Function not implemented/);
    assert.match(verdict.detail, /Killed: 9/);
    assert.equal(verdict.short, "остановлен · exit 78");
  });

  it("idle timer with last exit 0 is green", () => {
    const verdict = evaluateLaunchd(parseLaunchctlPrint(TIMER_IDLE), undefined, now);
    assert.equal(verdict.status, "ok");
    assert.match(verdict.detail, /last exit 0/);
    assert.match(verdict.detail, /раз в 5 мин/);
    assert.equal(verdict.short, "ок · раз в 5 мин");
  });

  it("idle timer with a failed last run is red", () => {
    const info = parseLaunchctlPrint(TIMER_IDLE.replace("last exit code = 0", "last exit code = 1: Operation not permitted"));
    const verdict = evaluateLaunchd(info, undefined, now);
    assert.equal(verdict.status, "fail");
    assert.match(verdict.detail, /last exit 1: Operation not permitted/);
  });

  it("on-demand job that never ran is yellow", () => {
    const info = parseLaunchctlPrint("\tstate = not running\n\truns = 0\n\tlast exit code = (never exited)\n");
    assert.equal(evaluateLaunchd(info, undefined, now).status, "warn");
  });

  it("shows when a timer last ran once a new run was observed", () => {
    const info = parseLaunchctlPrint(TIMER_IDLE);
    const history = { runs: 378, since: now - 3 * 60_000, changed: true };
    const verdict = evaluateLaunchd(info, history, now);
    assert.match(verdict.detail, /последний запуск 3 мин назад/);
    assert.equal(verdict.short, "запуск 3 мин назад");
  });

  it("timer that stopped firing for 3+ intervals turns yellow", () => {
    const info = parseLaunchctlPrint(TIMER_IDLE);
    const history = { runs: 378, since: now - 20 * 60_000, changed: true };
    const verdict = evaluateLaunchd(info, history, now);
    assert.equal(verdict.status, "warn");
    assert.match(verdict.detail, /не запускался 20 мин/);
    assert.equal(verdict.short, "нет запусков 20 мин");
  });
});

describe("nextRunsHistory", () => {
  it("starts unobserved, then marks a change", () => {
    const first = nextRunsHistory(undefined, 10, 100);
    assert.deepEqual(first, { runs: 10, since: 100, changed: false });
    assert.equal(nextRunsHistory(first, 10, 200), first);
    assert.deepEqual(nextRunsHistory(first, 11, 300), { runs: 11, since: 300, changed: true });
  });

  it("treats a lower count as a reload, not a run", () => {
    assert.deepEqual(nextRunsHistory({ runs: 50, since: 1, changed: true }, 1, 500), { runs: 1, since: 500, changed: false });
  });

  it("keeps the previous value when runs is unknown", () => {
    const prev = { runs: 5, since: 1, changed: false };
    assert.equal(nextRunsHistory(prev, undefined, 2), prev);
  });
});

describe("evaluateHttp", () => {
  const check: HttpCheck = { type: "http", name: "web", url: "https://example.com/" };

  it("expected code is green with code and time", () => {
    assert.deepEqual(evaluateHttp(check, { statusCode: 200, ms: 80.4 }), { status: "ok", short: "200 · 80 мс", detail: "HTTP 200 за 80 мс" });
  });

  it("supports a set of codes, e.g. 401 meaning 'alive behind auth'", () => {
    const auth: HttpCheck = { ...check, method: "POST", expectStatus: [401, 403] };
    assert.equal(evaluateHttp(auth, { statusCode: 401, ms: 10 }).status, "ok");
    const wrong = evaluateHttp(auth, { statusCode: 502, ms: 10 });
    assert.equal(wrong.status, "fail");
    assert.match(wrong.detail, /ожидали 401\/403/);
  });

  it("slow answer is yellow", () => {
    assert.equal(evaluateHttp({ ...check, slowMs: 500 }, { statusCode: 200, ms: 900 }).status, "warn");
  });

  it("network error is red", () => {
    assert.deepEqual(evaluateHttp(check, { error: "boom", short: "ошибка сети" }), { status: "fail", short: "ошибка сети", detail: "boom" });
  });
});

describe("evaluateCommand", () => {
  const check: CommandCheck = { type: "command", name: "vm", argv: ["/usr/bin/true"] };
  const out = (over: Partial<Parameters<typeof evaluateCommand>[1]>) => ({
    exitCode: 0,
    signal: null,
    stdout: "",
    stderr: "",
    timedOut: false,
    ...over,
  });

  it("exit 0 is green with the last output line", () => {
    assert.deepEqual(evaluateCommand(check, out({ stdout: "starting\nvm is running\n\n" }), 1000), {
      status: "ok",
      short: "ок",
      detail: "vm is running",
    });
  });

  it("falls back to stderr when stdout is empty", () => {
    assert.equal(evaluateCommand(check, out({ stderr: "level=info msg=running" }), 1000).detail, "level=info msg=running");
  });

  it("non-zero exit is red", () => {
    const verdict = evaluateCommand(check, out({ exitCode: 1, stderr: "not running" }), 1000);
    assert.deepEqual(verdict, { status: "fail", short: "ошибка · exit 1", detail: "exit 1: not running" });
  });

  it("timeout and spawn errors are red", () => {
    assert.equal(evaluateCommand(check, out({ exitCode: null, timedOut: true }), 5000).detail, "таймаут 5 с");
    assert.equal(evaluateCommand(check, out({ spawnError: "не найдено: x" }), 1000).status, "fail");
  });

  it("checks a JSON field", () => {
    const json: CommandCheck = { ...check, expectJson: { path: "Self.Online", equals: true } };
    const online = evaluateCommand(json, out({ stdout: JSON.stringify({ Self: { Online: true } }) }), 1000);
    assert.deepEqual(online, { status: "ok", short: "ок", detail: "Self.Online = true" });
    const offline = evaluateCommand(json, out({ stdout: JSON.stringify({ Self: { Online: false } }) }), 1000);
    assert.equal(offline.status, "fail");
    assert.equal(evaluateCommand(json, out({ stdout: "{}" }), 1000).detail, "Self.Online = нет поля (ожидали true)");
    assert.equal(evaluateCommand(json, out({ stdout: "nope" }), 1000).detail, "вывод не JSON");
  });

  it("detailMatch picks a line and logfmt msg is unwrapped", () => {
    const stderr = [
      'time="2026-01-01T10:00:00Z" level=info msg="vm is running using the default driver"',
      'time="2026-01-01T10:00:00Z" level=info msg="socket: unix:///tmp/x.sock"',
    ].join("\n");
    assert.equal(evaluateCommand(check, out({ stderr }), 1000).detail, "socket: unix:///tmp/x.sock");
    const picked = evaluateCommand({ ...check, detailMatch: "is running" }, out({ stderr }), 1000);
    assert.deepEqual(picked, { status: "ok", short: "ок", detail: "vm is running using the default driver" });
    assert.equal(evaluateCommand({ ...check, detailMatch: "nomatch" }, out({ stdout: "a\nb" }), 1000).detail, "b");
    assert.ok("error" in parseChecksConfig('[{"type":"command","name":"x","argv":["a"],"detailMatch":"("}]'));
  });

  it("expectLines checks every selected line", () => {
    const lines: CommandCheck = { ...check, expectLines: { select: "^bot ", ok: " (running|disabled)$" } };
    const stdout = "daemon: running\nbot a/one  vm  running\nbot a/two  vm  disabled\n";
    assert.deepEqual(evaluateCommand(lines, out({ stdout }), 1000).short, "2 из 2 в порядке");
    const broken = evaluateCommand(lines, out({ stdout: stdout + "bot b/three  vm  stopped\n" }), 1000);
    assert.equal(broken.status, "fail");
    assert.equal(broken.short, "1 из 3 не в порядке");
    assert.equal(broken.detail, "bot b/three  vm  stopped");
    assert.equal(evaluateCommand(lines, out({ stdout: "daemon: stopped" }), 1000).status, "fail");
    assert.ok("error" in parseChecksConfig('[{"type":"command","name":"x","argv":["a"],"expectLines":{"select":"(","ok":"x"}}]'));
  });

  it("getPath and lastLine helpers", () => {
    assert.equal(getPath({ a: [{ b: 1 }] }, "a.0.b"), 1);
    assert.equal(getPath({ a: null }, "a.b"), undefined);
    assert.equal(lastLine("\n\n"), "");
  });
});

describe("evaluateDisk", () => {
  const check: DiskCheck = { type: "disk", name: "/", path: "/", warnBelowGB: 50, critBelowGB: 20 };
  const total = 500e9;

  it("applies the thresholds", () => {
    const ok = evaluateDisk(check, 123e9, total);
    assert.equal(ok.status, "ok");
    assert.equal(ok.short, "123 ГБ свободно");
    assert.equal(ok.detail, "свободно 123 ГБ из 500 ГБ");
    assert.deepEqual(ok.disk, { freeBytes: 123e9, totalBytes: total, warnBelowGB: 50, critBelowGB: 20 });
    assert.equal(evaluateDisk(check, 49e9, total).status, "warn");
    assert.equal(evaluateDisk(check, 19.5e9, total).status, "fail");
    assert.match(evaluateDisk(check, 19.5e9, total).detail, /19\.5 ГБ.*< 20 ГБ/);
  });
});

describe("parseChecksConfig", () => {
  it("accepts every check type", () => {
    const result = parseChecksConfig(
      JSON.stringify([
        { type: "launchd", name: "web", label: "com.example.web" },
        { type: "http", name: "site", url: "https://example.com/", expectStatus: [200, 204] },
        { type: "command", name: "vm", argv: ["/usr/bin/true"], expectJson: { path: "a.b", equals: true } },
        { type: "disk", name: "root", path: "/", warnBelowGB: 50, critBelowGB: 20 },
      ]),
    );
    assert.ok("checks" in result);
    assert.equal(result.checks.length, 4);
  });

  it("treats an empty string as no checks", () => {
    assert.deepEqual(parseChecksConfig(""), { checks: [] });
  });

  it("rejects bad JSON, unknown types, extra keys and unsafe labels", () => {
    assert.match((parseChecksConfig("[") as { error: string }).error, /Not valid JSON/);
    assert.ok("error" in parseChecksConfig('[{"type":"ping","name":"x"}]'));
    assert.ok("error" in parseChecksConfig('[{"type":"disk","name":"x","path":"/","warnBelowGB":1,"critBelowGB":1,"extra":1}]'));
    const label = parseChecksConfig('[{"type":"launchd","name":"x","label":"a; rm -rf /"}]');
    assert.ok("error" in label && label.error.startsWith("[0.label]"));
    assert.ok("error" in parseChecksConfig('[{"type":"http","name":"x","url":"file:///etc/passwd"}]'));
    assert.ok("error" in parseChecksConfig('[{"type":"command","name":"x","argv":[]}]'));
  });
});

describe("everySeconds", () => {
  it("reuses a fresh result and re-runs a stale one", async () => {
    const check = { type: "command" as const, name: "c", argv: ["/bin/echo", "fresh"], everySeconds: 600 };
    const old = { index: 0, name: "c", type: "command" as const, status: "ok" as const, short: "ок", detail: "cached", checkedAt: 1_000, durationMs: 1 };
    const previous = new Map([[checkKey(check), old]]);
    const [hit] = await runChecks([check], new Map(), () => 1_000 + 599_000, previous);
    assert.equal(hit!.detail, "cached");
    const [miss] = await runChecks([check], new Map(), () => 1_000 + 601_000, previous);
    assert.equal(miss!.detail, "fresh");
    // A changed config is not served from the cache.
    const [changed] = await runChecks([{ ...check, argv: ["/bin/echo", "other"] }], new Map(), () => 2_000, previous);
    assert.equal(changed!.detail, "other");
    assert.equal(reusable({ ...check, everySeconds: undefined }, old, 2_000), undefined);
    assert.equal(reusable(check, { ...old, status: "fail" }, 2_000), undefined);
  });
});

describe("worst", () => {
  it("orders fail > warn > ok", () => {
    assert.equal(worst([]), "ok");
    assert.equal(worst(["ok", "warn"]), "warn");
    assert.equal(worst(["warn", "fail", "ok"]), "fail");
  });
});

describe("runChecks", () => {
  it("runs in parallel and isolates failures and timeouts", async () => {
    const started = Date.now();
    const results = await runChecks(
      [
        { type: "command", name: "ok", argv: ["/bin/echo", "hello"] },
        { type: "command", name: "missing", argv: ["/nonexistent/binary"] },
        { type: "command", name: "slow", argv: ["/bin/sleep", "5"], timeoutMs: 300 },
        { type: "command", name: "slow2", argv: ["/bin/sleep", "5"], timeoutMs: 300 },
        { type: "disk", name: "root", path: "/", warnBelowGB: 0, critBelowGB: 0 },
        { type: "disk", name: "nope", path: "/definitely/not/here", warnBelowGB: 0, critBelowGB: 0 },
        { type: "http", name: "closed port", url: "http://127.0.0.1:1/", timeoutMs: 1000 },
      ],
      new Map(),
    );
    assert.ok(Date.now() - started < 3000, "checks should run in parallel");
    assert.deepEqual(
      results.map((r) => [r.name, r.status]),
      [
        ["ok", "ok"],
        ["missing", "fail"],
        ["slow", "fail"],
        ["slow2", "fail"],
        ["root", "ok"],
        ["nope", "fail"],
        ["closed port", "fail"],
      ],
    );
    assert.equal(results[0]!.detail, "hello");
    assert.equal(results[1]!.detail, "не найдено: /nonexistent/binary");
    assert.match(results[2]!.detail, /таймаут/);
  });
});
