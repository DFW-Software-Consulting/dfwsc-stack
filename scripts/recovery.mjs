import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, relative, sep } from 'node:path';
import { reverseHostFile } from './host-config.mjs';

const hash = bytes => bytes === null ? null : createHash('sha256').update(bytes).digest('hex');
export function managedName(name) {
  return typeof name === 'string' && !name.includes('\\') && !name.split('/').some(p => !p || p === '.' || p === '..')
    && /^(?:\.dfwsc\/(?:hooks\/.+|config\.json|install-manifest\.json|THIRD-PARTY-NOTICES\.md)|\.(?:opencode|claude|agents)\/skills\/dfwsc(?:-[a-z-]+)?\/.+|\.opencode\/(?:plugins\/dfwsc-safety\/.+|commands\/dfwsc\.md|agents\/dfwsc-reviewer\.md)|\.claude\/(?:agents\/dfwsc-reviewer\.md|settings\.json)|\.codex\/(?:agents\/dfwsc-reviewer\.toml|hooks\.json)|opencode\.json)$/.test(name);
}
export function guardedPath(root, name) {
  if (!managedName(name)) throw new Error(`Unsafe or unowned managed path: ${name}`);
  const path = resolve(root, name), rel = relative(root, path);
  if (rel.startsWith(`..${sep}`) || rel === '..') throw new Error('Path escapes project.');
  let part = root;
  for (const segment of rel.split(sep)) {
    part = join(part, segment);
    try { if (lstatSync(part).isSymbolicLink()) throw new Error(`Refusing symlink: ${name}`); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return path;
}
function storage(root) {
  const r = spawnSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: root, encoding: 'utf8', timeout: 10000 });
  return r.status === 0 ? join(r.stdout.trim(), 'dfwsc-installer') : join(root, '.dfwsc/recovery');
}
function privateDirectory(path) {
  // No symlinked recovery ancestors, including dangling symlinks.
  const parent = dirname(path);
  if (parent !== path) {
    if (!existsSync(parent)) privateDirectory(parent);
    else if (lstatSync(parent).isSymbolicLink()) throw new Error('Symlinked recovery directory.');
  }
  try {
    if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isDirectory()) throw new Error('Unsafe recovery directory.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    mkdirSync(path, { mode: 0o700 });
  }
}
export function acquireInstallerLock(target) {
  const root = realpathSync(target), directory = storage(root);
  privateDirectory(directory);
  if (!existsSync(join(directory, '.gitignore'))) writeFileSync(join(directory, '.gitignore'), '*\n', { mode: 0o600, flag: 'wx' });
  const lock = join(directory, 'lock');
  try { mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Installer locked: ${lock}. Inspect its owner; never remove a live/unknown lock based on age.`);
    throw error;
  }
  try { writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, root, startedAt: new Date().toISOString() }), { mode: 0o600, flag: 'wx' }); }
  catch (error) { rmdirSync(lock); throw error; }
  return { root, directory, release() { unlinkSync(join(lock, 'owner.json')); rmdirSync(lock); } };
}
export function withInstallerLock(target, action) {
  let lock;
  try {
    lock = acquireInstallerLock(target);
    return action(lock);
  } catch (error) { return { ok: false, error: error.message, projectRoot: resolve(target) }; }
  finally { if (lock) lock.release(); }
}
function persist(path, value) {
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(temp, path);
}
const read = path => existsSync(path) ? readFileSync(path) : null;
function write(path, bytes, mode) {
  if (bytes === null) { if (existsSync(path)) unlinkSync(path); return; }
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, bytes, { mode: mode ?? 0o644, flag: 'wx' });
  if (mode !== undefined) chmodSync(temp, mode);
  renameSync(temp, path);
}
const shared = name => ['.claude/settings.json', '.codex/hooks.json', 'opencode.json'].includes(name);
function restoreBytes(entry, current, before, after) {
  if (hash(current) === entry.beforeHash) return current; // mutation never happened / already restored
  if (hash(current) === entry.afterHash) return before;
  if (!shared(entry.path) || !current || !before || !after) throw new Error(`Rollback conflict: ${entry.path}; later user bytes preserved.`);
  return Buffer.from(reverseHostFile(before.toString('utf8'), after.toString('utf8'), current.toString('utf8')));
}
function rollback(root, journal, path) {
  if (journal.schemaVersion !== 1 || journal.owner !== 'dfwsc-stack' || journal.root !== root || !Array.isArray(journal.entries)) throw new Error('Invalid recovery ownership metadata.');
  const entries = journal.entries.map(entry => {
    const name = guardedPath(root, entry.path);
    if (!['pending', 'written'].includes(entry.state)) throw new Error('Invalid recovery entry state.');
    const decode = value => value === null ? null : Buffer.from(value, 'base64');
    const before = decode(entry.before), after = decode(entry.after);
    if (hash(before) !== entry.beforeHash || hash(after) !== entry.afterHash) throw new Error('Invalid recovery backup hash.');
    for (const mode of [entry.mode, entry.afterMode]) {
      if (mode !== undefined && (!Number.isInteger(mode) || mode < 0 || mode > 0o777)) throw new Error('Unsafe recovery mode.');
    }
    const current = read(name);
    const currentMode = current === null ? undefined : lstatSync(name).mode & 0o777;
    const expectedMode = hash(current) === entry.beforeHash ? entry.mode : entry.afterMode;
    if (current !== null && expectedMode !== undefined && currentMode !== expectedMode) throw new Error(`Rollback mode conflict: ${entry.path}; later permissions preserved.`);
    return { name, entry, currentHash: hash(current), bytes: entry.rollbackHash !== undefined && hash(current) === entry.rollbackHash ? current : restoreBytes(entry, current, before, after) };
  });
  // Prevalidate every conflict before any restoration; reverse manifest/host ordering.
  for (const { name, entry, bytes, currentHash } of entries.reverse()) {
    if (hash(read(name)) !== currentHash) throw new Error(`Concurrent rollback edit: ${entry.path}`);
    entry.rollbackHash = hash(bytes);
    persist(path, journal); // persisted intent makes interrupted restoration repeatable
    write(name, bytes, entry.mode);
  }
  journal.status = 'rolled-back'; journal.finishedAt = new Date().toISOString(); persist(path, journal);
}
export function applyTransaction(root, operations, { failAfter, removeJournal = unlinkSync, writeEntry = write } = {}) {
  if (!operations.length) return { warnings: [] };
  const directory = storage(root);
  privateDirectory(directory);
  const path = join(directory, `${randomUUID()}.json`);
  const journal = {
    schemaVersion: 1, owner: 'dfwsc-stack', root, status: 'pending', startedAt: new Date().toISOString(),
    entries: operations.map(operation => {
      const name = guardedPath(root, operation.path), before = read(name), after = operation.content;
      const mode = before === null ? undefined : lstatSync(name).mode & 0o777;
      return { path: operation.path, before: before?.toString('base64') ?? null, after: after?.toString('base64') ?? null,
        beforeHash: hash(before), afterHash: hash(after), mode, state: 'pending' };
    }),
  };
  persist(path, journal); // backups and intended output durable before any source mutation
  try {
    for (let i = 0; i < operations.length; i++) {
      if (i === failAfter) throw new Error('Injected write failure.');
      const operation = operations[i], entry = journal.entries[i], name = guardedPath(root, operation.path);
      if (hash(read(name)) !== entry.beforeHash) throw new Error(`Concurrent project edit: ${operation.path}`);
      writeEntry(name, operation.content, entry.mode);
      // Record what this filesystem actually reports (not a POSIX umask guess).
      // An interruption before this observation relies on content hashes only.
      entry.afterMode = operation.content === null ? undefined : lstatSync(name).mode & 0o777;
      entry.state = 'written'; persist(path, journal);
    }
    journal.status = 'completed'; journal.finishedAt = new Date().toISOString(); persist(path, journal);
  } catch (error) {
    try { rollback(root, journal, path); }
    catch (recovery) { throw new Error(`${error.message} Recovery failed: ${recovery.message} Journal retained: ${path}`); }
    throw new Error(`${error.message} Rolled back; recovery journal: ${path}`);
  }
  // Retention is post-commit maintenance, not a reason to undo successful writes.
  try {
    // Retain ten terminal journals; pending journals are never pruned.
    const terminal = readdirSync(directory).filter(n => /^[a-f0-9-]+\.json$/.test(n)).flatMap(n => {
      const p = join(directory, n);
      if (!lstatSync(p).isFile()) return [];
      try { return [{ path: p, value: JSON.parse(readFileSync(p, 'utf8')) }]; } catch { return []; }
    }).filter(j => j.value.owner === 'dfwsc-stack' && j.value.schemaVersion === 1 && j.value.root === root && ['completed', 'rolled-back'].includes(j.value.status)).sort((a, b) => (b.value.finishedAt ?? '').localeCompare(a.value.finishedAt ?? ''));
    for (const old of terminal.slice(10)) removeJournal(old.path);
  } catch (error) {
    return { warnings: [`Recovery retention cleanup failed: ${error.message}. Installation completed; remaining journals retained.`] };
  }
  return { warnings: [] };
}
export function rollbackProject(target, id) {
  return withInstallerLock(target, ({ root, directory }) => {
    if (!/^[a-f0-9-]{36}$/.test(id ?? '')) throw new Error('Supply the exact recovery operation UUID.');
    const path = join(directory, `${id}.json`);
    if (lstatSync(path).isSymbolicLink()) throw new Error('Symlinked recovery journal.');
    const journal = JSON.parse(readFileSync(path, 'utf8'));
    if (!['pending', 'completed', 'rolled-back'].includes(journal.status)) throw new Error('Unknown recovery status.');
    if (journal.schemaVersion !== 1 || journal.owner !== 'dfwsc-stack' || journal.root !== root || !Array.isArray(journal.entries)) throw new Error('Invalid recovery ownership metadata.');
    if (journal.status === 'rolled-back') return { ok: true, action: 'rollback', operation: id, unchanged: true };
    rollback(root, journal, path);
    return { ok: true, action: 'rollback', operation: id };
  });
}
