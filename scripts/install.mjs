import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  CODEX_TRUST_NOTICE,
  HOSTS,
  OPENCODE_CONFIG,
  OPENCODE_ENV_OVERRIDES,
  OPENCODE_OTHER_CONFIGS,
  checkOpenCodeConfig,
  inspectHostFile,
  inspectOpenCodeConfig,
  mergeHostFile,
  mergeOpenCodeConfig,
  openCodeJsoncConflict,
  scanLeftovers,
  unmergeHostFile,
  unmergeOpenCodeConfig,
} from './host-config.mjs';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const templatesRoot = resolve(sourceRoot, 'templates');
const manifestName = '.dfwsc/install-manifest.json';
const configName = '.dfwsc/config.json';
const { version } = JSON.parse(readFileSync(resolve(sourceRoot, 'package.json'), 'utf8'));

const hash = (content) => createHash('sha256').update(content).digest('hex');

// JSON laid out the way Prettier prints it for the shapes the installer writes (objects, and arrays of strings
// and booleans), so a project that formats JSON on commit leaves generated files unchanged: objects expanded, an
// array without objects on one line when the whole line (indent, key, trailing comma) fits `width`, otherwise
// one element per line. Not a general Prettier clone: an overflowing array of numbers is printed one per line,
// where Prettier packs several numbers per line.
export function formatJson(value, width = 80) {
  const scalar = (item) => item === null || typeof item !== 'object';
  // Arrays holding only scalars and such arrays can sit on one line; anything with an object breaks.
  const flat = (item) => scalar(item) || (Array.isArray(item) && item.every(flat));
  const oneLine = (item) => (scalar(item) ? JSON.stringify(item) : `[${item.map(oneLine).join(', ')}]`);
  const render = (item, indent, lead, trail) => {
    if (scalar(item)) return JSON.stringify(item);
    const inner = `${indent}  `;
    if (Array.isArray(item)) {
      if (!item.length) return '[]';
      if (flat(item)) {
        const inline = oneLine(item);
        if (lead + inline.length + trail <= width) return inline;
      }
      const rows = item.map((entry, index) => {
        const comma = index < item.length - 1 ? 1 : 0;
        return `${inner}${render(entry, inner, inner.length, comma)}${comma ? ',' : ''}`;
      });
      return `[\n${rows.join('\n')}\n${indent}]`;
    }
    const entries = Object.entries(item).filter(([, entry]) => entry !== undefined);
    if (!entries.length) return '{}';
    const rows = entries.map(([key, entry], index) => {
      const comma = index < entries.length - 1 ? 1 : 0;
      const label = `${JSON.stringify(key)}: `;
      return `${inner}${label}${render(entry, inner, inner.length + label.length, comma)}${comma ? ',' : ''}`;
    });
    return `{\n${rows.join('\n')}\n${indent}}`;
  };
  return `${render(value, '', 0, 0)}\n`;
}

const json = (value, width) => Buffer.from(formatJson(value, width));

// Prettier's printWidth for this project when its config is plain JSON (package.json "prettier",
// .prettierrc, .prettierrc.json, searched in Prettier's order at the project root); otherwise 80, the
// Prettier default. YAML/JS configs, parent-directory configs and `overrides` are not read.
function prettierWidth(root) {
  const width = (config) => (Number.isInteger(config?.printWidth) && config.printWidth > 0 ? config.printWidth : 80);
  // A symlinked or unreadable file is treated as absent here; it must never fail installation.
  const tryRead = (name) => { try { return read(root, name); } catch { return null; } };
  const pkg = tryRead('package.json');
  if (pkg) {
    try {
      const prettier = JSON.parse(pkg.toString('utf8').replace(/^\uFEFF/, '')).prettier;
      if (prettier !== undefined) return width(typeof prettier === 'object' ? prettier : null);
    } catch { /* not readable here: keep searching */ }
  }
  for (const name of ['.prettierrc', '.prettierrc.json']) {
    const content = tryRead(name);
    if (!content) continue;
    try { return width(JSON.parse(content.toString('utf8').replace(/^\uFEFF/, ''))); } catch { return 80; }
  }
  return 80;
}

function git(root, args) {
  return spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
}

