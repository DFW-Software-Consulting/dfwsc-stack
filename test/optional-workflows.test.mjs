import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installProject, uninstallProject } from '../scripts/install.mjs';

test('optional workflows install portably without publishing or overwriting local changes', t => {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-optional-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(installProject(root).ok, true);
  const names = ['dfwsc-resolve-conflicts', 'dfwsc-prototype', 'dfwsc-issues', 'dfwsc-converge'];
  for (const name of names) {
    const path = `skills/${name}/SKILL.md`;
    const bytes = readFileSync(join(root, '.opencode', path));
    for (const host of ['.claude', '.agents']) assert.deepEqual(readFileSync(join(root, host, path)), bytes);
    assert.match(bytes.toString(), /explicit/i);
  }
  const converge = readFileSync(join(root, '.opencode/skills/dfwsc-converge/SKILL.md'), 'utf8');
  assert.match(converge, /two fix\n   rounds in total/);
  assert.match(converge, /Never merge/);
  assert.equal(installProject(root).changes.length, 0);
  const customized = join(root, '.claude/skills/dfwsc-issues/SKILL.md');
  writeFileSync(customized, 'local issue approval rule\n');
  assert.equal(installProject(root).ok, false);
  uninstallProject(root);
  assert.equal(readFileSync(customized, 'utf8'), 'local issue approval rule\n');
  for (const name of names) assert.equal(existsSync(join(root, '.agents/skills', name, 'SKILL.md')), false);
});
