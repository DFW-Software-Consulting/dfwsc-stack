import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { evaluate } from '../templates/.dfwsc/hooks/lib/core.mjs';
import { loadConfig } from '../templates/.dfwsc/hooks/lib/config.mjs';

const bin = resolve(import.meta.dirname, '..', 'bin', 'dfwsc-stack.mjs');
const stackVersion = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'package.json'), 'utf8')).version;
const passing = { id: 'ok', executable: process.execPath, args: ['-e', ''], timeoutMs: 30000 };

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
const cli = (args, extra = {}) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', ...extra });
const run = (root, ...args) => {
  const result = cli([...args, '--target', root]);
  return { code: result.status, stdout: result.stdout, json: result.stdout.trim().startsWith('{') ? JSON.parse(result.stdout) : null };
};
const status = (root, ...args) => run(root, 'status', ...args);

// A committed repo, installed with the real `init`, whose config is replaced by `config`.
// The config file is excluded from git by default so it can change without dirtying the tree.
function repo(t, { config = { verification: { commands: [passing] } }, install = true, commit = true, trackConfig = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-status-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'DFWSC Stack Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node -e ""' } }));
  if (install) {
    assert.equal(cli(['init', '--target', root]).status, 0);
    if (config !== null) writeFileSync(join(root, '.dfwsc/config.json'), typeof config === 'string' ? config : JSON.stringify(config));
    if (!trackConfig) appendFileSync(join(root, '.git/info/exclude'), '.dfwsc/config.json\n');
  } else if (config !== null) {
    mkdirSync(join(root, '.dfwsc'));
    writeFileSync(join(root, '.dfwsc/config.json'), typeof config === 'string' ? config : JSON.stringify(config));
    appendFileSync(join(root, '.git/info/exclude'), '.dfwsc/config.json\n');
  }
  if (commit) {
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'fixture');
  }
  return root;
}
const verify = (root, ...extra) => assert.equal(run(root, ...extra).json.ok, true);
const stampPath = (root, name) => git(root, 'rev-parse', '--path-format=absolute', '--git-path', name);

test('valid publication record after a real verify', (t) => {
  const root = repo(t);
  verify(root, 'verify');
  const { code, json } = status(root);
  assert.equal(code, 0);
  assert.deepEqual(Object.keys(json), ['ok', 'command', 'schemaVersion', 'stackVersion', 'target', 'head', 'installed', 'configPath', 'gates', 'records', 'recovery']);
  assert.equal(json.recovery.schemaVersion, 1);
  assert.equal(json.ok, true);
  assert.equal(json.command, 'status');
  assert.equal(json.schemaVersion, 1);
  assert.equal(json.stackVersion, stackVersion);
  assert.equal(json.target, root);
  assert.equal(json.head, git(root, 'rev-parse', 'HEAD'));
  assert.equal(json.installed, true);
  assert.equal(json.configPath, join(root, '.dfwsc/config.json'));
  assert.equal(json.records.publication.valid, true);
  assert.equal(json.records.publication.recordVersion, 1);
  assert.match(json.records.publication.reason, /^Verified at /);
  assert.deepEqual(json.records.worktree, { valid: false, recordVersion: null, reason: 'No worktree verification receipt exists.' });
  assert.equal(status(root, '--json').stdout, status(root).stdout);
});

test('target defaults to the current directory and resolves to the git top level', (t) => {
  const root = repo(t);
  mkdirSync(join(root, 'sub'));
  const result = cli(['status'], { cwd: join(root, 'sub') });
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).target, root);
});

test('no record at all', (t) => {
  const { json } = status(repo(t));
  assert.equal(json.records.publication.valid, false);
  assert.equal(json.records.publication.recordVersion, null);
  assert.equal(json.records.publication.reason, 'No verification stamp exists.');
});

test('record for an older commit, a dirty tree and a changed config', (t) => {
  const root = repo(t);
  verify(root, 'verify');
  writeFileSync(join(root, 'later.txt'), 'x');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'later');
  let publication = status(root).json.records.publication;
  assert.deepEqual([publication.valid, publication.recordVersion, publication.reason], [false, 1, 'The current commit has not been verified.']);

  verify(root, 'verify');
  assert.equal(status(root).json.records.publication.valid, true);
  writeFileSync(join(root, 'dirty.txt'), 'x');
  publication = status(root).json.records.publication;
  assert.deepEqual([publication.valid, publication.recordVersion, publication.reason], [false, 1, 'The working tree is not clean.']);
  rmSync(join(root, 'dirty.txt'));

  writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ verification: { commands: [passing] }, safety: { pr: { enabled: false } } }));
  publication = status(root).json.records.publication;
  assert.deepEqual([publication.valid, publication.recordVersion, publication.reason], [false, 1, 'Verification configuration changed after the last check.']);
});

