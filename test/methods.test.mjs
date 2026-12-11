import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installProject, uninstallProject } from '../scripts/install.mjs';

test('context references and impact install identically on all hosts; project context remains owned', t => {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-methods-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'docs/context'), { recursive: true });
  const own = join(root, 'docs/context/INDEX.md');
  writeFileSync(own, 'project-owned context\n');
  assert.equal(installProject(root).ok, true);
  for (const path of ['dfwsc-context/references/templates.md', ...['dfwsc-impact', 'dfwsc-diagnose', 'dfwsc-preflight', 'dfwsc-review-fixes', 'dfwsc-local-ci'].map(name => `${name}/SKILL.md`)]) {
    const bytes = readFileSync(join(root, '.opencode/skills', path));
    for (const host of ['.claude', '.agents']) assert.deepEqual(readFileSync(join(root, host, 'skills', path)), bytes);
  }
  assert.equal(existsSync(join(root, '.dfwsc/THIRD-PARTY-NOTICES.md')), true);
  assert.equal(installProject(root).changes.length, 0);
  assert.equal(uninstallProject(root).ok, true);
  assert.equal(readFileSync(own, 'utf8'), 'project-owned context\n');
});
