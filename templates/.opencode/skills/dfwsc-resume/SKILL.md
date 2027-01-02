---
name: dfwsc-resume
description: Use when checkpointing interrupted work, preparing a handoff, or rebuilding the task context before continuing in another session.
---

# DFWSC Resume and Handoff

A capsule is a short map to evidence, not a duplicate knowledge base or a
replacement for current verification. Use an existing task/project record when
authorized. Otherwise keep a private temporary artifact and give its location;
keep it outside the working tree to avoid dirtying verification or accidental
publication. Do not create permanent project documentation without permission.
The two requests under "Hand off a plan, or pause this work" are the exception:
they are saved with `dfwsc-stack handoff`.

## Checkpoint

Record at most five bullets:

1. Goal and acceptance criteria, including the non-goals.
2. Repository, branch, HEAD and working-tree state; identify relevant existing
   work without guessing who authored it.
3. Decisions and why, with evidence pointers; distinguish user decisions,
   proposals and explicitly adopted proposals.
4. What is proven (exact check, result and checked revision) and open threads,
   each marked done, in progress, blocked with reason, or dropped with reason.
5. One next safe action and the authorization still in force.

For consequential changes of direction, retain the superseded decision and
reason rather than rewriting it as if it was always the plan. No per-edit log,
task ID, controller record, Brain connection or session rename is required.

## Hand off a plan, or pause this work

Do either only when the user asks; never save a handoff on your own.

- **Hand off a plan** (`--kind plan`): turn the plan agreed in chat into one
  complete prompt for a new session that has none of this conversation. Follow
  `dfwsc-greenlight`: its plan format replaces the six-heading draft below.
  Nothing is stopped for a plan handoff.
- **Pause this work** (`--kind pause`): record the checkpoint above. Before
  saving a pause, follow "Stop this session's work before pausing".

A pause uses these six headings, which a plan also contains, each with text
("None" when there is nothing):

- `## Goal`, `## Acceptance criteria`, `## Non-goals`: checkpoint point 1.
- `## Decisions`: point 3.
- `## Evidence`: what is proven (point 4), the open threads with their status,
  and relevant existing work (point 2; the command records repository, branch,
  HEAD and working-tree state itself).
- `## Next safe action`: point 5, with the authorization still in force.

`dfwsc-stack handoff` is the only writer of `.dfwsc/handoffs/` in the primary
checkout. Do not write there with an edit tool or shell redirection.

1. Check that `dfwsc-stack capabilities` lists `handoff`. If the command or
   capability is missing, say so and stop; do not invent another location.
2. Write a draft file with those headings in the OS temporary folder, readable
   only by you (for example one made by `mktemp`). Never put credentials or
   client data in it: the command rejects recognized credentials but cannot
   detect client data. When edits must be delegated, a worker writes the draft.
3. Run `dfwsc-stack handoff save --kind plan|pause --name short-slug --from FILE`.
   Then remove the draft, also when the save is refused.
4. Give the user the returned `pasteLine` as the one line to paste into the new
   session. The file is kept until the user deletes it.

To load one, run `dfwsc-stack handoff load --name ID` and then follow Resume.
`dfwsc-stack handoff list` shows the IDs; do not pick one by recency alone.

## Stop this session's work before pausing

This section applies to `--kind pause` only; a plan handoff (`--kind plan`)
stops nothing and skips it. Follow it after step 1 above confirms the command
and before writing the draft.

First list the subagents and background tasks this session started and still
holds a handle for (task or agent id, process id). Stop those, using the host's
own stop for that handle. Never stop anything by name or pattern. Never touch
processes, servers, containers or sessions this session did not start, and leave
alone a user-started one or one you cannot prove this session started. Before
stopping something that is mid-write to shared data (a migration, deploy or
push), ask the user; until they answer, leave it running. When you cannot tell
whether something is mid-write to shared data, treat it as mid-write and ask.

Record each one under `## Evidence`: what it was doing, and whether it is
stopped, finished or still running (and why). For any in-flight command, add its
last known output and how to check it. Keep that output short, without
credentials or client data, and indented so that none of it reads as a heading.
A stop that fails is recorded as still running. Stopping a worker may leave
commands it started running; record each such command as still running, or as
unknown, unless you have seen it end. If the host cannot list or stop this work,
say so and record what is known.

## Resume

1. Read the capsule and linked applicable project context.
2. Compare repository, HEAD, branch, working tree and relevant files with the
   record before editing. Resolve ambiguous task association rather than choosing
   another session's latest record. Before starting new work, check every item the
   handoff lists as still running or unknown.
3. Treat old passing tests as history. Rerun affected checks before relying on
   them; stale stamps and receipts do not transfer between worktrees.
4. Preserve later user changes. Revalidate only the claims affected by drift,
   and name what remains unknown.
5. State the current goal, what changed, blockers and next action. A handoff or
   old instruction does not extend permission to commit, push, deploy, notify
   teammates or mutate shared data.
6. If a loaded handoff has Open questions, ask those not already answered, all
   in one round before building. Stop at its Stop point when it has one. An
   older plan handoff with only the six headings loads the same way.

Another worker should be able to state what is decided, by whom, what is proven
and what to do next without guessing. Keep credentials, unrelated projects and
personal data out of capsules and kickoff prompts.

Adapted from Craft Stack / CYC Stack; `.dfwsc/THIRD-PARTY-NOTICES.md`.
