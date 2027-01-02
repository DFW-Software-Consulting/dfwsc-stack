# Opt-in workflows

| Skill | Entry | Boundary |
| --- | --- | --- |
| `dfwsc-resolve-conflicts` | Explicit request for an existing merge/rebase/cherry-pick | Preserve intent and unrelated index state; no abort or push |
| `dfwsc-prototype` | Explicit throwaway experiment | Isolated branch/data, owner verdict, no automatic publication or production reuse |
| `dfwsc-issues` | Plan-to-issues or existing issue brief | Draft approval scoped to exact content and repository, read-back, partial-failure reconciliation |
| `dfwsc-converge` | Explicit PR readiness request | Two fix rounds shared with shipping; trusted verify and current-head pr-ready; never merge |
| `dfwsc-recap` | The user says they are lost or asks for a recap | One card about the current session; read-only, saves nothing, starts no work, then waits |
| `dfwsc-wrap` | Explicit request to wrap up | Read-only report first; each cleanup named and approved; no forced removal, push of commits or merge |

These portable methods use existing project tooling. They add no runtime
controller, task ID requirement or automatic external service write. The one
command guard among them is `prototype-share`, which is always on: agents cannot
push a `prototype/*` branch or open a pull request from one. The user publishes a
prototype from their own terminal. Approval rules are instructions, not
machine-enforced consent.

Convergence requires the `pr-ready` CLI capability delivered by the PR-readiness
change. Use a trusted release that includes hosted PR readiness before invoking
convergence. It also requires the `pr-draft` capability, because a pull request
stays a draft until it is ready. Older installed CLIs stop with a
missing-capability report; they never fetch an update as a workaround.

Installation tests establish host-byte parity, idempotence and preservation of
customized files. They do not execute a live conflict resolution, prototype
owner decision, issue publication or hosted convergence campaign.
