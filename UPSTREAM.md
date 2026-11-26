# Upstream: CYC Stack

DFWSC Stack is a scripted rebrand of CYC Stack (MIT, Danny Thompson). See `NOTICE.md`.

| | |
|---|---|
| Upstream repo | https://github.com/TheDThompsonDev/cyc-stack |
| Pinned release | v0.11.0 |
| Pinned commit | `d68f5bc48232a213c7ec86e5d9c21685bb51ad76` |
| Local tag | `cyc-upstream-pin` (the untouched upstream commit) |
| Vendor branch | `vendor/rebranded-upstream` (one orphan commit, pure script output) |

If a checkout lacks the tag, `npm test` fails with the exact command. Create it with:

    git fetch --no-tags https://github.com/TheDThompsonDev/cyc-stack refs/tags/v0.11.0:refs/tags/v0.11.0-upstream
    git tag cyc-upstream-pin d68f5bc48232a213c7ec86e5d9c21685bb51ad76

## Regenerating the vendor branch

    mkdir <dir>/pin && git archive cyc-upstream-pin | tar -x -C <dir>/pin
    node tools/rebrand/rebrand.mjs <dir>/pin <dir>/out      # <out> must not exist or be empty
    node tools/rebrand/rebrand.mjs --check <dir>/out       # audit only

Exit codes: 0 ok, 1 an unclassified name token remains, 2 usage error or a targeted edit/drop no
longer matches. The same pin always gives the same bytes. `test/rebrand-regeneration.test.mjs`
rebuilds from the tag, compares every path, mode and blob with `vendor/rebranded-upstream`, and
checks that rebranding the output again changes nothing. Nothing on the vendor branch is edited by
hand; product changes go on the product branch.

## Taking an upstream update

1. Fetch the new upstream commit and extract it to a throwaway directory.
2. Run the rebrand on it. Fix `tools/rebrand/map.mjs` if the audit fails or a targeted edit stops matching.
3. Make the output the next commit on `vendor/rebranded-upstream` (the tree is the output, nothing else).
4. Move `cyc-upstream-pin` to the new commit and update the pin sha in `tools/rebrand/map.mjs`, this file and `NOTICE.md`.
5. Merge the vendor branch into an update branch off the product branch. Conflicts appear only where product edits overlap upstream changes; resolve by hand (version lines, files the product deleted stay deleted).
6. Run `npm test`, `npm run check:distribution` and the size budget check; then fast-forward.

## Scripted deviations from a plain token swap

- Rules in `tools/rebrand/map.mjs` run in order on every text file and on every path, with letter boundaries so `lifecycle`, `cycle(s)`, `cyclic`, `bicycle`, `oldCycle` are untouched. Names: `CYC Stack`->`DFWSC Stack`, `cyc-stack`->`dfwsc-stack`, `cycstack`->`dfwsc-stack`, `cyc`->`dfwsc`, `CYC`->`DFWSC` (`CYC_*`->`DFWSC_*`, `CYCFixture`->`DFWSCFixture`), `.cyc/`->`.dfwsc/`, `/cyc`->`/dfwsc`.
- `TheDThompsonDev/cyc-stack` -> `DFW-Software-Consulting/dfwsc-stack`, and the bare owner `TheDThompsonDev` -> `DFW-Software-Consulting`.
- 72 paths contain the name; 69 are renamed and 3 are dropped (below).
- Dropped: `docs/assets/cyc-{workflow-diagram,overview,method-library}.png`. Their pixels show the upstream name. The SVG siblings are rebranded and kept. No test needs the PNGs. `docs/assets/build-workflow-diagram.mjs` still regenerates them (needs the `sharp` dev dependency).
- One targeted edit removes the "Save PNG" link to the dropped PNG from `docs/assets/dfwsc-workflow.html`.
- Recorded hashes refreshed: 95 `path@sha256:` / `"path": "<hash>"` records in `docs/context/` and `docs/context/orchestration.evidence.json` that were true at the pin are recomputed for the rebranded file. Records already stale at the pin stay as they were.
- `LICENSE` is copied byte for byte (it names Danny Thompson, which is correct).
- Size budget constants are raised from `1.3 * 1024 * 1024` (1.3 MiB) to `1.4 * 1024 * 1024` (1.4 MiB) on 2026-11-25 by owner decision, for the OpenCode host and the optional safety add-on. This is a product change on top of the vendored tree.
- Env var names change (`CYC_SESSION` -> `DFWSC_SESSION` and 17 more), as does the config value `delivery.presentation: 'dfwsc'`. The baseline identity is keyed on the process environment, so these are visible to users.
- The minimum Node.js version is 22 where upstream declares 20 (`package.json` engines, the `doctor` and onboarding checks, the docs, and the CI matrix without Node 20), by owner decision on 2026-11-25. Two `test/proof-plan.test.mjs` tests fail on Node 20.20.2 and pass on Node 22 and 24, on the unmodified upstream pin too, and upstream CI is red on its Node 20 job.
- Both bins (`dfwsc-stack`, `dfwsc`) point at `bin/dfwsc.mjs`; the plugin id is `dfwsc-stack`.

## Product changes on top of the vendor commit

- `addons/safety/` is an optional OpenCode safety add-on (`dfwsc-stack safety install|status|uninstall`), derived from the earlier handwritten OpenCode kit, which is deleted. It is off by default, outside `init` and the installed engine; see `addons/safety/README.md`.
- `uninstall --purge` and the install manifest's `createdDirs` field (directories `init` created) are additions on top of upstream; default `uninstall` is unchanged.
- `init` refuses a project another delivery gate governs (`scripts/foreign-gates.mjs`, tested by `test/coexistence.test.mjs`).
- `package.json` `test` is `node tools/run-tests.mjs` instead of `node --test`.
- The firm: 13 `dfwsc-*` specialist agents (`methods/dfwsc-firm/`, `scripts/firm-agents.mjs`, the specialists step of `init`) for Claude Code and OpenCode.
- `tools/rebrand/`, `NOTICE.md`, `UPSTREAM.md` and the two rebrand tests.

## Audit keep-list (an extension, stated plainly)

The audit rejects any case-insensitive `cyc` token that is not an allowed false positive, plus
`TheDThompsonDev`, `Danny Thompson` and the brand compounds `craft stack` / `craft digital` (plain
`craft` is an ordinary word in upstream: `skill-craft.md`). It skips only: `LICENSE`, `NOTICE.md`,
`UPSTREAM.md`, `tools/rebrand/**`, `test/rebrand-regeneration.test.mjs`,
`test/rebrand-audit.test.mjs`, `scripts/foreign-gates.mjs` and `test/coexistence.test.mjs`. The last
groups are on the list because the map and the tests have to name the old tokens, and because `init`
must recognise the other delivery gates' state directories (`scripts/foreign-gates.mjs` is the only
product file that names them). Allowed false positives (exact case): `lifecycle`, `Lifecycle`, `cycle`,
`cycles`, `Cycle`, `Cycles`, `cyclic`, `bicycle`, `Bicycle`, `oldCycle`. The audit cannot see a brand
drawn in pixels; that is why the three PNGs are dropped.
