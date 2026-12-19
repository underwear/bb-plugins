# home-status

A [bb](https://getbb.app) plugin that adds a **Дом** (Home) page to the sidebar:
are the services on the bb server machine alive, when did each one last run,
how much disk is left. Open it after a power cut or an OS update to see at a
glance what did not come back.

- A status strip on top: everything fine, or the names of what is down.
- **Службы** and **Адреса**: compact tiles with a status dot, the name and one or
  two words (`работает`, `запуск 3 мин назад`, `остановлен · exit 78`,
  `200 · 24 мс`); the full technical reason is in the tooltip.
- **Устройство**: a bar per disk check (used / free, colored by thresholds),
  uptime since the last reboot and load average.
- A **Проверить сейчас** button in the page header; the page refreshes every
  minute while it is open, and a background loop keeps results fresh.
- The sidebar item shows a red/yellow badge with the number of problems.
- `bb home-status [--now] [--json]` prints the same results in a terminal.

Read-only: the plugin never restarts, starts or repairs anything. It needs no
root; checks run as the user that runs the bb server.

## Check types

Configure checks in **Settings → Plugins → Home Status → Checks** as a JSON
array (or `bb plugin config home-status set checks "$(cat checks.json)"`).
See [example-checks.json](example-checks.json). Every check has `type`,
`name`, an optional `timeoutMs` (default 10000) and an optional `everySeconds`:
run this check at most that often and reuse the last result in between (useful
for endpoints with rate limits or slow commands; a failed result is always re-checked).

| Type | Fields | Green when |
| --- | --- | --- |
| `launchd` | `label`, `domain` (default `system`) | `launchctl print <domain>/<label>` says `state = running`; for a job without KeepAlive (a `StartInterval` timer, an on-demand job), the last exit code is 0. A KeepAlive job that is not running is red. A timer that has not started for 3 intervals turns yellow. |
| `http` | `url`, `method` (GET), `expectStatus` (200, or a list), `headers`, `body`, `insecure` (accept untrusted TLS), `slowMs` | The response code is one of `expectStatus`. Redirects are not followed. Slower than `slowMs` is yellow. |
| `command` | `argv` (program + arguments, no shell), `expectJson: { path, equals }`, `expectLines: { select, ok }` (regexes), `detailMatch` (regex) | Exit code 0; with `expectJson` the value at the dotted `path` of the JSON on stdout equals `equals`; with `expectLines` every stdout line matching `select` also matches `ok` (e.g. every `^bot ` line ends in `running`). Shows the first output line matching `detailMatch`, else the last line; logfmt `msg="…"` is unwrapped. |
| `disk` | `path`, `warnBelowGB`, `critBelowGB` | Free space (GB = 10^9 bytes) is at least `warnBelowGB`; below it is yellow, below `critBelowGB` red. |

Last-run times for launchd timers come from watching the job's `runs` counter
between checks, so they appear after the first run the plugin has seen.

Other setting: **Background check interval** (seconds, default 60; `0` runs
checks only while the Home page is open or on request).

## Install

```sh
bb plugin install "git:https://github.com/underwear/bb-plugins.git@^0.1.0" \
  --subdirectory plugins/home-status --tag-prefix home-status/
```

## Files

- `checks.ts` — config schema, `launchctl print` parser, status rules (pure).
- `probes.ts` — runs the checks: `launchctl`, HTTP, commands, `statfs`.
- `server.ts` — settings, background loop, RPC, `bb home-status` CLI.
- `app.tsx` — the Home page, header button and sidebar badge.

## Develop

```sh
npm install
npm test          # unit tests (node --test)
npx tsc -p .      # typecheck
bb plugin install "$PWD"
bb plugin reload home-status   # after edits
```
