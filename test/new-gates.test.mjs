// Tests for the opt-in secrets, pr and completion gates, using temp git repos.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { evaluate } from '../templates/.dfwsc/hooks/lib/core.mjs';
import { loadConfig } from '../templates/.dfwsc/hooks/lib/config.mjs';
import { secretText } from '../templates/.dfwsc/hooks/lib/gates/secrets.mjs';
import { inspectPublicText } from '../templates/.dfwsc/hooks/lib/gates/public-text.mjs';

function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

const ON = { secrets: { enabled: true }, pr: { enabled: true }, completion: { enabled: true } };

// Temp git repo on branch "main" with a committed config.
function repo(safety = ON) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-newgates-')));
  const config = JSON.stringify({ schemaVersion: 1, safety });
  mkdirSync(join(root, '.dfwsc'));
  writeFileSync(join(root, '.dfwsc/config.json'), config);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Gate Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'fixture');
  return { root, config };
}

const rm = (...dirs) => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); };
const run = (root, command) => evaluate(
  { kind: 'shell', tool: 'shell', input: { command }, cwd: root, directory: root },
  { config: loadConfig(root) },
);
const reasonOf = (r) => `${r.gate}: ${r.reason}`;

// Fake secrets are assembled at runtime so this file holds no literal secret.
const AWS = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
const GH = ['ghp', '_', 'a'.repeat(36)].join('');
const STRIPE = ['sk', '_live_', 'b'.repeat(24)].join('');
const PEM = ['-----BEGIN RSA PRIVATE', ' KEY-----'].join('');

// ---------------------------------------------------------------- secrets
test('secrets: denies staged secret-looking file names', () => {
  const { root } = repo();
  try {
    for (const name of ['.env', '.env.production', 'server.pem', 'tls.key', 'id_rsa', 'credentials.json', 'a.p12', 'b.pfx']) {
      writeFileSync(join(root, name), 'x\n');
      git(root, 'add', '-f', name);
      const r = run(root, 'git commit -m "add"');
      assert.equal(r.decision, 'deny', name);
      assert.equal(r.gate, 'secrets', name);
      git(root, 'rm', '-q', '--cached', '-f', name);
    }
  } finally { rm(root); }
});

test('secrets: allows .env.example and clean staged files', () => {
  const { root } = repo();
  try {
    writeFileSync(join(root, '.env.example'), 'KEY=\n');
    writeFileSync(join(root, '.env.sample'), 'KEY=\n');
    writeFileSync(join(root, 'a.js'), 'export const a = 1\n');
    git(root, 'add', '.');
    assert.equal(run(root, 'git commit -m "add"').decision, 'allow');
  } finally { rm(root); }
});

test('secrets: denies secret patterns in staged added lines', () => {
  const lines = [
    `const k = "${AWS}"`,
    PEM,
    `x = '${STRIPE}'`,
    `t = "${GH}"`,
    `api_key = "abcdefghijklmnop1234"`,
    ['xox', 'b-1234567890-abcdefghij'].join(''),
  ];
  for (const line of lines) {
    const { root } = repo();
    try {
      writeFileSync(join(root, 'src.js'), `${line}\n`);
      git(root, 'add', 'src.js');
      const r = run(root, 'git commit -m "add"');
      assert.equal(r.decision, 'deny', line);
      assert.equal(r.gate, 'secrets');
      assert.ok(!r.reason.includes(line), 'reason must not echo the secret');
    } finally { rm(root); }
  }
});

test('secrets: denies conflict markers in staged source lines', () => {
  const { root } = repo();
  try {
    writeFileSync(join(root, 'a.js'), `a\n${'<'.repeat(7)} HEAD\nb\n${'>'.repeat(7)} other\n`);
    git(root, 'add', 'a.js');
    const r = run(root, 'git commit -m "merge"');
    assert.equal(r.decision, 'deny');
    assert.match(r.reason, /conflict/i);
  } finally { rm(root); }
});

test('secrets: denies secret patterns in -m and -F message text', () => {
  const { root } = repo();
  try {
    writeFileSync(join(root, 'a.js'), 'ok\n');
    git(root, 'add', 'a.js');
    assert.equal(run(root, `git commit -m "token ${GH}"`).decision, 'deny');
    writeFileSync(join(root, 'msg.txt'), `leaked ${AWS}\n`);
    assert.equal(run(root, 'git commit -F msg.txt').decision, 'deny');
    assert.equal(run(root, 'git commit -m "fine message"').decision, 'allow');
  } finally { rm(root); }
});

