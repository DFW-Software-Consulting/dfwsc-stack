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

test('dfwsc challenges high-risk plans between design and make', () => {
  const skill = readFileSync(new URL('../templates/.opencode/skills/dfwsc/SKILL.md', import.meta.url), 'utf8');
  const design = skill.indexOf('**Design.**');
  const challenge = skill.indexOf('**Challenge high-risk plans.**');
  const make = skill.indexOf('**Make the smallest coherent change.**');
  assert.ok(design >= 0 && challenge > design && make > challenge, 'Design, Challenge and Make must appear in that order');
  const step = skill.slice(challenge, make);
  for (const phrase of [
    'Only for work step 3 classed as high risk',
    'before the first project edit',
    'dfwsc-reviewer',
    'requirements and premise',
    'affected consumers',
    'edge cases (old data, repeats, concurrency, empty input, unauthorized access)',
    'label it hypothetical',
    'dismissed concerns with reasons',
    'or have the user accept it, before building',
    'hand the challenge to your coordinator and wait',
    'no reviewer is available at all',
    'do the same pass yourself',
    'say it was not independent',
    'get the user\'s go-ahead before editing',
  ]) {
    assert.ok(step.includes(phrase), `dfwsc challenge step must say: ${phrase}`);
  }
});
