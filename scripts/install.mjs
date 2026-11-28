import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const templatesRoot = resolve(sourceRoot, 'templates');
const manifestName = '.dfwsc/install-manifest.json';
const configName = '.dfwsc/config.json';
const { version } = JSON.parse(readFileSync(resolve(sourceRoot, 'package.json'), 'utf8'));

const hash = (content) => createHash('sha256').update(content).digest('hex');
const json = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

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
        safety: { requireVerificationBeforePush: true },
      }));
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

    const manifestContent = json(next);
    const currentManifest = read(root, manifestName);
    if (!currentManifest || !currentManifest.equals(manifestContent)) {
      operations.push({ path: manifestName, content: manifestContent });
    }

    result.changes = operations.map((operation) => ({
      path: operation.path,
      action: operation.content === null ? 'remove' : read(root, operation.path) ? 'update' : 'create',
    }));
    result.ok = result.conflicts.length === 0;
    if (result.ok && !dryRun) apply(root, operations);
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
    }
  } catch (error) {
    check('inspection', false, error.message);
  }

  return result;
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
    const configContent = read(root, configName);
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
    operations.push({ path: manifestName, content: null });
    result.changes = operations.map(({ path }) => ({ path, action: 'remove' }));
    if (!dryRun) apply(root, operations);
    result.warnings.push(`Preserved project-owned ${configName}.`);
  } catch (error) {
    result.ok = false;
    result.error = error.message;
  }

  return result;
}
