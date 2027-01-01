import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { validateConfig } from '../templates/.dfwsc/hooks/lib/validate-config.mjs';
import { migrateDelegationConfig } from '../templates/.dfwsc/hooks/lib/delegation.mjs';
import { atomicEvidence, evidencePath, sourceIdentity } from '../templates/.dfwsc/hooks/lib/evidence.mjs';
import { runCheck } from './check-runner.mjs';
import { applyTransaction, managedName, needsAttention, recoveryStatus, withInstallerLock } from './recovery.mjs';
import { activationStatus } from './activation.mjs';
import { inventory, manifestMode } from './distribution-contract.mjs';
import { repositoryVariables } from './status.mjs';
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
    if (!entry.isFile()) return [];
    if (!managedName(name)) throw new Error(`Template path is outside managed-name policy: ${name}`);
    return [[name, readFileSync(join(directory, entry.name))]];
  });
}

function loadManifest(root) {
  const content = read(root, manifestName);
  if (!content) return null;
  const manifest = parseJson(content, manifestName);
  if (!manifestMode(manifest) || manifest.owner !== 'dfwsc-stack' || !manifest.files) {
    throw new Error('Invalid DFWSC Stack installation manifest.');
  }
  if (typeof manifest.files !== 'object' || Array.isArray(manifest.files) || Object.entries(manifest.files).some(([name, digest]) => !managedName(name) || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))) {
    throw new Error('Invalid or unsafe managed ownership paths/hashes.');
  }
  for (const [path, record] of Object.entries(manifest.merged ?? {})) {
    if (!Object.values(HOSTS).some(host => host.path === path) || !record || typeof record !== 'object' || (record.created !== undefined && (!Array.isArray(record.created) || record.created.some(key => !['hooks', 'hooks.PreToolUse', 'hooks.Stop', 'hooks.SessionStart'].includes(key))))) throw new Error('Invalid host merge ownership metadata.');
  }
  if (manifest.opencode?.created !== undefined && (!Array.isArray(manifest.opencode.created) || manifest.opencode.created.some(key => !['automations', 'tools', 'tools.execute'].includes(key)))) throw new Error('Invalid OpenCode ownership metadata.');
  return manifest;
}

/** Top level of the worktree holding `root`, ignoring inherited repository variables; null outside Git. */
function worktreeTop(root) {
  const env = { ...process.env };
  for (const name of repositoryVariables) delete env[name];
  const out = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, env, encoding: 'utf8', timeout: 10_000, windowsHide: true });
  return out.status === 0 && out.stdout.trim() ? realpathSync.native(out.stdout.trim()) : null;
}

/** True when `root` or an ancestor has a `.git` entry, whether or not Git can read it. */
function underGitEntry(root) {
  for (let current = root; ; current = dirname(current)) {
    try { lstatSync(join(current, '.git')); return true; } catch (error) { if (error.code !== 'ENOENT') return true; }
    if (dirname(current) === current) return false;
  }
}

/** The mode this init runs in. Throws, before any project file changes, when the request cannot be honoured. */
function initMode(root, previous, ompMode) {
  if (ompMode !== undefined && ompMode !== 'project') throw new Error('--omp-mode accepts only the value "project".');
  const previousMode = previous && manifestMode(previous);
  if (ompMode && previousMode === 'full') {
    throw new Error('This project has a full DFWSC Stack install; no project files changed. Run "dfwsc-stack uninstall" first, then "dfwsc-stack init --omp-mode project".');
  }
  const ompOnly = Boolean(ompMode) || previousMode === 'omp-project';
  const top = worktreeTop(root);
  // Installing below an unconfirmed root would leave gates that never load.
  if (!top && ompOnly && underGitEntry(root)) {
    throw new Error('Git could not confirm the worktree root; no project files changed. Check that Git runs in the target, then retry.');
  }
  if (!top || top === realpathSync.native(root)) return ompOnly;
  // A plain init below an OMP-only root would otherwise add a second, full install.
  let topMode = null;
  // An unreadable or invalid manifest above the target leaves subdirectory installs as they were.
  try { topMode = manifestMode(loadManifest(top)); } catch { /* not an OMP-only root */ }
  // A subdirectory that already has its own full install stays updatable.
  if (ompOnly || (topMode === 'omp-project' && previousMode !== 'full')) {
    throw new Error(`An OMP-only install belongs at the worktree root; no project files changed. Use --target ${top}`);
  }
  return ompOnly;
}

/** True when the config limits the completion gate to hosts that leave out `host`. */
function completionOmits(config, host) {
  const hosts = config?.safety?.completion?.hosts;
  return Array.isArray(hosts) && !hosts.includes(host);
}

const ompGateFix = `safety.completion is enabled but no completion gate runs: add "omp" to safety.completion.hosts in ${configName}, e.g. "hosts": ["omp"].`;

