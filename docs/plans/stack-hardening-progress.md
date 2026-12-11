# Stack hardening progress

## Phase 0 — P0.1, P0.2

Baseline: `dc30c3f4470f903a6ff6094688e0d771dbf1b338`, Node 24.15.0.
`npm test`: 400 total, 399 passed, 0 failed, 1 optional formatter skip.
`npm run check`: exit 0, distribution passed.
`node bin/dfwsc-stack.mjs doctor`: exit 1; missing local config, managed files,
and OpenCode config. Operational issue only; the local installation is untouched.
The three new focused F1–F3 tests all failed against the baseline, reproducing
the reported defects. These deliberate red tests enter Phase 1 immediately.
Inspection confirms F4–F7: post-check-only state capture, no dirty receipt,
no tracked workflow, and contradictory push documentation.

### Compatibility decisions

- Plain `verify` remains publication verification; `verify-worktree` is explicit.
- Legacy strings retain shell execution; objects use `id`, `executable`, `args`,
  and positive integer `timeoutMs`, with direct argv execution.
- New evidence uses Git-private, per-worktree paths. Legacy publication stamps
  remain readable; newly written evidence binds source and worktree identity.
- Dirty snapshots cover tracked and nonignored untracked files, including modes
  and symlink targets (not their external contents); reject submodules and
  excessive inputs. Publication mode retains clean-HEAD/index support for large
  tracked files and gitlinks without dirty snapshot limits.
  Ignored files are excluded unless named in `verification.inputs`. Environment,
  dependencies, remote services, and transient edit-and-revert races are not attested.
- Missing optional policy keys retain disabled defaults. Explicit invalid values
  are diagnosed, block verification, and use existing malformed-config behavior
  for mutating Git/PR operations. Unknown policy keys warn, not reject.
- Hook health accepts exact generated matchers and explicit universal matchers
  (`*` / `.*`); arbitrary regex equivalence is deliberately not inferred.
- Optional context material lives inside skill references; installation never
  creates/adopts project-owned `docs/context` files.
- Runtime remains dependency-free. Replace pre-20.11-incompatible
  `import.meta.dirname` in distribution tooling. CI is configured for Node 20/24;
  only Node 24 has been executed locally in this work.

No commits, publication stamps in this checkout, reinstall, or external writes.
Live host qualification remains pending throughout; simulations are not activation.

## Phase 1 — P1.1–P1.4

F1–F3 fixed with shared validation and conservative SQL statement handling.
Exact/universal matcher policy and conservative SQL false positives documented.
Node 20/24 Linux PR/push workflow added; external formatter remains optional.
`node --test test/hardening.test.mjs`: 7 passed.
`npm test`: 407 total, 406 passed, 0 failed, 1 skipped; exit 0.
`npm run check`: exit 0. Existing adapter and byte-preserving round trips pass.
An initial negative SQL test exposed greedy comment tokenization; corrected and
reran both required checks successfully. No live-host claims or local repair.

## Phase 2 — P2.1–P2.4

Explicit argv checks, spooled diagnostics, source snapshots, separate dirty
receipts and clean publication stamps implemented. Completion accepts current
dirty evidence, never publication gates. Legacy strings and schema-1 stamps
retain compatibility; new evidence is schema 2. Makefile-first aggregate detection
avoids duplicate checks. Behavioral evidence matrix added to verification guidance.
Focused evidence tests: 8 passed; install/CLI end-to-end tests: 17 passed.
`npm test`: 415 total, 414 passed, 0 failed, 1 skipped; exit 0.
`npm run check`: exit 0.
Initial full-suite runs caught historical reason-string compatibility; retained
those diagnostics without accepting incomplete receipts.
Limits: snapshot bounds and unsupported inputs fail closed; no environment or
transient edit/revert attestation, no expiry. Live completion pending.

## Phase 3 — P3.1, P3.2

