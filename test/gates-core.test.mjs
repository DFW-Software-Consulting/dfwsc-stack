// Characterization tests: pin the CURRENT decisions of the OpenCode safety plugin
// so a later extraction into a shared gate core can be proven behaviour-preserving.
// Expectations record behaviour as-is, including quirks (marked QUIRK).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import dfwscSafety from '../templates/.opencode/plugins/dfwsc-safety/index.js';
import {
  inspectCommand,
  inspectPublicText,
  inspectRead,
  inspectSharedDatabase,
  inspectSubagent,
  isPrimaryCheckout,
  verificationStatus,
} from '../templates/.opencode/plugins/dfwsc-safety/lib/core.mjs';

function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function tmp() {
  return realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-gates-')));
}

// Temp git repo with .dfwsc/config.json committed.
function repo(safety = {}) {
  const root = tmp();
  const config = JSON.stringify({ schemaVersion: 1, safety });
  mkdirSync(join(root, '.dfwsc'));
  writeFileSync(join(root, '.dfwsc/config.json'), config);
  git(root, 'init', '-q');
  git(root, 'config', 'user.name', 'Gate Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'fixture');
  return { root, config };
}

function writeStamp(root, config, overrides = {}) {
  const path = git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'dfwsc-verification.json');
  writeFileSync(path, JSON.stringify({
    schemaVersion: 1,
    head: git(root, 'rev-parse', 'HEAD'),
    configHash: createHash('sha256').update(config).digest('hex'),
    verifiedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }));
}

// Registers every hook the plugin installs and runs them in order, like a caller would.
async function harness(root, { sessions = {} } = {}) {
  const hooks = [];
  await dfwscSafety.setup({
    location: { directory: root },
    tool: { hook: async (name, cb) => { hooks.push([name, cb]); return { dispose: async () => {} }; } },
    session: {
      hook: async (name, cb) => { hooks.push([`session:${name}`, cb]); return { dispose: async () => {} }; },
      get: async ({ sessionID }) => ({ data: sessions[sessionID] }),
    },
  });
  return {
    hooks,
    async run(event) {
      try {
        for (const [name, cb] of hooks) if (name === 'execute.before') await cb(event);
        return null;
      } catch (error) {
        return error.message;
      }
    },
  };
}

const shell = (command, cwd) => ({ tool: 'shell', input: { command, ...(cwd ? { cwd } : {}) } });
const rm = (...dirs) => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); };

