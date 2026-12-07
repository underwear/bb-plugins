# project-picker

A [bb](https://getbb.app) plugin that asks "Где работаем?" before you start a
new thread, so a thread never lands in the wrong project.

- A grid of recent projects above the new-thread composer, ordered by the last
  thread activity in each project.
- Click a card or press `1`–`9` to pick it; `0` picks "Без проекта".
- The composer stays dimmed and locked until you pick a project.
- After the pick the grid folds into a chip with a "сменить" link.
- More than 6 projects collapse behind an "ещё N…" card.

## Install

```sh
bb plugin install "git:https://github.com/underwear/bb-plugins.git@^0.1.0" \
  --subdirectory plugins/project-picker --tag-prefix project-picker/
```

## Files

- `app.tsx` customizes the composer's `new-thread` scope with a banner and
  sets the project through the composer's own `setSelection`, so bb still
  creates the thread.
- `server.ts` is an empty backend; every bb plugin needs one.

## Develop

```sh
npm install
bb plugin install "$PWD"
bb plugin reload project-picker   # after edits
```
