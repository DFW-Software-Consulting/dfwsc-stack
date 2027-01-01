# Native OMP stack

Status: proposed implementation plan; no implementation is authorized by this document alone.
Owner: project maintainer.
Prepared: 2026-12-26.

## Goal and compatibility contract

Preserve JC's global, all-project OMP experience while giving Diego/team an explicit project-only opt-in. A project opt-in may override only the team settings explicitly named by the project policy. It must not alter unrelated repositories, other clients, personal defaults, credentials, model choices, or MCP configuration. Claude clients remain intact.

There are two supported modes:

1. **Global mode (current/preserved):** JC's global OMP configuration and assets continue to govern every project. The stack must not silently replace, symlink over, or bridge those assets.
2. **Project mode (proposed):** an installed project's `.omp/` assets are a self-contained, versioned team subset. OMP uses them only when launched under the project's declared root contract and only for the declared overrides. Existing `dfwsc-stack init` remains valid and continues installing the existing project skills, command, reviewer, safety extension, manifest, doctor, and recovery behavior.

The native source is `agents.dfwsc.config/ai-code-agents/omp` (rules, skills, commands, agents, extensions, config defaults, and enforcement), authored from observed behavior. Do not mirror, convert, import, or execute Claude configuration. The release must contain one owner per asset: native OMP assets have the native source owner; shared stack policy/runtime has the existing DFWSC source owner; no second policy copy is introduced. The project bundle must not depend on a teammate checkout.
The authoritative inventory also includes `extensions/claude-hook-bridge/{manifest,bridge,events,run}.ts`; its manifest names `enforce-response-cap.sh`, `reply-cap-prompt.sh`, `completion-gate.sh`, and `handback-gate.sh`. Treat these as inventory anchors to audit, not as proof that Claude coupling is acceptable.

The migration explicitly replaces, rather than permanently shims, the global live skills and commands symlinked to Claude, `dfwsc-hooks`, personal Claude import/bridge behavior, and scripts or home-directory assumptions. Existing global assets are preserved until the replacement is verified, then removed by an authorized migration step. No permanent compatibility bridge is a success condition. Verify the distinction between an actual live skill symlink pointing to `claude/skills` and the installer behavior that writes project `.omp/skills` from the OMP template source; the latter must never be described as a Claude link.

## Current evidence and boundaries

The current stack already installs `.omp/commands/dfwsc.md`, `.omp/agents/dfwsc-reviewer.md`, `.omp/extensions/dfwsc-safety.js`, and `.omp/skills/` through the same template/manifest path used by the other hosts (`README.md`, `scripts/install.mjs`, `scripts/distribution-contract.mjs`). The extension handles `tool_call`, `session_start`, `session_stop`, and `input`, and currently defers at event time when a global bridge marker is present (`README.md`, “OMP scope and limits”; `templates/.omp/extensions/dfwsc-safety.js`). Current discovery is project-root based and subdirectory launches are documented as unsupported (`README.md`, “Use” and “OMP scope and limits”). Current live host certification is pending; simulations do not establish activation (`docs/host-capabilities.md`, `docs/host-acceptance.md`).

The current installer is project-local and does not write `~/.omp`, `~/.claude`, or `~/.local` (`README.md`, install/use sections; `install.sh`). It preserves modified managed files, records hashes in `.dfwsc/install-manifest.json`, supports dry-run, and has guarded uninstall/recovery (`scripts/install.mjs`, `scripts/recovery.mjs`). These are compatibility facts to retain, not permission to change global state.

Revalidate these claims at implementation time against `AGENTS.md`, `README.md`, `scripts/install.mjs`, `scripts/activation.mjs`, `scripts/distribution-contract.mjs`, `docs/host-capabilities.md`, and `docs/host-acceptance.md`. The native source location and pre-display interception API remain unverified until inspected in the authoritative config repository and a real OMP launch.

## Planning-source comparison

The following are verified source facts, not proposed native behavior. Paths are portable repository/source references.