// ---------------------------------------------------------------- inspectCommand
const commandRows = [
  // hook-bypass
  ['hook-bypass', 'git commit --no-verify -m x', 'hook-bypass'],
  ['hook-bypass', 'git commit -n -m x', 'hook-bypass'],
  // git push -n is --dry-run, not a hook bypass.
  ['hook-bypass allow', 'git push -n origin feature', null],
  ['hook-bypass', 'HUSKY=0 git commit -m x', 'hook-bypass'],
  ['hook-bypass', 'SKIP=lint git commit -m x', 'hook-bypass'],
  ['hook-bypass', 'git -c core.hooksPath=/dev/null commit -m x', 'hook-bypass'],
  ['hook-bypass allow', 'git commit -m "fix"', null],
  ['hook-bypass allow', 'jq -n "{}"', null],
  ['hook-bypass allow', 'git commit -m x\njq -n "{}"', null],
  // SKIP= / HUSKY= only trips when prefixed to a git (or commit-running) command.
  ['hook-bypass allow', 'echo SKIP=1', null],
  // force-push
  ['force-push', 'git push --force origin feature', 'force-push'],
  ['force-push', 'git push -f origin feature', 'force-push'],
  ['force-push', 'git push --force-with-lease origin feature', 'force-push'],
  ['force-push', 'git push --force-if-includes origin feature', 'force-push'],
  ['force-push', 'git push origin +feature', 'force-push'],
  ['force-push allow', 'git push origin feature', null],
  ['force-push allow', 'git fetch --force', null],
  // default-branch-push
  ['default-branch-push', 'git push origin main', 'default-branch-push'],
  ['default-branch-push', 'git push origin master', 'default-branch-push'],
  ['default-branch-push', 'git push origin HEAD:main', 'default-branch-push'],
  ['default-branch-push', 'git push origin HEAD:refs/heads/master', 'default-branch-push'],
  ['default-branch-push allow', 'git push origin feature/main-menu', null],
  ['default-branch-push allow', 'git push -u origin feat/x', null],
  ['default-branch-push allow', 'git push origin HEAD:other', null],
  // hard-reset
  ['hard-reset', 'git reset --hard HEAD~1', 'hard-reset'],
  ['hard-reset allow', 'git reset --soft HEAD~1', null],
  ['hard-reset allow', 'git reset HEAD file.txt', null],
  // git-clean
  ['git-clean', 'git clean -fd', 'git-clean'],
  ['git-clean', 'git clean -f', 'git-clean'],
  ['git-clean', 'git clean -xfd', 'git-clean'],
  ['git-clean allow', 'git clean -n', null],
  ['git-clean allow', 'git clean --dry-run', null],
  // forced-checkout
  ['forced-checkout', 'git checkout --force other', 'forced-checkout'],
  ['forced-checkout', 'git checkout -f feature', 'forced-checkout'],
  ['forced-checkout', 'git switch --discard-changes feature', 'forced-checkout'],
  ['forced-checkout', 'git switch -f feature', 'forced-checkout'],
  ['forced-checkout allow', 'git checkout feature', null],
  ['forced-checkout allow', 'git checkout -b feature', null],
  // forced-worktree-removal
  ['forced-worktree-removal', 'git worktree remove --force ../wt', 'forced-worktree-removal'],
  ['forced-worktree-removal allow', 'git worktree remove ../wt', null],
  // branch-delete
  ['branch-delete', 'git branch -D feature', 'branch-delete'],
  ['branch-delete allow', 'git branch -d feature', null],
  ['branch-delete allow', 'git branch --list', null],
  // agent-attribution
  ['agent-attribution', 'git commit -m "x" -m "Co-Authored-By: Claude <noreply@anthropic.com>"', 'agent-attribution'],
  // A trailer on its own line inside a multi-line commit message is caught (rules run per parsed segment).
  ['agent-attribution', 'git commit -m "x\n\nCo-Authored-By: Claude <noreply@anthropic.com>"', 'agent-attribution'],
  ['agent-attribution', 'git commit -m "Generated with Claude Code"', 'agent-attribution'],
  ['agent-attribution', 'gh pr create --title t --body "Generated by Claude"', 'agent-attribution'],
  ['agent-attribution', 'gh pr comment 1 --body "made with claude code"', 'agent-attribution'],
  ['agent-attribution allow', 'git commit -m "fix parser"', null],
  ['agent-attribution allow', 'gh pr create --title t --body "plain body"', null],
  ['agent-attribution allow', 'git commit -m "Co-authored-by: Jane <jane@x.dev>"', null],
  // misc
  ['misc', 'git status', null],
  ['misc', '', null],
  ['misc', '   ', null],
  ['misc', undefined, null],
  ['misc', 42, null],
  // line continuation joins lines; multi-line scans each line
  ['multiline', 'git push \\\n--force origin f', 'force-push'],
  ['multiline', 'echo hi\ngit reset --hard', 'hard-reset'],
  // rule order: hook-bypass precedes force-push precedes default-branch-push
  ['order', 'git push --force --no-verify origin main', 'hook-bypass'],
  ['order', 'git push --force origin main', 'force-push'],
];

for (const [label, command, expected] of commandRows) {
  test(`inspectCommand [${label}] ${JSON.stringify(command)} -> ${expected}`, () => {
    const result = inspectCommand(command);
    assert.equal(result?.id ?? null, expected);
    if (expected) assert.equal(typeof result.message, 'string');
  });
}

