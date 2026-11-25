// The optional safety add-on (addons/safety/): the gate plugin through a fake OpenCode ctx, and the
// `safety` CLI. The add-on is not part of init and never enters the installed engine.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  inspectCommand, inspectPublicText, inspectRead, inspectSharedDatabase, inspectSubagent,
  isPrimaryCheckout, setup as setupSafetyPlugin,
} from '../addons/safety/plugin/index.js';

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(source, 'bin/dfwsc.mjs');
const pluginPath = '.opencode/plugins/dfwsc-safety/index.js';
const configPath = '.opencode/plugins/dfwsc-safety/config.json';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-safety-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  return root;
}
function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function committedFixture(t) {
  const root = fixture(t);
  git(root, 'init'); git(root, 'config', 'user.email', 'test@example.com'); git(root, 'config', 'user.name', 'Test User');
  git(root, 'add', '.'); git(root, 'commit', '-m', 'test fixture');
  return root;
}
// Write the add-on's config with the named gates on (and any settings), then run the plugin's setup.
async function load(root, gates = {}, extra = {}) {
  mkdirSync(join(root, dirname(configPath)), { recursive: true });
  writeFileSync(join(root, configPath), JSON.stringify({ schemaVersion: 1, gates: Object.fromEntries(Object.entries(gates).map(([name, settings]) => [name, { enabled: true, ...settings }])) }));
  const before = [];
  await setupSafetyPlugin({ location: { directory: root }, tool: { hook(name, callback) { assert.equal(name, 'execute.before'); before.push(callback); } }, session: { hook() {}, ...extra.session } });
  return before;
}
const run = (hooks, event) => Promise.all(hooks.map(async hook => hook(event)));
const dfwsc = (root, ...args) => {
  const result = spawnSync(process.execPath, [cli, ...args, '--project', root], { encoding: 'utf8' });
  let data = null; try { data = JSON.parse(result.stdout); } catch { /* not JSON */ }
  return { status: result.status, data, stdout: result.stdout, stderr: result.stderr };
};

test('git gate blocks dangerous git commands', () => {
  const blocked = [
    ['git push --force origin feature', 'force-push'],
    ['git -C ../app push -f origin feature', 'force-push'],
    ['git push origin main', 'default-branch-push'],
    ['git push origin HEAD:refs/heads/main', 'default-branch-push'],
    ['git commit --no-verify -m "skip hooks"', 'hook-bypass'],
    ['HUSKY=0 git push origin feature', 'hook-bypass'],
    ['git -c core.hooksPath=/dev/null commit -m unsafe', 'hook-bypass'],
    ['git reset --hard HEAD~1', 'hard-reset'],
    ['git clean -fd', 'git-clean'],
    ['git checkout --force main', 'forced-checkout'],
    ['git worktree remove ../feature --force', 'forced-worktree-removal'],
    ['git branch -D feature', 'branch-delete'],
    ['git commit -m "Generated with Claude Code"', 'agent-attribution'],
    ['gh pr create --body "Co-authored-by: Claude"', 'agent-attribution'],
  ];
  for (const [command, expected] of blocked) assert.equal(inspectCommand(command)?.id, expected, command);
});

test('git gate allows ordinary git workflow commands', () => {
  for (const command of ['git status --short', 'git commit -m "feat: safe commit"', 'git push -u origin feature/safe', 'git reset --soft HEAD~1', 'git worktree remove ../finished', 'npm test']) {
    assert.equal(inspectCommand(command), null, command);
  }
});

test('public-text gate blocks private details and configured terms', () => {
  assert.equal(inspectPublicText('git commit -m "use 10.2.3.4"'), 'private-ip');
  assert.equal(inspectPublicText('gh pr create --body "email dev@example.com"'), 'email');
  assert.equal(inspectPublicText('gh issue create --body "see api.internal"'), 'private-host');
  assert.equal(inspectPublicText('git tag -m "Project Falcon release"', { blockedTerms: ['project falcon'] }), 'blocked-term');
  assert.equal(inspectPublicText('git commit -m "document public API"'), null);
  assert.equal(inspectPublicText('npm test -- --host localhost'), null);
});

