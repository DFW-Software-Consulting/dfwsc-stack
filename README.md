<a id="readme-top"></a>

# DFWSC Stack

A delivery gate for coding agents. `dfwsc init` installs skills and hooks into a project. A prompt-submit hook adds project context to each request, and a stop (delivery) gate checks the agent's finished reply for evidence (checks run, limits stated) before it is accepted. Run records stay in the project under `.dfwsc/`.

It is for the developers on DFWSC client projects (currently JC and Diego). It is the DFWSC distribution of an upstream MIT project; see `NOTICE.md` and `UPSTREAM.md` ([NOTICE](https://github.com/DFW-Software-Consulting/dfwsc-stack/blob/main/NOTICE.md), [UPSTREAM](https://github.com/DFW-Software-Consulting/dfwsc-stack/blob/main/UPSTREAM.md)) for attribution and the pinned release.

[Quickstart](docs/quickstart.md) &middot; [Install per host](docs/installation.md#install-per-host) &middot; [Docs](docs/README.md)

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/dfwsc-readme-banner-mobile.svg">
  <img src="docs/assets/dfwsc-readme-banner.svg" alt="Project knowledge informs the next change. Checks produce reviewable evidence, and verified lessons return to the project for the next task or teammate.">
</picture>

DFWSC uses project knowledge to guide the task, checks the work, and carries useful lessons forward. Here&rsquo;s the full workflow:

<a id="workflow-diagram"></a>

![DFWSC workflow: project knowledge informs Scout, Build, Verify and Deliver; failed checks return to the responsible stage, and retained lessons support later work.](docs/assets/dfwsc-workflow-diagram.svg)

[Open the full-size diagram](docs/assets/dfwsc-workflow-diagram.svg) · [Step-by-step walkthrough](docs/dfwsc-workflow.md)

## Supported hosts

| Host | What `init --hosts <host>` writes | How the gate acts |
| --- | --- | --- |
| `claude` | `.claude/settings.json` hooks, `scripts/claude-hooks/dfwsc.mjs`, `.claude/skills/dfwsc/`, `.claude/agents/dfwsc-*.md` | Blocks: the Stop hook returns a block decision and the agent must correct the reply |
| `codex` | `.codex/hooks.json`, `.agents/skills/dfwsc/` | Blocks, same payload as Claude |
| `cursor` | `.cursor/hooks.json`, `.cursor/rules/dfwsc-delivery.mdc`, `.agents/skills/dfwsc/` | Re-prompts: the stop hook returns a follow-up message asking for a corrected reply; the prompt hook cannot inject context, so the rule file carries the protocol |
| `opencode` | `.opencode/plugins/dfwsc-delivery/index.js`, `.opencode/commands/dfwsc.md`, `.opencode/agents/dfwsc-*.md`, `.agents/skills/dfwsc/` | Re-prompts: it cannot veto a reply (see below) |

Every host also gets `.dfwsc/` (engine, `config.json`, install manifest). Details per host: [docs/installation.md](docs/installation.md#install-per-host).

**OpenCode limitation, stated plainly.** OpenCode has no blocking stop hook. The plugin uses an undocumented `experimental.idle` hook; when the gate objects, it queues a follow-up turn. That re-prompts the model after a reply and cannot stop the reply from being shown. The re-prompt was observed working once on OpenCode 2.4.1 in a non-interactive run (2026-11-25); it has not been confirmed in the interactive TUI or on other versions, and the hook may change in any OpenCode release. `doctor` prints this limitation.

## Install

DFWSC Stack is not published to npm. Install from the private GitHub repo `DFW-Software-Consulting/dfwsc-stack` with a clone you have access to:

```sh
gh repo clone DFW-Software-Consulting/dfwsc-stack ~/src/dfwsc-stack
node ~/src/dfwsc-stack/bin/dfwsc.mjs init --project /path/to/project --hosts auto --dry-run
node ~/src/dfwsc-stack/bin/dfwsc.mjs init --project /path/to/project --hosts auto
node ~/src/dfwsc-stack/bin/dfwsc.mjs doctor --project /path/to/project
```

Needs Node.js 22+. The project can use any language. Claude project hooks run through Bash. `--hosts` takes `auto` (default) or a list such as `claude,opencode`. After `init`, reload the AI host and approve its hook-trust prompt; installed files do not prove the hooks are active. Then follow the [quickstart](docs/quickstart.md).

`init` refuses a project that another delivery gate already governs, and writes nothing. Uninstall the other gate first.

Optional: `dfwsc-stack safety install|status|uninstall` adds opt-in safety gates for OpenCode. Every gate is off unless named with `--gates`. Its documentation is `addons/safety/README.md` in the DFWSC Stack source checkout; `dfwsc-stack safety status` shows its state.

<a id="context-engineering-for-enterprise-teams"></a>

## Context engineering: put your project knowledge to work

Load the project's index and matching notes, check consequential claims against current code and your request, then apply and retain what matters. The target project's focused records live under docs/context/ with INDEX.md; engine documentation is not application knowledge.

Find → revalidate → apply to a decision → retain → reuse

### Token optimization: give context a purpose

Load deeper methods only when relevant. Reading-size estimates cannot establish billing or useful reuse; investigation can add work upfront. [Context and measurement limits](docs/context.md).

<a id="what-that-means-in-a-real-task"></a>

### A lesson the next task can use

For the illustrative task-board filter, preserve imported fields even if the screen does not show them. Save the rule and its evidence. A fresh chat adding a count should find/revalidate the same definition of Open tasks. Observe that behavior before claiming successful reuse.

## Get answers you can use

Delivery leads with the result or blocker, actual checks and limits, one useful visual, and links to retained project knowledge. Progress explains consequential decisions. Response-length choices are shown with the first task above; [the response standard](docs/response-standard.md) explains them. Where active, hooks validate structure and recorded readiness. Clarity, semantics and human understanding still need judgment.

## Make it a shared standard

Try a bounded task on a fixed release, inspect the evidence and observe a fresh chat using its knowledge. Confirm hooks in each actual host before rollout. Teams retain ownership of context, verification commands and merge/access controls. Detailed receipts stay local by default. [Engineering standards](docs/code-quality.md) · [Rollout limits](#validation-status)

## How it works

Start with [`/dfwsc`](skills/dfwsc/SKILL.md). The assistant selects relevant methods and a route. The controller records handoffs, runs configured checks and validates evidence freshness, including applicable original-code proof. Failed checks return to responsible work within recorded budgets.

Scout → Build → Verify → Deliver

Recorded stages do not certify comprehension or product correctness. The controller does not continuously monitor the host agent. [Workflow diagram](#workflow-diagram) · [Walkthrough](docs/dfwsc-workflow.md) · [Runtime](docs/runtime.md)

## Skills

Use the single `/dfwsc` entry point and describe the outcome. DFWSC selects supporting methods; you do not need to choose an internal skill. The [method map](docs/dfwsc-method-map.md) and [skill index](docs/README.md) describe the library when you need deeper detail.

<a id="start-with-understanding"></a>
<a id="choose-and-deliver-the-change"></a>
<a id="continuity-learning-and-correction"></a>

## Playbooks

<a id="example-tasks"></a>

Implementation uses Scout → Build → Verify → Deliver. Investigation, planning, review, teaching and recovery have their own recorded routes. The [catalog](catalog/playbooks.json) defines those stages; the [DFWSC guide](skills/dfwsc/SKILL.md#playbooks) links each procedure. Routes and stages support the requested outcome; their completion does not establish product correctness or user comprehension.

### Try a different kind of task

```text
/dfwsc Review this diff for API compatibility, error handling and affected consumers.
Explain the evidence behind the findings. No edits.
```

```text
/dfwsc Make my homepage look better.
```

Run that in the project you want to improve. DFWSC uses the page, content and brand assets to choose type, colors, imagery and layout. Before it extends a design, it checks that the main action is readable, reachable by keyboard and usable on a narrow screen. You see the recommended desktop and phone design, what was tested and any remaining limits. Add preferences in your own words, such as “Keep our logo” or “Show the work we make.”

## Updating

Pull the clone, then run `init --dry-run` and `init` again against the project. Reload the host. Project configuration and run records are preserved. Modified managed files cause a conflict with no writes; merge deliberately before retrying. [Updates, conflicts and removal](docs/installation.md#updating-conflicts-and-removal).

## Validation status

DFWSC is a pilot. Automated tests exercise controller, recovery, context and installation behavior; adapter tests use simulated events. Qualify fresh prompt/Stop, rejection/correction, restart and upgrade in each actual host before making compatibility claims. Inspect configuration, source-bound receipts and retained context on representative work.

The 13 `dfwsc-*` specialist agents are untested in a real host: OpenCode loading them from `.opencode/agents/` and a session handing off at each stage are unconfirmed.

Local hooks are workflow guardrails, not a security sandbox or tamper-proof attestation. Stage/hash/test passes do not certify complete coverage, human comprehension or universal correctness. Speed and token savings remain unestablished. [Evidence and rollout limits](docs/validation.md).

## Documentation

[Browse the guides](docs/README.md) for installation, context, recovery, recipes, frontend design and controller contracts. Start with [onboarding/recovery](docs/onboarding-recovery.md) for setup or interrupted work, and [project tools](docs/project-tools.md) for existing investigation/check recipes.

## Contribute

Open an issue on the repository with the host, Node version, steps and observed result. For source changes:

```sh
TMPDIR=/path/outside/any/git/repo npm test
npm run check:distribution
```

Set `TMPDIR` to a directory with no git repository above it; some tests need a directory with no git above it and fail otherwise. One test runs a real OpenCode binary and is skipped unless `DFWSC_TEST_OPENCODE=1` is set (`OPENCODE_BIN` overrides the binary path); it starts any MCP servers in your global OpenCode config, which can download packages and take a while. Browser tests likewise need `DFWSC_TEST_PLAYWRIGHT`. The local runtime has no third-party dependencies. [Skill-writing guidance](docs/skill-writing.md)

## License

Distributed under the [MIT License](LICENSE).

<p align="right"><a href="#readme-top">Back to top ↑</a></p>
