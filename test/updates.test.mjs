import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync, cpSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as updatesModule from '../scripts/updates.mjs';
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
  assert.match(lines[0], /0\.1\.0.*0\.4\.0.*dfwsc-stack init.*worktree or branch.*commit/);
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

// Hardening: host exit status, kill signals, empty locks, environment, dangling launchers.
function hostSetup(t, hostSource, { withGh = false } = {}) {
  const home = scratch(t);
  const bin = join(home, 'original');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), hostSource, { mode: 0o700 });
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  try { setupUpdates({ home, root }); } finally { process.env.PATH = oldPath; }
  return { home, bin, launcher: join(home, 'bin', 'claude'), env: { ...process.env, PATH: `${bin}:${oldPath}`, DFWSC_NO_UPDATE: '1' } };
}
const SIGINT_HOST = '#!/bin/sh\nexec node -e \'process.on("SIGINT",()=>setTimeout(()=>process.exit(7),100));console.log("ready");setTimeout(()=>process.exit(3),8000)\'\n';

function interruptOnce(launcher, env, cwd) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(launcher, [], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('timed out')); }, 15000);
    child.stdout.on('data', chunk => {
      out += chunk;
      if (out.includes('ready') && !child.interrupted) { child.interrupted = true; setTimeout(() => child.kill('SIGINT'), 300); }
    });
    child.once('close', (code, signal) => { clearTimeout(timer); resolveRun({ code, signal, out }); });
  });
}

test('item 1: host that survives SIGINT keeps its own exit code (normal path)', async t => {
  const { home, launcher, env } = hostSetup(t, SIGINT_HOST);
  const result = await interruptOnce(launcher, env, home);
  assert.deepEqual([result.code, result.signal], [7, null], result.out);
});

test('item 1: host that survives SIGINT keeps its own exit code (fallback path)', async t => {
  const { home, launcher, env } = hostSetup(t, SIGINT_HOST);
  writeFileSync(join(home, 'current.json'), 'corrupted');
  const result = await interruptOnce(launcher, env, home);
  assert.deepEqual([result.code, result.signal], [7, null], result.out);
});

test('item 1: a signal before the host starts still cancels without a fallback launch', t => {
  const { home, launcher, env } = hostSetup(t, '#!/bin/sh\necho host-ran >> "$DFWSC_COUNT"\n');
  const count = join(home, 'count');
  writeFileSync(join(home, 'bin', 'slow.sh'), '');
  const bundleDir = JSON.parse(readFileSync(join(home, 'current.json'))).directory;
  // The updater hangs before launching the host; interrupt it there.
  writeFileSync(join(bundleDir, 'bin/dfwsc-stack.mjs'), 'setTimeout(() => {}, 20000);\n');
  const child = spawn(launcher, [], { cwd: home, env: { ...env, DFWSC_COUNT: count }, stdio: 'ignore' });
  return new Promise((resolveRun, reject) => {
    setTimeout(() => child.kill('SIGINT'), 500);
    child.once('close', (code, signal) => {
      try {
        assert.ok(signal === 'SIGINT' || code === 130, `${code} ${signal}`);
        assert.equal(existsSync(count), false);
        resolveRun();
      } catch (error) { reject(error); }
    });
  });
});

test('item 2: a gh that ignores SIGTERM is killed at the injected timeout', t => {
  const home = scratch(t);
  const bin = join(home, 'bin-gh');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), "#!/bin/sh\ntrap '' TERM\nexec sleep 6\n", { mode: 0o700 });
  writeFileSync(join(home, 'current.json'), JSON.stringify(stageBundle(home, original)));
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  const started = Date.now();
  try {
    assert.throws(() => refreshUpdates({ home, force: true, request: args => updatesModule.gh(args, { timeout: 300 }) }), /GitHub release check failed/);
  } finally { process.env.PATH = oldPath; }
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started}ms`);
});

test('item 2: a staged CLI that ignores SIGTERM is killed at the smoke timeout', { timeout: 8000 }, t => {
  const home = scratch(t);
  const bundle = versionBundle('9.1.0');
  changeFile(bundle, 'bin/dfwsc-stack.mjs', 'process.on("SIGTERM", () => {});\nsetTimeout(() => process.exit(0), 12000);\n');
  const started = Date.now();
  assert.throws(() => stageBundle(home, bundle, { smokeTimeout: 300 }), /smoke/);
  assert.ok(Date.now() - started < 3000);
});

test('item 3: an empty lock is recovered only when older than 60 seconds', t => {
  const home = scratch(t);
  const lock = join(home, 'update.lock');
  mkdirSync(lock);
  assert.throws(() => withUpdateLock(home, () => {}), /already running|unknown owner/);
  const old = new Date(Date.now() - 120_000);
  utimesSync(lock, old, old);
  assert.equal(withUpdateLock(home, () => 'ran'), 'ran');
  assert.equal(existsSync(lock), false);
});

test('item 3: a lock with an unknown or live owner is never recovered, however old', t => {
  const home = scratch(t);
  const lock = join(home, 'update.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner-garbage.json'), '{}');
  writeFileSync(join(lock, `owner-${process.pid}.json`), '{}');
  const old = new Date(Date.now() - 600_000);
  utimesSync(lock, old, old);
  assert.throws(() => withUpdateLock(home, () => {}), /already running/);
  rmSync(join(lock, 'owner-garbage.json'));
  assert.throws(() => withUpdateLock(home, () => {}), /already running/);
});

test('item 3: contenders recovering one stale empty lock never both hold it', { timeout: 30000 }, async t => {
  const home = scratch(t);
  const lock = join(home, 'update.lock');
  const inside = join(home, 'inside');
  const log = join(home, 'log');
  const script = `import { withUpdateLock } from ${JSON.stringify(new URL('../scripts/updates.mjs', import.meta.url).href)};
