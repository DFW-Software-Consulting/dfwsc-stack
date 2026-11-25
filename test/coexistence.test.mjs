// init refuses in a project another delivery gate already governs. The foreign gates' directory names
// live in scripts/foreign-gates.mjs only; this file imports them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { FOREIGN_GATE_DIRS } from '../scripts/foreign-gates.mjs';

const cli = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin/dfwsc.mjs');

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-coexist-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
  return root;
}
function init(root, ...extra) {
  const result = spawnSync(process.execPath, [cli, 'init', '--project', root, ...extra], { encoding: 'utf8' });
  let data = null; try { data = JSON.parse(result.stdout); } catch { /* not JSON */ }
  return { status: result.status, data, stdout: result.stdout, stderr: result.stderr };
}
const listing = (root, directory = root) => readdirSync(directory, { withFileTypes: true }).flatMap(item => {
  if (item.name === '.git') return [];
  const path = join(directory, item.name);
  return item.isDirectory() ? [`${relative(root, path)}/`, ...listing(root, path)] : [relative(root, path)];
}).sort();
const put = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };

// Every refusal: non-zero, names what was found, says two gates conflict, says uninstall, writes nothing.
function assertRefused(root, before, found, args = ['--hosts', 'codex,claude,cursor,opencode']) {
  const result = init(root, ...args);
  assert.notEqual(result.status, 0, result.stdout);
  assert.equal(result.data?.ok, false);
  assert.ok(result.data.error.includes(found), result.data.error);
  assert.match(result.data.error, /two delivery gates on one project conflict/i);
  assert.match(result.data.error, /uninstall the other/i);
  assert.deepEqual(listing(root), before, 'init wrote into a refused project');
}

test('the data module names two foreign gate directories', () => {
  assert.equal(FOREIGN_GATE_DIRS.length, 2);
  for (const dir of FOREIGN_GATE_DIRS) assert.match(dir, /^\.[a-z]+$/);
});

for (const dir of FOREIGN_GATE_DIRS) {
  test(`init refuses when ${dir}/config.json holds an installed gate`, t => {
    const root = project(t);
    put(root, `${dir}/config.json`, '{}\n');
    assertRefused(root, listing(root), `${dir}/config.json`);
  });

  test(`init refuses when ${dir}/engine exists`, t => {
    const root = project(t);
    put(root, `${dir}/engine/scripts/hook.mjs`, '// gate\n');
    assertRefused(root, listing(root), `${dir}/engine`, ['--hosts', 'codex']);
  });

  for (const [host, hookFile, hooks] of [
    ['claude', '.claude/settings.json', command => ({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } })],
    ['codex', '.codex/hooks.json', command => ({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } })],
    ['cursor', '.cursor/hooks.json', command => ({ version: 1, hooks: { stop: [{ command }] } })],
  ]) {
    test(`init refuses when ${hookFile} has a hook command pointing into ${dir}`, t => {
      const root = project(t);
      put(root, hookFile, JSON.stringify(hooks(`node ${dir}/engine/hook.mjs stop`)));
      assertRefused(root, listing(root), hookFile, ['--hosts', host]);
    });
  }

  test(`init refuses on a dry run too, and an empty ${dir} does not block`, t => {
    const refused = project(t);
    put(refused, `${dir}/config.json`, '{}\n');
    const dry = init(refused, '--hosts', 'codex', '--dry-run');
    assert.notEqual(dry.status, 0);
    assert.equal(dry.data.ok, false);

    const root = project(t);
    mkdirSync(join(root, dir));
    const result = init(root, '--hosts', 'codex');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(existsSync(join(root, '.dfwsc/engine')));
  });

  test(`a ${dir} directory with unrelated files, and an unrelated hook command, do not block`, t => {
    const root = project(t);
    put(root, `${dir}/notes.txt`, 'scratch\n');
    put(root, '.claude/settings.json', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node scripts/other-hook.mjs' }] }] } }));
    const result = init(root, '--hosts', 'claude');
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}

test('a normal init still works on every host and leaves doctor ok', t => {
  const root = project(t);
  const result = init(root, '--hosts', 'codex,claude,cursor,opencode');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.data.ok, true);
  assert.ok(existsSync(join(root, '.dfwsc/engine/scripts/install.mjs')));
  assert.equal(JSON.parse(readFileSync(join(root, '.dfwsc/install-manifest.json'), 'utf8')).owner !== undefined, true);
  const doctor = spawnSync(process.execPath, [cli, 'doctor', '--project', root], { encoding: 'utf8' });
  assert.equal(doctor.status, 0, doctor.stdout);
});
