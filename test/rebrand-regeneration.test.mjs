// The vendor branch must be pure script output: rebuilding it from the upstream pin gives the
// same paths and blobs, and rebranding the output again changes nothing.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { UPSTREAM } from '../tools/rebrand/map.mjs';
import { readTree } from '../tools/rebrand/rebrand.mjs';
import { resolveBranch } from '../tools/rebrand/refs.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'tools/rebrand/rebrand.mjs');
const git = (args, options = {}) => spawnSync('git', ['-C', root, ...args], { encoding: options.input === undefined && !options.binary ? 'utf8' : undefined, maxBuffer: 1 << 28, ...options });
const inRepo = git(['rev-parse', '--git-dir']).status === 0 && existsSync(join(root, 'tools/rebrand'));

const fetchScript = 'node tools/rebrand/fetch-refs.mjs';
const fetchPin = `git fetch --no-tags ${UPSTREAM.repo} refs/tags/${UPSTREAM.tag}:refs/tags/${UPSTREAM.tag}-upstream && git tag ${UPSTREAM.pinTag} ${UPSTREAM.pinSha}`;
const fetchVendor = `git fetch origin ${UPSTREAM.vendorBranch}:${UPSTREAM.vendorBranch}`;

function revision(name, command) {
  const result = git(['rev-parse', '--verify', '--quiet', `${name}^{commit}`]);
  assert.equal(result.status, 0, `${name} is missing in this git checkout. Run: ${fetchScript} (or: ${command})`);
  return result.stdout.trim();
}

// path -> { mode, sha } for a commit.
function listTree(commit) {
  const result = git(['ls-tree', '-r', '-z', commit]);
  assert.equal(result.status, 0, result.stderr);
  const entries = new Map();
  for (const line of result.stdout.split('\0').filter(Boolean)) {
    const [meta, path] = line.split('\t');
    const [mode, , sha] = meta.split(' ');
    entries.set(path, { mode, sha });
  }
  return entries;
}

function extract(commit, directory) {
  const entries = listTree(commit);
  const blobs = git(['cat-file', '--batch'], { input: [...entries.values()].map(e => e.sha).join('\n') + '\n', binary: true });
  assert.equal(blobs.status, 0);
  const buffer = blobs.stdout;
  let offset = 0;
  const contents = new Map();
  while (offset < buffer.length) {
    const end = buffer.indexOf(10, offset);
    const [sha, type, size] = buffer.subarray(offset, end).toString().split(' ');
    assert.equal(type, 'blob');
    contents.set(sha, buffer.subarray(end + 1, end + 1 + Number(size)));
    offset = end + 1 + Number(size) + 1;
  }
  for (const [path, { mode, sha }] of entries) {
    const target = join(directory, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents.get(sha));
    chmodSync(target, mode === '100755' ? 0o755 : 0o644);
  }
  return entries;
}

const blobSha = data => createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');

function run(source, out) {
  const result = spawnSync(process.execPath, [cli, source, out], { encoding: 'utf8' });
  assert.equal(result.status, 0, `rebrand exited ${result.status}: ${result.stdout}${result.stderr}`);
}

function sameTree(actual, expected, label) {
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort(), `${label}: path lists differ`);
  for (const [path, file] of actual) {
    assert.equal(blobSha(file.data), expected.get(path).sha, `${label}: blob differs at ${path}`);
    assert.equal(file.exec ? '100755' : '100644', expected.get(path).mode, `${label}: mode differs at ${path}`);
  }
}