| Source | Goal | User interaction | Persistence | Completion | Tradeoffs and DFWSC adoption/non-adoption |
| --- | --- | --- | --- | --- | --- |
| Original Matt Pocock Wayfinder — `mattpocock-skills/skills/engineering/wayfinder/SKILL.md` | Find a route to a large destination through a shared map of decision tickets. | Names a destination, maps a frontier, claims tickets, resolves one ticket per session (research may parallelize), and refers to ticket names. | Tracker-backed map issue plus child issues, dependencies, claims, resolutions, and fog/out-of-scope sections; local Markdown is the fallback tracker. | Done when the way is clear and no decisions remain; hand off rather than build by default. | Adopt destination/map-index semantics, decision-not-build tickets, four ticket types, unresolved vs excluded scope, dependencies, claims, focused questions, parallel research, and completion. Do not require a tracker or issue writes by default. |
| Craft `/craftmap` — `craft-stack/skills/craftmap/SKILL.md` | Same map-and-decision goal, specifically GitHub/Craft Stack. | Requires drafts and an explicit yes before every write; checks labels; publishes map/tickets/wiring in order; offers `/greenlight` when the map is complete. | GitHub map issue and child issues, labels, blockers, assignments, comments, and map edits. | No open decisions; then hand off to issues/queue or use `/greenlight`; it does not build. | Adopt exact draft/approval boundaries for opted-in publishing. Correctly treat `/greenlight` as the completion handoff offered by `/craftmap`, not a second PR-readiness flow. Do not make GitHub mandatory. |
| Craft `/greenlight` — `craft-stack/skills/greenlight/SKILL.md` | Turn a plan settled in this conversation into one buildable-agent handoff. | Runs only when explicitly called; if no settled plan is visible, asks one clarifier and stops. | Saves one nine-section handoff outside the project through the handoff store; prints one paste line with its ID. | Saved handoff plus resume instruction; it builds nothing, never pushes, opens a PR, or merges. | Adopt explicit invocation, nine-section shape, secret-safe save, stale/identity validation, and no execution consent. Do not add PR-readiness behavior or imply saved/resumed means approval to build, issue, push, or merge. |

These source facts define the native behavior below; any item marked “proposed” remains subject to Slice 0 verification.

## Chosen design

### 1. Explicit opt-in and root contract

Add an OMP-only mode to the existing installer, with a visible, dry-runnable interface such as:

```text
dfwsc-stack init --target PROJECT --omp-mode project --dry-run
dfwsc-stack init --target PROJECT --omp-mode project
```

The exact flag/config spelling is an implementation decision, but implicit opt-in, environment-only activation, and home-directory discovery are rejected. The project declaration records the selected OMP mode, native bundle version, root identity, and only the allowed override keys. It does not copy personal settings or credentials.

The launch contract must be concrete and testable:

- OMP project mode starts from the project Git root (or an explicitly declared non-Git root), not an arbitrary child directory.
- A launch from a nested directory uses an explicit verified-root procedure: `cd /verified/intended/project/root && omp`. Raw nested starts cannot self-diagnose without a loaded extension, so they must not be promised as supported; if discovery cannot guarantee the same project, report the root-launch requirement rather than loading a parent or sibling project.
- A linked worktree is its own launch root and receives only that worktree's project files; a primary checkout, sibling worktree, and nested repository cannot inherit one another's project opt-in.
- The extension derives config from the launch root and keeps context layering separate: OMP's global/user/session/turn layers remain personal; project files contribute only the declared team subset. Do not treat a context index, a parent directory, or a teammate checkout as a policy source.
- The launch reports effective source and mode without printing secrets, model values, or hidden reasoning.

Document the distinction between OMP config discovery and context layering with a small precedence table. A project setting can narrow or replace only its named team setting; absence means inherit the user's existing value. A project policy may never weaken a stricter personal policy. Conflicting duplicate gates must be detected and either deduplicated by one authoritative owner or rejected; running both global and project enforcement is not acceptable when it can double-block or produce contradictory decisions.

### 2. Native bundle and ownership

