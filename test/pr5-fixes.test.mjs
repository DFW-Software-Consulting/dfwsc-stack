// Regression tests for the PR #5 review fixes: pr push state, completion fingerprint, secrets placeholders.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { evaluate } from '../templates/.dfwsc/hooks/lib/core.mjs';
import { loadConfig } from '../templates/.dfwsc/hooks/lib/config.mjs';

function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
const ON = { secrets: { enabled: true }, pr: { enabled: true }, completion: { enabled: true } };
function repo(safety = ON) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-pr5-')));
  mkdirSync(join(root, '.dfwsc'));
  writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety }));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Gate Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'fixture');
  return root;
}
function withRemote(root, name = 'origin') {
  const bare = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-pr5-bare-')));
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(root, 'remote', 'add', name, bare);
  git(root, 'push', '-q', name, 'main');
  git(root, 'fetch', '-q', name);
  return bare;
}
const rm = (...dirs) => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); };
const run = (root, command) => evaluate(
  { kind: 'shell', tool: 'shell', input: { command }, cwd: root, directory: root },
  { config: loadConfig(root) },
);
const commit = (root, file, text = 'x\n') => {
  writeFileSync(join(root, file), text);
  git(root, 'add', file);
  git(root, 'commit', '-q', '-m', `add ${file}`);
};

// ---------------------------------------------------------------- F1 pr
test('F1 pr: branch created off origin/main and pushed without -u is allowed', () => {
  const root = repo(); const bare = withRemote(root);
  try {
    git(root, 'checkout', '-q', '-b', 'feat/x', 'origin/main'); // upstream is origin/main
    commit(root, 'a.txt');
    git(root, 'push', '-q', 'origin', 'feat/x');
    assert.equal(run(root, 'gh pr create --title t').decision, 'allow');
  } finally { rm(root, bare); }
});

test('F1 pr: never-pushed branch with a foreign upstream is denied', () => {
  const root = repo(); const bare = withRemote(root);
  try {
    git(root, 'checkout', '-q', '-b', 'feat/x', 'origin/main');
    commit(root, 'a.txt');
    const r = run(root, 'gh pr create --title t');
    assert.equal(r.decision, 'deny');
    assert.match(r.reason, /not pushed|push/i);
    assert.match(r.reason, /git fetch/);
  } finally { rm(root, bare); }
});

test('F1 pr: pushed without -u, then a local commit, is denied', () => {
  const root = repo(); const bare = withRemote(root);
  try {
    git(root, 'checkout', '-q', '-b', 'feat/x', 'origin/main');
    commit(root, 'a.txt');
    git(root, 'push', '-q', 'origin', 'feat/x');
    commit(root, 'b.txt');
    const r = run(root, 'gh pr create --title t');
    assert.equal(r.decision, 'deny');
    assert.match(r.reason, /unpushed/i);
  } finally { rm(root, bare); }
});

test('F1 pr: upstream with the same name still works', () => {
  const root = repo(); const bare = withRemote(root);
  try {
    git(root, 'checkout', '-q', '-b', 'feat/x');
    commit(root, 'a.txt');
    git(root, 'push', '-q', '-u', 'origin', 'feat/x');
    assert.equal(run(root, 'gh pr create --title t').decision, 'allow');
    commit(root, 'b.txt');
    assert.equal(run(root, 'gh pr create --title t').decision, 'deny');
  } finally { rm(root, bare); }
});

test('F1 pr: --head=, -H and --head forms resolve that branch, not HEAD', () => {
  const root = repo(); const bare = withRemote(root);
  try {
    git(root, 'checkout', '-q', '-b', 'feat/y', 'origin/main');
    commit(root, 'a.txt');
    git(root, 'push', '-q', 'origin', 'feat/y');
    git(root, 'checkout', '-q', '-b', 'feat/z', 'origin/main');
    commit(root, 'b.txt'); // feat/z never pushed; HEAD is feat/z
    for (const form of ['--head=feat/y', '--head feat/y', '-H feat/y', '-Hfeat/y']) {
      assert.equal(run(root, `gh pr create ${form} --title t`).decision, 'allow', form);
    }
    assert.equal(run(root, 'gh pr create --head=feat/z --title t').decision, 'deny');
    assert.equal(run(root, 'gh pr create --title t').decision, 'deny');
  } finally { rm(root, bare); }
});

