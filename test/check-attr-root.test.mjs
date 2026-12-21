import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { evaluate } from '../templates/.dfwsc/hooks/lib/core.mjs';
import { loadConfig } from '../templates/.dfwsc/hooks/lib/config.mjs';

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

test('secrets gate refuses a path-qualified external diff rule from the root and from a subdirectory', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-attr-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.dfwsc'));
  writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety: { secrets: { enabled: true } } }));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Gate Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'fixture');
  mkdirSync(join(root, 'sub'));
  writeFileSync(join(root, '.gitattributes'), 'sub/*.dat diff=ext\n');
  git(root, 'config', 'diff.ext.command', 'true');
  git(root, 'config', 'diff.ext.textconv', 'cat');
  writeFileSync(join(root, 'sub/a.dat'), 'plain\n');
  git(root, 'add', '.');
  for (const cwd of [root, join(root, 'sub')]) {
    const r = evaluate(
      { kind: 'shell', tool: 'shell', input: { command: 'git commit -m x' }, cwd, directory: cwd },
      { config: loadConfig(root, cwd) },
    );
    assert.equal(r.decision, 'deny', cwd);
    assert.equal(r.gate, 'secrets', cwd);
  }
});