Create the versioned native subset from `agents.dfwsc.config/ai-code-agents/omp`: rules, skills, commands, agents, extensions, config defaults, and enforcement. Define a release manifest mapping every installed path to exactly one source owner and a version/hash. `dfwsc-stack` distributes that bundle as product files; runtime never reaches outside the installed project or requires another checkout. Audit every conversion, refresh, import, and regeneration tool in the config repository before release so Claude imports cannot return after installation or update. The native bundle must have inventory/differential tests for every critical gate in the manifest—not only response caps—including completion, handback, safety/enforcement, and any bridge-adjacent gate; each test must prove native behavior and reject a Claude runtime dependency.

Keep the existing shared gate library only where the native extension imports it as the already-authoritative DFWSC implementation. If a native OMP rule differs, decide the owner before implementation; do not duplicate a policy file and hope the two copies remain equal. The distribution checker must reject missing, orphaned, duplicate-owner, symlinked, or stale native assets. Claude templates, `.claude/settings.json`, and Claude client behavior remain separate and unchanged.

### 3. Migration and lifecycle safety

Implement migration as an explicit, inspectable operation, not as a side effect of ordinary project init:

1. Inventory the current global OMP skills/commands symlinked to Claude, `dfwsc-hooks`, personal Claude import/bridge, and related scripts/home assumptions without reading secrets. Record explicitly that `setup-agent-configs.sh` has `link_omp` targeting `omp/skills`, while the live links currently point to `claude/skills`; the project installer is a separate path.
2. Produce a dry-run report listing each candidate, owner, target, conflict, and rollback material. Do not delete or rewrite anything in dry-run.
3. Install the native project subset and manifest, leaving global live assets untouched until all project checks pass.
4. Implement and validate the native gates and response interception in a disposable clean home with no Claude installation. Compare every critical gate against its native contract, then run actual OMP launch checks. This validation is delivered by Slices 1–4 and is the prerequisite for Slice 5's global cutover.
5. Verify real OMP behavior, including pre-display response interception described below. Only then, with explicit authorization, swap OMP-owned links to native assets; restore each prior target on failure and never delete user files.
6. Only after the verified swap, remove replaced global bridge components and obsolete script/home assumptions. Preserve unrelated Claude files and all user-owned files.
7. Update is version-aware and refuses to overwrite modified managed files; it reports conflicts with exact paths and keeps the previous known-good bundle. Uninstall removes only unchanged project-owned assets and never removes global OMP or Claude assets.
8. Rollback restores the prior managed project bundle and migration records atomically where possible. If a partial failure occurs, retain a recovery journal and fail closed for policy enforcement; never claim rollback or installation success without checking observed state.

A conflict includes a user-owned file at a managed path, a symlink with an unexpected target, two owners for one asset, a project policy that weakens a stricter personal rule, an active global gate that would duplicate project enforcement, or a root mismatch. The resolver must not auto-delete, follow symlinks, or silently prefer the team value. Recovery must be safe across nested roots and linked worktrees.

### 4. Native `/discovery` and `/greenlight` (global and project modes)

**Proposed native `/discovery`.** This is a resumable planning map, not a build-task generator and not a forced tracker integration. It combines Wayfinder's destination and map-index model with Craftmap's exact draft/approval boundaries:

- Start by stating the destination and the completion test. Keep the map as an index; each decision ticket holds its own detail and is not restated in the map.
- Use four types: `research` (AFK), `prototype` (HITL), `grilling` (HITL), and `task` (AFK or HITL). Tickets resolve decisions or unblock a decision; they are not implementation tasks.
- Track unresolved questions, dependencies/blockers, claims/ownership, focused questions, and explicit out-of-scope exclusions. Parallelize independent research. Do not create tickets when the route is already clear.
- Default to a private local, project-scoped, resumable map outside the repository. No tracker is required. GitHub publishing is explicit opt-in only: confirm the repository first, scope every write, show drafts before each write, request new approval for changed drafts, and reject stale or concurrent map state rather than overwriting it.
- Completion means the destination is clear, no blocking decisions remain, and unresolved items are either answered or explicitly excluded. It does not execute the build.