test('sql-scope gate blocks unsafe SQL and allows bounded policy writes', () => {
  const policy = { allowedTables: ['app.tasks'], deniedTables: ['app.accounts'], denySchemaChanges: true, requireWhereForUpdateDelete: true };
  assert.equal(inspectSharedDatabase('db_apply_migration', { query: 'ALTER TABLE app.tasks ADD x text' }, policy), 'schema-change');
  assert.equal(inspectSharedDatabase('db_execute_sql', { query: 'DELETE FROM app.tasks' }, policy), 'unbounded-write');
  assert.equal(inspectSharedDatabase('db_execute_sql', { query: 'UPDATE app.accounts SET name = $1 WHERE id = $2' }, policy), 'denied-table');
  assert.equal(inspectSharedDatabase('db_execute_sql', { query: 'INSERT INTO public.audit_log(message) VALUES ($1)' }, policy), 'table-not-allowed');
  assert.equal(inspectSharedDatabase('db_execute_sql', { query: 'UPDATE app.tasks SET status = $1 WHERE id = $2' }, policy), null);
  assert.equal(inspectSharedDatabase('read', { query: 'DROP TABLE app.tasks' }, policy), null);
});

test('subagent gate requires configured model and acceptance criteria', () => {
  const policy = { requireModel: true, requireAcceptanceCriteria: true };
  assert.equal(inspectSubagent('subagent', { agent: 'executor', prompt: 'Implement it.' }, policy), 'model-required');
  assert.equal(inspectSubagent('subagent', { agent: 'executor', model: 'provider/model', prompt: 'Implement it.' }, policy), 'acceptance-criteria-required');
  assert.equal(inspectSubagent('subagent', { agent: 'executor', model: 'provider/model', prompt: 'Implement it.\n\nDone when: tests pass.' }, policy), null);
  assert.equal(inspectSubagent('subagent', { sessionID: 'ses_existing' }, policy), null);
  assert.equal(inspectSubagent('read', {}, policy), null);
});

test('read-limit gate requires bounded reads for large text files', t => {
  const root = fixture(t);
  const path = join(root, 'large.txt');
  writeFileSync(path, 'line\n'.repeat(12));
  const policy = { enabled: true, maxLines: 10, maxBytes: 10_000 };
  assert.equal(inspectRead('read', { path }, policy, root), 'bounded-read-required');
  assert.equal(inspectRead('read', { path, limit: 10 }, policy, root), null);
  assert.equal(inspectRead('read', { path, limit: 11 }, policy, root), 'bounded-read-required');
  assert.equal(inspectRead('read', { path: join(root, 'missing.txt') }, policy, root), null);
});

test('plugin with every gate off lets everything through', async t => {
  const root = fixture(t);
  const hooks = await load(root, {});
  await run(hooks, { tool: 'shell', input: { command: 'git push --force origin main' } });
  await run(hooks, { tool: 'edit', input: { path: 'package.json' } });
});

test('plugin without a config file lets everything through', async t => {
  const root = fixture(t);
  const hooks = [];
  await setupSafetyPlugin({ location: { directory: root }, tool: { hook(_n, callback) { hooks.push(callback); } }, session: { hook() {} } });
  await run(hooks, { tool: 'shell', input: { command: 'git reset --hard' } });
});

test('plugin rejects unsafe shell execution only when the git gate is on', async t => {
  const root = fixture(t);
  const hooks = await load(root, { git: {} });
  await assert.rejects(run(hooks, { tool: 'shell', input: { command: 'git push --force origin feature' } }), /dfwsc-safety:force-push/);
  await assert.doesNotReject(run(hooks, { tool: 'shell', input: { command: 'git push origin feature' } }));
});

test('plugin enforces enabled public-text and sql-scope gates', async t => {
  const root = fixture(t);
  const hooks = await load(root, { 'public-text': { blockedTerms: ['client-secret-name'] }, 'sql-scope': { allowedTables: ['tasks'], deniedTables: [], denySchemaChanges: true, requireWhereForUpdateDelete: true } });
  await assert.rejects(run(hooks, { tool: 'shell', input: { command: 'gh pr create --body "client-secret-name"' } }), /dfwsc-safety:public-text/);
  await assert.rejects(run(hooks, { tool: 'db_execute_sql', input: { query: 'DELETE FROM tasks' } }), /dfwsc-safety:sql-scope/);
  await assert.doesNotReject(run(hooks, { tool: 'db_execute_sql', input: { query: 'UPDATE tasks SET status = $1 WHERE id = $2' } }));
});

