# Prompt: build the native OMP DFWSC stack

Paste the line at the bottom into a fresh OMP session started in `/home/messyginger0804/dfwsc`. This file is a local handoff: do not commit it.

## 1. Goal

Implement `/home/messyginger0804/dfwsc/dfwsc-stack/worktrees/omp-stack-plan/docs/plans/native-omp-stack.md` slice by slice, in its order: Slice 0, 1, 2, 2a, 3, 4, 5, 6. Each slice ends at a ready PR that JC merges by hand.

## 2. Settled decisions (JC, 2026-12-26)

- JC keeps his global install: every project on his machine runs the DFWSC stack.
- Teammates (Diego and others) opt in per project. Unrelated projects and their personal settings, credentials, models and MCP stay untouched.
- Native OMP assets are authored from behaviour in `agents.dfwsc.config/ai-code-agents/omp`. No symlinks into Claude trees, no hook bridge, no `~/.claude/CLAUDE.md` import. Claude clients keep working.
- `dfwsc-stack` stays the project installer. Extend it; do not build a second one.
- Replies: the full answer is saved as `reply.expand.md`, `reply.md` is rewritten and recounted until it is 1,000 characters or fewer, and only the checked text is shown. `expand` shows the saved full answer once, then the cap returns.
- `/preflight` is a local review with checks. `/ship` runs preflight, parent-approved commits, all CI locally, a local PR review, automatic Must/Should fixes and one prompt for every Consider with the parent's recommendation. Then it pushes, opens the PR, waits for GitHub CI and posts a fresh review that replaces the same comment. It repeats with no round limit until CI is green and the review is ready on the current head, then gives JC the link. It never merges.
- `/discovery` (from Matt Pocock's Wayfinder and Craft's `/craftmap`) and `/greenlight` (from Craft's `/greenlight`) become native skills, as Slice 2a describes.

## 3. Facts established

- `~/.omp/agent/skills` and `~/.omp/agent/commands` are symlinks into `agents.dfwsc.config/ai-code-agents/claude/`. `setup-agent-configs.sh` (`link_omp`) expects `omp/skills` and a `dfwsc-hooks` link, which is missing on the live machine. `config.yml` and `mcp.json` are local copies.
- OMP reads project settings only from `<cwd>/.omp/config.yml` (no walk up the tree), and a project array replaces the global one.
- `dfwsc-stack` already installs `.omp/` skills, a command, a reviewer agent and `dfwsc-safety.js`. Its checks are `npm test` and `npm run check`.
- The plan file is untracked on branch `docs/omp-stack-plan` in the worktree above.
- `/home/messyginger0804/dfwsc/worktrees/project-omp-install` (branch `fix/project-omp-install`) holds someone's uncommitted changes to `README.md`, `bin/dfwsc-stack.mjs` and two tests. It is not yours.
- Reference sources, read only: `/home/messyginger0804/dfwsc/mattpocock-skills/skills/engineering/wayfinder/SKILL.md`, `/home/messyginger0804/craftDigital/craft-stack/skills/craftmap/SKILL.md`, `/home/messyginger0804/craftDigital/craft-stack/skills/greenlight/SKILL.md`.

## 4. Steps

1. Read the plan in full, then the skills it relies on: `dfwsc-design`, `dfwsc-impact`, `worktree-hygiene`.
2. Ask the open questions below in one round and wait for the answers.
3. If JC agrees, ship the plan itself first: commit it on `docs/omp-stack-plan`, run the checks, open a docs PR and hand JC the link.
4. For each slice in order: create a fresh worktree off `origin/main` in the repo that owns the change (`dfwsc-stack` or `agents.dfwsc.config`), implement it, run that slice's checks from the plan, ship it to a ready PR, and wait for JC to merge before starting the next slice.
5. Slice 0 is a record, not code: answer every question in the plan's "Next task" section with evidence from a disposable OMP launch.
6. If OMP cannot hold a reply before it is shown, stop and report it. Do not fake the reply cap.

## 5. Out of scope

- The global cutover (Slice 5) without JC's explicit yes at that point.
- Merging, force pushes, pushing to `main`, skipping hooks.
- Paid model API calls without a yes for that run.
- Reading or copying secrets, env files or auth files.
- Changing Claude Code's configuration or the Craft Stack repo.
- Touching the `project-omp-install` worktree.

## 6. Done when

- Every slice's checks from the plan pass on its PR's current head, with the output recorded in the PR.
- JC's global setup keeps working at every step until Slice 5 is approved.
- A teammate test home with no Claude tree and none of JC's files gets the DFWSC stack only inside the opted-in repo, and plain OMP everywhere else.

## 7. Repo rules

- Worktrees live at `<primary>/worktrees/<slug>` on a fresh branch off `origin/main`, one per slice.
- Delegation mode: the main session plans and delegates; subagents do the work.
- In `dfwsc-stack`, run `npm test` and `npm run check` before any push. In `agents.dfwsc.config`, run its own checks.
- Every PR gets a `pr-review` comment on its current head before it is called ready.
- Replies stay at 1,000 characters or fewer.

## 8. Open questions (ask all in one round)

1. Ship the plan as its own docs PR first? Recommended: yes.
2. One PR per slice, or group Slices 0 and 1? Recommended: one per slice.
3. Project mode only behind an explicit OMP flag on `init`, or by default? Recommended: explicit flag, as the plan says.
4. Where do `/discovery` maps live? Recommended: private local storage by default, GitHub only when asked.

## 9. Stop point

After each slice: a ready PR with its review link, CI result and verdict, handed to JC to merge.

## Paste line

`Read /home/messyginger0804/dfwsc/dfwsc-stack/worktrees/omp-stack-plan/docs/plans/native-omp-stack-prompt.md and follow it; ask its open questions in one round before building.`
