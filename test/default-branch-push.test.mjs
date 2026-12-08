import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inspectCommand } from '../templates/.dfwsc/hooks/lib/gates/command-rules.mjs';
import { evaluate } from '../templates/.dfwsc/hooks/lib/core.mjs';
import { defaultGit } from '../templates/.dfwsc/hooks/lib/git.mjs';
import plugin from '../templates/.opencode/plugins/dfwsc-safety/index.js';

// Probe stub: `head` maps remote name -> default branch (missing = unset); records the calls.
function probe({ head = {}, branch = 'feature/x' } = {}) {
  const calls = [];
  return {
    calls,
    currentBranch: () => branch,
    pushRemote: undefined,
    defaultBranch: (dir, remote) => { calls.push([dir, remote]); return head[remote] ?? null; },
  };
}
const id = (command, ctx) => inspectCommand(command, ctx)?.id ?? null;
const ctxOf = (git, extra = {}) => ({ cwd: '/w', git, ...extra });

test('(1) push of the remote default branch (coolify) is denied', () => {
  const git = probe({ head: { origin: 'coolify' } });
  assert.equal(id('git push origin coolify', ctxOf(git)), 'default-branch-push');
  assert.equal(id('git push origin feature/x', ctxOf(git)), null);
});

test('(2) HEAD:refs/heads/<default> is denied', () => {
  const git = probe({ head: { origin: 'coolify' } });
  assert.equal(id('git push origin HEAD:refs/heads/coolify', ctxOf(git)), 'default-branch-push');
  assert.equal(id('git push origin feature/x:coolify', ctxOf(git)), 'default-branch-push');
});

test('(3) bare git push while the current branch is the remote default is denied', () => {
  const git = probe({ head: { origin: 'coolify' }, branch: 'coolify' });
  assert.equal(id('git push', ctxOf(git)), 'default-branch-push');
  assert.equal(id('git push origin HEAD', ctxOf(git)), 'default-branch-push');
});

test('(4) --all and --mirror are denied', () => {
  const git = probe({ branch: 'feature/x' });
  for (const command of ['git push --all', 'git push --all origin', 'git push --mirror', 'git push --mirror origin']) {
    assert.equal(id(command, ctxOf(git)), 'default-branch-push', command);
  }
});

test('(5) default branch unknown: named push allowed, main still denied, feature bare push allowed', () => {
  const git = probe({ head: {} });
  assert.equal(id('git push origin coolify', ctxOf(git)), null);
  assert.equal(id('git push origin main', ctxOf(git)), 'default-branch-push');
  assert.equal(id('git push origin master', ctxOf(git)), 'default-branch-push');
  assert.equal(id('git push', ctxOf(git)), null);
});

test('(5b) a probe without defaultBranch is skipped silently', () => {
  assert.equal(id('git push origin coolify', ctxOf({ currentBranch: () => 'feature/x' })), null);
});

test('(6) protectedBranches adds to, and never replaces, main/master', () => {
  const git = probe();
  assert.equal(id('git push origin release', ctxOf(git, { protectedBranches: ['release'] })), 'default-branch-push');
  for (const list of [[], ['x']]) {
    assert.equal(id('git push origin main', ctxOf(git, { protectedBranches: list })), 'default-branch-push');
    assert.equal(id('git push origin master', ctxOf(git, { protectedBranches: list })), 'default-branch-push');
  }
  assert.equal(id('git push origin release', ctxOf(git, { protectedBranches: ['x'] })), null);
});

test('(7) malformed protectedBranches denies pushes with a clear message', () => {
  const git = probe();
  for (const bad of ['release', [''], [1], {}, ['ok', null]]) {
    const hit = inspectCommand('git push origin feature/x', ctxOf(git, { protectedBranches: bad }));
    assert.equal(hit?.id, 'default-branch-push', JSON.stringify(bad));
    assert.match(hit.message, /protectedBranches/);
  }
  const out = evaluate(
    { kind: 'shell', tool: 'bash', input: { command: 'git push origin feature/x' }, cwd: '/w', directory: '/w' },
    { config: { content: '{}', value: { safety: { protectedBranches: 'release' } } }, git: probe() },
  );
  assert.equal(out.decision, 'deny');
  assert.equal(out.gate, 'default-branch-push');
});

