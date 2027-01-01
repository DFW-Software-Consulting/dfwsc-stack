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

test('dfwsc turns a correction into a named acceptance criterion', () => {
  const skill = readFileSync(new URL('../templates/.opencode/skills/dfwsc/SKILL.md', import.meta.url), 'utf8');
  const workflow = skill.indexOf('## Workflow');
  const corrections = skill.indexOf('## Corrections');
  const rules = skill.indexOf('## Rules');
  assert.ok(workflow >= 0 && corrections > workflow && rules > corrections, 'Corrections must sit after Workflow and before Rules');
  const section = skill.slice(corrections, rules);
  const quote = section.indexOf('Quote what they said was wrong');
  const name = section.indexOf('Name the acceptance criterion that was missing or misread');
  const fix = section.indexOf('Fix it, then recheck the new and earlier criteria');
  assert.ok(quote >= 0 && name > quote && fix > name, 'Corrections steps must run: quote, name the criterion, then fix and recheck');
  for (const phrase of [
    'before editing again',
    'Quote what they said was wrong',
    'Name the acceptance criterion that was missing or misread',
    'as something you can observe',
    'add it to the list',
    'Keep the earlier criteria unless the user drops them',
    'Fix it, then recheck the new and earlier criteria',
    'next handoff shows the result for each',
    'After two misses on the same point',
    'ask one focused question',
    'A correction does not widen the scope beyond what the user asked for, or grant new permission.',
    'If the fix changes a challenged high-risk plan, challenge the changed part first.',
  ]) {
    assert.ok(section.includes(phrase), `dfwsc corrections must say: ${phrase}`);
  }
});

test('dfwsc-diagnose searches a failure signature and keeps tried fixes before proposing a fix', () => {
  const skill = readFileSync(new URL('../templates/.opencode/skills/dfwsc-diagnose/SKILL.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const reproduce = skill.indexOf('Reproduce the actual reported symptom');
  const search = skill.indexOf('Before proposing any fix');
  const hypotheses = skill.indexOf('State up to three falsifiable hypotheses');
  assert.ok(reproduce >= 0 && search > reproduce && hypotheses > search, 'Reproduce, search and hypotheses must appear in that order');
  for (const phrase of [
    '`<error type> | <message> | <file> <function>`',
    'Leave out line numbers',
    'Before proposing any fix',
    'tell the user which fixes already failed',
    'Tried and failed',
    'After two failed fixes',
    'after four',
    "Keep the project ledger's own format",
    'Write history only when authorized',
    'never retain client data',
  ]) {
    assert.ok(skill.includes(phrase), `dfwsc-diagnose must say: ${phrase}`);
  }
});
