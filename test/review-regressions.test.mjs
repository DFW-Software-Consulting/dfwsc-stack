import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installProject, uninstallProject, verifyProject } from '../scripts/install.mjs';
import { acquireInstallerLock, applyTransaction } from '../scripts/recovery.mjs';
import { preflightProject } from '../scripts/preflight.mjs';
import { validateConfig } from '../templates/.dfwsc/hooks/lib/validate-config.mjs';
import { loadConfig } from '../templates/.dfwsc/hooks/lib/config.mjs';
import { evaluate } from '../templates/.dfwsc/hooks/lib/core.mjs';
import { inspectSharedDatabase } from '../templates/.dfwsc/hooks/lib/gates/shared-db.mjs';
import { evidencePath, receiptStatus } from '../templates/.dfwsc/hooks/lib/evidence.mjs';
import { verificationStatus, worktreeIdentity } from '../templates/.dfwsc/hooks/lib/git.mjs';

test('detached HEAD retains worktree identity without impersonating a branch', t => {
  const { root } = fixture(t);
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  spawnSync('git', ['checkout', '--detach', '-q', 'HEAD'], { cwd: root });
  const identity = worktreeIdentity(root);
  assert.equal(identity.branch, null);
  assert.equal(identity.head, head);
  assert.notEqual(identity.branch, 'main');
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-review-regression-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'test@example.invalid');
  mkdirSync(join(root, '.dfwsc'));
  const path = join(root, '.dfwsc/config.json');
  writeFileSync(path, JSON.stringify({ verification: { commands: [{ id: 'unit', executable: process.execPath, args: ['-e', ''], timeoutMs: 5000 }] } }));
  writeFileSync(join(root, 'source'), 'fixture\n');
  git('add', '.'); git('commit', '-m', 'fixture');
  return { root, git, path, config: () => readFileSync(path) };
}

test('SQL rejects ambiguous dialect token boundaries', () => {
  for (const query of [String.raw`SELECT E'\''; DELETE FROM users; --'`, "/* /* */ ' */ DELETE FROM users; --'", 'SELECT 1--1; DELETE FROM users']) {
    assert.notEqual(inspectSharedDatabase('execute_sql', { query }), null, query);
  }
});

test('publication verification preserves support for large clean tracked files', t => {
  const f = fixture(t), path = join(f.root, 'large');
  writeFileSync(path, ''); truncateSync(path, 33 * 1024 * 1024);
  f.git('add', '.'); f.git('commit', '-m', 'large fixture');
  assert.equal(verifyProject(f.root).ok, true);
  assert.equal(verificationStatus(f.root, f.config()).ok, true);
  writeFileSync(join(f.root, 'source'), 'dirty');
  assert.equal(verificationStatus(f.root, f.config()).ok, false);
});

test('publication stamps retain the baseline reader contract and strict new-reader checks', t => {
  const f = fixture(t);
  assert.equal(verifyProject(f.root).ok, true);
  const path = evidencePath(f.root, 'publication');
  const stamp = JSON.parse(readFileSync(path, 'utf8'));
  // These are the baseline v0.2.0 reader's compatibility requirements.
  assert.equal(stamp.schemaVersion, 1);
  assert.equal(stamp.head, f.git('rev-parse', 'HEAD'));
  assert.equal(stamp.configHash, createHash('sha256').update(f.config()).digest('hex'));
  assert.equal(stamp.mode, 'publication');
  assert.equal(verificationStatus(f.root, f.config()).ok, true);
  assert.equal(receiptStatus(f.root, f.config(), 'publication').ok, true);
  writeFileSync(path, JSON.stringify({ ...stamp, sourceHash: 'stale' }));
  assert.equal(verificationStatus(f.root, f.config()).ok, false);
  writeFileSync(path, JSON.stringify({ ...stamp, checks: [] }));
  assert.equal(verificationStatus(f.root, f.config()).ok, false);
  writeFileSync(path, JSON.stringify({ ...stamp, mode: 'worktree' }));
  assert.equal(verificationStatus(f.root, f.config()).ok, false);
  // Previously produced schema-2 publication receipts remain strictly readable.
  writeFileSync(path, JSON.stringify({ ...stamp, schemaVersion: 2 }));
  assert.equal(verificationStatus(f.root, f.config()).ok, true);
});

