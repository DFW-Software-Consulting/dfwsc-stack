---
name: dfwsc-review
description: Use when reviewing DFWSC changes, especially high-risk or cross-boundary work, for concrete correctness, security, data-contract, and verification defects.
---

# DFWSC Review

Review the final change against the user's request and the repository's own rules.

## Modes

- **Local** (default): the steps below, reviewing the working tree or branch diff.
- **PR**: used when given a PR number. See PR mode at the end.

## Local steps

1. Capture the requested outcome, acceptance criteria, and affected paths.
2. Inspect the final diff plus relevant producers, consumers, tests, schemas, and configuration.
3. For high-risk work, invoke `dfwsc-reviewer` with the criteria and affected paths, but without implementation advocacy.
4. Validate each finding against current code. Fix valid findings within scope or report why they remain.
5. Re-run checks affected by review-driven edits.

## Review priorities

1. Data loss, authorization bypass, secret exposure, payment or billing errors.
2. Incorrect state transitions, stale or conflicting sources of truth, unsafe migrations.
3. API and data-contract regressions across producers and consumers.
4. Missing error handling, concurrency failures, and operational blind spots.
5. Tests that cannot fail for the intended regression or omit important boundaries.

## Output

List findings by severity with file and line references. If none remain, state that clearly and disclose review scope and verification gaps.

## Rules

- Do not inflate style preferences into findings.
- Matching patterns is not proof of correctness.
- Reviewer provenance is not a substitute for tests or runtime evidence.

## PR mode

1. Fetch with `gh pr view <n> --json title,body,files,headRefName` and `gh pr diff <n>`. If `gh` is unavailable or unauthenticated (for example a sandbox without network), stop and hand back.
2. Review as in local mode, against the PR title and body as the requested outcome.
3. Write the report to a temp file. The first line of the body is the hidden marker `<!-- dfwsc-review -->`. Then:
   - a heading;
   - a 2-4 sentence assessment;
   - a verdict: `Ready to merge` when no MUST-FIX is open (SHOULD-FIX and CONSIDER may remain), `Merge after addressing must-fix items` when MUST-FIX items are open and small, `Needs rework` otherwise;
   - findings under MUST-FIX, SHOULD-FIX, and CONSIDER, each with `file:line`, the problem, and fix steps;
   - on a re-review, a `Changes since the last review` section marking each earlier finding resolved or open.
4. Scan the body before posting. Remove private IPs, email addresses, internal hostnames (`localhost`, `.local`, `.internal`, `.lan`), and the project's `safety.publicText.blockedTerms` from `.dfwsc/config.json`. The public-text gate does not see `--body-file` content, so this scan is the only check.
5. Post once. List the PR's comments and find the one containing the marker authored by the current `gh` login. If found, amend it: `gh api --method PATCH repos/<owner>/<repo>/issues/comments/<id> -F body=@<file>`. Otherwise `gh pr comment <n> --body-file <file>`.
6. Verify by comment id that the posted body matches. Never post a second review comment.