test('(8) remote names containing a slash are stripped exactly', () => {
  const git = probe({ head: { 'team/up': 'coolify' } });
  assert.equal(id('git push team/up coolify', ctxOf(git)), 'default-branch-push');
  assert.equal(id('git push team/up feature/x', ctxOf(git)), null);
  // the probe itself strips only the exact "<remote>/" prefix (real git below); here the remote reaches the probe whole
  assert.deepEqual(git.calls[0], ['/w', 'team/up']);
});

test('(9) a URL or path remote uses only main/master and config', () => {
  const git = probe({ head: { origin: 'coolify' } });
  for (const url of ['https://example.invalid/r.git', 'git@example.invalid:o/r.git', '../other', '/abs/other', 'C:\\repos\\other']) {
    assert.equal(id(`git push ${url} coolify`, ctxOf(git)), null, url);
    assert.equal(id(`git push ${url} main`, ctxOf(git)), 'default-branch-push', url);
    assert.equal(id(`git push ${url} release`, ctxOf(git, { protectedBranches: ['release'] })), 'default-branch-push', url);
  }
  assert.equal(git.calls.length, 0);
});

test('(10) git -C <dir> push resolves against <dir>, not cwd', () => {
  const git = probe({ head: { origin: 'coolify' } });
  assert.equal(id('git -C /elsewhere push origin coolify', ctxOf(git)), 'default-branch-push');
  assert.equal(git.calls[0][0], '/elsewhere');
});

test('(10b) unresolved seg.dir keeps the could-not-be-determined denial', () => {
  const hit = inspectCommand('cd $X && git push origin feature/x', ctxOf(probe()));
  assert.equal(hit?.id, 'default-branch-push');
});

test('(11) feature branches containing the default name are allowed', () => {
  const git = probe({ head: { origin: 'coolify' } });
  assert.equal(id('git push origin feature/coolify-fix', ctxOf(git)), null);
  assert.equal(id('git push -u origin fix/coolify', ctxOf(git)), null);
});

test('(5c) non-origin remote with unset HEAD falls back to the origin default', () => {
  const git = probe({ head: { origin: 'coolify' } });
  assert.equal(id('git push fork coolify', ctxOf(git)), 'default-branch-push');
});

// Real git
const sh = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};
function realRepo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-dbp-')));
  sh(root, 'init', '-q', '-b', 'feature/x');
  sh(root, 'config', 'user.name', 't');
  sh(root, 'config', 'user.email', 't@example.invalid');
  sh(root, 'commit', '-q', '--allow-empty', '-m', 'x');
  return root;
}

