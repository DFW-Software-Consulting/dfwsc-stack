# DFWSC Stack

Project-local engineering workflows for DFW Software Consulting across Claude Code, Codex, and OpenCode.

`dfwsc-stack` installs one portable set of delivery, context, verification, and review skills, plus native reviewer definitions for each supported agent host. OpenCode also receives a slash command and a safety plugin.

## What it installs

```text
.dfwsc/
├── config.json
└── install-manifest.json
.agents/skills/                       # Codex
├── dfwsc/SKILL.md
├── dfwsc-context/SKILL.md
├── dfwsc-review/SKILL.md
└── dfwsc-verify/SKILL.md
.claude/
├── agents/dfwsc-reviewer.md
└── skills/                           # Claude Code
    ├── dfwsc/SKILL.md
    ├── dfwsc-context/SKILL.md
    ├── dfwsc-review/SKILL.md
    └── dfwsc-verify/SKILL.md
.codex/agents/dfwsc-reviewer.toml
.opencode/
├── agents/dfwsc-reviewer.md
├── commands/dfwsc.md
├── plugins/dfwsc-safety/index.js
└── skills/                           # OpenCode
    ├── dfwsc/SKILL.md
    ├── dfwsc-context/SKILL.md
    ├── dfwsc-review/SKILL.md
    └── dfwsc-verify/SKILL.md
```

The skill bodies are identical across all three hosts and use portable `name` and `description` frontmatter. Platform-specific agent metadata stays in its native directory.

No provider, model, MCP, credential, or global client setting is installed.

## Requirements

- Node.js 20+
- At least one supported client: Claude Code, Codex, or OpenCode V2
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

## Use

- **Claude Code:** run `/dfwsc <request>` or let Claude load the skill when the request matches.
- **Codex:** mention `$dfwsc` in the request or select it through `/skills`.
- **OpenCode:** run `/dfwsc <request>`, mention `@dfwsc`, or let OpenCode load the skill when relevant.

Each host can delegate review work to `dfwsc-reviewer`, which is restricted or instructed not to modify files according to that host's capabilities.

## CLI

```sh
dfwsc-stack init [--target PATH] [--dry-run]
dfwsc-stack doctor [--target PATH]
dfwsc-stack verify [--target PATH]
dfwsc-stack uninstall [--target PATH] [--dry-run]
```

### Verification stamps

`verify` runs every command in `.dfwsc/config.json`. If all checks pass and the Git working tree is clean, it records a stamp for the current commit under Git's private metadata directory.

The OpenCode safety plugin blocks `git push` and `gh pr create` when `safety.requireVerificationBeforePush` is `true` and the current clean commit has no matching stamp. A changed commit, verification config, or working tree invalidates the stamp.

Run verification after committing and before pushing:

```sh
dfwsc-stack verify
git push
```

The plugin also rejects force pushes, hook bypasses, destructive Git commands, direct pushes to `main` or `master`, and configured unsafe database, delegation, public-text, or read-limit operations.

### Safe updates

The manifest records hashes for stack-owned files. Re-running `init` updates unmodified managed files. If a managed file was customized, installation stops and reports the conflict instead of overwriting it. `.dfwsc/config.json` is project-owned after creation and is never replaced during updates.

### Uninstall

`uninstall` removes only unmodified files owned by the manifest. Modified files and `.dfwsc/config.json` are preserved.

## OpenCode V2 compatibility

The OpenCode integration follows the V2 project conventions:

- `.opencode/skills/<id>/SKILL.md`
- `.opencode/agents/<id>.md` with V2 `permissions`
- `.opencode/commands/<id>.md`
- `.opencode/plugins/<id>/index.js` with a V2 `setup(ctx)` server plugin

The local plugin loads automatically; a project `opencode.json` is not required. OpenCode watches project skills, agents, commands, and plugins and reloads them when their files change.

### OpenCode Desktop

OpenCode Desktop uses the same location-scoped server runtime as the terminal client. When an installed project is opened in Desktop:

- the four `.opencode/skills` entries are available to the session;
- `/dfwsc` is available in the composer;
- `dfwsc-reviewer` is available for delegation; and
- `dfwsc.safety` runs before server-side tool execution.

The stack intentionally has no `gui-experimental` bundle. That bundle is needed only when a plugin adds Desktop-specific panels, settings pages, native integrations, or window commands. The DFWSC stack changes agent behavior rather than the Desktop interface, so its server plugin works in both Desktop and terminal clients.

### Other desktop clients

Codex desktop/local clients discover the checked-in `.agents/skills` and `.codex/agents` files when the project is opened. Claude Code project sessions discover `.claude/skills` and `.claude/agents`.

Claude Cowork and cloud sessions do not read personal skills from the local machine. They need the project files available in the connected repository or the skills enabled through the user's Claude account.

## Development

```sh
npm test
npm run check
```

The runtime has no third-party dependencies.
