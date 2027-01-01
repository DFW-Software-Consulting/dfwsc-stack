// `init --omp-mode project`: installs only the OMP subset, through the same init, doctor, uninstall and recovery paths.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as distribution from '../scripts/check-distribution.mjs';
import { doctorProject, installProject, uninstallProject } from '../scripts/install.mjs';
import { applyTransaction, rollbackProject } from '../scripts/recovery.mjs';
import { statusProject } from '../scripts/status.mjs';
import { projectNotice } from '../scripts/updates.mjs';

const source = fileURLToPath(new URL('../', import.meta.url));
const cli = join(source, 'bin/dfwsc-stack.mjs');
const CONFIG = '.dfwsc/config.json';
const MANIFEST = '.dfwsc/install-manifest.json';
const OMP = { ompMode: 'project' };
const EXTENSION = '.omp/extensions/dfwsc-safety.js';
const OTHER_HOSTS = ['.claude', '.codex', '.agents', '.opencode', 'opencode.json'];

const sha = (content) => createHash('sha256').update(content).digest('hex');
const files = (directory) => (existsSync(directory) ? readdirSync(directory, { withFileTypes: true }) : []).flatMap((entry) => {
  const path = join(directory, entry.name);
  return entry.isDirectory() ? files(path) : [path];
});
const names = (directory) => files(directory).map((path) => relative(directory, path).split(sep).join('/'));
// The D4 file set, read from the templates.
const templates = join(source, 'templates');
const EXPECTED = [
  EXTENSION, '.omp/commands/dfwsc.md', '.omp/agents/dfwsc-reviewer.md',
  ...names(join(templates, '.opencode/skills')).map((name) => `.omp/skills/${name}`),
  ...names(join(templates, '.dfwsc/hooks/lib')).map((name) => `.dfwsc/hooks/lib/${name}`),
  '.dfwsc/THIRD-PARTY-NOTICES.md', CONFIG, MANIFEST,
].sort();
const installed = (root) => names(root).filter((name) => !/^(?:\.git\/|\.git$|\.dfwsc\/recovery\/)/.test(name)).sort();
const contents = (root) => Object.fromEntries(installed(root).map((name) => [name, readFileSync(join(root, name), 'utf8')]));
// Every entry below `directory`, including .git and empty directories.
function tree(directory, prefix = '') {
  return readdirSync(directory).sort().flatMap((name) => {
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return [[`${prefix}${name}`, `link:${readlinkSync(path)}`]];
    if (stat.isDirectory()) return [[`${prefix}${name}/`, ''], ...tree(path, `${prefix}${name}/`)];
    return [[`${prefix}${name}`, `${stat.mtimeMs}:${sha(readFileSync(path))}`]];
  });
}

function put(root, name, content) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), content);
}
const readJson = (root, name) => JSON.parse(readFileSync(join(root, name), 'utf8'));
const writeJson = (root, name, value) => put(root, name, JSON.stringify(value, null, 2));
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
function commit(root) {
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'fixture');
}
function directory(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-omp-mode-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function repository(t) {
  const root = directory(t);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'test');
  put(root, 'package.json', JSON.stringify({ scripts: { test: 'node -e ""' } }));
  return root;
}
function ompProject(t) {
  const root = repository(t);
  const result = installProject(root, OMP);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(added(root), EXPECTED);
  return root;
}
const added = (root) => installed(root).filter((name) => name !== 'package.json');
function journals(root) {
  const store = join(root, '.git/dfwsc-installer');
  return readdirSync(store).filter((name) => name.endsWith('.json'))
    .map((name) => ({ id: name.slice(0, -5), ...JSON.parse(readFileSync(join(store, name), 'utf8')) }))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

async function handlers(root) {
  const registered = new Map();
  const extension = await import(`${join(root, EXTENSION)}?test=${Date.now()}-${Math.random()}`);
  await extension.default({ on: (name, handler) => registered.set(name, handler) });
  return registered;
}

test('installs exactly the OMP subset with a schema 2 manifest and an omp completion gate', (t) => {
  const root = repository(t);
  const result = installProject(root, OMP);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.ompMode, 'project');
  assert.deepEqual(added(root), EXPECTED);
  for (const name of OTHER_HOSTS) assert.equal(existsSync(join(root, name)), false, name);
  const manifest = readJson(root, MANIFEST);
  assert.deepEqual(Object.keys(manifest), ['schemaVersion', 'owner', 'version', 'mode', 'files']);
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.mode, 'omp-project');
  assert.deepEqual(Object.keys(manifest.files).sort(), EXPECTED.filter((name) => name !== MANIFEST));
  assert.deepEqual(readJson(root, CONFIG).safety.completion, { enabled: true, hosts: ['omp'] });
  assert.ok(result.warnings.some((warning) => /Commit .*launch `omp` from the repository root/.test(warning)));
  assert.equal(result.warnings.some((warning) => /Codex|OpenCode|opencode/.test(warning)), false, result.warnings.join('\n'));
  assert.doesNotMatch(readFileSync(join(root, MANIFEST), 'utf8'), new RegExp(root));
});