Optional context index/topic/history templates, focused retrieval and maintenance,
and impact analysis are installed as portable skills/references. Main delivery
loads impact before substantive implementation. Notices are shipped as template
product files, covering CYC/Craft and credited diagnosis inspiration.
`node --test test/methods.test.mjs`: 1 passed, including all-host byte identity,
reference existence, idempotence and preservation of project-owned context after
install/update/uninstall.
`npm test`: 416 total, 415 passed, 0 failed, 1 skipped; exit 0.
`npm run check`: exit 0.
No mandatory context controller, hashes-as-truth, or blanket documentation rule.

## Phase 4 — P4.1–P4.4

Four bounded portable methods added, with a read-only preflight range helper.
Preflight validates the default/base and merge-base, includes dirty/untracked
inventory, discloses large diffs, and never publishes. Review-fixes requires
paginated review surfaces and an outcome for every finding; review text grants
no authorization. Optional local CI is guidance, not a YAML interpreter or
container controller, and forbids unsafe cleanup/reuse.
`node --test test/preflight.test.mjs test/methods.test.mjs`: 2 passed.
`npm test`: 417 total, 416 passed, 0 failed, 1 skipped; exit 0.
`npm run check`: exit 0. Local CI itself was not executed; no container/host
activation claims. LLM adherence is evaluated separately, not proven by prose.

## Phase 5 — P5.1, P5.2

Per-project locking, persisted backups/intended outputs, terminal/pending journal
states, bounded terminal retention, guarded rollback and ownership validation
implemented. Dry runs remain side-effect-free. Shared host rollback preserves
unrelated bytes or refuses an ambiguous conflict. Journals are Git-private or
explicitly ignored outside Git; live/unknown locks are never aged out.
Activation diagnostics separate simulated/stale/unverified/unavailable and
current-session caller observations. No hook invocation auto-certifies activation.
Exact manual acceptance procedures cover each host/surface and linked worktrees.
`node --test test/recovery.test.mjs test/host-config.test.mjs`: passed.
`npm test`: 423 total, 422 passed, 0 failed, 1 skipped; exit 0.
`npm run check`: exit 0.
Limits: recovery does not restore directories or defend against hostile concurrent
filesystem changes; same-span user edits require manual recovery. Observation
imports are caller assertions, not authenticated host attestations. All live
acceptance is pending, not a blocker to the simulated implementation.

## Authorized local-install repair (follow-up)

New mandatory workflow preflights interrupted delivery because this checkout's
old installation had no config. The user separately authorized an audit, verified
private backup, exact proposal, and then its application.

- Source: committed `dc30c3f4470f903a6ff6094688e0d771dbf1b338` v0.2.0,
  not the unfinished hardening templates.
- Applied 46 approved operations: 39 new files, six product-file updates and the
  manifest update. The existing command stayed byte-identical.
- Restored only the existing OpenCode scope and shared hook runtime. No
  Claude/Codex hook registration, global settings, external CLI installation,
  publication stamp, commit or external service mutation.
- The plugin mismatch matched historical upstream bytes exactly; the other
  recorded existing files matched their manifest. Originals and repair recovery
  metadata are retained in the verified private backup.
- Both `deliver` and `review` preflights returned `dfwsc`, with their capabilities
  true. Their evidence is structural only: no trusted external CLI was available.
  Shipping remains unavailable and unauthorized.
- `node bin/dfwsc-stack.mjs doctor`: exit 0; config and installed hashes pass.
  Its activation diagnostics remain unverified for all three hosts.

This explicit follow-up permission supersedes the initial no-local-repair
restriction only for those approved operations. Further local adoption of the
hardening product is not authorized by the repair.

## Phase 6 — P6.1, P6.2

Development-only deterministic evaluators cover feature legacy data/indirect
consumers, refactor output forms, read-only consequential review, and indexed
context revalidation. Each intended contract has rejected negative candidates.
Evaluators/reference answers remain outside candidate workspaces and outside
the installed package. Fixture self-tests are not model trials.

