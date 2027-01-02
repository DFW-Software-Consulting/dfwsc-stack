import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installProject } from '../scripts/install.mjs';
import { inspectCommand } from '../templates/.dfwsc/hooks/lib/gates/command-rules.mjs';
import { defaultGit } from '../templates/.dfwsc/hooks/lib/git.mjs';
import plugin from '../templates/.opencode/plugins/dfwsc-safety/index.js';

const sh = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
};

function repo(branch = 'prototype/x') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-proto-')));
  sh(root, 'init', '-q', '-b', 'main');
  sh(root, 'config', 'user.name', 't');
  sh(root, 'config', 'user.email', 't@example.invalid');
  sh(root, 'commit', '-q', '--allow-empty', '-m', 'x');
  sh(root, 'remote', 'add', 'origin', 'https://example.invalid/r.git');
  sh(root, 'checkout', '-q', '-B', branch);
  return root;
}

const hit = (command, cwd) => inspectCommand(command, { cwd, git: defaultGit });
const id = (command, cwd) => hit(command, cwd)?.id ?? null;
const denied = (cwd, commands) => {
  for (const command of commands) assert.equal(id(command, cwd), 'prototype-share', command);
};
const allowed = (cwd, commands) => {
  for (const command of commands) assert.equal(id(command, cwd), null, command);
};
const withRepos = (fn) => async () => {
  const roots = [];
  try {
    await fn((branch) => { const root = repo(branch); roots.push(root); return root; });
  } finally { for (const root of roots) rmSync(root, { recursive: true, force: true }); }
};

test('a prototype branch named as source or destination is denied', withRepos((make) => {
  denied(make('feat/x'), [
    'git push origin prototype/x',
    'git push -u origin prototype/x',
    'git push origin refs/heads/prototype/x',
    'git push origin heads/prototype/x',
    'git push origin prototype/x:feat/x',
    'git push origin feat/x:prototype/y',
    'git push origin feat/x:refs/heads/prototype/y',
    'git push origin feat/x prototype/x',
    'git push https://example.invalid/r.git prototype/x',
    'sudo git push origin prototype/x',
    'env A=1 timeout 5 git push origin prototype/x',
    'bash -c "git push origin prototype/x"',
    'echo ok && git push origin prototype/x',
    'echo "git push origin prototype/x" | bash',
    'xargs git push origin prototype/x',
  ]);
  // an unresolved directory is refused by the earlier rule, which keeps precedence
  assert.equal(inspectCommand('cd $X && git push origin prototype/x', { git: defaultGit })?.id, 'default-branch-push');
}));

test('bare, HEAD and @ pushes are denied while the current branch is a prototype', withRepos((make) => {
  denied(make('prototype/x'), [
    'git push',
    'git push origin',
    'git push -u origin',
    'git push --follow-tags',
    'git push origin HEAD',
    'git push origin @',
    'git push -u origin HEAD',
    'git push origin HEAD:feat/x',
    'git push origin @:refs/heads/feat/x',
    'git push origin HEAD~0:feat/x',
  ]);
}));

test('git -C and cd chains are judged in the directory the push runs in', withRepos((make) => {
  const proto = make('prototype/x');
  const feat = make('feat/x');
  denied(feat, [`git -C ${proto} push`, `cd ${proto} && git push origin HEAD`, `(cd ${proto} && git push)`]);
  allowed(proto, [`git -C ${feat} push`, `cd ${feat} && git push origin HEAD`]);
}));

test('a configured upstream or push.default can make a bare push publish a prototype', withRepos((make) => {
  const root = make('feat/x');
  sh(root, 'config', 'branch.feat/x.remote', 'origin');
  sh(root, 'config', 'branch.feat/x.merge', 'refs/heads/prototype/y');
  // simple (the default) never pushes to a differently named branch
  allowed(root, ['git push']);
  sh(root, 'config', 'push.default', 'upstream');
  denied(root, ['git push', 'git push origin', 'git push origin feat/x', 'git push origin HEAD']);
  allowed(root, ['git push origin feat/x:feat/x', 'git push origin --tags']);
}));

