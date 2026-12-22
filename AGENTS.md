# DFWSC Stack

This repository distributes project-local workflows for Claude Code, Codex, OpenCode, and OMP in DFW Software Consulting projects.

## Development rules

- Keep the runtime dependency-free and compatible with Node.js 20+.
- Treat files under `templates/` as installed product files.
- Never overwrite an installed file that differs from its recorded manifest hash.
- Do not add provider credentials, personal model choices, client data, or machine-specific paths.
- `templates/.opencode/plugins/dfwsc-safety/lib/` is a committed mirror of `templates/.dfwsc/hooks/lib/`; edit the source and copy it, `npm run check` fails on drift. The installer treats the mirror as ordinary template files. OMP imports the source library directly from `.omp/extensions/dfwsc-safety.js`.
- Host hook files (`.claude/settings.json`, `.codex/hooks.json`) are merged by `scripts/host-config.mjs`: never re-serialize them, only touch entries whose command we generated, and keep previous generated commands listed so existing installs update in place.
- Gates guard against agent mistakes and common wrappers, not deliberate obfuscation (see "Threat model and limits" in the README; extend that list when a new limit is found). Codex's and OMP's completion gates are off by default and block when `safety.completion.hosts` includes `codex` or `omp`. When a global OMP bridge sets the marker `Symbol.for("dfwsc.omp.gate-owner")` to owner `global-bridge`, the project OMP extension checks it at event time and no-ops.
- Gates are best-effort guardrails: fail closed for `git`/`gh`, fail open otherwise, and `Stop`/`SessionStart` never block on internal error. See the README for the per-host coverage table and `.dfwsc/config.json` keys.
- Never touch `.claude/settings.local.json` or `.codex/config.toml`. Docs must not contain hostnames, addresses, tokens, or internal infrastructure details.
- Run `npm test` and `npm run check` before committing.

## Product intent

The stack should give Claude Code, Codex, OpenCode, and OMP equivalent workflows while keeping platform-specific configuration isolated. It should help a session:

1. discover the target repository's own instructions and architecture;
2. make the smallest coherent change;
3. verify with that repository's real commands;
4. review risky boundaries independently; and
5. hand back concise evidence and remaining uncertainty.
