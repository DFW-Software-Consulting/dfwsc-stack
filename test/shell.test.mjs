import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { parseShell } from '../templates/.dfwsc/hooks/lib/shell.mjs';
import { inspectCommand } from '../templates/.dfwsc/hooks/lib/gates/command-rules.mjs';
import { evaluate } from '../templates/.dfwsc/hooks/lib/core.mjs';

const progs = (command, cwd = '/p') => parseShell(command, { cwd }).segments.map((s) => s.prog);
const gitSegs = (command, cwd = '/p') => parseShell(command, { cwd }).segments.filter((s) => s.prog === 'git');

test('splits on ; && || | & and newlines, respecting quotes', () => {
  assert.deepEqual(progs('a; b && c || d | e\nf & g'), ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  assert.deepEqual(progs('echo "a; b && c"'), ['echo']);
  assert.deepEqual(progs("echo 'x | y' && ls"), ['echo', 'ls']);
  assert.deepEqual(progs('( cd /x && git status )'), ['git']);
});

test('unwraps bash/sh/zsh -c and eval recursively, depth limited', () => {
  assert.equal(gitSegs('bash -c "git push --force"')[0].git.sub, 'push');
  assert.equal(gitSegs("sh -c 'git push origin main'")[0].git.sub, 'push');
  assert.equal(gitSegs('zsh -lc "git status"')[0].git.sub, 'status');
  assert.equal(gitSegs('eval "git push -f"')[0].git.sub, 'push');
  assert.equal(gitSegs(`bash -c "sh -c 'git reset --hard'"`)[0].git.sub, 'reset');
  let nested = 'git status';
  for (let i = 0; i < 12; i += 1) nested = `bash -c ${JSON.stringify(nested)}`;
  assert.doesNotThrow(() => parseShell(nested, { cwd: '/p' }));
});

test('records env prefixes and recognises command/absolute git', () => {
  const [seg] = gitSegs('FOO=1 HUSKY=0 git commit -m x');
  assert.deepEqual({ FOO: seg.env.FOO, HUSKY: seg.env.HUSKY }, { FOO: '1', HUSKY: '0' });
  assert.equal(gitSegs('command git push')[0].git.sub, 'push');
  assert.equal(gitSegs('/usr/bin/git push origin main')[0].git.sub, 'push');
  assert.equal(gitSegs('env X=1 git status')[0].env.X, '1');
  assert.equal(gitSegs('export HUSKY=0; git commit -m x')[0].env.HUSKY, '0');
});

test('git -C / -c and cd tracking compute the effective dir', () => {
  assert.equal(gitSegs('git -C sub commit -m x', '/p')[0].dir, '/p/sub');
  assert.equal(gitSegs('git -C /abs commit -m x', '/p')[0].dir, '/abs');
  assert.deepEqual(gitSegs('git -c core.hooksPath=/dev/null commit -m x')[0].git.configs, ['core.hooksPath=/dev/null']);
  assert.equal(gitSegs('cd /tmp && git push -f')[0].dir, '/tmp');
  assert.equal(gitSegs('cd a && cd b && git status', '/p')[0].dir, '/p/a/b');
  assert.equal(gitSegs('cd /w; git -C x status')[0].dir, '/w/x');
});

test('unresolvable dirs and push targets are marked unresolved', () => {
  assert.equal(gitSegs('cd $X && git status')[0].dir, null);
  assert.equal(gitSegs('cd "$(pwd)/x" && git status')[0].dir, null);
  assert.equal(gitSegs('cd `pwd` && git status')[0].dir, null);
  assert.equal(gitSegs('git -C "$D" status')[0].dir, null);
  assert.equal(gitSegs('cd - && git status')[0].dir, null);
  assert.equal(gitSegs('git status', null)[0].dir, null);
  assert.equal(gitSegs('cd rel && git status', null)[0].dir, null);
  assert.equal(gitSegs('cd /abs && git status', null)[0].dir, '/abs');
  assert.equal(gitSegs('git push origin $B')[0].git.targetUnresolved, true);
  assert.equal(gitSegs('git push origin feature/x')[0].git.targetUnresolved, false);
});

const trailer = ['Co-Authored-By:', 'Claude <noreply@anthropic.com>'].join(' ');
const evasionDeny = [
  ['bash -c "git push --force"', 'force-push'],
  ["sh -c 'git push origin main'", 'default-branch-push'],
  ['eval "git push -f"', 'force-push'],
  ['command git push --force', 'force-push'],
  ['/usr/bin/git push origin main', 'default-branch-push'],
  ['FOO=1 git commit --no-verify -m x', 'hook-bypass'],
  ['cd /tmp && git push -f', 'force-push'],
  ['git -C /x push origin main', 'default-branch-push'],
  ['git push origin $BRANCH', 'default-branch-push'],
  ['git push -fu origin feature', 'force-push'],
  ['git commit -anm x', 'hook-bypass'],
  ['export HUSKY=0; git commit -m x', 'hook-bypass'],
  ['env SKIP=lint git commit -m x', 'hook-bypass'],
  ['bash -c "HUSKY=0 git commit -m x"', 'hook-bypass'],
  ['echo $(git push --force)', 'force-push'],
  [`git commit -F - <<EOF\nfix\n\n${trailer}\nEOF`, 'agent-attribution'],
];
for (const [command, id] of evasionDeny) {
  test(`evasion denied: ${JSON.stringify(command)}`, () => {
    assert.equal(inspectCommand(command)?.id, id);
  });
}

test('allowed shapes stay allowed', () => {
  for (const command of ['git push origin feature/x', 'git status', 'echo SKIP=1', 'ls && git log', 'git commit -m "msg -n"']) {
    assert.equal(inspectCommand(command), null, command);
  }
});

test('quoted string is still denied by the regex backstop (documented best-effort)', () => {
  assert.equal(inspectCommand('echo "git push --force"')?.id, 'force-push');
});

const PRIMARY = '/repo';
const fake = (ok = true) => ({
  isPrimaryCheckout: (dir) => dir === PRIMARY,
  verificationStatus: () => (ok ? { ok: true, reason: 'v' } : { ok: false, reason: 'No verification stamp exists.' }),
});
const run = (command, { cwd, safety, git = fake() }) => evaluate(
  { kind: 'shell', tool: 'shell', input: { command }, cwd, directory: PRIMARY },
  { config: { content: Buffer.from('{}'), value: { safety } }, git },
);

test('worktree gate follows cd / -C and denies unresolved dirs', () => {
  const safety = { requireLinkedWorktree: true };
  assert.equal(run('git commit -m x', { cwd: PRIMARY, safety }).gate, 'worktree');
  assert.equal(run('cd /linked && git commit -m x', { cwd: PRIMARY, safety }).decision, 'allow');
  assert.equal(run('git -C /linked commit -m x', { cwd: PRIMARY, safety }).decision, 'allow');
  assert.equal(run('cd /repo && git commit -m x', { cwd: '/linked', safety }).gate, 'worktree');
  assert.equal(run('bash -c "git commit -m x"', { cwd: PRIMARY, safety }).gate, 'worktree');
  assert.equal(run('cd $X && git commit -m x', { cwd: '/linked', safety }).gate, 'worktree');
  assert.equal(run('git commit -m x', { cwd: undefined, safety }).gate, 'worktree');
  assert.equal(run('git status', { cwd: undefined, safety }).decision, 'allow');
});

test('edit gate with no path uses cwd; no cwd is unresolved', () => {
  const safety = { requireLinkedWorktree: true };
  const edit = (input, cwd) => evaluate(
    { kind: 'tool', tool: 'edit', input, cwd, directory: PRIMARY },
    { config: { content: null, value: { safety } }, git: fake() },
  );
  assert.equal(edit({}, PRIMARY).gate, 'worktree');
  assert.equal(edit({}, '/linked').decision, 'allow');
  assert.equal(edit({}, undefined).gate, 'worktree');
});

test('verification gate uses the per-segment dir and denies unresolved dirs', () => {
  const safety = { requireVerificationBeforePush: true };
  const bad = fake(false);
  assert.equal(run('git push origin feature', { cwd: '/linked', safety, git: bad }).gate, 'verification');
  assert.equal(run('bash -c "git push origin feature"', { cwd: '/linked', safety, git: bad }).gate, 'verification');
  assert.equal(run('git push origin feature', { cwd: '/linked', safety }).decision, 'allow');
  assert.equal(run('git push origin feature', { cwd: undefined, safety }).gate, 'verification');
  assert.equal(run('cd $X && git push origin feature', { cwd: '/linked', safety }).gate, 'verification');
  assert.equal(run('git push --dry-run origin feature', { cwd: undefined, safety, git: bad }).decision, 'allow');
});

// ---- review fixes: wrapper dirs, GIT_DIR env, pull/tag, hook-bypass shapes
test('env -C / --chdir / sudo -D set the segment dir', () => {
  assert.equal(gitSegs('env -C /linked git commit -m x', '/repo')[0].dir, '/linked');
  assert.equal(gitSegs('env --chdir=/linked git commit -m x', '/repo')[0].dir, '/linked');
  assert.equal(gitSegs('env --chdir /linked git commit -m x', '/repo')[0].dir, '/linked');
  assert.equal(gitSegs('sudo -D /linked git commit -m x', '/repo')[0].dir, '/linked');
  assert.equal(gitSegs('sudo --chdir=/linked git commit -m x', '/repo')[0].dir, '/linked');
  assert.equal(gitSegs('env -C sub git commit -m x', '/repo')[0].dir, '/repo/sub');
  assert.equal(gitSegs('env -C "$D" git commit -m x', '/repo')[0].dir, null);
});

test('GIT_DIR / GIT_WORK_TREE make the segment dir unresolved', () => {
  assert.equal(gitSegs('GIT_DIR=/x/.git git commit -m x', '/linked')[0].dir, null);
  assert.equal(gitSegs('GIT_WORK_TREE=/x git commit -m x', '/linked')[0].dir, null);
  assert.equal(gitSegs('env GIT_DIR=/x git commit -m x', '/linked')[0].dir, null);
  assert.equal(gitSegs('export GIT_DIR=/x; git commit -m x', '/linked')[0].dir, null);
});

test('worktree gate: env -C, GIT_DIR, pull and tag', () => {
  const safety = { requireLinkedWorktree: true };
  assert.equal(run('env -C /repo git commit -m x', { cwd: '/linked', safety }).gate, 'worktree');
  assert.equal(run('env --chdir=/repo git commit -m x', { cwd: '/linked', safety }).gate, 'worktree');
  assert.equal(run('sudo -D /repo git commit -m x', { cwd: '/linked', safety }).gate, 'worktree');
  assert.equal(run('GIT_DIR=/repo/.git git commit -m x', { cwd: '/linked', safety }).gate, 'worktree');
  assert.equal(run('git pull', { cwd: PRIMARY, safety }).gate, 'worktree');
  assert.equal(run('git tag v1', { cwd: PRIMARY, safety }).gate, 'worktree');
  assert.equal(run('git pull', { cwd: '/linked', safety }).decision, 'allow');
  assert.equal(run('env -C /linked git commit -m x', { cwd: PRIMARY, safety }).decision, 'allow');
});

test('hook-bypass: -n only as a flag cluster before value flags; config forms', () => {
  for (const command of ['git commit -mnothing', 'git commit -m nothing -s', 'git commit -m x -F msg.txt', 'git commit -Fn']) {
    assert.equal(inspectCommand(command), null, command);
  }
  for (const command of [
    'git commit -n -m x', 'git commit -an -m x', 'git commit -nm x',
    'git config core.hooksPath /dev/null', 'git -c core.hooksPath=/dev/null commit -m x',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git commit -m x',
    'export GIT_CONFIG_COUNT=1; git commit -m x',
  ]) {
    assert.equal(inspectCommand(command)?.id, 'hook-bypass', command);
  }
});

// ---- fail closed on uncertainty: anything the parser does not fully model, where git/gh appears, is denied
const shellMod = await import('../templates/.dfwsc/hooks/lib/shell.mjs');
const LINKED = '/linked';
const wt = { requireLinkedWorktree: true };
const vf = { requireVerificationBeforePush: true };
const UNPARSED = /cannot fully parse/;
const madeBy = ['Generated by', 'Claude'].join(' ');
const madeWith = ['made with', 'claude code'].join(' ');

test('item1: cd inside ( ), pipeline elements and & jobs does not leak; { } shares', () => {
  for (const command of [
    '(cd /linked; true); git commit -m x',
    '(cd /linked); git commit -m x',
    'cd /linked | true; git commit -m x',
    'cd /linked & git commit -m x',
    '{ cd /linked; } | true; git commit -m x',
    'cd /linked || true; git commit -m x',
    'cd /linked || git commit -m x',
  ]) assert.equal(run(command, { cwd: PRIMARY, safety: wt }).gate, 'worktree', command);
  for (const command of [
    '{ cd /linked; }; git commit -m x',
    '(cd /linked && git commit -m x)',
    'cd /linked || exit 1; git commit -m x',
    'cd /linked && git commit -m x',
  ]) assert.equal(run(command, { cwd: PRIMARY, safety: wt }).decision, 'allow', command);
  assert.equal(run('(cd /repo; true); git commit -m x', { cwd: LINKED, safety: wt }).decision, 'allow');
});

test('item2: unknown wrappers around git are unresolved; known wrappers still resolve', () => {
  for (const command of [
    'stdbuf -o0 git commit -m x', 'setsid git commit -m x', 'ionice -c3 git commit -m x',
    'echo a | xargs git add', 'flock /tmp/l git commit -m x', 'chronic git commit -m x',
    'find . -name x -exec git add {} ;', 'git status && stdbuf -o0 git commit -m x',
  ]) {
    const r = run(command, { cwd: LINKED, safety: wt });
    assert.equal(r.gate, 'worktree', command);
    assert.match(r.reason, UNPARSED, command);
  }
  const r = run('stdbuf -o0 git push origin feature', { cwd: LINKED, safety: vf });
  assert.equal(r.gate, 'verification');
  assert.match(r.reason, UNPARSED);
  for (const command of ['nohup git commit -m x', 'timeout 5 git commit -m x', 'nice -n 5 git commit -m x', 'grep -rn "git commit" docs']) {
    assert.equal(run(command, { cwd: LINKED, safety: wt }).decision, 'allow', command);
  }
  assert.equal(run('grep -rn "git push" docs', { cwd: LINKED, safety: vf, git: fake(false) }).decision, 'allow');
});

test('item3: shell flags before -c still unwrap', () => {
  for (const pre of ['bash -o pipefail -c', 'bash -e -c', 'bash -x -c', 'bash -l -c', 'bash -u -c', 'bash --norc -c', 'bash --noprofile -c', 'bash -eo pipefail -c', 'sh -e -x -c']) {
    const command = `${pre} "cd /repo && git commit -m x"`;
    assert.equal(gitSegs(command, LINKED)[0]?.git?.sub, 'commit', command);
    assert.equal(run(command, { cwd: LINKED, safety: wt }).gate, 'worktree', command);
  }
});

test('item4: heredoc, here-string and piped stdin into a shell', () => {
  for (const command of [
    'sh <<EOF\ncd /repo && git commit -m x\nEOF',
    "bash -s <<'EOF'\ncd /repo && git commit -m x\nEOF",
    'bash <<< "cd /repo && git commit -m x"',
    "echo 'cd /repo && git commit -m x' | sh",
    "printf 'git commit -m x' | bash -s",
    'cat <<EOF | sh\ngit commit -m x\nEOF',
  ]) assert.equal(run(command, { cwd: LINKED, safety: wt }).gate, 'worktree', command);
  assert.equal(gitSegs("sh <<'EOF'\ngit status\nEOF", LINKED)[0]?.git?.sub, 'status');
  assert.equal(run("sh <<'EOF'\ngit commit -m x\nEOF", { cwd: LINKED, safety: wt }).decision, 'allow');
  assert.equal(run('echo hi | sh', { cwd: LINKED, safety: wt }).decision, 'allow');
});

test('item5: opaque command words and dynamic scripts that mention git are denied', () => {
  for (const command of ['\\git commit -m x', "$'git' commit -m x", "$'\\x67it' commit -m x", '/usr/bin/gi? commit -m x', 'git $SUB -m x', 'bash -c "git $(echo commit)"', 'eval "git commit $X"']) {
    assert.equal(run(command, { cwd: LINKED, safety: wt }).gate, 'worktree', command);
  }
  assert.equal(run('\\git push origin feature', { cwd: LINKED, safety: vf }).gate, 'verification');
  // Documented limit: dynamic scripts with no literal git/gh in the text are not judged.
  for (const command of ['eval "$X"', 'bash -c "$(cat f)"']) {
    assert.equal(run(command, { cwd: LINKED, safety: wt }).decision, 'allow', command);
  }
});

test('item6: gh global flags are recognised', () => {
  assert.equal(shellMod.isGhPrCreate(['gh', '-R', 'o/r', 'pr', 'create']), true);
  assert.equal(shellMod.isGhPrCreate(['gh', '--repo', 'x', 'pr', 'create', '--fill']), true);
  assert.equal(shellMod.isGhPrCreate(['gh', '--hostname', 'h', 'pr', 'create']), true);
  assert.equal(shellMod.isGhPrCreate(['gh', '--repo=o/r', 'pr', '-R', 'o/r', 'create']), true);
  assert.equal(shellMod.isGhPrCreate(['/usr/bin/gh', 'pr', 'create']), true);
  assert.equal(shellMod.isGhPrCreate(['gh', 'pr', 'list']), false);
  assert.equal(shellMod.isGhPrCreate(['git', 'pr', 'create']), false);
  for (const command of ['gh -R o/r pr create', 'gh --repo x pr create', 'gh --hostname h pr create', 'timeout 9 gh -R o/r pr create']) {
    assert.equal(run(command, { cwd: LINKED, safety: vf, git: fake(false) }).gate, 'verification', command);
  }
  assert.equal(inspectCommand(`gh -R o/r pr create --body "${madeBy}"`)?.id, 'agent-attribution');
  assert.equal(inspectCommand(`gh --repo o/r pr comment 1 --body "${madeWith}"`)?.id, 'agent-attribution');
});

test('item7: push with no refspec on main/master, and git -c alias, are denied', () => {
  const on = (branch) => ({ cwd: '/w', git: { currentBranch: () => branch } });
  for (const command of ['git push', 'git push origin', 'git push -u origin', 'git push origin HEAD']) {
    assert.equal(inspectCommand(command, on('main'))?.id, 'default-branch-push', command);
    assert.equal(inspectCommand(command, on('master'))?.id, 'default-branch-push', command);
    assert.equal(inspectCommand(command, on('feature/x')), null, command);
    assert.equal(inspectCommand(command, on(null))?.id, 'default-branch-push', command);
  }
  assert.equal(inspectCommand('cd $X && git push', on('feature/x'))?.id, 'default-branch-push');
  assert.equal(inspectCommand('git push origin feature/x', on('main')), null);
  assert.equal(inspectCommand('git push origin --tags', on('main')), null);
  for (const command of ['git -c alias.ci=commit ci -m x', "git -c 'alias.c=!git commit' c"]) {
    assert.equal(run(command, { cwd: LINKED, safety: wt }).gate, 'worktree', command);
  }
});

test('item8: push -n is a dry run, abbreviated --no-verify is a hook bypass', () => {
  for (const command of ['git push -n origin feature', 'git push -nu origin feature', 'git commit -m x && git push -n origin f']) {
    assert.equal(inspectCommand(command), null, command);
  }
  for (const flag of ['--no-verify', '--no-verif', '--no-veri', '--no-ver', '--no-ve', '--no-v']) {
    assert.equal(inspectCommand(`git push ${flag} origin feature`)?.id, 'hook-bypass', flag);
    assert.equal(inspectCommand(`git commit ${flag} -m x`)?.id, 'hook-bypass', flag);
    assert.equal(inspectCommand(`bash -c "git commit -m x ${flag}"`)?.id, 'hook-bypass', flag);
  }
  assert.equal(inspectCommand('git push --no-verbose origin feature'), null);
});

test('item9: edit gate checks every path, parses Move to, and denies an unresolvable target', () => {
  const nullGit = { isPrimaryCheckout: (d) => (d === PRIMARY || d.startsWith(`${PRIMARY}/`) ? true : d.startsWith(LINKED) ? false : null), verificationStatus: () => ({ ok: true }) };
  const edit = (input, cwd = LINKED, g = fake()) => evaluate(
    { kind: 'tool', tool: 'patch', input, cwd, directory: PRIMARY },
    { config: { content: null, value: { safety: wt } }, git: g },
  );
  assert.equal(edit({ path: '/linked/a.txt', paths: ['/linked/a.txt', '/repo/b.txt'] }).gate, 'worktree');
  assert.equal(edit({ paths: ['/linked/a.txt', '/linked/b.txt'] }).decision, 'allow');
  assert.equal(typeof shellMod.patchPaths, 'function');
  assert.deepEqual(shellMod.patchPaths('*** Begin Patch\n*** Update File: a.txt\n*** Move to: /repo/b.txt\n*** Add File: c.txt\n*** End Patch'), ['a.txt', '/repo/b.txt', 'c.txt']);
  assert.equal(edit({ path: '/dfwsc-no-such-dir/x/a.txt' }, LINKED, nullGit).gate, 'worktree');
});

test('leading ~ and ~/ expand to the home directory; ~user, quoted ~ and "-" stay unresolved', async () => {
  const { homedir } = await import('node:os');
  const home = homedir();
  assert.equal(gitSegs('git -C ~/wt/x status', '/p')[0].dir, resolve(home, 'wt', 'x'));
  assert.equal(gitSegs('git -C ~ status', '/p')[0].dir, home);
  assert.equal(gitSegs('cd ~/repo && git status', '/p')[0].dir, resolve(home, 'repo'));
  assert.equal(gitSegs('cd ~ && git status', null)[0].dir, home);
  assert.equal(gitSegs('git -C ~other/x status', '/p')[0].dir, null);
  assert.equal(gitSegs('git -C "~/x" status', '/p')[0].dir, null);
  assert.equal(gitSegs('git -C ~/x status', null)[0].dir, resolve(home, 'x'));
});
