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

Each result also has `draft` and `promotable`. `promotable` is true when the only
missing item is `draft`: everything else passes, so marking the pull request ready
is what is left. A draft is never `ready`, and the exit code stays 1.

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

The review bot policy defaults to `--coderabbit off`: CodeRabbit never holds a
pull request back. Its approval is not needed, and its own pending or failed
check or status and its changes request do not block, unless branch protection or
a ruleset requires that check. A legacy status is exempt only when the bot
itself created it. Those checks are still listed under `ci`, and do
not count as evidence that CI ran. Unresolved review threads block whoever opened
them, so fix what the bot found and resolve its threads. A person's changes
request still blocks. `auto` and `required` are for a project that wants the bot:
with `auto`, base-commit configuration or observed bot activity requires its
current-head approval; `required` requires it even before any signal. Both need
CodeRabbit set up to submit APPROVED reviews; comment-only operation cannot
satisfy them. For the stack to promote a draft under either policy, the
repository also has to set `reviews.auto_review.drafts: true` in its CodeRabbit
configuration: the default is false, so CodeRabbit skips drafts, and the stack
never promotes before a required approval exists. No paid review is requested and no organization-specific setting is
assumed. The skills take `auto` or `required` only from an explicit user decision
or approved base-commit project instructions, record the source, and pass the
flag. A PR cannot set its own weaker policy.

Upgrading: the default used to be `auto`, which required the current-head
approval of the bot when bot configuration or activity was seen. With the default
`off` that approval is not required, and a pending or failed bot check blocks only
if branch protection or a ruleset requires it; unresolved threads still block. To
keep `auto` or `required`, make it an explicit user decision or put it in approved
base-commit project instructions.

Shipping keeps its two-fix-round budget. A pending/failed external check or missing
approval is reported honestly, not retried until green. No automatic converge
loop, Stop-hook continuation or automatic merge is added.

Stale attribution is reported only when the local checkout has a GitHub remote
matching the PR's repository; otherwise the local checkout is not used and the
diagnostics say it is not bound to the PR repository.

## Draft state

`dfwsc-ship` opens every pull request as a draft. It and `dfwsc-converge` mark it
ready only when `promotable` is true for the current head, recheck, and put it
back into draft before a further push.

```text
dfwsc-stack pr-draft <status|record|ready|undo> --repo OWNER/REPO --pr NUMBER [--target PATH]
```

`record` claims a new open draft that nobody has toggled, right after the stack
opened it, and only when its head is the checkout's `HEAD`. `ready` and `undo` are the only writes (`gh pr ready`); `ready` also
requires `promotable` at the current head and takes `--coderabbit` and
`--deck-id`. The stack acts with your GitHub login, so it cannot see who toggled
a pull request. It therefore stores, under the git common directory, the state it
set and the newest draft toggle event. `ownership: unknown` (no record, a damaged
record, or a later toggle) means `ready` and `undo` refuse until you agree and
`--confirmed` is passed. Worktrees share the record; a new clone has none and asks.

`ready` and `undo` read the pull request again just before writing and refuse if
its draft state, toggle event or head changed. A small window remains: a toggle
between that read and GitHub applying the change cannot be detected, and would be
recorded as the stack's.

Both skills return a stack-owned ready pull request to draft whenever it is
assessed as not ready, after first waiting for checks still pending right after
promotion. A run that stops not ready before that assessment does the same, except that when
only dirty work or a missing push permission stops `dfwsc-converge`, it reads
`pr-ready` first and leaves a pull request that still passes as it is.

Required approvals: GitHub does not request code owners on a draft, so a draft
that needs a human or code-owner approval may read `blocked` and never become
promotable, or be marked ready and then returned to draft. When approval is the
only thing left, mark the pull request ready yourself to request it; the stack
then treats that state as yours and asks before changing it.

A change is recorded only when GitHub shows the new state with a new timeline
event. `outcome: failed` means nothing changed; `outcome: unknown` means it could
not be confirmed, and nothing was recorded, so the next change asks again. A
repository without draft support is skipped.

Limits: a push made outside the stack leaves a pull request ready until the next
ship or converge run; there is no background process. A workflow that skips jobs
on drafts reports `skipped`, which counts as passing; the skills wait and recheck
after marking ready, but a very late start can be missed. Nothing here merges.
