// Regression tests for the cross-platform gate hardening round.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { evaluate, inspectCommand } from '../templates/.dfwsc/hooks/lib/core.mjs';
import { loadConfig } from '../templates/.dfwsc/hooks/lib/config.mjs';

const templates = resolve(import.meta.dirname, '../templates');
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const rm = (...dirs) => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); };

// 1. symlinked project path must not skip main()
for (const host of ['claude', 'codex']) {
  test(`symlink: ${host} hook run through a symlinked path still denies a force push`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'dfwsc-link-')); // deliberately not realpathed
    try {
      symlinkSync(templates, join(dir, 'tlink'));
      const payload = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push --force origin main' }, cwd: '/tmp' });
      const r = spawnSync('node', [join(dir, 'tlink/.dfwsc/hooks/dfwsc-hook.mjs'), host, 'PreToolUse'], { input: payload, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
    } finally { rm(dir); }
  });
}

// 2. hook bypass on merge / rebase / am
test('hook-bypass: --no-verify (and abbreviations) on merge, rebase and am are denied', () => {
  for (const cmd of ['git merge --no-verify x', 'git rebase --no-verify main', 'git am --no-verify p.patch', 'git merge --no-ver x', 'git -C . rebase --no-v main']) {
    assert.equal(inspectCommand(cmd)?.id, 'hook-bypass', cmd);
  }
  assert.equal(inspectCommand('git merge --no-ff x'), null);
  assert.equal(inspectCommand('git rebase main'), null);
});

// 3. destructive long/short forms
test('destructive forms: clean, worktree remove and branch delete variants are denied', () => {
  const cases = {
    'git clean --force -d': 'git-clean', 'git clean -df': 'git-clean', 'git clean -fdx': 'git-clean', 'git clean -d --force': 'git-clean',
    'git worktree remove -f ../w': 'forced-worktree-removal', 'git worktree remove ../w -f': 'forced-worktree-removal',
    'git branch --delete --force x': 'branch-delete', 'git branch -fD x': 'branch-delete', 'git branch -Df x': 'branch-delete', 'git branch -D x': 'branch-delete',
  };
  for (const [cmd, id] of Object.entries(cases)) assert.equal(inspectCommand(cmd)?.id, id, cmd);
  assert.equal(inspectCommand('git clean -n'), null);
  assert.equal(inspectCommand('git branch -d x'), null);
});

test('worktree gate: git clean in the primary checkout is denied, in a linked worktree allowed', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-clean-')));
  try {
    const primary = join(base, 'primary');
    mkdirSync(join(primary, '.dfwsc'), { recursive: true });
    writeFileSync(join(primary, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety: { requireLinkedWorktree: true } }));
    git(primary, 'init', '-q', '-b', 'main');
    git(primary, 'config', 'user.name', 't'); git(primary, 'config', 'user.email', 't@example.invalid');
    git(primary, 'add', '.'); git(primary, 'commit', '-q', '-m', 'x');
    const linked = join(base, 'linked');
    git(primary, 'worktree', 'add', '-q', '-b', 'feat', linked);
    const run = (cwd) => evaluate({ kind: 'shell', tool: 'shell', input: { command: 'git clean -n' }, cwd, directory: primary }, { config: loadConfig(primary, cwd) });
    assert.equal(run(primary).gate, 'worktree');
    assert.equal(run(linked).decision, 'allow');
  } finally { rm(base); }
});

// 4. secrets: git add -f of an ignored file in the same command
test('secrets: git add -f of an ignored .env followed by commit in one command is denied', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-sec-')));
  try {
    mkdirSync(join(root, '.dfwsc'));
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety: { secrets: { enabled: true } } }));
    writeFileSync(join(root, '.gitignore'), '.env\n');
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.name', 't'); git(root, 'config', 'user.email', 't@example.invalid');
    git(root, 'add', '.'); git(root, 'commit', '-q', '-m', 'x');
    writeFileSync(join(root, '.env'), 'A=1\n');
    const run = (command) => evaluate({ kind: 'shell', tool: 'shell', input: { command }, cwd: root, directory: root }, { config: loadConfig(root) });
    for (const c of ['git add -f .env && git commit -m x', 'git add --force .env && git commit -m x', 'git add -A -f && git commit -m x']) {
      assert.equal(run(c).gate, 'secrets', c);
    }
    assert.equal(run('git add . && git commit -m x').decision, 'allow'); // ignored file stays ignored
  } finally { rm(root); }
});

// 5. config
test('config: a non-object root is malformed', () => {
  for (const body of ['[]', '"x"', '0', 'null']) {
    const root = mkdtempSync(join(tmpdir(), 'dfwsc-cfg-'));
    try {
      mkdirSync(join(root, '.dfwsc'));
      writeFileSync(join(root, '.dfwsc/config.json'), body);
      const config = loadConfig(root);
      assert.equal(config.malformed, true, body);
      const r = evaluate({ kind: 'shell', tool: 'shell', input: { command: 'git commit -m x' }, cwd: root, directory: root }, { config });
      assert.equal(r.gate, 'config', body);
    } finally { rm(root); }
  }
});

test('config: a malformed config at the cwd toplevel is not shadowed by a valid main-root config', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-shadow-')));
  try {
    const primary = join(base, 'primary');
    mkdirSync(join(primary, '.dfwsc'), { recursive: true });
    writeFileSync(join(primary, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1 }));
    git(primary, 'init', '-q', '-b', 'main');
    git(primary, 'config', 'user.name', 't'); git(primary, 'config', 'user.email', 't@example.invalid');
    git(primary, 'add', '.'); git(primary, 'commit', '-q', '-m', 'x');
    const linked = join(base, 'linked');
    git(primary, 'worktree', 'add', '-q', '-b', 'feat', linked);
    writeFileSync(join(linked, '.dfwsc/config.json'), '{ nope');
    const config = loadConfig(primary, linked);
    assert.equal(config.malformed, true);
    assert.equal(config.path, join(linked, '.dfwsc/config.json'));
  } finally { rm(base); }
});

// 6. OpenCode plugin survives a broken lib
async function harness(index, directory) {
  const hooks = [];
  const plugin = (await import(index)).default;
  await plugin.setup({
    location: { directory },
    tool: { hook: async (name, cb) => { hooks.push([name, cb]); return { dispose: async () => {} }; } },
    session: { hook: async () => ({ dispose: async () => {} }), get: async () => ({ data: {} }) },
  });
  return async (event) => {
    try { for (const [n, cb] of hooks) if (n === 'execute.before') await cb(event); return null; } catch (e) { return e.message; }
  };
}

test('opencode: a broken lib file still loads the plugin and denies git/gh shell input, allowing the rest', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dfwsc-oc-broken-'));
  try {
    const copy = join(dir, 'dfwsc-safety');
    cpSync(join(templates, '.opencode/plugins/dfwsc-safety'), copy, { recursive: true });
    writeFileSync(join(copy, 'lib/core.mjs'), 'export const x = ;\n');
    const run = await harness(join(copy, 'index.js'), dir);
    assert.match(await run({ tool: 'shell', input: { command: 'git status' } }), /dfwsc-safety/);
    assert.match(await run({ tool: 'bash', input: { command: 'gh pr create' } }), /dfwsc-safety/);
    assert.equal(await run({ tool: 'shell', input: { command: 'ls -la' } }), null);
    assert.equal(await run({ tool: 'edit', input: { path: 'a.txt' } }), null);
  } finally { rm(dir); }
});
