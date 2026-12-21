import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { evaluate as evaluateSource } from '../templates/.dfwsc/hooks/lib/core.mjs';
import { evaluate as evaluateOpenCode } from '../templates/.opencode/plugins/dfwsc-safety/lib/core.mjs';

const safetyConfig = { content: '{}', value: { safety: { requireLinkedWorktree: true } } };

function tmp(prefix = 'dfwsc-worktree-policy-') {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}
function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function repo() {
  const root = tmp();
  mkdirSync(join(root, '.dfwsc'));
  writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety: { requireLinkedWorktree: true } }));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Worktree Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'fixture');
  return root;
}
function shell(directory, command, cwd = directory) {
  return { kind: 'shell', tool: 'shell', input: { command }, cwd, directory };
}
function edit(directory, input, cwd = directory) {
  return { kind: 'tool', tool: 'edit', input, cwd, directory };
}
function clean(...paths) {
  for (const path of paths) rmSync(path, { recursive: true, force: true });
}

// Unknown git subcommands are treated as mutators, while the complete read-only
// set used by preflight remains compatible with the linked-worktree policy.
test('worktree classification blocks unknown git mutators but permits preflight read-only commands', () => {
  const root = repo();
  try {
    assert.equal(evaluateSource(shell(root, 'git totally-unknown'), { config: safetyConfig }).decision, 'deny');
    for (const command of [
      'git status',
      'git symbolic-ref --quiet refs/remotes/origin/HEAD',
      'git merge-base HEAD HEAD',
      'git diff --name-status HEAD --',
      'git ls-files --others --exclude-standard',
      'git rev-parse --show-toplevel',
    ]) {
      assert.equal(evaluateSource(shell(root, command), { config: safetyConfig }).decision, 'allow', command);
    }
  } finally { clean(root); }
});

test('worktree add is limited to a literal child under the primary worktrees directory', () => {
  const root = repo();
  const linkedParent = join(root, 'worktrees');
  const linked = join(linkedParent, 'feature');
  const sibling = join(tmp(), 'outside');
  mkdirSync(linkedParent);
  try {
    git(root, 'worktree', 'add', '-q', '-b', 'feature', linked);
    assert.equal(evaluateSource(shell(root, 'git worktree add -b next worktrees/new main'), { config: safetyConfig }).decision, 'allow');
    assert.equal(evaluateSource(shell(root, 'git worktree add worktrees/plain main'), { config: safetyConfig }).decision, 'allow');
    assert.equal(evaluateSource(shell(linked, 'git worktree add -b next worktrees/new', root), { config: safetyConfig }).decision, 'deny');
    assert.equal(evaluateSource(shell(root, `git worktree add -b next ${sibling}`, linked), { config: safetyConfig }).decision, 'deny');
    assert.equal(evaluateSource(shell(root, 'git worktree add -b next "$DEST"', linked), { config: safetyConfig }).decision, 'deny');
  } finally { clean(root, sibling, linkedParent); }
});

test('edit gate rejects symlink targets even when the resolved target is a linked worktree', () => {
  const root = repo();
  const linkedParent = tmp();
  const linked = join(linkedParent, 'linked');
  try {
    git(root, 'worktree', 'add', '-q', '-b', 'feature', linked);
    symlinkSync(join(linked, 'new.txt'), join(root, 'linked-file.txt'));
    assert.equal(evaluateSource(edit(root, { path: join(root, 'linked-file.txt') }), { config: safetyConfig }).decision, 'deny');
    assert.equal(evaluateSource(edit(root, { path: join(linked, 'new.txt') }), { config: safetyConfig }).decision, 'allow');
  } finally { clean(root, linkedParent); }
});

test('foreign worktrees and dynamic worktree directories are denied as ambiguous', () => {
  const root = repo();
  const foreign = repo();
  const linkedParent = tmp();
  const linked = join(linkedParent, 'linked');
  try {
    git(root, 'worktree', 'add', '-q', '-b', 'feature', linked);
    assert.equal(evaluateSource(shell(root, 'git commit -m x', foreign), { config: safetyConfig }).decision, 'deny');
    assert.equal(evaluateSource(shell(root, 'git -C "$WORKTREE" commit -m x', linked), { config: safetyConfig }).decision, 'deny');
  } finally { clean(root, foreign, linkedParent); }
});

