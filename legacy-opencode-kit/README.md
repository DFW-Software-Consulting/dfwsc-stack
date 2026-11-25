# DFWSC Stack

OpenCode-native engineering workflows for DFW Software Consulting projects.

`dfwsc-stack` gives a project one entry command, focused skills, a read-only reviewer, and a project-owned verification configuration built around OpenCode V2 conventions.

## What it installs

```text
.dfwsc/
├── config.json
└── install-manifest.json
.opencode/
├── agents/dfwsc-reviewer.md
├── commands/dfwsc.md
├── plugins/dfwsc-safety/index.js
└── skills/
    ├── dfwsc/SKILL.md
    ├── dfwsc-context/SKILL.md
    ├── dfwsc-review/SKILL.md
    └── dfwsc-verify/SKILL.md
```

- **`/dfwsc`** — one command for features, fixes, refactors, reviews, and investigations.
- **`dfwsc` skill** — routes work through understand → change → verify → handoff.
- **Context skill** — finds local instructions and preserves project-specific behavior.
- **Verification skill** — uses checks recorded in `.dfwsc/config.json`.
- **Review skill and agent** — read-only, risk-focused review with file and line evidence.
- **Safety plugin** — blocks force/default-branch pushes, hook bypasses, destructive Git commands, and coding-agent attribution before an OpenCode shell tool executes them. When `docs/context/INDEX.md` exists, it also injects that index into model context.

No provider, model, MCP, credential, or global OpenCode setting is installed.

## Requirements

- Node.js 20+
- OpenCode V2
- A Git repository or project directory

## Install in a project

From a clone of this private repository:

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

The installer detects common `package.json` and Makefile checks. Review `.dfwsc/config.json` and keep only commands that are valid for the project.

OpenCode reloads project commands and skills after the files are written. Use:

```text
/dfwsc Add the requested behavior and verify it with this project's checks.
```

Confirm the installation and your local OpenCode compatibility with:

```sh
dfwsc-stack doctor
```

`doctor` requires OpenCode V2, validates the project verification config, and checks every manifest-owned file. It does not change the project.

### Hook coverage

OpenCode V2 plugins do not consume Claude or Codex hook configuration. The installed safety plugin provides native equivalents for the portable enforcement boundaries:

| Existing behavior | OpenCode behavior |
|---|---|
| Git guard | Enforced before every OpenCode `shell`/`bash` tool call |
| No coding-agent attribution | Enforced for commit and `gh pr` text |
| Context-docs start | `docs/context/INDEX.md` is injected when present |
| Shared-database gate | Configurable structural SQL enforcement for OpenCode MCP tools |
| Public-text gate | Configurable private IP, email, hostname, and blocked-term enforcement |
| Delegation/model gates | Configurable child-only edits plus model and acceptance-criteria requirements |
| Read-size gate | Configurable byte/line thresholds requiring bounded reads |
| Handback/response limits | Context-enforced handback checklist and hard model output-token ceiling |
| Acceptance, verification, review, and handoff gates | Implemented by the `dfwsc`, `dfwsc-verify`, and `dfwsc-review` workflows |
| Repository pre-commit/pre-push hooks | Left enabled and run normally by `git commit` and `git push`; bypass attempts are blocked |

Machine-specific reminders, memory synchronization, and provider/model routing remain global. Client-specific public terms and database table policies belong in the project-owned `.dfwsc/config.json`; the distributable templates contain no client data or credentials.

## CLI

```sh
dfwsc-stack init [--target PATH] [--dry-run]
dfwsc-stack doctor [--target PATH]
dfwsc-stack verify [--target PATH]
dfwsc-stack uninstall [--target PATH] [--dry-run]
```

`verify` requires a clean Git working tree, runs every command in `.dfwsc/config.json`, and records a commit-specific stamp inside the checkout's Git metadata. With `safety.requireVerificationBeforePush` enabled, the OpenCode plugin blocks ordinary pushes and `gh pr create` until that exact commit and verification configuration have a valid stamp.

Set `safety.requireLinkedWorktree` to `true` when a project requires all OpenCode edits and Git mutations to happen in linked worktrees. It defaults to `false` so initialization does not unexpectedly lock an existing primary checkout.

Set `safety.publicText.enabled` to protect public commit, tag, PR, and issue text from private IP addresses, email addresses, private hostnames, and case-insensitive `blockedTerms`.

Set `safety.sharedDatabase.enabled` for shared-database projects. It can deny schema changes, require `WHERE` on updates and deletes, and enforce `allowedTables`/`deniedTables` for OpenCode MCP tools ending in `execute_sql` or `apply_migration`.

Set `safety.subagents.requireDelegatedEdits` to block primary-session edit tools while allowing child sessions. Set `requireModel` and `requireAcceptanceCriteria` to hard-block underspecified child-agent calls. Continuations with a `sessionID` are exempt. Enable `safety.readLimits` to require a bounded `limit` when reading files over the configured line or byte thresholds.

OpenCode V2 currently has no rejectable handback or post-response hook. `safety.responses.requireHandbackChecklist` therefore injects the required report contract into every model context, while `maxTokens` uses the model-request hook's hard output-token ceiling. These are the strongest native equivalents available, but unlike pre-tool gates they cannot validate completed prose after generation.

### Non-portable hook boundaries

- **Clock reminders:** OpenCode has prompt/session hooks, but reminder times and messages are personal machine data. Keep them in a user-global plugin rather than distributing them to every client project.
- **Memory synchronization:** OpenCode exposes plugin storage and session instructions, but it does not expose or require Claude's per-project memory-directory symlinks. Copying that hook would mutate user-global directories from a project plugin.
- **Post-handback validation:** OpenCode V2 exposes child-session events but no reject/send-back hook for a completed child report. The plugin injects the report contract before generation instead.
- **Post-response character counting:** OpenCode V2 has no rejectable post-response hook. The request hook's `maxTokens` ceiling is the enforceable native boundary.

These limitations are interface boundaries, not silent omissions. The project plugin handles every portable pre-execution gate; user-global state remains outside the installed package.

### Safe updates

The manifest records hashes for stack-owned files. Re-running `init` updates unmodified managed files. If a managed file was customized, installation stops and reports the conflict instead of overwriting it. `.dfwsc/config.json` is project-owned after creation and is never replaced during updates.

### Uninstall

`uninstall` removes only unmodified files owned by the manifest. Modified files and `.dfwsc/config.json` are preserved.

## Development

```sh
npm test
npm run check
```

The runtime has no third-party dependencies.
