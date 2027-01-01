import { spawnSync, spawn } from 'node:child_process';
import {
  accessSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  readdirSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { constants as osConstants, homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBundle, digest, RELEASE_ASSET, RELEASE_REPOSITORY, validateBundle } from './release-bundle.mjs';
import { manifestMode } from './distribution-contract.mjs';

const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const hosts = ['opencode', 'claude', 'codex', 'omp'];
const interval = 60 * 60 * 1000;
export const defaultHome = () => join(homedir(), '.local', 'share', 'dfwsc-stack');
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const present = path => { try { lstatSync(path); return true; } catch { return false; } };
const quote = text => `'${text.replaceAll("'", "'\\''")}'`;

function atomicJson(path, value) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  renameSync(temp, path);
}

const staleEmptyLock = 60_000;

const lockBusy = () => new Error('Stack lock recovery is in progress.');

// `hooks` exist only so tests can pause a contender at an exact step.
export function withUpdateLock(home, run, hooks = {}) {
  const lock = join(home, 'update.lock');
  try { mkdirSync(lock, { mode: 0o700 }); } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    hooks.beforeInspect?.(lock);
    let entries;
    let staleEmpty = false;
    try {
      entries = readdirSync(lock);
      // A crash between mkdir and the owner file leaves an empty lock; a fresh one may be mid-creation.
      if (!entries.length) staleEmpty = Date.now() - statSync(lock).mtimeMs > staleEmptyLock;
    } catch (inspect) {
      if (inspect.code === 'ENOENT') throw lockBusy(); // the holder released in between
      throw inspect;
    }
    const owner = entries.length === 1 && /^owner-[1-9]\d*\.json$/.test(entries[0]) ? entries[0] : null;
    let dead = false;
    if (owner) {
      const pid = Number(/^owner-(\d+)/.exec(owner)[1]);
      try { process.kill(pid, 0); } catch (probe) { dead = probe.code === 'ESRCH'; }
    }
    if (dead || staleEmpty) {
      // Remove only the dead owner's uniquely named file, then the empty dir (rmdir fails if
      // anything was added), so a new owner's nonempty lock is never removed.
      try { if (dead) unlinkSync(join(lock, owner)); rmdirSync(lock); } catch { throw lockBusy(); }
    } else throw new Error(`Stack update already running (or unknown owner): ${lock}`);
    try { mkdirSync(lock, { mode: 0o700 }); } catch { throw lockBusy(); }
  }
  const owner = join(lock, `owner-${process.pid}.json`);
  hooks.beforeOwnerWrite?.(lock);
  try {
    writeFileSync(owner, JSON.stringify({ pid: process.pid, started: Date.now() }), { flag: 'wx', mode: 0o600 });
  } catch { throw lockBusy(); }
  hooks.afterOwnerWrite?.(lock);
  // Two contenders recovering at once could both write into one directory: hold the lock only
  // if our file is the sole entry, otherwise back off (both may back off; never both hold it).
  let sole = false;
  try { sole = readdirSync(lock).length === 1; } catch { /* directory gone: back off */ }
  if (!sole) {
    try { unlinkSync(owner); } catch { /* already gone */ }
    hooks.afterBackoffUnlink?.(lock);
    // Do not leave an empty directory that would block launches until it goes stale.
    try { rmdirSync(lock); } catch { /* another contender's entry keeps it */ }
    throw lockBusy();
  }
  try { return run(); } finally {
    try { unlinkSync(owner); rmdirSync(lock); } catch { /* another contender's entry keeps the directory */ }
  }
}

