import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installProject, uninstallProject } from '../scripts/install.mjs';

test('engineering guidance installs on all hosts and preserves customized references', t => {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-engineering-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(installProject(root).ok, true);
  const names = ['SKILL.md', 'references/code-standards.md', 'references/domain-design.md', 'references/failure-handling.md'];
  for (const name of names) {
    const relative = `skills/dfwsc-design/${name}`;
    const source = readFileSync(join(root, '.opencode', relative));
    for (const host of ['.claude', '.agents']) {
      assert.deepEqual(readFileSync(join(root, host, relative)), source);
    }
  }
  assert.equal(installProject(root).changes.length, 0);
  for (const name of ['dfwsc', 'dfwsc-review']) {
    assert.match(readFileSync(join(root, '.opencode/skills', name, 'SKILL.md'), 'utf8'), /dfwsc-design/);
  }
  const skill = readFileSync(join(root, '.opencode/skills/dfwsc-design/SKILL.md'), 'utf8');
  for (const [, link] of skill.matchAll(/\]\((references\/[^)]+)\)/g)) {
    assert.equal(existsSync(join(root, '.opencode/skills/dfwsc-design', link)), true, link);
  }
  const own = join(root, '.opencode/skills/dfwsc-design/references/domain-design.md');
  writeFileSync(own, 'project customization\n');
  assert.equal(installProject(root).ok, false);
  assert.equal(readFileSync(own, 'utf8'), 'project customization\n');
  uninstallProject(root);
  assert.equal(readFileSync(own, 'utf8'), 'project customization\n');
  assert.equal(existsSync(join(root, '.agents/skills/dfwsc-design/SKILL.md')), false);
});