test('publication verification supports clean gitlinks but rejects dirty submodules', t => {
  const f = fixture(t), sub = fixture(t);
  f.git('-c', 'protocol.file.allow=always', 'submodule', 'add', sub.root, 'module');
  f.git('add', '.'); f.git('commit', '-m', 'submodule fixture');
  assert.equal(verifyProject(f.root).ok, true);
  writeFileSync(join(f.root, 'module/source'), 'dirty');
  assert.equal(verificationStatus(f.root, f.config()).ok, false);
});

test('autodetection retains independent npm checks beside a Make build', t => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', lint: 'node lint.mjs' } }));
  writeFileSync(join(f.root, 'Makefile'), 'build:\n\t@echo build\n');
  rmSync(f.path);
  assert.equal(installProject(f.root).ok, true);
  assert.deepEqual(JSON.parse(f.config()).verification.commands, ['npm run lint', 'npm run test', 'make build']);
});

test('autodetection cannot assume an opaque check script includes tests', t => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', check: 'node scripts/check-distribution.mjs' } }));
  rmSync(f.path);
  installProject(f.root);
  assert.deepEqual(JSON.parse(f.config()).verification.commands, ['npm run test', 'npm run check']);
});

test('autodetection collapses literal npm and Make check dependencies only', t => {
  for (const make of [false, true]) {
    const f = fixture(t);
    writeFileSync(join(f.root, 'package.json'), JSON.stringify({ scripts: { lint: 'node lint.mjs', test: 'node --test', check: 'npm run lint && npm test' } }));
    if (make) writeFileSync(join(f.root, 'Makefile'), 'check: lint test\nlint:\n\t@echo lint\ntest:\n\t@echo test\n');
    rmSync(f.path);
    installProject(f.root);
    assert.deepEqual(JSON.parse(f.config()).verification.commands, [make ? 'make check' : 'npm run check']);
  }
});

test('SQL permits simple read predicates and known read-only aggregates', () => {
  for (const query of ['SELECT * FROM t WHERE id IN (1,2)', 'SELECT * FROM t WHERE a=1 AND (b=2 OR c=3)', 'SELECT count(*) FROM t']) {
    assert.equal(inspectSharedDatabase('execute_sql', { query }), null, query);
  }
});

