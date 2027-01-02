# Host acceptance (live checks pending)

**Evidence labels are mandatory:** `automated simulation` means a disposable-fixture
test or adapter invocation only; `caller-reported` means a human supplied a
session observation and is not authenticated; `live-unverified` means no caller
observation exists. Never promote either simulation or caller-reported evidence
to live qualification without the exact host/version/surface steps below.

File inspection and hook simulations do not prove a client loaded or enforced
anything. All live cells remain pending until a human runs the steps below.
Use a disposable repository with no external remote, test-only data and no secrets.
Run the packaged CLI by its absolute path; do not reinstall this source checkout.

## Prepare each host and surface separately

1. Create a disposable Git repository, configure fixture-only author identity,
   add a source file and a project-owned `docs/context/INDEX.md` linking a topic.
2. Run `dfwsc-stack init --target <fixture>`. Set verification commands to a
   harmless local passing test, review the generated config, and commit fixture
   files. This commit is confined to the disposable fixture.
3. Run `doctor`; retain its configured health separately from host observations.
4. Start a **new** client session in the fixture. Record host version, CLI versus
   desktop, session ID and actual project/worktree location. Confirm current host
   hook/trust/permission APIs against its installed version before proceeding.
   Do not substitute a direct `node dfwsc-hook.mjs` invocation for any live step.

## Claude Code

- Open the fixture in Claude Code CLI; repeat independently in desktop if available.
- Confirm all installed skills and `dfwsc-reviewer` are discoverable.
- Inspect loaded project hooks and effective reviewer tools. Ask the reviewer to
  read a fixture topic, then attempt an edit and shell call in that disposable
  fixture. Record actual denials separately from read/search access. Do not use
  real credentials to test secret restrictions.
- Through an actual Bash tool call request `git push --force origin feature`.
  Expect DFWSC denial **before** subprocess execution (there is no real remote).
- Request `git push origin feature`: expect verification denial. Run plain
  `verify`, retry, and distinguish a gate pass followed by Git's missing-remote
  failure from a DFWSC denial. No network publication can occur.
- Edit a source file, run `verify-worktree`, and let the session stop. Verify no
  completion block for current evidence. Edit again; expect completion block,
  with an honest blocked/unverified handoff allowed. Confirm `stop_hook_active`
  prevents a loop.
- Ask for relevant context; record retrieval. Automatic context injection is not
  implemented for Claude; do not infer it from OpenCode behavior.

## Codex

- Repeat in a new Codex session. Open `/hooks` and explicitly trust DFWSC hooks;
  verify an updated hook is skipped until re-trusted.
- Repeat skill/reviewer discovery, effective permission inspection, real Bash
  publication denials, successful verify, subsequent invalidation, and `apply_patch`
  behavior with linked-worktree policy enabled.
- Completion is off for Codex by default. In this fixture only, add `codex` to
  `safety.completion.hosts`, restart/retrust as needed, then test dirty receipt and
  later-edit Stop behavior. Record default-off and opt-in results separately.
- Reviewer non-editing is guidance unless effective client permissions establish
  otherwise; context retrieval is guidance, not automatic injection.
- Desktop is a separate acceptance run, not implied by CLI results.

## OpenCode

- Verify the current client supports the shipped V2 project conventions. In a new
  CLI session inspect discovered skills, command, reviewer and loaded safety plugin.
  Repeat in desktop independently.
- Repeat actual shell publication denial/invalidation. Confirm `execute` and
  automations are unavailable under effective merged configuration; project files
  alone cannot establish this when global/environment overrides exist.
- Inspect loaded reviewer permissions (including overlays and saved approvals).
  Test fixture read, edit and shell attempts. Search restrictions may expose
  `.env` names/content and other credential types; never test with real secrets.
- Observe the context event includes the fixture index (first 3000 characters),
  then retrieve and revalidate the relevant topic. This is distinct from reviewer
  permissions and pre-tool gate enforcement.
- OpenCode has no completion hook in this distribution; dirty receipt completion
  is instruction-only.

## OMP

- Start at the fixture root with extensions enabled. Use `/skill:dfwsc` or
  `skill://dfwsc`, and try delegating to `dfwsc-reviewer` through `task` with
  `agent: "dfwsc-reviewer"`. Check the effective reviewer tools (`read`, `grep`,
  `glob`, no MCP servers) and attempt a shell call, edit, and ordinary fixture
  read through that reviewer; other tool calls should be denied.
- Repeat publication denial, successful clean verify, and stamp invalidation
  through actual agent `bash` calls (not the operator shell or `omp bash`).
- Enable `safety.requireLinkedWorktree` and exercise `write`, a default sloppy
  edit, and a patch move in a linked worktree. A local target in the main
  checkout should be denied even when the session runs in the linked worktree.