The command is available in both global and project modes, for example:

From an OMP session already launched at the verified project root:

```text
/discovery "native OMP stack"
/discovery resume <map-id>
/discovery publish --repo <confirmed-owner>/<confirmed-repo> <map-id>  # explicit opt-in
```

A clear plan completes without unnecessary tickets. A blocked decision asks focused questions; research may proceed in parallel. Existing identifiers are preserved where practical when importing or publishing a map, but identifiers are never guessed or silently rebound.

**Proposed native `/greenlight`.** This is called explicitly only after this conversation has settled the plan, in either mode; a direct command path is allowed:

From an OMP session already launched at the verified project root:

```text
/greenlight
```

If no settled plan is visible, it asks one clarifying question and stops. If blocking decisions remain, it asks one clarifying question and stops; nonblocking open questions are saved and asked together on resume before work, without repeating already answered questions. It never turns a settled-plan handoff into a second PR-readiness flow. It saves one nine-section handoff to private project-scoped storage outside the repository:

1. Goal
2. Settled decisions (decider and date)
3. Facts established (source/command/result)
4. Ordered steps
5. Out of scope
6. Done when
7. Repo rules
8. Open questions
9. Stop point

The handoff is secret-safe, excludes hidden reasoning and credentials, validates the plan's freshness and repository identity, and saves nonblocking open questions for resume. On resume, it asks those remaining questions together before work and never repeats already answered questions. Save/resume is not consent to build, create issues, commit, push, open a PR, or merge; execution requires separate approval later. The response gives one short paste line with the saved ID, using one native syntax: `Run /omp resume --handoff <id>; ask its open questions in one round; stop at a ready PR.` If an existing native resume syntax is already present, preserve and reference it rather than inventing a conflicting one. Never print a fake ID: on save failure, report the failure and recovery command; on stale plan, identity mismatch, or missing storage, refuse to save and explain how to recover. The handoff is valid for both global and project modes.

## Response workflow (both modes)

This is a separate private per-user/session/turn workflow, outside the repository. It must not become project policy, a committed artifact, a credential store, or a hidden-reasoning channel.

For every final answer:

1. Generate the complete user-facing answer as prose only and save it first to private per-user/session/turn `reply.expand.md` outside the repository.
2. Rewrite `reply.md` from that complete answer and recount Unicode code points inclusively over Markdown and whitespace. Repeat rewrite/recount until `reply.md` is at most 1,000 code points; never truncate bytes or emit unchecked first bytes.
3. If retries are exhausted, hold the answer and surface only a short safe diagnostic. `expand` on the prior short answer returns the full saved `reply.expand.md` verbatim for this one response, even when the short answer is already <=1,000; the next turn returns to the normal cap. There is no continuation or remaining-text protocol.
4. Streaming must buffer or stage privately until the complete answer has passed the count and write checks; no partial first bytes may reach display. Retry limits are bounded and distinguish model, write, count, and display failures. A missing, stale, expired, or parallel turn cannot read another turn's files.
5. Retention is bounded and race-safe. Failed writes/counts leave no usable “success” marker and do not expose partial content. Cleanup failure is reported without deleting a newer turn. Raw hidden reasoning, tool traces, credentials, and other secrets are never written to either reply file or emitted in the final answer.

The current post-send warning is insufficient. First prove pre-display interception on a real OMP host using an actual launch and a sentinel response. If OMP cannot intercept before display, stop: require a native OMP host change and do not claim the response contract is implemented. Do not make extra paid model calls for this proof; use the approved real-host fixture/session and deterministic text where possible.

## Ordered implementation slices and checks

### Slice 0 — Revalidate and record contracts

