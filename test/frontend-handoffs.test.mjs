import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installProject, uninstallProject } from '../scripts/install.mjs';

test('frontend and resume ship identically with live references and protected customization', t => {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-journeys-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(installProject(root).ok, true);
  const paths = ['dfwsc-frontend/SKILL.md', 'dfwsc-frontend/references/journey-checks.md', 'dfwsc-resume/SKILL.md'];
  for (const path of paths) {
    const bytes = readFileSync(join(root, '.opencode/skills', path));
    for (const host of ['.claude', '.agents']) assert.deepEqual(readFileSync(join(root, host, 'skills', path)), bytes);
  }
  const frontend = readFileSync(join(root, '.opencode/skills/dfwsc-frontend/SKILL.md'), 'utf8');
  for (const [, link] of frontend.matchAll(/\]\((references\/[^)]+)\)/g)) {
    assert.equal(existsSync(join(root, '.opencode/skills/dfwsc-frontend', link)), true);
  }
  assert.equal(installProject(root).changes.length, 0);
  const customized = join(root, '.agents/skills/dfwsc-resume/SKILL.md');
  writeFileSync(customized, 'local handoff convention\n');
  assert.equal(installProject(root).ok, false);
  assert.equal(uninstallProject(root).ok, true);
  assert.equal(readFileSync(customized, 'utf8'), 'local handoff convention\n');
  assert.equal(existsSync(join(root, '.claude/skills/dfwsc-frontend/SKILL.md')), false);
  for (const path of paths) assert.equal(existsSync(join(root, '.opencode/skills', path)), false);
});
