import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { installProject } from '../scripts/install.mjs';

const repo = resolve(import.meta.dirname, '..');
const skill = 'templates/.opencode/skills/dfwsc-ship/SKILL.md';

function copyDistribution() {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-dist-'));
  for (const name of ['bin', 'scripts', 'templates']) cpSync(join(repo, name), join(root, name), { recursive: true });
  return root;
}

function runCheck(root) {
  return spawnSync(process.execPath, [join(root, 'scripts/check-distribution.mjs')], { encoding: 'utf8' });
}

test('dfwsc-ship installs byte-identical on all three hosts', () => {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-stack-'));
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node -e ""' } }));
    assert.equal(installProject(root).ok, true);
    const source = readFileSync(join(repo, skill));
    for (const dir of ['.opencode', '.claude', '.agents']) {
      assert.deepEqual(readFileSync(join(root, dir, 'skills/dfwsc-ship/SKILL.md')), source, dir);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('check-distribution passes with dfwsc-ship present', () => {
  const root = copyDistribution();
  try {
    const result = runCheck(root);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Distribution check passed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('check-distribution rejects a missing dfwsc-ship skill', () => {
  const root = copyDistribution();
  try {
    rmSync(join(root, 'templates/.opencode/skills/dfwsc-ship'), { recursive: true });
    const result = runCheck(root);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /dfwsc-ship\/SKILL\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('check-distribution rejects wrong dfwsc-ship frontmatter', () => {
  const root = copyDistribution();
  try {
    const path = join(root, skill);
    writeFileSync(path, readFileSync(path, 'utf8').replace('name: dfwsc-ship', 'name: ship'));
    const result = runCheck(root);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /name does not match/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const read = (name) => readFileSync(join(repo, `templates/.opencode/skills/${name}/SKILL.md`), 'utf8');

test('dfwsc-review documents PR mode with the marker line', () => {
  const text = read('dfwsc-review');
  assert.match(text, /PR mode/);
  assert.match(text, /^<!-- dfwsc-review -->$/m);
});

test('dfwsc lists dfwsc-ship in its steps', () => {
  assert.match(read('dfwsc'), /^\d+\. \*\*Ship[^\n]*\n?[^\n]*dfwsc-ship/m);
});

test('dfwsc-ship pushes with -u and never merges', () => {
  const text = read('dfwsc-ship');
  assert.match(text, /git push -u/);
  assert.match(text, /Never merge/);
});

test('dfwsc commit rule does not contradict shipping', () => {
  assert.match(read('dfwsc'), /asking to ship counts/);
});

test('dfwsc-ship never fetches the stack CLI with npx', () => {
  assert.doesNotMatch(read('dfwsc-ship'), /npx dfwsc-stack/);
});

test('dfwsc-review PR mode writes a fresh report file each run', () => {
  const text = read('dfwsc-review');
  assert.match(text, /new report file each run/);
  assert.match(text, /remove any existing file at the path first/);
});

test('dfwsc-review PR mode writes gh api endpoints literally', () => {
  const text = read('dfwsc-review');
  assert.match(text, /literal endpoint/);
  assert.match(text, /not a shell variable or substitution/);
});
