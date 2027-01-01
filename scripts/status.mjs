import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadConfig } from '../templates/.dfwsc/hooks/lib/config.mjs';
import { receiptStatus, evidencePath } from '../templates/.dfwsc/hooks/lib/evidence.mjs';
import { verificationStatus } from '../templates/.dfwsc/hooks/lib/git.mjs';
import { recoveryStatus } from './recovery.mjs';
import { manifestMode } from './distribution-contract.mjs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const manifestName = '.dfwsc/install-manifest.json';

function git(directory, args) {
  return spawnSync('git', args, { cwd: directory, encoding: 'utf8', timeout: 10_000, windowsHide: true });
}

function ownedManifest(directory) {
  try {
    const manifest = JSON.parse(readFileSync(join(directory, manifestName), 'utf8').replace(/^﻿/, ''));
    return manifest?.owner === 'dfwsc-stack' ? manifest : null;
  } catch {
    return null;
  }
}

// The schemaVersion of a record file, or null when it is absent, unreadable or not a version this command knows.
function recordVersion(directory, mode, accepted) {
  try {
    const path = evidencePath(directory, mode);
    const version = JSON.parse(readFileSync(path, 'utf8')).schemaVersion;
    return accepted.includes(version) ? version : null;
  } catch {
    return null;
  }
}

const enabled = (policy) => policy?.enabled === true;

function safeStatus(target) {
  const directory = resolve(target);
  if (!existsSync(directory)) throw new Error(`Target does not exist: ${directory}`);
  const top = git(directory, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0) throw new Error(`Not a git repository: ${directory}`);
  const root = realpathSync(top.stdout.trim());
  const head = git(root, ['rev-parse', '--verify', 'HEAD']);
  if (head.status !== 0) throw new Error('The repository has no commits yet.');

  // Same lookup as the hooks: git top level, then the main worktree, then the project root.
  const config = loadConfig(root, root);
  if (config.malformed) throw new Error(`DFWSC configuration ${config.path} is malformed.`);
  const configPath = config.path ?? null;
  const safety = config.value.safety;

  const publication = verificationStatus(root, config.content);
  const worktree = receiptStatus(root, config.content, 'worktree');
  const recovery = recoveryStatus(root);
  // HEAD moving while the records were checked would pair them with the wrong commit.
  const after = git(root, ['rev-parse', '--verify', 'HEAD']);
  if (after.status !== 0 || after.stdout.trim() !== head.stdout.trim()) throw new Error('HEAD changed while the records were being checked; run status again.');
  const manifest = configPath ? ownedManifest(dirname(dirname(configPath))) : null;
  return {
    ok: true,
    command: 'status',
    schemaVersion: 1,
    stackVersion: version,
    target: root,
    head: head.stdout.trim(),
    installed: Boolean(manifest),
    ...(manifestMode(manifest) === 'omp-project' ? { ompMode: 'project' } : {}),
    configPath,
    gates: {
      verificationBeforePush: safety?.requireVerificationBeforePush === true,
      secrets: enabled(safety?.secrets),
      pr: enabled(safety?.pr),
      completion: {
        enabled: enabled(safety?.completion),
        hosts: Array.isArray(safety?.completion?.hosts) ? safety.completion.hosts : null,
      },
    },
    records: {
      publication: { valid: publication.ok, recordVersion: recordVersion(root, 'publication', [1, 2]), reason: publication.reason },
      worktree: { valid: worktree.ok, recordVersion: recordVersion(root, 'worktree', [2]), reason: worktree.reason },
    },
    recovery,
  };
}

// Variables that make git use a repository other than the one found from the working directory.
export const repositoryVariables = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX',
];

/**
 * Read-only report of the gate configuration and verification records. Runs no project checks and
 * writes nothing: git is told not to take optional locks, so `git status` does not refresh the index.
 * The caller's repository-selecting git variables are ignored for the call, so only `target` picks the repository.
 * Returns { ok: false, error } when the state cannot be determined.
 */
export function statusProject(target) {
  const saved = new Map([...repositoryVariables, 'GIT_OPTIONAL_LOCKS'].map((name) => [name, process.env[name]]));
  for (const name of repositoryVariables) delete process.env[name];
  process.env.GIT_OPTIONAL_LOCKS = '0';
  try {
    return safeStatus(target);
  } catch (error) {
    const message = String(error.message ?? error).replaceAll(resolve(target), '<target>');
    return { ok: false, command: 'status', schemaVersion: 1, stackVersion: version, error: message };
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}
