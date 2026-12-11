import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, chmodSync, symlinkSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyProject } from '../scripts/install.mjs';
import { runCheck } from '../scripts/check-runner.mjs';
import { evidencePath, receiptStatus } from '../templates/.dfwsc/hooks/lib/evidence.mjs';
import { verificationStatus } from '../templates/.dfwsc/hooks/lib/git.mjs';
import { validateConfig } from '../templates/.dfwsc/hooks/lib/validate-config.mjs';
import { inspectCompletion, snapshotCompletion } from '../templates/.dfwsc/hooks/lib/gates/completion.mjs';
import { loadConfig } from '../templates/.dfwsc/hooks/lib/config.mjs';

const check = code => ({ id: 'unit', executable: process.execPath, args: ['-e', code], timeoutMs: 5000 });
function fixture(t, commands = [check('')]) {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
  };
  git('init'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'test@example.invalid');
  mkdirSync(join(root, '.dfwsc'));
  const path = join(root, '.dfwsc/config.json');
  writeFileSync(path, JSON.stringify({ verification: { commands } }));
  writeFileSync(join(root, 'source'), 'initial');
  git('add', '.'); git('commit', '-m', 'fixture');
  return { root, git, path, config: () => readFileSync(path) };
}
test('dirty receipt is current, invalidated on edit, and never publication evidence', t => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'source'), 'dirty');
  assert.equal(verifyProject(f.root, { worktree: true }).ok, true);
  assert.equal(receiptStatus(f.root, f.config()).ok, true);
  assert.equal(verificationStatus(f.root, f.config()).ok, false);
  writeFileSync(join(f.root, 'source'), 'later');
  assert.equal(receiptStatus(f.root, f.config()).ok, false);
});
for (const [name, code] of [
  ['source', "require('fs').writeFileSync('source','changed')"],
  ['HEAD', "require('child_process').execFileSync('git',['commit','--allow-empty','-m','changed'])"],
  ['config', "require('fs').appendFileSync('.dfwsc/config.json',' ')"],
]) test(`F4: ${name} mutation during checks cannot produce evidence`, t => {
  const f = fixture(t, [check(code)]);
  const result = verifyProject(f.root);
  assert.equal(result.ok, false); assert.match(result.error, /changed during/);
  assert.equal(existsSync(evidencePath(f.root, 'publication')), false);
});
test('failed validation removes old evidence; corrupt and incomplete receipts rejected', t => {
  const f = fixture(t);
  assert.equal(verifyProject(f.root, { worktree: true }).ok, true);
  const path = evidencePath(f.root, 'worktree');
  writeFileSync(path, '{');
  assert.equal(receiptStatus(f.root, f.config()).ok, false);
  writeFileSync(path, '{}');
  assert.equal(receiptStatus(f.root, f.config()).ok, false);
  writeFileSync(f.path, '{"verification":{"commands":[]}}');
  assert.equal(verifyProject(f.root, { worktree: true }).ok, false);
  assert.equal(existsSync(path), false);
});
test('runner: argv, verbose output, nonzero, signal, spawn failure and timeout', t => {
  const f = fixture(t);
  const argv = check('console.log(process.argv[1])'); argv.args.push('$NOT_INTERPOLATED; echo unsafe');
  assert.match(runCheck(f.root, argv).stdout, /\$NOT_INTERPOLATED; echo unsafe/);
  assert.equal(runCheck(f.root, check('process.stdout.write("x".repeat(2000000))')).ok, true);
  assert.equal(runCheck(f.root, check('process.exit(3)')).status, 3);
  assert.equal(runCheck(f.root, check('process.kill(process.pid,"SIGTERM")')).signal, 'SIGTERM');
  assert.match(runCheck(f.root, { ...check(''), executable: 'dfwsc-nonexistent-executable' }).error, /ENOENT/);
  assert.equal(runCheck(f.root, { ...check('setInterval(()=>{},1000)'), timeoutMs: 50 }).timedOut, true);
});
test('structured definition validation rejects bad IDs, argv and timeouts', () => {
  for (const command of [{ ...check(''), id: '' }, { ...check(''), args: [1] }, { ...check(''), timeoutMs: 0 }]) {
    assert.equal(validateConfig({ verification: { commands: [command] } }).valid, false);
  }
});
test('linked worktrees have isolated receipts and reject copied foreign evidence', t => {
  const f = fixture(t), parent = mkdtempSync(join(tmpdir(), 'dfwsc-linked-evidence-')), linked = join(parent, 'linked');
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  f.git('worktree', 'add', '-b', 'linked', linked);
  assert.equal(verifyProject(f.root, { worktree: true }).ok, true);
  assert.equal(receiptStatus(f.root, f.config()).ok, true);
  assert.equal(verifyProject(linked, { worktree: true }).ok, true);
  const copy = readFileSync(evidencePath(linked, 'worktree'));
  writeFileSync(evidencePath(f.root, 'worktree'), copy);
  const status = receiptStatus(f.root, f.config());
  assert.equal(status.ok, false);
  assert.match(status.reason, /another worktree/);
});
test('completion accepts dirty receipt, later edit blocks without demanding a commit', t => {
  const f = fixture(t), event = { cwd: f.root, sessionId: 'receipt-session', phase: 'stop' };
  snapshotCompletion(event);
  writeFileSync(join(f.root, 'source'), 'dirty');
  assert.equal(verifyProject(f.root, { worktree: true }).ok, true);
  assert.equal(inspectCompletion(event, { content: f.config() }), null);
  writeFileSync(join(f.root, 'source'), 'later');
  assert.match(inspectCompletion(event, { content: f.config() }), /verify-worktree/);
});
test('index, mode and config changes invalidate a working receipt', t => {
  const f = fixture(t);
  const verify = () => assert.equal(verifyProject(f.root, { worktree: true }).ok, true);
  verify();
  chmodSync(join(f.root, 'source'), 0o755);
  assert.equal(receiptStatus(f.root, f.config()).ok, false);
  verify();
  f.git('add', 'source');
  assert.equal(receiptStatus(f.root, f.config()).ok, false);
  verify();
  writeFileSync(f.path, f.config().toString() + '\n');
  assert.equal(receiptStatus(f.root, f.config()).ok, false);
});
test('ignored inputs are excluded unless declared; declared absence fails', t => {
  const f = fixture(t);
  writeFileSync(join(f.root, '.gitignore'), 'ignored-input\n');
  writeFileSync(join(f.root, 'ignored-input'), 'fixture value');
  assert.equal(verifyProject(f.root, { worktree: true }).ok, true);
  writeFileSync(join(f.root, 'ignored-input'), 'changed');
  assert.equal(receiptStatus(f.root, f.config()).ok, true);
  const config = JSON.parse(f.config()); config.verification.inputs = ['ignored-input'];
  writeFileSync(f.path, JSON.stringify(config));
  assert.equal(verifyProject(f.root, { worktree: true }).ok, true);
  writeFileSync(join(f.root, 'ignored-input'), 'changed again');
  assert.equal(receiptStatus(f.root, f.config()).ok, false);
  rmSync(join(f.root, 'ignored-input'));
  assert.equal(verifyProject(f.root, { worktree: true }).ok, false);
});
test('symlink targets are covered; symlinked input parents, submodules and large files reject evidence', t => {
  const f = fixture(t);
  symlinkSync('source', join(f.root, 'source-link'));
  assert.equal(verifyProject(f.root, { worktree: true }).ok, true);
  rmSync(join(f.root, 'source-link'));
  symlinkSync('other-source', join(f.root, 'source-link'));
  assert.equal(receiptStatus(f.root, f.config()).ok, false);
  symlinkSync('.', join(f.root, 'linked-parent'));
  const config = JSON.parse(f.config()); config.verification.inputs = ['source-link'];
  writeFileSync(f.path, JSON.stringify(config));
  assert.match(verifyProject(f.root, { worktree: true }).error, /cannot be a symlink/);
  config.verification.inputs = ['linked-parent/source'];
  writeFileSync(f.path, JSON.stringify(config));
  assert.match(verifyProject(f.root, { worktree: true }).error, /Symlinked/);
  config.verification.inputs = []; writeFileSync(f.path, JSON.stringify(config));
  f.git('update-index', '--add', '--cacheinfo', `160000,${f.git('rev-parse', 'HEAD')},submodule`);
  assert.match(verifyProject(f.root, { worktree: true }).error, /submodules/);
  f.git('update-index', '--force-remove', 'submodule');
  writeFileSync(join(f.root, 'large'), ''); truncateSync(join(f.root, 'large'), 32 * 1024 * 1024 + 1);
  assert.match(verifyProject(f.root, { worktree: true }).error, /size limit/);
});
test('receipt lacking corresponding successful command results is rejected', t => {
  const f = fixture(t);
  verifyProject(f.root, { worktree: true });
  const path = evidencePath(f.root, 'worktree'), receipt = JSON.parse(readFileSync(path));
  receipt.checks = [{ ok: true }];
  writeFileSync(path, JSON.stringify(receipt));
  assert.equal(receiptStatus(f.root, f.config()).ok, false);
  receipt.schemaVersion = 3;
  writeFileSync(path, JSON.stringify(receipt));
  assert.equal(receiptStatus(f.root, f.config()).ok, false);
});
test('BOM config has consistent CLI and hook loading semantics', t => {
  const f = fixture(t);
  writeFileSync(f.path, '\uFEFF' + f.config().toString());
  assert.notEqual(loadConfig(f.root, f.root).malformed, true);
  assert.equal(verifyProject(f.root, { worktree: true }).ok, true);
  assert.equal(receiptStatus(f.root, f.config()).ok, true);
});