test('working receipts tolerate Git-reported opaque nested repositories', t => {
  const f = fixture(t);
  const result = spawnSync('git', ['init', join(f.root, 'nested')], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  writeFileSync(join(f.root, 'nested/inner'), 'independent project');
  assert.equal(verifyProject(f.root, { worktree: true }).ok, true);
  assert.equal(receiptStatus(f.root, f.config()).ok, true);
});

test('null verification is diagnosed without dropping enabled tool policies', t => {
  const f = fixture(t);
  const value = { verification: null, safety: { sharedDatabase: { enabled: true } } };
  const validation = validateConfig(value);
  assert.equal(validation.valid, false);
  assert.ok(validation.errors.some(error => error.startsWith('verification:')));
  writeFileSync(f.path, JSON.stringify(value));
  const config = loadConfig(f.root, f.root);
  assert.equal(config.malformed, true);
  assert.equal(evaluate({ kind: 'tool', tool: 'execute_sql', input: { query: 'DELETE FROM users' }, cwd: f.root, directory: f.root }, { config }).decision, 'deny');
});

test('receipts retain check status but not captured test output', t => {
  const f = fixture(t), marker = 'fixture-output-not-for-receipts';
  const config = JSON.parse(f.config());
  config.verification.commands[0].args[1] = `console.log(Buffer.from('${Buffer.from(marker).toString('base64')}','base64').toString())`;
  writeFileSync(f.path, JSON.stringify(config));
  const result = verifyProject(f.root, { worktree: true });
  assert.equal(result.ok, true);
  assert.ok(result.checks[0].stdout.includes(marker));
  assert.equal(readFileSync(evidencePath(f.root, 'worktree'), 'utf8').includes(marker), false);
});

test('retention cleanup failure does not roll back a completed operation', t => {
  const f = fixture(t), lock = acquireInstallerLock(f.root);
  try {
    for (let i = 0; i < 10; i++) applyTransaction(f.root, [{ path: `.dfwsc/hooks/fixture-${i}.mjs`, content: Buffer.from('fixture') }]);
    const result = applyTransaction(f.root, [{ path: '.dfwsc/hooks/final.mjs', content: Buffer.from('fixture') }], {
      removeJournal() { throw new Error('Injected retention failure'); },
    });
    assert.ok(result.warnings.some(warning => warning.includes('retention')));
    assert.equal(existsSync(join(f.root, '.dfwsc/hooks/final.mjs')), true);
  } finally { lock.release(); }
});

test('preflight from a subdirectory inventories full paths repository-wide', t => {
  const f = fixture(t), base = f.git('rev-parse', 'HEAD');
  const longName = `${'directory-'.repeat(20)}/${'filename-'.repeat(20)}`;
  mkdirSync(join(f.root, longName.split('/')[0]));
  writeFileSync(join(f.root, longName), 'initial');
  f.git('add', '.'); f.git('commit', '-m', 'long path');
  writeFileSync(join(f.root, longName), 'changed');
  writeFileSync(join(f.root, 'outer-untracked'), 'fixture');
  mkdirSync(join(f.root, 'child'));
  const result = preflightProject(join(f.root, 'child'), { base });
  assert.equal(result.ok, true);
  assert.ok(result.untracked.includes('outer-untracked'));
  assert.ok(result.uncommitted.includes(longName));
});

test('real legacy v0.1 manifest paths remain accepted by update and uninstall', t => {
  const f = fixture(t);
  const manifest = readFileSync(new URL('./fixtures/legacy-manifest-v0.1.0.json', import.meta.url));
  writeFileSync(join(f.root, '.dfwsc/install-manifest.json'), manifest);
  assert.equal(installProject(f.root, { dryRun: true }).ok, true);
  assert.equal(uninstallProject(f.root, { dryRun: true }).ok, true);
  assert.deepEqual(readFileSync(join(f.root, '.dfwsc/install-manifest.json')), manifest);
});

for (const [name, query] of [
  ['bracket token', "SELECT ARRAY[']']; DELETE FROM users; -- '"],
  ['overlapping nested comment', "SELECT 1 /*/*/ ' */ */; DELETE FROM users; -- '"],
  ['lone carriage return', "SELECT 1 -- \r'\n; DELETE FROM users; -- '"],
  ['MariaDB executable comment', 'SELECT 1 /*M! ; DELETE FROM users */'],
]) test(`second review: SQL rejects ${name}`, () => {
  assert.notEqual(inspectSharedDatabase('execute_sql', { query }), null, query);
});

test('second review: a Make check recipe cannot stand in for literal prerequisites', t => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'Makefile'), 'check:\n\techo skipping test\ntest:\n\t./run-integration-tests\n');
  rmSync(f.path);
  installProject(f.root);
  assert.deepEqual(JSON.parse(f.config()).verification.commands, ['make check', 'make test']);
});

test('second review: publication respects explicitly configured submodule exclusions', t => {
  const f = fixture(t), sub = fixture(t);
  f.git('-c', 'protocol.file.allow=always', 'submodule', 'add', sub.root, 'module');
  f.git('add', '.'); f.git('commit', '-m', 'submodule fixture');
  f.git('config', 'submodule.module.ignore', 'dirty');
  writeFileSync(join(f.root, 'module/source'), 'excluded working-tree state');
  assert.equal(verifyProject(f.root).ok, true);
  assert.equal(verificationStatus(f.root, f.config()).ok, true);
  f.git('config', '--unset', 'submodule.module.ignore');
  assert.equal(verificationStatus(f.root, f.config()).ok, false);
});