test('dry run lists the changes and writes nothing anywhere in the tree', (t) => {
  const root = repository(t);
  commit(root);
  const before = tree(root);
  const result = installProject(root, { ...OMP, dryRun: true });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.ompMode, 'project');
  assert.deepEqual(result.changes.map(({ path }) => path).sort(), EXPECTED);
  assert.deepEqual(tree(root), before);
});

test('the CLI accepts the flag only on init and only with the value project', (t) => {
  const root = repository(t);
  for (const args of [
    ['init', '--omp-mode', 'full'], ['init', '--omp-mode'], ['init', '--omp-mode', '--dry-run'],
    ['doctor', '--omp-mode', 'project'], ['uninstall', '--omp-mode', 'project'],
  ]) {
    const result = run(...args, '--target', root);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /--omp-mode/, args.join(' '));
    assert.match(result.stdout, /Usage:/, args.join(' '));
  }
  assert.deepEqual(added(root), []);
  assert.equal(installProject(root, { ompMode: 'full' }).ok, false);
  assert.deepEqual(added(root), []);
});

test('CLI init, doctor and uninstall round trip in a Git repository', (t) => {
  const root = repository(t);
  const init = run('init', '--target', root, '--omp-mode', 'project');
  assert.equal(init.status, 0, init.stdout + init.stderr);
  assert.deepEqual(added(root), EXPECTED);
  const doctor = run('doctor', '--target', root);
  assert.equal(doctor.status, 0, doctor.stdout);
  const uninstall = run('uninstall', '--target', root);
  assert.equal(uninstall.status, 0, uninstall.stdout);
  assert.deepEqual(added(root), [CONFIG]);
});

test('repeat init stays OMP-only with or without the flag', (t) => {
  const root = ompProject(t);
  const before = contents(root);
  for (const options of [OMP, {}]) {
    const result = installProject(root, options);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.ompMode, 'project');
    assert.deepEqual(result.changes, []);
  }
  assert.deepEqual(contents(root), before);
});

test('update from an older version removes unmodified obsolete files and keeps modified ones', (t) => {
  const root = ompProject(t);
  const manifest = readJson(root, MANIFEST);
  manifest.version = '0.0.1';
  const old = '.omp/commands/dfwsc.md';
  put(root, old, 'older release\n');
  manifest.files[old] = sha('older release\n');
  put(root, '.omp/skills/dfwsc-gone/SKILL.md', 'gone\n');
  manifest.files['.omp/skills/dfwsc-gone/SKILL.md'] = sha('gone\n');
  put(root, '.omp/skills/dfwsc-edited/SKILL.md', 'edited by the project\n');
  manifest.files['.omp/skills/dfwsc-edited/SKILL.md'] = sha('as shipped\n');
  writeJson(root, MANIFEST, manifest);

  const result = installProject(root);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(readFileSync(join(root, old), 'utf8'), readFileSync(join(templates, old), 'utf8'));
  assert.equal(existsSync(join(root, '.omp/skills/dfwsc-gone/SKILL.md')), false);
  assert.equal(readFileSync(join(root, '.omp/skills/dfwsc-edited/SKILL.md'), 'utf8'), 'edited by the project\n');
  assert.ok(result.warnings.includes('Preserved modified obsolete file: .omp/skills/dfwsc-edited/SKILL.md'));
  assert.notEqual(readJson(root, MANIFEST).version, '0.0.1');
  assert.equal(readJson(root, MANIFEST).schemaVersion, 2);
});