Inspect the authoritative `agents.dfwsc.config/ai-code-agents/omp` tree, current OMP APIs, global bridge behavior, all migration candidates, and every conversion/refresh/import tool. Inventory `extensions/claude-hook-bridge/{manifest,bridge,events,run}.ts` and all manifest-referenced gates, then define differential tests for every critical gate (not only response cap). Record exact root/discovery, config-layer, extension lifecycle, and pre-display interception contracts. Confirm which files are user-owned versus generated, and distinguish actual Claude skill symlinks from installer-created project OMP skills. Also verify the proposed `/discovery` and `/greenlight` command surfaces and their private persistence boundaries in both global and project modes. Do not edit global state. **Check:** static source map, ownership table, conversion-tool audit, critical-gate inventory/differential test list, disposable OMP launches from project root, nested directory, primary checkout, and linked worktree, plus clear-plan, unresolved-map, publish-approval, settled-handoff, stale-state, and save-failure scenarios.

### Slice 1 — First-class native rewrite and installer mode

Author the native OMP rules, skills, commands, agents, extensions, config defaults, and enforcement from behavior; do not convert or mirror Claude files. Compare every critical native gate against its intended contract before packaging. Add the self-contained versioned subset and owner manifest to the release contract. Extend existing init/update/doctor/status/recovery/uninstall paths with explicit OMP-only opt-in while keeping default init behavior unchanged. Add dry-run conflict reporting and preserve manifest hash safeguards. **Checks:** distribution check, fresh project init, repeat/update, modified-file conflict, uninstall, rollback, partial-write recovery, and proof that Claude files/clients remain unchanged.

**Status (2027-01-01).** Done: the explicit `init --omp-mode project` opt-in through init, update, doctor, status, uninstall and recovery; the OMP-only file set with one owner per installed path, checked by the distribution check; dry-run conflict reporting; default `init` unchanged.

Deferred:

- Root identity and allowed override keys in the project declaration (Slice 2).
- Native rules and config defaults, and the per-gate comparison against the private source. They are not copied here because this repository is public.
- An `install.sh` flag.
- Global migration.

Slices 3 and 5 are parked: there is no supported pre-display interception. `/greenlight` is delivered by the merged `dfwsc-greenlight` skill, with handoffs saved in `.dfwsc/handoffs/`.

### Slice 2 — Effective configuration and gate isolation

Implement root launch resolution, project-vs-global precedence, named override allowlisting, strict-personal-policy preservation, and duplicate-gate detection. Ensure MCP, credentials, model choices, unrelated repositories, other clients, and user defaults are byte-for-byte untouched. **Checks:** global-only, project-only, both active, nested launch, sibling worktree, nested repository, conflicting owner, stricter personal policy, and MCP/model/credential isolation fixtures.

### Slice 2a — Discovery and handoff

Implement and verify in this order before Slice 3 and any global cutover: (1) native private map storage, state schema, resume, claims, dependencies, four ticket types, completion, and recovery; (2) `/discovery` local journeys in global and project modes, including clear-plan no-ticket and unresolved-question paths; (3) the explicit GitHub publish adapter with confirmed-repo checks, scoped draft/approval writes, changed-draft reapproval, and stale/concurrent rejection while preserving identifiers where practical; (4) `/greenlight` settled-plan and blocking-question guards, nine-section rendering, secret-safe project-scoped save, identity/staleness validation, grouped resume questions, no-fake-ID failure/recovery, and one-line resume output; (5) acceptance checks for both commands, then integrate them with the native bundle. These steps add no implementation authorization and do not alter existing identifiers unless migration requires it.

### Slice 3 — Response interception and private files

Implement native response interception for both modes before any global cutover. Keep reply files outside the repo and bind them to user/session/turn identity. **Checks:** actual OMP launch/display interception; exact 999, 1000, and 1001 code-point answers; Unicode and Markdown whitespace; streaming; bounded retries; write/count failure; missing/stale/parallel turns; retention cleanup; no leaked first bytes; no hidden reasoning or secrets. If pre-display interception is unsupported, require a native host change and do not claim success.

### Slice 4 — Native preflight and ship

Implement standalone native `preflight` as a local review and check run, not an inventory-only command. It preserves the existing base, committed, staged, unstaged, and untracked inventory; confirms `--base <confirmed-base-ref>`; runs applicable local checks; and never commits or pushes. The underlying CLI is inventory-only: it supplies the diff/status/base facts, while the native OMP skill performs review and check orchestration. Distinguish the current bounded preflight skill/CLI behavior from this planned native behavior in the implementation record.

