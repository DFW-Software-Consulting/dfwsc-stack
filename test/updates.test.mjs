import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildBundle, digest, RELEASE_ASSET, validateBundle } from '../scripts/release-bundle.mjs';
import {
  downloadLatest, newerVersion, projectNotice, refreshUpdates, setupUpdates, stageBundle,
  withUpdateLock,
} from '../scripts/updates.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const original = buildBundle(root);
function scratch(t) {
  const path = mkdtempSync(join(tmpdir(), 'dfwsc-updates-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
function versionBundle(version = '9.0.0') {
  const bundle = structuredClone(original);
  bundle.version = version;
  const pkg = JSON.parse(Buffer.from(bundle.files['package.json'].content, 'base64'));
  pkg.version = version;
  const content = Buffer.from(JSON.stringify(pkg));
  bundle.files['package.json'] = { content: content.toString('base64'), sha256: digest(content) };
  return bundle;
}
function requestFor(bundle, calls = []) {
  return args => {
    calls.push(args);
    return args[0].endsWith('/latest')
      ? JSON.stringify({ tag_name: `v${bundle.version}`, assets: [{ id: 42, name: RELEASE_ASSET, size: 100 }] })
      : JSON.stringify(bundle);
  };
}
function changeFile(bundle, name, text) {
  const content = Buffer.from(text);
  bundle.files[name] = { content: content.toString('base64'), sha256: digest(content) };
}

test('release bundle round trips and rejects traversal, corruption and missing identity', () => {
  assert.ok(validateBundle(original).has('scripts/updates.mjs'));
  for (const name of ['../escape', '/absolute', 'scripts/../../escape', 'scripts\\escape', 'scripts//escape']) {
    const bundle = structuredClone(original);
    bundle.files[name] = bundle.files['package.json'];
    assert.throws(() => validateBundle(bundle), /Invalid release file/);
  }
  const corrupt = structuredClone(original);
  corrupt.files['package.json'].sha256 = '0'.repeat(64);
  assert.throws(() => validateBundle(corrupt), /hash/);
  const missing = structuredClone(original);
  delete missing.files['scripts/updates.mjs'];
  assert.throws(() => validateBundle(missing), /missing/);
  assert.throws(() => validateBundle({ ...original, repository: 'other/repo' }), /metadata/);
});

test('staging is immutable and rejects edited files and symlinks', t => {
  const home = scratch(t);
  const staged = stageBundle(home, original);
  assert.deepEqual(stageBundle(home, original), staged);
  writeFileSync(join(staged.directory, 'README.md'), 'edited');
  assert.throws(() => stageBundle(home, original), /modified/);
  const another = stageBundle(home, versionBundle());
  rmSync(join(another.directory, 'README.md'));
  symlinkSync(join(root, 'README.md'), join(another.directory, 'README.md'));
  assert.throws(() => stageBundle(home, versionBundle()), /Symlink/);
});

test('only newer stable releases are downloaded from fixed API paths', () => {
  assert.equal(newerVersion('0.10.0', '0.9.9'), true);
  assert.equal(newerVersion('0.3.0', '0.3.0'), false);
  assert.equal(newerVersion('0.2.0', '0.3.0'), false);
  assert.equal(newerVersion('1.0.0-beta', '0.3.0'), false);
  const calls = [];
  const bundle = versionBundle();
  assert.deepEqual(downloadLatest({ version: original.version }, requestFor(bundle, calls)), bundle);
  assert.equal(calls.length, 2);
  assert.match(calls[1][0], /^repos\/DFW-Software-Consulting\/dfwsc-stack\/releases\/assets\/42$/);
  assert.equal(downloadLatest({ version: '9.0.0' }, requestFor(bundle)), null);
  assert.throws(() => downloadLatest({ version: '0.0.0' }, () => '{"tag_name":"v1.0.0","prerelease":true}'), /stable/);
});

test('release switch is atomic, hourly cached, offline safe and serialized', t => {
  const home = scratch(t);
  const initial = stageBundle(home, original);
  writeFileSync(join(home, 'current.json'), JSON.stringify(initial));
  const calls = [];
  const next = refreshUpdates({ home, request: requestFor(versionBundle(), calls) });
  assert.equal(next.version, '9.0.0');
  assert.equal(JSON.parse(readFileSync(join(home, 'previous.json'))).identity, initial.identity);
  assert.equal(refreshUpdates({ home, request: () => { throw new Error('should not request'); } }).cached, true);
  assert.throws(() => refreshUpdates({ home, force: true, request: () => { throw new Error('offline'); } }), /offline/);
  assert.equal(JSON.parse(readFileSync(join(home, 'current.json'))).identity, next.identity);
  assert.equal(refreshUpdates({ home, request: () => { throw new Error('should not request'); } }).cached, true);
  withUpdateLock(home, () => assert.throws(() => refreshUpdates({ home }), /already running/));
  assert.equal(existsSync(join(home, 'update.lock')), false);
});

test('bad release cannot change active pointer', t => {
  const home = scratch(t);
  const initial = stageBundle(home, original);
  writeFileSync(join(home, 'current.json'), JSON.stringify(initial));
  const bad = versionBundle();
  bad.files['package.json'].sha256 = 'bad';
  assert.throws(() => refreshUpdates({ home, force: true, request: requestFor(bad) }), /hash/);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'current.json'))), initial);
  const broken = versionBundle();
  changeFile(broken, 'bin/dfwsc-stack.mjs', 'not valid JavaScript }');
  assert.throws(() => refreshUpdates({ home, force: true, request: requestFor(broken) }), /smoke/);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'current.json'))), initial);
});

