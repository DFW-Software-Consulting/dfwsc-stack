// Compatibility matrix against the base gates: literals the base denied stay denied, ordinary code
// references stay allowed, untracked skips keep the documented behaviour, and safe read-only Git
// commands keep working in a linked worktree. Every case runs against the source and OpenCode mirrors.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as sourceSecrets from '../templates/.dfwsc/hooks/lib/gates/secrets.mjs';
import * as openCodeSecrets from '../templates/.opencode/plugins/dfwsc-safety/lib/gates/secrets.mjs';
import { changeSet as sourceChangeSet } from '../templates/.dfwsc/hooks/lib/git-state.mjs';
import { changeSet as openCodeChangeSet } from '../templates/.opencode/plugins/dfwsc-safety/lib/git-state.mjs';
import { evaluate as sourceEvaluate } from '../templates/.dfwsc/hooks/lib/core.mjs';
import { evaluate as openCodeEvaluate } from '../templates/.opencode/plugins/dfwsc-safety/lib/core.mjs';
import { loadConfig } from '../templates/.dfwsc/hooks/lib/config.mjs';

const L = ['Zq8vK3mP', '9xT2wN5r', 'B7yH'].join(''); // runtime-assembled: no literal secret in this file
const sides = [
  ['source', sourceSecrets, sourceChangeSet, sourceEvaluate],
  ['opencode', openCodeSecrets, openCodeChangeSet, openCodeEvaluate],
];

const denied = [
  `const password = "${L}";`,
  `String password = "${L}";`,
  `token := "${L}"`,
  `Client(api_key="${L}")`,
  `Client(url, api_key='${L}', timeout=3)`,
  `DB_PASSWORD=${L} npm test`,
  `DB_PASSWORD="${L}" npm test`,
  `docker run -e DB_PASSWORD=${L} img`,
  `mysql --password=${L}`,
  `headers = {"x-api-key": "${L}"}`,
  `{ headers: { 'X-Api-Key': '${L}' } }`,
  `new Client({ apiKey: "${L}", retries: 1 })`,
  `$config = ['password' => "${L}"];`,
  `self.password = '${L}'`,
  `password = "correct-horse-battery";`,
  `const MYSQL_ROOT_PASSWORD = "not-an-env-assignment";`,
  `GH_TOKEN="$X${L}"`,
  `token = "$(pass show ${L})"`,
  `{"api_key":"${L}"}`,
  `API_TOKEN: ${L}`,
  `  - SECRET_KEY=${L}`,
  `db_password = ${'w'.repeat(20)}`,
];
const allowed = [
  'const token = process.env.X;',
  'password = config.database.password',
  'token: process.env.GITHUB_TOKEN',
  'req.body.password = req.body.passwordConfirm',
  'const password = hashedPasswordValue;',
  'Client(url, api_key=settings_api_key_value)',
  'api_key=os.environ["API_KEY"]',
  'const apiKey = getApiKey(options);',
  'key: "user-profile-settings"',
  'foreign_key: "organization_id"',
  'primary_key = "user_profile_primary"',
  'Token: refresh handled',
  'password: "${DB_PASSWORD}"',
  'token = "<your-token-here>"',
  'password: "{{ vault_password_value }}"',
  'DB_PASSWORD=$DB_PASSWORD npm test',
  'MYSQL_ROOT_PASSWORD=replace-with-your-secret',
  '# AWS_SECRET_ACCESS_KEY=literal-but-commented',
  'NEXT_AUTH_SECRET: https://example.invalid/secret-value',
  'SUPABASE_SERVICE_ROLE_KEY: makeSecret(value)',
  // GitHub Actions expressions are references, quoted or not.
  'password: ${{ secrets.DB_PASSWORD }}',
  'token: "${{ secrets.DEPLOY_TOKEN }}"',
  "api-key: '${{ secrets.SERVICE_API_KEY }}'",
  'NPM_TOKEN=${{ secrets.NPM_TOKEN }}',
  'NODE_AUTH_TOKEN: ${{ secrets.NPM_AUTH_TOKEN_PUBLISH }}',
  // A type annotation and shell parameter expansion are not literals.
  'secret: SecretManagerServiceClient;',
  'DB_PASSWORD=${DB_PASSWORD:-x}',
  'DB_PASSWORD=${DB_PASSWORD:=x}',
];

for (const [side, secrets] of sides) {
  test(`${side}: real credential literals are denied in code, CLI, env and object contexts`, () => {
    for (const line of denied) assert.equal(secrets.secretText(line), 'a hard-coded credential', line);
  });
  test(`${side}: ordinary references, schema names, prose and templates are not credentials`, () => {
    for (const line of allowed) assert.equal(secrets.secretText(line), null, line);
  });
}

function tmp() { return realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-base-compat-'))); }
function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
function repo(config) {
  const root = tmp();
  mkdirSync(join(root, '.dfwsc'));
  writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety: config }));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Compat');
  git(root, 'config', 'user.email', 'compat@example.invalid');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'fixture');
  return root;
}
const shell = (root, command) => ({ kind: 'shell', tool: 'shell', input: { command }, cwd: root, directory: root });

