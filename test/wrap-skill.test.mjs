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
  // Headings are left out, so the first sentence of a section starts the text.
  return found.replace(/^(?!---).*\n/, '').replace(/^# .*$/gm, '').replace(/\s+/g, ' ').trim();
}

// Every rule as its complete sentence from where it starts, so removing, weakening or reversing one fails.
// Keys are the start of the section; "---" is the frontmatter and introduction.
const rules = {
  '---': [
    'runs only when the user explicitly asks to wrap up.',
    'Report what is left from the work, then clean up only what the user approves.',
    'Never offer it yourself, also when the work looks finished.',
    'No task tracker is read or updated, and this adds no new config key.',
  ],
  '1. Report': [
    'The report changes nothing: no `git fetch`, no `verify`, no file or remote writes.',
    'Anything you cannot read is "unknown", never "none" or "clean".',
    'Keep what you checked now apart from what is unchecked or only remembered. Report:',
    'Finished work and how it was checked (command, result and revision).',
    'An old pass is history, not a current check.',
    'PRs with state, draft or ready (`isDraft`) and checks: `gh pr list --state all --head <branch>` for each branch (plain `gh pr list` hides merged PRs), `gh pr list --state open --limit 200` for open PRs with no local branch, and `gh pr view`.',
    'Uncommitted, untracked, stashed and unpushed work: `git --no-optional-locks -C <worktree> status --ignored --untracked-files=all`.',
    'Unpushed commits show in `git log <branch> --not --remotes`. That does not cover detached worktrees: check their HEAD the same way, or report it unknown.',
    'Stashes are shared by all worktrees: run `git reflog show refs/stash`, only when `git for-each-ref refs/stash` prints it.',
    'Worktrees and local branches: `git worktree list` (`--porcelain` shows locked and detached ones) and `git for-each-ref refs/heads`.',
    'Follow-ups from this conversation with no open issue (`gh issue list --search <terms>` for each).',
    '`git log <branch> --not --remotes` reads local remote-tracking refs, which can be stale without a fetch.',
    'Read the live remote tip with `git ls-remote <remote>`, and for each "pushed" or "unpushed" say which one you relied on.',
  ],
  'This task': [
    "An item is this task's only with evidence: this session created it for this task, the user named it as part of this task, or a loaded handoff records it as this task's work.",
    'Show that evidence for each item.',
    'Names, age and author are not evidence.',
    'Everything unproven goes under "Other (not touched)".',
    'With no record at all, ask which branch or PR is the task.',
    'Never offer to clean up the default branch or the primary checkout.',
  ],
  'Loose ends': [
    'After the report, read back through the conversation and list: (a) questions the user asked that got no answer; (b) offers that were made and neither taken up nor declined; (c) work explicitly put off; (d) blockers and replies that said something could not be done.',
    'Quote or name the source of each entry.',
    'Leave out questions already answered and offers already declined.',
    'Another session\'s work is not a loose end: it stays under "Other (not touched)".',
    'If nothing is open, say "None found".',
    'If part of the conversation is no longer readable, for example because it was compacted, say that the sweep is partial.',
    'Then ask the user whether anything else is open.',
    'Ask about all items in one numbered list, with a recommended choice for each:',
    '**Do now** works on only that item, under the normal `dfwsc` workflow and permissions.',
    '**Do now** is not offered for an item that needs something "2. Clean up" says never to offer.',
    '**Hand off** saves a pause handoff with `dfwsc-resume` (`--kind pause`), and choosing it is the user\'s request to save.',
    '**File an issue** follows the "Create a GitHub issue" rules below.',
    'With no working `gh`, issue filing is unavailable: say so.',
    '**Drop** leaves the item undone and deletes no work.',
    'An item that is one of the clean-up actions (removing a worktree, deleting a local or remote branch, creating an issue) runs only through "2. Clean up", with its checks and approval, never through **Do now**.',
    'Silence is not a choice.',
  ],
  '2. Clean up': [
    "Offer one named, approved action at a time, only for this task's items.",
    'Recheck immediately before each action; an approval covers only that action on that target.',
    'If the recheck differs from what was approved, stop and ask again.',
    'Uncommitted or unpushed work is never deleted.',
    'Do not offer removal or deletion, and say why, for a worktree or branch with a detached HEAD, a locked worktree, one in the middle of a rebase, merge, cherry-pick or bisect, a repository with no remote or no working `gh`, or any state that reads "unknown".',
    '"On the remote" means a live `git ls-remote` ref is the branch tip, or contains it (`git merge-base --is-ancestor <tip> <live-commit>`).',
    'If you do not have that commit locally, it is unknown.',
    'With `safety.requireLinkedWorktree` on, removal, branch deletion and push are denied from the primary checkout; run them from a linked worktree that will remain, and if none is allowed give the user the command.',
    'If a gate denies an action, report it, give the user the command to run and never work around it.',
    'Never offer pushing commits, merging, marking a pull request ready or draft, dropping stashes or discarding changes.',
  ],
  'Remove a worktree': [
    'Only when it has no tracked or untracked changes and every commit is on the remote or the tip is the head of a merged PR (`headRefOid`).',
    'Use the status command above with `--untracked-files=all`: under a config that hides untracked files, a plain removal deletes them.',
    '`git -C <worktree> ls-files -v` must show no lowercase or `S` entries, because edits to those are hidden from status.',
    "A commit made while detached and then left is lost with the worktree's HEAD reflog, so also read `git -C <worktree> reflog show HEAD` and check each commit in it with `git -C <worktree> for-each-ref --contains <id>`.",
    'If no ref contains a commit, list its ID and subject (`git -C <worktree> log -1 --oneline <id>`).',
    'Removal is not offered, unless an amend or rebase moved HEAD off it: then the approval names each such commit and says that removing the worktree loses it for good.',
    'An amend or rebase moved HEAD off a commit when, for any of its lines, the line above (the next move) says `commit (amend)` or `(start): checkout`, or the commit is an ancestor (`git merge-base --is-ancestor`) of one under a `(start): checkout` line; anything else does not count.',
    'A reflog that is missing, empty or unreadable is "unknown", so removal is not offered.',
    'Also run `find <worktree> -mindepth 2 \\( -name .git -o -name HEAD \\)`.',
    'A clone or worktree inside an ignored folder shows only as `!! folder/`, and removal deletes its unsaved work.',
    'Any `.git` hit, or a `HEAD` file in a folder that also holds `objects` and `refs` (a bare repository), means removal is not offered.',
    'A plain removal also deletes ignored files without any warning.',
    'List what `status --ignored` shows in the request before the user approves it: a dependency or build folder may be one entry with its file count, but only after checking it for env and key files, which are always listed by name; list every other ignored file individually.',
    'Run `git worktree remove <path>`.',
    'Never use `--force`, and never delete the folder by hand.',
    'Removing the worktree you are working in also works, but later commands there fail, so do it last.',
  ],
  'Delete a local branch': [
    'Only when the branch is not checked out anywhere (so only after its worktree is gone) and its tip is on the remote or is the head of a merged PR, and only with `git branch -d <branch>`.',
    'Its success is not proof the branch was merged: Git also accepts a branch that is merged only into its upstream, or into the branch checked out where you run it.',
    'If no allowed directory is left to run it from, give the user the command.',
    'A squash-merged branch may be refused. Report that.',
    "Then, only when the merged PR's head equals the branch tip, give `git branch -D <branch>` with the expected tip, for the user to run after they confirm it has not moved.",
    'Never run a forced delete yourself.',
  ],
  'Create a GitHub issue': [
    'Show the title, body and repository, scan the draft for credentials, private hosts and personal data, and follow the approval and read-back rules in `dfwsc-issues`.',
  ],
  'Delete a merged branch on GitHub': [
    "Offer it only for this task's branch, when its PR is merged, the live remote tip equals the merged PR's head and no open PR uses it as head or base.",
    "`<remote>` must point to the PR's head repository.",
    'Run both open-PR checks with `-R` on the head repository and on the base repository (`gh pr list -R <owner>/<repo> --state open --head <branch>`, then `--base <branch>`).',
    'Never the default or a protected branch; if you cannot tell whether it is protected, do not offer it.',
    'Name the branch in the approval, then recheck with `git ls-remote <remote> refs/heads/<branch>` and run `git push <remote> --delete refs/heads/<branch>`, so a tag with the same name is not touched.',
    'A push that lands between the recheck and the delete would be lost, so delete right after the recheck, and report the deleted commit ID.',
    'If GitHub already deleted it, say so.',
  ],
  'Verdict': [
    'End each wrap reply with the verdict, after everything else in it, also when the user wants no cleanup.',
    'Judge it on the state after the last action.',
    'It is not safe to close when any item is undecided, a chosen action is unfinished or failed, task work is uncommitted (untracked files and stashes that belong to the task included) or unpushed, background work is still running, or any task state is unknown.',
    'A chosen action that fails keeps the verdict at "Not safe to close" until it succeeds or the user chooses again.',
    'A partial sweep also keeps the verdict at "Not safe to close" until the user explicitly answers that nothing else is open.',
    'Cleanup the user declines is not by itself a reason.',
    'The verdict is exactly one line, either `Safe to close.` or `Not safe to close, because <reasons>.`',
  ],
};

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