// A bundle never supplies executable modes, links, absolute names or archive paths.
export function stageBundle(home, bundle, { smokeTimeout = 5000 } = {}) {
  const files = validateBundle(bundle);
  const identity = digest(JSON.stringify(bundle));
  const versions = join(home, 'versions');
  mkdirSync(versions, { recursive: true });
  const directory = join(versions, `${bundle.version}-${identity}`);
  // Check existing versions too: never activate a locally edited or incomplete payload.
  const verify = () => {
    if (!lstatSync(directory).isDirectory()) throw new Error('Installed release is not a directory.');
    for (const [name, content] of files) {
      let path = directory;
      for (const part of name.split('/')) {
        path = join(path, part);
        if (lstatSync(path).isSymbolicLink()) throw new Error(`Symlink in installed release: ${name}`);
      }
      if (digest(readFileSync(path)) !== digest(content)) throw new Error(`Installed release modified: ${name}`);
    }
  };
  if (present(directory)) {
    try { verify(); } catch {
      // Keep what was there for inspection and stage a fresh copy in its place.
      renameSync(directory, join(versions, `.replaced-${basename(directory)}-${Date.now()}-${process.pid}`));
    }
  }
  if (!present(directory)) {
    const scratch = mkdtempSync(join(versions, '.staging-'));
    try {
      for (const [name, content] of files) {
        const path = join(scratch, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
      }
      renameSync(scratch, directory);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  verify();
  return smokeChecked(directory, { version: bundle.version, directory, identity }, smokeTimeout);
}

function smokeChecked(directory, staged, smokeTimeout) {
  const smoke = spawnSync(process.execPath, [join(directory, 'bin', 'dfwsc-stack.mjs'), '--help'], {
    encoding: 'utf8', timeout: smokeTimeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
  });
  if (smoke.status !== 0 || !smoke.stdout.includes('DFWSC Stack')) throw new Error('Staged stack failed the CLI smoke check.');
  return staged;
}

const sameFile = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };

function findHost(host, home) {
  const bin = join(home, 'bin');
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    if (resolve(directory) === bin || sameFile(directory, bin)) continue;
    const path = resolve(directory, host);
    if (path === join(bin, host)) continue;
    try {
      const real = realpathSync(path);
      if (existsSync(join(bin, host)) && real === realpathSync(join(bin, host))) continue;
      accessSync(path, constants.X_OK);
      if (lstatSync(real).isFile()) return path;
    } catch { /* not a host binary */ }
  }
  return null;
}

function previousHost(path, host, home) {
  try {
    if (!isAbsolute(path ?? '')) return null;
    accessSync(path, constants.X_OK);
    const real = realpathSync(path);
    if (!lstatSync(real).isFile()) return null;
    if (existsSync(join(home, 'bin', host)) && real === realpathSync(join(home, 'bin', host))) return null;
    return path;
  } catch { return null; }
}

// The client a wrapper starts: the captured path while it still works, else the first one on PATH.
const resolveClient = (host, saved, home) => previousHost(saved, host, home) ?? findHost(host, home);

// POSIX sh, run by the user's /bin/sh. It does the update step, then execs the client itself so
// descriptors, signals, the terminal, the environment and the exit code are the client's own.
// Its variables carry a dfwsc_ prefix so a user's exported names are never touched.
const wrapperScript = [
  '#!/bin/sh',
  '# DFWSC managed launcher v3',
  'dfwsc_host=@HOST@',
  'dfwsc_bin=@BIN@',
  'dfwsc_home=@HOME@',
  'dfwsc_saved=@SAVED@',
  'dfwsc_self=$dfwsc_bin/$dfwsc_host',
  '',
  'dfwsc_usable() {',
  '  [ -f "$1" ] && [ -x "$1" ] && ! [ "$1" -ef "$dfwsc_self" ]',
  '}',
  '',
  '# Ctrl-C (or another stop signal) during the update step cancels the launch.',
  'dfwsc_pid=',
  'dfwsc_cancel() {',
  '  [ -n "$dfwsc_pid" ] && kill "$dfwsc_pid" 2>/dev/null',
  '  trap - INT TERM HUP QUIT',
  '  kill -s "$1" $$',
  '  exit $((128 + $2))',
  '}',
  '',
  'dfwsc_client=',
  'if dfwsc_usable "$dfwsc_saved"; then',
  '  dfwsc_client=$dfwsc_saved',
  'else',
  '  dfwsc_ifs=$IFS',
  '  IFS=:',
  '  set -f',
  '  for dfwsc_dir in $PATH; do',
  '    case $dfwsc_dir in /*) ;; *) continue ;; esac',
  '    [ "$dfwsc_dir" -ef "$dfwsc_bin" ] && continue',
  '    if dfwsc_usable "$dfwsc_dir/$dfwsc_host"; then',
  '      dfwsc_client=$dfwsc_dir/$dfwsc_host',
  '      break',
  '    fi',
  '  done',
  '  IFS=$dfwsc_ifs',
  '  set +f',
  'fi',
  'if [ -z "$dfwsc_client" ]; then',
  '  echo "[dfwsc-stack] $dfwsc_host was not found on PATH; run dfwsc-stack setup-launchers to refresh the launchers." >&2',
  '  exit 127',
  'fi',
  '',
  '# A client shim that runs the next one on PATH can reach this wrapper again.',
  'dfwsc_depth=${DFWSC_LAUNCH_DEPTH:-0}',
  'case $dfwsc_depth in',
  "  ''|*[!0-9]*) dfwsc_depth=0 ;;",
  '  ????*) dfwsc_depth=99 ;;',
  'esac',
  'if [ "$dfwsc_depth" -ge 20 ]; then',
  '  echo "[dfwsc-stack] $dfwsc_host was started from itself more than 20 times; $dfwsc_client probably runs $dfwsc_host from PATH. Point it at the real client." >&2',
  '  exit 1',
  'fi',
  '',
  'if [ "${DFWSC_NO_UPDATE:-}" != 1 ] && command -v node >/dev/null 2>&1; then',
  "  trap 'dfwsc_cancel INT 2' INT",
  "  trap 'dfwsc_cancel TERM 15' TERM",
  "  trap 'dfwsc_cancel HUP 1' HUP",
  "  trap 'dfwsc_cancel QUIT 3' QUIT",
  '  # No stdin and no stdout: it cannot consume piped input or add to the output of the client.',
  '  DFWSC_UPDATE_HOME=$dfwsc_home node "$dfwsc_bin/dfwsc-stack-launcher.mjs" prelaunch "$dfwsc_host" </dev/null >&2 &',
  '  dfwsc_pid=$!',
  '  wait "$dfwsc_pid"',
  '  dfwsc_status=$?',
  '  trap - INT TERM HUP QUIT',
  '  # The step was interrupted by SIGINT; any other failure of it never blocks the client.',
  '  [ "$dfwsc_status" = 130 ] && dfwsc_cancel INT 2',
  'fi',
  '',
  'DFWSC_LAUNCH_DEPTH=$((dfwsc_depth + 1))',
  'export DFWSC_LAUNCH_DEPTH',
  'unset dfwsc_host dfwsc_bin dfwsc_home dfwsc_saved dfwsc_self dfwsc_pid dfwsc_ifs dfwsc_dir dfwsc_depth dfwsc_status',
  'exec "$dfwsc_client" "$@"',
  '',
].join('\n');

const hostWrapper = (host, binary, home) => wrapperScript
  .replace('@HOST@', () => quote(host)).replace('@BIN@', () => quote(join(home, 'bin')))
  .replace('@HOME@', () => quote(home)).replace('@SAVED@', () => quote(binary));

// A pointer is usable only when it is well formed, lives under this home and its CLI starts.
function activeEntry(home, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!/^\d+\.\d+\.\d+$/.test(value.version ?? '') || typeof value.identity !== 'string') return null;
  if (typeof value.directory !== 'string' || !isAbsolute(value.directory) || dirname(value.directory) !== join(home, 'versions')) return null;
  return value;
}