for (const [side, , , evaluate] of sides) {
  test(`${side}: public text denies an embedded literal but not code references`, () => {
    const root = repo({ publicText: { enabled: true } });
    try {
      const run = (command) => evaluate(shell(root, command), { config: loadConfig(root) });
      for (const body of [`token: "${L}"`, `const password = "${L}";`, `DB_PASSWORD=${L} npm test`]) {
        const r = run(`gh pr comment 1 --body '${body}'`);
        assert.equal(r.gate, 'public-text', body);
        assert.ok(!r.reason.includes(L), 'diagnostic must not echo the value');
      }
      assert.equal(run(`git commit -m "fix: password = \\"${L}\\""`).gate, 'public-text');
      for (const body of ['uses process.env.X', 'config.database.password is read', 'key: "user-profile-settings"', 'foreign_key: "organization_id"']) {
        assert.equal(run(`gh pr comment 1 --body '${body}'`).decision, 'allow', body);
      }
      assert.equal(run('git commit --allow-empty -m "docs: password: \\"<your-password-value>\\""').decision, 'allow');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test(`${side}: nested repositories, binary and oversize untracked files are skipped, not refused`, () => {
    const root = repo({ secrets: { enabled: true } });
    try {
      const nested = join(root, 'vendor/lib');
      mkdirSync(nested, { recursive: true });
      git(nested, 'init', '-q');
      writeFileSync(join(nested, 'a.txt'), 'x');
      writeFileSync(join(root, 'logo.bin'), Buffer.from([0, 1, 2, 0]));
      writeFileSync(join(root, 'big.txt'), 'a'.repeat(1_000_001));
      writeFileSync(join(root, 'notes.txt'), 'hello\n');
      const run = (command) => evaluate(shell(root, command), { config: loadConfig(root) });
      for (const command of ['git add -A && git commit -m x', 'git add . && git commit -m x']) {
        assert.equal(run(command).decision, 'allow', command);
      }
      // The scan still reads the text file and still applies name rules to skipped ones.
      writeFileSync(join(root, 'notes.txt'), `const password = "${L}";\n`);
      assert.equal(run('git add -A && git commit -m x').gate, 'secrets');
      rmSync(join(root, 'notes.txt'));
      writeFileSync(join(root, '.env.production'), '\0binary-looking\n');
      assert.equal(run('git add -A && git commit -m x').gate, 'secrets');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test(`${side}: safe read-only git commands work in a linked worktree; mutators stay denied`, () => {
    const primary = repo({ requireLinkedWorktree: true });
    const linked = join(primary, 'worktrees', 'feature');
    try {
      git(primary, 'worktree', 'add', '-q', '-b', 'feature', linked);
      const run = (command) => evaluate(shell(primary, command), { config: loadConfig(primary) });
      for (const command of [
        'git diff-tree --no-commit-id -r HEAD', 'git format-patch -1 --stdout', 'git archive --format=tar HEAD', 'git cherry HEAD HEAD',
        'git show-branch', 'git submodule status', 'git count-objects -v', 'git var GIT_AUTHOR_IDENT', 'git check-attr diff -- a',
        'git diff-files', 'git diff-index HEAD', 'git range-diff HEAD HEAD HEAD', 'git verify-commit HEAD', 'git whatchanged -1',
        'git symbolic-ref --short HEAD', 'git reflog', 'git notes list', 'git fsck',
      ]) assert.equal(run(command).decision, 'allow', command);
      for (const command of [
        'git commit -m x', 'git add .', 'git submodule update --init', 'git submodule add ./x y', 'git symbolic-ref HEAD refs/heads/x',
        'git symbolic-ref -d HEAD', 'git reflog expire --all', 'git reflog delete HEAD@{0}', 'git notes add -m x', 'git fsck --lost-found',
        'git update-ref refs/heads/x HEAD', 'git gc', 'git totally-unknown',
      ]) assert.equal(run(command).decision, 'deny', command);
    } finally { rmSync(primary, { recursive: true, force: true }); }
  });
}

test('changeSet reports skipped untracked entries by safe path and reason, without content', () => {
  for (const [, , changeSet] of sides) {
    const root = repo({});
    try {
      const nested = join(root, 'inner');
      mkdirSync(nested);
      git(nested, 'init', '-q');
      writeFileSync(join(nested, 'f'), 'x');
      writeFileSync(join(root, 'blob'), Buffer.from([0, 9]));
      writeFileSync(join(root, 'huge.txt'), 'a'.repeat(1_000_001));
      const result = changeSet(root, { untracked: true });
      assert.equal(result.error, null);
      const reasons = Object.fromEntries(result.skipped.map((s) => [s.name, s.reason]));
      assert.deepEqual(reasons, { 'inner/': 'nested repository', blob: 'binary', 'huge.txt': 'over 1 MB' });
      assert.ok(result.names.includes('inner/'));
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
