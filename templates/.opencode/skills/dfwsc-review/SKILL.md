---
name: dfwsc-review
description: Use when reviewing DFWSC changes, especially high-risk or cross-boundary work, for concrete correctness, security, data-contract, and verification defects.
---

# DFWSC Review

Review the final change against the user's request and the repository's own rules.

## Steps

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
