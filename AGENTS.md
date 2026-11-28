# DFWSC Stack

This repository distributes project-local workflows for Claude Code, Codex, and OpenCode in DFW Software Consulting projects.

## Development rules

- Keep the runtime dependency-free and compatible with Node.js 20+.
- Treat files under `templates/` as installed product files.
- Never overwrite an installed file that differs from its recorded manifest hash.
- Do not add provider credentials, personal model choices, client data, or machine-specific paths.
- Run `npm test` and `npm run check` before committing.

## Product intent

The stack should give Claude Code, Codex, and OpenCode equivalent workflows while keeping platform-specific configuration isolated. It should help a session:

1. discover the target repository's own instructions and architecture;
2. make the smallest coherent change;
3. verify with that repository's real commands;
4. review risky boundaries independently; and
5. hand back concise evidence and remaining uncertainty.
