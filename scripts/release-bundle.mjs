import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  RELEASE_DIRECTORIES,
  RELEASE_REQUIRED_FILES,
  RELEASE_ROOT_FILES,
  RELEASE_DOCUMENTS,
} from './distribution-contract.mjs';

export const RELEASE_REPOSITORY = 'DFW-Software-Consulting/dfwsc-stack';
export const RELEASE_ASSET = 'dfwsc-stack-bundle.json';
export const digest = content => createHash('sha256').update(content).digest('hex');

function addFile(root, files, name) {
  const path = join(root, name);
  const stat = lstatSync(path);
  if (!stat.isFile()) throw new Error(`Release path is not a regular file: ${name}`);
  const content = readFileSync(path);
  files[name] = { content: content.toString('base64'), sha256: digest(content) };
}

export function buildBundle(root) {
  const files = {};
  for (const name of RELEASE_DIRECTORIES) {
    const directory = join(root, name);
    const entries = (awaitableWalk(directory, name));
    for (const entry of entries) addFile(root, files, entry);
  }
  for (const name of [...RELEASE_ROOT_FILES, ...RELEASE_DOCUMENTS]) addFile(root, files, name);
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  return { schemaVersion: 1, repository: RELEASE_REPOSITORY, version, files };
}

function awaitableWalk(directory, prefix) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const name = `${prefix}/${entry.name}`;
    if (entry.isSymbolicLink()) throw new Error(`Release contains a symlink: ${name}`);
    if (entry.isDirectory()) return awaitableWalk(join(directory, entry.name), name);
    if (entry.isFile()) return [name];
    throw new Error(`Not a regular release file: ${name}`);
  }).sort();
}

function allowed(name) {
  if (typeof name !== 'string' || name.includes('\\')) return false;
  if (RELEASE_REQUIRED_FILES.includes(name)) return true;
  if (RELEASE_DOCUMENTS.includes(name)) return true;
  return RELEASE_DIRECTORIES.some(directory => name.startsWith(`${directory}/`))
    && name.split('/').every(part => part && part !== '.' && part !== '..' && !part.includes('\\'));
}

export function validateBundle(bundle) {
  if (bundle?.schemaVersion !== 1 || bundle.repository !== RELEASE_REPOSITORY
      || !/^\d+\.\d+\.\d+$/.test(bundle.version) || !bundle.files
      || typeof bundle.files !== 'object' || Array.isArray(bundle.files)) {
    throw new Error('Invalid release bundle metadata.');
  }
  const entries = Object.entries(bundle.files);
  if (!entries.length || entries.length > 5000) throw new Error('Invalid release file count.');
  const files = new Map();
  let size = 0;
  for (const [name, record] of entries) {
    if (!allowed(name) || typeof record?.content !== 'string'
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(record.content)) {
      throw new Error(`Invalid release file: ${name}`);
    }
    const content = Buffer.from(record.content, 'base64');
    size += content.length;
    if (size > 12 * 1024 * 1024 || digest(content) !== record.sha256) throw new Error(`Release hash/size mismatch: ${name}`);
    files.set(name, content);
  }
  for (const required of RELEASE_REQUIRED_FILES) {
    if (!files.has(required)) throw new Error(`Release missing ${required}`);
  }
  const pkg = JSON.parse(files.get('package.json'));
  if (pkg.name !== 'dfwsc-stack' || pkg.version !== bundle.version) throw new Error('Release package identity mismatch.');
  return files;
}
