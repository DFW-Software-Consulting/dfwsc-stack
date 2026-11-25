# DFWSC Stack

OpenCode-native engineering workflows for DFW Software Consulting projects.

`dfwsc-stack` gives a project one entry command, focused skills, a read-only reviewer, and a project-owned verification configuration. It is inspired by the workflow shape of CYC Stack, but is intentionally smaller and built around OpenCode V2 conventions.

## What it installs

```text
.dfwsc/
├── config.json
└── install-manifest.json
.opencode/
├── agents/dfwsc-reviewer.md
├── commands/dfwsc.md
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

## CLI

```sh
dfwsc-stack init [--target PATH] [--dry-run]
dfwsc-stack doctor [--target PATH]
dfwsc-stack uninstall [--target PATH] [--dry-run]
```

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