// ------------------------------------------------------------ inspectPublicText
const publicRows = [
  ['gh pr create --body "ip 10.1.2.3"', {}, 'private-ip'],
  ['git commit -m "host 192.168.0.5"', {}, 'private-ip'],
  ['git commit -m "host 172.20.0.5"', {}, 'private-ip'],
  ['git commit -m "host 172.40.0.5"', {}, null],
  ['gh issue create --body "mail a@b.com"', {}, 'email'],
  ['git tag -a v1 -m "see localhost"', {}, 'private-host'],
  ['git commit -m "db.internal"', {}, 'private-host'],
  ['git commit -m "acme codename"', { blockedTerms: ['Codename'] }, 'blocked-term'],
  ['git commit -m "acme"', { blockedTerms: ['codename'] }, null],
  ['git commit -m "safe"', {}, null],
  // QUIRK: non-public commands are never inspected, even with private text.
  ['echo me@example.com', {}, null],
  ['gh pr create --body "safe"\nprintf "me@example.com"', {}, null],
  // QUIRK: gh pr view is not covered; only create|edit|comment|review.
  ['gh pr view 1 --body me@example.com', {}, null],
];
for (const [command, policy, expected] of publicRows) {
  test(`inspectPublicText ${JSON.stringify(command)} -> ${expected}`, () => {
    assert.equal(inspectPublicText(command, policy), expected);
  });
}

// ------------------------------------------------------- inspectSharedDatabase
const dbRows = [
  ['supabase_execute_sql', { query: 'ALTER TABLE t ADD c int' }, {}, 'schema-change'],
  ['x_apply_migration', { sql: 'CREATE TABLE t(a int)' }, {}, 'schema-change'],
  ['execute_sql', { statement: 'DROP TABLE t' }, {}, 'schema-change'],
  ['execute_sql', { query: 'TRUNCATE t' }, {}, 'schema-change'],
  ['execute_sql', { query: 'ALTER TABLE t ADD c int' }, { denySchemaChanges: false }, null],
  ['execute_sql', { query: 'UPDATE t SET a=1' }, {}, 'unbounded-write'],
  ['execute_sql', { query: 'DELETE FROM t' }, {}, 'unbounded-write'],
  ['execute_sql', { query: 'DELETE FROM t' }, { requireWhereForUpdateDelete: false }, null],
  ['execute_sql', { query: 'UPDATE t SET a=1 WHERE id=1' }, {}, null],
  ['execute_sql', { query: 'SELECT * FROM t' }, {}, null],
  ['execute_sql', { query: 'INSERT INTO "Secrets" (a) VALUES (1)' }, { deniedTables: ['secrets'] }, 'denied-table'],
  ['execute_sql', { query: 'INSERT INTO ok (a) VALUES (1)' }, { allowedTables: ['ok'] }, null],
  ['execute_sql', { query: 'INSERT INTO other (a) VALUES (1)' }, { allowedTables: ['ok'] }, 'table-not-allowed'],
  ['other_tool', { query: 'DROP TABLE t' }, {}, null],
  ['execute_sql', { query: '   ' }, {}, null],
  ['execute_sql', {}, {}, null],
  [undefined, { query: 'DROP TABLE t' }, {}, null],
  // QUIRK: tool name must END with execute_sql/apply_migration.
  ['execute_sql_extra', { query: 'DROP TABLE t' }, {}, null],
  // QUIRK: keyword match is not tokenised; a SQL string literal containing "create" trips schema-change.
  ['execute_sql', { query: "SELECT 'please create' FROM t" }, {}, 'schema-change'],
];
for (const [tool, input, policy, expected] of dbRows) {
  test(`inspectSharedDatabase ${tool} ${JSON.stringify(input)} ${JSON.stringify(policy)} -> ${expected}`, () => {
    assert.equal(inspectSharedDatabase(tool, input, policy), expected);
  });
}

