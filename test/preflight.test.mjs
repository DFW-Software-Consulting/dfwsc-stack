import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { preflightProject } from '../scripts/preflight.mjs';
import { verifyProject } from '../scripts/install.mjs';

test('preflight: unset default, bad merge-base, dirty/untracked/large diff, failed checks', t => {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-preflight-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
  };
  git('init'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'test@example.invalid');
  writeFileSync(join(root, 'source'), 'initial'); git('add', '.'); git('commit', '-m', 'fixture');
  const base = git('rev-parse', 'HEAD');
  assert.equal(preflightProject(root).ok, false);
  assert.equal(preflightProject(root, { base: 'missing-ref' }).ok, false);
  git('checkout', '--orphan', 'unrelated');
  git('commit', '-m', 'unrelated', '--allow-empty');
  assert.equal(preflightProject(root, { base }).ok, false);
  git('checkout', '-b', 'feature', base);
  writeFileSync(join(root, 'source'), 'x\n'.repeat(2100));
  writeFileSync(join(root, 'new'), 'untracked');
  const result = preflightProject(root, { base });
  assert.equal(result.ok, true); assert.equal(result.largeDiff, true);
  assert.ok(result.uncommitted.includes('source')); assert.ok(result.untracked.includes('new'));
  mkdirSync(join(root, '.dfwsc'));
  writeFileSync(join(root, '.dfwsc/config.json'), '{"verification":{"commands":["exit 3"]}}');
  assert.equal(verifyProject(root, { worktree: true }).ok, false);
});
