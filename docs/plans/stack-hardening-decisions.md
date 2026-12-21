# Stack hardening: Craft Map and compatibility decisions

Status: decisions recorded for the six hardening workstreams. This note lives with
the other plans in `docs/plans/`, which is excluded from the release bundle.
Craft Stack is reference material only: no Craft controller, host API, evidence or
source text was copied, so no additional third-party notice was required.
Evidence from Craft is never DFWSC evidence.

## Craft Map

| Craft concept | DFWSC target files | Adapted or rejected | Compatibility impact | Test location |
| --- | --- | --- | --- | --- |
| Worktree policy | `templates/.dfwsc/hooks/lib/gates/worktree.mjs`, `git.mjs`, `git-state.mjs` (and the OpenCode mirror) | Adapted: linked-worktree-only mutation, worktree identity, constrained `git worktree add`. Rejected: Craft's execution controller. | Only active under `safety.requireLinkedWorktree`; off stays off. Primary-checkout mutators that were previously allowed are now denied when on. | `test/worktree-policy.test.mjs`, `test/base-compat.test.mjs` |
| Secret scanning | `gates/secrets.mjs`, `gates/public-text.mjs` (and mirror), `README.md` threat-model limits | Adapted: credential-name rules, an untracked-file scan and safe diagnostics. The literal token patterns (`contentPatterns`) are unchanged; token families such as `ghs_`, `glpat-`, `npm_`, `SG.` and `AIza` are not detected. Rejected: any guarantee claim or bypass flag for false positives. | Stricter denials for literal credentials; documented skips (binary, over 1 MB, nested repos, over-long lines). | `test/new-gates.test.mjs`, `test/base-compat.test.mjs` |
| Project/issue attribution | `scripts/attribution.mjs`, `scripts/pr-ready.mjs`, `scripts/preflight.mjs`, `bin/dfwsc-stack.mjs`, `docs/pr-readiness.md`, ship/converge/preflight skills | Adapted: one canonical, read-only attribution record. Rejected: inferring Deck IDs from branch names or text; creating or writing issues. | New `attribution` object in `pr-ready` and `preflight` output and a new optional `--deck-id`; existing fields unchanged. | `test/pr-ready.test.mjs`, `test/review-fixes.test.mjs` (preflight attribution) |
| Manifest/template drift | `scripts/distribution-contract.mjs`, `scripts/check-distribution.mjs`, `scripts/release-bundle.mjs`, `scripts/recovery.mjs` (managed-path rule) | Adapted: single list of release files and managed-path rule. Rejected: a second shipgate command. | Release checks fail on missing/orphaned templates or README drift; install manifests and customised installed files are untouched. | `test/distribution.test.mjs`, `test/ship-skill.test.mjs` |
| Host acceptance | `docs/host-acceptance.md`, `scripts/host-config.mjs`, `scripts/activation.mjs` | Adapted: mandatory evidence labels and an explicit pending live matrix. Rejected: treating simulation as live activation. | Host files with a user-owned incompatible `PreToolUse` matcher are refused rather than widened. | `test/host-config.test.mjs`, `test/hardening.test.mjs` |
| Recovery visibility | `scripts/recovery.mjs`, `scripts/status.mjs`, `docs/host-acceptance.md`, `README.md` | Adapted: read-only recovery view with worktree identity. Rejected: auto-rollback, replay or lock removal. | Journals gain an `identity` field; older journals stay readable and rollback-able (managed paths only). | `test/recovery.test.mjs`, `test/status.test.mjs` |

## Per-workstream decisions

### 1. Worktree policy

- With `safety.requireLinkedWorktree`, the primary checkout and the default branch deny every mutating Git command, including `git worktree remove|prune|move|repair|lock|unlock` and `git remote add|rm|rename|set-url`.
- `git worktree add` is the only allowed worktree mutation. Its destination must be a literal direct child of `<primary>/worktrees/`: no variables or substitutions, never inside the git directory.
- Read-only allowlist: `status`, `log`, `diff`, `worktree list`, `remote -v` and similar forms stay allowed everywhere, so preflight and diagnostics keep working. Unknown mutators are denied.
- Edits are judged by the worktree holding the target. A symlink that resolves into the primary checkout or another repository is denied; an in-repo symlink inside a linked worktree is allowed. Foreign or ambiguous worktrees are denied.
- Compatibility: the policy is off unless the config sets it. The `.dfwsc` and OpenCode copies are byte-identical.