// ------------------------------------------------------------- inspectSubagent
const subRows = [
  ['subagent', { prompt: 'x' }, { requireModel: true }, 'model-required'],
  ['task', { prompt: 'x', model: '  ' }, { requireModel: true }, 'model-required'],
  ['task', { prompt: 'x', model: 'haiku' }, { requireModel: true }, null],
  ['task', { prompt: 'x' }, { requireModel: false }, null],
  ['task', { prompt: 'x' }, {}, null],
  ['subagent', { prompt: 'Do it' }, { requireAcceptanceCriteria: true }, 'acceptance-criteria-required'],
  ['subagent', { prompt: 'Done when: tests pass' }, { requireAcceptanceCriteria: true }, null],
  ['subagent', { prompt: 'Acceptance criteria - tests' }, { requireAcceptanceCriteria: true }, null],
  ['subagent', { prompt: 'done when tests pass' }, { requireAcceptanceCriteria: true }, 'acceptance-criteria-required'],
  ['subagent', {}, { requireAcceptanceCriteria: true }, 'acceptance-criteria-required'],
  // continuing an existing session is exempt
  ['task', { sessionID: 's1', prompt: 'x' }, { requireModel: true, requireAcceptanceCriteria: true }, null],
  ['edit', { prompt: 'x' }, { requireModel: true }, null],
  // model check precedes criteria check
  ['task', { prompt: 'x' }, { requireModel: true, requireAcceptanceCriteria: true }, 'model-required'],
  // QUIRK: only strict `true` enables; truthy strings do not.
  ['task', { prompt: 'x' }, { requireModel: 'true' }, null],
  ['task', { prompt: 'x' }, undefined, null],
];
for (const [tool, input, policy, expected] of subRows) {
  test(`inspectSubagent ${tool} ${JSON.stringify(input)} ${JSON.stringify(policy)} -> ${expected}`, () => {
    assert.equal(inspectSubagent(tool, input, policy), expected);
  });
}

// ----------------------------------------------------------------- inspectRead
test('inspectRead enforces size limits only when enabled', () => {
  const dir = tmp();
  try {
    const big = Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n');
    writeFileSync(join(dir, 'big.txt'), big);
    writeFileSync(join(dir, 'small.txt'), 'a\nb\n');
    writeFileSync(join(dir, 'wide.txt'), 'x'.repeat(40_000));
    const on = { enabled: true };
    // deny
    assert.equal(inspectRead('read', { path: 'big.txt' }, on, dir), 'bounded-read-required');
    assert.equal(inspectRead('read', { filePath: join(dir, 'big.txt') }, on, dir), 'bounded-read-required');
    assert.equal(inspectRead('read', { path: 'wide.txt' }, on, dir), 'bounded-read-required');
    assert.equal(inspectRead('read', { path: 'big.txt', limit: 301 }, on, dir), 'bounded-read-required');
    assert.equal(inspectRead('read', { path: 'big.txt', limit: 0 }, on, dir), 'bounded-read-required');
    assert.equal(inspectRead('read', { path: 'big.txt', limit: '50' }, on, dir), 'bounded-read-required');
    assert.equal(inspectRead('read', { path: 'small.txt' }, { enabled: true, maxLines: 1 }, dir), 'bounded-read-required');
    // allow
    assert.equal(inspectRead('read', { path: 'big.txt', limit: 300 }, on, dir), null);
    assert.equal(inspectRead('read', { path: 'big.txt', limit: 50 }, on, dir), null);
    assert.equal(inspectRead('read', { path: 'small.txt' }, on, dir), null);
    assert.equal(inspectRead('read', { path: 'missing.txt' }, on, dir), null);
    assert.equal(inspectRead('read', {}, on, dir), null);
    assert.equal(inspectRead('write', { path: 'big.txt' }, on, dir), null);
    // disabled
    assert.equal(inspectRead('read', { path: 'big.txt' }, { enabled: false }, dir), null);
    assert.equal(inspectRead('read', { path: 'big.txt' }, undefined, dir), null);
    assert.equal(inspectRead('read', { path: 'big.txt' }, { enabled: 'true' }, dir), null);
    // custom maxBytes / maxLines
    assert.equal(inspectRead('read', { path: 'wide.txt' }, { enabled: true, maxBytes: 50_000 }, dir), null);
    assert.equal(inspectRead('read', { path: 'small.txt' }, { enabled: true, maxBytes: 2 }, dir), 'bounded-read-required');
    // QUIRK: a small limit also bypasses the byte cap (wide.txt is 40KB, one line).
    assert.equal(inspectRead('read', { path: 'wide.txt', limit: 10 }, on, dir), null);
  } finally {
    rm(dir);
  }
});

