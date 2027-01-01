# Native OMP Slice 0 compatibility and ownership record

Status: Slice 0 evidence record; no implementation authorization. Date: 2026-12-27.

## Verdict

The current stack can launch OMP with a disposable home and a loopback-only Ollama model. Project extension discovery is root-local: a primary checkout and linked worktree load their own `.omp/extensions`, while a raw nested-directory launch does not load the parent project extension. The existing response-cap path is a post-generation `session_stop` continuation, not proven pre-display interception. Therefore response enforcement is **unsupported/unverified**, and Slice 1+ response-contract work must stop until a native host interception point is available and demonstrated.

`/discovery` and `/greenlight` are absent from the authoritative native OMP command/skill tree. No private map/handoff storage, GitHub approval adapter, stale-state recovery, or save-failure contract exists there. These are explicit unsupported cases, not inferred behavior.

## Evidence and sources audited

- Plan and prompt: `docs/plans/native-omp-stack.md` and `native-omp-stack-prompt.md` (read in full).
- Stack rules: `AGENTS.md`, `README.md`, `docs/host-acceptance.md`, `docs/host-capabilities.md`.
- Native source: `agents.dfwsc.config/ai-code-agents/omp` at source revision `377a8d2`; audited `AGENTS.md`, `README.md`, `RULES.md`, `config.yml`, `mcp.json`, `agents/`, `skills/`, `commands/`, `extensions/`, and tests.
- Installer/distribution: `scripts/install.mjs`, `scripts/distribution-contract.mjs`, `scripts/activation.mjs`, `scripts/recovery.mjs`, `scripts/status.mjs`, and all `templates/.omp/*`.
- Bridge anchors: `extensions/claude-hook-bridge/{manifest,bridge,events,run}.ts`; the manifest references 19 scripts: 13 blocking tool gates and 6 advisory lifecycle scripts, including response-cap, completion, and handback.
- Behavioral references: Wayfinder, Craftmap, and Greenlight source skills were read from their reference checkouts; their checkout revisions were not recorded.

## One-owner inventory

| Asset | Current owner | Evidence / compatibility decision |
| --- | --- | --- |
| Project OMP command, reviewer, safety extension, portable skills | `dfwsc-stack/templates/.omp` | `distribution-contract.mjs` lists the three native OMP product files and `.omp/skills/*`; installer writes only the target project. |
| Shared enforcement library | `dfwsc-stack/templates/.dfwsc/hooks/lib` | OMP safety imports the project-installed shared library; keep one policy owner. |
| Native OMP global rules/agents/extensions/config | `agents.dfwsc.config/ai-code-agents/omp` | Authoritative source; not a generated Claude mirror. |
| Claude hook bridge and its manifest-referenced scripts | `agents.dfwsc.config/ai-code-agents/omp/extensions/claude-hook-bridge` plus Claude hook source | Compatibility bridge only; not an acceptable native project owner for the planned rewrite. It currently reads Claude paths and must not become a project dependency. |
| User config and MCP config | OMP host (`~/.omp/agent/config.yml`, `mcp.json`) | README states these are mutable copies, not symlinks; project mode must not copy personal values. |
| `/discovery`, `/greenlight`, private storage, publish adapter | **No owner / absent** | Search for `discovery`, `greenlight`, `craftmap`, `wayfinder` in native source found no command or skill implementation. |

The stack distribution checker rejects symlinked template paths, and the installer refuses symlinks in managed paths. No project bundle may reach a teammate checkout or Claude tree.

## Root, discovery, and precedence contract

Static source and live observations agree on the following current contract:

1. OMP user assets come from its own agent directory; README says it never reads Claude, Codex, or OpenCode config roots.
2. Project assets are discovered from the launch root's `.omp` directory. A raw nested launch must not be promised as supported; the safe procedure is `cd /verified/project/root && omp`.
3. A linked worktree is a separate root. Its project files are independent and must not be inherited from the primary checkout or a sibling.
4. User/global config and MCP copies remain mutable personal state. Project files may only provide an allowlisted team subset; absent keys inherit. A project policy cannot weaken a stricter personal rule.
5. Duplicate gates are unsafe. The project extension checks `Symbol.for("dfwsc.omp.gate-owner")` at event time and defers to an active global bridge, avoiding double execution. A future native bundle must instead assign one owner per gate and reject conflicting duplicate owners.