test('plugin enforces enabled subagent and read-limit gates', async t => {
  const root = fixture(t);
  writeFileSync(join(root, 'large.txt'), 'one\ntwo\nthree\n');
  const hooks = await load(root, { subagent: { requireModel: true, requireAcceptanceCriteria: true }, 'read-limit': { maxLines: 2, maxBytes: 100 } });
  await assert.rejects(run(hooks, { tool: 'subagent', input: { agent: 'executor', prompt: 'Do it.' } }), /dfwsc-safety:subagent/);
  await assert.rejects(run(hooks, { tool: 'read', input: { path: 'large.txt' } }), /dfwsc-safety:read-limit/);
});

test('delegation gate blocks primary-session edits and permits child-session edits', async t => {
  const root = fixture(t);
  let parentID;
  const hooks = await load(root, { delegation: {} }, { session: { get() { return { id: 'ses_test', parentID }; } } });
  const edit = { tool: 'edit', sessionID: 'ses_test', input: { path: 'package.json' } };
  await assert.rejects(run(hooks, edit), /dfwsc-safety:delegation/);
  parentID = 'ses_parent';
  await assert.doesNotReject(run(hooks, edit));
  await assert.doesNotReject(run(hooks, { tool: 'read', sessionID: 'ses_test', input: { path: 'package.json' } }));
});

test('linked-worktree detection distinguishes primary and linked checkouts', t => {
  const root = committedFixture(t);
  const linked = mkdtempSync(join(tmpdir(), 'dfwsc-safety-wt-'));
  rmSync(linked, { recursive: true, force: true });
  t.after(() => { spawnSync('git', ['worktree', 'remove', '--force', linked], { cwd: root }); rmSync(linked, { recursive: true, force: true }); });
  git(root, 'worktree', 'add', '-b', 'test-linked', linked);
  assert.equal(isPrimaryCheckout(root), true);
  assert.equal(isPrimaryCheckout(linked), false);
});

test('worktree gate blocks primary edits and mutating git, and allows a linked worktree', async t => {
  const root = committedFixture(t);
  const linked = mkdtempSync(join(tmpdir(), 'dfwsc-safety-wtg-'));
  rmSync(linked, { recursive: true, force: true });
  t.after(() => { spawnSync('git', ['worktree', 'remove', '--force', linked], { cwd: root }); rmSync(linked, { recursive: true, force: true }); });
  git(root, 'worktree', 'add', '-b', 'test-worktree-gate', linked);
  const primary = await load(root, { worktree: {} });
  await assert.rejects(run(primary, { tool: 'edit', input: { path: join(root, 'package.json') } }), /dfwsc-safety:worktree/);
  await assert.rejects(run(primary, { tool: 'shell', input: { command: 'git add package.json' } }), /dfwsc-safety:worktree/);
  const inLinked = await load(linked, { worktree: {} });
  await assert.doesNotReject(run(inLinked, { tool: 'edit', input: { path: join(linked, 'package.json') } }));
  await assert.doesNotReject(run(inLinked, { tool: 'shell', input: { command: 'git add package.json' } }));
});

test('default init --hosts opencode installs no safety plugin', t => {
  const root = fixture(t);
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
  const init = dfwsc(root, 'init', '--hosts', 'opencode');
  assert.equal(init.status, 0, init.stdout + init.stderr);
  assert.equal(existsSync(join(root, '.opencode/plugins/dfwsc-safety')), false);
  assert.equal(existsSync(join(root, '.dfwsc/engine/addons')), false, 'the add-on is not copied into the engine');
  assert.equal(init.data.changes.some(change => change.path.includes('safety')), false);
});

