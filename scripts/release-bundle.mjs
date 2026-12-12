import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const RELEASE_REPOSITORY = 'DFW-Software-Consulting/dfwsc-stack';
export const RELEASE_ASSET = 'dfwsc-stack-bundle.json';
export const digest = content => createHash('sha256').update(content).digest('hex');

function allowed(name) {
  return /^(?:bin|scripts|templates|docs)\/[^\\]+$/.test(name)
    && name.split('/').every(part => part && part !== '.' && part !== '..')
    || ['package.json', 'README.md'].includes(name);
}

export function buildBundle(root) {
  const files = {};
  function visit(name) {
    const path = join(root, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error(`Release contains a symlink: ${name}`);
    if (stat.isDirectory()) {
      for (const child of readdirSync(path).sort()) visit(`${name}/${child}`);
    } else if (stat.isFile()) {
      const content = readFileSync(path);
      files[name] = { content: content.toString('base64'), sha256: digest(content) };
    } else throw new Error(`Not a regular release file: ${name}`);
  }
  for (const name of ['bin', 'scripts', 'templates', 'docs', 'package.json', 'README.md']) visit(name);
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  return { schemaVersion: 1, repository: RELEASE_REPOSITORY, version, files };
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
  for (const required of ['package.json', 'bin/dfwsc-stack.mjs', 'scripts/install.mjs', 'scripts/updates.mjs',
    'templates/.dfwsc/hooks/dfwsc-hook.mjs']) {
    if (!files.has(required)) throw new Error(`Release missing ${required}`);
  }
  const pkg = JSON.parse(files.get('package.json'));
  if (pkg.name !== 'dfwsc-stack' || pkg.version !== bundle.version) throw new Error('Release package identity mismatch.');
  return files;
}