Current precedence table:

| Layer | Current meaning | Project-mode requirement |
| --- | --- | --- |
| User/global OMP config and MCP | Personal defaults and credentials; mutable host-owned copies | Preserve byte-for-byte unless user explicitly changes them |
| Project `.omp` assets | Root-local extension, command, agent, and skills | Only declared team overrides; no secrets/models/MCP |
| Session/turn | OMP runtime state | Private and never committed or used as policy |

## Critical-gate differential inventory

The bridge manifest is the differential baseline, not proof of native ownership. Every listed blocking tool gate requires a native counterpart or an explicit unsupported result before cutover; advisory lifecycle scripts are compared for behavior and ownership separately:

- Git safety: `git-guard`, `commit-gate`, `pr-gate`, `checks-gate`, `public-repo-text-gate`, `worktree-gate`, `merge-gate`, `no-agent-mention`, `no-Google-URL-redirect`.
- Tool boundaries: `delegate-gate`, `read-size-gate`, `require-acceptance-criteria`, `shared-db-write-gate`.
- Advisory lifecycle scripts (not blocking gates): `enforce-response-cap`, `reply-cap-prompt`, `context-docs-start`, `clock-reminder`, `completion-gate`, `handback-gate`; Claude-only `message-display-cap.sh` is not bridged and has no OMP counterpart.

The project safety extension directly evaluates the shared library for tool calls; it does not implement the bridge lifecycle scripts. The lifecycle scripts are advisory, never a gate: missing scripts, failures, timeouts and crashes warn and let the turn or prompt continue. A blocking `session_stop` result can request at most one continuation because `stop_hook_active` suppresses a second; this remains advisory bridge behavior, not a native blocking guarantee. The bridge lifecycle source maps response-cap to `session_stop`, prompt context to `before_agent_start`, and handback to `turn_end`/`yield`. The differential must compare behavior, not file names, and must record one owner for each row.

## Conversion, refresh, and duplicate risks

- Native source contains converted agent files and explicitly documents conversions from Claude formats; `omp/AGENTS.md` imports `~/.claude/CLAUDE.md`, and the bridge resolves Claude hook assets. These are migration candidates, not acceptable project dependencies.
- `setup-agent-configs.sh` is a global-linking/refresh mechanism outside the stack installer. Its documented `link_omp` target is `omp/skills`, while read-only `readlink -f` inspection at record time resolved `~/.omp/agent/skills` and `~/.omp/agent/commands` to `ai-code-agents/claude/skills` and `ai-code-agents/claude/commands`; `AGENTS.md`, `APPEND_SYSTEM.md`, and `agents` resolved to the `worktrees/omp-delegate-reads` OMP checkout. The live host can therefore run assets from a worktree other than audited revision `377a8d2`; this mismatch must be inventoried and resolved only by an authorized migration.
- The stack installer is separate: `scripts/install.mjs` distributes project `.omp` files and never writes home/global config. `distribution-contract.mjs` names those files; it does not convert Claude files at install time.
- `config.yml` and `mcp.json` are copied once by global setup because OMP rewrites them; symlinking would create an unintended write path. A project bundle must not use them as personal-state shims.

## `/discovery` and `/greenlight` compatibility

Static search found no native command or skill surface for either command and no implementation of the required private persistence boundary. Consequently the following are unsupported and unverified:

- private project-scoped resumable map storage, claims, dependencies, four ticket types, clear-plan completion, or recovery;
- explicit GitHub publish only after confirmed repository, scoped drafts, approval, changed-draft reapproval, and stale/concurrent rejection;
- nine-section Greenlight handoff save, real ID output, identity/freshness validation, grouped resume questions, save-failure cleanup, or stale-state recovery.

Wayfinder and Craftmap/Greenlight references establish intended behavior only; they are not runtime evidence.

## Disposable real-host observations

