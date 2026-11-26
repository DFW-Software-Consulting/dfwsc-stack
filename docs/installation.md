# Installing DFWSC in an existing project

DFWSC installs project-local skills/engine/hooks, preserving application instructions/package.json/dependencies and unrelated hooks. No global changes or application-script execution. The AI host needs Node.js 22+; applications may use any language.

DFWSC Stack is not published to npm; install from a clone of the private repository `DFW-Software-Consulting/dfwsc-stack`. [INSTALL.md](../INSTALL.md) has the route and setup request. [Quickstart](quickstart.md) shows one install with real output. From a clone:

~~~text
node bin/dfwsc.mjs init --project "/absolute/path/to/project" --hosts claude,codex,cursor,opencode --dry-run
node bin/dfwsc.mjs init --project "/absolute/path/to/project"
node bin/dfwsc.mjs doctor --project "/absolute/path/to/project"
node bin/dfwsc.mjs uninstall --project "/absolute/path/to/project" --dry-run
# optional, irreversible: also remove run records and the directories init created
node bin/dfwsc.mjs uninstall --project "/absolute/path/to/project" --dry-run --purge
~~~

Reload the host and ask /dfwsc to configure checks; copying files does not activate DFWSC.

CLI detection uses CLAUDE.md/.claude, AGENTS.md/.agents/.codex and .cursor/.cursorrules; .opencode/opencode.json(c) selects OpenCode. No signals selects claude, codex and cursor. --hosts overrides selection. Installed CLI: .dfwsc/engine/bin/dfwsc.mjs.

Optional OpenCode safety gates, off by default and outside init: dfwsc-stack safety install --gates git (addons/safety/README.md in the repository). init refuses a project another delivery gate governs.

A complete dfwsc-stack plugin supplies engine/skills/hooks. dfwsc activate or /dfwsc set up this project writes only .dfwsc/config.json/.dfwsc/.gitignore. Hooks ignore unactivated projects and defer to project installs.

scripts/install.mjs exports installProject(target,{hosts,dryRun}), doctorProject(target), uninstallProject(target,{dryRun}). API hosts default to codex/claude and retain existing hosts. Inspect JSON ok/changes/conflicts/warnings/error. dryRun validates without writes. Source reference: docs/maintainers/installation-reference.md.

## Install controls

Interactive init shows outcome, project, hosts, changes, warnings/conflicts and next action. Previews/failed plans qualify unapplied migrations; unchanged installs report up to date. --json/--verbose exposes details; piped output stays JSON. Other commands/API stay unchanged.

| Need | Command (from the clone) |
| --- | --- |
| Preview | node bin/dfwsc.mjs init --project PATH --dry-run |
| One host | node bin/dfwsc.mjs init --project PATH --hosts codex |
| Approved version | check out the approved tag or full commit in the clone first |

The bin names `dfwsc-stack` and `dfwsc` exist only if the package is linked into a PATH; without that, run `node bin/dfwsc.mjs` or the installed `.dfwsc/engine/bin/dfwsc.mjs`. Reload/trust/check setup still apply.

## Agent-guided installation

1. Read target instructions; use the requested project/reviewed release. Registry errors authorize no credential, visibility or global changes.
2. Preview init --dry-run with --project when needed. Explain/proceed within installation authorization; resolve conflicts without deleting or claiming existing files.
3. Install; follow [project setup](../methods/dfwsc-setup/SKILL.md). Find meaningful CI/config checks, explain coverage and honor execution authorization. No always-passing substitutes.
4. Distinguish installed files, configured/executed checks and activation. Use supported trust controls; missing prompt/Stop observations stay unverified. Never simulate callbacks or edit trust/state to claim activation.

An isolated skill lacks its methods/CLI; use the installer or complete qualified plugin.

## Install per host

Each block uses `CLI` for `node /path/to/clone/bin/dfwsc.mjs` and `PATH` for the project root. Every install also writes `.dfwsc/engine/`, `.dfwsc/config.json`, `.dfwsc/install-manifest.json` and `.dfwsc/.gitignore`. After any install, reload the host, approve hook trust, run `CLI doctor --project PATH`, and observe a real session: `doctor` reports `unverified` for activation on every host until you have.

