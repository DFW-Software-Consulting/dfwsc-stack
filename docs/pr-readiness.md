# Head-bound PR readiness

Run `dfwsc-stack pr-ready --repo OWNER/REPO --pr NUMBER` with an authenticated
`gh` installation. This is read-only: no comment, stamp, watch, approval request,
retry, commit, push or merge is performed. Exit 0 means the observed PR snapshot
is ready; exit 1 means not ready or a lookup failed. JSON names missing items.
It does not replace local publication verification. It is the hosted-readiness step
of `dfwsc-ship` (`/dfwsc/ship` or "ship this"), not a separate readiness flow.

Ready requires an open, nondraft, mergeable PR, completed nonfailing checks and
legacy statuses on its head, all known required check contexts (including
integration identity), no outstanding changes requests or unresolved threads,
and the authenticated user's latest DFWSC review comment with:

```text
<!-- dfwsc-review -->
## Review

**Verdict:** Ready to merge

<!-- reviewed-head: <exact 40-character head SHA> -->
```

The first marker line, single verdict line, and final SHA line are structural
evidence of a review claim, not proof its content is correct. A later push
invalidates the claim. The reader checks head/base identity again before returning.

Each result includes a canonical `attribution` record with `deckId`, repository,
PR number, head branch, head SHA, source and consistency state. Repository, PR,
branch and head values come from the requested arguments and authoritative GitHub
PR fields when present. Deck/Craft metadata is `unknown` unless supplied with
a caller-supplied `--deck-id` (format-checked, not verified); it is never inferred. Conflicting, malformed or stale local/remote
evidence is not ready. GitHub lookup failures return an explicit unknown
attribution in CLI JSON. Local preflight includes diagnostics but does not block
only because optional Deck metadata is missing.
GitHub is not an atomic snapshot: check/review/policy changes during or after
reading remain possible. Recheck immediately before handoff; GitHub's own branch
rules remain authoritative at merge.

No checks is pending, not success. Neutral/skipped checks are named, not presented
as executed passes. Missing permissions, malformed responses, unknown protection
and incomplete pagination fail closed. The implementation reads classic required
status checks from readable branch metadata and active branch rulesets, not every possible organization policy,
deployment prerequisite, merge queue or human approval rule.
The exact GitHub 403 response stating that the repository's plan lacks rulesets
is reported as `rulesets: unsupported-plan`, not a permission failure. Other 403s,
404s and network failures remain blocking. Root contents are a single listing,
not a paginated endpoint; the 1,000-entry cap is treated as potentially truncated.
An integration-bound required check reported only as a legacy status remains
pending because the status response cannot prove its integration identity.

CodeRabbit defaults to `auto`: base-commit configuration or observed bot activity
requires its current-head approval. `--coderabbit required` requires it even before
any signal. `--coderabbit off` is only for an explicitly approved project policy;
never use it to bypass a pending reviewer. Configuration presence is conservative:
disabled YAML still requires approval unless that explicit policy selects off.
No paid review is requested and no organization-specific setting is assumed.
CodeRabbit must be configured by its owner to submit APPROVED reviews (including
its applicable approval/request-changes settings); comment-only operation cannot
satisfy this condition. The shipping skill takes an override only from an
explicit user decision or approved base-commit project instructions, records
the source, and passes the flag. A PR cannot approve its own weaker policy.

Shipping keeps its two-fix-round budget. A pending/failed external check or missing
approval is reported honestly, not retried until green. No automatic converge
loop, Stop-hook continuation or automatic merge is added.

Stale attribution is reported only when the local checkout has a GitHub remote
matching the PR's repository; otherwise the local checkout is not used and the
diagnostics say it is not bound to the PR repository.