test('safety install with no --gates leaves every gate off, and status says so and names what is unproven', t => {
  const root = fixture(t);
  mkdirSync(join(root, '.opencode'));
  const install = dfwsc(root, 'safety', 'install');
  assert.equal(install.status, 0, install.stdout + install.stderr);
  assert.ok(existsSync(join(root, pluginPath)));
  const config = JSON.parse(readFileSync(join(root, configPath), 'utf8'));
  assert.ok(Object.keys(config.gates).length >= 6);
  for (const gate of Object.values(config.gates)) assert.equal(gate.enabled, false);
  const status = dfwsc(root, 'safety', 'status');
  assert.equal(status.status, 0, status.stdout + status.stderr);
  assert.equal(status.data.plugin, 'present');
  assert.ok(Object.values(status.data.gates).every(state => state === 'off'), JSON.stringify(status.data.gates));
  assert.match(JSON.stringify(status.data.unproven), /never observed on a live tool call/);
});

test('safety status reports an unreadable or unparseable config as an error, not as every gate off', t => {
  const root = fixture(t);
  mkdirSync(join(root, '.opencode'));
  assert.equal(dfwsc(root, 'safety', 'install', '--gates', 'git').status, 0);
  for (const broken of ['{ not json', '[]', 'null']) {
    writeFileSync(join(root, configPath), broken);
    const status = dfwsc(root, 'safety', 'status');
    assert.notEqual(status.status, 0, `${broken}: ${status.stdout}`);
    assert.equal(status.data.ok, false);
    assert.match(status.data.error, /config\.json/);
    assert.match(status.data.error, /cannot be read|not valid|unreadable/i);
    assert.equal(status.data.gates, undefined, 'no gate states are claimed');
  }
  rmSync(join(root, configPath));
  assert.equal(dfwsc(root, 'safety', 'status').status, 0, 'an absent config is still plain "all off"');
});

test('safety install --gates turns on only the named gates; an unknown gate is refused', t => {
  const root = fixture(t);
  mkdirSync(join(root, '.opencode'));
  const bad = dfwsc(root, 'safety', 'install', '--gates', 'git,nonsense');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout, /nonsense/);
  assert.equal(existsSync(join(root, pluginPath)), false);
  assert.equal(dfwsc(root, 'safety', 'install', '--gates', 'git,public-text').status, 0);
  const { gates } = dfwsc(root, 'safety', 'status').data;
  assert.equal(gates.git, 'on'); assert.equal(gates['public-text'], 'on'); assert.equal(gates.worktree, 'off');
});

test('safety install refuses a project with no OpenCode and writes nothing', t => {
  const root = fixture(t);
  const install = dfwsc(root, 'safety', 'install', '--gates', 'git');
  assert.notEqual(install.status, 0);
  assert.match(install.stdout, /OpenCode/);
  assert.equal(existsSync(join(root, '.opencode')), false);
});

test('an edited plugin is reported by status and kept by safety uninstall; unedited files are removed', t => {
  const root = fixture(t);
  mkdirSync(join(root, '.opencode'));
  assert.equal(dfwsc(root, 'safety', 'install', '--gates', 'git').status, 0);
  writeFileSync(join(root, pluginPath), `${readFileSync(join(root, pluginPath), 'utf8')}\n// local edit\n`);
  assert.equal(dfwsc(root, 'safety', 'status').data.plugin, 'edited');
  const reinstall = dfwsc(root, 'safety', 'install', '--gates', 'git');
  assert.notEqual(reinstall.status, 0, 'install does not overwrite an edited plugin');
  const uninstall = dfwsc(root, 'safety', 'uninstall');
  assert.equal(uninstall.status, 0, uninstall.stdout + uninstall.stderr);
  assert.match(readFileSync(join(root, pluginPath), 'utf8'), /local edit/);
  assert.deepEqual(uninstall.data.kept, [pluginPath]);
  assert.equal(existsSync(join(root, configPath)), false, 'the unedited config is removed');

  const clean = fixture(t);
  mkdirSync(join(clean, '.opencode'));
  dfwsc(clean, 'safety', 'install');
  assert.equal(dfwsc(clean, 'safety', 'uninstall').status, 0);
  assert.equal(existsSync(join(clean, '.opencode/plugins/dfwsc-safety')), false);
});