test('(12) real git: defaultBranch is null until the remote HEAD is set, then the branch name', () => {
  const root = realRepo();
  try {
    sh(root, 'remote', 'add', 'origin', 'https://example.invalid/r.git');
    sh(root, 'remote', 'add', 'team/up', 'https://example.invalid/s.git');
    assert.equal(defaultGit.defaultBranch(root, 'origin'), null);
    assert.equal(defaultGit.defaultBranch(root, 'nope'), null);
    sh(root, 'update-ref', 'refs/remotes/origin/coolify', 'HEAD');
    sh(root, 'remote', 'set-head', 'origin', 'coolify');
    assert.equal(defaultGit.defaultBranch(root, 'origin'), 'coolify');
    sh(root, 'update-ref', 'refs/remotes/team/up/release/v1', 'HEAD');
    sh(root, 'symbolic-ref', 'refs/remotes/team/up/HEAD', 'refs/remotes/team/up/release/v1');
    assert.equal(defaultGit.defaultBranch(root, 'team/up'), 'release/v1');
    const out = evaluate(
      { kind: 'shell', tool: 'bash', input: { command: 'git push origin coolify' }, cwd: root, directory: root },
      { config: { content: '{}', value: { safety: {} } } },
    );
    assert.equal(out.gate, 'default-branch-push');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('(13) OpenCode plugin denies a push to the remote default branch', async () => {
  const root = realRepo();
  try {
    mkdirSync(join(root, '.dfwsc'), { recursive: true });
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety: {} }));
    sh(root, 'remote', 'add', 'origin', 'https://example.invalid/r.git');
    sh(root, 'update-ref', 'refs/remotes/origin/coolify', 'HEAD');
    sh(root, 'remote', 'set-head', 'origin', 'coolify');
    const hooks = [];
    await plugin.setup({
      location: { directory: root },
      tool: { hook: async (name, cb) => { hooks.push([name, cb]); return { dispose: async () => {} }; } },
      session: { hook: async () => ({ dispose: async () => {} }), get: async () => ({ data: {} }) },
    });
    const run = async (command) => {
      try { for (const [n, cb] of hooks) if (n === 'execute.before') await cb({ tool: 'bash', input: { command } }); return null; }
      catch (error) { return error.message; }
    };
    assert.match(await run('git push origin coolify'), /default-branch-push/);
    assert.equal(await run('git push origin feature/x'), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- review round 2 ----
test('(14) wildcard / non-literal destinations are denied; heads/<b> and @ are normalised', () => {
  const git = probe({ head: { origin: 'coolify' }, branch: 'coolify' });
  for (const spec of ["'refs/heads/*:refs/heads/*'", "'*:*'", "'feature/*:refs/heads/*'", "'HEAD:refs/heads/co*'", "'x:refs/heads/[m]ain'", "'x:refs/heads/ma?n'"]) {
    assert.equal(id(`git push origin ${spec}`, ctxOf(probe({ head: { origin: 'coolify' } }))), 'default-branch-push', spec);
  }
  assert.equal(id('git push origin HEAD:heads/main', ctxOf(probe())), 'default-branch-push');
  assert.equal(id('git push origin x:heads/coolify', ctxOf(git)), 'default-branch-push');
  assert.equal(id('git push origin @', ctxOf(git)), 'default-branch-push');
  assert.equal(id('git push origin @', ctxOf(probe({ head: { origin: 'coolify' }, branch: 'feature/x' }))), null);
  assert.equal(id('git push origin feature/x', ctxOf(git)), null);
});

test('(15) unresolved dir: ~ and cd ~/repo pushes of feature branches are allowed', () => {
  const git = probe({ head: { origin: 'coolify' } });
  assert.equal(id('git -C ~/worktrees/x push origin feat', ctxOf(git)), null);
  assert.equal(id('cd ~/repo && git push origin feat', ctxOf(git)), null);
  assert.equal(id('git -C ~/worktrees/x push origin coolify', ctxOf(git)), 'default-branch-push');
});

test('(16) no probe needed: URL remote, --tags only and static main do not require a resolved dir', () => {
  const git = probe({ head: { origin: 'coolify' } });
  assert.equal(id('cd $X && git push https://example.invalid/r.git feat', ctxOf(git)), null);
  assert.equal(id('cd $X && git push origin --tags', ctxOf(git)), null);
  assert.equal(id('cd $X && git push origin main', ctxOf(git)), 'default-branch-push');
  assert.equal(id('cd $X && git push origin feat', ctxOf(git)), 'default-branch-push');
});

test('(17) unresolved-dir denial names the directory, not "push a literal feature branch"', () => {
  const hit = inspectCommand('cd $X && git push origin feat', ctxOf(probe()));
  assert.match(hit.message, /directory .*could not be resolved/i);
  assert.doesNotMatch(hit.message, /literal feature branch/);
  const bare = inspectCommand('cd $X && git push', ctxOf(probe()));
  assert.match(bare.message, /directory .*could not be resolved/i);
});

// Real git: push remote order
function remoteRepo() {
  const root = realRepo();
  for (const [name, head] of [['up', 'coolify'], ['origin', 'main'], ['pd', 'devel'], ['br', 'trunk']]) {
    sh(root, 'remote', 'add', name, 'https://example.invalid/r.git');
    sh(root, 'update-ref', `refs/remotes/${name}/${head}`, 'HEAD');
    sh(root, 'remote', 'set-head', name, head);
  }
  return root;
}
test('(18) real git: probed remote follows branch.pushRemote, remote.pushDefault, branch.remote, origin', () => {
  const root = remoteRepo();
  const run = (cmd) => evaluate(
    { kind: 'shell', tool: 'bash', input: { command: cmd }, cwd: root, directory: root },
    { config: { content: '{}', value: { safety: {} } } },
  ).gate ?? null;
  try {
    sh(root, 'checkout', '-q', '-B', 'devel');
    sh(root, 'checkout', '-q', '-B', 'work');
    const bare = () => run('git push');
    // pure fallback: origin, HEAD=main; branch 'work' is not protected
    assert.equal(bare(), null);
    // probing proven through a branch named like each remote's HEAD
    const onBranch = (b) => { sh(root, 'checkout', '-q', '-B', b); return bare(); };
    // origin only: branches coolify/devel/trunk unprotected, main protected
    assert.equal(onBranch('coolify'), null);
    assert.equal(onBranch('main'), 'default-branch-push');
    // branch.<b>.remote = up
    sh(root, 'config', 'branch.coolify.remote', 'up');
    assert.equal(onBranch('coolify'), 'default-branch-push');
    // remote.pushDefault = pd beats branch.remote
    sh(root, 'config', 'remote.pushDefault', 'pd');
    assert.equal(onBranch('coolify'), null);
    assert.equal(onBranch('devel'), 'default-branch-push');
    // branch.<b>.pushRemote = br beats pushDefault
    sh(root, 'config', 'branch.devel.pushRemote', 'br');
    assert.equal(onBranch('devel'), null);
    sh(root, 'config', 'branch.trunk.pushRemote', 'br');
    assert.equal(onBranch('trunk'), 'default-branch-push');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('(19) real git: an ambiguous short name (local branch origin/coolify) still resolves the default', () => {
  const root = realRepo();
  try {
    sh(root, 'remote', 'add', 'origin', 'https://example.invalid/r.git');
    sh(root, 'update-ref', 'refs/remotes/origin/coolify', 'HEAD');
    sh(root, 'remote', 'set-head', 'origin', 'coolify');
    sh(root, 'branch', 'origin/coolify');
    assert.equal(defaultGit.defaultBranch(root, 'origin'), 'coolify');
    const out = evaluate(
      { kind: 'shell', tool: 'bash', input: { command: 'git push origin coolify' }, cwd: root, directory: root },
      { config: { content: '{}', value: { safety: {} } } },
    );
    assert.equal(out.gate, 'default-branch-push');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('(20) probe error denies pushes that need the probe, naming the cause; unset HEAD stays allowed', () => {
  const boom = { currentBranch: () => 'feature/x', pushRemote: undefined, defaultBranch: () => { throw new Error('git timed out'); } };
  for (const command of ['git push origin feat', 'git push', 'git push origin HEAD']) {
    const hit = inspectCommand(command, ctxOf(boom));
    assert.equal(hit?.id, 'default-branch-push', command);
    assert.match(hit.message, /git timed out/, command);
    assert.doesNotMatch(hit.message, /literal feature branch/, command);
  }
  assert.equal(id('git push origin main', ctxOf(boom)), 'default-branch-push');
  assert.equal(id('git push https://example.invalid/r.git feat', ctxOf(boom)), null);
  assert.equal(id('git push origin --tags', ctxOf(boom)), null);
  assert.equal(id('git push origin feat', ctxOf(probe({ head: {} }))), null);
});

test('(21) real git: a missing directory (probe spawn error) is denied, not silently allowed', () => {
  assert.throws(() => defaultGit.defaultBranch('/definitely/not/a/dir', 'origin'));
  const out = evaluate(
    { kind: 'shell', tool: 'bash', input: { command: 'git push origin feat' }, cwd: '/definitely/not/a/dir', directory: '/definitely/not/a/dir' },
    { config: { content: '{}', value: { safety: {} } } },
  );
  assert.equal(out.gate, 'default-branch-push');
});

test('(r3-1) --work-tree / --git-dir on a probed push are treated as an unresolved dir', () => {
  // The probe only knows the real repo (/w); in any other directory it reports "not a repo" (null).
  const git = { currentBranch: () => 'feature/x', defaultBranch: (dir) => (dir === '/w' ? 'coolify' : null) };
  for (const command of [
    'git --work-tree=/tmp push origin coolify',
    'git --work-tree /tmp push origin coolify',
    'git --git-dir=/x/.git -C /tmp push origin coolify',
    'git -C /tmp --git-dir /x/.git push origin coolify',
    'git --git-dir=/x/.git --work-tree=/tmp push origin coolify',
  ]) {
    const hit = inspectCommand(command, ctxOf(git));
    assert.equal(hit?.id, 'default-branch-push', command);
    assert.match(hit.message, /could not be resolved/, command);
  }
  // A literal protected name is still denied without a probe, a feature push without a probe need stays allowed.
  assert.equal(id('git --work-tree=/tmp push origin main', ctxOf(git)), 'default-branch-push');
  assert.equal(id('git -C /w push origin feature/x', ctxOf(git)), null);
});

test('(r3-2) real-git defaultBranch in a non-repo dir returns null under a non-English locale', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dfwsc-nonrepo-'));
  const saved = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LANGUAGE: process.env.LANGUAGE };
  try {
    delete process.env.LC_ALL;
    process.env.LANG = 'de_DE.UTF-8';
    process.env.LANGUAGE = 'de';
    assert.equal(defaultGit.defaultBranch(dir, 'origin'), null);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(dir, { recursive: true, force: true });
  }
});