test('a modified managed file or an unowned file at a managed path is a conflict and nothing is written', (t) => {
  const modified = ompProject(t);
  put(modified, EXTENSION, 'custom\n');
  rmSync(join(modified, '.omp/commands/dfwsc.md'));
  const result = installProject(modified, OMP);
  assert.equal(result.ok, false);
  assert.equal(result.ompMode, 'project');
  assert.deepEqual(result.conflicts.map(({ path }) => path), [EXTENSION]);
  assert.equal(readFileSync(join(modified, EXTENSION), 'utf8'), 'custom\n');
  assert.equal(existsSync(join(modified, '.omp/commands/dfwsc.md')), false);

  const unowned = repository(t);
  put(unowned, EXTENSION, 'mine\n');
  const refused = installProject(unowned, OMP);
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.conflicts.map(({ path }) => path), [EXTENSION]);
  assert.deepEqual(added(unowned), [EXTENSION]);
});

test('a symlinked managed path is refused', (t) => {
  const root = repository(t);
  const outside = directory(t);
  symlinkSync(outside, join(root, '.omp'));
  for (const dryRun of [true, false]) {
    const result = installProject(root, { ...OMP, dryRun });
    assert.equal(result.ok, false);
    assert.equal(result.ompMode, 'project');
    assert.match(result.error, /symlink/i);
  }
  assert.deepEqual(readdirSync(outside), []);
});

test('uninstall removes unmodified files and keeps modified and unrelated ones', (t) => {
  const root = ompProject(t);
  put(root, '.omp/commands/dfwsc.md', 'custom\n');
  put(root, '.omp/commands/mine.md', 'mine\n');
  const result = uninstallProject(root);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(added(root), [CONFIG, '.omp/commands/dfwsc.md', '.omp/commands/mine.md']);
});

test('uninstall keeps the shared library and manifest while a modified extension remains', (t) => {
  const root = ompProject(t);
  put(root, EXTENSION, 'custom\n');
  const result = uninstallProject(root);
  assert.equal(result.ok, false);
  assert.equal(existsSync(join(root, '.dfwsc/hooks/lib/core.mjs')), true);
  assert.equal(existsSync(join(root, MANIFEST)), true);
});

test('uninstall leaves user-owned host files byte-identical', (t) => {
  const root = ompProject(t);
  const owned = {
    '.claude/settings.json': '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"node .dfwsc/hooks/dfwsc-hook.mjs claude"}]}]}}\n',
    '.codex/hooks.json': '{ "hooks": {} }\n',
    'opencode.json': '{"automations":false,   "tools": {"execute": false}}\n',
  };
  for (const [name, content] of Object.entries(owned)) put(root, name, content);
  const result = uninstallProject(root);
  assert.equal(result.ok, true, JSON.stringify(result));
  for (const [name, content] of Object.entries(owned)) assert.equal(readFileSync(join(root, name), 'utf8'), content, name);
  assert.deepEqual(result.changes.map(({ path }) => path).filter((path) => Object.hasOwn(owned, path)), []);
});