test('F1 pr: slash-named remote and pushRemote are honoured', () => {
  const root = repo(); const bare = withRemote(root, 'my/remote');
  try {
    git(root, 'checkout', '-q', '-b', 'feat/x');
    commit(root, 'a.txt');
    git(root, 'push', '-q', 'my/remote', 'feat/x');
    git(root, 'config', 'branch.feat/x.pushRemote', 'my/remote');
    assert.equal(run(root, 'gh pr create --title t').decision, 'allow');
    commit(root, 'b.txt');
    assert.equal(run(root, 'gh pr create --title t').decision, 'deny');
  } finally { rm(root, bare); }
});

test('F1 pr: detached HEAD and a repo with no remote are denied', () => {
  const root = repo();
  try {
    git(root, 'checkout', '-q', '-b', 'feat/x');
    commit(root, 'a.txt');
    const noRemote = run(root, 'gh pr create --title t');
    assert.equal(noRemote.decision, 'deny');
    git(root, 'checkout', '-q', '--detach');
    const detached = run(root, 'gh pr create --title t');
    assert.equal(detached.decision, 'deny');
    assert.match(detached.reason, /detached/i);
  } finally { rm(root); }
});

test('F1 pr: --head owner:branch skips with no local branch, denies a local branch with no remote config', () => {
  const root = repo(); const bare = withRemote(root);
  try {
    assert.equal(run(root, 'gh pr create --head someone:fork-branch --title t').decision, 'allow');
    git(root, 'checkout', '-q', '-b', 'local-b', 'origin/main');
    commit(root, 'a.txt');
    git(root, 'checkout', '-q', 'main');
    git(root, 'config', '--unset', 'branch.local-b.remote');
    git(root, 'config', '--unset', 'branch.local-b.merge');
    const r = run(root, 'gh pr create --head someone:local-b --title t');
    assert.equal(r.decision, 'deny');
    assert.match(r.reason, /push/i);
  } finally { rm(root, bare); }
});

// ---------------------------------------------------------------- F2 completion
const stop = (root, extra = {}) => ({
  kind: 'stop', phase: 'stop', sessionId: 's1', stopHookActive: false, cwd: root, directory: root, host: 'claude', ...extra,
});
async function stopRun(root, extra) {
  const { inspectCompletion } = await import('../templates/.dfwsc/hooks/lib/gates/completion.mjs');
  const { defaultGit } = await import('../templates/.dfwsc/hooks/lib/git.mjs');
  return inspectCompletion(stop(root, extra), loadConfig(root), defaultGit);
}

test('F2 completion: a second edit to an already-modified file blocks again', async () => {
  const root = repo();
  try {
    commit(root, 'a.txt', 'one\n');
    writeFileSync(join(root, 'a.txt'), 'two\n');
    assert.equal(await stopRun(root), null); // snapshot with a.txt already modified
    assert.equal(await stopRun(root), null); // unchanged tree still allowed
    writeFileSync(join(root, 'a.txt'), 'three\n');
    assert.ok(await stopRun(root), 'second edit is a change');
  } finally { rm(root); }
});

test('F2 completion: a new file inside an already-untracked directory blocks', async () => {
  const root = repo();
  try {
    mkdirSync(join(root, 'newdir'));
    writeFileSync(join(root, 'newdir/one.txt'), '1\n');
    assert.equal(await stopRun(root), null);
    writeFileSync(join(root, 'newdir/two.txt'), '2\n');
    assert.ok(await stopRun(root));
  } finally { rm(root); }
});