// ------------------------------------------------------- isPrimaryCheckout
test('isPrimaryCheckout distinguishes primary checkout, linked worktree and non-repo', () => {
  const { root } = repo();
  const parent = tmp();
  const linked = join(parent, 'linked');
  const plain = tmp();
  try {
    assert.equal(isPrimaryCheckout(root), true);
    git(root, 'worktree', 'add', '-q', '-b', 'feat/x', linked);
    assert.equal(isPrimaryCheckout(linked), false);
    assert.equal(isPrimaryCheckout(plain), null); // git failure is unresolved, not allow
  } finally {
    rm(root, parent, plain);
  }
});

// ------------------------------------------------------------ verificationStatus
test('verificationStatus reasons', () => {
  const { root, config } = repo();
  const plain = tmp();
  try {
    assert.deepEqual(verificationStatus(root, null), { ok: false, reason: 'DFWSC configuration is missing.' });
    assert.equal(verificationStatus(root, Buffer.from(config)).reason, 'No verification stamp exists.');
    writeStamp(root, config);
    const ok = verificationStatus(root, Buffer.from(config));
    assert.equal(ok.ok, true);
    assert.equal(ok.reason, 'Verified at 2026-01-01T00:00:00.000Z.');
    writeStamp(root, config, { head: 'deadbeef' });
    assert.equal(verificationStatus(root, Buffer.from(config)).reason, 'The current commit has not been verified.');
    writeStamp(root, config, { configHash: 'nope' });
    assert.equal(verificationStatus(root, Buffer.from(config)).reason, 'Verification configuration changed after the last check.');
    writeStamp(root, config, { schemaVersion: 2 });
    assert.equal(verificationStatus(root, Buffer.from(config)).reason, 'The verification stamp is incompatible.');
    writeStamp(root, config);
    writeFileSync(join(root, 'dirty.txt'), 'x');
    assert.equal(verificationStatus(root, Buffer.from(config)).reason, 'The working tree is not clean.');
    assert.equal(verificationStatus(plain, Buffer.from(config)).reason, 'Git state could not be inspected.');
  } finally {
    rm(root, plain);
  }
});

// ------------------------------------------------- execute.before hook: shell
test('hook: static command rules throw with rule id regardless of config', async () => {
  const { root } = repo();
  const bare = tmp();
  try {
    const h = await harness(root);
    assert.match(await h.run(shell('git push --force origin f', root)), /^\[dfwsc-safety:force-push\] /);
    assert.match(await h.run(shell('git push origin main', root)), /^\[dfwsc-safety:default-branch-push\] /);
    assert.match(await h.run(shell('git commit --no-verify -m x', root)), /^\[dfwsc-safety:hook-bypass\] /);
    assert.match(await h.run(shell('git reset --hard', root)), /^\[dfwsc-safety:hard-reset\] /);
    assert.match(await h.run(shell('git clean -fd', root)), /^\[dfwsc-safety:git-clean\] /);
    assert.match(await h.run(shell('git checkout -f x', root)), /^\[dfwsc-safety:forced-checkout\] /);
    assert.match(await h.run(shell('git branch -D x', root)), /^\[dfwsc-safety:branch-delete\] /);
    assert.match(await h.run(shell('git commit -m "Generated with Claude Code"', root)), /^\[dfwsc-safety:agent-attribution\] /);
    assert.equal(await h.run(shell('git status', root)), null);
    // "bash" tool name is treated like "shell"
    assert.match(await h.run({ tool: 'bash', input: { command: 'git branch -D x' } }), /branch-delete/);
    // no config file: static rules still apply
    const hb = await harness(bare);
    assert.match(await hb.run(shell('git reset --hard')), /hard-reset/);
  } finally {
    rm(root, bare);
  }
});