test('record versions: schema 1, schema 2 publication, unsupported and unreadable', (t) => {
  const root = repo(t);
  verify(root, 'verify');
  const path = stampPath(root, 'dfwsc-verification.json');
  const stamp = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(stamp.schemaVersion, 1);
  writeFileSync(path, JSON.stringify({ ...stamp, schemaVersion: 2 }));
  let publication = status(root).json.records.publication;
  assert.deepEqual([publication.valid, publication.recordVersion], [true, 2]);
  writeFileSync(path, JSON.stringify({ ...stamp, schemaVersion: 3 }));
  publication = status(root).json.records.publication;
  assert.deepEqual([publication.valid, publication.recordVersion], [false, null]);
  writeFileSync(path, '{ not json');
  publication = status(root).json.records.publication;
  assert.deepEqual([publication.valid, publication.recordVersion, publication.reason], [false, null, 'The verification stamp is invalid.']);
});

test('worktree receipt is valid with uncommitted changes and goes stale when they change', (t) => {
  const root = repo(t);
  writeFileSync(join(root, 'wip.txt'), 'one');
  verify(root, 'verify-worktree');
  let { records } = status(root).json;
  assert.deepEqual([records.worktree.valid, records.worktree.recordVersion], [true, 2]);
  assert.match(records.worktree.reason, /^Verified at /);
  assert.equal(records.publication.valid, false);
  writeFileSync(join(root, 'wip.txt'), 'two');
  records = status(root).json.records;
  assert.deepEqual([records.worktree.valid, records.worktree.recordVersion], [false, 2]);
});

test('stack not installed', (t) => {
  const bare = status(repo(t, { install: false, config: null }));
  assert.equal(bare.code, 0);
  assert.equal(bare.json.ok, true);
  assert.equal(bare.json.installed, false);
  assert.equal(bare.json.configPath, null);
  assert.deepEqual(bare.json.gates, { verificationBeforePush: false, secrets: false, pr: false, completion: { enabled: false, hosts: null } });
  assert.equal(bare.json.records.publication.valid, false);
  // A config without the installer's manifest is not "installed".
  const loose = status(repo(t, { install: false }));
  assert.equal(loose.json.installed, false);
  assert.ok(loose.json.configPath.endsWith('.dfwsc/config.json'));
});

test('installed requires a manifest owned by dfwsc-stack', (t) => {
  const root = repo(t);
  const manifest = join(root, '.dfwsc/install-manifest.json');
  const original = readFileSync(manifest, 'utf8');
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), owner: 'someone-else' }));
  assert.equal(status(root).json.installed, false);
  writeFileSync(manifest, '{ not json');
  assert.equal(status(root).json.installed, false);
  writeFileSync(manifest, original);
  assert.equal(status(root).json.installed, true);
});

test('gates: on, off and absent mean what the hooks mean', (t) => {
  const gates = (safety) => status(repo(t, { config: { verification: { commands: [passing] }, ...(safety ? { safety } : {}) } })).json.gates;
  const off = { verificationBeforePush: false, secrets: false, pr: false, completion: { enabled: false, hosts: null } };
  assert.deepEqual(gates(undefined), off);
  assert.deepEqual(gates({}), off);
  assert.deepEqual(gates({ requireVerificationBeforePush: false, secrets: { enabled: false }, pr: { enabled: false }, completion: { enabled: false } }), off);
  assert.deepEqual(gates({ requireVerificationBeforePush: true, secrets: { enabled: true }, pr: { enabled: true }, completion: { enabled: true } }), {
    verificationBeforePush: true, secrets: true, pr: true, completion: { enabled: true, hosts: null },
  });
  // Each flag is independent, and a policy object without `enabled` stays off.
  assert.deepEqual(gates({ secrets: { enabled: true } }), { ...off, secrets: true });
  assert.deepEqual(gates({ pr: { enabled: true } }), { ...off, pr: true });
  assert.deepEqual(gates({ requireVerificationBeforePush: true }), { ...off, verificationBeforePush: true });
  assert.deepEqual(gates({ secrets: {}, pr: {}, completion: {} }), off);
  assert.deepEqual(gates({ completion: { enabled: true, hosts: ['claude', 'codex'] } }).completion, { enabled: true, hosts: ['claude', 'codex'] });
  assert.deepEqual(gates({ completion: { hosts: ['codex'] } }).completion, { enabled: false, hosts: ['codex'] });
});