Host: installed production `omp/19.8.14`; local model: `ollama/qwen3.5:4b`; no paid provider, credentials, or network model request. Each run used a fresh `HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, and `PI_CODING_AGENT_DIR`; fixture repository and linked worktree were disposable.

Commands (representative):

```text
node <dfwsc-stack>/bin/dfwsc-stack.mjs init --target /tmp/omp-slice0-fixture/primary
node <dfwsc-stack>/bin/dfwsc-stack.mjs init --target /tmp/omp-slice0-fixture/linked
env HOME=/tmp/omp-slice0-home ... omp --cwd <root> --model ollama/qwen3.5:4b --no-session --offline -p 'Reply exactly: DISCOVERY_OK'
```

Results:

- Primary fixture root: exit 0, local response `DISCOVERY_OK`; a temporary load-time extension marker recorded `primary:loaded`.
- Nested raw launch (`primary/nested/deeper`): exit 0, but no marker; parent `.omp` extension was not loaded. This is concrete evidence for the root-launch requirement.
- Linked worktree root: exit 0, local response; its independent marker recorded `linked:loaded`, not `primary:loaded`.
- Disposable home remained separate; no real home/global files were changed. The temporary fixtures were not preserved, and their Git revisions were not recorded.

### Recheck, 2027-01-01 (`omp/19.9.1`)

In print mode, a project extension loaded only from the exact launch root, in the primary checkout and in linked worktrees; nested directories loaded none. The results matched `omp/19.8.14`.

A project installed with `init --omp-mode project` was also launched in print mode with `omp/19.9.1`, in a clean home with no global bridge. `dfwsc-safety.js` loaded, and an unverified `git push` was denied by the verification gate from the repository root and from a linked worktree root. The same push was allowed with `--no-extensions` and from a nested directory. The model was a local stub, and the interactive UI was not tested.

## Pre-display response interception gate

The decisive test used the production host with the Claude bridge explicitly loaded, a disposable home, and the loopback Ollama model. The requested sentinel was not emitted; output instead contained continuation-style text. A no-bridge local run could emit a deterministic short sentinel, but that only proves model/output plumbing. This is an **inconclusive host run**, not proof that interception is unavailable: the model/provider fixture did not yield the requested deterministic sentinel, so no display-order assertion can be made from that run.

Installed runtime source inspection gives a sharper boundary. `extensibility/extensions/types.ts:1538-1543` exposes `message_update` token snapshots; `:1545-1570` documents `message_end` as notification-only and exposes `assistant_message` as a finalized-message rewrite. `types.ts:2034-2047` permits a rewrite of existing text blocks, and `extensions/runner.ts:2654-2724` chains that hook before final `message_end` delivery. However, the same contract explicitly says text already streamed through `message_update` is not retracted (`types.ts:1562-1564`). The interactive renderer consumes `message_update` in `modes/controllers/event-controller.ts:2487-2500`, while `streaming-reveal.ts:331-333` says the stable render occurs at `message_end`. The SDK invokes the rewrite at `sdk.ts:5960-5975`, after the provider stream has produced its assistant message. Thus `assistant_message` can rewrite a completed message before persistence/final notification, but it cannot hold or retract the first streamed display bytes.

Claude's `message-display-cap.sh` is the pre-display companion, but it is Claude-only and is not in the bridge manifest. The bridged `enforce-response-cap.sh` covers only the post-hoc half of that Claude behavior: `manifest.ts:43` registers it only for `stop`; `events.ts:6-9` maps that to `session_stop`; and its result is a continuation rather than a pre-display replacement. No deterministic offline provider fixture returning a known 1001-code-point visible string was available through the installed production host without adding host/provider patches or relying on a model to follow a counting prompt. The interactive TUI path therefore remains unproven by observation, while the event/type/renderer contract establishes the concrete limitation above.

Conclusion: **pre-display buffering/interception is unsupported by the currently available lifecycle contract, and the live sentinel run is inconclusive rather than a failure proof.** Do not claim the reply cap or response enforcement exists. Require a native host change that intercepts before streamed `message_update` rendering (or disables streaming until a rewritten final message is ready), then repeat a deterministic real-host TUI test.

## Unsupported/failure cases retained

- Raw nested starts cannot guarantee project identity and are unsupported.
- No native `/discovery` or `/greenlight` implementation exists yet.
- No verified pre-display response interception exists.
- The bridge depends on Claude hook paths and private cache state, so it is not a self-contained native project bundle.
- The response test did not produce the sentinel under the bridge; that inconclusive observation is retained as such, not normalized into a success claim.

## Scope guard

This Slice 0 change records evidence only. No global live assets, Claude configuration, production configuration, credentials, paid APIs, merge, push, later slice, or security control were changed.
