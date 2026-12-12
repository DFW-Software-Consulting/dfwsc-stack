# Head-bound PR readiness

Run `dfwsc-stack pr-ready --repo OWNER/REPO --pr NUMBER` with an authenticated
`gh` installation. This is read-only: no comment, stamp, watch, approval request,
retry, commit, push or merge is performed. Exit 0 means the observed PR snapshot
is ready; exit 1 means not ready or a lookup failed. JSON names missing items.
It does not replace local publication verification.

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
GitHub is not an atomic snapshot: check/review/policy changes during or after
reading remain possible. Recheck immediately before handoff; GitHub's own branch
rules remain authoritative at merge.

No checks is pending, not success. Neutral/skipped checks are named, not presented
as executed passes. Missing permissions, malformed responses, unknown protection
and incomplete pagination fail closed. The implementation reads classic required
status checks and active branch rulesets, not every possible organization policy,
deployment prerequisite, merge queue or human approval rule.

CodeRabbit defaults to `auto`: base-commit configuration or observed bot activity
requires its current-head approval. `--coderabbit required` requires it even before
any signal. `--coderabbit off` is only for an explicitly approved project policy;
never use it to bypass a pending reviewer. Configuration presence is conservative:
disabled YAML still requires approval unless that explicit policy selects off.
No paid review is requested and no organization-specific setting is assumed.

Shipping keeps its two-fix-round budget. A pending/failed external check or missing
approval is reported honestly, not retried until green. No automatic converge
loop, Stop-hook continuation or automatic merge is added.