test('malformed config, not a repository and no commits fail with one JSON object', (t) => {
  for (const config of ['{ not json', '[]', JSON.stringify({ verification: { commands: 'nope' } })]) {
    const { code, json } = status(repo(t, { config }));
    assert.equal(code, 1, config);
    assert.equal(json.ok, false);
    assert.equal(json.command, 'status');
    assert.equal(typeof json.error, 'string');
    assert.match(json.error, /config/i);
  }
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-status-nogit-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  let result = status(outside);
  assert.equal(result.code, 1);
  assert.equal(result.json.ok, false);
  assert.match(result.json.error, /git repository/i);
  assert.equal(status(join(outside, 'missing')).code, 1);
  assert.equal(status(join(outside, 'missing')).json.ok, false);

  result = status(repo(t, { commit: false }));
  assert.equal(result.code, 1);
  assert.equal(result.json.ok, false);
  assert.match(result.json.error, /commit/i);

  const bad = cli(['status', '--bogus']);
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).ok, false);
  assert.equal(JSON.parse(cli(['status', '--target']).stdout).ok, false);
});

test('a linked worktree uses the config that exists only in the main worktree', (t) => {
  const root = repo(t, { config: { verification: { commands: [passing] }, safety: { requireVerificationBeforePush: true } } });
  const linked = join(realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-status-linked-'))), 'wt');
  t.after(() => { spawnSync('git', ['worktree', 'remove', '--force', linked], { cwd: root }); rmSync(join(linked, '..'), { recursive: true, force: true }); });
  git(root, 'worktree', 'add', '-q', '-b', 'feat', linked);
  assert.equal(existsSync(join(linked, '.dfwsc/config.json')), false);
  let { code, json } = status(linked);
  assert.equal(code, 0);
  assert.equal(json.target, linked);
  assert.equal(json.installed, true);
  assert.equal(json.configPath, join(root, '.dfwsc/config.json'));
  assert.equal(json.gates.verificationBeforePush, true);
  assert.equal(json.records.publication.valid, false);
  verify(linked, 'verify');
  ({ json } = status(linked));
  assert.equal(json.records.publication.valid, true);
  assert.equal(status(root).json.records.publication.valid, false);
});

function snapshot(directory, out = new Map()) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const stat = lstatSync(path);
    if (entry.isDirectory()) { out.set(path, `dir ${stat.mtimeMs}`); snapshot(path, out); }
    else out.set(path, `${stat.mtimeMs} ${stat.size} ${entry.isSymbolicLink() ? 'link' : readFileSync(path).toString('base64')}`);
  }
  return out;
}

test('read-only: no file, mtime or index change, even when git status would refresh the index', (t) => {
  const root = repo(t);
  verify(root, 'verify');
  writeFileSync(join(root, 'wip.txt'), 'one');
  verify(root, 'verify-worktree');
  // A stat-only change to a tracked file makes `git status` want to rewrite the index.
  const past = new Date(Date.now() - 3600_000);
  utimesSync(join(root, 'package.json'), past, past);
  const before = snapshot(root);
  const result = status(root);
  assert.equal(result.code, 0);
  assert.deepEqual(snapshot(root), before);
  assert.ok(before.has(join(root, '.git/index')));
});

test('read-only: a configured check command is not run', (t) => {
  const writer = { id: 'writer', executable: process.execPath, args: ['-e', "require('node:fs').writeFileSync('ran.txt','x')"], timeoutMs: 30000 };
  const root = repo(t, { config: { verification: { commands: [writer] } } });
  const result = status(root);
  assert.equal(result.code, 0);
  assert.equal(existsSync(join(root, 'ran.txt')), false);
});

test('--json is accepted by status', (t) => {
  assert.equal(status(repo(t), '--json').code, 0);
});

test('other commands still reject --json (must stay the same)', (t) => {
  const root = repo(t);
  for (const command of ['doctor', 'verify', 'preflight']) {
    const result = cli([command, '--json', '--target', root]);
    assert.equal(result.status, 1, command);
    assert.match(result.stderr, /Unknown argument: --json/);
  }
});

test('agreement: records.publication.valid matches the push gate', (t) => {
  const root = repo(t, { config: { verification: { commands: [passing] }, safety: { requireVerificationBeforePush: true } } });
  git(root, 'switch', '-q', '-c', 'feat');
  const pushDenied = () => {
    const config = loadConfig(root, root);
    const decision = evaluate({ kind: 'shell', tool: 'Bash', input: { command: 'git push origin feat' }, cwd: root, directory: root }, { config });
    return decision.decision === 'deny' && decision.gate === 'verification';
  };
  const agree = (label) => {
    const { publication } = status(root).json.records;
    assert.equal(publication.valid, !pushDenied(), `${label}: ${publication.reason}`);
    return publication.valid;
  };
  assert.equal(agree('no stamp'), false);
  verify(root, 'verify');
  assert.equal(agree('verified'), true);
  writeFileSync(join(root, 'dirty.txt'), 'x');
  assert.equal(agree('dirty'), false);
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'next');
  assert.equal(agree('older commit'), false);
  verify(root, 'verify');
  writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ verification: { commands: [passing] }, safety: { requireVerificationBeforePush: true, pr: { enabled: true } } }));
  assert.equal(agree('config changed'), false);
});

