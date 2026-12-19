# household

A [bb](https://getbb.app) plugin: a small control panel for
Household, the service that runs your bots in
their own VMs. Not a copy of Household's admin, just what you want at a glance
and the few buttons you need when a bot gets stuck.

- A summary line: is the daemon up, how many bots run, which ones are down.
- One card per workspace: its bots with their state, model and CPU/RAM right
  now; channels and allowlist size; drafts waiting for review; lines the panel
  does not recognise (such as temporary access) are shown as they are.
- Per bot: **Логи** (last 80 lines), **Экран** (its terminal screen now, for
  tmux harnesses), **Перезапуск**, **Выкл** / **Вкл**. Restart and disable ask
  the bot to save its work first; an open log or screen view also has a restart
  with `--now` for a bot that hangs. Every action asks for a second click to confirm.
- The latest problems from Household's log.
- A badge on the sidebar item when a bot is down or Household does not answer.

The panel changes nothing else: config, keys, secrets, allowlists, instructions
and tasks stay in Household's admin.

## Setup

Household usually runs under its own macOS account. Give the bb server's user
SSH access to it (key only), then in **Settings → Plugins → Household**:

- **SSH target** — `user@host` of the Household account, e.g.
  `bots@127.0.0.1`. Empty runs `house` locally as the bb server user.
- **house binary** — its path on that side, e.g.
  `/Users/bots/.household/bin/house` (a non-login SSH session may not
  have it on `PATH`).

```sh
bb plugin config household set sshTarget bots@127.0.0.1
bb plugin config household set houseBin /Users/bots/.household/bin/house
```

## How it works

The bb server runs `house status`, `house workspace show`, `house bot show`,
`house logs --problems` and the drafts lists over one SSH session per refresh
(cached for 10 s), and `house bot restart|enable|disable` for the buttons.
Workspace and bot names are checked against a strict pattern and must be ones
`house` itself listed; every word is shell-quoted. `house` has no JSON output,
so its text is parsed (`parse.ts`, tested in `parse.test.ts`).

## Install

```sh
bb plugin install "git:https://github.com/underwear/bb-plugins.git@^0.1.0" \
  --subdirectory plugins/household --tag-prefix household/
```

## Develop

```sh
npm install
npm test          # parser tests (node --test)
npx tsc -p .      # typecheck
bb plugin install "$PWD"
bb plugin reload household   # after edits
```
