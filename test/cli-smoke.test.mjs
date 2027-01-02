import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import test from 'node:test';

const cli = fileURLToPath(new URL('../bin/dfwsc-stack.mjs', import.meta.url));
function run(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  return { ...result, json: (() => { try { return JSON.parse(result.stdout); } catch { return null; } })() };
}
function runAt(target, ...args) {
  return run(...args, '--target', target);
}
function git(target, ...args) {
  return spawnSync('git', args, { cwd: target, encoding: 'utf8' });
}

test('version and capability probes identify the installed CLI', () => {
  const version = run('--version');
  assert.equal(version.status, 0);
  assert.match(version.stdout.trim(), /^0\.5\.0$/);
  const capabilities = run('capabilities');
  assert.equal(capabilities.status, 0);
  assert.deepEqual(capabilities.json.capabilities, ['review-record', 'review-status', 'pr-watch', 'handoff', 'pr-draft']);
});

test('review and watcher bad arguments fail with machine-readable errors', () => {
  const review = run('review-record');
  assert.notEqual(review.status, 0);
  assert.equal(review.json.ok, false);
  const watcher = run('pr-watch', 'bogus', '--repo', 'owner/repo', '--pr', '1');
  assert.notEqual(watcher.status, 0);
  assert.equal(watcher.json.ok, false);
  assert.match(watcher.json.error, /observe, wait, stop, or status/);
  const invalidRepo = run('pr-watch', 'status', '--repo', 'not-a-repo', '--pr', '1');
  assert.notEqual(invalidRepo.status, 0);
  assert.equal(invalidRepo.json.ok, false);
  const resetWait = run('pr-watch', 'wait', '--reset', '--repo', 'owner/repo', '--pr', '1');
  assert.notEqual(resetWait.status, 0);
  assert.match(resetWait.json.error, /only valid with pr-watch observe/);
});

test('handoff usage and argument errors are machine-readable', () => {
  assert.match(run('help').stdout, /dfwsc-stack handoff save --kind plan\|pause --name SLUG --from FILE/);
  const missing = run('handoff');
  assert.equal(missing.status, 1);
  assert.equal(missing.json.ok, false);
  assert.equal(missing.json.command, 'handoff');
  assert.match(missing.json.error, /save, list, or load/);
});