test('wrap is a named skill that dfwsc routes to only on an explicit request', () => {
  const text = flat(source);
  assert.match(text, /^--- name: dfwsc-wrap description: Use when /);
  assert.match(flat(new URL('../templates/.opencode/skills/dfwsc/SKILL.md', import.meta.url)),
    /Use `dfwsc-wrap` only when the user explicitly asks to wrap up\./);
  assert.doesNotMatch(text, /pr-draft|dfwsc-recap/);
});

for (const [name, sentences] of Object.entries(rules)) {
  test(`wrap states its rules in full: ${name}`, () => {
    const text = section(name);
    const startsSentence = sentence => new RegExp(`(^|[.?:;] |- )${sentence.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(text);
    assert.deepEqual(sentences.filter(sentence => !startsSentence(sentence)), []);
  });
}

test('wrap sections come in order: report, loose ends, clean up, verdict', () => {
  const headings = [...readFileSync(source, 'utf8').matchAll(/^## (.+)$/gm)].map(match => match[1]);
  assert.deepEqual(headings, ['1. Report', 'This task', 'Loose ends', '2. Clean up', 'Verdict']);
});

test('characterisation: the existing gates support the commands wrap relies on', () => {
  for (const ref of ['feat/sample', 'refs/heads/feat/sample']) {
    assert.equal(inspectCommand(`git push origin --delete ${ref}`), null, ref);
  }
  for (const ref of ['main', 'refs/heads/main']) {
    assert.equal(inspectCommand(`git push origin --delete ${ref}`)?.id, 'default-branch-push', ref);
  }
  assert.equal(inspectCommand('git push origin --delete refs/heads/trunk', { protectedBranches: ['trunk'] })?.id, 'default-branch-push');
  for (const command of ['git worktree remove --force worktrees/sample', 'git worktree remove -f worktrees/sample']) {
    assert.equal(inspectCommand(command)?.id, 'forced-worktree-removal', command);
  }
  assert.equal(inspectCommand('git branch -D feat/sample')?.id, 'branch-delete');
  for (const command of ['git worktree remove worktrees/sample', 'git branch -d feat/sample']) {
    assert.equal(inspectCommand(command), null, command);
  }
});

test('characterisation: requireLinkedWorktree allows every report command from the primary checkout and denies cleanup', () => {
  const git = { isPrimaryCheckout: () => true, currentBranch: () => 'main' };
  const config = { value: { safety: { requireLinkedWorktree: true } } };
  const run = command => inspectWorktreeShell({ directory: '/repo', cwd: '/repo', input: { command } }, config, git);
  // Every git command the Report section names, read from the skill so a new one cannot be missed.
  // `git fetch` is the one it names only to forbid.
  const named = [...section('1. Report').matchAll(/`(git [^`]+)`/g)].map(match => match[1]).filter(command => command !== 'git fetch');
  assert.ok(named.length >= 7, named.join('\n'));
  for (const text of named) {
    const command = text.replaceAll('<worktree>', '/repo').replaceAll('<branch>', 'feat').replaceAll('<remote>', 'origin');
    assert.equal(run(command), null, command);
    assert.equal(inspectCommand(command), null, command);
  }
  // The checks before a worktree removal must run from there too.
  const checks = [...section('Remove a worktree').matchAll(/`(git [^`]+)`/g)].map(match => match[1]).filter(command => !command.startsWith('git worktree remove'));
  assert.ok(checks.some(command => command.includes('reflog show HEAD')) && checks.some(command => command.includes('for-each-ref --contains')), checks.join('\n'));
  for (const text of checks) {
    const command = text.replaceAll('<worktree>', '/repo').replaceAll('<id>', 'abc1234');
    assert.equal(run(command), null, command);
    assert.equal(inspectCommand(command), null, command);
  }
  for (const command of ['git worktree remove worktrees/sample', 'git branch -d feat/sample', 'git push origin --delete refs/heads/feat/sample']) {
    assert.match(run(command), /linked worktree/, command);
  }
});