test('F2 completion: editing an untracked file blocks; no change allows', async () => {
  const root = repo();
  try {
    writeFileSync(join(root, 'u.txt'), 'a\n');
    assert.equal(await stopRun(root), null);
    assert.equal(await stopRun(root), null);
    writeFileSync(join(root, 'u.txt'), 'b\n');
    assert.ok(await stopRun(root));
  } finally { rm(root); }
});

test('F2 completion: an old-format snapshot does not throw and is rewritten with the v2 prefix', async () => {
  const { readSnapshot, writeSnapshot } = await import('../templates/.dfwsc/hooks/lib/git-state.mjs');
  const root = repo();
  try {
    writeSnapshot(root, 's1', 'a'.repeat(64));
    writeFileSync(join(root, 'a.txt'), 'a\n');
    assert.equal(await stopRun(root), null, 'old format: rewrite and allow');
    assert.match(readSnapshot(root, 's1'), /^v2:/);
    writeFileSync(join(root, 'a.txt'), 'b\n');
    assert.ok(await stopRun(root), 'real change after the rewrite blocks');
  } finally { rm(root); }
});

test('F2 completion: a repo with no commits is fingerprinted', async () => {
  const { treeSnapshot } = await import('../templates/.dfwsc/hooks/lib/git-state.mjs');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-pr5-empty-')));
  try {
    git(root, 'init', '-q', '-b', 'main');
    const a = treeSnapshot(root);
    assert.match(a, /^v2:/);
    writeFileSync(join(root, 'a.txt'), 'a\n');
    git(root, 'add', 'a.txt');
    const b = treeSnapshot(root);
    writeFileSync(join(root, 'a.txt'), 'b\n');
    const c = treeSnapshot(root);
    assert.notEqual(a, b);
    assert.notEqual(b, c);
    assert.equal(c, treeSnapshot(root), 'deterministic');
  } finally { rm(root); }
});

// ---------------------------------------------------------------- F3 secrets
const commitWith = (root, file, line) => {
  mkdirSync(join(root, file, '..'), { recursive: true });
  writeFileSync(join(root, file), `${line}\n`);
  git(root, 'add', file);
  return run(root, 'git commit -m fixture');
};
const PEM = ['-----BEGIN RSA PRIVATE', ' KEY-----'].join('');

test('F3 secrets: whole-value placeholders in a test file are allowed', () => {
  const root = repo();
  try {
    for (const value of ['${DB_PASSWORD}', '$DB_PASSWORD', '<your-token-here>', 'x'.repeat(14), '*'.repeat(14), 'XXXXXXXXXXXXXX', 'changeme', 'REDACTED']) {
      const r = commitWith(root, 'test/fixture.js', `const cfg = { password: "${value}" }`);
      // the generic pattern needs 12+ quoted chars, so short words never matched; long placeholders must be skipped
      assert.equal(r.decision, 'allow', `${value}: ${r.reason}`);
      git(root, 'reset', '-q');
    }
  } finally { rm(root); }
});

test('F3 secrets: real-looking generic values stay denied, including in test files', () => {
  const root = repo();
  try {
    for (const value of ['correct-horse-battery', 'my-test-realpassword99', 'example-but-actually-long-secret', 'xxxxxxxxxxxxxxx1']) {
      const r = commitWith(root, 'test/fixture.js', `const cfg = { password: "${value}" }`);
      assert.equal(r.decision, 'deny', value);
      assert.match(r.reason, /hard-coded credential/);
      git(root, 'reset', '-q');
    }
  } finally { rm(root); }
});

test('F3 secrets: a placeholder does not hide a private key, a provider key or an env file', () => {
  const root = repo();
  try {
    let r = commitWith(root, 'test/k.js', `${PEM} password: "<your-token-here>"`);
    assert.equal(r.decision, 'deny');
    git(root, 'reset', '-q');
    r = commitWith(root, 'test/.env', 'A=1');
    assert.equal(r.decision, 'deny');
  } finally { rm(root); }
});