test('vendor branch is byte-for-byte the rebrand of the upstream pin, and rebranding it again changes nothing', { skip: inRepo ? false : 'not a git checkout (packed tarball)' }, t => {
  const pin = revision(UPSTREAM.pinTag, fetchPin);
  assert.equal(pin, UPSTREAM.pinSha, `${UPSTREAM.pinTag} must point at ${UPSTREAM.pinSha}`);
  // A fresh clone has only origin/<vendor branch>; use it when the local branch is absent.
  const found = resolveBranch(root, UPSTREAM.vendorBranch);
  assert.ok(found, `${UPSTREAM.vendorBranch} is missing in this git checkout (neither the local branch nor origin/${UPSTREAM.vendorBranch}). Run: ${fetchScript} (or: ${fetchVendor})`);
  const vendor = found.commit;
  const base = mkdtempSync(join(tmpdir(), 'dfwsc-regen-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  extract(pin, join(base, 'src'));
  run(join(base, 'src'), join(base, 'out'));
  const vendorTree = listTree(vendor);
  sameTree(readTree(join(base, 'out')), vendorTree, 'rebuild from pin vs vendor branch');
  run(join(base, 'out'), join(base, 'again'));
  sameTree(readTree(join(base, 'again')), vendorTree, 'rebrand of the rebranded output');
  assert.equal(git(['rev-list', '--count', vendor]).stdout.trim(), '1', 'vendor branch must be a single commit');
  assert.equal(git(['rev-list', '--parents', '-n', '1', vendor]).stdout.trim(), vendor, 'vendor commit must have no parent');
  assert.equal(statSync(join(base, 'out')).isDirectory(), true);
  assert.equal(readFileSync(join(base, 'out/LICENSE')).equals(readFileSync(join(base, 'src/LICENSE'))), true, 'LICENSE must stay byte-identical to the pin');
});

// ---- resolving the vendor branch in a fresh clone ----
function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), 'dfwsc-refs-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const run = (cwd, ...args) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const origin = join(base, 'origin');
  mkdirSync(origin);
  run(origin, 'init', '-q', '-b', 'main');
  run(origin, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one');
  run(origin, 'branch', UPSTREAM.vendorBranch);
  return { base, origin, run };
}

test('resolveBranch finds the local branch', t => {
  const { origin, run } = sandbox(t);
  const found = resolveBranch(origin, UPSTREAM.vendorBranch);
  assert.equal(found.ref, UPSTREAM.vendorBranch);
  assert.equal(found.commit, run(origin, 'rev-parse', UPSTREAM.vendorBranch));
});

test('resolveBranch falls back to the remote-tracking ref, as after git clone', t => {
  const { base, origin, run } = sandbox(t);
  const clone = join(base, 'clone');
  run(base, 'clone', '-q', origin, clone);
  assert.equal(spawnSync('git', ['-C', clone, 'rev-parse', '--verify', '--quiet', UPSTREAM.vendorBranch]).status, 1, 'a clone has no local vendor branch');
  const found = resolveBranch(clone, UPSTREAM.vendorBranch);
  assert.equal(found.ref, `origin/${UPSTREAM.vendorBranch}`);
  assert.equal(found.commit, run(origin, 'rev-parse', UPSTREAM.vendorBranch));
});

test('resolveBranch returns null when neither ref exists', t => {
  const { base, origin, run } = sandbox(t);
  run(origin, 'branch', '-D', UPSTREAM.vendorBranch);
  const clone = join(base, 'clone');
  run(base, 'clone', '-q', origin, clone);
  assert.equal(resolveBranch(clone, UPSTREAM.vendorBranch), null);
});

// ---- fetch-refs.mjs: a CI-style shallow clone without the pin tag and vendor branch ----
test('fetch-refs adds the pin tag and vendor branch to a shallow, tagless clone, and a second run changes nothing', t => {
  const { base, origin, run } = sandbox(t);
  const pinSha = run(origin, 'rev-parse', 'HEAD');
  run(origin, 'tag', UPSTREAM.pinTag);
  const clone = join(base, 'clone');
  run(base, 'init', '-q', clone);
  run(clone, 'remote', 'add', 'origin', origin);
  run(clone, 'fetch', '-q', '--no-tags', '--depth=1', 'origin', 'main');
  assert.equal(spawnSync('git', ['-C', clone, 'rev-parse', '--verify', '--quiet', `refs/tags/${UPSTREAM.pinTag}`]).status, 1, 'the clone starts without the tag');
  assert.equal(resolveBranch(clone, UPSTREAM.vendorBranch), null, 'the clone starts without the branch');
  const script = join(root, 'tools/rebrand/fetch-refs.mjs');
  const first = spawnSync(process.execPath, [script, clone], { encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(run(clone, 'rev-parse', `refs/tags/${UPSTREAM.pinTag}^{commit}`), pinSha);
  const found = resolveBranch(clone, UPSTREAM.vendorBranch);
  assert.equal(found.ref, `origin/${UPSTREAM.vendorBranch}`);
  assert.equal(found.commit, run(origin, 'rev-parse', UPSTREAM.vendorBranch));
  const second = spawnSync(process.execPath, [script, clone], { encoding: 'utf8' });
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /already present/);
});

test('fetch-refs exits non-zero with a clear message when origin lacks a ref', t => {
  const { base, origin, run } = sandbox(t);
  const clone = join(base, 'clone');
  run(base, 'init', '-q', clone);
  run(clone, 'remote', 'add', 'origin', origin);
  const result = spawnSync(process.execPath, [join(root, 'tools/rebrand/fetch-refs.mjs'), clone], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, new RegExp(`could not fetch tag ${UPSTREAM.pinTag}`));
});