test('secrets: scans JSON, YAML and env credential assignments without exposing values', () => {
  for (const line of [
    `{"api_key":"${'q'.repeat(20)}"}`,
    `token: ${'r'.repeat(20)}`,
    `PASSWORD=${'s'.repeat(20)}`,
    `GITHUB_TOKEN=${'t'.repeat(20)}`,
    `DB_PASSWORD=${'u'.repeat(20)}`,
    `export TOKEN=${'v'.repeat(20)}`,
    `db_password = ${'w'.repeat(20)}`,
    `SECRET_KEY=${'y'.repeat(20)}`,
  ]) {
    const { root } = repo();
    try {
      writeFileSync(join(root, 'config.txt'), `${line}\n`);
      git(root, 'add', 'config.txt');
      const r = run(root, 'git commit -m config');
      assert.equal(r.gate, 'secrets', line);
      assert.ok(!r.reason.includes(line), 'diagnostic must not echo content');
    } finally { rm(root); }
  }
});

test('secrets: catches common multi-part credential names but ignores placeholders, references, comments and expressions', () => {
  for (const line of [
    `MYSQL_ROOT_PASSWORD=${'a'.repeat(20)}`,
    `STRIPE_WEBHOOK_SECRET: ${'b'.repeat(20)}`,
    `AWS_SECRET_ACCESS_KEY=${'c'.repeat(20)}`,
    `SUPABASE_SERVICE_ROLE_KEY=${'d'.repeat(20)}`,
    `NEXT_AUTH_SECRET=${'e'.repeat(20)}`,
  ]) assert.equal(secretText(line), 'a hard-coded credential', line)
  for (const line of [
    'MYSQL_ROOT_PASSWORD=replace-with-your-secret',
    'STRIPE_WEBHOOK_SECRET=${STRIPE_WEBHOOK_SECRET}',
    '# AWS_SECRET_ACCESS_KEY=literal-but-commented',
    'NEXT_AUTH_SECRET: https://example.invalid/secret-value',
    'SUPABASE_SERVICE_ROLE_KEY: makeSecret(value)',
  ]) assert.equal(secretText(line), null, line)
  // The base gate denied any quoted literal, so a quoted value stays a credential in code too.
  assert.equal(secretText('const MYSQL_ROOT_PASSWORD = "not-an-env-assignment";'), 'a hard-coded credential')
});

test('public text: credential assignments in -m/--body/--title values are denied, prose and references stay allowed', () => {
  const literal = 'Zk39dh38dh38dh38dhq'
  for (const command of [
    `gh pr comment 1 --body "password: ${literal}"`,
    `gh pr comment 1 --body "token: ${literal}"`,
    `gh pr create --title "password: ${literal}" --body ok`,
    `gh pr create --body="password: ${literal}"`,
    `git commit -m "password: ${literal}"`,
    `git commit -am "token: ${literal}"`,
    `git commit --message "password: ${literal}"`,
    `git commit -m "DB_PASSWORD=${literal}"`,
    `git commit -m "API_KEY=${literal}"`,
  ]) assert.equal(inspectPublicText(command, {}), 'credential', command)
  for (const command of [
    'gh pr comment 1 --body "Token: refresh handled in middleware"',
    'gh pr comment 1 --body "password: {{ vault_x }}"',
    'git commit -m "password: ${DB_PASSWORD}"',
    'git commit -m "fix password reset flow"',
  ]) assert.equal(inspectPublicText(command, {}), null, command)
});

test('secrets: ${VAR:?msg} and ${VAR?msg} are references, not literals', () => {
  for (const line of [
    'POSTGRES_PASSWORD=${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD}',
    'POSTGRES_PASSWORD: ${POSTGRES_PASSWORD?set POSTGRES_PASSWORD}',
    'POSTGRES_PASSWORD=${POSTGRES_PASSWORD:-}',
  ]) assert.equal(secretText(line), null, line)
});

