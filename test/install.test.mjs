import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
