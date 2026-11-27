# Specialist agents (the firm)

Covers: methods/dfwsc-firm/**, scripts/firm-agents.mjs, test/firm-agents.test.mjs

## Current view

`init` installs 13 specialist agents named `dfwsc-<role>` for Claude Code (`.claude/agents/`) and OpenCode (`.opencode/agents/`). Codex and Cursor get none. User-facing text is in docs/installation.md (Specialists); the stage routing table is methods/dfwsc-firm/SKILL.md.

Where things live:
- Sources: `methods/dfwsc-firm/agents/<role>.md`, one neutral file per role, and `methods/dfwsc-firm/agent-rules.md`, the shared text added to the end of every agent. Frontmatter is only `name`, `description`, `access` (read, run or edit) and `tier` (small or standard). Bodies hold no links.
- `methods/dfwsc-firm/SKILL.md` is the routing table (stage to specialist) and the playbook notes. It is not a stage; the playbook count and `skills/` stay as they were. Nine stage method files (not frame, deliver, remember or reflect) each end with a one-line pointer to it.
- `scripts/firm-agents.mjs` exports `agentFiles(host)`, which returns `[[target, Buffer]]` for `claude` and `opencode` and `[]` for any other host. Output is deterministic (LF, final newline), so manifest hashes are stable.
- The sources live under `methods/` because that folder is already in `package.json` `files` and is copied into the engine, so an installed engine can install into another project. `scripts/firm-agents.mjs` is listed in `package.json` `files`.

Rendering: permissions only restrict, never grant. No rendered file contains `allow`, a wildcard or a command pattern list.
- Claude: `tools` narrows the set (read: Read, Glob, Grep; run: adds Bash; edit: adds Write and Edit) and `model` is `haiku` for small, `sonnet` for standard.
- OpenCode: `mode: subagent` and `permission` entries set to `deny` (read: edit, bash, task; run: edit, task; edit: task). The user's own config decides everything not denied. OpenCode names an agent by its file path, so there is no `name` key.
- Access removes only the named tools: read drops edit tools and shell, run drops edit tools (its shell can still write files), edit drops neither. On OpenCode a read agent keeps web fetch and configured tool servers.
- The shared rules are instructions to the agent, not enforcement. The host's permission settings stay in force.

Installer (`scripts/install.mjs`, specialists step after the hook step): best-effort, so a problem is a warning and never a conflict or a failed `init`. Agents are kept out of the core desired/conflict loop and skip the obsolete-file loop. The manifest accepts only paths matching `.claude|.opencode/agents/dfwsc-*.md`; any other path there is still rejected. `manifest()` sets aside (`setAside`) an agent-shaped entry whose role is no longer shipped, whose hash is not a SHA-256, or whose path fails the symlink check: it leaves `files`, is never read, written, adopted or deleted, and is carried into the next manifest unchanged. Writes are two commits: the core with the prior agent entries, then the agent files with the new manifest. If the second fails the core install stands and the warning says so.

The four cases, per agent file (each skip is a warning `Specialist <name> not installed for <host>: <reason>` and an entry in `result.specialists[host].skipped`):
- Absent, or owned and unchanged: written or updated; the manifest records the new hash.
- A file of that name DFWSC did not write: skipped, `not owned by DFWSC; left untouched`; nothing recorded, never touched later.
- Owned but edited (hash differs): skipped, `edited since install; kept as is`; the old hash stays, so it is reinstalled only if the bytes match that hash again.
- Agents folder is a symlink or fails the path check: the whole host is skipped.
A manifest from before this feature has no agent entries and is treated as absent, so older installs stay valid and gain the agents on the next `init`. An agent dropped by a later release is set aside, not removed: its file stays in place, whether edited or not, and init, doctor and uninstall name it.

Uninstall: agent entries follow the existing hash rule. Unchanged files are removed; an edited one stays with `Preserved modified file`; set-aside entries are left in place and named in a warning (the manifest itself is then removed). `--purge` needed no change: the agent folders are candidates through `createdDirs` and go only when empty.

Doctor: the "installed files" check ignores agent paths. A `specialists` check per Claude or OpenCode host is always `ok: true`, so agents never change `doctor.ok` or onboarding's installation step. The init summary prints `Specialists (<host>): N installed[, M skipped (see notes)]`; `--json` carries `specialists`.

Size: the packed archive has a hard budget in `scripts/check-distribution.mjs` (1.4 MiB). The agents, rules, routing, renderer and wording were sized to leave about 3 KB of room; role files are kept small because the shared rules carry the common text. Adding a role or growing a body needs a measured `npm pack --dry-run --json --ignore-scripts` first, and the budget decision is the owner's.

- Retiring a role: its manifest entry is set aside (an agent-shaped path never invalidates a manifest): carried in the manifest, never written or deleted, and reported on init (`Specialist agent files left in place (not shipped or unsafe path)`), doctor and uninstall. Only a path that is not `.claude|.opencode/agents/dfwsc-<role>.md` still fails "Invalid managed file in manifest."
- Adopt-if-identical: an agent file on disk with no owned entry whose bytes equal the new render is recorded as owned, including one whose role entry was set aside (repairs a crash between the agent write and the manifest write); init and uninstall then treat it as ours. Set-aside is otherwise never adopted.
- Crash note: a hard kill between a host's agent write and the final manifest write leaves files on disk unrecorded; the next init adopts them when their bytes equal the render. If the bytes differ (for example a newer version wrote them first), there is no owned entry, so init reports `not owned by DFWSC; left untouched`: delete the file and rerun `init`.

Not verified:

- That OpenCode scans the project's `.opencode/agents/` for agents (inferred from the OpenCode binary and the global config folder). The opt-in real-host test is off unless `DFWSC_TEST_OPENCODE=1`; nothing here has run it.
- That Claude Code loads the project agents and that a real session hands off at each stage. The hand-off is instruction text; nothing enforces it.
- Claude Code may not accept the `model` tier names on every client; an unsupported value would surface as a host error.
- Edit-capable agents inherit the user's host permissions. The no-commit, no-deploy rule is prose; the run's allowed paths still catch out-of-scope edits.
- A skipped agent leaves that stage inline for that project; the warning and the doctor line are the only signal.

## Lessons

- 2026-11-26 · firm design: one neutral source per role replaced per-host copies: 26 copies did not fit the size budget, and the old per-host copies had already drifted (one host's database agent could edit, the other's could not).
- 2026-11-26 · Tried and failed: a strict throw in `manifest()` for an unknown `dfwsc-*` agent name (and for entries under a symlinked folder) broke init, doctor and uninstall for installed projects when a role was missing or retired. Replaced by set-aside (`setAside` in `manifest()`): the entry is carried forward, reported and never read, written or deleted.
