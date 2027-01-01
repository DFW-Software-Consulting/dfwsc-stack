// Pins what plain `init` returns and writes, so another install mode cannot change the default one.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { formatJson, installProject } from '../scripts/install.mjs';

const templates = fileURLToPath(new URL('../templates/', import.meta.url));
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const sha = (content) => createHash('sha256').update(content).digest('hex');
const walk = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const path = join(directory, entry.name);
  return entry.isDirectory() ? walk(path) : [path];
});
const names = (directory) => walk(directory).map((path) => relative(directory, path).split(sep).join('/'));

const CONFIG = '.dfwsc/config.json';
const MANIFEST = '.dfwsc/install-manifest.json';
const HOST_FILES = ['.claude/settings.json', '.codex/hooks.json', 'opencode.json'];

// Managed files in installation order: templates as walked, then the three skill copies per skill file.
function managed() {
  const source = names(templates);
  const out = source.map((name) => [name, name]);
  for (const name of source) {
    const skill = name.match(/^\.opencode\/skills\/(.+)$/);
    if (skill) for (const host of ['.claude', '.agents', '.omp']) out.push([`${host}/skills/${skill[1]}`, name]);
  }
  return out;
}

test('default init: fresh and repeat runs keep their result, files and manifest', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-default-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { lint: 'node -e ""', test: 'node -e ""' } }));

  const warnings = [
    'Codex: open /hooks and trust the new DFWSC hooks (changed hooks are skipped until re-trusted).',
    'Commit opencode.json with the other installed files: linked worktrees only get it from Git. OpenCode Code Mode (execute) is disabled by design.',
    'Review .dfwsc/config.json and confirm every verification command is valid for this project.',
  ];
  const files = managed();
  const expectedPaths = [...files.map(([name]) => name), CONFIG, ...HOST_FILES, MANIFEST];
  const fresh = installProject(root);
  assert.deepEqual({ ...fresh, projectRoot: '<root>' }, {
    ok: true,
    action: 'init',
    dryRun: false,
    projectRoot: '<root>',
    changes: expectedPaths.map((path) => ({ path, action: 'create' })),
    conflicts: [],
    warnings,
  });
  assert.equal(fresh.projectRoot, root);
  assert.deepEqual(names(root).sort(), [...expectedPaths, 'package.json', '.dfwsc/recovery/.gitignore',
    ...names(join(root, '.dfwsc/recovery')).filter((name) => name.endsWith('.json')).map((name) => `.dfwsc/recovery/${name}`)].sort());

  const config = JSON.parse(readFileSync(join(root, CONFIG), 'utf8'));
  assert.deepEqual(config.safety.completion, { enabled: true, hosts: ['claude'] });
  const manifest = {
    schemaVersion: 1,
    owner: 'dfwsc-stack',
    version,
    files: Object.fromEntries([
      ...files.map(([name, source]) => [name, sha(readFileSync(join(templates, source)))]),
      [CONFIG, sha(readFileSync(join(root, CONFIG)))],
    ]),
    merged: {
      '.claude/settings.json': { createdFile: true, created: ['hooks', 'hooks.PreToolUse', 'hooks.Stop', 'hooks.SessionStart'] },
      '.codex/hooks.json': { createdFile: true, created: ['hooks', 'hooks.PreToolUse', 'hooks.Stop', 'hooks.SessionStart'] },
    },
    opencode: { createdFile: true, created: ['automations', 'tools', 'tools.execute'] },
  };
  const written = readFileSync(join(root, MANIFEST), 'utf8');
  assert.equal(written, formatJson(manifest));

  const repeat = installProject(root);
  assert.deepEqual({ ...repeat, projectRoot: '<root>' }, {
    ok: true,
    action: 'init',
    dryRun: false,
    projectRoot: '<root>',
    changes: [],
    conflicts: [],
    warnings,
    config: { valid: true, ready: true, errors: [], delegationErrors: [], warnings: [] },
  });
  assert.equal(readFileSync(join(root, MANIFEST), 'utf8'), written);
});
