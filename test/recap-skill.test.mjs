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

test('recap gives one short card, changes nothing and waits', () => {
  const text = flat(source);
  assert.match(text, /^---\s*name: dfwsc-recap description: Use when /);
  const [, frontmatter, body] = text.split('---');
  for (const phrase of ["I'm lost", 'where are we', 'recap', 'current session']) assert.ok(frontmatter.includes(phrase), phrase);
  assert.doesNotMatch(frontmatter.split('description: ')[1], /: |^["']/);
  for (const part of ['**Trying to**', '**Done**', '**In progress or blocked**', '**Need from you**']) assert.ok(body.includes(part), part);
  for (const pattern of [
    /about 15 lines/i, /one screen/, /plain words/i,
    /checked: [^.]*revision/, /not checked/, /"unknown"/, /never fill it in or guess/i,
    /files (have )?changed since/i,
    /exactly one decision or next step/, /nothing is needed/i,
    /changes nothing/i, /starts? no new work/i,
    /stop and wait/i, /background[^.]*in progress/i,
    /`dfwsc-resume`/, /never saves/i, /ask me to pause this work/,
  ]) assert.match(text, pattern);
  // Whole clauses, so that a flipped ban or an extra allowed command fails.
  for (const clause of [
    '- You may read this conversation and run read-only commands: `git status`, `git log`, `git diff --stat`, `dfwsc-stack status` if present, and `gh pr view` only when the task has a PR.',
    '- Do not run tests, `dfwsc-stack verify` or `verify-worktree` (they write receipts), or `git fetch`.',
    '- Do not edit or save anything, launch agents, or start the next step, even when it is obvious.',
    'Do not stop or restart it.',
  ]) assert.ok(text.includes(clause), clause);
});

test('the delivery skill routes to recap', () => {
  assert.match(flat(new URL('../templates/.opencode/skills/dfwsc/SKILL.md', import.meta.url)), /`dfwsc-recap`/);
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
