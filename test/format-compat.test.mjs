// Installed files must survive a project's commit-time formatters unchanged, or the manifest hashes drift and
// `doctor`/`init` report conflicts. The stack has no runtime dependencies, so these tests pin Prettier's
// layout as captured from Prettier 3.9 output. The last test runs real project tools when DFWSC_FORMAT_PROJECT
// names a project directory with prettier and markdownlint-cli2 installed; it is skipped otherwise.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { doctorProject, formatJson, installProject, uninstallProject } from '../scripts/install.mjs';

const repo = resolve(import.meta.dirname, '..');
const a = (n) => 'a'.repeat(n);

function fixture(files = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-fmt-')));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { lint: 'node -e ""', test: 'node -e ""' } }));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  return root;
}

const sample = {
  schemaVersion: 1,
  verification: { commands: ['npm run lint', 'npm run test'] },
  review: { highRiskPaths: ['**/auth/**', '**/billing/**', '**/payments/**', '**/migrations/**'] },
  edge: { fits: [a(63)], over: [a(64)], z: 1 },
  nested: [['a'], ['b']],
  objs: [{ a: 1 }],
  empty: { a: [], o: {} },
};
// Prettier --parser json output for `sample` (objects expanded, flat arrays inline when the line fits).
const prettierAt = (width) => [
  '{',
  '  "schemaVersion": 1,',
  '  "verification": {',
  '    "commands": ["npm run lint", "npm run test"]',
  '  },',
  '  "review": {',
  ...(width >= 90
    ? ['    "highRiskPaths": ["**/auth/**", "**/billing/**", "**/payments/**", "**/migrations/**"]']
    : ['    "highRiskPaths": [', '      "**/auth/**",', '      "**/billing/**",', '      "**/payments/**",', '      "**/migrations/**"', '    ]']),
  '  },',
  '  "edge": {',
  `    "fits": ["${a(63)}"],`,
  ...(width >= 81 ? [`    "over": ["${a(64)}"],`] : ['    "over": [', `      "${a(64)}"`, '    ],']),
  '    "z": 1',
  '  },',
  '  "nested": [["a"], ["b"]],',
  '  "objs": [',
  '    {',
  '      "a": 1',
  '    }',
  '  ],',
  '  "empty": {',
  '    "a": [],',
  '    "o": {}',
  '  }',
  '}',
  '',
].join('\n');

test('formatJson matches Prettier JSON layout at 80 and 120 columns, including the exact-width edge', () => {
  assert.equal(formatJson(sample), prettierAt(80));
  assert.equal(formatJson(sample, 80), prettierAt(80));
  assert.equal(formatJson(sample, 120), prettierAt(120));
  assert.deepEqual(JSON.parse(formatJson(sample, 120)), sample, 'layout only; content unchanged');
});