test('hook: public-text gate enabled vs disabled', async () => {
  const text = shell('gh pr create --body "mail me@example.com"');
  const on = repo({ publicText: { enabled: true, blockedTerms: ['acme'] } });
  const off = repo({ publicText: { enabled: false } });
  const absent = repo({});
  try {
    const hOn = await harness(on.root);
    assert.equal(await hOn.run(text), '[dfwsc-safety:public-text] Public Git text contains email.');
    assert.equal(await hOn.run(shell('git commit -m "ACME launch"')), '[dfwsc-safety:public-text] Public Git text contains blocked-term.');
    assert.equal(await hOn.run(shell('git commit -m "ok"')), null);
    assert.equal(await (await harness(off.root)).run(text), null);
    assert.equal(await (await harness(absent.root)).run(text), null);
  } finally {
    rm(on.root, off.root, absent.root);
  }
});

test('hook: worktree gate for mutating git, enabled vs disabled', async () => {
  const on = repo({ requireLinkedWorktree: true });
  const off = repo({ requireLinkedWorktree: false });
  const linkedParent = tmp();
  const linked = join(linkedParent, 'wt');
  try {
    git(on.root, 'worktree', 'add', '-q', '-b', 'feat/y', linked);
    const h = await harness(on.root);
    const msg = '[dfwsc-safety:worktree] Mutating Git commands must run in a linked worktree.';
    assert.equal(await h.run(shell('git commit -m x', on.root)), msg);
    assert.equal(await h.run(shell('git add .', on.root)), msg);
    assert.equal(await h.run(shell('git status', on.root)), null); // read-only git
    assert.equal(await h.run(shell('ls', on.root)), null); // non-git
    assert.equal(await h.run(shell('git commit -m x', linked)), null); // linked worktree allowed
    // no workdir: the shell runs in the session directory (primary checkout here) -> denied.
    assert.equal(await h.run(shell('git add .')), msg);
    // a dynamic cd target stays unresolved -> denied with the clear reason.
    assert.equal(
      await h.run(shell('cd "$X" && git add .')),
      '[dfwsc-safety:worktree] Mutating Git commands need a resolvable working directory (cwd is missing or a cd/-C target is dynamic); they must run in a linked worktree.',
    );
    assert.equal(await (await harness(off.root)).run(shell('git commit -m x', off.root)), null);
  } finally {
    rm(on.root, off.root, linkedParent);
  }
});

test('hook: worktree gate for edit/write/patch, enabled vs disabled', async () => {
  const on = repo({ requireLinkedWorktree: true });
  const off = repo({});
  const linkedParent = tmp();
  const linked = join(linkedParent, 'wt');
  try {
    git(on.root, 'worktree', 'add', '-q', '-b', 'feat/z', linked);
    const h = await harness(on.root);
    const msg = '[dfwsc-safety:worktree] File edits must run in a linked worktree.';
    for (const tool of ['edit', 'write', 'patch']) {
      assert.equal(await h.run({ tool, input: { path: 'a.txt' } }), msg);
    }
    assert.equal(await h.run({ tool: 'edit', input: { filePath: join(on.root, 'a.txt') } }), msg);
    // No path: the edit targets cwd. Primary cwd denies, linked cwd allows, missing cwd defaults to the session directory (primary) -> denied.
    assert.equal(await h.run({ tool: 'edit', input: { cwd: on.root } }), msg);
    assert.equal(await h.run({ tool: 'edit', input: { cwd: linked } }), null);
    assert.equal(await h.run({ tool: 'edit', input: {} }), msg);
    assert.equal(await h.run({ tool: 'edit', input: { path: join(linked, 'a.txt') } }), null);
    assert.equal(await h.run({ tool: 'read', input: { path: 'a.txt' } }), null);
    assert.equal(await (await harness(off.root)).run({ tool: 'edit', input: { path: 'a.txt' } }), null);
  } finally {
    rm(on.root, off.root, linkedParent);
  }
});