Implement `ship` for both global and project modes with no fixed review-round or retry-round limit. It includes preflight, parent-assessed scope, exact commit grouping and messages with interactive approval, isolated local CI, and independent local PR-style review before any authorized push. Any verified in-scope Must or Should finding is fixed automatically; every Consider finding is batched into one prompt with evidence, rationale, recommendation, and an explicit per-item choice. Selected items are fixed and declined items are recorded; nothing is silently skipped. Every change re-enters the full cycle. **Checks:** clean/dirty trees, exact approved paths, unrelated-dirty hold, late CI failure, stale verdict invalidation, 4+ review rounds, mixed Consider choices, stable comment identity, and already-merged guard.

### Slice 5 — Verified global cutover

Only after Slices 3 and 4 pass, and with explicit authorization, swap OMP-owned global links from the current Claude targets to native assets. Restore each prior target on failure; never delete user files. Remove obsolete bridge/`dfwsc-hooks` and home/script assumptions only after verified swap. **Checks:** disposable clean home with no Claude, actual global and project launches, proof Claude clients remain intact, and rollback after each injected failure.

### Slice 6 — Verification and handoff

Run focused checks by slice, then `npm run check` and `npm test` for the future release. Record actual output and limitations, with live host evidence labeled separately from simulation. Reconsider the design if root discovery requires repeated exceptions, OMP cannot provide pre-display interception, duplicate gates cannot be deterministic, or a native asset needs a second policy owner.

## Acceptance scenarios

- JC launches OMP in an unrelated repository and retains the same global experience; no project bundle is loaded.
- Diego launches from an opted-in project root and gets only the checked-in native team subset; an unlisted team setting inherits the personal value.
- A project attempt to weaken a stricter personal rule is rejected, not downgraded.
- A project launch cannot read a teammate checkout or another worktree's policy; nested-directory behavior follows the documented root contract.
- Global and project gates do not double-run, conflict, or silently bypass one another.
- `init` with no OMP opt-in remains backward compatible; `--dry-run` writes nothing; update/uninstall/rollback preserve modified and unrelated files.
- The native OMP path has no Claude-tree dependency, while Claude clients remain intact; the check includes an actual launch, not only a file search.
- MCP servers, credentials, provider/model defaults, unrelated repositories, and other clients are unchanged.
- The final answer is intercepted before display, staged privately, counted inclusively at 999/1000/1001 code points, and `expand` returns the prior full saved answer verbatim once before normal cap behavior resumes; no continuation, partial first bytes, hidden reasoning, or secrets are emitted.
- A ship run reaches a fourth or later review round when fixes keep producing actionable findings; there is no fixed two-round or other arbitrary stop, and each round starts with fresh preflight, isolated CI, and independent review.
- A late local or hosted CI failure is diagnosed; any fixable in-scope failure re-enters the cycle rather than stopping at a stale green verdict, while a genuine blocker is held with evidence.
- A review verdict becomes stale after a head change and is invalidated; no stale verdict is reused, and pending checks are awaited rather than blindly rerun.
- Hosted updates use one owned review comment whose ID remains stable across updates; another author's comment is never overwritten, and a stale race is rejected.
- A review containing mixed Consider items produces one batch prompt with evidence, rationale, parent recommendations, and an explicit per-item approve/decline record; approved items are fixed and declined items remain explicitly recorded.
- Any unsupported host capability is reported as not met and blocks the claim until a native host change and real-host recheck exist.
- `/discovery` in global and project modes keeps a private resumable map by default, creates no unnecessary tickets for a clear route, preserves unresolved/excluded state, and publishes to GitHub only after confirmed-repo, scoped-write, and changed-draft approvals; stale/concurrent state is rejected.
- `/greenlight` runs only when explicitly called with a settled plan; blocking decisions trigger one clarifying question and stop, while nonblocking open questions are saved and asked together on resume without repeating answered questions. It saves exactly one secret-safe nine-section handoff outside the repository, emits one real ID paste line, refuses save/resume when the plan or repository identity is stale, and never authorizes execution.

