# project-label

A [bb](https://getbb.app) plugin that adds `<project> · <last activity>` under
each thread title in the sidebar thread list.

- Project badge from bb's project list.
- Relative time ("5 minutes ago", "yesterday", "28 Nov") in your locale,
  refreshed every 30 seconds.
- Hover for the full project name and timestamp.

The line only shows when **Organize → Rows → Metadata** is on in the sidebar.

## Install

```sh
bb plugin install "git:https://github.com/underwear/bb-plugins.git@^0.1.0" \
  --subdirectory plugins/project-label --tag-prefix project-label/
```

## Files

- `app.tsx` registers the `experimental_threadRowMetadata` slot. All the logic
  lives here.
- `server.ts` is an empty backend; every bb plugin needs one.
- `components/ui/` is vendored shadcn-style UI from the bb scaffold.

## Develop

```sh
npm install
bb plugin install "$PWD"
bb plugin reload project-label   # after edits
```