test('matching pushes are denied only when a prototype branch is already on the remote', withRepos((make) => {
  const root = make('feat/x');
  sh(root, 'branch', 'prototype/x');
  allowed(root, ['git push origin :']);
  sh(root, 'config', 'push.default', 'matching');
  allowed(root, ['git push']);
  sh(root, 'update-ref', 'refs/remotes/origin/prototype/x', 'HEAD');
  denied(root, ['git push', 'git push origin', 'git push origin :']);
}));

test('--branches is denied when a local prototype branch exists', withRepos((make) => {
  const root = make('feat/x');
  allowed(root, ['git push --branches origin']);
  sh(root, 'branch', 'prototype/x');
  denied(root, ['git push --branches', 'git push --branches origin']);
  // --all and --mirror were already denied, and the earlier rule still answers
  for (const command of ['git push --all origin', 'git push --mirror origin']) {
    assert.equal(id(command, root), 'default-branch-push', command);
  }
}));

test('opening a pull request from a prototype branch is denied', withRepos((make) => {
  const feat = make('feat/x');
  denied(feat, [
    'gh pr create --head prototype/x',
    'gh pr create --head=prototype/x',
    'gh pr create -H prototype/x',
    'gh pr create -Hprototype/x',
    'gh pr create -H owner:prototype/x',
    'gh pr create --head owner:prototype/x --title t --body b',
    'gh -R o/r pr create -H prototype/x',
    'gh pr new -H prototype/x',
    'bash -c "gh pr create -H prototype/x"',
  ]);
  allowed(feat, [
    'gh pr create',
    'gh pr create --fill',
    'gh pr create -H feat/x',
    'gh pr create --body "-H prototype/x"',
    'gh pr view prototype/x',
    'gh pr list --head prototype/x',
  ]);
  const proto = make('prototype/x');
  denied(proto, [
    'gh pr create',
    'gh pr create --fill --base main',
    'gh pr create --body "--head feat/x"',
    'gh pr create --head "$(git branch --show-current)"',
    `cd ${proto} && gh pr create`,
  ]);
  allowed(proto, ['gh pr create -H feat/x', 'gh pr create --help', 'gh pr list']);
}));

test('local work, deletions, other branches and quoted mentions stay allowed', withRepos((make) => {
  allowed(make('prototype/x'), [
    'git commit -m x',
    'git push origin feat/x',
    'git push -u origin feat/x',
    'git push origin main:feat/y',
    'git push origin --tags',
    'git push origin --delete prototype/x',
    'git push -d origin prototype/x',
    'git push origin :prototype/x',
    'git push origin :refs/heads/prototype/x',
    'echo "git push origin prototype/x"',
    'grep -r "git push origin prototype/x" docs',
    'git log prototype/x',
    'xargs git push origin feat/prototype/x',
  ]);
  allowed(make('feat/prototype-notes'), [
    'git push',
    'git push origin HEAD',
    'git push origin feat/prototype-notes',
    'git push origin prototypes/x',
    'git push origin feat/x',
    'gh pr create',
    'gh pr create -H prototypes/x',
  ]);
}));

test('an undeterminable current branch keeps the existing rules', withRepos((make) => {
  const root = make('prototype/x');
  sh(root, 'checkout', '-q', '--detach');
  const plain = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-plain-')));
  try {
    for (const dir of [root, plain]) {
      for (const command of ['git push', 'git push origin HEAD']) assert.equal(id(command, dir), 'default-branch-push', command);
      allowed(dir, ['gh pr create']);
      denied(dir, ['git push origin prototype/x', 'gh pr create -H prototype/x']);
    }
  } finally { rmSync(plain, { recursive: true, force: true }); }
}));