test('secrets: dotted credential keys in .properties/.ini/.conf/.env files are caught, code is not', () => {
  const literal = 'Zk39dh38dh38dh38dhq'
  for (const file of ['application.properties', 'app.ini', 'db.conf', 'x.env', 'config/.env.local']) {
    assert.equal(secretText(`spring.datasource.password=${literal}`, file), 'a hard-coded credential', file)
    assert.equal(secretText('spring.datasource.password=${DB_PASSWORD}', file), null, file)
    assert.equal(secretText('spring.datasource.password=otherVar', file), null, file)
  }
  for (const file of ['a.js', 'a.ts', undefined]) {
    assert.equal(secretText(`obj.password = ${literal}`, file), null, String(file))
    assert.equal(secretText('obj.password = otherVar', file), null, String(file))
  }
});

test('secrets: staged .properties dotted password is denied end to end', () => {
  const { root } = repo();
  try {
    writeFileSync(join(root, 'application.properties'), 'spring.datasource.password=Zk39dh38dh38dh38dhq\n');
    git(root, 'add', 'application.properties');
    assert.equal(run(root, 'git commit -m config').gate, 'secrets');
  } finally { rm(root); }
});

test('secrets: staged .properties with a space in the name is denied end to end', () => {
  const { root } = repo();
  try {
    writeFileSync(join(root, 'my app.properties'), 'spring.datasource.password=Zk39dh38dh38dh38dhq\n');
    git(root, 'add', 'my app.properties');
    assert.equal(run(root, 'git commit -m config').gate, 'secrets');
  } finally { rm(root); }
});

test('secrets: empty-default and Maven-filtered placeholders in config files are references', () => {
  for (const file of ['application.properties', 'my app.properties']) {
    assert.equal(secretText('jwt.secret=${JWT_SECRET:}', file), null, file);
    assert.equal(secretText('jwt.secret=${JWT_SECRET:-}', file), null, file);
    assert.equal(secretText('spring.datasource.password=@db.password@', file), null, file);
    assert.equal(secretText('spring.datasource.password=${DB_PASSWORD:placeholder}', file), null, file);
    // a literal default is still a literal credential
    assert.equal(secretText('jwt.secret=${X:Zq8vK3mP9xT2wN5rB7yH}', file), 'a hard-coded credential', file);
    assert.equal(secretText('jwt.secret=${X:-Zq8vK3mP9xT2wN5rB7yH}', file), 'a hard-coded credential', file);
  }
});

test('secrets: Maven filter tokens are dotted property names and ${...} references are brace-balanced', () => {
  const lit = 'Zq8vK3mP9xT2wN5rB7yH';
  const denied = [
    `password=@${lit}@`,
    `password: @${lit}@`,
    `password: "@${lit}@"`,
    `spring.datasource.password=@${lit}@`,
    `password=\${X:@${lit}@}`,
    `password=\${X:-@${lit}@}`,
    'password: ${DB_PASSWORD:-${OTHER_VARIABLE}' + lit + '}',
    'PASSWORD=${DB_PASSWORD}' + lit,
    'PASSWORD=${DB_PASSWORD:-}' + lit,
    'spring.datasource.password=${DB_PASSWORD:${OTHER_VARIABLE}' + lit + '}',
  ];
  for (const text of denied) {
    for (const file of [undefined, 'application.properties']) {
      assert.equal(secretText(text, file), 'a hard-coded credential', `${text} ${file}`);
    }
  }
  const allowed = [
    'spring.datasource.password=@db.password@',
    'password: ${X:${Y}}',
    'password=${X:-${Y}}',
    'spring.datasource.password=${DB_PASSWORD:${OTHER_VARIABLE}}',
    'PASSWORD=${DB_PASSWORD:-}',
    'PASSWORD=${DB_PASSWORD}',
  ];
  for (const text of allowed) {
    for (const file of [undefined, 'application.properties']) {
      assert.equal(secretText(text, file), null, `${text} ${file}`);
    }
  }
});

test('secrets: staged deletion of a secret-looking file is allowed', () => {
  const { root } = repo();
  try {
    writeFileSync(join(root, '.env'), `k = "${AWS}"\n`);
    git(root, 'add', '-f', '.env');
    git(root, 'commit', '-q', '-m', 'oops');
    git(root, 'rm', '-q', '.env');
    assert.equal(run(root, 'git commit -m "remove env"').decision, 'allow');
  } finally { rm(root); }
});

