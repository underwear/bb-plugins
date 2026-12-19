A small control panel for Household, the service that runs your bots in their
own VMs.

## What you get

- Workspaces and their bots at a glance: state, model, CPU and RAM now.
- Restart, disable or enable a bot; look at its terminal screen and logs.
- The latest problems from Household's log.
- A badge in the sidebar when a bot is down.

## How it works

The bb server calls Household's `house` CLI over SSH (or locally). Only
restart, enable and disable change anything; everything else stays in
Household's own admin.

## Requirements

SSH access from the bb server's user to the account that runs Household.