### Claude Code

~~~text
CLI init --project PATH --hosts claude
~~~

Writes `.claude/settings.json` (UserPromptSubmit and Stop hooks), `scripts/claude-hooks/dfwsc.mjs` and `.claude/skills/dfwsc/`. The Stop hook returns a block decision, so the agent must correct a rejected reply. `doctor` shows `claude hooks : Configuration only; host trust and real-session activation are unverified.` Uninstall: `CLI uninstall --project PATH`.

### Codex

~~~text
CLI init --project PATH --hosts codex
~~~

Writes `.codex/hooks.json` (UserPromptSubmit and Stop) and `.agents/skills/dfwsc/`. Same blocking behavior as Claude Code. `doctor` shows `codex hooks`, with the same unverified-activation wording. For a live check of the current request use `onboard --host codex --session ID --token TOKEN`. Uninstall: `CLI uninstall --project PATH`.

### Cursor

~~~text
CLI init --project PATH --hosts cursor
~~~

Writes `.cursor/hooks.json` (beforeSubmitPrompt, afterAgentResponse, stop), `.cursor/rules/dfwsc-delivery.mdc` and `.agents/skills/dfwsc/`. Cursor's prompt hook cannot inject context and its stop event omits the reply text, so the rule file carries the protocol and afterAgentResponse captures the reply. The stop hook answers with a follow-up message, so Cursor is re-prompted to correct a reply rather than blocked. `doctor` shows `cursor hooks`. Uninstall: `CLI uninstall --project PATH`.

### OpenCode

~~~text
CLI init --project PATH --hosts opencode
~~~

Writes `.opencode/plugins/dfwsc-delivery/index.js`, `.opencode/commands/dfwsc.md`, `.opencode/agents/dfwsc-*.md` (see Specialists) and `.agents/skills/dfwsc/`, and leaves `opencode.json` alone. `doctor` adds four lines: `opencode plugin` (the file matches this engine), `opencode gate limitation`, `opencode plugin load` (informational until a real OpenCode has loaded the plugin and written `.dfwsc/runtime/opencode-plugin.json`) and `opencode gate activity` (informational: whether an idle event has ever arrived, the last outcome such as `allow`, `block` or `skipped:background-jobs`, and whether a correction was queued and settled; the marker keeps only the last five idle events, with lengths and never reply or prompt text). Optional safety gates (documented in `addons/safety/README.md` in the DFWSC Stack source checkout): `dfwsc-stack safety install --gates ...`. Uninstall: `CLI uninstall --project PATH`.

## What is installed

| Location | Purpose |
| --- | --- |
| .dfwsc/engine/ | Runtime/CLI, methods/catalog/docs/skills, compact SVGs and ESLint config |
| .dfwsc/config.json | Checks/limits |
| .dfwsc/install-manifest.json | Version, ownership hashes/exact hooks |
| .dfwsc/.gitignore | Excludes runtime/ and runs/ |
| .agents/skills/dfwsc/ | Codex/Cursor/OpenCode entry |
| .claude/skills/dfwsc/ | Claude entry |
| .codex/hooks.json | UserPromptSubmit/Stop |
| .claude/settings.json | UserPromptSubmit/Stop |
| scripts/claude-hooks/dfwsc.mjs | Claude launcher |
| .cursor/hooks.json | beforeSubmitPrompt/afterAgentResponse/stop |
| .cursor/rules/dfwsc-delivery.mdc | Cursor protocol |
| .opencode/plugins/dfwsc-delivery/index.js | OpenCode bridge plugin (owned; hash-manifested) |
| .opencode/commands/dfwsc.md | OpenCode `/dfwsc` command that loads the skill |
| .claude/agents/dfwsc-*.md | 13 specialist agents for Claude Code (owned; best-effort) |
| .opencode/agents/dfwsc-*.md | The same 13 for OpenCode (owned; best-effort) |

### Specialists

`init --hosts claude` and `--hosts opencode` also install 13 agents named `dfwsc-<role>`; Codex and Cursor get none in this version. Each playbook stage hands the work its row names to the matching agent where the host has them ([routing table](../methods/dfwsc-firm/SKILL.md)). The parent session keeps the run, its records and the acceptance decision.