The host capability matrix distinguishes static policy, simulated execution,
portable guidance and live-pending behavior, including completion differences,
context injection, reviewer search/secret limits, linked worktrees and desktop/CLI.
Manual acceptance steps are in `docs/host-acceptance.md`. Live host qualification,
fresh-session model usability and hosted CI remain pending.

### Review-driven hardening

The earlier reviewer launch had no file tools and is not counted as a review.
A subsequent bounded excerpt review identified concrete defects, which were
fixed with regression coverage:

- Structural JSON-path rollback replaces generic fragment search; it cannot
  redirect an old one-character change into an unrelated user field.
- SQL rejects unsupported semicolon-free statement sequences, executable/dialect
  comments, dollar quotes, aliases, non-simple targets and unknown read-side
  function calls. Ordinary predicates and selected standard aggregates remain
  supported.
- Declared extra verification inputs reject symlinks rather than pretending their
  referents are content-bound. Ordinary tracked symlink targets retain documented
  target-only semantics.
- Rolled-back journals cannot be replayed to undo an identical reinstall.
- Rollback preserves later permission changes and records restoration intent
  before each write, so interrupted recovery can recognize restored output.

Dirty snapshot bounds/submodule refusal remain documented limits, not claims of
complete support. Plain clean-HEAD publication remains available for large tracked
files and clean submodules. Conservative SQL false positives are disclosed.
Publication honors configured submodule exclusions, as legacy verification did;
excluded submodule working-tree bytes are not attested.

The repaired project reviewer subsequently inspected the full tracked diff and
new source files with read/search access. Its first pass found nine items:

| Finding | Disposition and regression |
| --- | --- |
| SQL escaped strings / nested comments / ambiguous `--` | Reject unsupported token boundaries; three dialect cases exercised without a live DB |
| Publication compatibility | Separate clean-HEAD/index identity from dirty snapshots; large tracked file and clean/dirty submodule fixtures |
| Dropped independent checks | Prefer Make only for same-named targets; collapse only literal dependencies; independent npm checks retained |
| Ordinary reads rejected | Permit simple predicates and selected standard aggregates; unknown function calls still rejected |
| Opaque nested repositories / vacuous isolation test | Exclude Git-reported nested project content explicitly; foreign receipt test uses sibling worktree and checks rejection reason |
| Null verification lost enabled policies | Diagnose the object field without throwing; enabled SQL policy remains enforced |
| Captured output persisted | Keep stdout/stderr in CLI response only; receipt contains command identity and result metadata |
| Retention error undid success | Post-commit retention is best-effort with actionable warnings; injected cleanup failure leaves completed writes intact |
| Incomplete preflight inventory | Resolve repository toplevel and use full `--name-status` paths; subdirectory/long-path fixture |

All 11 newly added regression scenarios failed against the reviewed implementation
before fixes. They then passed; a positive aggregator case and real v0.1.0
manifest-path compatibility fixture were added as well. The legacy manifest is
retained as a development fixture, with no source dependency on repository history.
The second independent pass cleared seven findings and found residual SQL token
ambiguities plus a Make prerequisite regex crossing into recipe lines. Four SQL
cases, the Make recipe case and the configured-submodule compatibility case all
failed before the final fixes and now pass. The Make parser is line-bounded;
unsupported bracket escapes, overlapping comments, lone carriage returns and
MariaDB executable comments are denied. Both review fix rounds are complete; no
additional independent pass after the second fixes is claimed.

The remaining review limits are live database/client behavior, Node 20 execution,
and applying a historical installation rather than only exercising its manifest
paths in dry-run fixtures. Source/mirror equality is independently checked by the
distribution command. The supplied Craft notices contained the copyright notices
already retained in the distributed third-party notice; no additional copyright
holder was invented.

