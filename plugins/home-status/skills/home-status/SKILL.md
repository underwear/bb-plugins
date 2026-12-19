---
name: home-status
description: Check whether the services on the bb server machine are up — launchd services, HTTP endpoints, commands and free disk space configured in the Home Status plugin — with `bb home-status`. Use when the user asks what is down, whether a home service came back after a reboot or power cut, or how much disk is left.
---

# Home Status

`bb home-status` prints the latest result of every check configured in the
Home Status plugin, one line each: 🟢/🟡/🔴, name, type and a short reason.
Results older than a minute are re-checked first.

| Command | Effect |
| --- | --- |
| `bb home-status` | Show the results. |
| `bb home-status --now` | Run every check now, then show. |
| `bb home-status --json` | Machine-readable snapshot (`results[]`, `checkedAt`, `configError`). |

## Rules

- The plugin is read-only. It never restarts or fixes a service, and neither
  should you on the strength of a red row alone: report what is red and why,
  and ask before touching a service.
- The check list lives in the plugin settings (`checks`, a JSON array). Change
  it only when the user asks: `bb plugin config home-status set checks '<json>'`.
  The README next to the plugin documents every field.