test('secrets: scans what add/-a/paths would stage, including untracked', () => {
  const { root } = repo();
  try {
    writeFileSync(join(root, 'new.js'), `k = "${AWS}"\n`);
    assert.equal(run(root, 'git add -A && git commit -m x').decision, 'deny');
    assert.equal(run(root, 'git add new.js; git commit -m x').decision, 'deny');
    // plain commit with nothing staged does not look at the worktree
    assert.equal(run(root, 'git commit -m x').decision, 'allow');
    writeFileSync(join(root, '.dfwsc/tracked.js'), 'ok\n');
    git(root, 'add', '.dfwsc/tracked.js');
    git(root, 'commit', '-q', '-m', 'tracked');
    writeFileSync(join(root, '.dfwsc/tracked.js'), `k = "${AWS}"\n`);
    assert.equal(run(root, 'git commit -a -m x').decision, 'deny');
    assert.equal(run(root, 'git commit --all -m x').decision, 'deny');
    assert.equal(run(root, 'git commit .dfwsc/tracked.js -m x').decision, 'deny');
  } finally { rm(root); }
});

test('secrets: recovery - allowed once the secret is unstaged', () => {
  const { root } = repo();
  try {
    writeFileSync(join(root, 'a.js'), `k = "${AWS}"\n`);
    git(root, 'add', 'a.js');
    assert.equal(run(root, 'git commit -m x').decision, 'deny');
    git(root, 'reset', '-q');
    assert.equal(run(root, 'git commit -m x').decision, 'allow');
  } finally { rm(root); }
});

// ---------------------------------------------------------------- pr
function withRemote(root) {
  const bare = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-newgates-bare-')));
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(root, 'remote', 'add', 'origin', bare);
  git(root, 'push', '-q', 'origin', 'main');
  return bare;
}

test('pr: denies main/master, no upstream, and unpushed commits; allows after push', () => {
  const { root } = repo();
  const bare = withRemote(root);
  try {
    git(root, 'branch', '--set-upstream-to=origin/main', 'main');
    let r = run(root, 'gh pr create --title t --body b');
    assert.equal(r.decision, 'deny');
    assert.match(r.reason, /main/);

    git(root, 'checkout', '-q', '-b', 'feat/x');
    r = run(root, 'gh pr create --title t --body b');
    assert.equal(r.decision, 'deny');
    assert.match(r.reason, /upstream/i);

    git(root, 'push', '-q', '-u', 'origin', 'feat/x');
    assert.equal(run(root, 'gh pr create --title t --body b').decision, 'allow');

    writeFileSync(join(root, 'a.txt'), 'a\n');
    git(root, 'add', 'a.txt');
    git(root, 'commit', '-q', '-m', 'more');
    r = run(root, 'gh pr create --title t');
    assert.equal(r.decision, 'deny');
    assert.match(r.reason, /unpushed|not pushed/i);

    git(root, 'push', '-q');
    assert.equal(run(root, 'gh pr create --title t').decision, 'allow');
  } finally { rm(root, bare); }
});

test('pr: --head is respected', () => {
  const { root } = repo();
  const bare = withRemote(root);
  try {
    git(root, 'checkout', '-q', '-b', 'feat/y');
    git(root, 'push', '-q', '-u', 'origin', 'feat/y');
    git(root, 'checkout', '-q', 'main');
    assert.equal(run(root, 'gh pr create --head feat/y --title t').decision, 'allow');
    assert.equal(run(root, 'gh pr create --head main --title t').decision, 'deny');
    git(root, 'branch', 'feat/z');
    assert.equal(run(root, 'gh pr create -H feat/z --title t').decision, 'deny');
    assert.equal(run(root, 'gh pr list').decision, 'allow');
  } finally { rm(root, bare); }
});

// ---------------------------------------------------------------- completion
const stop = (root, extra = {}) => ({
  kind: 'stop', phase: 'stop', sessionId: 's1', stopHookActive: false, cwd: root, directory: root, host: 'claude', ...extra,
});
async function stopRun(root, extra) {
  const { inspectCompletion } = await import('../templates/.dfwsc/hooks/lib/gates/completion.mjs');
  const { defaultGit } = await import('../templates/.dfwsc/hooks/lib/git.mjs');
  return inspectCompletion(stop(root, extra), loadConfig(root), defaultGit);
}
function writeStamp(root, config) {
  const path = git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'dfwsc-verification.json');
  writeFileSync(path, JSON.stringify({
    schemaVersion: 1,
    head: git(root, 'rev-parse', 'HEAD'),
    configHash: createHash('sha256').update(config).digest('hex'),
    verifiedAt: '2026-01-01T00:00:00.000Z',
  }));
}

