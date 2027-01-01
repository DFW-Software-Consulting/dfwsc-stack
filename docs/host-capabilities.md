# Host capability qualification

Status legend: **implemented** = shipped behavior; **static** = file/policy
inspection; **simulated** = fixture/adapter invocation; **live pending** = no actual
client observation. Portable guidance is not enforcement.

All hosts (Claude Code, Codex, OpenCode, OMP): ten portable skills and reviewer
definitions are implemented and statically checked; disposable install tests
establish byte identity, not discovery. No CLI/desktop live trial was performed.
Node 24 Linux ran locally; Node 20/24 Linux CI is configured, not a claim that a
hosted workflow ran. Other OSes are unverified. OMP's project extension checks
the shared global-bridge marker at event time and defers to a global bridge when
present (listed as simulated).

| Capability | Claude Code | Codex | OpenCode | OMP |
| --- | --- | --- | --- | --- |
| Skills/reviewer discovery | static install; live pending | static install; live pending | static install; live pending | static install; live pending |
| Reviewer actual permissions | read/search tool list static; live pending | non-editing guidance, not a proven sandbox | default-deny policy static; overlays/approvals live pending | `read`, `grep`, `glob` and `mcp: none` frontmatter static; extension tool-call allowlist simulated |
| Secret/search limitations | no general secret boundary established | no general secret boundary established | `.env` read rules only; grep/glob and other credential files not protected | no general secret boundary established |
| Pre-tool gates / failure paths | implemented, simulated through adapter/wrapper | implemented, simulated; requires hook trust | implemented, simulated plugin registration/load failures | implemented (`tool_call`), simulated; missing shared library blocks Git/gh and SQL calls, ordinary calls proceed; global-bridge deferral at event time simulated |
| Verification invalidation/publication blocking | shared checks + adapter simulated | shared checks + adapter simulated | CLI/plugin end-to-end simulated | shared checks + extension (`tool_call`) simulated |
| Dirty-receipt completion | implemented Stop + SessionStart, simulated | implemented opt-in; default off, simulated | no completion hook; instruction-only | implemented opt-in `session_start` + `session_stop`; default off (hosts list; on in `--omp-mode project` installs), simulated |
| Context retrieval | portable instructions, static references | portable instructions, static references | portable instructions plus index injection event simulated | portable instructions, static references |
| Context automatic injection | not implemented | not implemented | implemented first 3000 index characters; live pending | not implemented |
| Linked worktrees | wrapper/config/evidence simulated; discovery pending | wrapper/config/evidence simulated; discovery pending | config/evidence simulated; reviewer external-directory access may be blocked | config/evidence and edit scope simulated; shared main-worktree config fallback |
| CLI versus desktop | each live pending | each live pending | shared server design; each live pending | each live pending |
| Activation reports | session/surface-bound caller reports only | same | same | same |

Configured health never implies trust or activation. Diagnostic observations are
caller-provided reports bound to session, project/Git directory and implementation/
config fingerprint; they are not authenticated attestations. Simulations stay
simulated; old sessions stay unverified without an explicitly matched current
identity, and changed bytes mark observations stale.

Follow [manual acceptance](host-acceptance.md) per client/version/surface and repeat
after updates. Keep reviewer permissions, context injection, publication and
completion evidence separate; success in one capability does not qualify another.