test('init lays out generated JSON with the project Prettier printWidth when it is plain JSON', () => {
  const inline = /"highRiskPaths": \["\*\*\/auth\/\*\*", /;
  const pkg = (prettier) => JSON.stringify({ prettier, scripts: { test: 'node -e ""' } });
  const cases = [
    [{}, 80],
    [{ '.prettierrc': '{ "printWidth": 120 }' }, 120],
    [{ '.prettierrc.json': '{ "printWidth": 120 }' }, 120],
    [{ '.prettierrc': 'printWidth: 120\n' }, 80], // YAML is not read: Prettier default
    [{ '.prettierrc': '{ "printWidth": 120 }', 'package.json': pkg({ printWidth: 80 }) }, 80], // package.json key wins, as in Prettier
    [{ 'package.json': pkg({ printWidth: 100 }) }, 100],
    [{ 'package.json': pkg('@org/prettier-config') }, 80], // shared config by name is not resolved
  ];
  for (const [files, width] of cases) {
    const root = fixture(files);
    try {
      assert.equal(installProject(root).ok, true);
      for (const name of ['.dfwsc/config.json', '.dfwsc/install-manifest.json']) {
        const text = readFileSync(join(root, name), 'utf8');
        assert.equal(text, formatJson(JSON.parse(text), width), `${name} ${JSON.stringify(files)}`);
      }
      assert.equal(inline.test(readFileSync(join(root, '.dfwsc/config.json'), 'utf8')), width >= 90, JSON.stringify(files));
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('a symlinked prettier config never fails init', () => {
  const root = fixture();
  try {
    writeFileSync(join(root, 'shared.json'), '{ "printWidth": 120 }');
    symlinkSync(join(root, 'shared.json'), join(root, '.prettierrc'));
    assert.equal(installProject(root).ok, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('after a hook-style reformat of every generated and merged JSON file, doctor passes and init changes nothing', () => {
  const root = fixture();
  try {
    assert.equal(installProject(root).ok, true);
    const names = ['.dfwsc/config.json', '.dfwsc/install-manifest.json', '.claude/settings.json', '.codex/hooks.json', 'opencode.json'];
    const layouts = [
      (value) => `${JSON.stringify(value, null, '\t')}\n`, // tab indented
      (value) => `${JSON.stringify(value, null, 4)}\n`, // 4 spaces, every array expanded
      (value) => formatJson(value, 120), // wider Prettier layout
    ];
    for (const layout of layouts) {
      for (const name of names) writeFileSync(join(root, name), layout(JSON.parse(readFileSync(join(root, name), 'utf8'))));
      const before = names.map((name) => readFileSync(join(root, name), 'utf8'));
      const doctor = doctorProject(root);
      assert.equal(doctor.ok, true, JSON.stringify(doctor.checks.filter(({ ok }) => !ok)));
      const again = installProject(root);
      assert.equal(again.ok, true);
      assert.deepEqual(again.conflicts, []);
      assert.deepEqual(again.changes, [], 'no file is rewritten back to the installer layout');
      assert.deepEqual(names.map((name) => readFileSync(join(root, name), 'utf8')), before);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the manifest is still rewritten when its content changes', () => {
  const root = fixture();
  try {
    assert.equal(installProject(root).ok, true);
    const path = join(root, '.dfwsc/install-manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    const current = manifest.version;
    writeFileSync(path, `${JSON.stringify({ ...manifest, version: '0.0.0-older' }, null, '\t')}\n`);
    const result = installProject(root);
    assert.equal(result.ok, true);
    assert.deepEqual(result.changes, [{ path: '.dfwsc/install-manifest.json', action: 'update' }]);
    assert.equal(readFileSync(path, 'utf8'), formatJson({ ...manifest, version: current }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Written in Prettier's default style (double quotes, semicolon). Projects with `semi: false` or `singleQuote`
// would restyle it; those styles are documented as unsupported rather than worked around.
test('the plugin entry is one plain re-export of plugin.mjs', async () => {
  const dir = join(repo, 'templates/.opencode/plugins/dfwsc-safety');
  const text = readFileSync(join(dir, 'index.js'), 'utf8');
  const code = text.split('\n').filter((line) => line && !line.startsWith('//'));
  assert.deepEqual(code, ['export { default, setup } from "./plugin.mjs";']);
  assert.doesNotMatch(text, /prettier-ignore|eslint-disable/);
  const entry = await import(pathToFileURL(join(dir, 'index.js')));
  const body = await import(pathToFileURL(join(dir, 'plugin.mjs')));
  assert.equal(entry.default, body.default);
  assert.equal(entry.setup, body.setup);
  assert.equal(entry.default.id, 'dfwsc.safety');
});

test('uninstall keeps plugin.mjs when a restyled index.js is preserved, so the kept entry still loads', async () => {
  const restyled = fixture({ 'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node -e ""' } }) });
  const clean = fixture();
  const dir = (root) => join(root, '.opencode/plugins/dfwsc-safety');
  try {
    assert.equal(installProject(restyled).ok, true);
    const entry = join(dir(restyled), 'index.js');
    // An unsupported formatter style (singleQuote, no semicolons) modifies the managed entry.
    writeFileSync(entry, readFileSync(entry, 'utf8').replaceAll('"', "'").replace(/;\n/g, '\n'));
    const result = uninstallProject(restyled);
    assert.equal(result.ok, true);
    assert.ok(result.warnings.includes('Preserved modified file: .opencode/plugins/dfwsc-safety/index.js'));
    assert.ok(result.warnings.includes('Kept .opencode/plugins/dfwsc-safety/plugin.mjs: the preserved .opencode/plugins/dfwsc-safety/index.js imports it.'));
    assert.equal(existsSync(join(dir(restyled), 'plugin.mjs')), true);
    assert.equal(existsSync(join(dir(restyled), 'lib/core.mjs')), false, 'the lib is still removed, as before');
    const kept = await import(pathToFileURL(entry));
    assert.equal(kept.default.id, 'dfwsc.safety');

    // Unmodified install: everything managed is removed, including plugin.mjs.
    assert.equal(installProject(clean).ok, true);
    const plain = uninstallProject(clean);
    assert.equal(plain.ok, true);
    // Empty directories are left behind, as before this change; no file remains.
    assert.deepEqual(readdirSync(dir(clean), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()), []);
    assert.equal(plain.warnings.some((warning) => warning.startsWith('Kept ')), false);
  } finally {
    rmSync(restyled, { recursive: true, force: true });
    rmSync(clean, { recursive: true, force: true });
  }
});

// Opt-in: DFWSC_FORMAT_PROJECT=<project with node_modules/.bin/prettier and markdownlint-cli2> npm test
const project = process.env.DFWSC_FORMAT_PROJECT;
const prettier = project && resolve(project, 'node_modules/.bin/prettier');
const tools = prettier && existsSync(prettier) && existsSync(join(project, 'node_modules/.bin/markdownlint-cli2'));
const ompExtension = '.omp/extensions/dfwsc-safety.js';

function ignoreOmpExtension(root) {
  appendFileSync(join(root, '.prettierignore'), `\n/${ompExtension}\n`);
}

test('the documented Prettier ignore rule preserves the managed OMP extension', {
  skip: prettier && existsSync(prettier) ? false : 'set DFWSC_FORMAT_PROJECT to a project with prettier installed',
}, () => {
  const root = fixture();
  try {
    ignoreOmpExtension(root);
    assert.equal(installProject(root).ok, true);
    const path = join(root, ompExtension);
    const before = readFileSync(path);
    const run = (flag) => spawnSync(prettier, [flag, ompExtension], { cwd: root, encoding: 'utf8' });
    const info = run('--file-info');
    assert.equal(info.status, 0, info.stdout + info.stderr);
    assert.equal(JSON.parse(info.stdout).ignored, true, 'Prettier did not apply .prettierignore');
    const result = run('--write');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(readFileSync(path).equals(before), 'Prettier rewrote the managed extension');
    assert.equal(doctorProject(root).ok, true);
    assert.deepEqual(installProject(root).changes, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('installed outputs pass the project prettier and markdownlint, and stay byte-identical after --fix/--write', {
  skip: tools ? false : 'set DFWSC_FORMAT_PROJECT to a project with prettier and markdownlint-cli2 installed',
}, () => {
  const root = fixture();
  try {
    for (const name of ['.prettierrc', '.prettierrc.json', '.prettierignore', '.markdownlint.json', '.markdownlint.jsonc']) {
      if (existsSync(join(project, name))) copyFileSync(join(project, name), join(root, name));
    }
    ignoreOmpExtension(root);
    assert.equal(installProject(root).ok, true);
    const manifest = JSON.parse(readFileSync(join(root, '.dfwsc/install-manifest.json'), 'utf8'));
    const installed = [...Object.keys(manifest.files), '.dfwsc/install-manifest.json', ...Object.keys(manifest.merged ?? {}), 'opencode.json'];
    const pick = (pattern) => [...new Set(installed.filter((name) => pattern.test(name)))].sort();
    const formatted = pick(/\.(js|json|md)$/);
    const markdown = pick(/\.md$/);
    symlinkSync(join(project, 'node_modules'), join(root, 'node_modules'));
    const run = (bin, args) => spawnSync(join(root, 'node_modules/.bin', bin), args, { cwd: root, encoding: 'utf8' });
    const check = run('prettier', ['--check', ...formatted]);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    const lint = run('markdownlint-cli2', markdown);
    assert.equal(lint.status, 0, lint.stdout + lint.stderr);
    const before = formatted.map((name) => readFileSync(join(root, name)));
    run('markdownlint-cli2', ['--fix', ...markdown]);
    assert.equal(run('prettier', ['--write', ...formatted]).status, 0);
    assert.deepEqual(formatted.map((name) => readFileSync(join(root, name))), before);
    assert.equal(doctorProject(root).ok, true);
    assert.deepEqual(installProject(root).changes, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