test('completion: first stop snapshots and allows; new unverified changes block once', async () => {
  const { root } = repo();
  try {
    assert.equal(await stopRun(root), null);           // first stop: snapshot
    assert.equal(await stopRun(root), null);           // unchanged
    writeFileSync(join(root, 'a.txt'), 'a\n');
    const reason = await stopRun(root);
    assert.ok(reason, 'blocks on new changes');
    assert.match(reason, /dfwsc-stack verify/);
    assert.ok(await stopRun(root), 'repeat call (double-run) gives the same answer');
    assert.equal(await stopRun(root, { stopHookActive: true }), null);
    assert.equal(await stopRun(root), null, 'allowed after the active stop recorded the snapshot');
  } finally { rm(root); }
});

test('completion: pre-existing dirty tree at first stop does not block; sessions are independent', async () => {
  const { root } = repo();
  try {
    writeFileSync(join(root, 'dirty.txt'), 'x\n');
    assert.equal(await stopRun(root), null);
    assert.equal(await stopRun(root), null);
    assert.equal(await stopRun(root, { sessionId: 's2' }), null);
    writeFileSync(join(root, 'dirty2.txt'), 'y\n');
    assert.ok(await stopRun(root));
    assert.ok(await stopRun(root, { sessionId: 's2' }));
  } finally { rm(root); }
});

test('completion: recovery - allowed once committed and verified', async () => {
  const { root, config } = repo();
  try {
    assert.equal(await stopRun(root), null);
    writeFileSync(join(root, 'a.txt'), 'a\n');
    assert.ok(await stopRun(root));
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'work');
    assert.ok(await stopRun(root), 'committed but unverified still blocks');
    writeStamp(root, config);
    assert.equal(await stopRun(root), null);
  } finally { rm(root); }
});

// ---------------------------------------------------------------- opt-in wiring
test('absent config keys: none of the three gates run (through evaluate)', () => {
  for (const safety of [{}, { secrets: { enabled: false }, pr: { enabled: false } }]) {
    const { root } = repo(safety);
    try {
      writeFileSync(join(root, '.env'), `k = "${AWS}"\n`);
      git(root, 'add', '-f', '.env');
      assert.equal(run(root, 'git commit -m x').decision, 'allow');
      assert.equal(run(root, 'gh pr create --title t').decision, 'allow');
    } finally { rm(root); }
  }
  const { root } = repo(ON);
  try {
    writeFileSync(join(root, '.env'), 'x\n');
    git(root, 'add', '-f', '.env');
    assert.equal(run(root, 'git commit -m x').decision, 'deny');
    assert.equal(run(root, 'gh pr create --title t').decision, 'deny');
  } finally { rm(root); }
});

// ------------------------------------------------- review fixes (B2, B3, B4)
test('secrets: wrapper and cd forms are scanned like a plain git commit', () => {
  const stageSecret = (root, dir = root) => {
    writeFileSync(join(dir, 'src.js'), `const k = "${AWS}"\n`);
    git(dir, 'add', 'src.js');
  };
  for (const command of [
    "sh -c 'git commit -m x'", 'bash -c "git commit -m x"', 'env FOO=1 git commit -m x',
    'command git commit -m x', 'git -C . commit -m x',
  ]) {
    const { root } = repo();
    try {
      stageSecret(root);
      const r = run(root, command);
      assert.equal(r.gate, 'secrets', command);
    } finally { rm(root); }
  }
  const am = repo();
  try {
    writeFileSync(join(am.root, 'src.js'), 'const k = 1\n');
    git(am.root, 'add', 'src.js');
    git(am.root, 'commit', '-q', '-m', 'seed');
    writeFileSync(join(am.root, 'src.js'), `const k = "${AWS}"\n`);
    assert.equal(run(am.root, "sh -c 'git commit -am x'").gate, 'secrets');
  } finally { rm(am.root); }
  const sub = repo();
  try {
    mkdirSync(join(sub.root, 'sub'));
    git(sub.root, 'init', '-q', join(sub.root, 'sub'));
    stageSecret(sub.root, join(sub.root, 'sub'));
    assert.equal(run(sub.root, 'cd sub && git commit -m x').gate, 'secrets');
  } finally { rm(sub.root); }
});