test('the flag on a full install is refused before any project file changes', (t) => {
  const root = repository(t);
  assert.equal(installProject(root).ok, true);
  const before = contents(root);
  for (const dryRun of [true, false]) {
    const result = installProject(root, { ...OMP, dryRun });
    assert.equal(result.ok, false);
    assert.match(result.error, /no project files changed.*uninstall/i);
    assert.deepEqual(result.changes, []);
  }
  assert.deepEqual(contents(root), before);
  const cliResult = run('init', '--target', root, '--omp-mode', 'project');
  assert.equal(cliResult.status, 1);
});

test('a subdirectory target is refused, also for plain init under an OMP-only root', (t) => {
  const fresh = repository(t);
  mkdirSync(join(fresh, 'nested'));
  for (const dryRun of [true, false]) {
    const result = installProject(join(fresh, 'nested'), { ...OMP, dryRun });
    assert.equal(result.ok, false);
    assert.match(result.error, /no project files changed/i);
    assert.ok(result.error.includes(fresh), result.error);
  }
  assert.deepEqual(added(fresh), []);

  const omp = ompProject(t);
  mkdirSync(join(omp, 'nested/deeper'), { recursive: true });
  const plain = installProject(join(omp, 'nested/deeper'));
  assert.equal(plain.ok, false);
  assert.ok(plain.error.includes(omp), plain.error);
  assert.deepEqual(readdirSync(join(omp, 'nested/deeper')), []);

  const full = repository(t);
  assert.equal(installProject(full).ok, true);
  mkdirSync(join(full, 'nested'));
  assert.equal(installProject(join(full, 'nested')).ok, true);
});

test('inherited repository variables do not move the root', (t) => {
  const root = repository(t);
  const other = repository(t);
  mkdirSync(join(root, 'nested'));
  const previous = [process.env.GIT_DIR, process.env.GIT_WORK_TREE];
  process.env.GIT_DIR = join(other, '.git');
  process.env.GIT_WORK_TREE = other;
  try {
    assert.equal(installProject(join(root, 'nested'), { ...OMP, dryRun: true }).ok, false);
    assert.equal(installProject(root, { ...OMP, dryRun: true }).ok, true);
  } finally {
    for (const [index, name] of ['GIT_DIR', 'GIT_WORK_TREE'].entries()) {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    }
  }
});

test('a linked worktree is its own root', (t) => {
  const root = repository(t);
  commit(root);
  const linked = join(directory(t), 'linked');
  git(root, 'worktree', 'add', '-q', '-b', 'linked', linked);
  const result = installProject(linked, OMP);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(added(linked), EXPECTED);
  assert.deepEqual(added(root), []);
});

test('a non-Git directory installs, updates and uninstalls', (t) => {
  const root = directory(t);
  assert.equal(installProject(root, OMP).ok, true);
  assert.deepEqual(installed(root), EXPECTED);
  assert.deepEqual(installProject(root).changes, []);
  assert.equal(doctorProject(root).checks.find(({ name }) => name === 'managed files').ok, true);
  assert.equal(uninstallProject(root).ok, true);
  assert.deepEqual(installed(root), [CONFIG]);
});

test('a partial write is rolled back', (t) => {
  const root = ompProject(t);
  const [journal] = journals(root);
  const operations = journal.entries.map(({ path, after }) => ({ path, content: Buffer.from(after, 'base64') }));
  assert.equal(rollbackProject(root, journal.id).ok, true);
  assert.deepEqual(added(root), []);
  assert.throws(() => applyTransaction(root, operations, { failAfter: operations.length - 1 }), /Rolled back/);
  assert.deepEqual(added(root), []);
});

test('rollback returns to before the install', (t) => {
  const root = ompProject(t);
  const result = rollbackProject(root, journals(root).at(-1).id);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(added(root), []);
});

test('rollback of an OMP-only install after a full uninstall restores the uninstalled state', (t) => {
  const root = repository(t);
  assert.equal(installProject(root).ok, true);
  assert.equal(uninstallProject(root).ok, true);
  const before = contents(root);
  assert.equal(installProject(root, OMP).ompMode, 'project');
  const result = rollbackProject(root, journals(root).at(-1).id);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(contents(root), before);
});