import { writeFileSync, appendFileSync, unlinkSync } from 'node:fs';
try { withUpdateLock(${JSON.stringify(home)}, () => {
  try { writeFileSync(${JSON.stringify(inside)}, String(process.pid), { flag: 'wx' }); } catch { appendFileSync(${JSON.stringify(log)}, 'OVERLAP\\n'); return; }
  appendFileSync(${JSON.stringify(log)}, 'held\\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
  unlinkSync(${JSON.stringify(inside)});
}); } catch (error) { appendFileSync(${JSON.stringify(log)}, 'refused\\n'); }
`;
  writeFileSync(join(home, 'contender.mjs'), script);
  for (let round = 0; round < 3; round++) {
    mkdirSync(lock);
    const old = new Date(Date.now() - 120_000);
    utimesSync(lock, old, old);
    await Promise.all(Array.from({ length: 6 }, () => new Promise(resolveRun => {
      spawn(process.execPath, [join(home, 'contender.mjs')], { stdio: 'ignore' }).once('close', resolveRun);
    })));
    if (existsSync(lock)) rmSync(lock, { recursive: true });
  }
  const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.includes('OVERLAP'), false, lines.join(','));
  assert.ok(lines.includes('held'), lines.join(','));
});

test('item 4: the host gets the launch environment, with or without a user DFWSC_UPDATE_HOME', t => {
  const { home, launcher, env } = hostSetup(t, '#!/bin/sh\nnode -e \'console.log(JSON.stringify(process.env.DFWSC_UPDATE_HOME ?? null))\'\n');
  for (const broken of [false, true]) {
    if (broken) writeFileSync(join(home, 'current.json'), 'corrupted');
    const clean = { ...env };
    delete clean.DFWSC_UPDATE_HOME;
    const unset = spawnSync(launcher, [], { cwd: home, encoding: 'utf8', env: clean });
    assert.equal(unset.stdout.trim(), 'null', `unset broken=${broken}: ${unset.stderr}`);
    const set = spawnSync(launcher, [], { cwd: home, encoding: 'utf8', env: { ...env, DFWSC_UPDATE_HOME: '/user/choice' } });
    assert.equal(set.stdout.trim(), '"/user/choice"', `set broken=${broken}: ${set.stderr}`);
  }
});

test('item 5: setup refuses a dangling symlink at a launcher path', t => {
  const home = scratch(t);
  const bin = join(home, 'original');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  mkdirSync(join(home, 'bin'));
  symlinkSync(join(home, 'nowhere'), join(home, 'bin', 'claude'));
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  try { assert.throws(() => setupUpdates({ home, root }), /Refusing/); } finally { process.env.PATH = oldPath; }
  assert.equal(lstatSync(join(home, 'bin', 'claude')).isSymbolicLink(), true);
});

test('launch: live lock, concurrent launches, hanging gh and missing version dir start the host once', { timeout: 60000 }, async t => {
  const hostSource = '#!/bin/sh\necho started >> "$DFWSC_COUNT"\nexit 9\n';
  const run = (launcher, env, cwd) => new Promise(resolveRun => {
    const child = spawn(launcher, [], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('close', code => resolveRun({ code, stderr }));
  });
  // live lock held by another live process
  {
    const { home, launcher, env } = hostSetup(t, hostSource);
    const count = join(home, 'count');
    delete env.DFWSC_NO_UPDATE;
    const holder = spawn(process.execPath, ['--input-type=module', '-e',
      `import { withUpdateLock } from ${JSON.stringify(new URL('../scripts/updates.mjs', import.meta.url).href)};
       withUpdateLock(${JSON.stringify(home)}, () => { console.log('held'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000); });`], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise(resolveRun => holder.stdout.once('data', resolveRun));
    const result = await run(launcher, { ...env, DFWSC_COUNT: count }, home);
    holder.kill('SIGKILL');
    assert.equal(result.code, 9, result.stderr);
    assert.match(result.stderr, /already running/);
    assert.equal(readFileSync(count, 'utf8'), 'started\n');
  }
  // two launches at once
  {
    const { home, launcher, env } = hostSetup(t, hostSource);
    const count = join(home, 'count');
    delete env.DFWSC_NO_UPDATE;
    const results = await Promise.all([run(launcher, { ...env, DFWSC_COUNT: count }, home), run(launcher, { ...env, DFWSC_COUNT: count }, home)]);
    assert.deepEqual(results.map(r => r.code), [9, 9]);
    assert.equal(readFileSync(count, 'utf8'), 'started\nstarted\n');
  }
  // gh that ignores SIGTERM, with a short injected timeout, through launchHost
  {
    const { home, bin, env } = hostSetup(t, hostSource);
    const count = join(home, 'count');
    writeFileSync(join(bin, 'gh'), "#!/bin/sh\ntrap '' TERM\nexec sleep 6\n", { mode: 0o700 });
    const script = `import { launchHost, gh } from ${JSON.stringify(new URL('../scripts/updates.mjs', import.meta.url).href)};
      await launchHost('claude', [], { home: ${JSON.stringify(home)}, request: args => gh(args, { timeout: 300 }) });`;
    const started = Date.now();
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: home, encoding: 'utf8', env: { ...env, DFWSC_NO_UPDATE: undefined, DFWSC_COUNT: count } });
    assert.equal(result.status, 9, result.stderr);
    assert.ok(Date.now() - started < 4000);
    assert.equal(readFileSync(count, 'utf8'), 'started\n');
  }
  // current.json points at a missing version directory
  {
    const { home, launcher, env } = hostSetup(t, hostSource);
    const count = join(home, 'count');
    const current = JSON.parse(readFileSync(join(home, 'current.json')));
    writeFileSync(join(home, 'current.json'), JSON.stringify({ ...current, directory: join(home, 'versions', 'gone') }));
    const result = await run(launcher, { ...env, DFWSC_COUNT: count }, home);
    assert.equal(result.code, 9, result.stderr);
    assert.equal(readFileSync(count, 'utf8'), 'started\n');
  }
});

// Second review round.
test('round 2 item 1: a signal recorded before the startup marker does not override the host exit code', async t => {
  const { home, launcher, env } = hostSetup(t, '#!/bin/sh\nexit 0\n');
  const dir = JSON.parse(readFileSync(join(home, 'current.json'))).directory;
  // Stub stack: reports ready, sends the startup marker only after it has been signalled, then exits 7.
  writeFileSync(join(dir, 'bin/dfwsc-stack.mjs'), `
    process.on('SIGINT', () => { process.send({ type: 'dfwsc-host-started' }); setTimeout(() => process.exit(7), 50); });
    console.log('ready');
    setTimeout(() => process.exit(3), 10000);
  `);
  const child = spawn(launcher, [], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; if (out.includes('ready') && !child.sent) { child.sent = true; child.kill('SIGINT'); } });
  const result = await new Promise(resolveRun => child.once('close', (code, signal) => resolveRun({ code, signal })));
  assert.deepEqual([result.code, result.signal], [7, null]);
});

test('round 2 item 2: a manifest that is a device link or oversized gives no notice and a prompt launch', { timeout: 60000 }, t => {
  const home = launchSetup(t);
  const link = managedProject(home, 'link', '0.1.0');
  const manifest = join(link, '.dfwsc/install-manifest.json');
  rmSync(manifest);
  symlinkSync('/dev/zero', manifest);
  const big = managedProject(home, 'big', '0.1.0');
  const bigPath = join(big, '.dfwsc/install-manifest.json');
  writeFileSync(bigPath, JSON.stringify({ owner: 'dfwsc-stack', schemaVersion: 1, version: '0.1.0', pad: 'x'.repeat(2 * 1024 * 1024) }));
  for (const dir of [link, big]) {
    const started = Date.now();
    const result = spawnSync(join(home, 'bin', 'claude'), ['with spaces', '--flag'], {
      cwd: dir, encoding: 'utf8', env: { ...process.env }, timeout: 20000, killSignal: 'SIGKILL',
    });
    assertHostRan(result, realpathSync(dir));
    assert.equal(result.stderr, '', result.stderr);
    assert.ok(Date.now() - started < 10000);
  }
});

test('round 2 item 3: a backing-off contender leaves no empty lock and a released lock gives the normal warning', t => {
  const home = scratch(t);
  const lock = join(home, 'update.lock');
  // Another racer's file appears next to ours; it is gone again when we try to clean up.
  assert.throws(() => withUpdateLock(home, () => {}, {
    afterOwnerWrite: dir => writeFileSync(join(dir, 'owner-1.json'), '{}'),
    afterBackoffUnlink: dir => rmSync(join(dir, 'owner-1.json')),
  }), /recovery is in progress/);
  assert.equal(existsSync(lock), false);
  // The holder releases between our EEXIST and our inspection.
  mkdirSync(lock);
  writeFileSync(join(lock, `owner-${process.pid}.json`), '{}');
  assert.throws(() => withUpdateLock(home, () => {}, {
    beforeInspect: dir => rmSync(dir, { recursive: true }),
  }), /recovery is in progress/);
});

test('round 2 item 3: a holder paused before its owner write never runs alongside a recovering process', { timeout: 30000 }, t => {
  const home = scratch(t);
  const lock = join(home, 'update.lock');
  const url = JSON.stringify(new URL('../scripts/updates.mjs', import.meta.url).href);
  const wait = (path, ms = 8000) => {
    const end = Date.now() + ms;
    while (!existsSync(path) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    return existsSync(path);
  };
  writeFileSync(join(home, 'holder.mjs'), `
    import { withUpdateLock } from ${url};
    import { writeFileSync, existsSync } from 'node:fs';
    const wait = path => { const end = Date.now() + 8000; while (!existsSync(path) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); };
    try {
      withUpdateLock(${JSON.stringify(home)}, () => writeFileSync(${JSON.stringify(join(home, 'holder-ran'))}, '1'), {
        beforeOwnerWrite: () => { writeFileSync(${JSON.stringify(join(home, 'paused'))}, '1'); wait(${JSON.stringify(join(home, 'go'))}); },
      });
    } catch { writeFileSync(${JSON.stringify(join(home, 'holder-refused'))}, '1'); }
  `);
  const holder = spawn(process.execPath, [join(home, 'holder.mjs')], { stdio: 'inherit' });
  t.after(() => holder.kill('SIGKILL'));
  assert.ok(wait(join(home, 'paused')), 'holder paused');
  // The holder's empty lock now looks crashed: another process recovers it and holds it.
  const old = new Date(Date.now() - 120_000);
  utimesSync(lock, old, old);
  let overlap = false;
  withUpdateLock(home, () => {
    writeFileSync(join(home, 'go'), '1'); // the holder resumes while we hold the lock
    wait(join(home, 'holder-refused'));
    overlap = existsSync(join(home, 'holder-ran'));
  });
  assert.equal(overlap, false);
  assert.equal(existsSync(join(home, 'holder-ran')), false);
  assert.equal(existsSync(join(home, 'holder-refused')), true);
});

test('round 2 guard: setup at an equal version with different content switches to the checkout', t => {
  const home = scratch(t);
  const bin = join(home, 'original');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const copy = join(home, 'checkout');
  mkdirSync(copy);
  for (const name of ['bin', 'scripts', 'templates', 'docs', 'package.json', 'README.md']) cpSync(join(root, name), join(copy, name), { recursive: true });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  try {
    const first = setupUpdates({ home, root });
    writeFileSync(join(copy, 'README.md'), `${readFileSync(join(copy, 'README.md'), 'utf8')}\nchanged\n`);
    const second = setupUpdates({ home, root: copy });
    assert.equal(second.version, first.version);
    const current = JSON.parse(readFileSync(join(home, 'current.json')));
    assert.match(readFileSync(join(current.directory, 'README.md'), 'utf8'), /\nchanged\n$/);
  } finally { process.env.PATH = oldPath; }
});

test('round 2 item 4: the release workflow accepts only a plain X.Y.Z version', t => {
  const workflow = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
  const match = /node --input-type=module -e '\n([\s\S]*?)\n\s*'\n/.exec(workflow);
  assert.ok(match, 'inline version check not found');
  const check = version => {
    const dir = scratch(t);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }));
    return spawnSync(process.execPath, ['--input-type=module', '-e', match[1]], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_REF: `refs/tags/v${version}` },
    });
  };
  assert.equal(check('0.5.0').status, 0);
  for (const bad of ['0.5.0-rc1', '0.5', '1.2.3+build']) assert.notEqual(check(bad).status, 0, bad);
});
