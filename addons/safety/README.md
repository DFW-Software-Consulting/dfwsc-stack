# DFWSC safety add-on (OpenCode, optional)

Optional guard gates for OpenCode projects. Off by default: `dfwsc-stack init` never installs it, it is
not copied into `.dfwsc/engine/`, and `doctor` does not check it. It is independent of the delivery engine
and works without it.

```text
dfwsc-stack safety install [--gates git,public-text] [--project PATH] [--dry-run]
dfwsc-stack safety status [--project PATH]
dfwsc-stack safety uninstall [--project PATH] [--dry-run]
```

`install` writes two owned files, `.opencode/plugins/dfwsc-safety/index.js` and `config.json` beside it
(plus a small `.owned.json` ownership record). Every gate is off unless named in `--gates`; naming a gate
turns it on, and running `install` again with a different list changes which are on. You can also edit the
`enabled` flags in `config.json` by hand. `install` refuses a project with no OpenCode (no `.opencode/`,
`opencode.json` or `opencode.jsonc`), an unknown gate name, and a plugin or config file that was edited
since it was installed. `status` shows each gate on or off and whether the plugin file is `present`,
`edited` or `absent`. `uninstall` removes only files that are unmodified since install and reports the rest
as kept.

## Gates

| Gate | When on, it blocks |
| --- | --- |
| `git` | force push, push to main or master, hook bypass (`--no-verify`, `HUSKY=`, `core.hooksPath`), hard reset, `git clean -f`, forced checkout/switch, forced worktree removal, `branch -D`, and agent credit lines in commit or pull-request text |
| `public-text` | private IPs, emails and `.local`/`.internal`/`.lan` hosts, plus `blockedTerms`, in `git commit/tag` and `gh pr/issue` text |
| `sql-scope` | for tools named `*execute_sql` or `*apply_migration`: schema changes, `UPDATE`/`DELETE` without `WHERE`, tables in `deniedTables`, tables outside a non-empty `allowedTables` |
| `read-limit` | reading a file over `maxLines` (300) or `maxBytes` (30000) without a `limit` |
| `worktree` | file edits and mutating git commands in the primary checkout |
| `delegation` | file edits from a primary session (an edit must come from a child session) |
| `subagent` | starting a subagent without a `model` and a `Done when:`/acceptance-criteria line in its prompt (each requirement can be set false in the config) |

## What is unproven

- OpenCode's built-in tool names (`shell`, `bash`, `edit`, `write`, `patch`, `read`, `subagent`, `task`) and
  input field names (`command`, `cwd`, `path`, `filePath`, `limit`, `sessionID`, `model`, `prompt`) were
  taken from OpenCode's documentation and were never observed on a live tool call. A gate keyed on a name
  OpenCode does not use never fires.
- The `execute.before` hook is documented for OpenCode 2.4.1. The plugin is tested here only against a fake
  context object, not inside a running OpenCode session. `status` repeats this.

## Not carried over from the earlier OpenCode kit

The verification-stamp-before-push gate (the engine has its own run gate), the response limits and handback
reminder, the project-context index injection, and the old kit's installer, agents, commands and skills.