function project(target) {
  const path = resolve(target);
  if (!existsSync(path) || !lstatSync(path).isDirectory()) {
    throw new Error('Target must be an existing project directory.');
  }
  return realpathSync(path);
}

function safePath(root, name) {
  if (
    typeof name !== 'string'
    || name.includes('\\')
    || name.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error(`Unsafe managed path: ${name}`);
  }

  const path = resolve(root, name);
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new Error(`Path escapes project: ${name}`);
  }

  let current = root;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) {
      throw new Error(`Refusing symlink in managed path: ${name}`);
    }
  }
  return path;
}

function read(root, name) {
  const path = safePath(root, name);
  if (!existsSync(path)) return null;
  if (!lstatSync(path).isFile()) throw new Error(`Expected a file: ${name}`);
  return readFileSync(path);
}

/** Like read(), but a symlinked host file (or parent) is reported instead of aborting the run. */
function readHost(root, name) {
  try {
    return { content: read(root, name) };
  } catch (error) {
    if (/^Refusing symlink/.test(error.message)) return { symlink: true };
    throw error;
  }
}

function followSymlink(root, name) {
  try { return readFileSync(resolve(root, name), 'utf8'); } catch { return ''; }
}

function parseJson(content, name) {
  try {
    const value = JSON.parse(content.toString('utf8').replace(/^\uFEFF/, ''));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new Error(`Invalid JSON object: ${name}`);
  }
}

function walk(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink()) throw new Error(`Templates must not contain symlinks: ${entry.name}`);
    const name = `${prefix}${entry.name}`;
    if (entry.isDirectory()) return walk(join(directory, entry.name), `${name}/`);
    return entry.isFile() ? [[name, readFileSync(join(directory, entry.name))]] : [];
  });
}

function loadManifest(root) {
  const content = read(root, manifestName);
  if (!content) return null;
  const manifest = parseJson(content, manifestName);
  if (manifest.schemaVersion !== 1 || manifest.owner !== 'dfwsc-stack' || !manifest.files) {
    throw new Error('Invalid DFWSC Stack installation manifest.');
  }
  return manifest;
}

function detectChecks(root) {
  const checks = [];
  const packageContent = read(root, 'package.json');
  if (packageContent) {
    const scripts = parseJson(packageContent, 'package.json').scripts ?? {};
    for (const name of ['typecheck', 'type-check', 'lint', 'test', 'check', 'build']) {
      if (typeof scripts[name] === 'string') checks.push(`npm run ${name}`);
    }
  }

  const makefile = ['Makefile', 'makefile'].find((name) => existsSync(join(root, name)));
  if (makefile) {
    const content = readFileSync(join(root, makefile), 'utf8');
    for (const target of ['check', 'lint', 'test', 'typecheck', 'build']) {
      if (new RegExp(`^${target}:`, 'm').test(content)) checks.push(`make ${target}`);
    }
  }

  return [...new Set(checks)];
}

function apply(root, operations) {
  const originals = new Map();
  const createdDirectories = [];
  const applied = [];

  try {
    for (const operation of operations) {
      const path = safePath(root, operation.path);
      originals.set(operation.path, read(root, operation.path));
      let parent = dirname(path);
      const missing = [];
      while (parent !== root && !existsSync(parent)) {
        missing.push(parent);
        parent = dirname(parent);
      }
      for (const directory of missing.reverse()) {
        mkdirSync(directory);
        createdDirectories.push(directory);
      }

      if (operation.content === null) unlinkSync(path);
      else {
        const temporary = `${path}.${randomUUID()}.tmp`;
        writeFileSync(temporary, operation.content);
        if (originals.get(operation.path)) chmodSync(temporary, statSync(path).mode & 0o7777);
        renameSync(temporary, path);
      }
      applied.push(operation.path);
    }
  } catch (error) {
    for (const name of applied.reverse()) {
      const original = originals.get(name);
      const path = safePath(root, name);
      try {
        if (original === null && existsSync(path)) unlinkSync(path);
        else if (original !== null) writeFileSync(path, original);
      } catch {
        // Keep the original error as the actionable failure.
      }
    }
    for (const directory of createdDirectories.reverse()) {
      try { rmdirSync(directory); } catch { /* directory is not empty */ }
    }
    throw error;
  }
}

