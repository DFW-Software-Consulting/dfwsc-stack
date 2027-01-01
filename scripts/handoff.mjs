import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { secretText } from '../templates/.dfwsc/hooks/lib/gates/secrets.mjs';
import { repositoryVariables } from './status.mjs';

// The only writer of .dfwsc/handoffs/ in the primary checkout. It writes nothing outside that folder
// (and creating it); the worktree gate keeps denying edit tools there.
const HEADINGS = ['Goal', 'Acceptance criteria', 'Non-goals', 'Decisions', 'Evidence', 'Next safe action'];
const SLUG = /^[a-z0-9-]{1,60}$/;
const ID = /^\d{8}-\d{6}-[a-z0-9-]{1,60}$/;
const DRAFT_LIMIT = 64 * 1024;
// scheme://user:password@host, including an empty user.
const URL_PASSWORD = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#@:]*:[^\s/?#]+@/i;

// The caller's repository-selecting git variables are ignored, so only the target picks the repository.
function git(directory, args) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
  for (const name of repositoryVariables) delete env[name];
  return spawnSync('git', args, { cwd: directory, env, encoding: 'utf8', timeout: 10_000, windowsHide: true });
}

// The checkout containing `directory`, or null when it is not inside a working tree (including bare repositories).
function checkout(directory) {
  const result = git(directory, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir']);
  if (result.status !== 0) return null;
  const [root, gitDir, commonDir] = result.stdout.split('\n').filter(Boolean).map((path) => realpathSync(path));
  return { root, gitDir, commonDir };
}

function locate(target) {
  const current = checkout(resolve(target));
  if (!current) throw new Error('Handoffs need a Git working tree; the target is not inside one (non-Git folders and bare repositories are not supported).');
  if (current.gitDir === current.commonDir) return { current, primary: current.root };
  const unverified = 'Cannot identify the primary checkout of this worktree; handoffs are not supported for this repository layout.';
  const listed = git(current.root, ['worktree', 'list', '--porcelain']);
  if (listed.status !== 0) throw new Error(unverified);
  const [first, ...attributes] = listed.stdout.split(/\r?\n\r?\n/)[0].split(/\r?\n/);
  if (!first.startsWith('worktree ') || attributes.includes('bare')) throw new Error(unverified);
  let candidate;
  try { candidate = checkout(realpathSync(first.slice('worktree '.length))); } catch { throw new Error(unverified); }
  if (!candidate || candidate.commonDir !== current.commonDir || candidate.gitDir !== candidate.commonDir) throw new Error(unverified);
  return { current, primary: candidate.root };
}

function statOrNull(path) {
  try { return lstatSync(path); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function regularFile(path, label) {
  const stat = statOrNull(path);
  if (stat?.isSymbolicLink()) throw new Error(`Refusing a symlink: ${label} ${path}`);
  if (stat && !stat.isFile()) throw new Error(`Not a regular file: ${label} ${path}`);
  return stat;
}

// The handoff folder, or null when it does not exist and `create` is off. Neither level may be a symlink.
function handoffFolder(primary, { create = false } = {}) {
  let path = primary;
  for (const part of ['.dfwsc', 'handoffs']) {
    path = join(path, part);
    if (create) {
      try { mkdirSync(path, { mode: part === 'handoffs' ? 0o700 : 0o777 }); } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    const stat = statOrNull(path);
    if (!stat) return null;
    if (stat.isSymbolicLink()) throw new Error(`Refusing a symlink: ${path}`);
    if (!stat.isDirectory()) throw new Error(`Not a directory: ${path}`);
  }
  return path;
}

// The file appears only when complete and never replaces one: linking fails when the name is taken.
// The temporary file is covered by the folder's ignore file and does not end in ".md", so it is never listed.
function writeNew(path, content) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
    linkSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

// Written in place, so that nothing exists in the folder before it is ignored. An empty file is what an
// interrupted first save leaves behind, and is filled in.
function ensureIgnored(folder) {
  const path = join(folder, '.gitignore');
  const stat = regularFile(path, 'ignore file');
  if (!stat || stat.size === 0) writeFileSync(path, '*\n', { mode: 0o600, flag: constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0) });
  else if (!/^\*\r?\n?$/.test(readFileSync(path, 'utf8'))) throw new Error(`${path} has other content; it must contain only "*".`);
}

// Reads at most `limit` bytes of a regular file that is not a symlink.
function readRegular(path, label, limit = Infinity) {
  if (!regularFile(path, label)) throw new Error(`No ${label} at ${path}`);
  const descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile()) throw new Error(`Not a regular file: ${label} ${path}`);
    if (stat.size > limit) throw new Error(`The ${label} is larger than ${limit / 1024} KiB.`);
    return readFileSync(descriptor, 'utf8');
  } finally {
    closeSync(descriptor);
  }
}

// Required headings with no text before the next required heading, or one of the same or a higher level.
function emptySections(text) {
  const lines = text.split(/\r?\n/).map((line) => {
    const heading = /^(#{1,6})[ \t]+(.*?)[ \t]*$/.exec(line);
    const required = heading && HEADINGS.find((name) => name.toLowerCase() === heading[2].toLowerCase());
    return { level: heading?.[1].length, required, text: line.trim() };
  });
  return HEADINGS.filter((name) => {
    const start = lines.findIndex((line) => line.required === name);
    for (const line of lines.slice(start + 1)) {
      if (line.required || line.level <= lines[start].level) break;
      if (!line.level && line.text) return false;
    }
    return true;
  });
}

function readDraft(from) {
  const text = readRegular(resolve(from), 'draft', DRAFT_LIMIT);
  const missing = HEADINGS.filter((heading) => !new RegExp(`^#{1,6}[ \\t]+${heading}[ \\t]*\\r?$`, 'im').test(text));
  if (missing.length) throw new Error(`The draft is missing headings: ${missing.join(', ')}.`);
  const empty = emptySections(text);
  if (empty.length) throw new Error(`The draft has empty sections: ${empty.join(', ')}. Write "None" where there is nothing to say.`);
  // The match itself is never echoed.
  const secret = secretText(text) ?? (URL_PASSWORD.test(text) ? 'a password in a URL' : null);
  if (secret) throw new Error(`The draft contains ${secret}; nothing was saved.`);
  return text;
}

function header(id, kind, time, current) {
  const branch = git(current.root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const head = git(current.root, ['rev-parse', '--verify', '-q', 'HEAD']);
  const status = git(current.root, ['status', '--porcelain', '--untracked-files=normal']);
  if (status.status !== 0) throw new Error('Git state could not be inspected.');
  return [
    `# Handoff ${id}`, '',
    `- Kind: ${kind}`,
    `- Saved: ${time}`,
    `- Worktree: ${current.root}`,
    `- Branch: ${branch.status === 0 ? branch.stdout.trim() : 'detached HEAD'}`,
    `- HEAD: ${head.status === 0 ? head.stdout.trim() : 'no commits yet'}`,
    `- Working tree: ${status.stdout.trim() ? 'dirty' : 'clean'}`, '', '',
  ].join('\n');
}

const report = (action, fields) => ({ ok: true, command: 'handoff', action, schemaVersion: 1, ...fields });

export function saveHandoff(target, { kind, name, from }) {
  if (!['plan', 'pause'].includes(kind)) throw new Error('--kind must be plan or pause.');
  if (!SLUG.test(name ?? '')) throw new Error('--name must be 1 to 60 characters of a-z, 0-9 and "-".');
  if (!from) throw new Error('--from requires a draft file.');
  const { current, primary } = locate(target);
  const draft = readDraft(from);
  const time = new Date().toISOString();
  const id = `${time.slice(0, 10).replaceAll('-', '')}-${time.slice(11, 19).replaceAll(':', '')}-${name}`;
  // Read the tree state before the folder exists, so the command's own files are not counted.
  const content = header(id, kind, time, current) + draft;

  const folder = handoffFolder(primary, { create: true });
  chmodSync(folder, 0o700);
  ensureIgnored(folder);
  const path = join(folder, `${id}.md`);
  if (git(primary, ['check-ignore', '-q', '--', `.dfwsc/handoffs/${id}.md`]).status !== 0) throw new Error(`Git does not ignore ${path}; nothing was saved.`);
  const exists = `A handoff already exists at ${path}; nothing was overwritten.`;
  if (regularFile(path, 'handoff')) throw new Error(exists);
  try { writeNew(path, content); } catch (error) {
    throw error.code === 'EEXIST' ? new Error(exists) : error;
  }
  return report('save', { id, path, pasteLine: `Use dfwsc-resume to load handoff ${id} (dfwsc-stack handoff load --name ${id}).` });
}

export function listHandoffs(target) {
  const folder = handoffFolder(locate(target).primary);
  const handoffs = (folder ? readdirSync(folder, { withFileTypes: true }) : [])
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md') && ID.test(entry.name.slice(0, -3)))
    .map((entry) => entry.name.slice(0, -3))
    .sort()
    .map((id) => {
      const path = join(folder, `${id}.md`);
      const content = readRegular(path, 'handoff');
      const field = (label) => new RegExp(`^- ${label}: (.*)$`, 'm').exec(content)?.[1] ?? null;
      return { id, path, kind: field('Kind'), savedAt: field('Saved'), branch: field('Branch') };
    });
  return report('list', { handoffs });
}

export function loadHandoff(target, { name }) {
  if (!ID.test(name ?? '')) throw new Error('--name must be a handoff ID from "handoff list", not a path.');
  const folder = handoffFolder(locate(target).primary);
  const path = folder && join(folder, `${name}.md`);
  if (!path || !statOrNull(path)) throw new Error(`No handoff named ${name}.`);
  return report('load', { id: name, path, content: readRegular(path, 'handoff') });
}