function runnable(entry) {
  try {
    if (!lstatSync(entry.directory).isDirectory()) return false;
    smokeChecked(entry.directory, entry, 5000);
    return true;
  } catch { return false; }
}

export function setupUpdates({ home = defaultHome(), root = sourceRoot } = {}) {
  home = resolve(home);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const stat = lstatSync(home);
  if (stat.isSymbolicLink() || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error('Updater home must be a private, user-owned directory, not a symlink.');
  }
  return withUpdateLock(home, () => {
    const configPath = join(home, 'config.json');
    let existing = null;
    let configDamaged = false;
    if (present(configPath)) {
      try {
        existing = readJson(configPath);
        if (!existing || typeof existing !== 'object' || Array.isArray(existing)) throw new Error('not an object');
      } catch { existing = null; configDamaged = true; }
    }
    const binaries = Object.fromEntries(hosts.map(host => [
      host, findHost(host, home) ?? previousHost(existing?.hosts?.[host], host, home),
    ]).filter(([, path]) => path));
    if (!Object.keys(binaries).length) throw new Error('Install at least one supported host before setup.');
    const candidate = stageBundle(home, buildBundle(root));
    const currentPath = join(home, 'current.json');
    // An unreadable or malformed pointer is the same as none: the candidate becomes current.
    let previous = null;
    try { previous = activeEntry(home, readJson(currentPath)); } catch { /* absent or damaged */ }
    const keep = previous && newerVersion(previous.version, candidate.version) && runnable(previous);
    const current = keep ? previous : candidate;
    const bin = join(home, 'bin');
    mkdirSync(bin, { recursive: true });
    const dispatch = '#!/usr/bin/env node\n' + readFileSync(join(root, 'scripts', 'launcher.mjs'), 'utf8')
      .replace('/* DFWSC_SETTINGS */ null', () => JSON.stringify({ home }));
    const stable = join(bin, 'dfwsc-stack-launcher.mjs');
    // The stable launcher goes last: every intermediate state of an upgrade still starts the client.
    const outputs = new Map([
      ['dfwsc-stack', `#!/bin/sh\n# DFWSC managed launcher v2\nexec node ${quote(stable)} "$@"\n`],
    ]);
    for (const [host, binary] of Object.entries(binaries)) outputs.set(host, hostWrapper(host, binary, home));
    outputs.set('dfwsc-stack-launcher.mjs', dispatch);
    const blocked = [];
    for (const [name, content] of outputs) {
      const path = join(bin, name);
      const owned = existing?.launchers?.[name];
      const hashes = Array.isArray(owned) ? owned : [owned];
      // lstat, not existsSync: a dangling symlink is present and must be refused.
      if (present(path) && (lstatSync(path).isSymbolicLink()
          || (readFileSync(path, 'utf8') !== content && !hashes.includes(digest(readFileSync(path)))))) blocked.push(path);
    }
    if (blocked.length && configDamaged) {
      throw new Error(`Refusing to overwrite launchers it cannot prove it owns, because ${configPath} is unreadable. `
        + `Remove ${blocked.join(' and ')} (setup recreates them) and run dfwsc-stack setup-launchers again.`);
    }
    if (blocked.length) throw new Error(`Refusing to overwrite a different launcher: ${blocked[0]}`);
    if (previous && previous.identity !== current.identity && present(previous.directory)) atomicJson(join(home, 'previous.json'), previous);
    atomicJson(currentPath, current);
    atomicJson(configPath, { schemaVersion: 1, hosts: binaries,
      launchers: Object.fromEntries([...outputs].map(([name, content]) => [
        name, [...new Set([digest(content), ...(existsSync(join(bin, name)) ? [digest(readFileSync(join(bin, name)))] : [])])],
      ])) });
    for (const [name, content] of outputs) {
      const path = join(bin, name);
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(temp, content, { mode: 0o700, flag: 'wx' });
      renameSync(temp, path);
    }
    return { ok: true, home, version: current.version, hosts: Object.keys(binaries), path: bin };
  });
}

