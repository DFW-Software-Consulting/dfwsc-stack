import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installProject, uninstallProject } from '../scripts/install.mjs';
import { inspectCommand } from '../templates/.opencode/plugins/dfwsc-safety/lib/core.mjs';
import { inspectWorktreeShell } from '../templates/.opencode/plugins/dfwsc-safety/lib/gates/worktree.mjs';

const skillPath = 'skills/dfwsc-wrap/SKILL.md';
const source = new URL(`../templates/.opencode/${skillPath}`, import.meta.url);
const flat = url => readFileSync(url, 'utf8').replace(/\s+/g, ' ');
// One "## " or "### " section of the skill, so a rule is asserted where it applies.
function section(name) {
  const parts = readFileSync(source, 'utf8').split(/^#{2,3} /m);
  const found = parts.find(part => part.startsWith(name));
  assert.ok(found, `missing section: ${name}`);
  return found.replace(/\s+/g, ' ');
}

test('wrap installs identically to every host and uninstalls cleanly', t => {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-wrap-install-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(installProject(root).ok, true);
  const bytes = readFileSync(source);
  const hosts = ['.opencode', '.claude', '.agents', '.omp'];
  for (const host of hosts) assert.deepEqual(readFileSync(join(root, host, skillPath)), bytes);
  assert.equal(installProject(root).changes.length, 0);
  assert.equal(uninstallProject(root).ok, true);
  for (const host of hosts) assert.equal(existsSync(join(root, host, skillPath)), false);
});

test('wrap runs only when asked and dfwsc routes to it only on an explicit request', () => {
  const text = flat(source);
  assert.match(text, /^--- name: dfwsc-wrap description: Use when /);
  assert.match(text.split('---')[1], /only when the user explicitly asks to wrap up/);
  assert.match(text, /never offer it yourself/i);
  assert.match(flat(new URL('../templates/.opencode/skills/dfwsc/SKILL.md', import.meta.url)),
    /`dfwsc-wrap` only when the user explicitly asks to wrap up/);
});

test('the wrap report changes nothing, reads the live remote and says what it could not read', () => {
  const report = section('1. Report');
  assert.match(report, /changes nothing/);
  assert.match(report, /no `git fetch`, no `verify`/i);
  assert.match(report, /"unknown"/);
  assert.match(report, /checked [^.]*apart from [^.]*unchecked/i);
  assert.match(report, /draft or ready/);
  assert.match(report, /isDraft/);
  for (const command of ['git --no-optional-locks', 'status --ignored --untracked-files=all', 'git worktree list',
    'git log <branch> --not --remotes', 'git ls-remote', 'git stash list', 'gh pr list', 'gh issue list']) {
    assert.ok(report.includes(command), command);
  }
  assert.match(report, /can be stale/);
  assert.match(report, /which one you relied on/);
  assert.match(report, /does not cover detached worktrees[^;]*their HEAD the same way[^;]*unknown/);
});

test('wrap offers only work proven to be this task and lists the rest untouched', () => {
  const task = section('This task');
  assert.match(task, /this session created it for this task, the user named it as part of this task, or a loaded handoff records it as this task's work/);
  assert.match(task, /Names, age and author are not evidence/);
  assert.match(task, /Other \(not touched\)/);
  assert.match(task, /ask which branch or PR/);
  assert.match(task, /Never [^.]*default branch or the primary checkout/);
});

test('each wrap action is named, approved and rechecked, and unsaved or unpushed work is kept', () => {
  const cleanup = section('2. Clean up');
  assert.match(cleanup, /one named, approved action at a time/i);
  assert.match(cleanup, /Recheck immediately before/);
  assert.match(cleanup, /approval covers only that action on that target/);
  assert.match(cleanup, /only for this task's items/);
  assert.match(cleanup, /Do not offer removal or deletion, and say why, for a worktree or branch with a detached HEAD, a locked worktree, one in the middle of a rebase, merge, cherry-pick or bisect, a repository with no remote or no working `gh`, or any state that reads "unknown"\./);
  assert.match(cleanup, /"On the remote" means a live `git ls-remote` ref is the branch tip, or contains it \(`git merge-base --is-ancestor <tip> <live-commit>`\)/);
  assert.match(cleanup, /do not have that commit locally, it is unknown/);
  assert.match(cleanup, /differs[^.]*stop and ask again/);
  assert.match(cleanup, /Uncommitted or unpushed work is never deleted/);
  for (const state of ['detached HEAD', 'locked', 'rebase', 'merge', 'no remote', 'no working `gh`']) {
    assert.ok(cleanup.includes(state), state);
  }
  assert.match(cleanup, /Never offer[^.]*pushing commits, merging, dropping stashes[^.]*discarding changes/);
  assert.match(cleanup, /denies[^.]*give the user the command[^.]*never work around/i);
});

test('wrap worktree and local branch removal stay unforced', () => {
  const worktree = section('Remove a worktree');
  assert.match(worktree, /no tracked or untracked changes/);
  assert.match(worktree, /on the remote[^.]*or[^.]*head of a merged PR/);
  assert.match(worktree, /ignored files[^.]*without (any )?(warning|complaint)/);
  assert.match(worktree, /list [^.]*ignored[^.]*before [^.]*approv/i);
  assert.match(worktree, /never (use )?`--force`/i);
  assert.match(worktree, /never delete the folder by hand/i);
  assert.match(worktree, /`git -C <worktree> ls-files -v` must show no lowercase or `S` entries/);
  assert.ok(worktree.includes('`find <worktree> -mindepth 2 -name .git`'));
  assert.match(worktree, /any hit means removal is not offered/);
  assert.match(worktree, /dependency or build folder may be one entry with its file count, but only after checking it for env and key files, which are always listed by name/);
  assert.match(worktree, /every other ignored file individually/);
  assert.match(worktree, /do it last/);
  const branch = section('Delete a local branch');
  assert.match(branch, /only with `git branch -d/);
  assert.match(branch, /not checked out anywhere/);
  assert.match(branch, /only after its worktree is gone/);
  assert.match(branch, /no allowed directory is left to run it from, give the user the command/);
  assert.match(branch, /expected tip[^;]*confirm it has not moved/);
  assert.match(branch, /success (is|does) not[^.]*merged/);
  assert.match(branch, /squash-merged/);
  assert.match(branch, /only when the merged PR's head equals the branch tip/);
  assert.match(branch, /for the user to run/);
  assert.match(branch, /never run a forced delete/i);
  assert.match(section('2. Clean up'), /safety\.requireLinkedWorktree/);
});

test('wrap offers a remote branch only when merged, unchanged since the merge and approved by name', () => {
  const remote = section('Delete a merged branch on GitHub');
  assert.match(remote, /this task's branch/);
  assert.match(remote, /PR is merged/);
  assert.match(remote, /remote tip equals the merged PR's head/);
  assert.match(remote, /no open PR uses it as head or base/);
  assert.match(remote, /Never the default or a protected branch/);
  assert.match(remote, /Name the branch in the approval/);
  assert.match(remote, /git push <remote> --delete <branch>/);
  assert.match(remote, /already deleted/);
  assert.match(remote, /`<remote>` must point to the PR's head repository/);
  assert.match(remote, /both open-PR checks with `-R` on the head repository and on the base repository/);
  assert.match(remote, /push that lands between the recheck and the delete would be lost/);
  assert.match(remote, /right after the recheck/);
  assert.match(remote, /report the deleted commit ID/);
});

test('wrap issue creation follows dfwsc-issues and adds no tracker or config key', () => {
  const issue = section('Create a GitHub issue');
  assert.match(issue, /title, body and repository/);
  assert.match(issue, /`dfwsc-issues`/);
  const text = flat(source);
  assert.match(text, /No task tracker/);
  assert.match(text, /no new config(uration)? key/i);
  assert.doesNotMatch(text, /pr-draft|dfwsc-recap/);
});

test('characterisation: the existing gates support the commands wrap relies on', () => {
  assert.equal(inspectCommand('git push origin --delete feat/sample'), null);
  assert.equal(inspectCommand('git push origin --delete main')?.id, 'default-branch-push');
  assert.equal(inspectCommand('git push origin --delete trunk', { protectedBranches: ['trunk'] })?.id, 'default-branch-push');
  for (const command of ['git worktree remove --force worktrees/sample', 'git worktree remove -f worktrees/sample']) {
    assert.equal(inspectCommand(command)?.id, 'forced-worktree-removal', command);
  }
  assert.equal(inspectCommand('git branch -D feat/sample')?.id, 'branch-delete');
  for (const command of ['git worktree remove worktrees/sample', 'git branch -d feat/sample', 'git --no-optional-locks status']) {
    assert.equal(inspectCommand(command), null, command);
  }
});

test('characterisation: requireLinkedWorktree denies cleanup from the primary checkout but not the report', () => {
  const git = { isPrimaryCheckout: () => true, currentBranch: () => 'main' };
  const config = { value: { safety: { requireLinkedWorktree: true } } };
  const run = command => inspectWorktreeShell({ directory: '/repo', cwd: '/repo', input: { command } }, config, git);
  for (const command of ['git --no-optional-locks status', 'git worktree list', 'git ls-remote origin', 'git log feat --not --remotes']) {
    assert.equal(run(command), null, command);
  }
  for (const command of ['git worktree remove worktrees/sample', 'git branch -d feat/sample', 'git push origin --delete feat/sample']) {
    assert.match(run(command), /linked worktree/, command);
  }
});
