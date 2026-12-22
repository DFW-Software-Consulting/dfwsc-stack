import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const installScript = resolve(import.meta.dirname, '..', 'install.sh');

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-install-sh-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, 'repo');
  const home = join(root, 'home');
  mkdirSync(target);
  mkdirSync(home);
  writeFileSync(join(target, 'package.json'), JSON.stringify({ scripts: { test: 'node -e ""' } }));
  git(target, 'init', '-q', '-b', 'main');
  git(target, 'config', 'user.name', 'DFWSC Stack Test');
  git(target, 'config', 'user.email', 'test@example.invalid');
  git(target, 'add', '.');
  git(target, 'commit', '-q', '-m', 'fixture');
  return { root, target, home };
}

function runInstall(args, { cwd, home }, script = installScript, extraEnv = {}) {
  return spawnSync('bash', [script, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local/share'),
      XDG_CACHE_HOME: join(home, '.cache'),
      ...extraEnv,
    },
  });
}

function snapshot(root) {
  const entries = [];
  const walk = (directory, prefix = '') => {
    const items = readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of items) {
      const relative = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        entries.push(`${relative}/`);
        walk(join(directory, entry.name), `${relative}/`);
      } else if (entry.isFile()) {
        const digest = createHash('sha256').update(readFileSync(join(directory, entry.name))).digest('hex');
        entries.push(`${relative}:${digest}`);
      }
    }
  };
  walk(root);
  return entries;
}

test('install.sh installs project-scoped gates into a git repo and writes nothing under HOME', (t) => {
  const { target, home } = fixture(t);
  const result = runInstall([target], { cwd: home, home });
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.equal(existsSync(join(target, '.omp/extensions/dfwsc-safety.js')), true);
  assert.deepEqual(readdirSync(home), []);
  const finalLine = result.stdout.trimEnd().split('\n').at(-1);
  assert.match(finalLine, /active only in/i);
  assert.match(finalLine, new RegExp(target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(finalLine, /omp.*repository root/i);
});

test('install.sh resolves the stack directory when invoked through a symlink from another cwd', (t) => {
  const { root, target, home } = fixture(t);
  const link = join(root, 'run-install.sh');
  symlinkSync(installScript, link);
  const result = runInstall([target], { cwd: home, home }, link);
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.equal(existsSync(join(target, '.omp/extensions/dfwsc-safety.js')), true);
  assert.deepEqual(readdirSync(home), []);
});

test('install.sh --dry-run writes nothing to the target or HOME', (t) => {
  const { target, home } = fixture(t);
  const before = snapshot(target);
  const result = runInstall([target, '--dry-run'], { cwd: home, home });
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.deepEqual(snapshot(target), before);
  assert.equal(existsSync(join(target, '.omp')), false);
  assert.deepEqual(readdirSync(home), []);
  assert.match(result.stdout, /dry run/i);
});

test('install.sh rejects a git repository subdirectory and names the repository root', (t) => {
  const { target, home } = fixture(t);
  const subdirectory = join(target, 'sub');
  mkdirSync(subdirectory);
  const result = runInstall([subdirectory], { cwd: home, home });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /repository root/i);
  assert.ok(result.stderr.includes(target), result.stderr);
  assert.equal(existsSync(join(target, '.dfwsc')), false);
  assert.equal(existsSync(join(subdirectory, '.dfwsc')), false);
  assert.deepEqual(readdirSync(home), []);
});

test('install.sh rejects an explicitly empty target argument', (t) => {
  const { target, home } = fixture(t);
  const result = runInstall([''], { cwd: target, home });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /empty/i);
  assert.equal(existsSync(join(target, '.dfwsc')), false);
  assert.deepEqual(readdirSync(home), []);
});

test('install.sh works with CDPATH set and a relative target', (t) => {
  const { root, target, home } = fixture(t);
  const result = runInstall(['repo'], { cwd: root, home }, installScript, { CDPATH: root });
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.equal(existsSync(join(target, '.omp/extensions/dfwsc-safety.js')), true);
  assert.deepEqual(readdirSync(home), []);
});

test('install.sh rejects a target that is not a git repository', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-install-sh-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, 'plain');
  const home = join(root, 'home');
  mkdirSync(target);
  mkdirSync(home);
  const result = runInstall([target], { cwd: home, home });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not a git repository/i);
  assert.deepEqual(readdirSync(target), []);
  assert.deepEqual(readdirSync(home), []);
});

test('install.sh --help prints usage without writing anything', (t) => {
  const { target, home } = fixture(t);
  const before = snapshot(target);
  const result = runInstall(['--help'], { cwd: home, home });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: .*install\.sh \[TARGET_REPO\] \[--dry-run\]/);
  assert.deepEqual(snapshot(target), before);
  assert.deepEqual(readdirSync(home), []);
  assert.equal(existsSync(join(target, '.dfwsc')), false);
});