export function gh(args, { timeout = 5000 } = {}) {
  const result = spawnSync('gh', ['api', '--hostname', 'github.com', ...args], {
    encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
    // Do not return raw diagnostics: authenticated tools may contain private data.
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) throw new Error('GitHub release check failed; check gh authentication and repository access.');
  return result.stdout;
}

export function newerVersion(candidate, installed) {
  if (!/^\d+\.\d+\.\d+$/.test(candidate) || !/^\d+\.\d+\.\d+$/.test(installed)) return false;
  const a = candidate.split('.').map(Number);
  const b = installed.split('.').map(Number);
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] > b[index];
  }
  return false;
}

export function downloadLatest(current, request = gh) {
  const release = JSON.parse(request([`repos/${RELEASE_REPOSITORY}/releases/latest`]));
  if (release.draft || release.prerelease || !/^v\d+\.\d+\.\d+$/.test(release.tag_name)) throw new Error('Invalid stable release.');
  if (!newerVersion(release.tag_name.slice(1), current.version)) return null;
  const asset = release.assets?.find(item => item.name === RELEASE_ASSET);
  if (!Number.isSafeInteger(asset?.id) || asset.id <= 0 || asset.size > 16 * 1024 * 1024) throw new Error('Release bundle asset missing or too large.');
  const bundle = JSON.parse(request([`repos/${RELEASE_REPOSITORY}/releases/assets/${asset.id}`, '-H', 'Accept: application/octet-stream']));
  validateBundle(bundle);
  if (`v${bundle.version}` !== release.tag_name) throw new Error('Release tag and bundle version disagree.');
  return bundle;
}

