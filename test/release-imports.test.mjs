import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { RELEASE_REQUIRED_FILES } from '../scripts/distribution-contract.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)(['"])(\.{1,2}\/[^'"]+)\1/gm;

test('every file reachable from bin/dfwsc-stack.mjs by relative import is a required release file', () => {
  const seen = new Set();
  const queue = ['bin/dfwsc-stack.mjs'];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(resolve(root, file), 'utf8');
    for (const match of source.matchAll(SPECIFIER)) {
      const target = relative(root, resolve(root, dirname(file), match[2]));
      assert.ok(existsSync(resolve(root, target)), `${file} imports missing ${target}`);
      queue.push(target);
    }
  }
  const missing = [...seen].filter(file => !RELEASE_REQUIRED_FILES.includes(file));
  assert.deepEqual(missing, []);
});
