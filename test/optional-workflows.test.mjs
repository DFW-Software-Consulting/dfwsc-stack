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
  assert.match(converge, /`gh pr merge <number> --repo <owner>\/<repo>`[^.]*the user/);
  assert.match(converge, /even when no fixes were needed/);
  assert.match(converge, /posting\/amending the single review comment/);
  const outcome = converge.split('Publish replies or thread resolutions')[1].replace(/\s+/g, ' ');
  assert.match(outcome, /whether the pull request is a draft or ready, and why/);
  assert.match(outcome, /Only when `pr-ready` returned `ready: true`, end with `gh pr merge/);
  const issue = readFileSync(join(root, '.opencode/skills/dfwsc-issues/SKILL.md'), 'utf8');
  assert.match(issue, /Only an explicit approval of the shown drafts and target/);
  assert.match(issue, /Scan drafts and briefs/);
  const prototype = readFileSync(join(root, '.opencode/skills/dfwsc-prototype/SKILL.md'), 'utf8');
  assert.match(prototype, /Only the owner supplies the verdict/);
  const conflicts = readFileSync(join(root, '.opencode/skills/dfwsc-resolve-conflicts/SKILL.md'), 'utf8');
  assert.match(conflicts, /Never abort/);
  assert.match(conflicts, /Never push/);
  assert.equal(installProject(root).changes.length, 0);
  const customized = join(root, '.claude/skills/dfwsc-issues/SKILL.md');
  writeFileSync(customized, 'local issue approval rule\n');
  assert.equal(installProject(root).ok, false);
  uninstallProject(root);
  assert.equal(readFileSync(customized, 'utf8'), 'local issue approval rule\n');
  for (const name of names) assert.equal(existsSync(join(root, '.agents/skills', name, 'SKILL.md')), false);
});
