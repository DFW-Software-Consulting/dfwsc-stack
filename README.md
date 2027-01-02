# DFWSC Stack

Project-local engineering workflows for DFW Software Consulting across Claude Code, Codex, OpenCode, and OMP.

`dfwsc-stack` installs one portable set of delivery, context, verification, and review skills, plus native reviewer definitions for each supported agent host. OpenCode also receives a slash command and a safety plugin; Claude Code and Codex receive project hooks, and OMP receives a project-local safety extension that runs the same gate library.

## What it installs

```text
.dfwsc/
├── config.json
└── install-manifest.json
.agents/skills/                       # Codex
├── dfwsc/SKILL.md
├── dfwsc-context/SKILL.md
├── dfwsc-review/SKILL.md
├── dfwsc-ship/SKILL.md
└── dfwsc-verify/SKILL.md
.claude/
├── agents/dfwsc-reviewer.md
└── skills/                           # Claude Code
    ├── dfwsc/SKILL.md
    ├── dfwsc-context/SKILL.md
    ├── dfwsc-review/SKILL.md
    ├── dfwsc-ship/SKILL.md
    └── dfwsc-verify/SKILL.md
.codex/agents/dfwsc-reviewer.toml
.dfwsc/hooks/                         # Claude Code and Codex hooks; shared gate lib also used by OMP
.claude/settings.json                 # DFWSC hook entries merged in (created if absent)
.codex/hooks.json                     # DFWSC hook entries merged in (created if absent)
.opencode/
├── agents/dfwsc-reviewer.md
├── commands/dfwsc.md
├── plugins/dfwsc-safety/          # index.js (entry), plugin.mjs, and lib/, a committed mirror of .dfwsc/hooks/lib
└── skills/                           # OpenCode
    ├── dfwsc/SKILL.md
    ├── dfwsc-context/SKILL.md
    ├── dfwsc-review/SKILL.md
    ├── dfwsc-ship/SKILL.md
    └── dfwsc-verify/SKILL.md
.omp/
├── commands/dfwsc.md
├── agents/dfwsc-reviewer.md
├── extensions/dfwsc-safety.js
└── skills/                       # OMP (mirrors portable skills)
```

The skill bodies are identical across all four hosts and use portable `name` and `description` frontmatter. Platform-specific agent metadata stays in its native directory.

The publication workflow is `dfwsc-ship`, invoked as `/dfwsc/ship` where command
routing supports it, or by saying "ship this".

Additional portable methods include `dfwsc-impact`, `dfwsc-diagnose`,
`dfwsc-preflight`, `dfwsc-review-fixes`, optional `dfwsc-local-ci` and context templates
inside `dfwsc-context/references/`. They never auto-create project documentation.
`dfwsc-design` adds caller-first design and engineering, domain and failure-handling
references; see [portable engineering guidance](docs/engineering-guidance.md).
Selected method adaptations and MIT notices ship in
`.dfwsc/THIRD-PARTY-NOTICES.md` (also included under `templates/` in the package).

No provider, model, MCP, credential, or global client setting is installed. `.claude/settings.local.json` and `.codex/config.toml` are never read or written.

## Requirements

- Node.js 20+
- At least one supported client: Claude Code, Codex, OpenCode V2, or OMP
- A Git repository or project directory

## Install in a project

From a clone of this repository:

```sh
node /path/to/dfwsc-stack/bin/dfwsc-stack.mjs init --target /path/to/project --dry-run
node /path/to/dfwsc-stack/bin/dfwsc-stack.mjs init --target /path/to/project
```

Or directly from GitHub when your SSH key can access the DFWSC organization:

```sh
npm exec --yes \
  --package=git+ssh://git@github.com/DFW-Software-Consulting/dfwsc-stack.git \
  dfwsc-stack -- init
```

The installer detects common `package.json` and Makefile checks. Review `.dfwsc/config.json` and keep only commands valid for the project.

### Install into a repo

From a clone of this repository, run the installer against a specific repository (it defaults to the current directory; pass `--dry-run` to preview without writing):

```sh
./install.sh /path/to/your-repo
```

`install.sh` writes only inside the target repository (nothing under `~/.omp`, `~/.claude`, or `~/.local`), runs `init` followed by `doctor`, and prints where the gates are active. Launch `omp` from the repository root so it discovers `.omp/extensions/dfwsc-safety.js`.

### OMP-only install

For a project that only wants OMP, opt in explicitly:

```sh
dfwsc-stack init --target /path/to/project --omp-mode project --dry-run
dfwsc-stack init --target /path/to/project --omp-mode project
```

It installs `.omp/` (safety extension, command, reviewer, skills), `.dfwsc/hooks/lib/`, `.dfwsc/THIRD-PARTY-NOTICES.md`, the manifest and, if absent, `.dfwsc/config.json` with `completion.hosts: ["omp"]`. It installs nothing for Claude Code, Codex, OpenCode or `.agents`, and does not touch their files. An existing config is kept: if completion is enabled and its `hosts` list omits `omp`, `init` warns and `doctor` fails until you add it.

- The target must be the repository or linked worktree root (a non-Git directory is used as is). Commit the installed files.
- Launch `omp` from that root. Launched anywhere else, it runs with no gates and shows no warning.
- Later `init` runs, with or without the flag, stay OMP-only. To switch between this and a full install, `uninstall` first; the flag on a full install is refused with no project files changed. Before going back to a full install, add `claude` to `completion.hosts` in the kept config.
- Older CLI versions refuse a project installed this way; update them before using it.

## Use

