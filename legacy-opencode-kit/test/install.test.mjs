import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { doctorProject, installProject, uninstallProject, verifyProject } from '../scripts/install.mjs';
import {
  inspectCommand,
  inspectPublicText,
  inspectRead,
  inspectSharedDatabase,
  inspectSubagent,
  isPrimaryCheckout,
  setup as setupSafetyPlugin,
  verificationStatus,
} from '../templates/.opencode/plugins/dfwsc-safety/index.js';

const withOpenCodeV2 = { inspectOpenCode: () => ({ ok: true, detail: 'opencode v2.4.1' }) };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-stack-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    scripts: { lint: 'eslint .', test: 'node --test' },
  }));
  return root;
}

function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function committedFixture() {
  const root = fixture();
  installProject(root);
  const configPath = join(root, '.dfwsc/config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.verification.commands = ['node -e "process.exit(0)"'];
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  git(root, 'init');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test User');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'test fixture');
  return root;
}

test('dry run reports files without writing them', () => {
  const root = fixture();
  try {
    const result = installProject(root, { dryRun: true });
    assert.equal(result.ok, true);
    assert.ok(result.changes.some(({ path }) => path === '.opencode/commands/dfwsc.md'));
    assert.equal(doctorProject(root, withOpenCodeV2).ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('install is idempotent and detects project checks', () => {
  const root = fixture();
  try {
    assert.equal(installProject(root).ok, true);
    assert.equal(installProject(root).changes.length, 0);
    const config = JSON.parse(readFileSync(join(root, '.dfwsc/config.json'), 'utf8'));
    assert.deepEqual(config.verification.commands, ['npm run lint', 'npm run test']);
    assert.equal(doctorProject(root, withOpenCodeV2).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('doctor requires OpenCode V2', () => {
  const root = fixture();
  try {
    installProject(root);
    const missing = doctorProject(root, {
      inspectOpenCode: () => ({ ok: false, detail: 'OpenCode is not installed or is not on PATH.' }),
    });
    assert.equal(missing.ok, false);
    assert.deepEqual(
      missing.checks.find(({ name }) => name === 'opencode v2'),
      { name: 'opencode v2', ok: false, detail: 'OpenCode is not installed or is not on PATH.' },
    );

    const wrongMajor = doctorProject(root, {
      inspectOpenCode: () => ({ ok: false, detail: 'opencode v1.2.3' }),
    });
    assert.equal(wrongMajor.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('OpenCode safety guard blocks dangerous git commands', () => {
  const blocked = [
    ['git push --force origin feature', 'force-push'],
    ['git -C ../app push -f origin feature', 'force-push'],
    ['git push origin main', 'default-branch-push'],
    ['git push origin HEAD:refs/heads/main', 'default-branch-push'],
    ['git commit --no-verify -m "skip hooks"', 'hook-bypass'],
    ['HUSKY=0 git push origin feature', 'hook-bypass'],
    ['git -c core.hooksPath=/dev/null commit -m unsafe', 'hook-bypass'],
    ['git reset --hard HEAD~1', 'hard-reset'],
    ['git clean -fd', 'git-clean'],
    ['git checkout --force main', 'forced-checkout'],
    ['git worktree remove ../feature --force', 'forced-worktree-removal'],
    ['git branch -D feature', 'branch-delete'],
    ['git commit -m "Generated with Claude Code"', 'agent-attribution'],
    ['gh pr create --body "Co-authored-by: Claude"', 'agent-attribution'],
  ];
  for (const [command, expected] of blocked) {
    assert.equal(inspectCommand(command)?.id, expected, command);
  }
});

test('OpenCode safety guard allows ordinary git workflow commands', () => {
  const allowed = [
    'git status --short',
    'git commit -m "feat: safe commit"',
    'git push -u origin feature/safe',
    'git reset --soft HEAD~1',
    'git worktree remove ../finished',
    'npm test',
  ];
  for (const command of allowed) {
    assert.equal(inspectCommand(command), null, command);
  }
});

test('public-text gate blocks private details and configured terms', () => {
  assert.equal(inspectPublicText('git commit -m "use 10.2.3.4"'), 'private-ip');
  assert.equal(inspectPublicText('gh pr create --body "email dev@example.com"'), 'email');
  assert.equal(inspectPublicText('gh issue create --body "see api.internal"'), 'private-host');
  assert.equal(
    inspectPublicText('git tag -m "Project Falcon release"', { blockedTerms: ['project falcon'] }),
    'blocked-term',
  );
  assert.equal(inspectPublicText('git commit -m "document public API"'), null);
  assert.equal(inspectPublicText('npm test -- --host localhost'), null);
});

test('shared-database gate blocks unsafe SQL and allows bounded policy writes', () => {
  const policy = {
    allowedTables: ['brain.tasks'],
    deniedTables: ['brain.organizations'],
    denySchemaChanges: true,
    requireWhereForUpdateDelete: true,
  };
  assert.equal(inspectSharedDatabase('supabase_apply_migration', { query: 'ALTER TABLE brain.tasks ADD x text' }, policy), 'schema-change');
  assert.equal(inspectSharedDatabase('supabase_execute_sql', { query: 'DELETE FROM brain.tasks' }, policy), 'unbounded-write');
  assert.equal(inspectSharedDatabase('supabase_execute_sql', { query: 'UPDATE brain.organizations SET name = $1 WHERE id = $2' }, policy), 'denied-table');
  assert.equal(inspectSharedDatabase('supabase_execute_sql', { query: 'INSERT INTO public.audit_log(message) VALUES ($1)' }, policy), 'table-not-allowed');
  assert.equal(inspectSharedDatabase('supabase_execute_sql', { query: 'UPDATE brain.tasks SET status = $1 WHERE id = $2' }, policy), null);
  assert.equal(inspectSharedDatabase('read', { query: 'DROP TABLE brain.tasks' }, policy), null);
});

test('OpenCode plugin enforces enabled public-text and shared-database policies', async () => {
  const root = fixture();
  let before;
  try {
    installProject(root);
    const configPath = join(root, '.dfwsc/config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.safety.publicText = { enabled: true, blockedTerms: ['client-secret-name'] };
    config.safety.sharedDatabase = {
      enabled: true,
      allowedTables: ['tasks'],
      deniedTables: [],
      denySchemaChanges: true,
      requireWhereForUpdateDelete: true,
    };
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    await setupSafetyPlugin({
      location: { directory: root },
      tool: { hook(_name, callback) { before = callback; } },
      session: { hook() {} },
    });

    assert.throws(
      () => before({ tool: 'shell', input: { command: 'gh pr create --body "client-secret-name"' } }),
      /dfwsc-safety:public-text/,
    );
    assert.throws(
      () => before({ tool: 'supabase_execute_sql', input: { query: 'DELETE FROM tasks' } }),
      /dfwsc-safety:shared-database/,
    );
    assert.doesNotThrow(
      () => before({ tool: 'supabase_execute_sql', input: { query: 'UPDATE tasks SET status = $1 WHERE id = $2' } }),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('subagent gate requires configured model and acceptance criteria', () => {
  const policy = { requireModel: true, requireAcceptanceCriteria: true };
  assert.equal(inspectSubagent('subagent', { agent: 'executor', prompt: 'Implement it.' }, policy), 'model-required');
  assert.equal(
    inspectSubagent('subagent', { agent: 'executor', model: 'provider/model', prompt: 'Implement it.' }, policy),
    'acceptance-criteria-required',
  );
  assert.equal(
    inspectSubagent('subagent', {
      agent: 'executor',
      model: 'provider/model',
      prompt: 'Implement it.\n\nDone when: tests pass.',
    }, policy),
    null,
  );
  assert.equal(inspectSubagent('subagent', { sessionID: 'ses_existing' }, policy), null);
  assert.equal(inspectSubagent('read', {}, policy), null);
});

test('read-size gate requires bounded reads for large text files', () => {
  const root = fixture();
  try {
    const path = join(root, 'large.txt');
    writeFileSync(path, `${'line\n'.repeat(12)}`);
    const policy = { enabled: true, maxLines: 10, maxBytes: 10_000 };
    assert.equal(inspectRead('read', { path }, policy, root), 'bounded-read-required');
    assert.equal(inspectRead('read', { path, limit: 10 }, policy, root), null);
    assert.equal(inspectRead('read', { path, limit: 11 }, policy, root), 'bounded-read-required');
    assert.equal(inspectRead('read', { path: join(root, 'missing.txt') }, policy, root), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('OpenCode plugin enforces subagent/read gates and response context policy', async () => {
  const root = fixture();
  let before;
  const contextHooks = [];
  try {
    installProject(root);
    const configPath = join(root, '.dfwsc/config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.safety.subagents = { requireModel: true, requireAcceptanceCriteria: true };
    config.safety.readLimits = { enabled: true, maxLines: 2, maxBytes: 100 };
    config.safety.responses = { maxTokens: 500, requireHandbackChecklist: true };
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    writeFileSync(join(root, 'large.txt'), 'one\ntwo\nthree\n');

    await setupSafetyPlugin({
      location: { directory: root },
      tool: { hook(_name, callback) { before = callback; } },
      session: { hook(name, callback) { assert.equal(name, 'context'); contextHooks.push(callback); } },
    });
    assert.throws(
      () => before({ tool: 'subagent', input: { agent: 'executor', prompt: 'Do it.' } }),
      /dfwsc-safety:subagent/,
    );
    assert.throws(
      () => before({ tool: 'read', input: { path: 'large.txt' } }),
      /dfwsc-safety:read-limit/,
    );

    const event = { system: [], options: {} };
    for (const hook of contextHooks) hook(event);
    assert.equal(event.options.maxTokens, 500);
    assert.match(event.system.at(-1).text, /Acceptance check/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('delegation gate blocks primary edits and permits child-session edits', async () => {
  const root = fixture();
  const beforeHooks = [];
  let parentID;
  try {
    installProject(root);
    const configPath = join(root, '.dfwsc/config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.safety.subagents.requireDelegatedEdits = true;
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

    await setupSafetyPlugin({
      location: { directory: root },
      tool: { hook(_name, callback) { beforeHooks.push(callback); } },
      session: {
        hook() {},
        get() { return { id: 'ses_test', parentID }; },
      },
    });
    const delegationHook = beforeHooks.at(-1);
    await assert.rejects(
      delegationHook({ tool: 'edit', sessionID: 'ses_test', input: { path: 'package.json' } }),
      /dfwsc-safety:delegation/,
    );
    parentID = 'ses_parent';
    await assert.doesNotReject(
      delegationHook({ tool: 'edit', sessionID: 'ses_test', input: { path: 'package.json' } }),
    );
    await assert.doesNotReject(
      delegationHook({ tool: 'read', sessionID: 'ses_test', input: { path: 'package.json' } }),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('OpenCode safety plugin rejects unsafe shell execution before it runs', async () => {
  let before;
  await setupSafetyPlugin({
    location: {},
    tool: {
      hook(name, callback) {
        assert.equal(name, 'execute.before');
        before = callback;
      },
    },
    session: { hook() { throw new Error('context hook should not register without an index'); } },
  });

  assert.equal(typeof before, 'function');
  assert.throws(
    () => before({ tool: 'shell', input: { command: 'git push --force origin feature' } }),
    /dfwsc-safety:force-push/,
  );
  assert.doesNotThrow(
    () => before({ tool: 'shell', input: { command: 'git push origin feature' } }),
  );
});

test('OpenCode safety plugin injects a project context index when present', async () => {
  const root = fixture();
  const docs = join(root, 'docs', 'context');
  mkdirSync(docs, { recursive: true });
  writeFileSync(join(docs, 'INDEX.md'), '# Context\n\n- billing.md: read when changing billing\n');

  let context;
  try {
    await setupSafetyPlugin({
      location: { directory: root },
      tool: { hook() {} },
      session: {
        hook(name, callback) {
          assert.equal(name, 'context');
          context = callback;
        },
      },
    });
    const event = { system: [] };
    context(event);
    assert.match(event.system[0].text, /billing\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('verification stamps a clean unchanged commit and invalidates on changes', () => {
  const root = committedFixture();
  try {
    const result = verifyProject(root);
    assert.equal(result.ok, true, result.error);
    const config = readFileSync(join(root, '.dfwsc/config.json'));
    assert.equal(verificationStatus(root, config).ok, true);

    writeFileSync(join(root, 'changed.txt'), 'dirty\n');
    assert.match(verificationStatus(root, config).reason, /not clean/);
    assert.equal(verifyProject(root).ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('OpenCode verification gate blocks push until verify succeeds', async () => {
  const root = committedFixture();
  let before;
  try {
    await setupSafetyPlugin({
      location: { directory: root },
      tool: { hook(_name, callback) { before = callback; } },
      session: { hook() {} },
    });
    assert.throws(
      () => before({ tool: 'shell', input: { command: 'git push origin feature' } }),
      /dfwsc-safety:verification/,
    );
    assert.equal(verifyProject(root).ok, true);
    assert.doesNotThrow(
      () => before({ tool: 'shell', input: { command: 'git push origin feature' } }),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('linked-worktree detection distinguishes primary and linked checkouts', () => {
  const root = committedFixture();
  const linked = mkdtempSync(join(tmpdir(), 'dfwsc-stack-worktree-'));
  rmSync(linked, { recursive: true, force: true });
  try {
    git(root, 'worktree', 'add', '-b', 'test-linked', linked);
    assert.equal(isPrimaryCheckout(root), true);
    assert.equal(isPrimaryCheckout(linked), false);
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', linked], { cwd: root });
    rmSync(linked, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test('OpenCode worktree gate blocks primary edits and allows linked-worktree edits', async () => {
  const root = committedFixture();
  const linked = mkdtempSync(join(tmpdir(), 'dfwsc-stack-worktree-gate-'));
  rmSync(linked, { recursive: true, force: true });
  try {
    const configPath = join(root, '.dfwsc/config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.safety.requireLinkedWorktree = true;
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    git(root, 'add', configPath);
    git(root, 'commit', '-m', 'require linked worktrees');
    git(root, 'worktree', 'add', '-b', 'test-worktree-gate', linked);

    let primaryBefore;
    await setupSafetyPlugin({
      location: { directory: root },
      tool: { hook(_name, callback) { primaryBefore = callback; } },
      session: { hook() {} },
    });
    assert.throws(
      () => primaryBefore({ tool: 'edit', input: { path: join(root, 'package.json') } }),
      /dfwsc-safety:worktree/,
    );
    assert.throws(
      () => primaryBefore({ tool: 'shell', input: { command: 'git add package.json' } }),
      /dfwsc-safety:worktree/,
    );

    let linkedBefore;
    await setupSafetyPlugin({
      location: { directory: linked },
      tool: { hook(_name, callback) { linkedBefore = callback; } },
      session: { hook() {} },
    });
    assert.doesNotThrow(
      () => linkedBefore({ tool: 'edit', input: { path: join(linked, 'package.json') } }),
    );
    assert.doesNotThrow(
      () => linkedBefore({ tool: 'shell', input: { command: 'git add package.json' } }),
    );
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', linked], { cwd: root });
    rmSync(linked, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test('install refuses to overwrite a customized managed file', () => {
  const root = fixture();
  try {
    installProject(root);
    const command = join(root, '.opencode/commands/dfwsc.md');
    writeFileSync(command, 'custom command\n');
    const result = installProject(root);
    assert.equal(result.ok, false);
    assert.ok(result.conflicts.some(({ path }) => path === '.opencode/commands/dfwsc.md'));
    assert.equal(readFileSync(command, 'utf8'), 'custom command\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('uninstall preserves project config and modified files', () => {
  const root = fixture();
  try {
    installProject(root);
    const command = join(root, '.opencode/commands/dfwsc.md');
    writeFileSync(command, 'custom command\n');
    const result = uninstallProject(root);
    assert.equal(result.ok, true);
    assert.equal(readFileSync(command, 'utf8'), 'custom command\n');
    assert.ok(readFileSync(join(root, '.dfwsc/config.json'), 'utf8'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
