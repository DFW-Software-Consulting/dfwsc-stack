import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { changeSet as sourceChangeSet } from '../templates/.dfwsc/hooks/lib/git-state.mjs';
import { changeSet as openCodeChangeSet } from '../templates/.opencode/plugins/dfwsc-safety/lib/git-state.mjs';
import { evaluate as evaluateSource } from '../templates/.dfwsc/hooks/lib/core.mjs';
import { evaluate as evaluateOpenCode } from '../templates/.opencode/plugins/dfwsc-safety/lib/core.mjs';
import { preflightProject } from '../scripts/preflight.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
function tmp(prefix) { return realpathSync(mkdtempSync(join(tmpdir(), prefix))); }
function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
function initRepo(dir) {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'config', 'user.email', 'test@example.invalid');
}

test('changeSet handles a staged change set larger than the argv limit', t => {
  const dir = tmp('dfwsc-bigset-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initRepo(dir);
  const blob = git(dir, 'hash-object', '-w', '/dev/null');
  const count = 40000;
  const rows = [];
  for (let i = 0; i < count; i += 1) rows.push(`100644 ${blob} 0\tdir/${'x'.repeat(60)}-${i}.txt`);
  const r = spawnSync('git', ['update-index', '--add', '--index-info'], { cwd: dir, input: rows.join('\n') + '\n', encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, r.stderr);
  for (const changeSet of [sourceChangeSet, openCodeChangeSet]) {
    const result = changeSet(dir, { tracked: false, untracked: false });
    assert.equal(result.error, null);
    assert.equal(result.names.length, count);
  }
});

test('check-distribution runs when invoked through a symlink', t => {
  const dir = tmp('dfwsc-symlink-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const link = join(dir, 'link.mjs');
  symlinkSync(join(root, 'scripts/check-distribution.mjs'), link);
  const r = spawnSync(process.execPath, [link], { cwd: root, encoding: 'utf8' });
  assert.match(r.stdout, /Distribution check passed/);
});

test('worktree add under a symlinked project path is allowed; outside and nested stay denied', t => {
  const real = tmp('dfwsc-symroot-');
  const holder = tmp('dfwsc-symlink-holder-');
  t.after(() => { rmSync(real, { recursive: true, force: true }); rmSync(holder, { recursive: true, force: true }); });
  initRepo(real);
  mkdirSync(join(real, '.dfwsc'));
  writeFileSync(join(real, '.dfwsc/config.json'), '{}');
  git(real, 'add', '.');
  git(real, 'commit', '-q', '-m', 'fixture');
  const link = join(holder, 'repo');
  symlinkSync(real, link);
  const config = { content: '{}', value: { safety: { requireLinkedWorktree: true } } };
  const shell = command => ({ kind: 'shell', tool: 'shell', input: { command }, cwd: link, directory: link });
  for (const evaluate of [evaluateSource, evaluateOpenCode]) {
    assert.equal(evaluate(shell('git worktree add worktrees/y2 -b y2'), { config }).decision, 'allow');
    assert.equal(evaluate(shell('git worktree add ../outside -b o'), { config }).decision, 'deny');
    assert.equal(evaluate(shell('git worktree add worktrees/a/b -b n'), { config }).decision, 'deny');
  }
});

test('preflight attribution is local-git with an unknown Deck ID when none is supplied', t => {
  const dir = tmp('dfwsc-attr-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initRepo(dir);
  writeFileSync(join(dir, 'f'), 'x');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'one');
  const head = git(dir, 'rev-parse', 'HEAD');
  const result = preflightProject(dir, { base: head });
  assert.equal(result.attribution.source, 'local-git');
  assert.equal(result.attribution.deckId, null);
  assert.equal(result.attribution.headSha, head);
  assert.ok(result.attribution.diagnostics.some(d => /Deck ID is unknown/.test(d)));
});

test('a caller-supplied Deck ID is labelled as caller-supplied, not authoritative', async () => {
  const { githubAttribution } = await import('../scripts/attribution.mjs');
  const sha = 'a'.repeat(40);
  const record = githubAttribution({ repo: 'o/r', pr: 1, deckId: 'deck-1',
    pull: { number: 1, head: { sha, ref: 'feature', repo: { full_name: 'o/r' } } } });
  assert.equal(record.deckId, 'deck-1');
  assert.equal(record.source, 'github-pr+caller-supplied-deck-id');
});
