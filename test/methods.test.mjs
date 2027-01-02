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
  const read = path => readFileSync(new URL(`../templates/${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const skill = read('.opencode/skills/dfwsc-diagnose/SKILL.md');
  const between = (from, to) => {
    const start = skill.indexOf(from);
    const end = skill.indexOf(to);
    assert.ok(start >= 0 && end > start, `"${from}" must come before "${to}"`);
    return skill.slice(start, end);
  };
  between('1. Reproduce the actual reported symptom', '2. Before proposing any fix');
  const sections = [
    [between('2. Before proposing any fix', '3. State up to three falsifiable hypotheses'), [
      'Before proposing any fix, write the error signature and search for it:',
      '`<error type> | <message> | <file> <function>`',
      'In the message, replace personal, client and company names, emails, tokens, keys, IDs, dates, counts, paths, hosts and quoted values with `<x>`;',
      'keep error and status codes.',
      'Leave out line numbers.',
      'With no thrown error, name the symptom, normalised the same way.',
      'Search the error ledger;',
      'with no ledger, search project docs and git history.',
      'Search the parts separately too.',
      'On a match, read it and tell the user which fixes already failed;',
      'do not retry one unless you can say what is different now.',
      'With no match, say where you searched.',
    ]],
    [between('4. Test one variable at a time', '5. Fix only a confirmed cause'), [
      'After two disproved hypotheses recheck the symptom and boundary; after four, report why the approach needs reconsideration before more changes.',
      'A fix has failed when the symptom remains or its regression check still fails.',
      'Record each as "Tried and failed": what was tried, what happened, and the assumption behind it.',
      'It also counts as a disproved hypothesis.',
      'After two failed fixes, including any in a matching entry, stop:',
      'name the assumption they shared and a new theory before trying again.',
    ]],
    [between('6. If reproduction requires', '## Handoff / optional error-history entry'), [
      'Write history only when authorized. Redact logs; never retain client data, credentials, infrastructure details, or transcripts.',
    ]],
    [between('## Handoff / optional error-history entry', 'Adaptation credit:'), [
      '- Signature:',
      '- Hypotheses / experiments:',
      '- Tried and failed (per fix): tried / happened / assumed',
      "Keep the project ledger's own format and fit these facts into it; use this list when there is none.",
      'Without authorization to write, give the entry in the handoff.',
    ]],
    [read('.dfwsc/THIRD-PARTY-NOTICES.md'), [
      "Diagnosis's error-signature and failed-fix rules also adapt ideas directly from CYC Stack 0.11.0 (`cyc-error-ledger`, `cyc-challenge`).",
    ]],
  ];
  for (const [section, phrases] of sections) {
    for (const phrase of phrases) {
      assert.ok(section.includes(phrase), `dfwsc-diagnose must say: ${phrase}`);
    }
  }
});

function dfwscStep(from, to) {
  const skill = readFileSync(new URL('../templates/.opencode/skills/dfwsc/SKILL.md', import.meta.url), 'utf8');
  const start = skill.indexOf(from);
  const end = skill.indexOf(to);
  assert.ok(start >= 0 && end > start, `"${from}" must come before "${to}"`);
  return skill.slice(start, end);
}

test('dfwsc frames preserved behaviour, exclusions and one question round', () => {
  const step = dfwscStep('**Frame the outcome.**', '**Understand the project.**');
  for (const phrase of [
    'observable acceptance criteria, including at least one criterion for what must stay the same.',
    'List what is out of scope.',
    'Look facts up instead of asking about them.',
    'Put every open consequential question in one numbered round, each with a recommended answer.',
    'Skip the round when there is no such question.',
  ]) {
    assert.ok(step.includes(phrase), `dfwsc frame step must say: ${phrase}`);
  }
});

test('dfwsc requires a failing run first or a stated exception', () => {
  const step = dfwscStep('**Prove behavior.**', '**Verify.**');
  for (const phrase of [
    'A bug fix or new behavior needs a test or check that is seen failing before the change and passing after it.',
    'When that truly cannot be done, such as for a docs-only or config text change with no meaningful failing test, say which change it is and why, and what was checked instead.',
    'A refactor needs characterization tests that pass before and after the change.',
  ]) {
    assert.ok(step.includes(phrase), `dfwsc prove step must say: ${phrase}`);
  }
  assert.ok(!step.includes('when practical'), 'dfwsc prove step must not excuse a missing failing run as impractical');
});
