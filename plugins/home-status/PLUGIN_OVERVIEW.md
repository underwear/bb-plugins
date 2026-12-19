See whether the services on your bb server machine are up, right in bb.

## What you get

- A **Дом** page in the sidebar with one row per check: 🟢/🟡/🔴, a short
  reason and the time of the check.
- launchd services, HTTP endpoints, arbitrary read-only commands and free disk
  space, configured as a JSON list in the plugin settings.
- A badge on the sidebar item while something is red or yellow.
- `bb home-status` for the same results in a terminal.

## How it works

The bb server runs the checks in parallel with timeouts, every minute in the
background and on demand. Nothing is restarted or changed, nothing leaves the
machine except the HTTP requests you configure.

## Requirements

macOS for `launchd` checks. Commands run without a shell, as the bb server
user.
