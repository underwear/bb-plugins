# bb-plugins

Small plugins for [bb](https://getbb.app).

| Plugin | What it does |
| --- | --- |
| [project-label](plugins/project-label) | Shows each thread's project and last activity time under its title in the sidebar. |
| [project-picker](plugins/project-picker) | Shows recent-project cards above the new-thread composer and keeps the composer locked until you pick one. |
| [parakeet-voice](plugins/parakeet-voice) | Local voice input: transcribes the microphone with parakeet-mlx on the server Mac, audio never leaves the machine. |
| [home-status](plugins/home-status) | A Home page in the sidebar: launchd services, HTTP endpoints, commands and free disk space on the server machine, 🟢/🟡/🔴 with the reason, checked every minute. |
| [household](plugins/household) | A small control panel for Household: workspaces and bots with their state, recent problems; restart, disable or enable a bot. |

## Install

Each plugin has its own release tags (`project-label/vX.Y.Z`,
`project-picker/vX.Y.Z`). Install with a semver range so
`bb plugin update` picks up new releases:

```sh
bb plugin install "git:https://github.com/underwear/bb-plugins.git@^0.1.0" \
  --subdirectory plugins/project-label --tag-prefix project-label/

bb plugin install "git:https://github.com/underwear/bb-plugins.git@^0.1.0" \
  --subdirectory plugins/project-picker --tag-prefix project-picker/
```

Update later:

```sh
bb plugin outdated
bb plugin update --all
```

Plugins are full-trust code that runs inside the bb server. Read the source
before you install.

## Develop

Clone the repo and install a plugin from its local path. bb rebuilds it from
the working tree:

```sh
git clone https://github.com/underwear/bb-plugins.git
cd bb-plugins/plugins/project-picker
npm install
bb plugin install "$PWD"
# after edits:
bb plugin reload project-picker
```

## Release

1. Bump `version` in `plugins/<name>/package.json` and commit.
2. Tag and push: `git tag <name>/vX.Y.Z && git push origin main <name>/vX.Y.Z`.

## License

[MIT](LICENSE)