export function installProject(target, { dryRun = false } = {}) {
  let root = resolve(target);
  const result = { ok: true, action: 'init', dryRun, projectRoot: root, changes: [], conflicts: [], warnings: [] };

  try {
    root = project(target);
    result.projectRoot = root;
    const previous = loadManifest(root);
    const width = prettierWidth(root);
    const desired = new Map(walk(templatesRoot));
    for (const [name, content] of [...desired]) {
      const match = name.match(/^\.opencode\/skills\/(.+)$/);
      if (!match) continue;
      desired.set(`.claude/skills/${match[1]}`, content);
      desired.set(`.agents/skills/${match[1]}`, content);
    }

    if (!read(root, configName)) {
      desired.set(configName, json({
        schemaVersion: 1,
        verification: { commands: detectChecks(root) },
        review: { highRiskPaths: ['**/auth/**', '**/billing/**', '**/payments/**', '**/migrations/**'] },
        safety: {
          requireVerificationBeforePush: true,
          secrets: { enabled: true },
          pr: { enabled: true },
          completion: { enabled: true, hosts: ['claude'] },
        },
      }, width));
    }

    const next = { schemaVersion: 1, owner: 'dfwsc-stack', version, files: {} };
    const operations = [];

    for (const [name, content] of desired) {
      const current = read(root, name);
      const priorHash = previous?.files?.[name];
      if (current && name === configName) {
        next.files[name] = priorHash ?? hash(current);
        continue;
      }
      if (current && (!priorHash || hash(current) !== priorHash)) {
        result.conflicts.push({ path: name, reason: 'Existing file is not an unmodified DFWSC Stack file.' });
        continue;
      }
      if (!current || !current.equals(content)) {
        operations.push({ path: name, content });
      }
      next.files[name] = hash(content);
    }

    for (const [name, priorHash] of Object.entries(previous?.files ?? {})) {
      if (desired.has(name) || name === configName) continue;
      const current = read(root, name);
      if (current && hash(current) === priorHash) operations.push({ path: name, content: null });
      else if (current) result.warnings.push(`Preserved modified obsolete file: ${name}`);
    }

    if (read(root, configName) && !next.files[configName]) {
      next.files[configName] = previous?.files?.[configName] ?? hash(read(root, configName));
    }

    // Host hook files are merged, never owned: only our entries are added or updated.
    const merged = {};
    const hostErrors = [];
    for (const [host, { path }] of Object.entries(HOSTS)) {
      const { content: current, symlink } = readHost(root, path);
      const outcome = symlink
        ? { ok: false, reason: `${path} is a symlink (or sits under one); DFWSC does not write through symlinks. Add the hooks by hand or replace it with a regular file, then re-run init.` }
        : mergeHostFile(host, current ? current.toString('utf8') : null, path);
      if (!outcome.ok) {
        hostErrors.push(`${path}: ${outcome.reason}`);
        result.conflicts.push({ path, reason: outcome.reason, host: true });
        if (previous?.merged?.[path]) merged[path] = previous.merged[path];
        continue;
      }
      const before = previous?.merged?.[path];
      const created = [...new Set([...(before?.created ?? []), ...outcome.created])];
      merged[path] = { createdFile: current ? before?.createdFile === true : true };
      if (created.length) merged[path].created = created;
      if (outcome.changed) operations.push({ path, content: Buffer.from(outcome.text) });
    }
    // OpenCode Code Mode / automations: turned off in the project-root opencode.json (committed so linked
    // worktrees get it). A conflicting value anywhere OpenCode reads project config leaves the bypass open.
    const ocConflict = (path, reason) => {
      hostErrors.push(`${path}: ${reason}`);
      result.conflicts.push({ path, reason, host: true });
      if (previous?.opencode) ocRecord = previous.opencode;
    };
    let ocBlocked = false;
    let ocRecord = null;
    for (const path of [OPENCODE_OTHER_CONFIGS.jsonc, OPENCODE_OTHER_CONFIGS.dotted]) {
      const { content, symlink } = readHost(root, path);
      const text = symlink ? followSymlink(root, path) : content?.toString('utf8');
      if (!symlink && !content) continue;
      const outcome = path === OPENCODE_OTHER_CONFIGS.jsonc ? openCodeJsoncConflict(path) : checkOpenCodeConfig(text, path);
      if (!outcome.ok) { ocBlocked = true; ocConflict(path, outcome.reason); }
    }
    if (!ocBlocked) {
      const { content: current, symlink } = readHost(root, OPENCODE_CONFIG);
      const outcome = symlink
        ? { ok: false, reason: `${OPENCODE_CONFIG} is a symlink (or sits under one); DFWSC does not write through symlinks. Set "automations": false and "tools": {"execute": false} by hand, then re-run init. The execute/automation bypass stays open until then.` }
        : mergeOpenCodeConfig(current ? current.toString('utf8') : null, OPENCODE_CONFIG);
      if (!outcome.ok) ocConflict(OPENCODE_CONFIG, outcome.reason);
      else {
        const before = previous?.opencode;
        const created = [...new Set([...(before?.created ?? []), ...outcome.created])];
        ocRecord = { createdFile: current ? before?.createdFile === true : true };
        if (created.length) ocRecord.created = created;
        if (outcome.changed) operations.push({ path: OPENCODE_CONFIG, content: Buffer.from(outcome.text) });
      }
    }
    if (Object.keys(merged).length) next.merged = merged;
    // Kept apart from `merged` (hook files): same { createdFile, created } record for opencode.json.
    if (ocRecord) next.opencode = ocRecord;
    // Rewrite the manifest only when its content changes, so a project formatter's layout is not undone.
    if (!previous || !isDeepStrictEqual(previous, next)) {
      operations.push({ path: manifestName, content: json(next, width) });
    }
    result.warnings.push(CODEX_TRUST_NOTICE);
    result.warnings.push('Commit opencode.json with the other installed files: linked worktrees only get it from Git. OpenCode Code Mode (execute) is disabled by design.');

    result.changes = operations.map((operation) => ({
      path: operation.path,
      action: operation.content === null ? 'remove' : read(root, operation.path) ? 'update' : 'create',
    }));
    const fileConflicts = result.conflicts.filter((conflict) => !conflict.host);
    result.ok = result.conflicts.length === 0;
    if (hostErrors.length) result.error = hostErrors.join(' ');
    if (fileConflicts.length === 0 && !dryRun) apply(root, operations);
    result.warnings.push('Review .dfwsc/config.json and confirm every verification command is valid for this project.');
  } catch (error) {
    result.ok = false;
    result.error = error.message;
  }

  return result;
}