Optional [frontend and handoff methods](docs/frontend-and-handoffs.md):
use `dfwsc-frontend` for new pages/redesigns and `dfwsc-resume` for checkpoints
and interrupted work. Neither requires permanent project documentation.
On request, `dfwsc-resume` also saves paused work to the gitignored
`.dfwsc/handoffs/` in the primary checkout, [kept until you delete it](docs/frontend-and-handoffs.md#saved-handoffs).
Ask to "greenlight" a plan settled in chat and `dfwsc-greenlight` saves it there as
one full prompt for a fresh agent; it builds and publishes nothing.
Say "I'm lost" or ask for a recap and `dfwsc-recap` gives one short card about the
current session, changes nothing and waits for you.
Ask to "wrap up" and `dfwsc-wrap` reports what is left without changing anything,
then runs only the cleanup actions you approve one by one.

- **Claude Code:** run `/dfwsc <request>` or let Claude load the skill when the request matches.
- **Codex:** mention `$dfwsc` in the request or select it through `/skills`.
- **OpenCode:** run `/dfwsc <request>`, mention `@dfwsc`, or let OpenCode load the skill when relevant.
- **OMP:** launch from the installed project/worktree root with extensions enabled (`dfwsc-stack launch omp -- ...` or `omp`). Use `/skill:dfwsc <request>`, ask to use `skill://dfwsc`, and delegate independent review via `task` with `agent: "dfwsc-reviewer"`. OMP discovery is project-root based; subdirectory launches are not supported. Init installs only project `.omp` assets and never changes global OMP files or sets `PI_CODING_AGENT_DIR`; raw OMP uses the target project's normal `.omp` discovery.

Each host can delegate review work to `dfwsc-reviewer`, which is restricted or instructed not to modify files according to that host's capabilities. On OpenCode its agent file is configured to deny every action by default and allow only `read`, `glob`, and `grep`, with `read` denied for `.env` and `.env.*` files (`.env.example` allowed). Edits, commands, subagents, questions, web access, MCP tools, and Code Mode are configured to be denied. `npm run check` verifies that policy statically from the file alone; it is not runtime proof of what OpenCode enforces after merging global and project configuration. The Claude reviewer file pins `model: Sonnet` and the Codex file pins `model = "gpt-5.6-sol"` (Codex names models by bare slug, as in its own `config.toml` and models cache; the hooks treat that slug as the approved `openai-codex/gpt-5.6-sol`) (the OpenCode file sets no `model`, so it inherits yours, and `npm run check` rejects any `model` key there because OpenCode requires `providerID/modelID`); the Claude and Codex files declare `tier: standard`, `preset: standard`, and `fallback: [small, high]`. The OpenCode file does not: OpenCode ignores unsupported agent fields (it logs `ignored unsupported agent fields`), so its tier policy lives only in `.dfwsc/config.json`. These pins are defaults you may edit; a reviewer request must stay inside any tier you configure under `delegation`. See the reviewer items under "Threat model and limits".

### Automatic updates when launching a host

From a trusted checkout (or an installed release containing this command), run:

```sh
node bin/dfwsc-stack.mjs setup-launchers
```

Setup creates an isolated user installation under `~/.local/share/dfwsc-stack`
and wrappers for the supported clients already on `PATH`. It does not replace
their binaries or edit any host configuration. Put its bin directory **first**
in your shell configuration, then open a new shell:

```sh
export PATH="$HOME/.local/share/dfwsc-stack/bin:$PATH"
```

Launching `opencode`, `claude`, or `codex` through these wrappers:

1. Checks this repository's latest stable GitHub Release at most hourly.
2. Downloads `dfwsc-stack-bundle.json`, checks its identity, tag, file paths and
   SHA-256 hashes, and atomically switches to the complete new CLI installation.
3. In the current Git repository, reads only `.dfwsc/install-manifest.json`. If
   the project's stack version is older than the installed one, it prints one
   line on stderr naming both versions. It never changes the project: no
   files are written, no lock is taken and the installer is not run. To apply
   the update, run `dfwsc-stack init` in a worktree or branch and commit the
   result. Unmanaged repositories, same or newer versions and unreadable
   manifests print nothing.
4. Replaces itself with the original client (`exec`), so its arguments, working
   directory, open file descriptors, stdin, environment, signals and exit code
   are the client's own. Steps 1 to 3 run first with no stdin and nothing on
   stdout, so they cannot consume piped input or add to the client's output.
   Ctrl-C (or another stop signal) during them cancels the launch instead of
   starting the client.

Install and authenticate the GitHub CLI (`gh auth login`) with access to
`DFW-Software-Consulting/dfwsc-stack`. Each GitHub request times out after five
seconds; failed checks are cached too. Any update error (a failed
release check, a busy update lock, a rejected bundle) prints a warning of its
own, in addition to the project notice, and the host still launches. When the
active stack version cannot run, the client still starts and one line names the
next step: `dfwsc-stack update`, or `setup-launchers` from your checkout when
the version cannot load at all. The first launch uses the locally bootstrapped
stack even if no release is available.

A downloaded CLI is run once with `--help` as a smoke check before it is
activated. A lock left by a crashed update whose process id has since been
reused by another process is never removed automatically. It is safe to remove
`~/.local/share/dfwsc-stack/update.lock` by hand only when no `dfwsc-stack`
launch or setup is running (check `ps`) and the process id in its
`owner-<pid>.json` file does not belong to one.

A release is only downloaded when its version is strictly higher than the
installed one; an equal version is never replaced by a download. Running
`setup-launchers` at an equal version switches the installation to the checkout
it was run from.

`dfwsc-stack update` forces an immediate release check. `DFWSC_NO_UPDATE=1 claude`
(or another host) skips both the release check and the project notice for that launch. Remove the PATH
line to disable wrappers; the original clients are untouched. Dead updater
owners are recovered automatically (unknown/live owners are never stolen).
A wrapper starts the client path captured at setup while it is still an
executable file. If the client has moved, it uses the first one found on
`PATH` (absolute entries only, skipping its own directory). If there is none it
prints one line naming the client and `dfwsc-stack setup-launchers` and exits
127. Without Node.js on `PATH` the update step is skipped and the client starts.
The only variable added to the client's environment is `DFWSC_LAUNCH_DEPTH`,
which stops a client shim that runs the next `claude` on `PATH` from looping
back into its own wrapper: the 21st nested start is refused with a message.

`setup-launchers` also honours `DFWSC_UPDATE_HOME`. It repairs a damaged
installation: an unreadable `current.json` is treated as absent, an active
version that is missing or no longer runs is replaced by the one being set up,
and an installed version directory that was edited or is incomplete is moved
aside (as `versions/.replaced-*`) and staged again. If `config.json` itself is
unreadable, setup still refuses to overwrite launchers it cannot prove it owns
and names the ones to remove. Setup can rediscover moved or newly installed
binaries and repair only unchanged, hash-owned launchers. Previously configured
executable hosts remain available when absent from the current shell's PATH.
Wrappers require Node.js 20+ on PATH for the update step.

**Upgrading from 0.3.0.** Launchers installed by 0.3.0 are not replaced by an
update, and they still call the active version through `dfwsc-stack launch`,
which keeps working but prints one line asking you to run `setup-launchers`.
Before starting any client, run `dfwsc-stack update` once, then
`dfwsc-stack setup-launchers`. If a client is started first, 0.3.0 updates the
checked-out project once, all or nothing per project: it edits that checkout, and
a single customized file that 0.4.0 also changes blocks the whole upgrade of
that project until you resolve it.

**Scope:** terminal launches through these wrappers only, in the repository
you start from. Desktop applications, absolute binary paths, shell aliases,
existing sessions, and hosts selecting another project via arguments do not
receive this guarantee. Codex may require `/hooks` re-trust after hook updates.
This updates the DFWSC stack, not the host applications themselves.

**Release trust:** hashes detect corruption, not a compromised publisher.
The fixed GitHub repository, its release permissions and HTTPS/`gh` authentication
are the trust boundary. No downloaded shell command or archive is executed.
The downloaded stack is executable code once activated, so anyone who can
publish a release in the repository can ship code to these machines. The release
workflow's tests and checks do not apply to a release created by hand. The
previous version pointer and version directories are retained; automatic
downgrades are refused.

**Publishing (maintainers):** increment `package.json` to a new stable version
and push its matching `vX.Y.Z` tag after review and verification. The release
workflow runs the tests and distribution check, builds the dependency-free JSON
bundle and publishes it as a GitHub Release asset. No published release means
there is no newer version for launchers to download.

## CLI

```sh
dfwsc-stack setup-launchers
dfwsc-stack update
dfwsc-stack launch <opencode|claude|codex> -- [HOST ARGS...]
dfwsc-stack init [--target PATH] [--dry-run] [--omp-mode project]
dfwsc-stack doctor [--target PATH]
dfwsc-stack verify [--target PATH]
dfwsc-stack verify-worktree [--target PATH]
dfwsc-stack status [--target PATH] [--json]
dfwsc-stack preflight [--target PATH] [--base REF]
dfwsc-stack pr-ready --repo OWNER/REPO --pr NUMBER [--deck-id ID] [--coderabbit auto|required|off]
dfwsc-stack pr-draft <status|record|ready|undo> --repo OWNER/REPO --pr NUMBER [--target PATH] [--confirmed]
dfwsc-stack rollback --operation UUID [--target PATH]
dfwsc-stack uninstall [--target PATH] [--dry-run]
dfwsc-stack upstream status [--target PATH] [--markdown]
dfwsc-stack upstream diff [--target PATH] [--markdown] [--advance-baseline]
dfwsc-stack review-record --verdict approved|rejected|blocked [--reason TEXT] [--finding TEXT]...
dfwsc-stack review-status [--target PATH] [--json] [--mode worktree|publication]
dfwsc-stack pr-watch <observe|wait|stop|status> --repo OWNER/REPO --pr NUMBER [--timeout-ms N --interval-ms N]
dfwsc-stack pr-watch observe --repo OWNER/REPO --pr NUMBER [--reset]
dfwsc-stack handoff save --kind plan|pause --name SLUG --from FILE [--target PATH]
dfwsc-stack handoff list [--target PATH]
dfwsc-stack handoff load --name ID [--target PATH]
dfwsc-stack capabilities
```

`dfwsc-stack --version` reports the installed CLI version. `capabilities`
returns a machine-readable probe for the review, watcher, handoff and draft
commands so older installed launchers can be rejected before invocation.

Pull requests opened by `dfwsc-ship` stay drafts until `pr-ready` passes for the
current head. `pr-ready` reports that as `promotable`, and `pr-draft` changes the
draft state, asking (`--confirmed`) before it touches one you set. The review bot
policy now defaults to `off`. A push made outside the stack is only caught on the
next ship or converge run. See [readiness and draft state](docs/pr-readiness.md#draft-state).

`review-status` exits nonzero for missing, stale, non-approved, or unavailable
approval evidence. Recording `rejected` or `blocked` succeeds when the record is
valid. Use `--mode publication` after `verify` for clean publication evidence;
the default mode is `worktree`. `--json` is supported on `review-status` (not
`review-record`). PR watching is opt-in; it stores only redacted snapshots.
Changed or terminal observations and normal timeout/stop return zero. Unknown
polling failures and invalid/not-found operations return nonzero. Watch epochs
allow concurrent waiters; `stop` applies only to the current epoch, and a later
observe automatically starts a new epoch. Use `observe --reset` to explicitly
supersede an active epoch; `--reset` is valid only with `observe`.

### Status

`status` is a read-only report for other tools. It always prints one JSON object (`--json` is accepted for clarity and is only valid on this command). It runs no project checks and writes nothing, including the git index.

```json
{
  "ok": true, "command": "status", "schemaVersion": 1, "stackVersion": "0.5.0",
  "target": "<git top level>", "head": "<full sha>",
  "installed": true, "configPath": "<path or null>",
  "gates": { "verificationBeforePush": true, "secrets": false, "pr": false,
             "completion": { "enabled": false, "hosts": null } },
  "records": {
    "publication": { "valid": true, "recordVersion": 1, "reason": "Verified at ..." },
    "worktree": { "valid": false, "recordVersion": null, "reason": "No worktree verification receipt exists." }
  }
}
```

- `installed` means a readable `.dfwsc/install-manifest.json` owned by `dfwsc-stack`, found next to the config the hooks would use (target top level, then the main worktree).
- `gates` use the hooks' own rules: a flag is on only when the config says `true`; absent means off. `completion.hosts` is `null` when not set.
- `records` reuse the push gate's check (`publication`) and the working-tree receipt check (`worktree`). `recordVersion` is the record file's `schemaVersion`, or `null` when there is no readable record.
- `recovery` is a bounded, read-only view of installer journals and lock ownership. It distinguishes pending, completed, rolled-back, corrupt, temporary and foreign-worktree records, includes safe relative affected paths and a next action, and never removes, replays or marks a record successful.
- Exit 0 with `ok: true` whenever the state could be read, including when the stack is not installed, a gate is off or a record is invalid. Exit 1 with `ok: false` and an `error` string when it could not: not a git repository, no commit yet, or a malformed config.

### Upstream watch

`dfwsc-stack upstream status` reads `.github/upstreams.json` and reports stable JSON
states for CYC and CraftStack. It never copies upstream code, stores tokens, adopts
changes, or opens pull requests. CraftStack requests require the narrowly scoped
`CRAFTSTACK_GITHUB_TOKEN` environment variable; no other token variable is used.
Use `--markdown` for a workflow summary. The first successful run is
`baseline-required`; advance it explicitly with:

```sh
dfwsc-stack upstream diff --advance-baseline
```

Baseline advancement is atomic and never occurs during `status` or the scheduled
workflow. Compare responses with 100 or more files, or with a continuation marker,
are reported as `partial`; `upstream diff --advance-baseline` refuses partial
comparisons, so manual review and recovery are required. Review watched paths and
local mappings in `.github/upstreams.json`; the baseline is stored at
`.github/upstream-baseline.json`. A corrupt baseline is rejected rather than
replaced. If a baseline SHA is gone, manually remove `.github/upstream-baseline.json`,
run `upstream diff --advance-baseline`, then review and commit the new baseline.
Baselines are never adopted automatically, and this process never opens a PR.

### Verification stamps

Hosted PR readiness is separate from local verification. See
[head-bound PR readiness](docs/pr-readiness.md) for CI, required checks and
current-head review evidence. The read-only command never merges or writes a stamp.

`verify` runs every command in `.dfwsc/config.json`. If all checks pass and the Git working tree is clean, it records a stamp for the current commit under Git's private metadata directory.

`verify-worktree` runs the same checks on dirty implementation work and writes a
separate receipt. Completion hooks can recognize it; push/PR gates cannot.
No commit is needed for a verified handoff. A later edit invalidates new evidence.
New evidence compares source, HEAD, index, and config before/after checks.
Publication stamps retain schema 1 with additive evidence fields so already-installed
readers remain compatible. New readers strictly validate those fields when
`mode` is `publication`; legacy stamps without `mode` retain their original
guarantees. Dirty receipts use schema 2, and earlier schema-2 publication receipts
remain readable by the new runtime. Older installed readers check only the
legacy HEAD/config contract, not the additive evidence fields.
Failed attempts invalidate the corresponding prior evidence before running.

Commands may be legacy shell strings or direct checks such as
`{"id":"unit","executable":"node","args":["--test"],"timeoutMs":120000}`.
Structured argv is not shell-interpolated. Output spools to temporary files,
returning the final 64 KiB per stream with truncation disclosed; exit, signal,
spawn error and timeout are distinct. Legacy strings retain shell semantics and
a 30-minute timeout. Check output is returned to the caller but is not persisted
in receipts. Autodetection prefers Make for same-named targets, retains independent
npm checks, and collapses only literal Make `check` prerequisites or explicit npm
check chains. An opaque script named `check` never silently substitutes for tests.

Working-tree snapshots include tracked and nonignored untracked files, file modes, index state,
and symlink targets, not symlink referents. Declared extra inputs cannot themselves
be symlinks (name a real local file instead). Submodules, special files, symlinked
input parents, more than 20000 files, files over 32 MiB, or totals over 256 MiB
fail closed for dirty snapshots. Git-reported opaque untracked nested repositories
are separate projects: their path is covered, but their inner content is excluded
and must be verified in that project's own repository. The isolation regression
uses a sibling linked worktree, not an opaque directory inside the source root.

Plain publication verification preserves support for clean repositories with large
tracked files and submodules: HEAD and index bind committed content and gitlink
SHAs, and Git must report a clean tree before and after checks, including all
nonignored untracked files. Submodule cleanliness honors the project's Git ignore
policy for backward compatibility: explicitly excluded submodule working-tree
content is not attested. Default dirty-submodule state still blocks publication.
Only explicit extra inputs are
content-hashed in that mode; dirty snapshot limits do not apply to clean tracked
content. `verification.inputs` lists additional repository-root-relative
files (including ignored inputs); missing declared files fail. Ignored dependencies
and environment files are otherwise excluded. Environment variables, external
services, dependency state, freshness/expiry, and transient changes reverted before
the final snapshot are not proven. Receipts use atomic replacement under per-worktree
Git metadata and are local guardrails, not signed attestations. Pre-tool publication
checks reject dirty trees even with a valid working receipt.

When the target is the root of a linked Git worktree that has no `.dfwsc/config.json` of its own (the directory is usually untracked, so worktrees do not carry it), `verify` uses the main checkout's config, as the hooks do, and reports it as `configSource`. The stamp is still written for the worktree. A worktree with its own config uses that one. Targets that are subdirectories get no fallback.

The OpenCode safety plugin blocks `git push` and `gh pr create` when `safety.requireVerificationBeforePush` is `true` and the current clean commit has no matching stamp. A changed commit, verification config, or working tree invalidates the stamp.

Run verification after committing and before pushing:

```sh
dfwsc-stack verify
git push
```

The plugin also rejects force pushes, hook bypasses, destructive Git commands, direct pushes to the default branch (`main`, `master`, the push remote's default branch, or `safety.protectedBranches`), and configured unsafe database, delegation, public-text, or read-limit operations.

### Safety gates by host

The table below describes implemented gate paths, exercised in disposable
simulations—not live client certification. See the [qualified capability matrix](docs/host-capabilities.md)
and [manual acceptance](docs/host-acceptance.md). All live client/surface trials
remain pending; workflow intent is portable, enforcement is host-specific.

The gate library runs in the OpenCode plugin, in OMP's project-local extension
`.omp/extensions/dfwsc-safety.js` (`tool_call`, `session_start`, and
`session_stop`), and as `sh -c` hooks registered for `PreToolUse`, `Stop`, and
`SessionStart` in `.claude/settings.json` (Claude Code) and `.codex/hooks.json`
(Codex). Existing entries in those files are preserved; only DFWSC entries are
added, updated, or removed. OMP uses files in `.omp/` and needs no settings merge.

| Gate | OpenCode | Codex | Claude Code (CLI and desktop) | OMP |
| --- | --- | --- | --- | --- |
| Destructive Git, force push, hook bypass, push to the default branch (`main`/`master`, the remote's default, `safety.protectedBranches`), `push --all`/`--mirror` | blocks | blocks (Bash) | blocks (Bash) | blocks (agent `bash`) |
| Pull request merge (`gh pr merge`, GitHub API merge and auto-merge calls); always on | blocks | blocks (Bash) | blocks (Bash) | blocks (agent `bash`) |
| Publishing a prototype (`git push` of a `prototype/*` branch, `gh pr create` from one); always on | blocks | blocks (Bash) | blocks (Bash) | blocks (agent `bash`) |
| Verification stamp before push or PR | blocks | blocks (Bash) | blocks (Bash) | blocks (agent `bash`) |
| Linked-worktree requirement (opt-in) | blocks | blocks (Bash, `apply_patch`) | blocks (Bash, edit tools) | blocks (agent `bash` and supported local edit calls) |
| Public Git text, shared database, subagent, read limits (opt-in) | blocks | blocks (Bash, `Agent`, MCP); no read tool | blocks (Bash, `Agent`/`Task`, MCP, `Read`) | blocks public Git text in `bash`, SQL tools, `task`, and `read` |
| Secrets and PR gates (opt-in) | blocks | blocks | blocks | blocks (agent `bash`) |
| Completion gate on `Stop` (baseline from `SessionStart`) | n.a. | off by default; blocks (re-prompts the agent) when `safety.completion.hosts` includes `codex` | blocks a stop with unverified changes | off by default; blocks `session_stop` when `safety.completion.hosts` includes `omp` |
| Delegation / primary-session edit gate | blocks | n.a. | n.a. | `safety.subagents.requireDelegatedEdits` blocks supported primary-session local edits; stack model-routing pools are not enforced on OMP |
| Code Mode (`execute`) and automations | disabled in `opencode.json`; plugin denies automation tools, `execute` code that uses them, and HTTP calls to the automation route | n.a. | n.a. | n.a. |

Claude desktop parity with the CLI is unverified: it reads the same project settings file, but the hook behavior there has not been confirmed.

### OMP scope and limits

Commit the installed `.omp/` files and `.dfwsc/hooks/` with the stack if linked
worktrees or other clones need them. OMP discovers project extensions from the
session's starting directory, not from parent directories. The extension reads
config using the session's working directory, with the shared main-worktree
config fallback when applicable. Start a new session after installing or updating
the stack. OMP does not ask for per-directory trust before loading extensions;
run it only in trusted projects.

The extension handles `tool_call` (pre-tool shell, edit, read, MCP and task
gates), `session_start` (records the completion baseline), `session_stop`
(OMP's awaited main-session stop hook, which can return a block decision), and
`input` (clears a session's blocked-stop state when the user submits a new
prompt). After a completion block, the next stop for that session is passed to
the completion gate as active and allowed once, so the handoff advice can end
the turn; the flag resets on an allowed stop, a new user prompt, or a new
session. Completion is opt-in per host: it runs only when
`safety.completion.enabled` is true and `safety.completion.hosts` includes `omp`
(or omits `hosts`, which means every host). New full installs list `claude` only,
matching Codex's default-off behavior; new [OMP-only installs](#omp-only-install) list `omp`. OMP does not inject the context index
into model context and has no blocking hook for subagent sessions; response
handback guidance remains skill instruction.

When a user-level global OMP safety bridge sets the shared gate-owner marker
(`Symbol.for("dfwsc.omp.gate-owner")` with `{ owner: "global-bridge" }`), the
project-local extension checks it at event time and becomes a no-op, letting
every gate pass through so the two sets do not double-run. It emits at most one
non-blocking notice per session that it deferred, when the UI supports notices;
otherwise it stays silent. The marker is trusted at event time with no liveness
check on the bridge's handlers: if a bridge sets it and is then suspended,
unloaded or fails, per-repo gates stay no-ops until the marker is cleared.
Disabling a bridge that leaves the marker set therefore does not restore
enforcement in the running OMP process; clear the marker (which resumes
enforcement on the next event without reloading) or restart OMP. Without the
marker it enforces normally. Global-wins is deliberate: a global bridge covers
every repository, while the project extension remains the portable default for
teammates who have none.

Coverage is for agent `bash` and local `write`, `edit` and `apply_patch` calls
using supported path, sloppy, hashline and patch payloads. When a file gate is
enabled, use a plain filesystem path if an alias cannot be resolved safely.
Agent messages and process I/O are not treated as file edits. The extension does
not cover user shell commands, direct subprocess/filesystem calls from `eval`,
staged AST edits, or tool surfaces that do not route through `tool_call`/local
edit tools. Native GitHub/GitLab write tools and bypass tools (`eval`, `debug`,
`ssh`, `ast_edit`, mutating `lsp`) are denied; documented read-only operations
are allowed. The stack's delegation model pools map Claude/Codex/OpenCode
selectors and have no OMP mapping, so model-routing resolution is not enforced
on OMP; OMP's own `task.perCallModel` and agent configuration govern it.
`safety.subagents.requireModel`, `requireAcceptanceCriteria` and
`requireDelegatedEdits` are enforced.

The OMP reviewer requests `read`, `grep`, and `glob` as built-ins, and no MCP
servers (`mcp: none`). When active, the extension additionally denies other tool
calls by that named reviewer, except its structured `yield`. This is not a
sandbox or a secret boundary. `--no-extensions`, disabling the extension, or a
missing or unloadable extension entry removes these protections. If the extension
itself loads but its shared library does not, Git/gh and SQL calls are blocked
and ordinary calls proceed.

### OpenCode Code Mode and automations

OpenCode's `execute` tool (Code Mode) can schedule shell commands through `tools.automation`, which the plugin's shell checks never see. `init` therefore sets two keys in the project-root `opencode.json`: `"automations": false` and `"tools": {"execute": false}`. Both are needed: with only `tools.execute: false`, OpenCode exposes `automation_*` as direct tools. Code Mode is disabled by design.

- A missing file is created; an existing file only gains the missing keys, keeping its formatting. Reinstall changes nothing.
- A conflicting value (`automations: true`, `tools.execute: true`, a non-boolean, or a non-object `tools`) in `opencode.json` or `.opencode/opencode.json`, or any root `opencode.jsonc`, is never edited. `init` reports a conflict saying the bypass stays open, and `doctor` reports status `conflicting` and exits non-zero.
- Commit `opencode.json` with the other installed files: linked worktrees only get it from Git.
- `uninstall` removes a key only if install added it and it still holds `false`; it deletes the file only if install created it.
- Plugin backstop (any config, no safety flag needed): tool ids `automation*` are denied, as is `execute` code matching `tools.automation` or `experimental/automation`. The shell rule denies `curl`, `wget`, `http`, `httpie` or `opencode api` with an argument containing `experimental/automation`; `grep`, `cat`, `git` and other paths are allowed.

### Delegation configuration

Subagent requests resolve to an approved model. `safety.delegation` (or a top-level `delegation`) in `.dfwsc/config.json` accepts:

| Key | Value |
| --- | --- |
| `enabled` | `false` turns the policy off; otherwise it applies once any other key is set |
| `role`, `tier`, `preset`, `model`, `override` | one non-empty string each |
| `fallback` | array of tiers; a resolution fallback, not a runtime retry (see below) |
| `roles`, `presets` | objects keyed by role or preset name, each holding `tier`, `preset`, `model`, `override`, `fallback` |
| `overrides` | object mapping a role, preset, or model to an approved model |

Approved models by tier (case-insensitive; stored in canonical case):

| Tier | Models |
| --- | --- |
| `high` | `Astra`, `Fable` |
| `standard` | `openai-codex/gpt-5.6-sol`, `Sonnet` |
| `small` | `opencode-go/subq-savant-1.4-free`, `Haiku` |

Presets map to tiers: `high` and `careful` to `high`; `standard` and `default` to `standard`; `small` and `fast` to `small`. The role `review` or `dfwscReviewer` means `reviewer`.

Resolution precedence: a configured `override` (role, then preset, then top-level, then model-keyed) wins; otherwise the requested model, tier, or preset, then the configured ones, then `fallback`, then `standard`. `fallback` is resolved once, deterministically, with no retry: its first tier is used only when no model, tier, preset, or override selects one, and later entries are kept as declared order only. Nothing retries a failed or unavailable model at runtime. A configured tier or preset is policy: a request outside it is denied, and a request that conflicts with a configured `override` is denied, never silently replaced. A configured `override` is paired per host exactly like a configured `model`: it maps to the calling host's member of its own tier (Claude runs `Fable` for an `Astra` override; Codex and OpenCode run `openai-codex/gpt-5.6-sol` for a `Sonnet` override), so the host's paired model is always a compatible request and only a genuinely different model conflicts. Codex runs only the bare standard slug, so on Codex an explicit `gpt-5.6-sol` is the only enforceable model: `openai-codex/gpt-5.6-sol` is denied with the hint `gpt-5.6-sol`, and the high and small models (`Astra`, `opencode-go/subq-savant-1.4-free`, bare or prefixed) are denied because those tiers cannot run on Codex. A model outside the approved list is denied. A reviewer request with no model resolves to the model its host's reviewer definition pins (`Sonnet` on Claude Code, `openai-codex/gpt-5.6-sol` on Codex) when the configured policy allows that model; if policy selects a different model, the Claude Code and Codex hooks deny and ask for that model explicitly, because they cannot inject it. A model-less request of any role resolves to the calling host's own member of the resolved tier (Claude Code: `Fable`, `Sonnet`, `Haiku`; Codex and OpenCode: `Astra`, `openai-codex/gpt-5.6-sol`, `opencode-go/subq-savant-1.4-free`), so a deny hint never names another host's model. The approved pools are cross-host equivalence pairs: `Astra`/`Fable` (high), `openai-codex/gpt-5.6-sol`/`Sonnet` (standard), `opencode-go/subq-savant-1.4-free`/`Haiku` (small). A `model` configured at the top level, under a role, or under a preset is resolved explicitly through that pairing: it is honored when it is the calling host's own model and mapped to the host's pair otherwise (for example configured `Fable` on Codex resolves to `Astra`, `Sonnet` on Codex to `openai-codex/gpt-5.6-sol`, `openai-codex/gpt-5.6-sol` on Claude Code to `Sonnet`), and the tier never changes. A configured `override` is used as written. A model named in the request is used as written only when it is the calling host's own pool member; naming the other side of a pair (for example `Fable` or `Sonnet` on Codex, `Astra` or `gpt-5.6-sol` on Claude Code) is denied with the host's pair as the hint, never silently replaced. Codex runs only bare OpenAI slugs, so only the standard tier runs there (the deny hint names `gpt-5.6-sol`); a high or small tier on Codex is denied with a message saying so, since `Astra` and `opencode-go/...` are not Codex slugs. On OpenCode the high tier cannot run: both its models are bare names and OpenCode requires `providerID/modelID`, so the high tier is denied with a message saying so (use the standard or small tier). A bare model slug such as `gpt-5.6-sol` is accepted as its provider-prefixed approved model. OpenCode injects the resolved model into the `subagent` tool input (its `execute.before` hook runs before the tool reads `model`), and skips delegation resolution for resumed sessions (`sessionID`). OpenCode only accepts a `model` of the form `providerID/modelID[#variant]`, so on OpenCode the bare names `Astra`, `Fable`, `Sonnet`, and `Haiku` are refused with a message rather than injected or forwarded; use the provider-prefixed models there.

Invalid configured values fail closed. A wrong-shaped block or entry (for example `roles: "x"` or `enabled: "false"`), an unknown key (`teir`, `roles.reviewer.modle`), a misspelled tier, preset, model, override, or fallback entry, an unknown preset name under `presets`, an `overrides` key that is not a preset, a configured role, `reviewer`, or an approved model (`overrides.reviewr`), and keys that would collide after normalization are reported by `doctor` and `init` as `path: reason`. Both `delegation` and `safety.delegation` are checked, so one invalid block is never bypassed by a valid other one; every subagent request is denied until it is fixed, and the denial names the offending paths. Scope: an invalid delegation block fails only delegation (subagent requests); it does not mark the config malformed, so unrelated git and `gh` gates keep working. Any other invalid value still blocks mutating git and `gh pr` commands as described below. When both blocks are valid, a top-level `delegation` takes precedence over `safety.delegation` (the latter is ignored, not merged). `init` normalizes valid values inside each block: the `role`, `tier`, `preset`, `model`, `override`, and `fallback` fields (for example `review` to `reviewer`, `sonnet` to `Sonnet`) and `overrides` keys that name a preset, a reviewer alias, or a model. Keys under `roles` and `presets` are kept as written, and `overrides` keys that would collide are left as written. `init` never deletes an invalid value; it keeps it as written and warns: `Delegation config: delegation.tier: unsupported tier "standrad"; use high, standard, small (kept unchanged; delegation requests are denied until fixed)`. A second run changes nothing.

Each resolved request is announced as `Delegating: <role> → <model> (<tier>)`, with `unspecified` when no role was named.

### Gate configuration

Gates read `.dfwsc/config.json` under `safety`. A new install writes explicit values; `init` leaves an existing config's gate settings as they are, so an older install keeps whatever it had and missing keys take the default below. The only rewrite of an existing config is the delegation normalization above, which touches nothing else.

| Key | New install | Missing key (old install) |
| --- | --- | --- |
| `safety.requireVerificationBeforePush` | `true` | off |
| `safety.secrets.enabled` | `true` | off |
| `safety.pr.enabled` | `true` | off |
| `safety.completion.enabled`, `safety.completion.hosts` | `true`, `["claude"]` | off; when enabled with no `hosts`, every host |
| `safety.requireLinkedWorktree` | not set | off |
| `safety.protectedBranches` | not set | only `main`, `master` and the remote's default |
| `safety.publicText`, `safety.sharedDatabase`, `safety.subagents`, `safety.readLimits` | not set | off |

`safety.protectedBranches` is an array of non-empty branch names that direct pushes may not update. It only adds to `main`, `master` and the push remote's default branch; it never removes them, and a malformed value blocks every `git push` until fixed. The remote's default branch is read from the local `refs/remotes/<remote>/HEAD` (for the push remote, falling back to `origin`); pushes by URL or path use only `main`, `master` and the config list. If that ref is unset (a manually added remote) a named push to a non-`main`/`master` default branch is allowed, so run `git remote set-head origin -a` or list the branch in `safety.protectedBranches`. That is different from a probe error (git missing, timeout, or any failure other than "unset"): a push that needs the probe is then denied, naming the cause. Refspecs with a wildcard or other non-literal destination (`refs/heads/*:refs/heads/*`) are denied. If the directory the push runs in cannot be resolved (dynamic `cd`/`-C`, `GIT_DIR`) a push that needs the probe is denied with that cause; a leading `~`/`~/` in `cd`/`-C` is expanded, and URL-remote or tags-only pushes need no directory. `git push --all` and `--mirror` are always blocked because they update the default branch.

`safety.requireLinkedWorktree` rules: in the primary checkout (or on the default branch) every mutating Git command is denied, including `git worktree remove|prune|move|repair|lock|unlock` and `git remote add|rm|remove|rename|set-url|…`; the only exception is `git worktree add`, whose destination must be a literal direct child of `<primary>/worktrees/` (no variables or substitutions, never inside the repository's git directory). Read-only commands (`git status`, `log`, `diff`, `worktree list`, `remote -v`, …) are always allowed. File edits are judged by the worktree that holds the target: an edit in the primary checkout is denied, and so is a symlink that resolves into the primary checkout or another repository; a symlink inside a linked worktree that resolves inside that same worktree (for example `CLAUDE.md` -> `AGENTS.md`) is allowed.

Config is found at the git toplevel of the working directory first, then the main worktree root, then the project root. A config that exists but is not valid JSON blocks mutating Git and `gh pr` commands until fixed.

Explicit malformed policy values also use that failure behavior; missing optional
keys keep legacy defaults. Diagnostics name invalid fields and warn on unknown
policy keys. Empty commands are unconfigured, not verification-ready.
Hook inspection accepts the generated matcher or universal `*`/`.*`, not arbitrary
regex equivalents. File inspection establishes configuration, never live activation.

The optional SQL guard accepts a bounded subset, rejecting multi-statement writes,
CTEs, subquery writes, unknown read-side function calls and indirect procedures/dynamic SQL.
Basic read predicates and the standard `count`, `sum`, `avg`, `min`, `max`
aggregates are supported. This assumes their ordinary read-only SQL semantics.
Unsupported dollar quotes, executable/dialect comments, aliases and non-simple
write targets, backslash-escaped quoted tokens, complex/escaped bracket tokens,
nested comments, lone carriage returns and ambiguous `--` boundaries are rejected
rather than interpreted. Literals/comments cannot
supply a write's `WHERE`. Schema keyword detection remains conservative (including
quoted text). Unsupported dialect constructs may be denied; this does not prove
row-level authorization, bounded row counts, or safe query semantics.

### Failure behavior

- Commands that mention `git` or `gh` fail closed: if the hook script or Node.js is missing, or the gate itself errors, the command is blocked with a message on stderr.
- Everything else fails open: the tool call proceeds.
- `Stop` and `SessionStart` never block because of an internal error; the completion gate blocks only on a real unverified change.
- Linked worktrees do not contain the untracked `.dfwsc` directory, so the hook wrapper falls back to the main worktree's copy before using the failure behavior above.

- If the hook script runs but crashes (any exit status other than 0 or 2), `PreToolUse` blocks only when the input mentions `git`/`gh` or is empty; otherwise it proceeds. `Stop` and `SessionStart` proceed with a warning.

### Threat model and limits

The gates guard against agent mistakes and common wrappers, not deliberate obfuscation. They are best-effort guardrails, not a security boundary.

- Anything involving `git` or `gh` that the parser cannot fully resolve is denied.
- Dynamic commands with no literal `git`/`gh` text, such as `eval "$X"` or `bash -c "$(...)"`, are not inspected.
- Edits written through the shell (redirects, `sed -i`, scripts) bypass the edit gate.
- Git text quoted inside another command, such as an `echo`, is treated as a Git command and denied, unless the whole command line is recognised as harmless (`.dfwsc/hooks/lib/harmless-command.mjs`). That check never judges one command of a line on its own: one unrecognised word, option or command anywhere keeps the text scan on for the entire line. Parsed commands (a real force push) and agent credit are always checked.
  - Commands recognised: `grep`, `rg`, `cd <path>`; `git [-C <path>] [--no-pager]` with `status`, `log`, `show`, `diff`, `grep`, `rev-parse`, `ls-files`, `add` or `commit` (with a message); `gh pr|issue create|edit|comment` with a title or body. Each has a fixed list of options; an option that can run a program, open an editor or write a file is not on it.
  - Grammar: commands joined by `&&`, `;`, newline, or `|` into `head`, `tail`, `wc`, `cat`, `grep` or `rg`; bare, single-quoted or double-quoted words; `2>&1` and redirects to `/dev/null`; one quoted heredoc fed to `git commit -F -` or `gh ... --body-file -`. Substitutions, variables, globs, backslashes outside single quotes, tabs, `!`, glued quotes (`'it'\''s'`), `||`, `&`, groups, nested shells and any other redirect are not recognised.
  - Still denied when the text names a guarded command: `git commit -m "$(cat <<'EOF' ...)"` (use `git commit -F - <<'EOF'`), `npm test && git commit -m "..."` and `git commit -m "..." && git push` (run them as separate commands), and writing a file through the shell (use the editor tool).
  - It assumes `bash`, `zsh` or `sh`, and trusts what was set up before the command: Git config and hooks, `PATH`, shell aliases and functions. A hook or config that executes a commit message is not detected.
- The secrets gate scans known token families and bounded common credential names (including multi-part names such as `MYSQL_ROOT_PASSWORD`) in quoted JSON and unquoted YAML, INI and environment assignments. It skips values that are wholly a variable or `{env:NAME}` reference, exactly `$(gh auth token)`, an obvious placeholder (`your_token_here`) or a GitHub token whose body counts up in consecutive characters. Comments, URL/function expressions and ordinary code lines are not credential assignments. Other lookups (`pass`, `op read`, `cat <path>`, `gh auth token --hostname ...`) take an argument a literal secret could ride in, so they are still denied. A repeated-character or realistic token is still denied.
- Secret scans read the content of nonignored untracked text files up to 1 MB. Nested repositories (listed by Git as `dir/`), binary files, files over 1 MB and unreadable files are skipped, not refused: their content is not scanned, but their names still go through the `.env`/key-file name rules. A scan that cannot run at all (failed `git diff`/`ls-files`, a configured external diff driver) still refuses the commit. Git diff scans disable external command drivers with `--no-ext-diff` and `--no-textconv`; no `diff.<driver>.external` configuration key is assumed.
- The secrets gate does not scan these obfuscations or layouts: lines over 1 MiB (only the first and last halves are scanned); multi-line values (backslash continuations, YAML block scalars, a value on the next line); shell-escaped blanks inside a value; values glued to a command substitution `$(...)`; values that start with `{`, `[` or `(`; credentials embedded in unquoted URLs; and string concatenation of short pieces.
- A backtick value that reads as a shell command (a lower-case word followed by arguments, such as `gh auth token`) is treated as command substitution and allowed, so a space-separated passphrase in backticks that starts with a lower-case word is not caught.
- A credential value longer than 512 characters is denied even when it is benign, because only the first 512 characters of a value are judged.
- The secrets gate does not deny unresolved segments.

- `eval "$X"` and `bash -c "$(...)"` with no literal `git`/`gh` text are not inspected.
- Script files (`sh x.sh`, `source`, `sh < file`) are not read.
- Git-config aliases, `gh` aliases and `$G commit` style indirection are not seen.
- The parser assumes each command succeeds: `false && cd X; git ...` is judged at `X`.
- `echo`, `printf`, `grep`, `rg`, `cat`, `ls`, `wc`, `head`, `tail` and `test` are treated as not running their arguments.
- `git push --all` and `--mirror` are blocked. `push.default=upstream` is not fully modeled.
- The secrets gate does not deny unresolved segments.
- The completion gate does not see uncommitted content inside a submodule, hashes only the first 5000 untracked files (sorted), fingerprints untracked files over 5 MB by path and size only, and marks a diff over 32 MB as failed rather than hashing it.
- The pull request gate compares against the local remote-tracking ref; if the branch was pushed from elsewhere, run `git fetch` first or the gate reports it as not pushed.
- Edits to files outside any git repository are allowed.
- Code Mode and automations (OpenCode): the HTTP route `/api/experimental/automation` was only confirmed blocked when scoped to the project directory; an unscoped request is not covered by `opencode.json`, and the shell rule only sees literal HTTP-client commands.
- Environment config (`OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`) can override `opencode.json`; `doctor` inspects what they set (conflicting if they turn automations or Code Mode on, unknown if unreadable) but cannot stop them.
- `opencode.json` is a normal tracked file: until it is committed, linked worktrees and fresh clones do not have it.
- A user-set conflicting value is left in place (never overwritten), so the bypass stays open until it is fixed by hand.
- Aliasing `tools` into another variable inside `execute` code (`const t = tools; t.automation`) is not caught by the backstop; the config setting is the primary defence. Direct, multi-line, bracket, optional-chain and destructured access is matched.
- With `execute` disabled, OpenCode exposes `opencode_*` management tools (worktree, session, models) as direct tools; they pass through the hook as unknown tools.
- OpenCode reviewer policy: `npm run check` evaluates only the shipped agent file using the documented V2 rule order. It does not model global or project rules, `agents.dfwsc-reviewer` overlays, policies, or saved approvals, and has not been confirmed against a running OpenCode. Observe the loaded agent before relying on it.
- OpenCode reviewer secrets: the `.env` rules apply to `read` only. The V2 docs check `grep` against its search pattern, not the files searched, and `glob` lists file names, so these rules may not keep `.env` contents or names out of search results (not yet confirmed at runtime). Other credential files (keys, `*.pem`, service account JSON) are readable. The reviewer is not a secret-handling boundary.
- OpenCode reviewer reach: `external_directory` is denied, so the reviewer may be unable to read paths outside the session's location and its worktree (for example the main worktree's `.dfwsc/config.json` when working in a linked worktree). It cannot run `git`, so the coordinator must supply diffs, check output, and PR metadata. Whether this leaves enough access for real reviews has not been confirmed at runtime.

- Pull request merges: the gate denies `gh pr merge` (except `--help` and `--disable-auto`), GitHub API writes to a pull request or branch merge endpoint, and the merge, auto-merge and merge-queue GraphQL mutations, through `gh api`, `curl` or `wget`. No setting turns it off; a person merges. It does not see merges made in the browser, through MCP or other non-shell GitHub tools, by auto-merge already configured on GitHub, in script files, through `gh` aliases or Git aliases, with a GraphQL query or body held in a shell variable or read from a file or a pipe, to a fully dynamic URL or a `curl`/`wget` URL whose host is a variable, by commands run inside a container (`docker exec ... curl ...`), through `git rebase -x`, or by other HTTP clients. A script the parser cannot read (a dynamic `bash -c` or `eval`, a pipe into a shell) is judged by its text, so it can be denied for only reading or naming a merge.
- Prototype branches: the `prototype-share` rule denies an agent `git push` or `gh pr create` that it can tell publishes a `prototype/*` branch; deleting a remote one is allowed. No setting turns it off, so a project that uses `prototype/` for real work cannot publish it through an agent. It does not see pull requests opened with `gh api`, the web UI or MCP tools, pushes from script files or Git aliases, prototype commits pushed under another branch name or by commit id, `remote.<name>.push` or `remote.<name>.mirror` configuration, `git -c push.default=...`, or a current branch it cannot determine. Bare pushes that are wrapped or dynamic (`stdbuf -oL git push`, `setsid git push`, `flock <file> git push`, `bash -c "git push $FLAGS"`, `echo "git push" | bash`) are not judged, nor are wrappers it does not know (`chronic git push origin prototype/x`). Wrapped deletions and searches that name a prototype push (`xargs git push origin --delete prototype/x`) are denied. An earlier switch is not assumed to succeed, so `git switch feat/y && git push` on a prototype branch is denied; run the two commands separately. A switch made in another directory of the same repository (`cd src` between the two) and `git switch -` are not followed, and a file path under `prototype/` given to `git checkout` can read as a branch.

<!-- Known limits: add further items to the list above. -->

### Project formatters

Installed files are written to stay unchanged under the commit-time formatters they were tested with, so formatting them does not make `doctor` report modified files:

- Markdown passes Prettier and markdownlint-cli2 with `--fix`, tested against a project config that turns off line length (MD013), first-line heading (MD041), and fence language (MD040). It does not pass markdownlint's full defaults: long lines and frontmatter-first files are reported.
- The OpenCode plugin's `index.js` is a single re-export in Prettier's default style; the plugin code is `plugin.mjs` and `lib/*.mjs`.
- The OMP extension `.omp/extensions/dfwsc-safety.js` is managed code, not Prettier-formatted output: exclude it from project formatters (for example add `/.omp/extensions/dfwsc-safety.js` to `.prettierignore`). Reformatting it changes its managed hash, so `doctor` reports it modified and `init` will not overwrite it.
- Generated JSON (`.dfwsc/config.json`, the manifest) uses Prettier's JSON layout at the project's `printWidth` when it is set in `package.json` (`prettier` key), `.prettierrc`, or `.prettierrc.json` as plain JSON; otherwise 80. `init` rewrites the manifest only when its content changes, so a reformatted manifest is left as it is.

Limits: YAML, JavaScript or shared-package Prettier configs and `overrides` are not read (80 is used). Prettier with `semi: false` or `singleQuote` restyles `index.js`, and `singleQuote` or `tabWidth: 4` restyle the reviewer frontmatter and nested lists. A formatter that rewrites `.mjs` files changes the plugin code. Those setups are not supported yet: `doctor` reports the changed files, and `init` refuses to overwrite them.

### Codex hook trust

Codex skips hooks it has not been told to trust. After `init` or any update, open `/hooks` in Codex and trust the DFWSC hooks; changed hooks stay skipped until re-trusted.

### Safe updates

The manifest records hashes for stack-owned files. Re-running `init` updates unmodified managed files. If a managed file was customized, installation stops and reports the conflict instead of overwriting it. `.dfwsc/config.json` is project-owned after creation and is never replaced during updates.

Init, update-by-init, uninstall and `rollback --operation UUID` share a per-project
exclusive lock and recompute plans while locked. Dry runs take no lock and write
nothing. Recovery journals are private in `<git-dir>/dfwsc-installer` (per linked
worktree), or `.dfwsc/recovery` outside Git, with an ignore-all file. They contain
original bytes, hashes and intended outputs before mutation; keep them private.
The ten most recent terminal operations are retained; pending journals are not
pruned. Pending/completed/rolled-back status distinguishes interrupted work.
Outside Git, journals carry no worktree identity and are reported normally. Inside
Git, an identity-less (legacy) journal is informational when terminal and needs
attention when pending; `rollback
--operation UUID` still restores only managed paths and only on the recorded root.
A stale `*.tmp` file is an interrupted journal write with no operation ID: rollback
cannot use it, nothing removes it automatically, and `doctor`/`status` report it as
pending until you confirm no installer runs and delete that file yourself.
An existing lock is never removed merely because it is old: inspect its owner and
confirm no installer is running before manually clearing the exact lock.

On failure the installer attempts rollback and reports any recovery failure with
the journal path. Explicit rollback uses an exact operation UUID, validates paths
and ownership, and refuses later user edits (including permission changes).
Shared host files reverse changes at validated JSON paths with byte splices,
preserving unrelated object members; changed/ambiguous arrays or owned values
require manual recovery. Rolled-back operations cannot be replayed to undo a reinstall.
Output permissions are observed after each write rather than predicted from a
POSIX umask. If interrupted before that observation is persisted, recovery checks
content hashes without claiming to detect later output-permission changes.
This is conservative local recovery,
not a tamper-proof transaction or filesystem snapshot. It does not undo directory
creation, external formatter side effects, or a hostile concurrent editor.

### Configured health versus activation

`doctor` reports installed/configured health and separate activation diagnostics.
No installed file, simulation, direct hook invocation or old session record proves
current host activation. Session-bound caller reports are diagnostic only; changed
hook/config bytes invalidate them. See [live acceptance procedures](docs/host-acceptance.md)
for each host, desktop/CLI, failure paths and linked worktrees. Live verification
remains pending until those procedures are actually executed.

### Uninstall

`uninstall` removes only unmodified files owned by the manifest and cuts only the DFWSC entries out of `.claude/settings.json` and `.codex/hooks.json`, and only the `opencode.json` keys install added. Modified files and `.dfwsc/config.json` are preserved.

If a DFWSC hook entry cannot be removed (it was edited by hand, the file is not strict JSON, or the file is a symlink), uninstall keeps `.dfwsc/hooks` and the manifest so no hook is left pointing at a missing script, reports each leftover with its path and what to delete, and exits non-zero. Delete the listed entries and run `uninstall` again. `doctor` also flags host hook entries that point at a missing script.

A customized `.omp/extensions/dfwsc-safety.js` also makes uninstall incomplete: its shared safety files and the manifest are kept so the extension still works. Move the extension outside OMP's extension discovery paths to preserve your copy, then run `uninstall` again.

## OpenCode V2 compatibility

The OpenCode integration follows the V2 project conventions:

- `.opencode/skills/<id>/SKILL.md`
- `.opencode/agents/<id>.md` with V2 `permissions`
- `.opencode/commands/<id>.md`
- `.opencode/plugins/<id>/index.js` with a V2 `setup(ctx)` server plugin

The local plugin loads automatically; a project `opencode.json` is not required. OpenCode watches project skills, agents, commands, and plugins and reloads them when their files change.

### OpenCode Desktop

OpenCode Desktop uses the same location-scoped server runtime as the terminal client. When an installed project is opened in Desktop:

- the ten `.opencode/skills` entries are intended to be available to the session;
- `/dfwsc` is available in the composer;
- `dfwsc-reviewer` is available for delegation; and
- `dfwsc.safety` runs before server-side tool execution.

The stack intentionally has no `gui-experimental` bundle. Its integration targets
the shared server rather than Desktop UI panels. Actual Desktop discovery,
permissions and enforcement require the separate live acceptance run; shared
architecture alone is not parity evidence.

### Other desktop clients

Codex desktop/local clients discover the checked-in `.agents/skills` and `.codex/agents` files when the project is opened. Claude Code project sessions discover `.claude/skills` and `.claude/agents`.

Claude Cowork and cloud sessions do not read personal skills from the local machine. They need the project files available in the connected repository or the skills enabled through the user's Claude account.

## Development

See [opt-in workflows](docs/optional-workflows.md) for conflict resolution,
throwaway prototypes, approved issue drafts and bounded PR convergence.
These methods require explicit requests and never merge a pull request.

```sh
npm test
npm run check
```

The runtime has no third-party dependencies.