test('pr-draft usage and argument errors are machine-readable', () => {
  assert.match(run('help').stdout, /dfwsc-stack pr-draft <status\|record\|ready\|undo> --repo OWNER\/REPO --pr NUMBER/);
  for (const [args, expected] of [
    [[], /status, record, ready, or undo/],
    [['merge', '--repo', 'owner/repo', '--pr', '1'], /status, record, ready, or undo/],
    [['status', '--repo', 'owner/repo'], /requires --repo and --pr/],
    [['status', '--repo', 'owner/repo', '--pr', '1', '--confirmed'], /Unknown argument: --confirmed/],
    [['record', '--repo', 'owner/repo', '--pr', '1', '--confirmed'], /Unknown argument: --confirmed/],
    [['undo', '--repo', 'owner/repo', '--pr', '1', '--coderabbit', 'off'], /Unknown argument: --coderabbit/],
    [['ready', '--repo', 'owner/repo', '--pr', '1', '--coderabbit', 'yes'], /--coderabbit must be/],
    [['ready', '--repo', 'not-a-repo', '--pr', '1', '--confirmed'], /--repo must be/],
  ]) {
    const result = run('pr-draft', ...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(result.json?.ok, false, result.stdout);
    assert.equal(result.json.command, 'pr-draft');
    assert.match(result.json.error, expected);
  }
});

test('handoff save does not accept the draft on stdin', () => {
  const target = mkdtempSync(`${tmpdir()}/dfwsc-cli-stdin-`);
  try {
    assert.equal(git(target, 'init', '-q').status, 0);
    const input = ['Goal', 'Acceptance criteria', 'Non-goals', 'Decisions', 'Evidence', 'Next safe action'].map((heading) => `## ${heading}\n\nNone\n`).join('\n');
    for (const [from, expected] of [[['--from', '-'], /No draft/], [[], /--from/]]) {
      const result = spawnSync(process.execPath, [cli, 'handoff', 'save', '--kind', 'plan', '--name', 'sample', ...from], { cwd: target, input, encoding: 'utf8' });
      assert.equal(result.status, 1, result.stdout);
      assert.match(JSON.parse(result.stdout).error, expected);
    }
    assert.equal(existsSync(`${target}/.dfwsc/handoffs`), false);
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
});

test('review-status is nonzero without an installed project record', () => {
  const result = run('review-status', '--target', process.cwd(), '--json');
  assert.notEqual(result.status, 0);
  assert.equal(result.json.ok, false);
  assert.equal(result.json.passing, false);
});

test('process lifecycle verifies then records default-mode approval and rejects nonapproval status', () => {
  const target = mkdtempSync(`${tmpdir()}/dfwsc-cli-`);
  try {
    assert.equal(git(target, 'init', '-q').status, 0);
    mkdirSync(`${target}/.dfwsc`);
    writeFileSync(`${target}/.dfwsc/config.json`, JSON.stringify({ schemaVersion: 1, verification: { commands: ['node -e \"\"'] } }));
    assert.equal(git(target, 'add', '.dfwsc/config.json').status, 0);
    assert.equal(git(target, '-c', 'user.name=DFWSC', '-c', 'user.email=dfwsc@example.invalid', 'commit', '-qm', 'fixture').status, 0);
    const verified = runAt(target, 'verify-worktree');
    assert.equal(verified.status, 0, verified.stderr);
    const approved = runAt(target, 'review-record', '--verdict', 'approved');
    assert.equal(approved.status, 0, approved.stderr);
    const passing = runAt(target, 'review-status', '--json');
    assert.equal(passing.status, 0, passing.stderr);
    assert.equal(passing.json.passing, true);
    const rejected = runAt(target, 'review-record', '--verdict', 'rejected', '--reason', 'needs changes');
    assert.equal(rejected.status, 0, rejected.stderr);
    const failing = runAt(target, 'review-status', '--json');
    assert.notEqual(failing.status, 0);
    assert.equal(failing.json.passing, false);
    const blocked = runAt(target, 'review-record', '--verdict', 'blocked', '--reason', 'waiting');
    assert.equal(blocked.status, 0, blocked.stderr);
    const blockedStatus = runAt(target, 'review-status', '--json');
    assert.notEqual(blockedStatus.status, 0);
    writeFileSync(`${target}/.dfwsc/config.json`, JSON.stringify({ schemaVersion: 1, verification: { commands: ['node -e \"1+1\"'] } }));
    const stale = runAt(target, 'review-status', '--json');
    assert.notEqual(stale.status, 0);
    assert.match(stale.json.reason, /stale|record/i);
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
});

test('publication lifecycle records and detects stale approved evidence', () => {
  const target = mkdtempSync(`${tmpdir()}/dfwsc-publication-`);
  try {
    assert.equal(git(target, 'init', '-q').status, 0);
    mkdirSync(`${target}/.dfwsc`);
    writeFileSync(`${target}/.dfwsc/config.json`, JSON.stringify({ schemaVersion: 1, verification: { commands: ['node -e \"\"'] } }));
    assert.equal(git(target, 'add', '.dfwsc/config.json').status, 0);
    assert.equal(git(target, '-c', 'user.name=DFWSC', '-c', 'user.email=dfwsc@example.invalid', 'commit', '-qm', 'fixture').status, 0);
    const verified = runAt(target, 'verify');
    assert.equal(verified.status, 0, verified.stderr);
    const approved = runAt(target, 'review-record', '--mode', 'publication', '--verdict', 'approved');
    assert.equal(approved.status, 0, approved.stderr);
    assert.equal(approved.json.record.verdict, 'approved');
    const passing = runAt(target, 'review-status', '--mode', 'publication', '--json');
    assert.equal(passing.status, 0, passing.stderr);
    assert.equal(passing.json.passing, true);
    writeFileSync(`${target}/source.txt`, 'changed');
    const stale = runAt(target, 'review-status', '--mode', 'publication', '--json');
    assert.notEqual(stale.status, 0);
    assert.match(stale.json.reason, /stale|changed/i);
    const blocked = runAt(target, 'review-record', '--mode', 'publication', '--verdict', 'approved', '--finding', 'MUST-FIX: unsafe');
    assert.notEqual(blocked.status, 0);
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
});