## Native delivery workflow

Both global and project modes use the same planned native delivery workflow while retaining separate configuration scopes. Current repository skills and the underlying CLI remain bounded: the CLI reports inventory/base facts, and the existing preflight skill has its current limits. Planned native behavior adds real local review/check orchestration without changing the CLI into a reviewer. This workflow never becomes response-generation policy; bounded reply generation remains distinct.

1. **Preflight locally.** Run standalone preflight with a confirmed base ref. Inventory base, committed, staged, unstaged, and untracked changes; perform the local review and applicable checks; report scope, conflicts, skips, and evidence limits. Do not commit or push.
2. **Assess and approve.** `ship` reuses the complete preflight. The parent assesses scope, groups only approved paths, proposes exact commit messages, and obtains interactive approval. Unrelated dirty paths, safety failures, cancellation, or an already-merged branch hold. Never create an empty commit.
3. **Commit and isolate CI.** Commit the approved groups/messages, then run all repository CI in isolated disposable resources. A red, skipped, unsupported, or late-failing check is actionable: diagnose and fix it when in scope, then re-enter from step 1. Do not blindly rerun; hold only genuine blockers, and wait for pending checks.
4. **Review independently.** After green isolated CI, obtain a fresh independent local PR-style review of the complete candidate diff. The reviewer is not the parent decision-maker. In every review, automatically fix every verified in-scope Must and Should finding. Batch all Consider findings into one prompt containing each item's evidence, rationale, options, and parent-evaluated recommendation; record a per-item approve/decline choice, fix approved items, and record explicit declines. There are no silent skips.
5. **Repeat without an arbitrary cap.** Any fix, late CI result, stale verdict, or actionable finding invalidates prior evidence and requires fresh preflight, approval, isolated CI, and independent review at the new HEAD. This applies in the fourth round and every later round; repeated ineffective fixes trigger diagnosis rather than blind repetition. Continue until no findings remain and required checks are current and passing.
6. **Publish only when authorized.** After a clean local review/CI cycle, obtain explicit authorization to push. Push the same branch, then create or reuse exactly one PR. Run GitHub CI and obtain a separate fresh hosted review on that same head. Post or update one stable, owned review comment (the same comment ID on updates); never overwrite another author's comment and reject stale races. Any fixable hosted CI failure or actionable hosted finding follows steps 3–5, repushing the same branch/PR and replacing the prior owned comment after fresh CI/review. Never merge.
7. **Return readiness evidence.** Return the manual-merge PR link and review link only when current HEAD matches passing required CI, one ready-to-merge review is posted, no findings are pending, and hosted pr-ready checks are complete. Include the exact SHA and CI evidence. Existing safety, authorization, clean-HEAD, and no-publication-without-approval limits remain in force.

Example:

```text
dfwsc-stack preflight --base <confirmed-base-ref>   # underlying CLI inventory/base facts
# Native OMP prompt: "preflight"                    # standalone local review/checks
cd /verified/intended/repo/root && omp              # required for a nested start
# Native OMP prompt: "ship"                         # workflow above; no fixed review limit
```

Planned checks cover both modes with clean/dirty trees, staged/untracked files, late CI failure, stale verdicts, already-merged and safety guards, cancelled approval, 4+ review rounds, mixed Consider decisions, explicit declined-item records, stable comment ID across updates, and no blind reruns. Future release verification must run `npm run check` and `npm test`; this plan performs no workflow executions.

## Next task

Create the Slice 0 compatibility/ownership record from the authoritative config repository and a disposable real OMP launch. The record must additionally verify the native `/discovery` and `/greenlight` command surfaces, private storage boundaries, GitHub publish approval/rejection behavior, and handoff stale-state recovery. The record must answer: native asset list and single owner, root discovery for nested directories/worktrees, config/context precedence, duplicate-gate resolution, migration candidate ownership, and whether pre-display response interception exists. Do not modify global live assets or claim response enforcement exists until that evidence is captured.