test('an omitted omp completion host is warned, fails doctor, and blocks a stop once added', async (t) => {
  const root = repository(t);
  assert.equal(installProject(root).ok, true);
  assert.equal(uninstallProject(root).ok, true);
  const preserved = readFileSync(join(root, CONFIG), 'utf8');
  const init = installProject(root, OMP);
  assert.equal(init.ok, true, JSON.stringify(init));
  assert.ok(init.warnings.some((warning) => /safety\.completion\.hosts.*"omp"/.test(warning)), init.warnings.join('\n'));
  assert.equal(readFileSync(join(root, CONFIG), 'utf8'), preserved);
  const failed = doctorProject(root);
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.checks.filter(({ ok }) => !ok).map(({ name }) => name), ['omp completion gate']);

  const config = readJson(root, CONFIG);
  config.safety.completion.hosts.push('omp');
  writeJson(root, CONFIG, config);
  const passed = doctorProject(root);
  assert.equal(passed.ok, true, JSON.stringify(passed));

  commit(root);
  const registered = await handlers(root);
  const ctx = { cwd: root, sessionId: 'stop-session' };
  await registered.get('session_start')({}, ctx);
  put(root, 'changed.txt', 'change\n');
  const decision = await registered.get('session_stop')({}, ctx);
  assert.equal(decision?.decision, 'block');
  assert.match(decision.reason, /completion/);
});

test('uninstall warns when the preserved config does not list claude', (t) => {
  const root = ompProject(t);
  const result = uninstallProject(root);
  assert.ok(result.warnings.some((warning) => /safety\.completion\.hosts.*claude/.test(warning)), result.warnings.join('\n'));

  const both = ompProject(t);
  const config = readJson(both, CONFIG);
  config.safety.completion.hosts = ['claude', 'omp'];
  writeJson(both, CONFIG, config);
  assert.equal(uninstallProject(both).warnings.some((warning) => /completion\.hosts/.test(warning)), false);
});

test('the installed extension enforces a gate from the installed library', async (t) => {
  const readLimit = (root) => {
    const config = readJson(root, CONFIG);
    config.safety.readLimits = { enabled: true, maxBytes: 2, maxLines: 1 };
    writeJson(root, CONFIG, config);
    put(root, 'small.txt', 'more than two bytes\n');
  };
  const read = async (root) => (await handlers(root)).get('tool_call')({ toolName: 'read', input: { path: 'small.txt' } }, { cwd: root });

  const complete = ompProject(t);
  readLimit(complete);
  assert.match((await read(complete)).reason, /bounded-read-required/);

  const broken = ompProject(t);
  readLimit(broken);
  rmSync(join(broken, '.dfwsc/hooks/lib/gates/read-limit.mjs'));
  assert.doesNotMatch((await read(broken))?.reason ?? '', /bounded-read-required/);
});

test('doctor reports only OMP in OMP-only mode and still checks unrecorded hooks', (t) => {
  const root = ompProject(t);
  const result = doctorProject(root);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.checks.some(({ name }) => /opencode|claude hooks|codex hooks/.test(name)), false);
  assert.deepEqual(Object.keys(result.activation), ['omp']);
  put(root, '.claude/settings.json', '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"node .dfwsc/hooks/dfwsc-hook.mjs"}]}]}}\n');
  const stale = doctorProject(root);
  assert.equal(stale.checks.find(({ name }) => name === 'dead hooks').ok, false);
});

