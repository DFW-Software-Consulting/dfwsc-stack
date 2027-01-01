import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadHandoff, saveHandoff } from '../scripts/handoff.mjs';
import { installProject, uninstallProject } from '../scripts/install.mjs';

const skillPath = 'skills/dfwsc-greenlight/SKILL.md';
const source = new URL(`../templates/.opencode/${skillPath}`, import.meta.url);

function temporary(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// The plan headings are the numbered "`## Name`" items in the skill, in order.
const headings = () => [...readFileSync(source, 'utf8').matchAll(/^\d+\. `## ([^`]+)`/gm)].map(match => match[1]);
const draftOf = (names, empty) => names.map(name => `## ${name}\n\n${name === empty ? '' : 'None\n'}`).join('\n');

test('greenlight installs identically to every host and uninstalls cleanly', t => {
  const root = temporary(t, 'dfwsc-greenlight-install-');
  assert.equal(installProject(root).ok, true);
  const bytes = readFileSync(source);
  const hosts = ['.opencode', '.claude', '.agents', '.omp'];
  for (const host of hosts) assert.deepEqual(readFileSync(join(root, host, skillPath)), bytes);
  assert.equal(installProject(root).changes.length, 0);
  assert.equal(uninstallProject(root).ok, true);
  for (const host of hosts) assert.equal(existsSync(join(root, host, skillPath)), false);
});

test('greenlight runs only on request, asks once when unsettled and grants no approval to build', () => {
  const text = readFileSync(source, 'utf8').replace(/\s+/g, ' ');
  assert.match(text, /^---\s*name: dfwsc-greenlight description: Use when /);
  for (const phrase of ['greenlight', 'green light this', 'give me a full plan', 'prompt for a new agent or session']) {
    assert.ok(text.split('---')[1].includes(phrase), phrase);
  }
  assert.match(text, /only when (the user )?explicitly ask/i);
  assert.match(text, /never offer/i);
  assert.match(text, /ask ONE clarifying question and stop/);
  assert.match(text, /Never invent or reconstruct a plan from the repository/);
  assert.match(text, /Saving is not approval to build, commit, push, open an issue or PR, merge or deploy/);
  assert.match(text, /dfwsc-stack capabilities` lists `handoff`/);
  assert.match(text, /dfwsc-stack handoff save --kind plan --name [^ ]+ --from [^ ]+/);
  assert.match(text, /pasteLine/);
  assert.match(text, /never bypass/i);
  const resume = readFileSync(new URL('../templates/.opencode/skills/dfwsc-resume/SKILL.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  assert.match(resume, /dfwsc-greenlight/);
  assert.match(resume, /Open questions[^.]*all in one round before building/);
  assert.match(resume, /Stop point/);
});

test('a greenlight plan saves and loads, and an empty required section is refused', t => {
  const repo = temporary(t, 'dfwsc-greenlight-repo-');
  const drafts = temporary(t, 'dfwsc-greenlight-draft-');
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  const names = headings();
  assert.deepEqual(names, ['Goal', 'Decisions', 'Evidence', 'Steps', 'Non-goals', 'Acceptance criteria',
    'Repo rules', 'Open questions', 'Stop point', 'Next safe action']);
  const from = join(drafts, 'plan.md');
  writeFileSync(from, draftOf(names));
  const saved = saveHandoff(repo, { kind: 'plan', name: 'sample-plan', from });
  assert.ok(loadHandoff(repo, { name: saved.id }).content.endsWith(draftOf(names)));
  writeFileSync(from, draftOf(names, 'Acceptance criteria'));
  assert.throws(() => saveHandoff(repo, { kind: 'plan', name: 'empty-criteria', from }), /empty sections: Acceptance criteria/);
});
