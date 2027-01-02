import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installProject, uninstallProject } from '../scripts/install.mjs';

const skillPath = 'skills/dfwsc-recap/SKILL.md';
const source = new URL(`../templates/.opencode/${skillPath}`, import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const hosts = ['.opencode', '.claude', '.agents', '.omp'];
const flat = url => readFileSync(url, 'utf8').replace(/\s+/g, ' ');

function temporary(t, prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('recap installs identically to every host and uninstalls cleanly', t => {
  const project = temporary(t, 'dfwsc-recap-install-');
  assert.equal(installProject(project).ok, true);
  const bytes = readFileSync(source);
  for (const host of hosts) assert.deepEqual(readFileSync(join(project, host, skillPath)), bytes, host);
  assert.equal(installProject(project).changes.length, 0);
  assert.equal(uninstallProject(project).ok, true);
  for (const host of hosts) assert.equal(existsSync(join(project, host, skillPath)), false, host);
});

test('recap installs under .omp only in the OMP project mode', t => {
  const project = temporary(t, 'dfwsc-recap-omp-');
  assert.equal(installProject(project, { ompMode: 'project' }).ok, true);
  assert.deepEqual(readFileSync(join(project, '.omp', skillPath)), readFileSync(source));
  for (const host of ['.opencode', '.claude', '.agents']) assert.equal(existsSync(join(project, host, skillPath)), false, host);
});

// Every sentence of the skill, in order, on whitespace-normalised text, so rewrapping passes.
// Matching at a position means a ban that is reversed, prefixed, extended or dropped fails.
const rules = [
  '--- name: dfwsc-recap',
  "description: Use when the user says I'm lost, asks where are we, or asks for a recap of the current session.",
  '---',
  '# DFWSC Recap',
  'Give one short card about the current session, then stop.',
  'A recap changes nothing.',
  '## The card',
  'About 15 lines that fit on one screen, in plain words with no jargon:',
  '- **Trying to**: the goal.',
  '- **Done**: mark each item "checked: how, on what revision" or "not checked".',
  '- **In progress or blocked**: what is running or stuck, and why.',
  '- **Need from you**: exactly one decision or next step.',
  'If nothing is needed, say so instead of making something up.',
  'Write "unknown" for anything you do not know. Never fill it in or guess.',
  'An old passing result is history, not a current check.',
  'Give the revision it ran on, and say so if files changed since.',
  '## Limits',
  '- You may read this conversation and run read-only commands: `git status`, `git log`, `git diff --stat`, `dfwsc-stack status` if present, and `gh pr view` only when the task has a PR.',
  '- Do not run tests, `dfwsc-stack verify` or `verify-worktree` (they write receipts), or `git fetch`.',
  '- Do not edit or save anything, launch agents, or start the next step, even when it is obvious.',
  'A recap starts no new work.',
  '- Report work already running in the background as in progress.',
  'Do not stop or restart it.',
  'After the card, stop and wait for the user.',
  '`dfwsc-resume` is for a new or interrupted session: it rebuilds context and rechecks the repository.',
  'A recap is for the current session and never saves.',
  'If the user wants to stop or move to another session, the Need line may say "ask me to pause this work", and no more.',
];

test('recap gives one short card, changes nothing and waits', () => {
  const text = flat(source).trim();
  let at = 0;
  for (const rule of rules) {
    assert.ok(text.startsWith(rule, at), rule);
    at += rule.length + 1;
  }
  assert.equal(text.slice(at), '', 'no text after the last rule');
});

test('the delivery skill routes to recap', () => {
  const text = flat(new URL('../templates/.opencode/skills/dfwsc/SKILL.md', import.meta.url));
  // The preceding sentence is included so that a word put in front of "Use" fails.
  assert.ok(text.includes('greenlight a settled plan. Use `dfwsc-recap` when the user is lost or asks for a recap of this session.'));
});

test('the distribution check rejects a recap entry without its file and a file without its entry', async t => {
  const copy = () => {
    const target = temporary(t, 'dfwsc-recap-distribution-');
    cpSync(root, target, { recursive: true, filter: path => !path.includes('/.git/') });
    return target;
  };
  const check = async target => (await import(pathToFileURL(join(target, 'scripts/check-distribution.mjs')))).checkDistribution(target);
  const noFile = copy();
  rmSync(join(noFile, 'templates/.opencode', skillPath));
  await assert.rejects(check(noFile), /Missing distribution files/);
  const noEntry = copy();
  const contract = join(noEntry, 'scripts/distribution-contract.mjs');
  const text = readFileSync(contract, 'utf8');
  const without = text.replace(`'templates/.opencode/${skillPath}',`, '');
  assert.notEqual(without, text);
  writeFileSync(contract, without);
  await assert.rejects(check(noEntry), /Template file list differs/);
});