test('hook: checks-before-push stamp (temp git repo), enabled vs disabled', async () => {
  const on = repo({ requireVerificationBeforePush: true });
  const off = repo({ requireVerificationBeforePush: false });
  try {
    const h = await harness(on.root);
    const push = shell('git push origin feature', on.root);
    // no stamp -> deny
    assert.equal(
      await h.run(push),
      '[dfwsc-safety:verification] No verification stamp exists. Run "dfwsc-stack verify" first.',
    );
    assert.match(await h.run(shell('gh pr create --title t', on.root)), /dfwsc-safety:verification/);
    // valid stamp -> allow
    writeStamp(on.root, on.config);
    assert.equal(await h.run(push), null);
    assert.equal(await h.run(shell('gh pr create --title t', on.root)), null);
    // stale head -> deny
    writeStamp(on.root, on.config, { head: 'deadbeef' });
    assert.match(await h.run(push), /current commit has not been verified/);
    // dirty tree -> deny even with a valid stamp
    writeStamp(on.root, on.config);
    writeFileSync(join(on.root, 'dirty.txt'), 'x');
    assert.match(await h.run(push), /working tree is not clean/);
    rm(join(on.root, 'dirty.txt'));
    // exemptions: dry-run (--dry-run / -n), --delete, -d.
    writeStamp(on.root, on.config, { head: 'deadbeef' });
    assert.equal(await h.run(shell('git push --dry-run origin feature', on.root)), null);
    assert.equal(await h.run(shell('git push --delete origin feature', on.root)), null);
    assert.equal(await h.run(shell('git push -d origin feature', on.root)), null);
    assert.equal(await h.run(shell('git push -n origin feature', on.root)), null);
    // non-push commands never need a stamp
    assert.equal(await h.run(shell('git status', on.root)), null);
    // disabled
    assert.equal(await (await harness(off.root)).run(shell('git push origin feature', off.root)), null);
  } finally {
    rm(on.root, off.root);
  }
});

// ------------------------------------------------- execute.before hook: non-shell
test('hook: shared-database gate enabled vs disabled', async () => {
  const on = repo({ sharedDatabase: { enabled: true, deniedTables: ['users'] } });
  const off = repo({ sharedDatabase: { enabled: false } });
  try {
    const h = await harness(on.root);
    assert.equal(
      await h.run({ tool: 'supabase_execute_sql', input: { query: 'DELETE FROM x' } }),
      '[dfwsc-safety:shared-database] SQL blocked: unbounded-write.',
    );
    assert.match(await h.run({ tool: 'execute_sql', input: { query: 'INSERT INTO users (a) VALUES (1)' } }), /denied-table/);
    assert.equal(await h.run({ tool: 'execute_sql', input: { query: 'SELECT 1' } }), null);
    const hOff = await harness(off.root);
    assert.equal(await hOff.run({ tool: 'execute_sql', input: { query: 'DROP TABLE x' } }), null);
  } finally {
    rm(on.root, off.root);
  }
});

test('hook: subagent model / Done-when gate enabled vs disabled', async () => {
  const on = repo({ subagents: { requireModel: true, requireAcceptanceCriteria: true } });
  const off = repo({ subagents: {} });
  try {
    const h = await harness(on.root);
    assert.equal(await h.run({ tool: 'task', input: { prompt: 'x' } }), '[dfwsc-safety:subagent] model-required.');
    assert.equal(
      await h.run({ tool: 'task', input: { prompt: 'x', model: 'haiku' } }),
      '[dfwsc-safety:subagent] acceptance-criteria-required.',
    );
    assert.equal(await h.run({ tool: 'task', input: { prompt: 'Done when: ok', model: 'haiku' } }), null);
    assert.equal(await (await harness(off.root)).run({ tool: 'task', input: { prompt: 'x' } }), null);
  } finally {
    rm(on.root, off.root);
  }
});

