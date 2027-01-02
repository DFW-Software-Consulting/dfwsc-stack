import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { installProject } from '../scripts/install.mjs';

const repo = resolve(import.meta.dirname, '..');
const skill = 'templates/.opencode/skills/dfwsc-ship/SKILL.md';

function copyDistribution() {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-dist-'));
  for (const name of ['bin', 'scripts', 'templates', 'docs']) cpSync(join(repo, name), join(root, name), { recursive: true });
  cpSync(join(repo, 'install.sh'), join(root, 'install.sh'));
  return root;
}

function runCheck(root) {
  return spawnSync(process.execPath, [join(root, 'scripts/check-distribution.mjs')], { encoding: 'utf8' });
}

test('dfwsc-ship installs byte-identical on all supported hosts', () => {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-stack-'));
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node -e ""' } }));
    assert.equal(installProject(root).ok, true);
    const source = readFileSync(join(repo, skill));
    for (const dir of ['.opencode', '.claude', '.agents', '.omp']) {
      assert.deepEqual(readFileSync(join(root, dir, 'skills/dfwsc-ship/SKILL.md')), source, dir);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('check-distribution passes with dfwsc-ship present', () => {
  const root = copyDistribution();
  try {
    const result = runCheck(root);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Distribution check passed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('check-distribution rejects missing packaged optional-workflow documentation', () => {
  const root = copyDistribution();
  try {
    rmSync(join(root, 'docs/optional-workflows.md'));
    const result = runCheck(root);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /docs\/optional-workflows\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('check-distribution rejects a missing dfwsc-ship skill', () => {
  const root = copyDistribution();
  try {
    rmSync(join(root, 'templates/.opencode/skills/dfwsc-ship'), { recursive: true });
    const result = runCheck(root);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /dfwsc-ship\/SKILL\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('check-distribution rejects wrong dfwsc-ship frontmatter', () => {
  const root = copyDistribution();
  try {
    const path = join(root, skill);
    writeFileSync(path, readFileSync(path, 'utf8').replace('name: dfwsc-ship', 'name: ship'));
    const result = runCheck(root);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /name does not match/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('check-distribution rejects a reviewer that can run commands or is pinned to a model', () => {
  const reviewer = 'templates/.opencode/agents/dfwsc-reviewer.md';
  const cases = [
    [(text) => text.replace('permissions:\n', 'permissions:\n  - action: read\n    resource: "*"\n    effect: allow\n'), /first rule must be a default deny/],
    [(text) => text.replace(/\n---\n/, '\n  - action: shell\n    resource: "*"\n    effect: allow\n---\n'), /allows shell/],
    [(text) => text.replace(/\n---\n/, '\n  - action: webfetch\n    resource: "*"\n    effect: allow\n---\n'), /allows webfetch/],
    [(text) => text.replace('mode: subagent\n', 'mode: subagent\nmodel: some/model\n'), /pins model; routing belongs in personal configuration/],
    // Legacy V1 blocks and unknown keys are rejected rather than left unchecked beside `permissions`.
    [(text) => text.replace('mode: subagent\n', 'mode: subagent\npermission:\n  bash: allow\n'), /unsupported frontmatter key permission/],
    [(text) => text.replace('mode: subagent\n', 'mode: subagent\ntools:\n  bash: true\n'), /unsupported frontmatter key tools/],
    // A second permissions block with permissive rules is ambiguous; the parser reads only the first, so reject it.
    [(text) => text.replace(/\n---\n/, '\npermissions:\n  - action: "*"\n    resource: "*"\n    effect: allow\n---\n'), /duplicate frontmatter key permissions/],
    // `ask` on a forbidden action is rejected even for a resource no probe uses.
    [(text) => text.replace(/\n---\n/, '\n  - action: webfetch\n    resource: "https://unprobed.invalid/*"\n    effect: ask\n---\n'), /asks for webfetch https:\/\/unprobed\.invalid\/\*/],
    [(text) => text.replace(/\n---\n/, '\n  - action: shell\n    resource: "git diff *"\n    effect: allow\n---\n'), /allows shell git diff \*/],
  ];
  for (const [mutate, expected] of cases) {
    const root = copyDistribution();
    try {
      const path = join(root, reviewer);
      writeFileSync(path, mutate(readFileSync(path, 'utf8')));
      const result = runCheck(root);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, expected);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

const read = (name) => readFileSync(join(repo, `templates/.opencode/skills/${name}/SKILL.md`), 'utf8');

test('dfwsc-review documents PR mode with the marker line', () => {
  const text = read('dfwsc-review');
  assert.match(text, /PR mode/);
  // The marker block is nested in step 3 (3-space indent) so Markdown formatters keep steps 4 to 6 numbered.
  assert.match(text, /^3\. Write the report[^\n]*\n\n {3}```text\n {3}<!-- dfwsc-review -->\n {3}```\n\n {3}Then:\n\n {3}- a heading;/m);
  assert.match(text, /\n\n4\. Scan the body before posting\.[^\n]*\n5\. Post once\.[^\n]*\n6\. Verify\./);
});

test('dfwsc lists dfwsc-ship in its steps', () => {
  assert.match(read('dfwsc'), /^\d+\. \*\*Ship[^\n]*\n?[^\n]*dfwsc-ship/m);
});

test('dfwsc-ship pushes with -u and never merges', () => {
  const text = read('dfwsc-ship');
  assert.match(text, /git push -u/);
  assert.match(text, /Never merge/);
});

test('dfwsc-ship ends a ready report with the merge command for the user to run', () => {
  const text = read('dfwsc-ship');
  assert.match(text, /^9\. \*\*Report\.\*\*[^\n]*`gh pr merge <number> --repo <owner>\/<repo>`[^\n]*the user/m);
});

test('dfwsc commit rule does not contradict shipping', () => {
  assert.match(read('dfwsc'), /asking to ship counts/);
});

test('dfwsc-ship never fetches the stack CLI with npx', () => {
  assert.doesNotMatch(read('dfwsc-ship'), /npx dfwsc-stack/);
});

test('dfwsc-ship uses an explicit target and otherwise only ships the current branch', () => {
  const text = read('dfwsc-ship');
  assert.match(text, /A named PR, PR URL, or branch is accepted only when it resolves to this checkout and its head SHA equals `git rev-parse HEAD`\./);
  assert.match(text, /If it resolves to another checkout, branch, or SHA, stop and hand back; never verify, push, or create a PR for that target\./);
  assert.match(text, /Otherwise, "ship this" targets only the current checkout's branch and HEAD; never infer another worktree, branch, or PR\./);
  assert.ok(text.indexOf('## Target') < text.indexOf('## Steps'));
});

test('dfwsc-ship guards against publishing an already-merged branch twice', () => {
  const text = read('dfwsc-ship');
  assert.match(text, /gh pr list --head <branch> --state all --json number,state,headRefOid,mergedAt,isCrossRepository,headRepositoryOwner/);
  assert.match(text, /If the query fails or its output cannot be parsed \(for example `gh` is unavailable or unauthenticated\), stop and hand back; do not treat it as no PRs and do not push\./);
  assert.match(text, /Only entries from this repository count for this guard and for step 5 PR reuse: ignore entries where `isCrossRepository` is true or `headRepositoryOwner\.login` does not equal this repository's owner\./);
  assert.match(text, /Compare each entry's `state`, `mergedAt`, and `headRefOid` with the current HEAD\./);
  assert.match(text, /its `headRefOid` equals the current HEAD, stop: never open a second PR/);
  assert.match(text, /any merged entry for that branch has a different `headRefOid`, stop and require a new branch/);
  assert.match(text, /make no ancestry calculation or assumption/);
  const guard = text.indexOf('3. **Already-merged guard.**');
  assert.ok(guard < text.indexOf('4. **Push.'));
  assert.ok(guard < text.indexOf('gh pr create'));
  assert.match(text, /reuse the open same-repository PR for this exact branch and current HEAD \(`gh pr list --head <branch> --json number,headRefOid,isCrossRepository,headRepositoryOwner`; ignore entries from other head repositories by checking `headRepositoryOwner\.login` against this repository's owner\)/);
});

test('dfwsc-ship makes hosted readiness explicitly GitHub-only and non-board-backed', () => {
  const text = read('dfwsc-ship');
  assert.match(text, /Readiness is GitHub-only; this workflow neither reads nor writes Craft Brain or project boards\./);
  assert.doesNotMatch(text, /missing board integration is not silently treated as readiness/);
});

test('dfwsc-review PR mode writes a fresh report file each run', () => {
  const text = read('dfwsc-review');
  assert.match(text, /new report file each run/);
  assert.match(text, /remove any existing file at the path first/);
});

test('dfwsc-review PR mode writes gh api endpoints literally', () => {
  const text = read('dfwsc-review');
  assert.match(text, /literal endpoint/);
  assert.match(text, /not a shell variable or substitution/);
});

test('dfwsc-ship keeps roles separate when steps are split across agents', () => {
  const text = read('dfwsc-ship');
  assert.match(text, /\*\*Coordinator:\*\* owns the step order, launches `dfwsc-reviewer`/);
  assert.match(text, /counts fix rounds across every handoff/);
  assert.match(text, /\*\*Check runner:\*\* runs `dfwsc-stack verify` exactly\. A different command, or another runner's passing output, never substitutes for it\./);
  assert.match(text, /\*\*Git runner:\*\* runs only the authorized Git and PR steps above\. It hands review or fix needs back to the coordinator/);
  assert.match(text, /Loading this skill gives no agent powers its own permissions do not grant\./);
  assert.match(text, /never skips the step or substitutes its own/);
  assert.match(text, /never permission to commit unrelated changes, merge, deploy, or change shared data/);
});

test('PR review: the reviewer authors, the Git runner only fetches and posts', () => {
  const ship = read('dfwsc-ship');
  assert.match(ship, /\*\*PR review \(step 6\):\*\*/);
  assert.doesNotMatch(ship, /\*\*PR review \(step 5\):\*\*/);
  assert.match(ship, /the Git runner fetches the PR metadata and diff \(PR mode step 1\) and returns them to the coordinator\./);
  assert.match(ship, /The coordinator gives them to `dfwsc-reviewer`, which writes the findings and verdict on its own\./);
  assert.match(ship, /posts or amends that report as written \(PR mode steps 3 to 6\), using only those GitHub actions\. It never writes, edits, or adds findings; if the public-text scan finds something to remove, it hands the report back for redaction\./);
  assert.match(ship, /The reviewer never runs commands or uses the network\./);
  assert.match(read('dfwsc-review'), /An authorized Git runner does the fetch \(step 1\) and the posting \(steps 3 to 6\) and copies the reviewer's report as written; it does not author or change findings\./);
});

test('dfwsc-ship keeps pre-commit evidence and the post-commit stamp distinct', () => {
  const text = read('dfwsc-ship');
  assert.match(text, /Checks run before a commit \(focused tests, pre-commit hooks, `dfwsc-verify`\) are pre-commit evidence\. They never create or replace the verification stamp\./);
  assert.match(text, /Only `dfwsc-stack verify` on the clean, committed HEAD writes the stamp\. Never write, copy, or edit a stamp by hand\./);
  assert.match(text, /A missing, stale, or config-changed stamp blocks push and PR creation/);
  assert.match(text, /A matching stamp satisfies only that gate; every other gate still applies\./);
});

test('dfwsc-ship preserves the existing shipping gates', () => {
  const text = read('dfwsc-ship');
  assert.match(text, /Stop after 2 fix rounds in total/);
  assert.match(text, /If the tree is dirty, stop and say so; ship does not choose what to commit\./);
  assert.match(text, /never fetch it with `npx` or a package manager/);
  assert.match(text, /Never merge, never force-push, never push to the default branch\./);
  assert.ok(text.indexOf('## Roles and handoffs') > text.indexOf('9. **Report.**'), 'roles follow the unchanged step list');
});

test('review handoffs go back to the coordinator instead of being skipped', () => {
  assert.match(read('dfwsc-review'), /If you cannot launch it \(for example, you are a delegated worker\), hand the request back to the coordinator with the criteria, paths, and diff range; do not skip it or substitute your own review\./);
  const delivery = read('dfwsc');
  assert.match(delivery, /hand the review to your coordinator rather than skipping it/);
  assert.match(delivery, /These checks are delivery evidence, not the shipping stamp\./);
});

test('portable skills and reviewer name no personal model, provider, agent, or machine path', () => {
  const names = ['dfwsc', 'dfwsc-context', 'dfwsc-review', 'dfwsc-ship', 'dfwsc-verify'];
  const texts = [...names.map(read), readFileSync(join(repo, 'templates/.opencode/agents/dfwsc-reviewer.md'), 'utf8')];
  for (const text of texts) {
    assert.doesNotMatch(text, /claude-agent|anthropic\/|openai\/|opencode-go|sonnet|opus|haiku|\/home\/|orchestrator|git-runner/i);
    assert.doesNotMatch(text, /^\s*(?:model|provider|variant):/m);
  }
});

// One numbered step, or one "## " section, so a rule cannot pass from somewhere else in the file.
const step = (name, number) => {
  const found = read(name).match(new RegExp(`^${number}\\. \\*\\*[\\s\\S]*?(?=^\\d+\\. \\*\\*|^## |(?![\\s\\S]))`, 'm'));
  assert.ok(found, `${name} step ${number}`);
  return found[0].replace(/\s+/g, ' ');
};
const section = (name, title) => {
  const found = read(name).split(/^## /m).find((part) => part.startsWith(`${title}\n`));
  assert.ok(found, `${name} section ${title}`);
  return found.replace(/\s+/g, ' ');
};

test('dfwsc-ship opens every pull request as a draft and records it, or says drafts are unsupported', () => {
  const open = step('dfwsc-ship', 5);
  assert.match(open, /`gh pr create --draft`/);
  assert.match(open, /`dfwsc-stack pr-draft record --repo <owner>\/<repo> --pr <n>`/);
  assert.match(open, /only for a pull request this run just created/);
  assert.match(open, /If GitHub says drafts are not supported, say so, check with `gh pr list --head <branch> --state all[^`]*` that nothing was created, then run `gh pr create` without `--draft` and skip every draft step/);
  assert.match(open, /Any other error stops/);
});

test('dfwsc-ship returns its ready pull request to draft at the start of a run and before every push', () => {
  assert.match(step('dfwsc-ship', 0), /`pr-draft` in `capabilities`/);
  assert.match(step('dfwsc-ship', 0), /`dfwsc-stack pr-draft status[^`]*`[^.]*\. If `headMoved` is true[^.]*`pr-draft undo`/);
  assert.match(step('dfwsc-ship', 4), /Before pushing to an open pull request that is not a draft, run `dfwsc-stack pr-draft undo[^`]*`/);
  assert.match(step('dfwsc-ship', 7), /step 4's draft rule applies to every push/);
});

test('dfwsc-ship asks before changing a draft state the stack did not set', () => {
  const rules = section('dfwsc-ship', 'Draft state');
  assert.match(rules, /`ownership: "unknown"`[^.]*ask the user before changing it/);
  assert.match(rules, /Add `--confirmed` only after the user says yes/);
  assert.match(rules, /If the user says no, leave it as it is, carry on, and report it/);
  assert.match(rules, /`outcome` is `failed` or `unknown`[^.]*stop/);
});

test('dfwsc-ship marks ready only when promotable, rechecks, and reports the state', () => {
  const readiness = step('dfwsc-ship', 8);
  assert.match(readiness, /Only if it returns `promotable: true`[^.]*`dfwsc-stack pr-draft ready/);
  assert.match(readiness, /wait for the checks again[^.]*rerun `pr-ready`/);
  assert.match(readiness, /If it is then not `ready: true`, run `dfwsc-stack pr-draft undo/);
  assert.match(readiness, /`--coderabbit off` is the default/);
  assert.match(readiness, /resolve their threads/);
  assert.doesNotMatch(readiness, /`--coderabbit auto` by default/);
  const report = step('dfwsc-ship', 9);
  assert.match(report, /whether the pull request is a draft or ready, and why/);
  assert.match(report, /Only when `pr-ready` returned `ready: true`, end with `gh pr merge/);
  assert.match(report, /deny merges by an agent/);
});

test('dfwsc-converge treats a draft as expected and drives its state the same way', () => {
  assert.doesNotMatch(section('dfwsc-converge', 'Before acting'), /A fork, draft/);
  assert.match(section('dfwsc-converge', 'Before acting'), /A draft is expected, not a blocker/);
  const rules = section('dfwsc-converge', 'Draft state');
  assert.match(rules, /`pr-draft` in `capabilities`/);
  assert.match(rules, /`ownership: "unknown"`[^.]*ask the user before changing it/);
  assert.match(rules, /Add `--confirmed` only after the user says yes/);
  assert.match(rules, /If the user says no, leave it as it is, carry on, and report it/);
  assert.match(rules, /`outcome` is `failed` or `unknown`[^.]*stop/);
  assert.match(rules, /drafts are not supported[^.]*say so[^.]*skip every draft step/);
  assert.match(step('dfwsc-converge', 1), /`dfwsc-stack pr-draft status[^`]*`[^.]*\. If `headMoved` is true[^.]*`pr-draft undo`/);
  assert.match(step('dfwsc-converge', 4), /Before pushing to a pull request that is not a draft, run `dfwsc-stack pr-draft undo/);
  assert.match(step('dfwsc-converge', 5), /`--coderabbit off` is the default/);
  assert.match(step('dfwsc-converge', 5), /resolve their threads/);
  const promote = step('dfwsc-converge', 8);
  assert.match(promote, /Only if `pr-ready` returned `promotable: true`[^.]*`dfwsc-stack pr-draft ready/);
  assert.match(promote, /wait for the checks again[^.]*rerun `pr-ready`/);
  assert.match(promote, /If it is then not `ready: true`, run `dfwsc-stack pr-draft undo/);
  assert.match(section('dfwsc-converge', 'Optional persistent observation'), /`head-changed`[^.]*`pr-draft status`/);
});

test('both skills return their ready pull request to draft whenever it is assessed as not ready', () => {
  for (const [name, number] of [['dfwsc-ship', 8], ['dfwsc-converge', 5]]) {
    const text = step(name, number);
    assert.match(text, /Whenever readiness is assessed and a pull request that is not a draft is not `ready: true`, run `dfwsc-stack pr-draft undo[^`]*` and report why/, name);
    assert.match(text, /`ownership: "unknown"` still means ask first/, name);
    assert.match(text, /checks that are only still pending right after marking it ready are waited for first/, name);
  }
  assert.match(step('dfwsc-converge', 8), /step 5's not-ready rule/);
});

test('both skills say the user must mark ready when only a required approval is left', () => {
  for (const name of ['dfwsc-ship', 'dfwsc-converge']) {
    const text = step(name, 8);
    assert.match(text, /required human or code-owner approval is the only thing left/, name);
    assert.match(text, /the user must mark the pull request ready themselves to request it/, name);
    assert.match(text, /treats that state as the user's/, name);
  }
});

test('both skills stop on any pr-draft failure without a documented next step', () => {
  for (const name of ['dfwsc-ship', 'dfwsc-converge']) {
    const rules = section(name, 'Draft state');
    assert.match(rules, /`ok: false` that has no next step in this section[^.]*stop and report it/, name);
    assert.match(rules, /`record-not-written`/, name);
    assert.match(rules, /`refused: "needs-confirmation"` means ask/, name);
  }
});

const convergeReport = () => read('dfwsc-converge').split('Publish replies or thread resolutions')[1].split('Never merge')[0].replace(/\s+/g, ' ');

test('both skills undo on a bad stamp or open MUST-FIX and withhold the merge command', () => {
  assert.match(step('dfwsc-ship', 8), /verify stamp is failed or missing for HEAD, or a MUST-FIX finding is open, even if `pr-ready` returns `ready: true`[^.]*`pr-draft undo`[^.]*unknown ownership still asks first[^.]*do not give the merge command/);
  assert.match(step('dfwsc-converge', 5), /a MUST-FIX finding is open, even if `pr-ready` returns `ready: true`[^.]*`pr-draft undo`[^.]*unknown ownership still asks first[^.]*do not give the merge command/);
  assert.match(step('dfwsc-converge', 7), /verify failed or could not produce a stamp[^.]*apply step 5's undo rule even if `pr-ready` returned `ready: true`[^.]*do not give the merge command/);
  assert.match(step('dfwsc-ship', 2), /apply step 8's undo rule before stopping/);
  assert.match(step('dfwsc-converge', 7), /apply step 5's undo rule/);
  for (const report of [step('dfwsc-ship', 9), convergeReport()]) {
    assert.match(report, /merge command also requires the verify stamp matching HEAD and no MUST-FIX finding open/);
  }
});

test('both skills promote a head at most once and say how to see that approval is left', () => {
  for (const name of ['dfwsc-ship', 'dfwsc-converge']) {
    const text = step(name, 8);
    assert.match(text, /Promote at most once per head per run/, name);
    assert.match(text, /`gh pr view <n> --repo <owner>\/<repo> --json reviewDecision` returning `REVIEW_REQUIRED`/, name);
  }
});

test('both skills keep a no for the rest of the run', () => {
  for (const name of ['dfwsc-ship', 'dfwsc-converge']) {
    assert.match(section(name, 'Draft state'), /A no from the user about a draft-state change holds for the rest of the run[^.]*do not ask again/, name);
  }
});

test('both skills wait for an uncomputed mergeable value right after marking ready', () => {
  for (const [name, number] of [['dfwsc-ship', 8], ['dfwsc-converge', 5]]) {
    assert.match(step(name, number), /`mergeable` value GitHub has not computed yet[^.]*wait and reread/, name);
  }
});

test('dfwsc-converge judges the stamp only after verify and reassesses before promoting', () => {
  const assess = step('dfwsc-converge', 5);
  assert.doesNotMatch(assess, /stamp is failed or missing/);
  assert.match(assess, /A verify stamp that is only not created yet is not a reason to undo here[^.]*step 7/);
  const promote = step('dfwsc-converge', 8);
  const rerun = promote.indexOf('Rerun `pr-ready` now, after step 7');
  assert.ok(rerun >= 0 && rerun < promote.indexOf('pr-draft ready'), 'rerun comes after verify and before promotion');
  assert.match(promote, /never promote on step 5's result/);
});

test('dfwsc-ship counts a stamp as missing only after its verify was tried', () => {
  assert.match(step('dfwsc-ship', 8), /run `dfwsc-stack verify` first[^.]*only after that was tried/);
});

test('dfwsc-ship undoes a ready pull request before any early not-ready stop', () => {
  const rule = step('dfwsc-ship', 0);
  assert.match(rule, /Before any not-ready stop before step 8[^.]*`review-status` that is not passing[^.]*not a draft[^.]*apply step 8's undo rule[^.]*unknown ownership still asks first/);
});

test('dfwsc-converge undoes a ready pull request before any early not-ready stop', () => {
  const rule = section('dfwsc-converge', 'Draft state');
  assert.match(rule, /Before every not-ready stop, including a "Before acting" handoff \(dirty unrelated work, a conflict needing a product decision, missing push permission\)/);
  assert.match(rule, /valid finding whose fix is not authorized/);
  assert.match(rule, /run `pr-draft status` first if it has not been read[^.]*not a draft[^.]*apply step 5's undo rule[^.]*unknown ownership still asks first[^.]*give no merge command/);
  assert.match(rule, /without checking out or touching the dirty tree/);
  assert.match(rule, /closed pull request[^.]*missing `pr-draft` capability[^.]*`failed` or `unknown`[^.]*drafts unsupported[^.]*already said no/);
  assert.match(rule, /still pending[^.]*not created yet[^.]*not a reason to undo/);
  assert.match(section('dfwsc-converge', 'Before acting'), /"Draft state"/);
  assert.doesNotMatch(step('dfwsc-converge', 1), /not-ready stop/);
});

const says = (text, sentence, label) => assert.ok(text.includes(sentence), `${label} must say: ${sentence}`);
const prDocs = () => readFileSync(join(repo, 'docs/pr-readiness.md'), 'utf8').replace(/\s+/g, ' ');

test('both skills and the docs say what the bot policies need to promote a draft', () => {
  const rule = "`--coderabbit auto` and `required` need the repository to set `reviews.auto_review.drafts: true` (CodeRabbit's default is false) for the stack to promote a draft: it never promotes before a required approval exists, and CodeRabbit skips drafts without that setting.";
  const report = 'When `coderabbit` is missing on a draft, name an unset `reviews.auto_review.drafts: true` as the likely cause.';
  says(step('dfwsc-ship', 8), rule, 'dfwsc-ship step 8');
  says(step('dfwsc-converge', 5), rule, 'dfwsc-converge step 5');
  says(step('dfwsc-ship', 9), report, 'dfwsc-ship report');
  says(convergeReport(), report, 'dfwsc-converge report');
  says(prDocs(), 'For the stack to promote a draft under either policy, the repository also has to set `reviews.auto_review.drafts: true` in its CodeRabbit configuration: the default is false, so CodeRabbit skips drafts, and the stack never promotes before a required approval exists.', 'docs');
});

test('the docs tell a project that relied on the bot what the off default changes', () => {
  const docs = prDocs();
  says(docs, 'Upgrading: the default used to be `auto`, which required the current-head approval of the bot when bot configuration or activity was seen.', 'docs');
  says(docs, 'With the default `off` that approval is not required, and a pending or failed bot check blocks only if branch protection or a ruleset requires it; unresolved threads still block.', 'docs');
  says(docs, 'To keep `auto` or `required`, make it an explicit user decision or put it in approved base-commit project instructions.', 'docs');
});

test('dfwsc-converge refreshes a missing or stale review comment before assessing', () => {
  const assess = step('dfwsc-converge', 5);
  const rule = 'Before running `pr-ready`, if the review comment for the current head is missing or stale and publication is authorized, run `dfwsc-review` in PR mode and post or amend the single comment; otherwise report it as the missing item.';
  says(assess, rule, 'dfwsc-converge step 5');
  says(assess, 'Nothing needs pushing for this, it uses no fix round unless it leads to fixes, and a comment already refreshed for this head after a push is not posted again.', 'dfwsc-converge step 5');
  assert.ok(assess.indexOf(rule) < assess.indexOf('`dfwsc-stack pr-ready --repo'), 'review comes before the assessment');
});

test('dfwsc-converge checks readiness before undoing for a local or permission obstacle', () => {
  const rule = section('dfwsc-converge', 'Draft state');
  says(rule, 'apply step 5\'s undo rule, except in the local-obstacle case below; unknown ownership still asks first, and give no merge command.', 'stop rule');
  says(rule, "The local-obstacle case is a handoff caused only by dirty unrelated work or missing push permission: first run the read-only `pr-ready` with the run's `--coderabbit` flag and apply step 5's rule to its result.", 'stop rule');
  says(rule, '`ready: true` with no MUST-FIX finding open leaves the pull request as it is; a result that is not passing, or that cannot be assessed, returns it to draft (unknown ownership still asks first); give no merge command either way.', 'stop rule');
  says(rule, 'Checks that are only still pending right after marking it ready are waited for first, as step 5 says, and a verify stamp that is only not created yet is not a reason to undo.', 'stop rule');
});

test('both skills block re-promotion only for a head this run promoted', () => {
  for (const name of ['dfwsc-ship', 'dfwsc-converge']) {
    assert.match(step(name, 8), /a head this run promoted and then returned to draft stays a draft/, name);
  }
});