### Resumed verification evidence

- `node --test test/evals.test.mjs test/evidence.test.mjs test/hardening.test.mjs test/recovery.test.mjs test/host-config.test.mjs`:
  67 passed, 0 failed, 0 skipped; exit 0.
- After both review fix rounds, `node --test test/review-regressions.test.mjs test/evidence.test.mjs`:
  33 passed, 0 failed, 0 skipped; exit 0.
- `npm test`: 457 total, 456 passed, 0 failed, 1 skipped; exit 0.
- `npm run check`: exit 0; source and OpenCode mirror agree.
- Optional external formatter remains skipped; its prerequisites were not supplied.
- Package dry-run inspection confirmed shipped notices and host acceptance docs,
  and excluded development evaluations, tests and the local installation.

No source change is represented as a clean-HEAD publication stamp. Final checks
are rerun after this documentation update.

## Final scope and handoff

P0.1–P0.2, P1.1–P1.4, P2.1–P2.4, P3.1–P3.2, P4.1–P4.4,
P5.1–P5.2 and P6.1–P6.2 are implemented with local fixture evidence. Live
qualification remains explicitly pending under the plan's permitted manual
acceptance path. There is no known implementation blocker remaining.

| Area | Changed source |
| --- | --- |
| CLI, installation, recovery, inventory, activation | `bin/dfwsc-stack.mjs`, `scripts/install.mjs`, `scripts/host-config.mjs`, `scripts/recovery.mjs`, `scripts/check-runner.mjs`, `scripts/preflight.mjs`, `scripts/activation.mjs` |
| Shared evidence/policy runtime | `templates/.dfwsc/hooks/lib/` config, validator, evidence, Git, SQL and completion modules, plus byte-identical OpenCode mirror |
| Portable methods and references | `templates/.opencode/skills/dfwsc*`, including optional context templates and five new methods |
| Distribution and attribution | `scripts/check-distribution.mjs`, `package.json`, `templates/.dfwsc/THIRD-PARTY-NOTICES.md`, `.github/workflows/ci.yml` |
| Regressions and evaluations | New evidence, hardening, methods, preflight, recovery, review-regression and evaluator tests; `test/fixtures/legacy-manifest-v0.1.0.json`; development-only `evals/` |
| Documentation | `README.md`, `docs/host-capabilities.md`, `docs/host-acceptance.md`, this progress record |

The approved local repair additionally changed the explicitly proposed untracked
installed files and created `opencode.json`; it did not install the new hardening
templates. Original backup and repair journal remain private and outside source.
The maintainer subsequently authorized committing the implementation, pushing a
feature branch and opening a PR, but not merging, deployment or shared-data changes.
A separately installed upstream v0.2.0 CLI at the committed baseline passed the
shipping preflight and doctor. Root-only ignore rules keep the repaired local
runtime out of the implementation commit; distributed templates remain tracked.
Publication still requires independent committed-diff review and successful trusted
CLI verification on the clean committed HEAD. This record does not claim those
later shipping steps have completed.

### Additional shipping review round

The maintainer authorized one further bounded fix-and-review round after committed
review identified publication-reader compatibility and filesystem mode prediction.
New publication stamps now retain schema 1 with additive source-bound fields;
new readers strictly validate them, while baseline readers retain their original
HEAD/config guarantees. Dirty receipts remain schema 2.
Recovery records observed output permissions after writes, not a POSIX prediction.
An interrupted write without a persisted observation relies on content hashes and
cannot establish whether output permissions later changed.

The publication schema regression and simulated non-POSIX output-mode regression
both failed before the fixes. The focused evidence/recovery/review-regression
suites then passed all 46 tests. This does not constitute execution on Windows or
live host qualification. The three nonblocking CONSIDER findings (empty
verification object defaults, returning recovery IDs, and preflight missing-base
diagnostics) remain deferred rather than expanding this fix round.