function detectChecks(root) {
  const checks = new Map();
  let scripts = {};
  const packageContent = read(root, 'package.json');
  if (packageContent) {
    scripts = parseJson(packageContent, 'package.json').scripts ?? {};
    for (const name of ['typecheck', 'type-check', 'lint', 'test', 'check', 'build']) {
      if (typeof scripts[name] === 'string') checks.set(name, { key: `npm:${name}`, command: `npm run ${name}` });
    }
  }

  let makeContent = '';
  const makefile = ['Makefile', 'makefile'].find((name) => existsSync(join(root, name)));
  if (makefile) {
    makeContent = readFileSync(join(root, makefile), 'utf8');
    for (const target of ['check', 'lint', 'test', 'typecheck', 'build']) {
      if (new RegExp(`^${target}:`, 'm').test(makeContent)) checks.set(target, { key: `make:${target}`, command: `make ${target}` });
    }
  }

  // Only collapse demonstrable, literal aggregator dependencies. An opaque
  // script called "check" is not evidence that tests or lint are included.
  const covered = new Set();
  const aggregate = checks.get('check');
  if (aggregate?.key === 'make:check') {
    const dependencies = /^check:[ \t]*([^\r\n]*)/m.exec(makeContent)?.[1]?.trim() ?? '';
    if (/^[\w .-]*$/.test(dependencies)) {
      for (const name of dependencies.split(/\s+/).filter(Boolean)) covered.add(`make:${name}`);
    }
  } else if (aggregate?.key === 'npm:check') {
    const commands = scripts.check.split('&&').map(command => command.trim());
    const names = commands.map(command => /^npm (?:run ([\w:-]+)|(test|build|lint))$/.exec(command));
    if (names.every(Boolean)) for (const match of names) covered.add(`npm:${match[1] ?? match[2]}`);
  }
  return [...checks.values()].filter(check => check === aggregate || !covered.has(check.key)).map(check => check.command);
}

function apply(root, operations) {
  return applyTransaction(root, operations);
}