test('pr: wrapper forms are inspected', () => {
  const { root } = repo();
  try {
    for (const command of ['bash -c "gh pr create --title t"', 'env X=1 gh pr create', 'command gh pr create']) {
      const r = run(root, command);
      assert.equal(r.gate, 'pr', command);
    }
  } finally { rm(root); }
});

test('secrets: an added line starting with "++ " is not mistaken for a file header', () => {
  const { root } = repo();
  try {
    writeFileSync(join(root, 'a.js'), '++ password = "abcdefghijklmnop"\n');
    git(root, 'add', 'a.js');
    const r = run(root, 'git commit -m x');
    assert.equal(r.gate, 'secrets');
    assert.match(r.reason, /"a\.js"/);
  } finally { rm(root); }
});

test('addedLines keeps the right file after a "++ " content line', async () => {
  const { addedLines } = await import('../templates/.dfwsc/hooks/lib/git-state.mjs');
  const diff = [
    'diff --git a/a.js b/a.js', 'index 1..2 100644', '--- a/a.js', '+++ b/a.js', '@@ -0,0 +1,2 @@',
    '+++ not a header', '+two',
    'diff --git a/b.js b/b.js', '--- a/b.js', '+++ b/b.js', '@@ -0,0 +1 @@', '+three',
  ].join('\n');
  assert.deepEqual(addedLines(diff), [
    { file: 'a.js', line: '++ not a header' }, { file: 'a.js', line: 'two' }, { file: 'b.js', line: 'three' },
  ]);
});

test('completion: snapshotCompletion at session start, then a change, blocks at first Stop', async () => {
  const { snapshotCompletion } = await import('../templates/.dfwsc/hooks/lib/gates/completion.mjs');
  const { defaultGit } = await import('../templates/.dfwsc/hooks/lib/git.mjs');
  const { root } = repo();
  try {
    const start = { kind: 'session', phase: 'start', sessionId: 's1', cwd: root, directory: root, host: 'claude' };
    snapshotCompletion(start, loadConfig(root), defaultGit);
    writeFileSync(join(root, 'a.txt'), 'a\n');
    assert.ok(await stopRun(root), 'first Stop after a change blocks');
    // idempotent: a second start snapshot does not overwrite the existing one
    snapshotCompletion(start, loadConfig(root), defaultGit);
    assert.ok(await stopRun(root), 'still blocks');
  } finally { rm(root); }
});

test('completion: corrupt state file is treated as empty and writes are atomic', async () => {
  const { readSnapshot, writeSnapshot } = await import('../templates/.dfwsc/hooks/lib/git-state.mjs');
  const { root } = repo();
  try {
    const dir = git(root, 'rev-parse', '--path-format=absolute', '--absolute-git-dir');
    writeFileSync(join(dir, 'dfwsc-completion.json'), '{"sessions":{"s1":');
    assert.equal(readSnapshot(root, 's1'), null);
    assert.equal(writeSnapshot(root, 's1', 'abc'), true);
    assert.equal(readSnapshot(root, 's1'), 'abc');
    assert.deepEqual(readdirSync(dir).filter((n) => n.includes('dfwsc-completion') && n !== 'dfwsc-completion.json'), []);
    writeFileSync(join(dir, 'dfwsc-completion.json'), 'null');
    assert.equal(readSnapshot(root, 's1'), null);
    assert.equal(writeSnapshot(root, 's2', 'def'), true);
  } finally { rm(root); }
});

// ---------------------------------------------------------------- fail closed on uncertainty
test('item10: a diff that cannot be produced denies instead of skipping the scan', () => {
  const { root } = repo();
  try {
    // A failing textconv driver makes `git diff --cached` exit non-zero.
    writeFileSync(join(root, '.gitattributes'), '*.bin diff=broken\n');
    git(root, 'config', 'diff.broken.textconv', 'false');
    writeFileSync(join(root, 'a.bin'), `k = "${AWS}"\n`);
    git(root, 'add', '.');
    const r = run(root, 'git commit -m x');
    assert.equal(r.gate, 'secrets', reasonOf(r));
    assert.match(r.reason, /could not be scanned/);
  } finally { rm(root); }
});