// The caller is often a hook, so git variables may already be set. --target alone picks the repository.
const inherited = {
  GIT_DIR: (a) => ({ GIT_DIR: join(a, '.git') }),
  'GIT_DIR + GIT_WORK_TREE': (a) => ({ GIT_DIR: join(a, '.git'), GIT_WORK_TREE: a }),
  GIT_INDEX_FILE: (a) => ({ GIT_INDEX_FILE: join(a, '.git/index') }),
  GIT_COMMON_DIR: (a) => ({ GIT_COMMON_DIR: join(a, '.git') }),
  GIT_OBJECT_DIRECTORY: (a) => ({ GIT_OBJECT_DIRECTORY: join(a, '.git/objects') }),
  GIT_NAMESPACE: () => ({ GIT_NAMESPACE: 'other' }),
  GIT_PREFIX: () => ({ GIT_PREFIX: 'sub/' }),
};
for (const [label, make] of Object.entries(inherited)) {
  test(`inherited ${label} cannot redirect status to another repository`, (t) => {
    const a = repo(t);
    verify(a, 'verify');
    const b = repo(t);
    const headB = git(b, 'rev-parse', 'HEAD');
    const result = cli(['status', '--target', b], { env: { ...process.env, ...make(a) } });
    const json = JSON.parse(result.stdout);
    assert.equal(result.status, 0);
    assert.equal(json.target, b);
    assert.equal(json.head, headB);
    assert.equal(json.records.publication.valid, false);
    assert.equal(json.records.publication.reason, 'No verification stamp exists.');
  });
}

test('inherited git environment is restored after the call', async () => {
  const { statusProject } = await import('../scripts/status.mjs');
  process.env.GIT_DIR = '/nonexistent/for-test';
  process.env.GIT_NAMESPACE = 'keep';
  try {
    statusProject(tmpdir());
    assert.equal(process.env.GIT_DIR, '/nonexistent/for-test');
    assert.equal(process.env.GIT_NAMESPACE, 'keep');
    assert.equal(process.env.GIT_OPTIONAL_LOCKS, undefined);
  } finally {
    delete process.env.GIT_DIR;
    delete process.env.GIT_NAMESPACE;
  }
});

// The flags `status` reports must be the ones that decide whether the real gate runs.
test('gate flags agree with the gates evaluate() actually runs', (t) => {
  const triggers = {
    secrets: (root) => {
      writeFileSync(join(root, '.env'), 'X=1\n');
      return { kind: 'shell', tool: 'Bash', input: { command: 'git add .env && git commit -m x' }, cwd: root, directory: root };
    },
    pr: (root) => ({ kind: 'shell', tool: 'Bash', input: { command: 'gh pr create --title t --body b' }, cwd: root, directory: root }),
  };
  for (const gate of Object.keys(triggers)) {
    for (const enabled of [true, false, undefined]) {
      const safety = enabled === undefined ? {} : { [gate]: { enabled } };
      const root = repo(t, { config: { verification: { commands: [passing] }, safety } });
      git(root, 'switch', '-q', '-c', 'feat');
      const event = triggers[gate](root);
      const decision = evaluate(event, { config: loadConfig(root, root) });
      const reported = status(root).json.gates[gate];
      assert.equal(reported, enabled === true, `${gate} ${enabled}`);
      assert.equal(decision.gate === gate, reported, `${gate} ${enabled}: ${JSON.stringify(decision)}`);
    }
  }
});

test('completion flag and hosts agree with the Stop gate', (t) => {
  for (const [completion, host, fires] of [
    [{ enabled: true }, 'claude', true],
    [{ enabled: true }, 'codex', true],
    [{ enabled: true, hosts: ['claude'] }, 'claude', true],
    [{ enabled: true, hosts: ['claude'] }, 'codex', false],
    [{ enabled: false }, 'claude', false],
    [{}, 'claude', false],
  ]) {
    const root = repo(t, { config: { verification: { commands: [passing] }, safety: { completion } } });
    const config = loadConfig(root, root);
    const base = { kind: 'stop', tool: 'Stop', input: {}, cwd: root, directory: root, host, sessionId: 'status-agreement' };
    evaluate({ ...base, phase: 'session-start' }, { config });
    writeFileSync(join(root, 'changed.txt'), 'x');
    const decision = evaluate({ ...base, phase: 'stop' }, { config });
    const { gates } = status(root).json;
    const reported = gates.completion.enabled && (gates.completion.hosts === null || gates.completion.hosts.includes(host));
    assert.equal(decision.gate === 'completion', reported, JSON.stringify({ completion, host, decision }));
    assert.equal(reported, fires);
  }
});
