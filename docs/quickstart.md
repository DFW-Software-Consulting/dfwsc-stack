# Quickstart

One install, one first task, and how to read `doctor`. Needs Node.js 22+ and a clone of the private repository (see [INSTALL.md](../INSTALL.md)). Output below is trimmed from real runs in a disposable git project; your paths and run ids differ.

## What it does

`init` copies skills and hooks into your project. When you send a request in your AI host, a prompt hook adds DFWSC context. When the agent finishes a reply, a stop gate checks it for evidence (checks run, limits, a visual) and rejects or re-prompts if it is missing. Records live in `.dfwsc/` in the project.

## 1. Install into a project

```sh
DFWSC=~/src/dfwsc-stack/bin/dfwsc.mjs     # your clone
cd /path/to/project
node $DFWSC init --hosts claude,opencode --dry-run
node $DFWSC init --hosts claude,opencode
```

Use `--hosts auto` (the default), or any of `claude,codex,cursor,opencode`. The dry run changes nothing:

```text
DFWSC Stack 0.11.0 — installation preview
Hosts: Claude Code, OpenCode
Would create 163 files, update 0, remove 0.
No files changed.
```

The real run:

```text
DFWSC Stack 0.11.0 installed
Hosts: Claude Code, OpenCode
Files: 163 created
Setup notes:
  - No verification commands are configured. Code playbooks (feature, bug-fix, ...)
    refuse to start until .dfwsc/config.json lists the project's real checks ...
  - Host hook trust and session reload are not verified. Restart/reload the host ...
Next:
  Reload your AI host and review any hook-trust prompt.
  In your AI chat, run:  /dfwsc Set up DFWSC for this project.
```

New in the project: `.dfwsc/` (engine, `config.json`, install manifest), `.agents/skills/dfwsc/` and `.claude/skills/dfwsc/`, `.claude/settings.json`, `scripts/claude-hooks/dfwsc.mjs`, `.opencode/plugins/dfwsc-delivery/index.js`, `.opencode/commands/dfwsc.md` and, for Claude Code and OpenCode, 13 `dfwsc-*` agents in `.claude/agents/` and `.opencode/agents/`. Commit them if the team shares them. `.dfwsc/.gitignore` already excludes `runtime/` and `runs/`. From now on you can use the project's own copy: `node .dfwsc/engine/bin/dfwsc.mjs <command>`.

If the project is already governed by another delivery gate, `init` stops and writes nothing: `Another delivery gate already governs this project (found <dir>/config.json). ... Uninstall the other gate first, then run init again. Nothing was written.`

## 2. Reload the host and set up checks

Reload your AI host in the project and approve its hook-trust prompt. Then type this in the AI chat (not the terminal; this step needs a live host):

```text
/dfwsc Set up DFWSC for this project. Find the checks we already use in CI,
help me configure verification, and preserve our hooks and conventions.
```

Checks are recorded in `.dfwsc/config.json` under `verification.commands`. If you skip this, a run falls back to the project's declared test command (below) or is refused.

## 3. Run a first task through the gate

In the chat, describe a small outcome: `/dfwsc Add a subtract(a, b) function to add.mjs.` The agent works through Scout, Build, Verify and Deliver and records a run. These terminal commands show the same machinery without a model. Ask the router, then start a run:

```sh
node .dfwsc/engine/bin/dfwsc.mjs route --goal "Add a subtract function to add.mjs"
node .dfwsc/engine/bin/dfwsc.mjs run start --goal "Add subtract" --playbook feature --criterion "subtract(5,3) returns 2"
node .dfwsc/engine/bin/dfwsc.mjs run status
```

`route` is advisory (`"playbook": "feature"`). `run start` prints, among other fields:

```text
"runId": "5e17374b-...", "status": "running", "stage": "scout",
"verificationSource": "declared by package.json scripts.test",
"verificationCommands": [ "test: npm test" ],
"testProof": { "required": true, "mode": "red", "status": "missing", ... }
```

A feature run must show a new test failing on the original code before it can complete (`run prove-red`). `run next` prints what the current stage needs; `run stop` ends a run you do not want.

The stop gate then checks the final reply. You can test a draft yourself:

```sh
echo 'Done. Added subtract.' > reply.txt
node .dfwsc/engine/bin/dfwsc.mjs check-reply reply.txt
```

```text
{ "ok": false, "characters": 21, "overBy": 0, "visual": false,
  "issues": [ "Include one compact relevant visual: a Markdown table, a mermaid block, ..." ] }
```

Exit code 1. A reply with a table passes (exit 0):

```text
{ "ok": true, "characters": 88, "overBy": 0, "visual": true, "issues": [],
  "send": "Send this text unchanged; the Stop gate counts the same way." }
```

Replies are capped at 1000 characters unless you say `expand` (one reply) or `limit off` (this chat) as its own message; `limit on` restores the cap. On Claude Code and Codex a rejected reply is blocked and the agent must correct it. On Cursor and OpenCode the gate re-prompts after the reply (see the OpenCode limits below).

## 4. Read `doctor`

```sh
node .dfwsc/engine/bin/dfwsc.mjs doctor
```

`doctor` prints JSON: `"ok"`, a `checks` list, and `activation`. Each check has a name, `ok` and a `detail`:

| Line | Meaning |
| --- | --- |
| `node`, `runtime location`, `config`, `manifest` | Node version, no symlinks under `.dfwsc`, config and manifest parse |
| `installed files` | Owned files match their recorded hashes (an edited one is named) |
| `claude hooks` (also `codex hooks`, `cursor hooks`) | `Configuration only; host trust and real-session activation are unverified.` The hook file is correct; it does not show the host loaded it |
| `opencode plugin` | `Plugin file matches this engine`; missing, edited or stale plugins are reported here |
| `opencode gate limitation` | Informational. OpenCode has no blocking stop hook, so the gate re-prompts after a reply and cannot veto it. It relies on the undocumented `experimental.idle` hook, which may change in any OpenCode release. The re-prompt was observed working once on OpenCode 2.4.1 in a non-interactive run (2026-11-25); it has not been confirmed in the interactive TUI or on other versions. |
| `opencode plugin load` | Informational. `not yet loaded by a real OpenCode (no .dfwsc/runtime/opencode-plugin.json)` until OpenCode starts in the project and the plugin writes that file |
| `opencode gate activity` | Informational. `no idle event received from OpenCode yet` until a reply ends in OpenCode; afterwards the last idle outcome and whether a correction was queued and settled. It reports what the plugin observed, not a live-model confirmation |

`"activation"` is `"unverified"` for every host after install. It does not change by running `doctor`; confirm a real prompt and stop in your host: one session where the prompt arrives with DFWSC context, one rejected-then-corrected reply.

## 5. Remove it

```sh
node .dfwsc/engine/bin/dfwsc.mjs uninstall --dry-run
node .dfwsc/engine/bin/dfwsc.mjs uninstall
```

To also remove the leftover run records and the empty directories `init` created, use `uninstall --purge`. It is irreversible, so preview it first with `uninstall --dry-run --purge`. It keeps an edited `.dfwsc/config.json` and anything not empty; see [installation](installation.md#updating-conflicts-and-removal).

Owned, unmodified files and hooks are removed. These stay: `.dfwsc/runtime/`, `.dfwsc/runs/`, `.dfwsc/.gitignore` while those exist, a `.dfwsc/config.json` you edited, and empty directories. Reload the host afterwards.

More: [per-host install](installation.md#install-per-host), [onboarding and recovery](onboarding-recovery.md), the OpenCode safety add-on (`addons/safety/README.md` in the DFWSC Stack source checkout).
