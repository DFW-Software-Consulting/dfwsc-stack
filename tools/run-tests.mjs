// `npm test` entry: runs the same files `node --test` finds by default, minus legacy-opencode-kit/
// (a temporary copy of the old handwritten kit that must not run as part of this product's suite).
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const skip = new Set(['node_modules', '.git', 'legacy-opencode-kit']);
const script = /\.(?:c|m)?js$/;
const named = /(?:\.test|[-_]test)\.(?:c|m)?js$|^test[-.][^/]*$/;

const found = [];
(function walk(directory, inTest) {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) { if (!skip.has(entry.name)) walk(path, inTest || entry.name === 'test'); }
    else if (script.test(entry.name) && (inTest || named.test(entry.name))) found.push(path);
  }
})('', false);

const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...found], { cwd: root, stdio: 'inherit' });
process.exitCode = result.status ?? 1;