export function installProject(target, { dryRun = false, ompMode } = {}) {
  if (dryRun) return installUnlocked(target, { dryRun, ompMode });
  return withInstallerLock(target, () => installUnlocked(target, { dryRun, ompMode }));
}
function installUnlocked(target, { dryRun = false, ompMode } = {}) {
  let root = resolve(target);
  const result = { ok: true, action: 'init', dryRun, projectRoot: root, changes: [], conflicts: [], warnings: [] };

  try {
    root = project(target);
    result.projectRoot = root;
    const previous = loadManifest(root);
    const ompOnly = initMode(root, previous, ompMode);
    if (ompOnly) result.ompMode = 'project';
    const width = prettierWidth(root);
    let existingConfig = read(root, configName);
    let delegationMigration = null;
    let parsedConfig = null;
    if (existingConfig) {
      delegationMigration = migrateDelegationConfig({ path: resolve(root, configName), expectedHash: hash(existingConfig), write: false });
      if (!delegationMigration.ok) result.warnings.push(`Delegation migration refused: ${delegationMigration.reason}`);
      else {
        result.warnings.push(...delegationMigration.warnings.map(warning => `Delegation config: ${warning}`));
        if (delegationMigration.changed) existingConfig = Buffer.from(delegationMigration.content);
      }
      try {
        parsedConfig = parseJson(existingConfig, configName);
        result.config = validateConfig(parsedConfig);
      } catch (error) {
        result.config = { valid: false, ready: false, errors: [error.message], warnings: [] };
      }
      result.warnings.push(...result.config.errors, ...result.config.warnings);
      if (!result.config.ready) result.warnings.push('Existing config preserved; verification is unconfigured or invalid. Run doctor and correct it manually.');
    }
    const templates = new Map(walk(templatesRoot));
    const mode = ompOnly ? 'omp-project' : 'full';
    const desired = new Map(inventory([...templates.keys()])
      .filter(entry => entry.modes.includes(mode))
      .map(entry => [entry.path, templates.get(entry.source)]));

    if (!read(root, configName)) {
      desired.set(configName, json({
        schemaVersion: 1,
        verification: { commands: detectChecks(root) },
        review: { highRiskPaths: ['**/auth/**', '**/billing/**', '**/payments/**', '**/migrations/**'] },
        safety: {
          requireVerificationBeforePush: true,
          secrets: { enabled: true },
          pr: { enabled: true },
          completion: { enabled: true, hosts: [ompOnly ? 'omp' : 'claude'] },
        },
      }, width));
    }

    const next = ompOnly
      ? { schemaVersion: 2, owner: 'dfwsc-stack', version, mode: 'omp-project', files: {} }
      : { schemaVersion: 1, owner: 'dfwsc-stack', version, files: {} };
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
    if (delegationMigration?.ok && delegationMigration.changed) {
      operations.push({ path: configName, content: Buffer.from(delegationMigration.content) });
    }

    // Host hook files are merged, never owned: only our entries are added or updated.
    const merged = {};
    const hostErrors = [];
    for (const [host, { path }] of ompOnly ? [] : Object.entries(HOSTS)) {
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
    for (const path of ompOnly ? [] : [OPENCODE_OTHER_CONFIGS.jsonc, OPENCODE_OTHER_CONFIGS.dotted]) {
      const { content, symlink } = readHost(root, path);
      const text = symlink ? followSymlink(root, path) : content?.toString('utf8');
      if (!symlink && !content) continue;
      const outcome = path === OPENCODE_OTHER_CONFIGS.jsonc ? openCodeJsoncConflict(path) : checkOpenCodeConfig(text, path);
      if (!outcome.ok) { ocBlocked = true; ocConflict(path, outcome.reason); }
    }
    if (!ompOnly && !ocBlocked) {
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
    if (ompOnly) {
      if (parsedConfig?.safety?.completion?.enabled === true && completionOmits(parsedConfig, 'omp')) result.warnings.push(ompGateFix);
      result.warnings.push('Commit the installed files (other clones and linked worktrees only get them from Git), then launch `omp` from the repository root: started anywhere else it loads no gates and shows no warning.');
    } else {
      result.warnings.push(CODEX_TRUST_NOTICE);
      result.warnings.push('Commit opencode.json with the other installed files: linked worktrees only get it from Git. OpenCode Code Mode (execute) is disabled by design.');
    }

    const fileConflicts = result.conflicts.filter((conflict) => !conflict.host);
    result.ok = result.conflicts.length === 0;
    if (hostErrors.length) result.error = hostErrors.join(' ');
    const applyOperations = result.conflicts.length
      ? operations.filter(operation => operation.path !== configName)
      : operations;
    result.changes = applyOperations.map((operation) => ({
      path: operation.path,
      action: operation.content === null ? 'remove' : read(root, operation.path) ? 'update' : 'create',
    }));
    if (fileConflicts.length === 0 && !dryRun) result.warnings.push(...apply(root, applyOperations).warnings);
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
    const ompOnly = Boolean(manifest) && manifestMode(manifest) === 'omp-project';
    try {
      const recovery = recoveryStatus(root);
      const attention = recovery.records.filter(needsAttention);
      check('recovery records', attention.length === 0, attention.length ? 'Corrupt, foreign or legacy recovery records require manual inspection; see `dfwsc-stack status` for next actions.' : recovery.state === 'pending' ? 'Pending or temporary recovery data requires review before another install; see `dfwsc-stack status` for next actions.' : 'Recovery records are readable.');
    } catch {
      check('recovery records', false, 'Recovery records are unavailable or unsafe; no recovery action was attempted.');
    }
    const config = read(root, configName);
    const parsedConfig = config ? parseJson(config, configName) : null;
    const validation = validateConfig(parsedConfig);
    check(
      'verification config',
      validation.ready,
      [...validation.errors, ...validation.warnings, validation.ready ? configName : 'Verification is unconfigured or invalid.'].join('; '),
    );
    if (ompOnly && parsedConfig?.safety?.completion?.enabled === true) {
      const omitted = completionOmits(parsedConfig, 'omp');
      check('omp completion gate', !omitted, omitted ? ompGateFix : 'Completion runs on OMP.');
    }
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
    if (manifest && !ompOnly) {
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
      ? `${dead.join(', ')} still reference .dfwsc/hooks/dfwsc-hook.mjs, which is missing; delete those hook entries${ompOnly ? '' : ' or re-run init'}`
      : 'No host hook points at a missing script.');
    const activationHosts = ompOnly ? ['omp'] : ['claude', 'codex', 'opencode', 'omp'];
    result.activation = Object.fromEntries(activationHosts.map(host => [host, activationStatus(root, host)]));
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

export function verifyProject(target, { worktree = false } = {}) {
  let root = resolve(target);
  const result = {
    ok: true,
    action: 'verify',
    projectRoot: root,
    checks: [],
    stamp: null,
  };
  let stampPath;

  try {
    root = project(target);
    result.projectRoot = root;
    const mode = worktree ? 'worktree' : 'publication';
    stampPath = evidencePath(root, mode);
    // Invalidate before validation/execution, including exception and failed-command paths.
    if (existsSync(stampPath)) unlinkSync(stampPath);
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
    const validation = validateConfig(config);
    if (!validation.valid) throw new Error(validation.errors.join('; '));
    const commands = config.verification?.commands;
    if (!Array.isArray(commands)) {
      throw new Error(`Invalid verification commands in ${configName}.`);
    }
    if (commands.length === 0) {
      throw new Error(`No verification commands are configured in ${configName}.`);
    }

    const before = sourceIdentity(root, configContent, { mode });
    const initialStatus = git(root, ['status', '--porcelain', '--untracked-files=all']);
    if (initialStatus.status !== 0) throw new Error('Could not inspect the Git working tree.');
    if (!worktree && initialStatus.stdout.trim()) throw new Error('The working tree is not clean. Use verify-worktree for implementation checks.');
    for (const command of commands) {
      const check = runCheck(root, command);
      result.checks.push(check);
      if (!check.ok) {
        result.ok = false;
        break;
      }
    }

    if (!result.ok) {
      if (existsSync(stampPath)) unlinkSync(stampPath);
      return result;
    }

    const latestConfig = readFileSync(result.configSource ?? join(root, configName));
    const after = sourceIdentity(root, latestConfig, { mode });
    if (!isDeepStrictEqual(before, after)) throw new Error('Verification inputs changed during checks; no evidence was written.');
    const status = git(root, ['status', '--porcelain', '--untracked-files=all']);
    if (status.status !== 0) throw new Error('Could not inspect the Git working tree.');
    if (!worktree && status.stdout.trim()) {
      throw new Error('Verification passed, but the working tree is not clean. Commit the verified changes, then run verify again.');
    }

    const stamp = {
      // Baseline installed readers accept schema 1 and ignore additive fields.
      // Keep publication compatible; dirty receipts retain their separate schema.
      schemaVersion: worktree ? 2 : 1,
      mode,
      ...before,
      verifiedAt: new Date().toISOString(),
      commands,
      // Diagnostics remain in the command response, never in durable receipts.
      checks: result.checks.map(({ command, ok, status, signal, timedOut }) => ({ command, ok, status, signal, timedOut })),
    };
    atomicEvidence(stampPath, stamp);
    if (worktree) result.receipt = stampPath;
    else result.stamp = stampPath;
  } catch (error) {
    result.ok = false;
    result.error = error.message;
  }

  return result;
}

export function uninstallProject(target, { dryRun = false } = {}) {
  if (dryRun) return uninstallUnlocked(target, { dryRun });
  return withInstallerLock(target, () => uninstallUnlocked(target, { dryRun }));
}
function uninstallUnlocked(target, { dryRun = false } = {}) {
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

    const ompOnly = manifestMode(manifest) === 'omp-project';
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
    // An OMP-only install wrote no host file, so none is rewritten here.
    for (const [host, { path }] of ompOnly ? [] : Object.entries(HOSTS)) {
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
    const hostLeftovers = leftovers.length;
    const ompEntry = '.omp/extensions/dfwsc-safety.js';
    const retainedOmp = Object.hasOwn(manifest.files, ompEntry) && !operations.some(({ path }) => path === ompEntry) && read(root, ompEntry);
    if (retainedOmp) {
      leave(ompEntry, ['Move this file outside OMP extension discovery before retrying uninstall.']);
    }
    if (leftovers.length) {
      // A host file or active extension still needs the shared files: keep them (and the manifest, so uninstall can be re-run).
      for (let i = operations.length - 1; i >= 0; i -= 1) {
        if (operations[i].path.startsWith('.dfwsc/hooks/')) operations.splice(i, 1);
      }
      result.ok = false;
      result.leftovers = leftovers;
      if (retainedOmp) {
        const also = hostLeftovers ? ' Delete the listed hook entries too.' : '';
        result.error = `Uninstall incomplete: .dfwsc/hooks and the manifest were kept. Move ${ompEntry} outside OMP extension discovery to preserve your edits.${also} Then run uninstall again.`;
      } else {
        result.error = `Uninstall incomplete: ${hostLeftovers} hook entr${hostLeftovers === 1 ? 'y' : 'ies'} could not be removed, so .dfwsc/hooks was kept. Delete them (see leftovers), then run uninstall again.`;
      }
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
    }
    if (!leftovers.length) operations.push({ path: manifestName, content: null });
    result.changes = operations.map(({ path, content }) => ({ path, action: content === null ? 'remove' : 'update' }));
    if (!dryRun) {
      result.warnings.push(...apply(root, operations).warnings);
      for (const directory of emptyDirectories) {
        try { rmdirSync(directory); } catch { /* not empty: keep user content */ }
      }
    }
    result.warnings.push(`Preserved project-owned ${configName}.`);
    if (ompOnly) {
      let preserved = null;
      try { preserved = parseJson(read(root, configName), configName); } catch { /* no readable config: nothing to warn about */ }
      if (completionOmits(preserved, 'claude')) result.warnings.push(`${configName} is kept, and its safety.completion.hosts omits "claude": add it before a later full install, or the completion gate will not run on Claude Code.`);
    }
  } catch (error) {
    result.ok = false;
    result.error = error.message;
  }

  return result;
}