test('a switch to a prototype earlier in the same command is followed', withRepos((make) => {
  const root = make('feat/x');
  denied(root, [
    'git checkout -b prototype/new && git push -u origin HEAD',
    'git checkout -B prototype/new && git push',
    'git switch -c prototype/new && git push',
    'git switch -C prototype/new; git push origin HEAD',
    'git switch prototype/x && git push',
    'git checkout prototype/x && git push origin @',
    'git switch -c prototype/x; gh pr create',
    'git switch --track origin/prototype/x && git push',
    `cd ${root} && git switch prototype/x && git push`,
    'git switch feat/y && git switch prototype/x && git push',
    'git switch prototype/x && git checkout -- file && git push',
  ]);
  allowed(root, [
    'git switch prototype/x && git switch feat/x && git push',
    `git -C ${make('feat/x')} switch prototype/x && git push`,
    'git switch "$B" && git push',
  ]);
}));

test('a switch away from a prototype is not trusted to have succeeded', withRepos((make) => {
  const root = make('prototype/x');
  sh(root, 'branch', 'feat/y');
  denied(root, [
    // the switch can fail and leave the prototype checked out, so the real branch is judged too
    'git switch feat/y; git push',
    'git switch feat/y\ngit push',
    'git switch feat/y || git push',
    'git switch -c feat/y; git push',
    'git switch feat/y && git push',
    'git checkout feat/y && git push -u origin HEAD',
    'git switch -c feat/new && git push -u origin HEAD',
    'git checkout -b feat/new && gh pr create',
    'git checkout -- file && git push',
    'git checkout src/file.js && git push',
    'git checkout feat/y -- file && git push',
    'git checkout "$B" && git push',
    'git switch - && git push',
  ]);
}));

test('an attached push option value is not a delete flag', withRepos((make) => {
  denied(make('feat/x'), ['git push -odeploy origin prototype/x']);
}));

test('forced pushes of a prototype branch stay with the force-push rule', () => {
  for (const command of ['git push origin +prototype/x', 'git push --force-with-lease origin prototype/x']) {
    assert.equal(inspectCommand(command)?.id, 'force-push', command);
  }
});

test('the denial says the user can push from their own terminal', () => {
  assert.match(inspectCommand('git push origin prototype/x')?.message ?? '', /push it from your own terminal/);
});

test('OMP extension denies pushing a prototype branch', withRepos(async (make) => {
  const root = make('prototype/x');
  mkdirSync(join(root, '.dfwsc'), { recursive: true });
  writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1 }));
  installProject(root);
  const handlers = [];
  const extension = await import(`${join(root, '.omp/extensions/dfwsc-safety.js')}?test=${Date.now()}`);
  await extension.default({ on: (name, handler) => { if (name === 'tool_call') handlers.push(handler); } });
  const run = (command) => handlers[0]({ toolName: 'bash', input: { command } }, { cwd: root });
  assert.match((await run('git push'))?.reason ?? '', /prototype-share/);
  assert.equal(await run('git push origin feat/x'), undefined);
}));

test('OpenCode plugin denies pushing a prototype branch', withRepos(async (make) => {
  const root = make('prototype/x');
  mkdirSync(join(root, '.dfwsc'), { recursive: true });
  writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety: {} }));
  const hooks = [];
  await plugin.setup({
    location: { directory: root },
    tool: { hook: async (name, cb) => { hooks.push([name, cb]); return { dispose: async () => {} }; } },
    session: { hook: async () => ({ dispose: async () => {} }), get: async () => ({ data: {} }) },
  });
  const run = async (command) => {
    try { for (const [name, cb] of hooks) if (name === 'execute.before') await cb({ tool: 'bash', input: { command } }); return null; }
    catch (error) { return error.message; }
  };
  assert.match(String(await run('git push')), /dfwsc-safety:prototype-share/);
  assert.equal(await run('git push origin feat/x'), null);
}));

test('the prototype skill and the docs say a push is blocked for agents', () => {
  const read = (path) => readFileSync(join(import.meta.dirname, '..', path), 'utf8').replace(/\s+/g, ' ');
  assert.ok(read('templates/.opencode/skills/dfwsc-prototype/SKILL.md').includes(
    'Agents are blocked from pushing a `prototype/*` branch and from opening a pull request from one; if the owner wants it published, they push it from their own terminal.'));
  assert.ok(read('docs/optional-workflows.md').includes(
    'The one command guard among them is `prototype-share`, which is always on'));
});