export function doctorProject(target) {
  let root = resolve(target);
  const result = { ok: true, action: 'doctor', projectRoot: root, checks: [] };
  const check = (name, ok, detail) => {
    result.checks.push({ name, ok, detail });
    if (!ok) result.ok = false;
  };

  try {
    root = project(target);
    result.projectRoot = root;
    check('node', Number(process.versions.node.split('.')[0]) >= 20, process.versions.node);
    const manifest = loadManifest(root);
    check('manifest', Boolean(manifest), manifestName);
    const config = read(root, configName);
    const parsedConfig = config ? parseJson(config, configName) : null;
    check(
      'verification config',
      Boolean(parsedConfig?.verification && Array.isArray(parsedConfig.verification.commands)),
      configName,
    );
    if (manifest) {
      const changed = Object.entries(manifest.files)
        .filter(([name, expected]) => {
          const content = read(root, name);
          return !content || (name !== configName && hash(content) !== expected);
        })
        .map(([name]) => name);
      check('managed files', changed.length === 0, changed.length ? changed.join(', ') : 'All managed files match.');
      if (manifest.merged) {
        const onPath = spawnSync('node', ['--version'], { encoding: 'utf8', timeout: 10_000, windowsHide: true });
        check('node on PATH', onPath.status === 0, onPath.status === 0 ? onPath.stdout.trim() : 'node not found; hooks block git and gh until it is installed');
        for (const [host, { path }] of Object.entries(HOSTS)) {
          if (!manifest.merged[path]) continue;
          const { content, symlink } = readHost(root, path);
          let health = content ? inspectHostFile(host, content.toString('utf8')) : { status: 'missing', detail: 'file missing' };
          if (symlink) health = { status: 'invalid', detail: 'symlink; not inspected' };
          check(`${host} hooks`, health.status === 'ok', `${path}: ${health.detail}`);
        }
      }
    }
    if (manifest) {
      const entry = (status, detail) => { result.checks.push({ name: 'opencode config', ok: status === 'ok', status, detail }); if (status !== 'ok') result.ok = false; };
      const rootCfg = readHost(root, OPENCODE_CONFIG);
      let health = rootCfg.symlink ? { status: 'conflicting', detail: `${OPENCODE_CONFIG} is a symlink; not inspected` }
        : inspectOpenCodeConfig(rootCfg.content ? rootCfg.content.toString('utf8') : null, OPENCODE_CONFIG);
      const others = [];
      let conflicting = health.status === 'conflicting';
      let unknown = false;
      for (const path of [OPENCODE_OTHER_CONFIGS.jsonc, OPENCODE_OTHER_CONFIGS.dotted]) {
        const { content, symlink } = readHost(root, path);
        if (!content && !symlink) continue;
        const outcome = path === OPENCODE_OTHER_CONFIGS.jsonc ? openCodeJsoncConflict(path)
          : checkOpenCodeConfig(symlink ? followSymlink(root, path) : content.toString('utf8'), path);
        if (!outcome.ok) { conflicting = true; others.push(outcome.reason); }
      }
      // Environment config can override opencode.json: inspect what it sets rather than failing on presence.
      for (const name of OPENCODE_ENV_OVERRIDES) {
        const raw = process.env[name];
        if (!raw) continue;
        let text = raw;
        if (name === 'OPENCODE_CONFIG') {
          try { text = readFileSync(resolve(root, raw), 'utf8'); } catch (error) {
            unknown = true;
            others.push(`${name} names ${raw}, which cannot be read (${error.code ?? error.message}); its automation settings are unknown. The bypass may be open.`);
            continue;
          }
        }
        const outcome = checkOpenCodeConfig(text, name);
        if (outcome.ok) continue;
        if (/not strict JSON/.test(outcome.reason)) {
          unknown = true;
          others.push(`${name} cannot be parsed as JSON; its automation settings are unknown. The bypass may be open.`);
        } else { conflicting = true; others.push(outcome.reason); }
      }
      if (others.length) {
        const status = conflicting ? 'conflicting' : (unknown ? 'unknown' : health.status);
        health = { status, detail: [health.status === 'ok' ? '' : health.detail, ...others].filter(Boolean).join(' ') };
      }
      entry(health.status, health.detail);
    }
    for (const [host, { path }] of Object.entries(HOSTS)) {
      if (manifest?.merged?.[path]) continue;
      const { content, symlink } = readHost(root, path);
      const text = symlink ? followSymlink(root, path) : content?.toString('utf8') ?? '';
      if (!text.includes('dfwsc-hook')) continue;
      const health = inspectHostFile(host, text);
      check(`${host} hooks (not recorded by init)`, health.status === 'ok', `${path}: ${health.detail}; hooks were added outside init, so uninstall may not remove them`);
    }
    const dead = [];
    if (!existsSync(join(root, '.dfwsc/hooks/dfwsc-hook.mjs'))) {
      for (const { path } of Object.values(HOSTS)) {
        const { content, symlink } = readHost(root, path);
        const text = symlink ? followSymlink(root, path) : content?.toString('utf8') ?? '';
        if (scanLeftovers(text).length) dead.push(path);
      }
    }
    check('dead hooks', dead.length === 0, dead.length
      ? `${dead.join(', ')} still reference .dfwsc/hooks/dfwsc-hook.mjs, which is missing; delete those hook entries or re-run init`
      : 'No host hook points at a missing script.');
  } catch (error) {
    check('inspection', false, error.message);
  }

  return result;
}

