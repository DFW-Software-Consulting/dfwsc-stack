import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { acquireInstallerLock, applyTransaction, rollbackProject } from '../scripts/recovery.mjs';
import { installProject, uninstallProject } from '../scripts/install.mjs';
import { activationStatus, recordObservation } from '../scripts/activation.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-recovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const r = spawnSync('git', ['init'], { cwd: root }); assert.equal(r.status, 0);
  return root;
}
const journal = root => {
  const dir = join(root, '.git/dfwsc-installer');
  const name = readdirSync(dir).find(n => n.endsWith('.json'));
  return { path: join(dir, name), id: name.slice(0, -5) };
};
test('installer lock excludes a concurrent installer process; dry runs write nothing', t => {
  const root = fixture(t), lock = acquireInstallerLock(root);
  try {
    const result = spawnSync(process.execPath, [resolve('bin/dfwsc-stack.mjs'), 'init', '--target', root], { encoding: 'utf8' });
    assert.equal(result.status, 1); assert.match(result.stdout, /Installer locked/);
    assert.equal(installProject(root, { dryRun: true }).ok, true);
    assert.equal(existsSync(join(root, '.dfwsc')), false);
  } finally { lock.release(); }
  assert.equal(installProject(root).ok, true);
});
test('injected write failure restores originals and retains recovery journal', t => {
  const root = fixture(t), lock = acquireInstallerLock(root);
  try {
    mkdirSync(join(root, '.dfwsc'));
    writeFileSync(join(root, '.dfwsc/config.json'), 'original');
    assert.throws(() => applyTransaction(root, [
      { path: '.dfwsc/config.json', content: Buffer.from('new') },
      { path: '.dfwsc/install-manifest.json', content: Buffer.from('{}') },
    ], { failAfter: 1 }), /Rolled back/);
    assert.equal(readFileSync(join(root, '.dfwsc/config.json'), 'utf8'), 'original');
    assert.equal(JSON.parse(readFileSync(journal(root).path)).status, 'rolled-back');
  } finally { lock.release(); }
});
test('rollback preserves unrelated host bytes, rejects later managed edits and unsafe paths', t => {
  const root = fixture(t), lock = acquireInstallerLock(root);
  mkdirSync(join(root, '.claude'));
  const path = join(root, '.claude/settings.json');
  writeFileSync(path, '{"user":1}');
  applyTransaction(root, [{ path: '.claude/settings.json', content: Buffer.from('{"user":1,"hooks":{}}') }]);
  lock.release();
  writeFileSync(path, '{"user":2,"hooks":{}}');
  assert.equal(rollbackProject(root, journal(root).id).ok, true);
  assert.equal(readFileSync(path, 'utf8'), '{"user":2}');
  const root2 = fixture(t);
  assert.equal(installProject(root2).ok, true);
  const j = journal(root2), value = JSON.parse(readFileSync(j.path));
  writeFileSync(join(root2, value.entries[0].path), 'later user edit');
  assert.equal(rollbackProject(root2, j.id).ok, false);
  assert.equal(readFileSync(join(root2, value.entries[0].path), 'utf8'), 'later user edit');
  value.entries[0].path = '../escape';
  writeFileSync(j.path, JSON.stringify(value));
  assert.equal(rollbackProject(root2, j.id).ok, false);
  assert.equal(rollbackProject(root2, '../escape').ok, false);
});
test('unsafe manifest ownership cannot uninstall project files', t => {
  const root = fixture(t);
  assert.equal(installProject(root).ok, true);
  const path = join(root, '.dfwsc/install-manifest.json'), manifest = JSON.parse(readFileSync(path));
  manifest.files['project-source.js'] = 'a'.repeat(64);
  writeFileSync(path, JSON.stringify(manifest));
  assert.equal(uninstallProject(root).ok, false);
});
test('pending interrupted journal can recover; conflicting pending state remains available', t => {
  const root = fixture(t), lock = acquireInstallerLock(root);
  applyTransaction(root, [{ path: '.dfwsc/config.json', content: Buffer.from('installed') }]);
  lock.release();
  const j = journal(root), value = JSON.parse(readFileSync(j.path));
  value.status = 'pending'; value.entries[0].state = 'pending';
  writeFileSync(j.path, JSON.stringify(value));
  writeFileSync(join(root, '.dfwsc/config.json'), 'user edit after interruption');
  assert.equal(rollbackProject(root, j.id).ok, false);
  assert.equal(JSON.parse(readFileSync(j.path)).status, 'pending');
  writeFileSync(join(root, '.dfwsc/config.json'), 'installed');
  assert.equal(rollbackProject(root, j.id).ok, true);
  assert.equal(existsSync(join(root, '.dfwsc/config.json')), false);
});
test('rollback cannot redirect a changed tiny span into another user JSON field', t => {
  const root = fixture(t), lock = acquireInstallerLock(root);
  mkdirSync(join(root, '.claude'));
  const path = join(root, '.claude/settings.json');
  writeFileSync(path, '{"a":1}');
  applyTransaction(root, [{ path: '.claude/settings.json', content: Buffer.from('{"a":2}') }]);
  lock.release();
  writeFileSync(path, '{"a":3,"b":2}');
  assert.equal(rollbackProject(root, journal(root).id).ok, false);
  assert.equal(readFileSync(path, 'utf8'), '{"a":3,"b":2}');
});
test('replaying rolled-back journal cannot undo a later identical reinstall', t => {
  const root = fixture(t), lock = acquireInstallerLock(root);
  applyTransaction(root, [{ path: '.dfwsc/config.json', content: Buffer.from('installed') }]);
  lock.release();
  const id = journal(root).id;
  assert.equal(rollbackProject(root, id).ok, true);
  writeFileSync(join(root, '.dfwsc/config.json'), 'installed');
  assert.equal(rollbackProject(root, id).ok, true);
  assert.equal(readFileSync(join(root, '.dfwsc/config.json'), 'utf8'), 'installed');
});
test('rollback refuses later permission changes even with matching content', t => {
  const root = fixture(t), lock = acquireInstallerLock(root);
  applyTransaction(root, [{ path: '.dfwsc/config.json', content: Buffer.from('installed') }]);
  lock.release();
  const path = join(root, '.dfwsc/config.json');
  chmodSync(path, 0o400);
  assert.equal(rollbackProject(root, journal(root).id).ok, false);
  assert.equal(readFileSync(path, 'utf8'), 'installed');
});
test('rollback records observed output modes instead of predicting filesystem permissions', t => {
  const root = fixture(t), lock = acquireInstallerLock(root);
  try {
    applyTransaction(root, [{ path: '.dfwsc/config.json', content: Buffer.from('installed') }], {
      writeEntry(path, bytes) {
        const intent = JSON.parse(readFileSync(journal(root).path));
        assert.equal(intent.entries[0].afterMode, undefined);
        mkdirSync(join(root, '.dfwsc'));
        writeFileSync(path, bytes);
        // Simulate writable Windows/default-ACL output on the Linux fixture.
        chmodSync(path, 0o666);
      },
    });
  } finally { lock.release(); }
  const path = join(root, '.dfwsc/config.json'), j = journal(root);
  assert.equal(JSON.parse(readFileSync(j.path)).entries[0].afterMode, lstatSync(path).mode & 0o777);
  assert.equal(lstatSync(path).mode & 0o777, 0o666);
  assert.equal(rollbackProject(root, j.id).ok, true);
  assert.equal(existsSync(path), false);
});
test('interrupted creation without an observed mode recovers by content hash', t => {
  const root = fixture(t), lock = acquireInstallerLock(root);
  applyTransaction(root, [{ path: '.dfwsc/config.json', content: Buffer.from('installed') }]);
  lock.release();
  const path = join(root, '.dfwsc/config.json'), j = journal(root);
  const value = JSON.parse(readFileSync(j.path));
  value.status = 'pending';
  value.entries[0].state = 'pending';
  delete value.entries[0].afterMode;
  writeFileSync(j.path, JSON.stringify(value));
  chmodSync(path, 0o666);
  assert.equal(rollbackProject(root, j.id).ok, true);
  assert.equal(existsSync(path), false);
});
test('activation: simulations, session/surface mismatch and changed bytes never certify current live activation', t => {
  const root = fixture(t);
  installProject(root);
  const observation = { host: 'claude', session: 'test-session', surface: 'cli', source: 'simulation', capabilities: { gate: { status: 'observed', evidence: 'fixture-only' } } };
  recordObservation(root, observation);
  assert.equal(activationStatus(root, 'claude').status, 'simulated');
  recordObservation(root, { ...observation, source: 'live-session-report' });
  assert.equal(activationStatus(root, 'claude').status, 'unverified');
  assert.equal(activationStatus(root, 'claude', { session: 'old-session', surface: 'cli' }).status, 'unverified');
  assert.equal(activationStatus(root, 'claude', { session: 'test-session', surface: 'cli' }).status, 'observed');
  writeFileSync(join(root, '.dfwsc/config.json'), '{}');
  assert.equal(activationStatus(root, 'claude', { session: 'test-session', surface: 'cli' }).status, 'stale');
  assert.throws(() => recordObservation(root, { host: 'claude' }), /Invalid/);
});
test('linked activation becomes stale when fallback main config changes', t => {
  const root = fixture(t);
  installProject(root);
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: root }).status, 0);
  git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'test@example.invalid');
  writeFileSync(join(root, '.gitignore'), '.dfwsc/\n');
  git('add', '.'); git('commit', '-m', 'fixture');
  const linked = join(root, 'linked');
  git('worktree', 'add', '-b', 'linked', linked);
  recordObservation(linked, { host: 'codex', session: 'fixture', surface: 'cli', source: 'simulation', capabilities: {} });
  writeFileSync(join(root, '.dfwsc/config.json'), '{}');
  assert.equal(activationStatus(linked, 'codex').status, 'stale');
});