test('mutating commands are allowed in a linked worktree and source/OpenCode mirrors agree', () => {
  const root = repo();
  const linkedParent = tmp();
  const linked = join(linkedParent, 'linked');
  try {
    git(root, 'worktree', 'add', '-q', '-b', 'feature', linked);
    for (const command of ['git add .', 'git commit -m x']) {
      const event = shell(root, command, linked);
      const source = evaluateSource(event, { config: safetyConfig });
      const mirror = evaluateOpenCode(event, { config: safetyConfig });
      assert.deepEqual(mirror, source, command);
      assert.equal(source.decision, 'allow', command);
    }
  } finally { clean(root, linkedParent); }
});

function linkedFixture() {
  const root = repo();
  const parent = join(root, 'worktrees');
  const linked = join(parent, 'feature');
  mkdirSync(parent);
  git(root, 'worktree', 'add', '-q', '-b', 'feature', linked);
  return { root, linked };
}

test('edit gate allows an in-repo symlink inside a linked worktree but denies escapes into the primary or a foreign repo', () => {
  const { root, linked } = linkedFixture();
  const foreign = repo();
  try {
    writeFileSync(join(linked, 'AGENTS.md'), 'x');
    symlinkSync('AGENTS.md', join(linked, 'CLAUDE.md'));
    writeFileSync(join(root, 'primary.txt'), 'x');
    writeFileSync(join(foreign, 'f.txt'), 'x');
    symlinkSync(join(root, 'primary.txt'), join(linked, 'to-primary.txt'));
    symlinkSync(join(foreign, 'f.txt'), join(linked, 'to-foreign.txt'));
    for (const evaluate of [evaluateSource, evaluateOpenCode]) {
      assert.equal(evaluate(edit(linked, { path: join(linked, 'CLAUDE.md') }), { config: safetyConfig }).decision, 'allow');
      assert.equal(evaluate(edit(linked, { path: join(linked, 'to-primary.txt') }), { config: safetyConfig }).decision, 'deny');
      assert.equal(evaluate(edit(linked, { path: join(linked, 'to-foreign.txt') }), { config: safetyConfig }).decision, 'deny');
    }
  } finally { clean(root, foreign); }
});

test('worktree add is not rejected for a repository under a dot-git-prefixed parent directory', () => {
  const parent = join(tmp(), '.gitrepos');
  const root = join(parent, 'p');
  mkdirSync(root, { recursive: true });
  try {
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.name', 'Worktree Test');
    git(root, 'config', 'user.email', 'test@example.invalid');
    mkdirSync(join(root, '.dfwsc'));
    writeFileSync(join(root, '.dfwsc/config.json'), '{}');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'fixture');
    for (const evaluate of [evaluateSource, evaluateOpenCode]) {
      assert.equal(evaluate(shell(root, 'git worktree add -b n worktrees/new main'), { config: safetyConfig }).decision, 'allow');
    }
  } finally { clean(join(parent, '..')); }
});

test('primary checkout denies worktree remove/prune/move/repair/lock/unlock and remote rm; read-only forms stay allowed', () => {
  const { root } = linkedFixture();
  try {
    for (const evaluate of [evaluateSource, evaluateOpenCode]) {
      for (const command of ['git worktree remove worktrees/feature', 'git worktree prune', 'git worktree move worktrees/feature worktrees/x',
        'git worktree repair', 'git worktree lock worktrees/feature', 'git worktree unlock worktrees/feature', 'git remote rm origin']) {
        assert.equal(evaluate(shell(root, command), { config: safetyConfig }).decision, 'deny', command);
      }
      for (const command of ['git worktree list', 'git remote -v', 'git remote get-url origin']) {
        assert.equal(evaluate(shell(root, command), { config: safetyConfig }).decision, 'allow', command);
      }
    }
  } finally { clean(root); }
});
