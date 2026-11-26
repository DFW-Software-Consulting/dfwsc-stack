# Install DFWSC Stack

DFWSC Stack is not published to npm. It lives in the private GitHub repository `DFW-Software-Consulting/dfwsc-stack`, so every route below needs access to that repository. Needs Node.js 22+; the project you install into can use any language. Claude project hooks run through Bash (Git Bash on Windows).

For a new teammate, [docs/quickstart.md](docs/quickstart.md) walks through one install and one first task with real output.

## Install from a clone

### 1. Get the source

```sh
gh repo clone DFW-Software-Consulting/dfwsc-stack ~/src/dfwsc-stack
git -C ~/src/dfwsc-stack checkout --detach <approved-commit-or-tag>
```

Use the commit or tag your team has approved; `main` may be ahead of what was checked.

### 2. Install into a project

From any directory, point `--project` at the project root:

```sh
node ~/src/dfwsc-stack/bin/dfwsc.mjs init --project /path/to/project --dry-run
node ~/src/dfwsc-stack/bin/dfwsc.mjs init --project /path/to/project
node ~/src/dfwsc-stack/bin/dfwsc.mjs doctor --project /path/to/project
```

`--dry-run` previews without writing. `--hosts auto|claude,codex,cursor,opencode` picks hosts; the default `auto` detects them from existing files (`CLAUDE.md`/`.claude`, `AGENTS.md`/`.agents`/`.codex`, `.cursor`/`.cursorrules`, `.opencode/opencode.json(c)`) and selects claude, codex and cursor when none is found. Per-host steps, files and removal: [Install per host](docs/installation.md#install-per-host).

In an interactive terminal `init` prints a short summary; piped output and `--json` print the full JSON result.

`init` refuses a project that another delivery gate already governs, and writes nothing. Uninstall the other gate first.

### 3. Set up in your AI chat

Reload the host in the project and approve its hook-trust prompt. Then, in the chat:

```text
/dfwsc Set up DFWSC for this project. Find the checks we already use in CI,
help me configure verification, and preserve our hooks and conventions.
```

`/dfwsc` belongs in the AI host, not the terminal. If it is unavailable, select the discovered `dfwsc` skill or say "Use the dfwsc skill to...". Installed files do not prove the hooks are active; see [Finish project setup](#finish-project-setup).

## Ask your agent

```text
Install DFWSC Stack in this project from my local clone at ~/src/dfwsc-stack.
Preview with init --dry-run, preserve our instructions and unrelated hooks,
then configure our real project checks and tell me whether this host actually
loaded the hooks.
```

Agent procedure: [agent-guided installation](docs/installation.md#agent-guided-installation). An isolated copy of `skills/dfwsc` is not enough: its methods and CLI are part of the same distribution.

## Install as a plugin

Plugin installation makes the methods available; project activation and check configuration are separate (`dfwsc activate` writes only `.dfwsc/config.json` and `.dfwsc/.gitignore`). The host owns plugin files and updates. Marketplace routes read the private repository, so they work only for accounts with access, and have not been qualified for DFWSC use; prefer the clone route above.

```sh
claude plugin marketplace add DFW-Software-Consulting/dfwsc-stack
claude plugin install dfwsc-stack@dfwsc-stack
codex plugin marketplace add DFW-Software-Consulting/dfwsc-stack
```

OpenCode has no plugin route here: run `init --hosts opencode`. Cursor's native plugin flow uses `.cursor-plugin/plugin.json`; local import can be restricted by team policy. If both a plugin and a project install exist, plugin hooks defer to the project installation.

## Finish project setup

```sh
node .dfwsc/engine/bin/dfwsc.mjs doctor
node .dfwsc/engine/bin/dfwsc.mjs onboard
```

`doctor` checks files, configuration and hook structure. `onboard` lists remaining setup steps and runs no project checks. Neither proves the host loaded or trusts the hooks.

## Updates and removal

Pull or check out the newer commit in the clone, then run `init --dry-run` and `init` again against the project, and reload the host. Updating the clone alone does not refresh `.dfwsc/engine` or the copied skills. Valid configuration and run records are preserved; customized managed files cause a conflict with no writes, so merge them before retrying.

```sh
node .dfwsc/engine/bin/dfwsc.mjs uninstall --dry-run
node .dfwsc/engine/bin/dfwsc.mjs uninstall
```

Uninstall removes owned, unmodified files and keeps run records under `.dfwsc/runtime/` and edited config; see [what stays](docs/installation.md#updating-conflicts-and-removal).