test('dead owner is reclaimed but live owner is never stolen', t => {
  const home = scratch(t);
  const dead = Number(spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim());
  const lock = join(home, 'update.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, `owner-${dead}.json`), '{}');
  withUpdateLock(home, () => assert.ok(existsSync(join(lock, `owner-${process.pid}.json`))));
  mkdirSync(lock);
  writeFileSync(join(lock, `owner-${process.pid}.json`), '{}');
  assert.throws(() => withUpdateLock(home, () => {}), /already running/);
});

test('corrupt and future check caches do not suppress checks', t => {
  const home = scratch(t);
  writeFileSync(join(home, 'current.json'), JSON.stringify(stageBundle(home, original)));
  for (const content of ['broken JSON', JSON.stringify({ time: Date.now() + 1e8 })]) {
    writeFileSync(join(home, 'checked.json'), content);
    const calls = [];
    refreshUpdates({ home, request: requestFor(original, calls) });
    assert.equal(calls.length, 1);
  }
});

test('setup wrappers preserve host argv, cwd and exit status, and refuse unknown launchers', t => {
  const home = scratch(t);
  const bin = join(home, 'original');
  mkdirSync(bin);
  const host = join(bin, 'claude');
  writeFileSync(host, '#!/bin/sh\nnode -e \'console.log(JSON.stringify({args:process.argv.slice(1),cwd:process.cwd()}));process.exit(7)\' -- "$@"\n', { mode: 0o700 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  let setup;
  try { setup = setupUpdates({ home, root }); } finally { process.env.PATH = oldPath; }
  assert.ok(setup.hosts.includes('claude'));
  const result = spawnSync(join(home, 'bin', 'claude'), ['with spaces', '--flag', '$literal'], {
    cwd: home, encoding: 'utf8', env: { ...process.env, DFWSC_NO_UPDATE: '1' },
  });
  assert.equal(result.status, 7, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { args: ['with spaces', '--flag', '$literal'], cwd: home });
  writeFileSync(join(home, 'bin', 'claude'), 'custom launcher');
  assert.throws(() => setupUpdates({ home, root }), /Refusing/);
  assert.equal(readFileSync(join(home, 'bin', 'claude'), 'utf8'), 'custom launcher');
});

test('stable launcher survives corrupt state, offline checks and host signal exits', t => {
  const home = scratch(t);
  const bin = join(home, 'original');
  mkdirSync(bin);
  const host = join(bin, 'claude');
  writeFileSync(host, '#!/bin/sh\nprintf "host-started\\n"\n', { mode: 0o700 });
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  try { setupUpdates({ home, root }); } finally { process.env.PATH = oldPath; }
  const launcher = join(home, 'bin', 'claude');
  const options = { cwd: home, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${oldPath}` } };
  const offline = spawnSync(launcher, [], options);
  assert.equal(offline.status, 0, offline.stderr);
  assert.equal(offline.stdout, 'host-started\n');
  assert.match(offline.stderr, /GitHub release check failed/);
  writeFileSync(join(home, 'config.json'), 'corrupted');
  const brokenConfig = spawnSync(launcher, [], options);
  assert.equal(brokenConfig.status, 0, brokenConfig.stderr);
  assert.equal(brokenConfig.stdout, 'host-started\n');
  writeFileSync(join(home, 'current.json'), 'corrupted');
  const brokenPointer = spawnSync(launcher, [], options);
  assert.equal(brokenPointer.status, 0, brokenPointer.stderr);
  assert.equal(brokenPointer.stdout, 'host-started\n');
  writeFileSync(host, '#!/bin/sh\nkill -TERM $$\n', { mode: 0o700 });
  assert.equal(spawnSync(launcher, [], options).signal, 'SIGTERM');
});

test('setup rediscovers hosts, repairs owned launchers and never downgrades', t => {
  const home = scratch(t);
  const bin = join(home, 'original');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  try {
    setupUpdates({ home, root });
    const newer = stageBundle(home, versionBundle());
    writeFileSync(join(home, 'current.json'), JSON.stringify(newer));
    writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const setup = setupUpdates({ home, root });
    assert.equal(setup.version, '9.0.0');
    assert.equal(JSON.parse(readFileSync(join(home, 'config.json'))).hosts.codex, join(bin, 'codex'));
    assert.ok(existsSync(join(home, 'bin', 'codex')));
    process.env.PATH = '';
    setupUpdates({ home, root });
    assert.equal(JSON.parse(readFileSync(join(home, 'config.json'))).hosts.codex, join(bin, 'codex'));
    assert.equal(JSON.parse(readFileSync(join(home, 'config.json'))).hosts.claude, join(bin, 'claude'));
  } finally { process.env.PATH = oldPath; }
});

test('fast host exits launch exactly once and shell-special setup paths survive', t => {
  const home = join(scratch(t), "home-$&-'quoted");
  const bin = join(scratch(t), 'original');
  mkdirSync(bin);
  const count = join(bin, 'count');
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nprintf "run\\n" >> '${count}'\n`, { mode: 0o700 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  try { setupUpdates({ home, root }); } finally { process.env.PATH = oldPath; }
  for (let i = 0; i < 20; i++) {
    const result = spawnSync(join(home, 'bin', 'claude'), [], {
      cwd: home, encoding: 'utf8', env: { ...process.env, DFWSC_NO_UPDATE: '1' },
    });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(readFileSync(count, 'utf8').trim().split('\n').length, 20);
});

test('cancelling before host startup never triggers fallback', { timeout: 10_000 }, async t => {
  const home = scratch(t);
  const bin = join(home, 'original');
  mkdirSync(bin);
  const marker = join(home, 'host-ran');
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o700 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  try { setupUpdates({ home, root }); } finally { process.env.PATH = oldPath; }
  const current = JSON.parse(readFileSync(join(home, 'current.json')));
  const cli = join(current.directory, 'bin', 'dfwsc-stack.mjs');
  writeFileSync(cli, 'process.stdout.write("ready\\n");setInterval(()=>{},1000);');
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']) {
    const child = spawn(join(home, 'bin', 'claude'), [], { cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => { try { child.kill('SIGKILL'); } catch { /* already exited */ } });
    const result = await new Promise((resolveExit, reject) => {
      child.once('error', reject);
      child.stdout.once('data', () => child.kill(signal));
      child.once('close', (code, exitSignal) => resolveExit({ code, signal: exitSignal }));
    });
    assert.equal(result.signal, signal);
    assert.equal(existsSync(marker), false);
  }
  // A worker that self-terminates before startup must not trigger fallback either.
  writeFileSync(cli, 'process.kill(process.pid,"SIGTERM");');
  const result = spawnSync(join(home, 'bin', 'claude'), [], { cwd: home });
  assert.equal(result.signal, 'SIGTERM');
  assert.equal(existsSync(marker), false);
});

test('setup ignores relative PATH and nonexecutable host candidates', t => {
  const home = scratch(t);
  const bin = join(home, 'candidates');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), 'not executable', { mode: 0o600 });
  const oldPath = process.env.PATH;
  process.env.PATH = `.:${bin}`;
  try { assert.throws(() => setupUpdates({ home, root }), /at least one/); } finally { process.env.PATH = oldPath; }
});

test('a bundle built from the current tree runs status from its staged copy', t => {
  const home = scratch(t);
  const project = join(home, 'project');
  mkdirSync(project);
  const git = (...args) => spawnSync('git', ['-C', project, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' });
  assert.equal(git('init').status, 0);
  writeFileSync(join(project, 'file.txt'), 'x');
  assert.equal(git('add', 'file.txt').status, 0);
  assert.equal(git('commit', '-m', 'init').status, 0);
  const staged = stageBundle(home, buildBundle(root));
  const result = spawnSync(process.execPath, [join(staged.directory, 'bin/dfwsc-stack.mjs'), 'status', '--target', project, '--json'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.command, 'status');
  assert.equal(report.installed, false);
  assert.equal(report.stackVersion, original.version);
});

// Launch notices: launching only reads a project's manifest and never writes inside it.
function launchSetup(t) {
  const home = scratch(t);
  const bin = join(home, 'original');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'),
    '#!/bin/sh\nnode -e \'console.log(JSON.stringify({args:process.argv.slice(1),cwd:process.cwd()}));process.exit(5)\' -- "$@"\n',
    { mode: 0o700 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  try { setupUpdates({ home, root }); } finally { process.env.PATH = oldPath; }
  writeFileSync(join(home, 'checked.json'), JSON.stringify({ time: Date.now() })); // no release check
  return home;
}
function gitIn(dir, ...args) {
  return spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' });
}
function snapshot(dir, prefix = '') {
  const out = {};
  for (const name of readdirSync(dir).sort()) {
    if (name === '.git') continue;
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) Object.assign(out, snapshot(path, `${prefix}${name}/`));
    else out[`${prefix}${name}`] = [stat.mtimeMs, stat.size, digest(readFileSync(path))];
  }
  return out;
}
function managedProject(home, name, version) {
  const project = join(home, name);
  mkdirSync(project);
  assert.equal(gitIn(project, 'init').status, 0);
  const init = spawnSync(process.execPath, [join(root, 'bin/dfwsc-stack.mjs'), 'init', '--target', project], { encoding: 'utf8' });
  assert.equal(init.status, 0, init.stdout + init.stderr);
  if (version) {
    const path = join(project, '.dfwsc/install-manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    manifest.version = version;
    writeFileSync(path, JSON.stringify(manifest, null, 2));
  }
  gitIn(project, 'add', '-A');
  gitIn(project, 'commit', '-m', 'init');
  return project;
}
function launchIn(home, cwd, env = {}) {
  return spawnSync(join(home, 'bin', 'claude'), ['with spaces', '--flag'], {
    cwd, encoding: 'utf8', env: { ...process.env, ...env },
  });
}
function assertHostRan(result, cwd) {
  assert.equal(result.status, 5, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { args: ['with spaces', '--flag'], cwd });
}

test('launch in a project on an older stack version prints one stderr notice and writes nothing', t => {
  const home = launchSetup(t);
  const project = managedProject(home, 'project', '0.1.0');
  const before = snapshot(project);
  const status = gitIn(project, 'status', '--porcelain').stdout;
  const result = launchIn(home, project);
  assertHostRan(result, realpathSync(project));
  const lines = result.stderr.split('\n').filter(Boolean);
  assert.equal(lines.length, 1, result.stderr);
  assert.match(lines[0], /0\.1\.0.*0\.3\.0.*dfwsc-stack init.*worktree or branch.*commit/);
  assert.deepEqual(snapshot(project), before);
  assert.equal(gitIn(project, 'status', '--porcelain').stdout, status);
  assert.equal(existsSync(join(home, 'projects')), false);
  assert.equal(existsSync(join(project, '.dfwsc', 'lock')), false);
});

test('launch prints no project notice for same, newer, unmanaged, broken and non-repo cases', t => {
  const home = launchSetup(t);
  const same = managedProject(home, 'same', null);
  const newer = managedProject(home, 'newer', '99.0.0');
  const broken = managedProject(home, 'broken', null);
  writeFileSync(join(broken, '.dfwsc/install-manifest.json'), '{not json');
  const unmanaged = join(home, 'unmanaged');
  mkdirSync(unmanaged);
  assert.equal(gitIn(unmanaged, 'init').status, 0);
  const plain = join(home, 'plain');
  mkdirSync(plain);
  const linked = join(home, 'linked');
  assert.equal(gitIn(same, 'worktree', 'add', '-b', 'linked-branch', linked).status, 0);
  for (const dir of [same, newer, broken, unmanaged, plain, linked]) {
    const before = snapshot(dir);
    const result = launchIn(home, dir);
    assertHostRan(result, realpathSync(dir));
    assert.equal(result.stderr, '', `${dir}: ${result.stderr}`);
    assert.deepEqual(snapshot(dir), before);
  }
  assert.equal(existsSync(join(home, 'projects')), false);
});

test('DFWSC_NO_UPDATE=1 silences the project notice', t => {
  const home = launchSetup(t);
  const project = managedProject(home, 'project', '0.1.0');
  const result = launchIn(home, project, { DFWSC_NO_UPDATE: '1' });
  assertHostRan(result, realpathSync(project));
  assert.equal(result.stderr, '');
});

test('projectNotice never throws on faults', () => {
  assert.equal(projectNotice('/nonexistent/dfwsc-path', '0.3.0'), null);
});