/** Main worktree root when `root` is a linked worktree (git dir differs from the common dir); else null. */
function linkedWorktreeMainRoot(root) {
  const probe = (flag) => {
    const out = git(root, ['rev-parse', '--path-format=absolute', flag]);
    return out.status === 0 ? out.stdout.trim() : null;
  };
  const gitDir = probe('--git-dir');
  const common = probe('--git-common-dir');
  if (!gitDir || !common || gitDir === common) return null;
  // A subdirectory target gets no fallback: the hook would resolve the worktree's own toplevel config first.
  const top = git(root, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0) return null;
  try {
    // Native realpath on both sides: expands Windows 8.3 short names; git prints forward slashes.
    if (realpathSync.native(top.stdout.trim()) !== realpathSync.native(root)) return null;
  } catch {
    return null;
  }
  // Only `<main>/.git` implies a main worktree root; bare repos and submodule git dirs get no fallback.
  return basename(common) === '.git' ? dirname(common) : null;
}

export function verifyProject(target) {
  let root = resolve(target);
  const result = {
    ok: true,
    action: 'verify',
    projectRoot: root,
    checks: [],
    stamp: null,
  };

  try {
    root = project(target);
    result.projectRoot = root;
    let configContent = read(root, configName);
    if (!configContent) {
      // Same fallback as the hooks' loadConfig: a linked worktree does not carry the untracked
      // .dfwsc directory, so use the main worktree root's config (parent of the shared git dir).
      const mainRoot = linkedWorktreeMainRoot(root);
      if (mainRoot) {
        configContent = read(mainRoot, configName);
        if (configContent) result.configSource = join(mainRoot, configName);
      }
    }
    if (!configContent) throw new Error(`Missing ${configName}. Run "dfwsc-stack init" first.`);
    const config = parseJson(configContent, configName);
    const commands = config.verification?.commands;
    if (!Array.isArray(commands) || commands.some((command) => typeof command !== 'string' || !command.trim())) {
      throw new Error(`Invalid verification commands in ${configName}.`);
    }
    if (commands.length === 0) {
      throw new Error(`No verification commands are configured in ${configName}.`);
    }

    for (const command of commands) {
      const execution = spawnSync(command, {
        cwd: root,
        encoding: 'utf8',
        shell: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30 * 60 * 1_000,
        windowsHide: true,
      });
      const check = {
        command,
        ok: execution.status === 0 && !execution.error,
        status: execution.status,
      };
      if (execution.error) check.error = execution.error.message;
      if (execution.stdout?.trim()) check.stdout = execution.stdout.trim();
      if (execution.stderr?.trim()) check.stderr = execution.stderr.trim();
      result.checks.push(check);
      if (!check.ok) {
        result.ok = false;
        break;
      }
    }

    const stampPathResult = git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'dfwsc-verification.json']);
    if (stampPathResult.status !== 0) throw new Error('Could not locate the Git verification stamp path.');
    const stampPath = stampPathResult.stdout.trim();
    if (!result.ok) {
      if (existsSync(stampPath)) unlinkSync(stampPath);
      return result;
    }

    const head = git(root, ['rev-parse', 'HEAD']);
    const status = git(root, ['status', '--porcelain']);
    if (head.status !== 0 || status.status !== 0) throw new Error('Could not inspect the Git working tree.');
    if (status.stdout.trim()) {
      throw new Error('Verification passed, but the working tree is not clean. Commit the verified changes, then run verify again.');
    }

    const stamp = {
      schemaVersion: 1,
      head: head.stdout.trim(),
      configHash: hash(configContent),
      verifiedAt: new Date().toISOString(),
      commands,
    };
    writeFileSync(stampPath, json(stamp));
    result.stamp = stampPath;
  } catch (error) {
    result.ok = false;
    result.error = error.message;
  }

  return result;
}

