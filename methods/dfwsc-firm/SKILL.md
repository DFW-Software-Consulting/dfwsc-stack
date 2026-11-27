---
name: dfwsc-firm
description: "Specialists: which dfwsc-* agent a stage hands its work to, with the access each stage allows. Use when a stage's work matches a row below and this host has the agent."
---

# Specialists

Where this host has `dfwsc-*` agents, hand a stage's work to its row's specialist as part of running the stage. Where none is installed, this does not apply and nothing is disclosed. Say "done inline" only when a specialist was available and could not be used.

The parent keeps the run, its records, the review, the acceptance decision and the reply; specialists never write `.dfwsc/`. The lead keeps CLI steps (`investigate`, git, run commands) or gives a command to `dfwsc-check`; read agents are briefed for reading only. Brief each with outcome, files (within the run's allowed paths), constraints, deliverable and check; the brief does not point a specialist at a stage method file. Reports are evidence only. Where the [skill](../../skills/dfwsc/SKILL.md) calls for a fresh-context review (by risk), the `dfwsc-antipattern-sniffer` pass is that review: brief it with the diff, criteria and principles, not the author's reasoning; the lead runs `review-capture` first and records it with `review-record`.

| Stage | Work handed off | Specialist |
| --- | --- | --- |
| frame | none | inline |
| scout | entry points, readers/writers, reusable code; a baseline command | `dfwsc-codebase-locator`, `dfwsc-context-synthesis`; `dfwsc-check` for the command |
| understand | code behavior; runtime, log or environment failures | `dfwsc-codebase-analyzer`; `dfwsc-devops-troubleshooter` |
| impact | consumers, shared state, stored data and queries | `dfwsc-context-synthesis` |
| explore | existing options in the code | `dfwsc-codebase-analyzer` |
| explore (prototype) | throwaway prototype, prototype path only | `dfwsc-frontend-developer` or `dfwsc-backend-architect` |
| design | interfaces, data shapes and patterns to reuse | `dfwsc-codebase-analyzer` |
| challenge | fresh-context attack of plan or diff | `dfwsc-antipattern-sniffer` |
| build | tests first, then one owner per file set | `dfwsc-test-automator`, then `dfwsc-frontend-developer`, `dfwsc-backend-architect`, `dfwsc-database-optimizer`, `dfwsc-deployment-engineer`, `dfwsc-performance-engineer`; else `dfwsc-executor` |
| verify | feedback commands; fresh-context review | `dfwsc-check`; `dfwsc-antipattern-sniffer` |
| teach | an example from the learner's code | `dfwsc-codebase-analyzer` |
| deliver, remember, reflect | none | inline |

Access follows the stage: read and run in scout, understand and verify; read only in impact, design, challenge and teach. Edit-capable specialists appear only in build and the explore prototype. Read drops edit tools and shell; run drops edit tools only, so a run agent's shell can still write files; edit drops neither. Where the host uses permissions, read agents keep web fetch and configured tool servers.

Playbook notes:
- performance: scout and verify give the same measurement command to `dfwsc-check`; build uses `dfwsc-performance-engineer`.
- bug-fix: scout reproduces with `dfwsc-check`; build gives the failing test to `dfwsc-test-automator` first.
- refactor: characterization tests to `dfwsc-test-automator`.
- review: verify uses `dfwsc-check` only, never the same reviewer twice.

Limits: smallest team; one owner per workstream; never two agents on the same files; at most two at once; no agent starts another; re-dispatch once with a tighter brief, then work inline. A hand-off grants no destructive, production, secret, commit, push, publish or deploy action. `dfwsc-check` runs only named commands.
