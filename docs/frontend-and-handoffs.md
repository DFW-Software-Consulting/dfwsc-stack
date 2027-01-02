# Frontend journeys and session handoffs

`dfwsc-frontend` is an optional portable method for new pages and redesigns.
It starts with visitors, records and one working journey, then checks desktop,
phone, keyboard, errors and return behavior. It preserves existing identity for
narrow repairs. It has no arbitrary content/image quotas or automatic visual score.
Rendered observations remain distinct from scanner results and executable tests.

`dfwsc-resume` writes a short authorized checkpoint or temporary capsule and
revalidates it on resume. It preserves the difference between proposals, user
decisions, historical tests and current proof. Neither method requires a task
controller, Brain, session naming, permanent documentation or remote notifications.

## Saved handoffs

On request only, `dfwsc-greenlight` saves an agreed plan ("greenlight", "hand
off a plan") and `dfwsc-resume` saves paused work ("pause this work") for a new
session. A greenlight plan adds Steps, Repo rules, Open questions and Stop point
to the required headings; the command does not enforce those four. Saving a plan
does not approve building or publishing it.

Before saving paused work, `dfwsc-resume` stops the subagents and background
tasks this session started and still holds a handle for, using the host's own
stop, never a name or pattern. Anything it did not start, or cannot prove it
started, is left alone, and it asks before stopping a migration, deploy, push or
other write to shared data. Each one is listed under `## Evidence` as stopped,
finished or still running; a failed stop counts as still running, and a host that
cannot list or stop says so. This is guidance to the session, not something the
`handoff` command does or checks. A plan handoff stops nothing.

```sh
dfwsc-stack handoff save --kind plan|pause --name SLUG --from FILE [--target PATH]
dfwsc-stack handoff list [--target PATH]
dfwsc-stack handoff load --name ID [--target PATH]
```

- Files are `.dfwsc/handoffs/<YYYYMMDD-HHMMSS-SLUG>.md` (UTC) in the primary
  checkout, so they survive removal of a linked worktree. The folder ignores
  itself, so saving does not dirty the tree or change verification evidence; the
  project's `.gitignore` is not edited. A file listed in `verification.inputs`
  is the exception.
- `SLUG` is `a-z`, `0-9` and `-`, at most 60 characters. The draft (64 KiB at
  most) needs the headings Goal, Acceptance criteria, Non-goals, Decisions,
  Evidence and Next safe action, each with text ("None" is enough). The command records kind, time, worktree path,
  branch, HEAD and clean or dirty.
- `save` prints the file path and a `pasteLine` to paste into the new session.
- The command refuses non-Git folders, bare repositories, layouts whose primary
  checkout it cannot confirm, symlinks, existing files and drafts with recognized
  credentials, including a password in a URL. It cannot detect client data; keep that out yourself.
- Files are kept until you delete them (`git clean -x` also removes them). They
  are not synced between machines.
- `dfwsc-stack` must be on `PATH`; a project-only `install.sh` setup may not
  provide it.

These skills and the frontend checklist install identically across all supported
hosts. Installation tests cover packaging, parity, links, customization protection
and uninstall; they do not establish live host discovery, accessibility compliance
or whether a model will follow the guidance on an unseen task.
