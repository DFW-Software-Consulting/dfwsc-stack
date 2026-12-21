import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, relative, sep } from 'node:path';
import { reverseHostFile } from './host-config.mjs';
import { isManagedTemplatePath } from './distribution-contract.mjs';
import { worktreeIdentity } from '../templates/.dfwsc/hooks/lib/git.mjs';

const hash = bytes => bytes === null ? null : createHash('sha256').update(bytes).digest('hex');
export const managedName = isManagedTemplatePath;
const terminalStates = new Set(['completed', 'rolled-back']);
const journalName = /^[a-f0-9-]{36}\.json$/;
// Journals are written as <operation>.json.<random-uuid>.tmp; retain the older
// <operation>.<random-id>.tmp shape for interrupted upgrades.
const tempJournalName = /^[a-f0-9-]{36}(?:\.json)?\.[a-f0-9-]{8,}(?:-[a-f0-9-]{4,})?\.tmp$/;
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
function identityFor(root) {
  return worktreeIdentity(root);
}
function sameIdentity(expected, actual) {
  if (!expected || !actual) return expected === actual;
  return ['root', 'gitDir', 'commonDir'].every(key => expected[key] === actual[key]);
}
function readOnlyDirectory(path) {
  if (!existsSync(path)) return false;
  let current = path;
  while (true) {
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Unsafe recovery directory.');
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return true;
}
function ownerState(directory) {
  const lock = join(directory, 'lock');
  let stat;
  try { stat = lstatSync(lock); } catch (error) { if (error.code === 'ENOENT') return { state: 'absent' }; throw error; }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return { state: 'unknown', detail: 'unsafe lock' };
  try {
    const owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'));
    if (!Number.isInteger(owner.pid) || owner.pid <= 0) return { state: 'unknown', detail: 'invalid owner' };
    try { process.kill(owner.pid, 0); return { state: 'alive', stale: false }; }
    catch (error) { return error.code === 'ESRCH' ? { state: 'dead', stale: true } : { state: 'unknown', stale: false }; }
  } catch { return { state: 'unknown', detail: 'unreadable owner' }; }
}
function safeRecord(value, id, root, currentIdentity) {
  if (!value || value.schemaVersion !== 1 || value.owner !== 'dfwsc-stack' || !Array.isArray(value.entries)) return { operation: id, state: 'corrupt', affectedPaths: [], intendedOutcome: 'unavailable', observedOutcome: 'unavailable', owner: 'unknown', nextAction: 'Do not replay; inspect the journal safely.' };
  const terminal = terminalStates.has(value.status);
  const foreign = () => ({ operation: id, state: 'foreign', terminal, affectedPaths: [], intendedOutcome: 'unavailable', observedOutcome: 'unavailable', owner: 'foreign-worktree', nextAction: terminal ? 'No action here; terminal record of another worktree.' : 'Inspect from the owning worktree; do not replay here.' });
  if (value.root !== root) return foreign();
  if (!value.identity && value.entries.some(entry => !managedName(entry?.path))) return { operation: id, state: 'corrupt', affectedPaths: [], intendedOutcome: 'unavailable', observedOutcome: 'unavailable', owner: 'unknown', nextAction: 'Do not replay; rollback refuses unmanaged paths. Inspect the journal safely.' };
  // Outside Git there is no worktree identity to record, so identity-less journals are the normal non-git shape.
  if (!value.identity && currentIdentity) return { operation: id, state: 'legacy', terminal, affectedPaths: value.entries.map(entry => entry.path), intendedOutcome: 'identity unavailable', observedOutcome: 'identity unavailable', owner: 'unknown', nextAction: terminal ? `No action; ${value.status} legacy record without worktree identity.` : 'Legacy record without worktree identity: do not replay. If it belongs to this checkout, review current hashes, then run rollback with this operation ID (managed paths only).' };
  if (value.identity && !sameIdentity(value.identity, currentIdentity)) return foreign();
  const paths = value.entries.map(entry => managedName(entry?.path) ? entry.path : '<redacted>');
  const state = terminalStates.has(value.status) ? value.status : value.status === 'pending' ? 'pending' : 'corrupt';
  return {
    operation: id, state, affectedPaths: paths,
    intendedOutcome: state === 'pending' ? 'Restore or complete managed files' : state === 'completed' ? 'Managed files installed' : 'Managed files restored',
    observedOutcome: value.entries.map(entry => entry?.state).every(item => item === 'written') ? 'all writes observed' : 'partial or interrupted',
    owner: 'dfwsc-stack',
    nextAction: state === 'pending' ? 'Review current hashes, then run rollback with this operation ID if safe.' : state === 'rolled-back' ? 'No action; rollback is terminal.' : state === 'completed' ? 'No action unless a later change requires rollback.' : 'Do not replay; inspect the journal safely.',
  };
}
/** Corrupt records, and foreign or legacy records that are not terminal, need a human. */
export const needsAttention = item => item.state === 'corrupt' || (['foreign', 'legacy'].includes(item.state) && !item.terminal);
export function recoveryStatus(target) {
  const root = realpathSync(target), directory = storage(root), currentIdentity = identityFor(root);
  try {
    if (!readOnlyDirectory(directory)) return { schemaVersion: 1, state: 'clear', lock: { state: 'absent' }, records: [] };
  } catch (error) {
    return { schemaVersion: 1, state: 'attention', lock: { state: 'unknown', detail: error.message }, records: [] };
  }
  const records = [];
  const lock = ownerState(directory);
  for (const name of readdirSync(directory).sort()) {
    if (name === 'lock' || name === '.gitignore') continue;
    const path = join(directory, name);
    if (tempJournalName.test(name)) {
      records.push({ operation: name, state: 'temporary', affectedPaths: [], intendedOutcome: 'unavailable', observedOutcome: 'unavailable', owner: 'unknown', nextAction: lock.state === 'alive' ? 'An installer is running; wait for it to exit, then re-check status.' : 'Interrupted journal write with no operation ID, so rollback cannot use it. Nothing is replayed or removed automatically; after confirming no installer is running, inspect or delete only this temp file manually.' });
      continue;
    }
    if (!journalName.test(name)) continue;
    try {
      if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) throw new Error('unsafe record');
      records.push(safeRecord(JSON.parse(readFileSync(path, 'utf8')), name.slice(0, -5), root, currentIdentity));
    } catch {
      records.push({ operation: name.slice(0, -5), state: 'corrupt', affectedPaths: [], intendedOutcome: 'unavailable', observedOutcome: 'unavailable', owner: 'unknown', nextAction: 'Do not replay; inspect or remove only through an explicit maintenance action.' });
    }
  }
  return { schemaVersion: 1, state: records.some(needsAttention) ? 'attention' : records.some(item => ['pending', 'temporary'].includes(item.state)) ? 'pending' : 'clear', lock, records: records.slice(-64) };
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
  try { writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, root, identity: identityFor(root), startedAt: new Date().toISOString() }), { mode: 0o600, flag: 'wx' }); }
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
    schemaVersion: 1, owner: 'dfwsc-stack', root, identity: identityFor(root), status: 'pending', startedAt: new Date().toISOString(),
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
    if (journal.schemaVersion !== 1 || journal.owner !== 'dfwsc-stack' || journal.root !== root || !Array.isArray(journal.entries))
      throw new Error('Invalid recovery ownership metadata.');
    // Legacy journals are safe only when their root and every managed path match this target.
    if (journal.identity && !sameIdentity(journal.identity, identityFor(root))) throw new Error('Invalid recovery ownership metadata.');
    if (!journal.identity && journal.entries.some(entry => !managedName(entry?.path))) throw new Error('Invalid legacy recovery paths.');
    if (journal.status === 'rolled-back') return { ok: true, action: 'rollback', operation: id, unchanged: true };
    rollback(root, journal, path);
    return { ok: true, action: 'rollback', operation: id };
  });
}
