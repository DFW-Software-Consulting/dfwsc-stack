import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { doctorProject, installProject, uninstallProject, verifyProject } from '../scripts/install.mjs';
import dfwscSafety from '../templates/.opencode/plugins/dfwsc-safety/index.js';
import {
  inspectCommand,
  inspectPublicText,
  inspectSharedDatabase,
  inspectSubagent,
  verificationStatus,
} from '../templates/.opencode/plugins/dfwsc-safety/lib/core.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-stack-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    scripts: { lint: 'node -e ""', test: 'node -e ""' },
  }));
  return root;
}

function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commitAll(root) {
  git(root, 'init');
  git(root, 'config', 'user.name', 'DFWSC Stack Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'test fixture');
}

test('dry run reports files without writing them', () => {
  const root = fixture();
  try {
    const result = installProject(root, { dryRun: true });
    assert.equal(result.ok, true);
    assert.ok(result.changes.some(({ path }) => path === '.opencode/commands/dfwsc.md'));
    assert.ok(result.changes.some(({ path }) => path === '.claude/skills/dfwsc/SKILL.md'));
    assert.ok(result.changes.some(({ path }) => path === '.agents/skills/dfwsc/SKILL.md'));
    assert.ok(result.changes.some(({ path }) => path === '.codex/agents/dfwsc-reviewer.toml'));
    assert.equal(doctorProject(root).ok, false);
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
    assert.equal(config.safety.requireVerificationBeforePush, true);
    assert.equal(
      readFileSync(join(root, '.opencode/skills/dfwsc/SKILL.md'), 'utf8'),
      readFileSync(join(root, '.claude/skills/dfwsc/SKILL.md'), 'utf8'),
    );
    assert.equal(
      readFileSync(join(root, '.opencode/skills/dfwsc/SKILL.md'), 'utf8'),
      readFileSync(join(root, '.agents/skills/dfwsc/SKILL.md'), 'utf8'),
    );
    assert.equal(doctorProject(root).ok, true);
  } finally {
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

test('verify runs configured checks and writes a stamp for a clean commit', () => {
  const root = fixture();
  try {
    assert.equal(installProject(root).ok, true);
    commitAll(root);
    const result = verifyProject(root);
    assert.equal(result.ok, true);
    assert.deepEqual(result.checks.map(({ command, ok }) => ({ command, ok })), [
      { command: 'npm run lint', ok: true },
      { command: 'npm run test', ok: true },
    ]);
    assert.ok(result.stamp);
    const config = readFileSync(join(root, '.dfwsc/config.json'));
    assert.equal(verificationStatus(root, config).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('verify refuses to stamp a dirty working tree', () => {
  const root = fixture();
  try {
    assert.equal(installProject(root).ok, true);
    commitAll(root);
    writeFileSync(join(root, 'changed.txt'), 'dirty\n');
    const result = verifyProject(root);
    assert.equal(result.ok, false);
    assert.match(result.error, /working tree is not clean/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('OpenCode safety helpers reject unsafe operations', () => {
  assert.equal(inspectCommand('git push --force origin feature').id, 'force-push');
  assert.equal(inspectCommand('git status'), null);
  assert.equal(inspectCommand('git commit -m "fixture"\njq -n "{}"'), null);
  assert.equal(inspectCommand('git commit -m "fixture" \\\n+--no-verify').id, 'hook-bypass');
  assert.equal(inspectPublicText('gh pr create --body "contact me@example.com"', {}), 'email');
  assert.equal(inspectPublicText('gh pr create --body "safe"\nprintf "me@example.com"'), null);
  assert.equal(
    inspectSharedDatabase('supabase_execute_sql', { query: 'DELETE FROM users' }, {}),
    'unbounded-write',
  );
  assert.equal(
    inspectSubagent('subagent', { prompt: 'Do the task' }, { requireAcceptanceCriteria: true }),
    'acceptance-criteria-required',
  );
});

test('OpenCode safety plugin sets up through the client-neutral server API', async () => {
  const root = fixture();
  try {
    assert.equal(installProject(root).ok, true);
    const hooks = new Map();
    await dfwscSafety.setup({
      location: { directory: root },
      tool: {
        hook: async (name, callback) => {
          hooks.set(`tool:${name}`, callback);
          return { dispose: async () => {} };
        },
      },
      session: {
        hook: async (name, callback) => {
          hooks.set(`session:${name}`, callback);
          return { dispose: async () => {} };
        },
      },
    });

    const before = hooks.get('tool:execute.before');
    assert.equal(typeof before, 'function');
    assert.equal(hooks.has('session:context'), false);
    await before({ tool: 'shell', input: { command: 'git status', cwd: root } });
    assert.throws(
      () => before({ tool: 'shell', input: { command: 'git push origin feature', cwd: root } }),
      /dfwsc-safety:verification/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Disposable end to end: the real installer, the real CLI verify (the only stamp writer) and the
// installed OpenCode plugin. The remote is a local bare repository; nothing leaves the machine.
// Head/dirty/config-hash stamp reasons are pinned in gates-core and verificationStatus tests.
test('ship gate end to end: only the CLI verify on a clean commit produces a stamp the installed plugin accepts', async () => {
  const root = realpathSync(fixture());
  const remote = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-remote-')));
  const cli = (...args) => {
    const run = spawnSync(process.execPath, [join(import.meta.dirname, '../bin/dfwsc-stack.mjs'), ...args, '--target', root], { encoding: 'utf8' });
    return { status: run.status, result: JSON.parse(run.stdout) };
  };
  const stampPath = () => git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'dfwsc-verification.json');
  try {
    // The installed plugin is ESM; mark the fixture as a module package so Node imports it quietly.
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ ...pkg, type: 'module' }));
    assert.equal(cli('init').status, 0);
    commitAll(root);
    git(root, 'switch', '-q', '-c', 'feat');
    git(remote, 'init', '-q', '--bare');
    git(root, 'remote', 'add', 'origin', remote);
    const { default: installedPlugin } = await import(pathToFileURL(join(root, '.opencode/plugins/dfwsc-safety/index.js')));
    const hooks = new Map();
    await installedPlugin.setup({
      location: { directory: root },
      tool: { hook: async (name, cb) => { hooks.set(name, cb); return { dispose: async () => {} }; } },
      session: { hook: async () => ({ dispose: async () => {} }), get: async () => ({ data: {} }) },
    });
    const gate = async (command) => {
      try { await hooks.get('execute.before')({ tool: 'shell', input: { command, cwd: root } }); return null; } catch (error) { return error.message; }
    };
    const push = 'git push -u origin feat';

    // Pre-commit evidence: the configured commands pass when run directly, and verify passes its checks
    // on a dirty tree, but neither writes a stamp.
    writeFileSync(join(root, 'work.txt'), 'uncommitted\n');
    assert.equal(spawnSync('npm', ['run', 'test'], { cwd: root, encoding: 'utf8' }).status, 0);
    const dirty = cli('verify');
    assert.equal(dirty.status, 1);
    assert.ok(dirty.result.checks.every(({ ok }) => ok), 'checks themselves passed');
    assert.match(dirty.result.error, /working tree is not clean/);
    assert.equal(existsSync(stampPath()), false);
    assert.match(await gate(push), /dfwsc-safety:verification\] The working tree is not clean/);
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'work');
    assert.match(await gate(push), /dfwsc-safety:verification\] No verification stamp exists/, 'committed but never verified');
    assert.match(await gate('gh pr create --title t --body b'), /No verification stamp exists/);

    // Post-commit: the CLI stamps the clean HEAD and the installed plugin accepts the push and PR.
    const clean = cli('verify');
    assert.equal(clean.status, 0, JSON.stringify(clean.result));
    assert.equal(clean.result.stamp, stampPath());
    assert.equal(JSON.parse(readFileSync(stampPath(), 'utf8')).head, git(root, 'rev-parse', 'HEAD'));
    assert.equal(await gate(push), null);
    // A matching stamp satisfies only the verification gate: force push and the PR gate still apply.
    assert.match(await gate('git push --force origin feat'), /dfwsc-safety:force-push/);
    assert.match(await gate('gh pr create --title t --body b'), /^\[dfwsc-safety:pr\] Branch "feat" has no upstream/);
    assert.equal(spawnSync('git', ['push', '-q', '-u', 'origin', 'feat'], { cwd: root, encoding: 'utf8' }).status, 0);
    assert.equal(git(remote, 'rev-parse', 'feat'), git(root, 'rev-parse', 'HEAD'));
    assert.equal(await gate('gh pr create --title t --body b'), null);

    // A later fix commit needs a fresh verify.
    writeFileSync(join(root, 'fix.txt'), 'fix\n');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'fix');
    assert.match(await gate(push), /current commit has not been verified/);

    // Failing checks: verify reports the failure, removes the stamp, and the gate stays closed.
    const configPath = join(root, '.dfwsc/config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.verification.commands = ['node -e "process.exit(3)"'];
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'failing check');
    const failed = cli('verify');
    assert.equal(failed.status, 1);
    assert.deepEqual(failed.result.checks.map(({ ok, status }) => ({ ok, status })), [{ ok: false, status: 3 }]);
    assert.equal(existsSync(stampPath()), false);
    assert.match(await gate(push), /No verification stamp exists/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(remote, { recursive: true, force: true });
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