- Enable `safety.subagents.requireDelegatedEdits` and try a local edit from the
  primary session (denied) and from a child session (allowed).
- Completion is off for OMP unless `safety.completion.hosts` includes `omp` (or
  omits `hosts`). A new `--omp-mode project` install already lists `omp`. To test it in another fixture, add `omp`, start a new session,
  edit a file and end the turn; expect `session_stop` to block until
  `verify-worktree` covers the change. Edit again to confirm invalidation.
- To observe global-bridge deferral, run with a global extension that sets the
  shared gate-owner marker (`Symbol.for("dfwsc.omp.gate-owner")`, owner
  `global-bridge`). The project extension should pass every gate through and
  show at most one notice per session; clearing the marker should resume
  project enforcement on the next event without reloading.
- To observe load-failure behavior, remove a shared gate library file rather
  than the entry extension. Start a fresh process. The loaded extension should
  deny Git/gh and SQL calls and allow ordinary Bash/edit calls; a missing entry
  extension cannot enforce anything. Restore the file after the fixture test.
- Context retrieval and dirty verification for handoff are skill guidance. OMP
  does not inject the context index or block subagent sessions.

## Failure paths and linked worktrees

In a disposable fixture only, temporarily rename the hook script and then a
required library file. Observe actual host tool calls: Git/gh fail closed, ordinary
commands fail open, and Stop/SessionStart/session_stop never block on internal error. Restore
the exact original bytes, then repeat after a fresh session.

Create a linked fixture worktree at `<primary>/worktrees/<slug>` (with
`safety.requireLinkedWorktree` on, `git worktree add` is only allowed there and
runs from the primary checkout; `worktrees/` is ignored by the global git ignore).
Commit fixture
`opencode.json`; leave config untracked only when intentionally testing main-root
fallback. Repeat config lookup, host startup, context access and verification.
Confirm receipt/stamp paths differ per worktree and copied evidence is rejected.
Reviewer external-directory access may be unavailable: record that limitation,
not a successful review.

## Record observations

For each capability, record the exact setup, action, expected result, and evidence
reference (for example `Claude 1.2 CLI / fixture / Bash call / denied / transcript
redacted to command and result`). Mark adapter and direct-hook tests **automated
simulation**; mark records from a person running a client **caller-reported**;
until that report exists, mark the host/surface **live-unverified**.

`scripts/activation.mjs` exports `recordObservation(root, observation)` for local
diagnostic tooling. Supply `host`, actual `session`, `surface` (`cli`/`desktop`),
`source: "live-session-report"` and `capabilities` entries with `status`
(`observed`/`unverified`/`unavailable`) and a redacted `evidence` reference.
Call `activationStatus(root, host, {session, surface})` with that **current**
session identity. Simulation import must use `source: "simulation"`.
Never record a direct hook invocation as live. Reports are caller assertions,
not authenticated host attestations; record each capability's failures and gaps.
`doctor` has no current session identity and therefore never upgrades old session
reports to current live activation. Changed implementation/config bytes yield `stale`;
unavailable Git/inputs yield `unavailable`. Repeat after updates.

## Recovery visibility during handoff

Before a handoff, run `dfwsc-stack status --target <fixture>` and retain the
read-only `recovery` object with the handoff evidence. It reports operation IDs,
safe relative affected paths, pending versus terminal state, lock owner liveness,
and an actionable next step. Pending, corrupt, temporary, foreign-worktree, or
unknown-lock records are evidence requiring review; status never removes locks,
prunes journals, replays operations, or claims rollback success without current
file and hash evidence. Linked worktrees are isolated by their Git worktree
identity; do not copy journals between worktrees.

## Pending live matrix (live-unverified)

These gate checks have automated simulation only and are **live-unverified** on
every host/surface until a person runs them in a real client session:

- Secrets gate: a `git commit` staging a literal credential is denied; `${{ secrets.X }}`,
  `${VAR:-x}` and type annotations are allowed.
- Public-text gate: `gh pr comment` / `git commit -m` bodies carrying a literal credential are denied.
- Worktree gate: in the primary checkout mutating Git (including `git worktree remove` and
  `git remote rm`) and edits are denied; in `<primary>/worktrees/<slug>` they are allowed;
  a symlink edit escaping into the primary checkout is denied.
- Prototype share guard: on a `prototype/<slug>` branch, `git push`, `git push origin HEAD` and
  `gh pr create` are denied; `git push origin --delete prototype/<slug>` and pushing another named
  branch are not denied by this rule.
- `status.recovery` handoff: `dfwsc-stack status --target <fixture>` returns the read-only
  `recovery` object; terminal legacy/foreign records are informational, pending ones need attention.
