import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { patchFilePaths } from '../templates/.opencode/plugins/dfwsc-safety/lib/core.mjs';
import plugin from '../templates/.opencode/plugins/dfwsc-safety/index.js';

const sh = (cwd, ...args) => assert.equal(spawnSync('git', args, { cwd, encoding: 'utf8' }).status, 0, args.join(' '));

async function harness(directory) {
  const hooks = [];
  await plugin.setup({
    location: { directory },
    tool: { hook: async (name, cb) => { hooks.push([name, cb]); return { dispose: async () => {} }; } },
    session: { hook: async () => ({ dispose: async () => {} }), get: async () => ({ data: {} }) },
  });
  return async (event) => {
    try {
      for (const [name, cb] of hooks) if (name === 'execute.before') await cb(event);
      return null;
    } catch (error) { return error.message; }
  };
}

// primary checkout with requireLinkedWorktree plus a sibling linked worktree
function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-oc-')));
  const primary = join(base, 'primary');
  mkdirSync(join(primary, '.dfwsc'), { recursive: true });
  writeFileSync(join(primary, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety: { requireLinkedWorktree: true } }));
  sh(primary, 'init', '-q');
  sh(primary, 'config', 'user.name', 't');
  sh(primary, 'config', 'user.email', 't@example.invalid');
  sh(primary, 'add', '.');
  sh(primary, 'commit', '-q', '-m', 'x');
  const linked = join(base, 'linked');
  sh(primary, 'worktree', 'add', '-q', '-b', 'feat', linked);
  return { base, primary, linked };
}

test('shell: workdir (absolute or relative to the session dir) decides the worktree gate; absent means the session dir', async () => {
  const { base, primary, linked } = fixture();
  try {
    const run = await harness(primary);
    for (const tool of ['shell', 'bash']) {
      assert.equal(await run({ tool, input: { command: 'git commit -m x', workdir: linked } }), null, 'absolute workdir');
      assert.equal(await run({ tool, input: { command: 'git commit -m x', workdir: '../linked' } }), null, 'relative workdir');
      assert.equal(await run({ tool, input: { command: 'git commit -m x', cwd: linked } }), null, 'cwd alias');
      assert.match(await run({ tool, input: { command: 'git commit -m x' } }), /^\[dfwsc-safety:worktree\] Mutating Git commands must run in a linked worktree/);
      assert.match(await run({ tool, input: { command: 'git commit -m x', workdir: primary } }), /dfwsc-safety:worktree/);
    }
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('edit/write: path or filePath is gated; patch paths come from patchText', async () => {
  const { base, primary, linked } = fixture();
  try {
    const run = await harness(primary);
    for (const tool of ['edit', 'write']) {
      for (const key of ['path', 'filePath']) {
        assert.equal(await run({ tool, input: { [key]: join(linked, 'a.txt') } }), null, `${tool} ${key} linked`);
        assert.match(await run({ tool, input: { [key]: join(primary, 'a.txt') } }), /^\[dfwsc-safety:worktree\] File edits must run in a linked worktree/, `${tool} ${key} primary`);
      }
    }
    const patch = (file) => `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch\n`;
    assert.equal(await run({ tool: 'patch', input: { patchText: patch(join(linked, 'n.txt')) } }), null);
    assert.match(await run({ tool: 'patch', input: { patchText: patch(join(primary, 'n.txt')) } }), /dfwsc-safety:worktree/);
    assert.match(await run({ tool: 'patch', input: { patchText: patch('n.txt') } }), /dfwsc-safety:worktree/, 'relative resolves to session dir');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('malformed config: mutating git and gh pr are denied naming the config path; other commands pass', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-oc-bad-')));
  try {
    sh(base, 'init', '-q');
    mkdirSync(join(base, '.dfwsc'));
    writeFileSync(join(base, '.dfwsc/config.json'), '{ nope');
    const run = await harness(base);
    for (const command of ['git commit -m x', 'git push origin f', 'git stash', 'git branch -d x', 'git switch x', 'gh pr create']) {
      assert.match(await run({ tool: 'shell', input: { command } }), /^\[dfwsc-safety:config\] .*\.dfwsc\/config\.json/, command);
    }
    assert.match(await run({ tool: 'shell', input: { command: 'git branch -D x' } }), /dfwsc-safety:branch-delete/, 'static rule keeps precedence');
    for (const command of ['ls', 'git status', 'git diff', 'gh issue list']) assert.equal(await run({ tool: 'shell', input: { command } }), null, command);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('linked worktree as the session directory: config resolves from the main worktree and gates apply', async () => {
  const { base, linked, primary } = fixture();
  try {
    // config is only committed in primary; remove it from the linked tree to force the main-root fallback
    rmSync(join(linked, '.dfwsc'), { recursive: true, force: true });
    const run = await harness(linked);
    assert.match(await run({ tool: 'shell', input: { command: 'git push --force origin x' } }), /dfwsc-safety/);
    assert.match(await run({ tool: 'edit', input: { path: join(primary, 'a.txt') } }), /dfwsc-safety:worktree/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('config is resolved per event from the workdir and reloads when the file changes', async () => {
  const { base, primary, linked } = fixture();
  try {
    const run = await harness(base);
    assert.match(await run({ tool: 'shell', input: { command: 'git commit -m x', workdir: primary } }), /dfwsc-safety:worktree/);
    assert.equal(await run({ tool: 'shell', input: { command: 'git commit -m x', workdir: linked } }), null);
    writeFileSync(join(primary, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety: {} }));
    assert.equal(await run({ tool: 'shell', input: { command: 'git commit -m x', workdir: primary } }), null);
    writeFileSync(join(primary, '.dfwsc/config.json'), '{ nope');
    assert.match(await run({ tool: 'shell', input: { command: 'gh -R o/r pr create', workdir: primary } }), /malformed/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('no session directory and no workdir: falls back to process.cwd()', async () => {
  const { base, primary } = fixture();
  const before = process.cwd();
  try {
    process.chdir(primary);
    const run = await harness(undefined);
    assert.match(await run({ tool: 'shell', input: { command: 'git commit -m x' } }), /dfwsc-safety:worktree/);
  } finally { process.chdir(before); rmSync(base, { recursive: true, force: true }); }
});

test('patch: every path, including Move to targets, is resolved against cwd', () => {
  const patchText = '*** Begin Patch\n*** Add File: n.txt\n*** Update File: a.txt\n*** Move to: moved/b.txt\n@@\n-a\n+b\n*** Delete File: /abs/c.txt\n*** End Patch\n';
  assert.deepEqual(patchFilePaths(patchText, '/w'), ['/w/n.txt', '/w/a.txt', '/w/moved/b.txt', '/abs/c.txt']);
});

test('patch tool through the plugin still runs the edit gate on the first path', async () => {
  const { base, primary, linked } = fixture();
  try {
    const run = await harness(linked);
    const patchText = `*** Begin Patch\n*** Update File: ${join(primary, 'a.txt')}\n*** Move to: ${join(linked, 'b.txt')}\n@@\n-a\n+b\n*** End Patch\n`;
    assert.match(await run({ tool: 'patch', input: { patchText } }), /dfwsc-safety:worktree/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