test('F3 secrets: commit message and forced-add paths use the same placeholder logic', () => {
  const root = repo();
  try {
    assert.equal(run(root, 'git commit --allow-empty -m "password: \\"${DB_PASSWORD}-long-enough\\""').decision, 'deny');
    assert.equal(run(root, 'git commit --allow-empty -m "docs: password: \\"<your-password-value>\\""').decision, 'allow');
    writeFileSync(join(root, '.gitignore'), 'ig.txt\n');
    git(root, 'add', '.gitignore');
    git(root, 'commit', '-q', '-m', 'ignore');
    writeFileSync(join(root, 'ig.txt'), 'token = "<your-token-placeholder>"\n');
    assert.equal(run(root, 'git add -f ig.txt && git commit -m x').decision, 'allow');
    writeFileSync(join(root, 'ig.txt'), 'token = "correct-horse-battery"\n');
    assert.equal(run(root, 'git add -f ig.txt && git commit -m x').decision, 'deny');
  } finally { rm(root); }
});

// ---------------------------------------------------------------- round 2
test('R1 completion: a status failure still yields a marked fingerprint; a non-repo yields null', async () => {
  const { treeSnapshot } = await import('../templates/.dfwsc/hooks/lib/git-state.mjs');
  const root = repo();
  const plain = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-pr5-plain-')));
  try {
    assert.equal(treeSnapshot(plain), null, 'not a git repo');
    const good = treeSnapshot(root);
    writeFileSync(join(git(root, 'rev-parse', '--absolute-git-dir'), 'index'), 'not an index');
    const broken = treeSnapshot(root);
    assert.match(broken, /^v2:/);
    assert.notEqual(broken, good);
    assert.equal(broken, treeSnapshot(root), 'deterministic');
  } finally { rm(root, plain); }
});

test('R3 completion: from a subdirectory, edits to untracked files outside it change the fingerprint', async () => {
  const { treeSnapshot } = await import('../templates/.dfwsc/hooks/lib/git-state.mjs');
  const root = repo();
  try {
    mkdirSync(join(root, 'sub'));
    commit(root, 'sub/t.txt');
    writeFileSync(join(root, 'outside.txt'), 'one\n');
    const a = treeSnapshot(join(root, 'sub'));
    writeFileSync(join(root, 'outside.txt'), 'two\n');
    assert.notEqual(a, treeSnapshot(join(root, 'sub')));
  } finally { rm(root); }
});

test('R3 secrets: changeSet from a subdirectory lists untracked files repo-wide', async () => {
  const { changeSet } = await import('../templates/.dfwsc/hooks/lib/git-state.mjs');
  const root = repo();
  try {
    mkdirSync(join(root, 'sub'));
    commit(root, 'sub/t.txt');
    writeFileSync(join(root, 'outside.txt'), 'one\n');
    assert.ok(changeSet(join(root, 'sub'), { untracked: true }).names.includes('outside.txt'));
  } finally { rm(root); }
});

test('R5 secrets: ${...} and <...> placeholders are narrow', () => {
  const root = repo();
  try {
    for (const value of ['<realvalue1234>', '${hunter2hunter2}', '${DB PASSWORD}', '${A}x-long-enough-tail']) {
      const r = commitWith(root, 'test/fixture.js', `const cfg = { password: "${value}" }`);
      assert.equal(r.decision, 'deny', value);
      git(root, 'reset', '-q');
    }
    for (const value of ['${DB_PASSWORD}', '${DB_PASSWORD:-some-default}', '${DB_PASSWORD-some-default}', '<your-token-here>', '<your token here>']) {
      const r = commitWith(root, 'test/fixture.js', `const cfg = { password: "${value}" }`);
      assert.equal(r.decision, 'allow', `${value}: ${r.reason}`);
      git(root, 'reset', '-q');
    }
  } finally { rm(root); }
});