The agents only restrict: read agents have no edit tools or shell (on OpenCode they keep web fetch and any configured tool servers), run agents have no edit tools but keep shell access (a command can still write files), and on OpenCode none can start other agents (on Claude Code only the absent tool stops it). They grant nothing; the host's own permission settings stay in force. The shared rules in each file are instructions to the agent, not enforcement.

Installing them is best-effort and never fails `init`. A file of the same name that DFWSC did not write is left alone and that agent is skipped (`Specialist dfwsc-x not installed for claude: not owned by DFWSC; left untouched`). An agent file you edited is kept (`edited since install; kept as is`). A symlinked agents folder is skipped. `init` summarizes it (`Specialists (claude): 11 installed, 2 skipped (see notes)`) and `doctor` has an informational `specialists` line that never fails it. Older installs stay valid and gain the agents on the next `init`.

Not confirmed in a real host: that OpenCode loads agents from the project's `.opencode/agents/`, and that a session hands off at each stage.

### OpenCode

OpenCode 2.4.1 has no hook file, so `init --hosts opencode` installs the owned plugin above and leaves `opencode.json` alone. A skill is not a slash command there, so the owned `/dfwsc` command loads the skill. The plugin runs the engine's `response-hook.mjs opencode` with the Claude payload: the `prompt` hook becomes `UserPromptSubmit` and its `additionalContext` joins the request through `context`; the undocumented `experimental.idle` hook becomes `Stop`, and a block queues a follow-up turn with `session.synthetic`.

Limits: there is no blocking stop hook, so the gate re-prompts and cannot veto a reply, and `experimental.idle` is undocumented and may change in any OpenCode release. The plugin writes `.dfwsc/runtime/opencode-plugin.json` when loaded; `doctor` reports it, the limitation and any missing, edited or stale plugin. OpenCode's V2 plugin API documents no way to show the user a notice without generating a model turn, so a gate halt (including the plugin's own stop after three corrections in a row) or an engine error is shown only by `doctor`, as informational `opencode last halt` and `opencode last error` lines. Runs use `native-opencode`.

Observed on 2026-11-25: one live run on OpenCode 2.4.1, non-interactive (`opencode run --standalone`), with the plugin from `init --hosts opencode`. The prompt hook ran; `experimental.idle` fired with `background: []`; the engine blocked the first reply; the plugin queued a correction with `session.synthetic`; OpenCode ran the follow-up turn; the second idle was judged and allowed. So the re-prompt path works on 2.4.1 in `run` mode. Not observed: the interactive TUI and long-lived server sessions; any other OpenCode version; the three-correction halt on a live model (only one correction fired); the correction text passing back through the prompt hook (consistent with the docs saying synthetic messages skip it).

package.json selects npm/copied payload; skill links target the engine. Tests/evaluations/reports and bitmap/HTML generators/exports stay source-only. Verification uses project commands.

Defaults: schema 1, no checks, three failures/two consecutive no-progress attempts, no wall-clock deadline. limits.maxDurationMs opts into time bounds. Configure meaningful checks; installation neither guesses/runs unfamiliar scripts nor guarantees success.

Scripts carry eslint-disable after shebangs; ESLint 10's nearest engine config ignores the engine. The Claude launcher avoids static imports/import.meta/top-level await; dynamic import needs ES2020. Comments cannot fix parsing. Project ignores may remain necessary for below-ES2020 script parsers, type-aware linting or unused-disable launcher warnings under --max-warnings 0.