export function uninstallProject(target, { dryRun = false } = {}) {
  let root = resolve(target);
  const result = { ok: true, action: 'uninstall', dryRun, projectRoot: root, changes: [], warnings: [] };

  try {
    root = project(target);
    result.projectRoot = root;
    const manifest = loadManifest(root);
    if (!manifest) {
      result.warnings.push('No DFWSC Stack installation found.');
      return result;
    }

    const operations = [];
    for (const [name, expected] of Object.entries(manifest.files)) {
      if (name === configName) continue;
      const content = read(root, name);
      if (!content) continue;
      if (hash(content) === expected) operations.push({ path: name, content: null });
      else result.warnings.push(`Preserved modified file: ${name}`);
    }
    // A preserved, modified plugin entry statically imports plugin.mjs; removing that would leave a plugin that
    // fails to load. Keep it (the lib is still removed, so the entry falls back to denying git/gh as before).
    for (const [entry, dependency] of [['.opencode/plugins/dfwsc-safety/index.js', '.opencode/plugins/dfwsc-safety/plugin.mjs']]) {
      const index = operations.findIndex(({ path }) => path === dependency);
      if (index === -1 || operations.some(({ path }) => path === entry) || !read(root, entry)) continue;
      operations.splice(index, 1);
      result.warnings.push(`Kept ${dependency}: the preserved ${entry} imports it.`);
    }
    const emptyDirectories = [];
    const leftovers = [];
    const leave = (path, details) => details.forEach((detail) => leftovers.push({ path, detail }));
    for (const [host, { path }] of Object.entries(HOSTS)) {
      // Scan every host file, recorded or not: a user may have added our hook by hand after a conflicted install.
      const record = manifest.merged?.[path];
      const { content: current, symlink } = readHost(root, path);
      if (symlink) {
        const linked = scanLeftovers(followSymlink(root, path));
        if (record || linked.length) result.warnings.push(`Left ${path} untouched: it is a symlink (or sits under one).`);
        leave(path, linked);
        continue;
      }
      if (!current) continue;
      const text = current.toString('utf8');
      if (!record && !text.includes('dfwsc-hook')) continue;
      const outcome = unmergeHostFile(host, text, { createdFile: record?.createdFile === true, created: record?.created, name: path });
      if (!outcome.ok) {
        result.warnings.push(`Left ${path} untouched: ${outcome.reason}`);
        leave(path, scanLeftovers(text));
        continue;
      }
      leave(path, outcome.leftovers ?? []);
      if (!outcome.changed) continue;
      operations.push({ path, content: outcome.text === null ? null : Buffer.from(outcome.text) });
      if (outcome.text === null) emptyDirectories.push(dirname(safePath(root, path)));
    }
    if (leftovers.length) {
      // A host file still points at the hook script: keep it (and the manifest, so uninstall can be re-run).
      for (let i = operations.length - 1; i >= 0; i -= 1) {
        if (operations[i].path.startsWith('.dfwsc/hooks/')) operations.splice(i, 1);
      }
      result.ok = false;
      result.leftovers = leftovers;
      result.error = `Uninstall incomplete: ${leftovers.length} hook entr${leftovers.length === 1 ? 'y' : 'ies'} could not be removed, so .dfwsc/hooks was kept. Delete them (see leftovers), then run uninstall again.`;
      result.warnings.push(...leftovers.map(({ path, detail }) => `Leftover in ${path}: ${detail}`));
    } else {
      // opencode.json: only on a complete uninstall (the guard stays while hooks/plugin do); only keys the manifest recorded as ours (and that still hold our value) come out.
      const ocRecord = manifest.opencode;
      if (ocRecord) {
        const { content: current, symlink } = readHost(root, OPENCODE_CONFIG);
        if (symlink) result.warnings.push(`Left ${OPENCODE_CONFIG} untouched: it is a symlink (or sits under one).`);
        else if (current) {
          const outcome = unmergeOpenCodeConfig(current.toString('utf8'), { createdFile: ocRecord.createdFile === true, created: ocRecord.created, name: OPENCODE_CONFIG });
          if (!outcome.ok) result.warnings.push(`Left ${OPENCODE_CONFIG} untouched: ${outcome.reason}`);
          else {
            result.warnings.push(...outcome.warnings);
            if (outcome.changed) operations.push({ path: OPENCODE_CONFIG, content: outcome.text === null ? null : Buffer.from(outcome.text) });
          }
        }
      }
      operations.push({ path: manifestName, content: null });
    }
    result.changes = operations.map(({ path, content }) => ({ path, action: content === null ? 'remove' : 'update' }));
    if (!dryRun) {
      apply(root, operations);
      for (const directory of emptyDirectories) {
        try { rmdirSync(directory); } catch { /* not empty: keep user content */ }
      }
    }
    result.warnings.push(`Preserved project-owned ${configName}.`);
  } catch (error) {
    result.ok = false;
    result.error = error.message;
  }

  return result;
}
