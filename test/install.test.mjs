import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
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

// Linked-worktree verify: .dfwsc is untracked in the main checkout, so a linked worktree has no config of its own.
const cli = join(import.meta.dirname, '..', 'bin', 'dfwsc-stack.mjs');

function runVerify(target) {
  const run = spawnSync(process.execPath, [cli, 'verify', '--target', target], { encoding: 'utf8' });
  return { status: run.status, result: JSON.parse(run.stdout) };
}

// Main checkout with an untracked .dfwsc config and one commit, plus a linked worktree of it.
function worktreeFixture(commands = ['node -e ""']) {
  const base = mkdtempSync(join(tmpdir(), 'dfwsc-stack-wt-'));
  const main = join(base, 'main');
  const linked = join(base, 'linked');
  mkdirSync(main);
  writeFileSync(join(main, 'package.json'), '{}\n');
  writeFileSync(join(main, '.gitignore'), '.dfwsc/\n');
  git(main, 'init');
  git(main, 'config', 'user.name', 'DFWSC Stack Test');
  git(main, 'config', 'user.email', 'test@example.invalid');
  git(main, 'add', '.');
  git(main, 'commit', '-m', 'fixture');
  mkdirSync(join(main, '.dfwsc'));
  const config = Buffer.from(`${JSON.stringify({ verification: { commands }, safety: { requireVerificationBeforePush: true } }, null, 2)}\n`);
  writeFileSync(join(main, '.dfwsc/config.json'), config);
  git(main, 'worktree', 'add', '-b', 'wt', linked);
  return { base, main, linked, config };
}

test('verify in a linked worktree uses the main checkout config and the hook accepts the stamp', () => {
  const { base, main, linked, config } = worktreeFixture();
  try {
    const { status, result } = runVerify(linked);
    assert.equal(result.error, undefined);
    assert.equal(status, 0);
    assert.equal(result.ok, true);
    assert.equal(result.configSource, join(realpathSync(main), '.dfwsc/config.json'));
    const stampPath = git(linked, 'rev-parse', '--path-format=absolute', '--git-path', 'dfwsc-verification.json');
    assert.equal(result.stamp, stampPath);
    const stamp = JSON.parse(readFileSync(stampPath, 'utf8'));
    assert.equal(stamp.head, git(linked, 'rev-parse', 'HEAD'));
    assert.equal(stamp.configHash, createHash('sha256').update(config).digest('hex'));
    assert.equal(verificationStatus(linked, config).ok, true);
    assert.equal(existsSync(join(realpathSync(main), '.git', 'dfwsc-verification.json')), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('verify without any config still fails in a plain checkout', () => {
  const root = fixture();
  try {
    commitAll(root);
    const { status, result } = runVerify(root);
    assert.equal(status, 1);
    assert.equal(result.ok, false);
    assert.match(result.error, /Missing \.dfwsc\/config\.json/);
    assert.equal(result.stamp, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('verify in a linked worktree still refuses a dirty tree', () => {
  const { base, linked } = worktreeFixture();
  try {
    writeFileSync(join(linked, 'changed.txt'), 'dirty\n');
    const { result } = runVerify(linked);
    assert.equal(result.ok, false);
    assert.match(result.error, /working tree is not clean/i);
    assert.equal(result.stamp, null);
    assert.equal(existsSync(git(linked, 'rev-parse', '--path-format=absolute', '--git-path', 'dfwsc-verification.json')), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a failing command in a linked worktree removes the stamp', () => {
  const { base, linked } = worktreeFixture(['node -e "process.exit(1)"']);
  try {
    const stampPath = git(linked, 'rev-parse', '--path-format=absolute', '--git-path', 'dfwsc-verification.json');
    writeFileSync(stampPath, '{}');
    const { status, result } = runVerify(linked);
    assert.equal(status, 1);
    assert.equal(result.ok, false);
    assert.equal(result.checks[0].ok, false);
    assert.equal(existsSync(stampPath), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a linked worktree with its own config uses it, not the main checkout', () => {
  const { base, main, linked } = worktreeFixture(['node -e "process.exit(1)"']);
  try {
    mkdirSync(join(linked, '.dfwsc'));
    const own = Buffer.from(`${JSON.stringify({ verification: { commands: ['node -e ""'] } }, null, 2)}\n`);
    writeFileSync(join(linked, '.dfwsc/config.json'), own);
    git(linked, 'add', '-f', '.dfwsc/config.json');
    git(linked, 'commit', '-m', 'own config');
    const { result } = runVerify(linked);
    assert.equal(result.error, undefined);
    assert.equal(result.ok, true);
    assert.equal(result.configSource, undefined);
    assert.deepEqual(result.checks.map(({ command }) => command), ['node -e ""']);
    const stamp = JSON.parse(readFileSync(result.stamp, 'utf8'));
    assert.deepEqual(stamp.commands, ['node -e ""']);
    assert.equal(stamp.configHash, createHash('sha256').update(own).digest('hex'));
    assert.equal(verificationStatus(linked, own).ok, true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('verify on a subdirectory of a linked worktree with its own config does not use the main checkout config', () => {
  const { base, linked } = worktreeFixture(['node -e "process.exit(1)"']);
  try {
    writeFileSync(join(linked, '.dfwsc-own'), '');
    mkdirSync(join(linked, '.dfwsc'));
    writeFileSync(join(linked, '.dfwsc/config.json'), `${JSON.stringify({ verification: { commands: ['node -e ""'] } })}\n`);
    git(linked, 'add', '-f', '.dfwsc/config.json', '.dfwsc-own');
    git(linked, 'commit', '-m', 'own config');
    mkdirSync(join(linked, 'sub'));
    const { status, result } = runVerify(join(linked, 'sub'));
    assert.equal(status, 1);
    assert.equal(result.ok, false);
    assert.match(result.error, /Missing \.dfwsc\/config\.json/);
    assert.equal(result.configSource, undefined);
    assert.deepEqual(result.checks, []);
    assert.equal(existsSync(git(linked, 'rev-parse', '--path-format=absolute', '--git-path', 'dfwsc-verification.json')), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('verify on a subdirectory of a linked worktree with no config does not fall back', () => {
  const { base, linked } = worktreeFixture();
  try {
    mkdirSync(join(linked, 'sub'));
    const { status, result } = runVerify(join(linked, 'sub'));
    assert.equal(status, 1);
    assert.equal(result.ok, false);
    assert.match(result.error, /Missing \.dfwsc\/config\.json/);
    assert.equal(result.configSource, undefined);
    assert.equal(existsSync(git(linked, 'rev-parse', '--path-format=absolute', '--git-path', 'dfwsc-verification.json')), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