Hooks need node on PATH. Claude uses node "$CLAUDE_PROJECT_DIR/scripts/claude-hooks/dfwsc.mjs" through Bash (Git Bash on Windows), then relative engine resolution. Codex/Cursor bootstrap from host events. No machine-specific paths; trust/reload remains required. [Claude hook contract](https://code.claude.com/docs/en/hooks).

## Updating, conflicts, and removal

Reinstall the selected distribution; unchanged files stay untouched. Modified owned skills/engine files cause a no-write conflict: reconcile deliberately. Valid config stays. Obsolete payload is removed only on matching ownership hashes; modified leftovers/records remain and may exceed fresh-install size.

Preflight validates the full plan. Ordinary write failures restore prior bytes; abrupt termination/power loss may leave partial work. Inspect manifest/doctor before retrying; rollback is not a filesystem transaction.

Uninstall removes matching owned files/exact hooks only, including specialist agents you have not edited. What stays: everything under `.dfwsc/runtime/` and `.dfwsc/runs/`, `.dfwsc/.gitignore` while those records exist, a `.dfwsc/config.json` you edited (an unmodified one is removed), any other modified owned file (named in the warnings), and empty directories. Retained/custom/duplicate hooks referencing engine/launcher cause an atomic conflict leaving everything unchanged; adapt deliberately. Other customizations/records remain, including .dfwsc/.gitignore with records. Tracked files/force-adds are outside that protection. Empty directories may remain; later installs treat unmanaged leftovers as collisions.

`uninstall --purge` is an opt-in addition that also removes those leftovers, so the project returns to how it began apart from files you own. After the normal uninstall it removes `.dfwsc/runtime/`, `.dfwsc/runs/`, `.dfwsc/queues/` and `.dfwsc/.gitignore`, then the directories `init` created (recorded as `createdDirs` in the install manifest) that are empty, and `.dfwsc/` itself if empty. It never removes: a `.dfwsc/config.json` you edited (delete it yourself to start over, because `init` refuses a config DFWSC does not own), edited owned files, `docs/context/`, the safety add-on's files, a non-empty directory, or anything outside the project. A purge that has to be refused changes nothing at all (no engine removal, no hook edits, the manifest stays) and exits 1: it refuses while a run is still running (end it with `dfwsc run stop --run ID`, or use plain `uninstall`), when `.dfwsc`, `.dfwsc/runtime`, `.dfwsc/runs` or `.dfwsc/queues` is a symlink or not a directory, and when a hook conflict stops the normal uninstall. An edited owned file does not block it: that file is kept with a reason, like the normal uninstall keeps it, and its parent directories stay because they are not empty. Empty directories whose own names belong to DFWSC (everything under `.dfwsc/`, `scripts/claude-hooks`, the `dfwsc*` skill directories, `.opencode/plugins/dfwsc-delivery`) are removed even when the manifest does not list them; generic parents such as `.claude`, `.codex`, `.agents/skills` or `scripts` only when the manifest's `createdDirs` lists them, otherwise they are named as kept. After a normal uninstall (no manifest left), `uninstall --purge` still removes the leftover records, `.dfwsc/.gitignore` and those DFWSC-named empty directories; if `.dfwsc/engine` still holds files but the manifest is gone, it refuses and changes nothing. Known and accepted: an empty `.dfwsc/` is treated as DFWSC's own namespace and removed, and a hand-edited manifest could cause removal of an empty host directory such as `.codex`. The JSON result has `purge.removed`, `purge.kept` (with reasons) and `purge.skipped` (rejected manifest entries). Purge is irreversible: run `uninstall --dry-run --purge` first. A host config file that existed before init is not restored to its original formatting; only DFWSC's entries are taken out. Without an install manifest (leftovers after a plain uninstall) the manifest cannot vouch for anything, so a record folder is removed only when every entry in it is a file or folder DFWSC itself writes, and `.dfwsc/.gitignore` only when it is exactly what `init` writes; unrecognised content keeps the whole folder, with the first unrecognised entry named in the report. A kept folder is left entirely as it was, empty directories inside it included. If a directory cannot be removed, the purge exits 1 and keeps the manifest and `.dfwsc/`, so running `uninstall --purge` again finishes the job.

Corrupt config, unsafe manifests and destination symlinks/junctions reject before writes. Avoid concurrent integration-file installers/editors.

## Activation and diagnosis

doctorProject checks Node/config/manifest/hashes/hook structure, not verification or loaded/trusted hooks. Notices distinguish missing, edited and outdated entries; rerun init or retain a deliberate edit with its notice.

Reload/trust exact definitions. Observe fresh prompt state, invalid-response rejection/correction and valid review-backed Stop in the actual host/version/invocation. Installation, simulated callbacks, manual packets or one acceptance prove no other outcome/host. See [validation](validation.md).

onboard --host codex --session ID --token TOKEN uses the current injected token to distinguish pending prompt from accepted Stop. Missing/stale/mismatched observations stay unready despite passing checks. See [setup diagnostics](onboarding-recovery.md) and [OpenAI hooks guidance](https://learn.chatgpt.com/docs/hooks).

Resources include .claude-plugin, root plugin.json/.codex-plugin compatibility/.agents/plugins/marketplace.json, and .cursor-plugin with host-specific hook events/variables. Files/public visibility/manual distribution prove no activation or directory listing. Full DFWSC includes hooks; fresh native qualification remains pending. [OpenAI distribution limits](https://developers.openai.com/plugins/build/plugins#bundled-mcp-servers-and-lifecycle-hooks) direct directory-excluded hook plugins to manual desktop installation.

Cursor prompt cannot inject context; stop lacks reply text. afterAgentResponse captures it, and the rule supplies protocol. Each conversation chooses a tag and writes .dfwsc/runtime/cursor-<tag>.review.json, token cursor. Freshness after request start/exact reply match isolates parallel chats. Claude/Codex third-party hooks stay silent under Cursor.

Relative commands survive relocation with Node on PATH. Update legacy absolute-command installs once; new machines still need trust/loading.

## Impact investigation for this installer

The source reference holds the full investigation. Temporary-project/simulated tests cover preservation, links, schema/ownership, collision, rollback and linked-path rejection; no live activation/dependency-discovery claim.

## Existing project conventions

Keep unrelated Stop hooks. delivery.presentation:"project" delegates formatting but retains completion checks; context.ledgerPath reuses a ledger. Updates preserve valid config, including delivery.defaultCharacterLimitEnabled:false for unlimited new-session replies. Avoid managed-hook edits.

Reload to avoid mixed old/new code. Pin/record full commit and manifest version; old tags retain old behavior.

## Private repositories and npm Git fetch failures

npm archive auth can differ from Git/gh and return 404/packing errors. Do not change visibility or clear global caches. In a new authenticated clone, stop on failed commands:

~~~text
gh repo clone DFW-Software-Consulting/dfwsc-stack dfwsc-source
git -C dfwsc-source checkout --detach <full-commit-sha>
git -C dfwsc-source rev-parse HEAD
~~~

Use that checkout's CLI init --project <target-project> --dry-run, then init and target doctor. Alternatively npm pack --ignore-scripts once, using the same archive from the target root:

~~~text
npm exec --offline --yes --package "/absolute/path/dfwsc-stack-X.Y.Z.tgz" -- dfwsc init --dry-run
npm exec --offline --yes --package "/absolute/path/dfwsc-stack-X.Y.Z.tgz" -- dfwsc init
~~~

No runtime npm dependencies. Tagged workflows attach .tgz/SHA256SUMS only after running; fetch with gh release download <tag> --repo DFW-Software-Consulting/dfwsc-stack --pattern "*.tgz" --pattern SHA256SUMS. Compare SHA-256: integrity, not independent signature. Reconcile managed customizations before updates.

## One public entry point

Use /dfwsc (possibly /dfwsc-stack:dfwsc) for tasks/setup. Only the parent skill is discoverable; .dfwsc/engine/methods loads by path.

Updates remove unchanged legacy skills. Customized .claude/skills/.agents/skills entries require atomic conflict resolution and deliberate migration; unrelated skills stay. Reload clears old entries; actual menus need host verification.

<a id="npm-publication-preparation"></a>

## npm publication maintenance

Source-only publishing is not consumer setup. npm run check:distribution validates metadata/optional tag versions. Manual publish-npm.yml uses Node 24, validates tools, tests/packs and npm OIDC. Maintainers authorize ownership, exact trusted-publisher repository/workflow/environment binding and npm-publish reviewers.

Dispatch with matching existing input tag, event SHA/ref and checkout HEAD:

~~~text
gh workflow run publish-npm.yml --ref v0.6.0 -f tag=v0.6.0 -f channel=next
~~~

Default next; authorized npm account/published release required. Preparation publishes nothing.
