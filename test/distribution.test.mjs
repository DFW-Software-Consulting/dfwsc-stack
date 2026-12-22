import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkDistribution } from '../scripts/check-distribution.mjs';
import { RELEASE_DOCUMENTS } from '../scripts/distribution-contract.mjs';
import { buildBundle, validateBundle } from '../scripts/release-bundle.mjs';
import { managedName } from '../scripts/recovery.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
function copyRoot(t) {
  const target = mkdtempSync(join(tmpdir(), 'dfwsc-distribution-'));
  cpSync(root, target, { recursive: true, filter: source => !source.includes('/.git/') });
  t.after(() => rmSync(target, { recursive: true, force: true }));
  return target;
}

test('managed-name policy accepts shipped skill paths and rejects template escapes', () => {
  assert.equal(managedName('.opencode/skills/dfwsc-review/SKILL.md'), true);
  assert.equal(managedName('.opencode/skills/not-a-dfwsc-file/SKILL.md'), false);
  assert.equal(managedName('../outside.txt'), false);
});

test('distribution checker reports missing or orphaned template and README files', t => {
  const target = copyRoot(t);
  rmSync(join(target, 'templates/.opencode/skills/dfwsc-review/SKILL.md'));
  assert.throws(() => checkDistribution(target), /Missing distribution files|Template file list/);
  const target2 = copyRoot(t);
  writeFileSync(join(target2, 'README.md'), '\n[missing](docs/not-shipped.md)\n', { flag: 'a' });
  assert.throws(() => checkDistribution(target2), /README links/);
});

test('release validation requires the authoritative required files and rejects local-only paths', () => {
  const bundle = buildBundle(root);
  const missing = structuredClone(bundle);
  delete missing.files['templates/.dfwsc/hooks/lib/core.mjs'];
  assert.throws(() => validateBundle(missing), /Release missing/);
  const local = structuredClone(bundle);
  local.files['test/local-secret.txt'] = local.files['README.md'];
  assert.throws(() => validateBundle(local), /Invalid release file/);
  assert.ok(validateBundle(bundle).has('templates/.opencode/plugins/dfwsc-safety/lib/core.mjs'));
});

test('release bundle omits root install.sh so validators on existing installs accept it', () => {
  const bundle = buildBundle(root);
  assert.equal(Object.hasOwn(bundle.files, 'install.sh'), false);
  assert.equal(validateBundle(bundle).has('install.sh'), false);
  const allowedRoot = new Set(['package.json', 'README.md']);
  for (const name of Object.keys(bundle.files)) {
    if (!/^(?:bin|scripts|templates)\//.test(name) && !RELEASE_DOCUMENTS.includes(name)) {
      assert.ok(allowedRoot.has(name), name);
    }
  }
});