test('item10: commit -a does not scan untracked files; add -A still does', () => {
  const { root } = repo();
  try {
    writeFileSync(join(root, 'untracked.js'), `k = "${AWS}"\n`);
    assert.equal(run(root, 'git commit -a -m x').decision, 'allow');
    assert.equal(run(root, 'git commit --all -m x').decision, 'allow');
    assert.equal(run(root, 'git add -A && git commit -m x').gate, 'secrets');
    assert.equal(run(root, 'git add . && git commit -m x').gate, 'secrets');
    assert.equal(run(root, 'git add -u && git commit -m x').decision, 'allow');
  } finally { rm(root); }
});

test('item9: an edit in a not-yet-existing directory is judged at the nearest existing ancestor', () => {
  const { root } = repo({ requireLinkedWorktree: true });
  try {
    const r = evaluate(
      { kind: 'tool', tool: 'write', input: { path: join(root, 'new/deeper/a.txt') }, cwd: root, directory: root },
      { config: loadConfig(root) },
    );
    assert.equal(r.gate, 'worktree', reasonOf(r));
  } finally { rm(root); }
});

// ---------------------------------------------------------------- secrets: fail-closed value parsing
// A credential-named assignment is benign only when every character of its value is a recognised
// benign token; anything left over (stray braces, glued or re-quoted text) is judged as a literal.
const GLUED_LITERAL = 'Zq8vK3mP9xT2wN5rB7yH';
const gluedProbes = (L) => [
  'password: ${{ secrets.X }}' + L,
  'password: ${{ secrets.X }}}' + L,
  'password: ${{ secrets.X }}"' + L + '"',
  'PASSWORD=${X:-' + L,
  'password=${' + L,
  'password=${X}}' + L,
  'password=${X}}}' + L,
  'password="${X}"' + L,
  'password=${X}"' + L + '"',
  "password=${X}'" + L + "'",
  'password="${X}" "' + L + '"',
];

test('secrets: literals glued to or around a reference, and unbalanced braces, are denied (secretText)', () => {
  for (const text of gluedProbes(GLUED_LITERAL)) {
    assert.equal(secretText(text), 'a hard-coded credential', text);
  }
});

test('secrets: literals glued to or around a reference, and unbalanced braces, are denied (staged commit)', () => {
  for (const [i, text] of gluedProbes(GLUED_LITERAL).entries()) {
    const { root } = repo();
    try {
      writeFileSync(join(root, 'settings.yml'), `${text}\n`);
      git(root, 'add', 'settings.yml');
      const r = run(root, 'git commit -m settings');
      assert.equal(r.decision, 'deny', `${i} ${text}`);
      assert.equal(r.gate, 'secrets', `${i} ${text}`);
    } finally { rm(root); }
  }
});

const REALISTIC_LITERAL = 'Zq8vK3mP9xT2wN5rB7yH';
const realisticProbes = (Z) => [
  // A: a quote directly before the name
  `- "POSTGRES_PASSWORD=${Z}"`,
  `docker run -e "DB_PASSWORD=${Z}" img`,
  `["DB_PASSWORD=${Z}"]`,
  // B: backtick literals
  `const password = \`${Z}\``,
  `password := \`${Z}\``,
  // C: quoted literals inside template expressions
  `password: {{ "${Z}" }}`,
  `password: {{ .Values.pw | default "${Z}" }}`,
  `password: \${{ '${Z}' }}`,
  // D: a benign run longer than the value window, then a literal
  `password=${'${A}'.repeat(200)}${Z}`,
  `password: "${'${A}'.repeat(200)}${Z}"`,
];

test('secrets: quote-prefixed, backtick, template-expression and window-exhausting literals are denied (secretText)', () => {
  for (const text of realisticProbes(REALISTIC_LITERAL)) {
    assert.equal(secretText(text), 'a hard-coded credential', text);
  }
});