test('status reports the mode only for OMP-only installs, and the update notice accepts both', (t) => {
  const omp = ompProject(t);
  commit(omp);
  assert.equal(statusProject(omp).ompMode, 'project');
  const manifest = readJson(omp, MANIFEST);
  writeJson(omp, MANIFEST, { ...manifest, version: '0.0.1' });
  assert.match(projectNotice(omp, '9.0.0'), /uses stack 0\.0\.1/);
  writeJson(omp, MANIFEST, { ...manifest, schemaVersion: 3, version: '0.0.1' });
  assert.equal(projectNotice(omp, '9.0.0'), null);

  const full = repository(t);
  assert.equal(installProject(full).ok, true);
  commit(full);
  const status = statusProject(full);
  assert.equal(status.installed, true);
  assert.equal(Object.hasOwn(status, 'ompMode'), false);
});

test('a schema 1 manifest from an older version still updates and uninstalls', (t) => {
  const root = repository(t);
  assert.equal(installProject(root).ok, true);
  const manifest = readJson(root, MANIFEST);
  manifest.version = '0.1.0';
  const ship = (name, content, recorded = content) => {
    put(root, name, content);
    manifest.files[name] = sha(recorded);
  };
  const changed = '.claude/agents/dfwsc-reviewer.md';
  const unmodified = '.claude/skills/dfwsc-gone/SKILL.md';
  const modified = '.agents/skills/dfwsc-edited/SKILL.md';
  ship(changed, 'older release\n');
  ship(unmodified, 'gone\n');
  ship(modified, 'edited by the project\n', 'as shipped\n');
  writeJson(root, MANIFEST, manifest);

  const update = installProject(root);
  assert.equal(update.ok, true, JSON.stringify(update));
  assert.equal(Object.hasOwn(update, 'ompMode'), false);
  assert.equal(readFileSync(join(root, changed), 'utf8'), readFileSync(join(templates, changed), 'utf8'));
  assert.equal(existsSync(join(root, unmodified)), false);
  assert.equal(readFileSync(join(root, modified), 'utf8'), 'edited by the project\n');
  assert.ok(update.warnings.includes(`Preserved modified obsolete file: ${modified}`));
  assert.equal(readJson(root, MANIFEST).schemaVersion, 1);
  assert.notEqual(readJson(root, MANIFEST).version, '0.1.0');
  const uninstall = uninstallProject(root);
  assert.equal(uninstall.ok, true, JSON.stringify(uninstall));
  assert.deepEqual(added(root), [modified, CONFIG]);
});

test('invalid manifests are rejected and nothing is deleted', (t) => {
  const root = ompProject(t);
  put(root, '.claude/settings.json', '{}\n');
  const valid = readJson(root, MANIFEST);
  const { mode, ...withoutMode } = valid;
  const variants = {
    'schema 1 with mode': { ...valid, schemaVersion: 1 },
    'schema 2 without mode': withoutMode,
    'schema 2 with another mode': { ...valid, mode: 'full' },
    'schema 2 with merged': { ...valid, merged: {} },
    'schema 2 with opencode': { ...valid, opencode: {} },
    'schema 2 with a foreign host path': { ...valid, files: { ...valid.files, '.claude/settings.json': sha('{}\n') } },
  };
  for (const [label, manifest] of Object.entries(variants)) {
    writeJson(root, MANIFEST, manifest);
    const before = contents(root);
    for (const result of [installProject(root), uninstallProject(root), doctorProject(root)]) {
      assert.equal(result.ok, false, label);
      assert.match(result.error ?? JSON.stringify(result.checks), /manifest/i, label);
    }
    assert.deepEqual(contents(root), before, label);
  }
});

function copy(t) {
  const target = directory(t);
  cpSync(source, target, { recursive: true, filter: (path) => !path.includes('/.git/') });
  return target;
}