### 2. Secret scope and README limits

- Scanned: staged and unstaged diffs (external diff drivers and textconv disabled), nonignored untracked text files up to 1 MB, and command and public text.
- Not scanned: nested repositories, binary files, files over 1 MB and unreadable files (their names still pass the `.env`/key-file name rules); lines over 1 MiB (first and last halves only); multi-line values; shell-escaped blanks; values glued to `$(...)`; values starting with `{`, `[` or `(`; unquoted URL credentials; concatenated pieces. Values over 512 characters are denied. A scan that cannot run refuses the commit.
- The README threat-model section lists each limit. The gate is a guardrail, not a guarantee, and there is no bypass for false positives; references, placeholders and env lookups stay allowed.
- Findings report location and context, never the matched value.

### 3. Deck ID and attribution

- Deck ID is `unknown` with no inferred source. No authoritative Deck/Craft metadata source exists in DFWSC, so it is set only through the caller-supplied `--deck-id` input to `pr-ready`. It is format-checked (a malformed ID is rejected) but not verified against any source; the record's source is `github-pr+caller-supplied-deck-id`.
- The record carries Deck ID, repository, PR number, branch, head SHA, source, consistency and diagnostics. Consistency values are `validated`, `stale`, `conflict`, `malformed` and `unknown`.
- Repository, PR, branch and head come from the requested arguments and GitHub's PR fields. A conflicting or malformed record cannot authorize readiness. Local HEAD is compared only when the checkout has a remote matching the PR repository, and a differing head reports `stale`.
- Missing Deck ID does not block local preflight. No issue or PR write is performed.

### 4. Single distribution contract

- `scripts/distribution-contract.mjs` is the one source for release directories, documents, required files, the template list, package files and the managed-path rule. `check-distribution`, `release-bundle` and `recovery` all consume it.
- Required files and the template list come from the contract: a missing required file, or a template that is missing or not listed (orphaned), fails the check. Docs and scripts are checked for presence only, not for orphans. `docs/plans/` is excluded from the release bundle and the package.

### 5. Host evidence labels and matcher preservation

- Evidence is labelled `automated simulation`, `caller-reported` (unauthenticated) or `live-unverified`. Every live cell stays pending until a person runs it in a real client; simulation never counts as activation.
- Host merge preserves user settings. A `PreToolUse` matcher that is absent, empty, `*`, `.*`, the generated matcher, or a regex covering the required tool names is kept as is. An incompatible user-owned matcher is refused, not widened. Health inspection uses the same coverage rule.
- The acceptance doc names setup, action, expected result and evidence per capability, covers linked worktrees at `<primary>/worktrees/<slug>`, and lists the pending live matrix.

### 6. Recovery identity and legacy semantics

- Journals and lock owners record the worktree identity (root, git dir, common dir). `status`/`doctor` show a bounded read-only view: operation ID, state, safe relative affected paths, intended and observed outcome, owner, and next action.
- A foreign-worktree journal is never consumed by this worktree. Outside Git there is no identity and journals report normally. Inside Git, an identity-less (legacy) journal is informational when terminal and needs attention when pending.
- `rollback --operation` still works for legacy journals only when the root matches and every path is managed. A stale `*.tmp` file reports as pending; nothing removes it automatically. Locks are never removed by age, journals are never replayed, and rollback success is never claimed without evidence.

## Ship naming and readiness

- The canonical name is `dfwsc-ship`, invoked as `/dfwsc/ship` where command routing supports it, or "ship this". The skill directory name and frontmatter are unchanged.
- No Green Light or second readiness flow was introduced. `dfwsc-preflight`, `dfwsc-ship` and `dfwsc-converge`/`pr-ready` remain the single flow. Attribution is an added field in their output, not a new gate engine.

## Exclusions preserved

- No desktop-app work and no installer-platform work (installer code received only the minimum needed for the distribution check and recovery identity).
- No new runtime dependency, hosted controller, mandatory context database, automatic commit/push/merge, or live-host claim from simulation.
- No secrets, hostnames or machine-specific paths were introduced, and no external write is performed by the new checks.