test('secrets: quote-prefixed, backtick, template-expression and window-exhausting literals are denied (staged commit)', () => {
  for (const [i, text] of realisticProbes(REALISTIC_LITERAL).entries()) {
    const { root } = repo();
    try {
      writeFileSync(join(root, 'settings.yml'), `${text}\n`);
      git(root, 'add', 'settings.yml');
      const r = run(root, 'git commit -m settings');
      assert.equal(r.decision, 'deny', `${i} ${text}`);
      assert.equal(r.gate, 'secrets', `${i} ${text}`);
    } finally { rm(root); }
  }
});

test('secrets: references in quotes, backticks and template expressions stay allowed', () => {
  for (const text of [
    '- "POSTGRES_PASSWORD=${DB_PASSWORD}"',
    'docker run -e "DB_PASSWORD=$DB_PASSWORD" img',
    'const password = `${process.env.DB_PASSWORD}`',
    'const password = `${a}${b}`',
    'DB_PASSWORD=`gh auth token`',
    'password: {{ .Values.x }}',
    'password: {{ Z }}',
    'password: ${{ secrets.X }}',
    'password: {{ .Values.pw | default "changeme" }}',
    'password: "${A}"',
  ]) assert.equal(secretText(text), null, text);
});

test('secrets: benign shapes stay allowed next to the fail-closed parser', () => {
  for (const text of [
    'password: ${{ secrets.X }}',
    'password="${X}"',
    'password="${X}" ',
    '{ password: ${X} }',
    'password=${X:-${Y}}',
    'echo "password=${DB_PASSWORD}" "some-long-image-name:latest"',
    'password: ${X} # Zq8vK3mP9xT2wN5rB7yH',
  ]) assert.equal(secretText(text), null, text);
});

test('secrets: very long lines are scanned in well under a second', () => {
  const hex = 'a1b2c3d4e5f60718'.repeat(9375);
  assert.equal(hex.length, 150000);
  let t = process.hrtime.bigint();
  assert.equal(secretText(hex), null);
  const hexMs = Number(process.hrtime.bigint() - t) / 1e6;
  assert.ok(hexMs < 1000, `hex line took ${hexMs} ms`);

  const assignment = `password=${GLUED_LITERAL}${'a'.repeat(150000)}`;
  t = process.hrtime.bigint();
  assert.equal(secretText(assignment), 'a hard-coded credential');
  const assignMs = Number(process.hrtime.bigint() - t) / 1e6;
  assert.ok(assignMs < 1000, `assignment line took ${assignMs} ms`);

  const names = 'a_'.repeat(75000);
  t = process.hrtime.bigint();
  secretText(`${names}: ${names}`);
  secretText(`${'${'.repeat(75000)}`);
  secretText(`password=${'${{'.repeat(50000)}`);
  const oddMs = Number(process.hrtime.bigint() - t) / 1e6;
  assert.ok(oddMs < 1000, `pathological lines took ${oddMs} ms`);
});

// ---------------------------------------------------------------- secrets: quoted strings inside expressions
test('secrets: quoted messages, template names, refs and bracket keys inside expressions stay allowed', () => {
  for (const text of [
    'password: {{ required "A valid password is required" .Values.password | b64enc }}',
    'jwtSecret: {{ required "jwtSecret is required!" .Values.x }}',
    'existingSecret: {{ include "myapp.fullname" . }}-secret',
    "token: ${{ github.ref == 'refs/heads/main' && secrets.A || secrets.B }}",
    'password: {{ include `myapp.fullname` . }}',
    'const password = `${process.env["GITHUB_TOKEN"]}`',
    'const password = `${config.get("database.password")}`',
    'const authorization = `${ctx.request.headers["authorization"]}`',
  ]) assert.equal(secretText(text), null, text);
});

test('secrets: credential-shaped or defaulted literals inside expressions stay denied', () => {
  for (const text of [
    `password: {{ "${GLUED_LITERAL}" | quote }}`,
    `password: {{ default "${GLUED_LITERAL}" .Values.x }}`,
    `password: {{ .Values.x | default "${GLUED_LITERAL}" }}`,
    `password: \${{ secrets.X || '${GLUED_LITERAL}' }}`,
    `password: \${{ secrets.X ?? '${GLUED_LITERAL}' }}`,
    `password: {{ \`${GLUED_LITERAL}\` | quote }}`,
    `password: {{ default \`${GLUED_LITERAL}\` .Values.x }}`,
    `const password = \`\${"${GLUED_LITERAL}"}\``,
  ]) assert.equal(secretText(text), 'a hard-coded credential', text);
});