test('the distribution check rejects duplicate, orphaned, missing and symlinked assets', (t) => {
  const duplicate = copy(t);
  put(duplicate, 'templates/.omp/skills/dfwsc/SKILL.md', 'second owner\n');
  assert.throws(() => distribution.checkDistribution(duplicate), /Duplicate destination \.omp\/skills\/dfwsc\/SKILL\.md: more than one owner/);

  const orphan = copy(t);
  put(orphan, 'templates/stray.txt', 'stray\n');
  assert.throws(() => distribution.checkDistribution(orphan), /Orphaned template: stray\.txt/);

  const missing = copy(t);
  rmSync(join(missing, 'templates', EXTENSION));
  assert.throws(() => distribution.checkDistribution(missing), /Missing distribution files/);

  const asset = copy(t);
  rmSync(join(asset, 'templates/.omp/commands/dfwsc.md'));
  symlinkSync(join(asset, 'README.md'), join(asset, 'templates/.omp/commands/dfwsc.md'));
  assert.throws(() => distribution.checkDistribution(asset), /symlink/);

  const linkedRoot = copy(t);
  renameSync(join(linkedRoot, 'templates'), join(linkedRoot, 'real-templates'));
  symlinkSync(join(linkedRoot, 'real-templates'), join(linkedRoot, 'templates'));
  assert.throws(() => distribution.checkDistribution(linkedRoot), /symlink/);
});

test('the inventory check names a destination listed twice and a source that does not exist', () => {
  const entry = { path: '.omp/commands/dfwsc.md', source: '.omp/commands/dfwsc.md', owner: 'omp' };
  assert.throws(() => distribution.checkInventory([entry, entry], [entry.source]), /Duplicate destination \.omp\/commands\/dfwsc\.md\./);
  assert.throws(() => distribution.checkInventory([entry], []), /Missing template source: \.omp\/commands\/dfwsc\.md/);
});

test('OMP-only init refuses when Git cannot confirm the root of a directory under a .git entry', (t) => {
  const parent = directory(t);
  put(parent, '.git', 'gitdir: ./missing\n');
  const target = join(parent, 'nested');
  mkdirSync(target);
  for (const path of [target, parent]) {
    for (const dryRun of [true, false]) {
      const result = installProject(path, { ...OMP, dryRun });
      assert.equal(result.ok, false, path);
      assert.match(result.error, /Git could not confirm the worktree root; no project files changed/);
      assert.deepEqual(result.changes, []);
    }
  }
  assert.deepEqual(installed(target), []);
  // Default init is unaffected by a Git failure.
  const full = installProject(target);
  assert.equal(full.ok, true, JSON.stringify(full));
  assert.ok(existsSync(join(target, '.claude/settings.json')));
});

test('the dead hooks advice suggests re-running init only for a full install', (t) => {
  const stale = '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"node .dfwsc/hooks/dfwsc-hook.mjs"}]}]}}\n';
  const detail = (root) => doctorProject(root).checks.find(({ name }) => name === 'dead hooks').detail;
  const omp = ompProject(t);
  put(omp, '.claude/settings.json', stale);
  assert.equal(detail(omp), '.claude/settings.json still reference .dfwsc/hooks/dfwsc-hook.mjs, which is missing; delete those hook entries');

  const full = repository(t);
  assert.equal(installProject(full).ok, true);
  rmSync(join(full, '.dfwsc/hooks/dfwsc-hook.mjs'));
  assert.equal(detail(full), '.claude/settings.json, .codex/hooks.json still reference .dfwsc/hooks/dfwsc-hook.mjs, which is missing; delete those hook entries or re-run init');
});

test('a subdirectory full install stays updatable after the root becomes OMP-only', (t) => {
  const root = repository(t);
  const nested = join(root, 'pkg');
  mkdirSync(nested);
  assert.equal(installProject(nested).ok, true);
  assert.equal(installProject(root, OMP).ok, true);
  const rootFiles = () => Object.fromEntries(Object.entries(contents(root)).filter(([name]) => !name.startsWith('pkg/')));
  const before = rootFiles();
  for (const dryRun of [true, false]) {
    const result = installProject(nested, { dryRun });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(Object.hasOwn(result, 'ompMode'), false);
    assert.equal(readJson(nested, MANIFEST).schemaVersion, 1);
  }
  assert.deepEqual(rootFiles(), before);
  assert.match(installProject(nested, OMP).error, /full DFWSC Stack install; no project files changed/);
});
