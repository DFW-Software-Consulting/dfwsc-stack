import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { evaluate } from '../templates/.dfwsc/hooks/lib/core.mjs';

const hook = resolve(import.meta.dirname, '../templates/.dfwsc/hooks/dfwsc-hook.mjs');

function tmp() {
  return realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-plat-')));
}

function repo(branch) {
  const root = tmp();
  const run = (...a) => assert.equal(spawnSync('git', a, { cwd: root, encoding: 'utf8' }).status, 0);
  run('init', '-q', '-b', branch);
  return root;
}

const shellEvent = (root, command) => ({ kind: 'shell', tool: 'bash', input: { command }, cwd: root, directory: root });
const config = (safety) => ({ content: '{}', value: { safety } });

for (const command of ['git push', 'git push origin', 'git push origin HEAD']) {
  test(`evaluate: "${command}" with no refspec is denied on main and not by that rule on feature/x`, () => {
    const main = repo('main');
    const feat = repo('feature/x');
    try {
      const denied = evaluate(shellEvent(main, command));
      assert.equal(denied.decision, 'deny');
      assert.equal(denied.gate, 'default-branch-push');
      assert.notEqual(evaluate(shellEvent(feat, command)).gate, 'default-branch-push');
    } finally { rmSync(main, { recursive: true, force: true }); rmSync(feat, { recursive: true, force: true }); }
  });
}

test('claude host: bare git push on main is denied through the entrypoint', () => {
  const root = repo('main');
  try {
    const result = spawnSync('node', [hook, 'claude'], {
      cwd: root, encoding: 'utf8',
      input: JSON.stringify({ cwd: root, tool_name: 'Bash', tool_input: { command: 'git push' }, hook_event_name: 'PreToolUse', session_id: 's1' }),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ------------------------------------------------------------ edit-gate scope
const editEvent = (directory, input, cwd = directory) => ({ kind: 'tool', tool: 'write', input, cwd, directory });
const gated = config({ requireLinkedWorktree: true });

test('edit gate: a file outside any git repository is allowed', () => {
  const root = repo('main');
  const plain = tmp();
  try {
    const out = evaluate(editEvent(root, { filePath: join(plain, 'scratch.txt') }), { config: gated });
    assert.equal(out.decision, 'allow', out.reason);
    const nested = evaluate(editEvent(root, { filePath: join(plain, 'new/dir/scratch.txt') }), { config: gated });
    assert.equal(nested.decision, 'allow', nested.reason);
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(plain, { recursive: true, force: true }); }
});

test('edit gate: a new directory inside a primary checkout is denied, even beside an allowed path', () => {
  const root = repo('main');
  const plain = tmp();
  try {
    const out = evaluate(editEvent(root, { filePath: join(root, 'newdir/x.txt') }), { config: gated });
    assert.equal(out.decision, 'deny');
    const multi = evaluate(editEvent(root, { paths: [join(plain, 'a.txt'), join(root, 'newdir/x.txt')] }), { config: gated });
    assert.equal(multi.decision, 'deny');
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(plain, { recursive: true, force: true }); }
});

test('edit gate: a path in a linked worktree is allowed', () => {
  const root = repo('main');
  const parent = tmp();
  const linked = join(parent, 'linked');
  try {
    writeFileSync(join(root, 'f'), '1');
    spawnSync('git', ['add', '.'], { cwd: root });
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'x'], { cwd: root });
    assert.equal(spawnSync('git', ['worktree', 'add', '-q', '-b', 'feat/y', linked], { cwd: root }).status, 0);
    mkdirSync(join(linked, 'sub'));
    const out = evaluate(editEvent(linked, { filePath: join(linked, 'sub/new/x.txt') }), { config: gated });
    assert.equal(out.decision, 'allow', out.reason);
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(parent, { recursive: true, force: true }); }
});