export function refreshUpdates({ home = defaultHome(), force = false, request } = {}) {
  return withUpdateLock(home, () => {
    const currentPath = join(home, 'current.json');
    let current = readJson(currentPath);
    const checked = join(home, 'checked.json');
    let last = 0;
    try { last = readJson(checked).time; } catch { /* corrupt or missing cache is not an authority */ }
    const age = Date.now() - last;
    if (!force && Number.isFinite(age) && age >= 0 && age < interval) return { ok: true, ...current, cached: true };
    // Cache failed attempts as well: offline launches should not repeatedly stall.
    atomicJson(checked, { time: Date.now() });
    const bundle = downloadLatest(current, request);
    if (bundle) {
      const next = stageBundle(home, bundle);
      atomicJson(join(home, 'previous.json'), current);
      atomicJson(currentPath, next);
      current = next;
    }
    return { ok: true, ...current, updated: Boolean(bundle) };
  });
}

// Read-only: returns a one-line notice when the project's recorded stack version is older
// than the installed one. Never writes, locks or runs the installer; any fault means no notice.
export function projectNotice(cwd, installedVersion) {
  try {
    const result = spawnSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 2000, killSignal: 'SIGKILL' });
    if (result.status !== 0) return null;
    const manifest = join(result.stdout.trim(), '.dfwsc', 'install-manifest.json');
    // A cloned repository controls this path: accept only a small regular file, never a link or device.
    const info = lstatSync(manifest);
    if (!info.isFile() || info.size > 1024 * 1024) return null;
    const value = readJson(manifest);
    if (value.owner !== 'dfwsc-stack' || !manifestMode(value)) return null;
    if (!newerVersion(installedVersion, value.version)) return null;
    return `[dfwsc-stack] This project uses stack ${value.version}; ${installedVersion} is installed. `
      + 'To apply it, run dfwsc-stack init in a worktree or branch and commit the result.';
  } catch { return null; }
}
// The update check and project notice a wrapper runs before it starts the client. Never writes to
// a project, never prints on stdout, and its failures are reported on stderr only.
export function prelaunch(host, { home = defaultHome(), cwd = process.cwd(), request } = {}) {
  if (!hosts.includes(host)) throw new Error('Unsupported launch host.');
  if (process.env.DFWSC_NO_UPDATE === '1') return;
  try { refreshUpdates({ home, request }); } catch (error) { console.error(`[dfwsc-stack] ${error.message}`); }
  try {
    const notice = projectNotice(cwd, readJson(join(home, 'current.json')).version);
    if (notice) console.error(notice);
  } catch { /* a notice fault must never delay the host */ }
}

// Entry for launchers installed by 0.3.0, which run `launch <host> -- args` through the active
// version and rely on it to supervise the client. New wrappers exec the client themselves.
export async function launchHost(host, args, { home = defaultHome(), cwd = process.cwd(), request } = {}) {
  if (!hosts.includes(host)) throw new Error('Unsupported launch host.');
  console.error('[dfwsc-stack] This launcher is outdated; run dfwsc-stack setup-launchers to replace it.');
  let config = {};
  try { config = readJson(join(home, 'config.json')); } catch { /* the PATH search below still works */ }
  const binary = resolveClient(host, config?.hosts?.[host], home);
  if (!binary) throw new Error(`${host} was not found on PATH; run dfwsc-stack setup-launchers to refresh the launchers.`);
  prelaunch(host, { home, cwd, request });
  const env = { ...process.env };
  if ('DFWSC_LAUNCH_USER_UPDATE_HOME' in env) {
    // Set by the stable launcher: give the host the environment the user launched with.
    let user = null;
    try { user = JSON.parse(env.DFWSC_LAUNCH_USER_UPDATE_HOME); } catch { /* treat as unset */ }
    delete env.DFWSC_LAUNCH_USER_UPDATE_HOME;
    if (typeof user === 'string') env.DFWSC_UPDATE_HOME = user; else delete env.DFWSC_UPDATE_HOME;
  }
  const child = spawn(binary, args, { cwd, env, stdio: 'inherit' });
  child.once('spawn', () => { if (process.send) process.send({ type: 'dfwsc-host-started' }); });
  const handlers = new Map(['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'].map(signal => [
    signal, () => {
      if (signal === 'SIGINT' && process.stdin.isTTY) return;
      try { child.kill(signal); } catch { /* already exited */ }
    },
  ]));
  for (const [signal, handler] of handlers) process.on(signal, handler);
  let exitSignal;
  try {
    await new Promise((resolveExit, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => {
        process.exitCode = code;
        exitSignal = signal;
        resolveExit();
      });
    });
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
  if (exitSignal) {
    process.exitCode = 128 + (osConstants.signals[exitSignal] ?? 1);
    process.kill(process.pid, exitSignal);
  }
}