test('hook: read-limit gate enabled vs disabled', async () => {
  const on = repo({ readLimits: { enabled: true, maxLines: 5 } });
  const off = repo({ readLimits: { enabled: false } });
  try {
    for (const r of [on, off]) writeFileSync(join(r.root, 'f.txt'), 'a\nb\nc\nd\ne\nf\ng\n');
    const h = await harness(on.root);
    assert.equal(
      await h.run({ tool: 'read', input: { path: 'f.txt' } }),
      '[dfwsc-safety:read-limit] bounded-read-required. Add a bounded read limit.',
    );
    assert.equal(await h.run({ tool: 'read', input: { path: 'f.txt', limit: 5 } }), null);
    assert.equal(await (await harness(off.root)).run({ tool: 'read', input: { path: 'f.txt' } }), null);
  } finally {
    rm(on.root, off.root);
  }
});

test('hook: edit-delegation gate (second hook) enabled vs disabled', async () => {
  const on = repo({ subagents: { requireDelegatedEdits: true } });
  const off = repo({ subagents: { requireDelegatedEdits: false } });
  try {
    const h = await harness(on.root, { sessions: { child: { parentID: 'p' }, root: { id: 'root' } } });
    assert.equal(h.hooks.filter(([n]) => n === 'execute.before').length, 2);
    assert.equal(
      await h.run({ tool: 'edit', input: { path: 'a' } }),
      '[dfwsc-safety:delegation] Cannot verify that this edit runs in a child session.',
    );
    assert.equal(
      await h.run({ tool: 'write', sessionID: 'root', input: { path: 'a' } }),
      '[dfwsc-safety:delegation] Primary-session edits are disabled; delegate this edit to a child agent.',
    );
    assert.equal(
      await h.run({ tool: 'patch', sessionID: 'unknown', input: {} }),
      '[dfwsc-safety:delegation] Primary-session edits are disabled; delegate this edit to a child agent.',
    );
    assert.equal(await h.run({ tool: 'edit', sessionID: 'child', input: { path: 'a' } }), null);
    assert.equal(await h.run({ tool: 'read', input: { path: 'a' } }), null);
    const hOff = await harness(off.root);
    assert.equal(hOff.hooks.filter(([n]) => n === 'execute.before').length, 1);
    assert.equal(await hOff.run({ tool: 'edit', input: { path: 'a' } }), null);
  } finally {
    rm(on.root, off.root);
  }
});

test('hook: invalid config blocks mutating git and gh pr, static rules still apply, rest allowed', async () => {
  const root = tmp();
  try {
    mkdirSync(join(root, '.dfwsc'));
    writeFileSync(join(root, '.dfwsc/config.json'), '{not json');
    const h = await harness(root);
    assert.match(await h.run(shell('git push origin feature')), /^\[dfwsc-safety:config\] .*\.dfwsc\/config\.json/);
    assert.equal(await h.run(shell('git status')), null);
    assert.equal(await h.run({ tool: 'task', input: {} }), null);
    assert.match(await h.run(shell('git push -f origin x')), /force-push/);
  } finally {
    rm(root);
  }
});

test('setup registers context hooks only when configured', async () => {
  const plain = repo({});
  const withResp = repo({ responses: { requireHandbackChecklist: true, maxTokens: 100 } });
  try {
    assert.equal((await harness(plain.root)).hooks.some(([n]) => n === 'session:context'), false);
    const h = await harness(withResp.root);
    const ctxHook = h.hooks.find(([n]) => n === 'session:context')[1];
    const event = { system: [], options: { maxTokens: 500 } };
    ctxHook(event);
    assert.equal(event.system.length, 1);
    assert.match(event.system[0].text, /Acceptance check/);
    assert.equal(event.options.maxTokens, 100);
  } finally {
    rm(plain.root, withResp.root);
  }
});
