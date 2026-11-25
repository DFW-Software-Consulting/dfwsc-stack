import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, lstatSync, symlinkSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { uninstallProject } from '../scripts/install.mjs';

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(source, 'bin/dfwsc.mjs');

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'dfwsc-purge-'));
  const root = join(base, 'project with spaces'); mkdirSync(root);
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
  writeFileSync(join(root, 'README.md'), '# project\n');
  return { base, root };
}
// Every file and directory under root, as sorted relative paths (directories end in '/'). Symlinks are listed, never followed.
function listing(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap(item => {
    const name = `${prefix}${item.name}`;
    return item.isDirectory() ? [`${name}/`, ...listing(root, `${name}/`)] : [name];
  }).sort();
}
function dfwsc(root, args, extra = {}) {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', ...extra });
  let data = null; try { data = JSON.parse(r.stdout); } catch { /* not JSON */ }
  return { ...r, data };
}
const init = (root, hosts) => { const r = dfwsc(root, ['init', '--hosts', hosts, '--project', root]); assert.equal(r.status, 0, r.stdout + r.stderr); return r; };
const uninstall = (root, ...flags) => dfwsc(root, ['uninstall', ...flags, '--project', root]);
const manifestOf = root => JSON.parse(readFileSync(join(root, '.dfwsc/install-manifest.json'), 'utf8'));
// One prompt hook and one stop hook through the installed engine, so runtime state exists.
function drive(root, host, session = 'purge-session') {
  const prompt = host === 'cursor' ? 'beforeSubmitPrompt' : 'UserPromptSubmit';
  const stop = host === 'cursor' ? 'stop' : 'Stop';
  for (const event of [{ hook_event_name: prompt, prompt: 'build it' }, { hook_event_name: stop, last_assistant_message: 'Done.' }]) {
    const r = spawnSync(process.execPath, [join(root, '.dfwsc/engine/scripts/response-hook.mjs'), host, '--project', root], { input: JSON.stringify({ ...(host === 'cursor' ? { conversation_id: session } : { session_id: session }), cwd: root, ...event }), encoding: 'utf8', cwd: root });
    assert.equal(r.status, 0, r.stderr);
  }
  assert.ok(existsSync(join(root, '.dfwsc/runtime')) && readdirSync(join(root, '.dfwsc/runtime')).length > 0, 'hooks left runtime state');
}

for (const host of ['claude', 'codex', 'cursor', 'opencode']) {
  test(`uninstall --purge returns a ${host} project to its original file and directory listing`, t => {
    const { root } = fixture(t);
    const before = listing(root);
    init(root, host); drive(root, host);
    mkdirSync(join(root, '.dfwsc/queues/main'), { recursive: true }); writeFileSync(join(root, '.dfwsc/queues/main/queue.json'), '{}');
    const r = uninstall(root, '--purge');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.data.ok, true);
    assert.deepEqual(listing(root), before);
  });
}

test('a default uninstall still leaves runtime records and empty directories', t => {
  const { root } = fixture(t);
  init(root, 'claude'); drive(root, 'claude');
  const r = uninstall(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.data.purge, undefined);
  assert.ok(existsSync(join(root, '.dfwsc/runtime')));
  assert.ok(existsSync(join(root, '.dfwsc/.gitignore')));
  assert.ok(lstatSync(join(root, '.claude/skills')).isDirectory());
});

test('an edited config is kept with its reason, and .dfwsc stays only because of it', t => {
  const { root } = fixture(t);
  init(root, 'codex'); drive(root, 'codex');
  const config = JSON.parse(readFileSync(join(root, '.dfwsc/config.json'), 'utf8')); config.verification.commands = [{ id: 'unit', command: 'true' }];
  writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify(config, null, 2));
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(listing(root).filter(name => name.startsWith('.dfwsc')), ['.dfwsc/', '.dfwsc/config.json']);
  const kept = r.data.purge.kept.find(entry => entry.path === '.dfwsc/config.json');
  assert.match(kept.reason, /user-owned/);
  assert.match(kept.reason, /delete it yourself/i);
});

test('re-init cases: init twice, then a second host, then purge restores the original listing', t => {
  const { root } = fixture(t);
  const before = listing(root);
  init(root, 'claude'); init(root, 'claude'); init(root, 'cursor');
  assert.ok(manifestOf(root).createdDirs.includes('.claude/skills') && manifestOf(root).createdDirs.includes('.cursor/rules'));
  drive(root, 'claude');
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(listing(root), before);
});

test('a re-init does not rewrite the manifest when nothing changed', t => {
  const { root } = fixture(t);
  init(root, 'codex');
  const bytes = readFileSync(join(root, '.dfwsc/install-manifest.json'));
  init(root, 'codex');
  assert.ok(bytes.equals(readFileSync(join(root, '.dfwsc/install-manifest.json'))));
});

test('init --dry-run does not record createdDirs or write anything', t => {
  const { root } = fixture(t);
  const before = listing(root);
  const r = dfwsc(root, ['init', '--hosts', 'claude', '--dry-run', '--project', root]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(listing(root), before);
});

test('an empty directory the user already had survives a purge, and so does a non-empty one', t => {
  const { root } = fixture(t);
  mkdirSync(join(root, '.claude'));
  mkdirSync(join(root, '.agents/skills'), { recursive: true });
  const before = listing(root);
  init(root, 'claude,codex');
  assert.ok(!manifestOf(root).createdDirs.includes('.claude') && !manifestOf(root).createdDirs.includes('.agents/skills'));
  assert.equal(uninstall(root, '--purge').status, 0);
  assert.deepEqual(listing(root), before);
});

test('a directory the user filled after init survives with a reason', t => {
  const { root } = fixture(t);
  init(root, 'claude');
  writeFileSync(join(root, '.claude/skills/mine.md'), 'mine');
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(existsSync(join(root, '.claude/skills/mine.md')));
  assert.ok(r.data.purge.kept.some(entry => entry.path === '.claude/skills' && /not empty/.test(entry.reason)));
  assert.ok(!existsSync(join(root, '.dfwsc')));
});

test('a symlinked .dfwsc/runtime is refused with an error, nothing changes, and the target is untouched', t => {
  const { root, base } = fixture(t);
  init(root, 'claude');
  const target = join(base, 'elsewhere'); mkdirSync(target); writeFileSync(join(target, 'precious.txt'), 'keep');
  rmSync(join(root, '.dfwsc/runtime'), { recursive: true, force: true });
  symlinkSync(target, join(root, '.dfwsc/runtime'));
  const before = listing(root);
  const r = uninstall(root, '--purge');
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.data.ok, false);
  assert.match(r.data.error ?? '', /runtime/); assert.match(r.data.error ?? '', /symlink/i);
  assert.deepEqual(listing(root), before);
  assert.ok(existsSync(join(root, '.dfwsc/install-manifest.json')) && existsSync(join(root, '.dfwsc/engine/scripts/response-hook.mjs')));
  assert.ok(existsSync(join(target, 'precious.txt')));
  assert.ok(lstatSync(join(root, '.dfwsc/runtime')).isSymbolicLink());
});

test('a symlink inside the records is unlinked, never traversed', t => {
  const { root, base } = fixture(t);
  init(root, 'claude');
  const target = join(base, 'elsewhere'); mkdirSync(target); writeFileSync(join(target, 'precious.txt'), 'keep');
  mkdirSync(join(root, '.dfwsc/runs/r1'), { recursive: true });
  symlinkSync(target, join(root, '.dfwsc/runs/r1/link'));
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(existsSync(join(target, 'precious.txt')));
  assert.ok(!existsSync(join(root, '.dfwsc')));
});

// Rewritten for the corrected rule: a refused purge changes NOTHING (it used to fall through to the normal
// uninstall, which removed the engine and manifest and orphaned the records).
test('an active run refuses the purge and changes nothing; once it is ended the purge completes', t => {
  const { root } = fixture(t);
  const before = listing(root);
  init(root, 'claude');
  mkdirSync(join(root, '.dfwsc/runs/run-1'), { recursive: true });
  writeFileSync(join(root, '.dfwsc/runs/run-1/state.json'), JSON.stringify({ status: 'running' }));
  drive(root, 'claude');
  const installed = listing(root);
  const manifest = readFileSync(join(root, '.dfwsc/install-manifest.json'));
  const r = uninstall(root, '--purge');
  assert.notEqual(r.status, 0);
  assert.match(r.data.purge.refused, /run-1/); assert.match(r.data.purge.refused, /run stop --run run-1/); assert.match(r.data.purge.refused, /plain uninstall|uninstall without --purge/i);
  assert.deepEqual(listing(root), installed);
  assert.ok(manifest.equals(readFileSync(join(root, '.dfwsc/install-manifest.json'))));
  assert.ok(existsSync(join(root, '.dfwsc/engine/scripts/response-hook.mjs')));
  writeFileSync(join(root, '.dfwsc/runs/run-1/state.json'), JSON.stringify({ status: 'stopped' }));
  const done = uninstall(root, '--purge');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.deepEqual(listing(root), before);
});

test('an edited owned file does not block the purge: it is kept with a reason and everything else is purged', t => {
  const { root } = fixture(t);
  init(root, 'claude'); drive(root, 'claude');
  writeFileSync(join(root, '.claude/skills/dfwsc/SKILL.md'), 'edited by hand');
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.data.purge.refused, undefined);
  assert.equal(readFileSync(join(root, '.claude/skills/dfwsc/SKILL.md'), 'utf8'), 'edited by hand');
  assert.ok(r.data.purge.kept.some(entry => entry.path === '.claude/skills/dfwsc/SKILL.md' && /edited/.test(entry.reason)), JSON.stringify(r.data.purge.kept));
  assert.ok(r.data.purge.kept.some(entry => entry.path === '.claude/skills/dfwsc' && /not empty/.test(entry.reason)));
  assert.deepEqual(listing(root).filter(name => !name.startsWith('.git')), ['.claude/', '.claude/skills/', '.claude/skills/dfwsc/', '.claude/skills/dfwsc/SKILL.md', 'README.md']);
  assert.ok(!existsSync(join(root, '.dfwsc')) && !existsSync(join(root, 'scripts')));
});

test('a hard conflict refuses the purge exactly as plain uninstall does: nothing changes', t => {
  const { root } = fixture(t);
  init(root, 'claude'); drive(root, 'claude');
  const path = join(root, '.claude/settings.json'); const settings = JSON.parse(readFileSync(path, 'utf8'));
  settings.hooks.PreToolUse = [{ hooks: [{ type: 'command', command: 'node .dfwsc/engine/scripts/other.mjs' }] }];
  writeFileSync(path, JSON.stringify(settings, null, 2));
  const before = listing(root); const bytes = readFileSync(path);
  assert.notEqual(uninstall(root, '--purge').status, 0);
  assert.deepEqual(listing(root), before); assert.ok(bytes.equals(readFileSync(path)));
});

test('no manifest but files in .dfwsc/engine is an unknown state: refused, nothing changes', t => {
  const { root } = fixture(t);
  init(root, 'claude'); drive(root, 'claude');
  rmSync(join(root, '.dfwsc/install-manifest.json'));
  const before = listing(root);
  const r = uninstall(root, '--purge');
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.data.purge.refused, /engine/);
  assert.deepEqual(listing(root), before);
});

test('plain uninstall, then --purge: records, the ignore file and tool-named empty directories go; generic parents are reported', t => {
  const { root } = fixture(t);
  init(root, 'claude,opencode'); drive(root, 'claude');
  mkdirSync(join(root, '.dfwsc/queues/main'), { recursive: true });
  assert.equal(uninstall(root).status, 0);
  assert.ok(existsSync(join(root, '.dfwsc/runtime')) && !existsSync(join(root, '.dfwsc/install-manifest.json')));
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!existsSync(join(root, '.dfwsc')));
  for (const gone of ['scripts/claude-hooks', '.claude/skills/dfwsc', '.agents/skills/dfwsc', '.opencode/plugins/dfwsc-delivery']) assert.ok(!existsSync(join(root, gone)), gone);
  // Generic parents cannot be attributed without a manifest: left alone and named.
  assert.ok(r.data.purge.kept.some(entry => entry.path === '.claude/skills' && /manifest/.test(entry.reason)), JSON.stringify(r.data.purge.kept));
  assert.ok(existsSync(join(root, '.claude/skills')));
});

test('an old-style install (no createdDirs) re-initialised with another host is fully purged', t => {
  const { root } = fixture(t);
  init(root, 'claude'); drive(root, 'claude');
  const manifest = manifestOf(root); delete manifest.createdDirs;
  writeFileSync(join(root, '.dfwsc/install-manifest.json'), JSON.stringify(manifest, null, 2));
  init(root, 'claude,codex');
  const partial = manifestOf(root).createdDirs;
  assert.ok(Array.isArray(partial) && !partial.includes('.claude/skills'), JSON.stringify(partial));
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!existsSync(join(root, '.dfwsc')), listing(root).join(' '));
  for (const gone of ['scripts/claude-hooks', '.claude/skills/dfwsc', '.agents/skills/dfwsc']) assert.ok(!existsSync(join(root, gone)), gone);
});

test('tampered createdDirs entries (".", "", ".git", ".git/hooks", "src/", "../x", absolute) are skipped and never removed', t => {
  const { root, base } = fixture(t);
  mkdirSync(join(root, 'src')); mkdirSync(join(base, 'x'));
  init(root, 'claude');
  const entries = ['.', '', '.git', '.git/hooks', 'src/', '../x', resolve(base, 'x')];
  const manifest = manifestOf(root); manifest.createdDirs = [...manifest.createdDirs, ...entries];
  writeFileSync(join(root, '.dfwsc/install-manifest.json'), JSON.stringify(manifest, null, 2));
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const entry of entries) assert.ok(r.data.purge.skipped.some(item => item.path === entry), `${JSON.stringify(entry)} reported as skipped: ${JSON.stringify(r.data.purge.skipped)}`);
  assert.ok(existsSync(join(root, 'src')) && existsSync(join(root, '.git/hooks')) && existsSync(join(root, '.git')) && existsSync(join(base, 'x')));
});

test('a record tree or file that vanishes between planning and execution is already gone, not a crash', t => {
  const { root } = fixture(t);
  const before = listing(root);
  init(root, 'claude'); drive(root, 'claude');
  mkdirSync(join(root, '.dfwsc/queues/main'), { recursive: true });
  let called = 0;
  const r = uninstallProject(root, { purge: true, beforeExecute: () => {
    called++;
    rmSync(join(root, '.dfwsc/runtime'), { recursive: true, force: true });
    rmSync(join(root, '.dfwsc/queues'), { recursive: true, force: true });
    rmSync(join(root, '.dfwsc/.gitignore'));
    rmSync(join(root, '.claude/skills/dfwsc'), { recursive: true, force: true });
  } });
  assert.equal(called, 1);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(listing(root), before);
});

test('queue content is removed', t => {
  const { root } = fixture(t);
  init(root, 'codex');
  mkdirSync(join(root, '.dfwsc/queues/main/deep'), { recursive: true }); writeFileSync(join(root, '.dfwsc/queues/main/deep/q.json'), '{}');
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!existsSync(join(root, '.dfwsc')));
  assert.ok(r.data.purge.removed.includes('.dfwsc/queues'));
});

test('--dry-run --purge changes nothing and names the same paths the real run removes', t => {
  const { root } = fixture(t);
  init(root, 'claude,opencode'); drive(root, 'claude');
  const installed = listing(root);
  const dry = uninstall(root, '--dry-run', '--purge');
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.equal(dry.data.dryRun, true);
  assert.deepEqual(listing(root), installed);
  assert.ok(existsSync(join(root, '.dfwsc/install-manifest.json')));
  const real = uninstall(root, '--purge');
  assert.equal(real.status, 0, real.stdout + real.stderr);
  assert.ok(dry.data.purge.removed.length > 3);
  assert.deepEqual([...real.data.purge.removed].sort(), [...dry.data.purge.removed].sort());
  assert.deepEqual(real.data.purge.kept, dry.data.purge.kept);
});

test('--purge parses as a flag: before another option and as the last argument', t => {
  for (const order of [['uninstall', '--purge', '--project'], ['uninstall', '--project', '--purge']]) {
    const { root } = fixture(t);
    init(root, 'codex'); drive(root, 'codex');
    const args = order[1] === '--purge' ? ['uninstall', '--purge', '--project', root] : ['uninstall', '--project', root, '--purge'];
    const r = dfwsc(root, args);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!existsSync(join(root, '.dfwsc')));
  }
});

test('--purge is rejected for other commands', t => {
  const { root } = fixture(t);
  const r = dfwsc(root, ['doctor', '--purge', '--project', root]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--purge/);
});

test('repeated purge, and purge with no install, are safe no-ops with a clear message', t => {
  const { root } = fixture(t);
  const before = listing(root);
  const none = uninstall(root, '--purge');
  assert.equal(none.status, 0, none.stdout + none.stderr);
  assert.deepEqual(listing(root), before);
  assert.match(none.data.warnings.join(' '), /nothing removed/);
  assert.match(none.data.purge.reason, /nothing to purge/);
  init(root, 'claude');
  assert.equal(uninstall(root, '--purge').status, 0);
  const again = uninstall(root, '--purge');
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.deepEqual(listing(root), before);
  assert.match(again.data.purge.reason, /nothing to purge/);
});

test('an install from before createdDirs removes only empty directories under .dfwsc and names the rest', t => {
  const { root } = fixture(t);
  init(root, 'claude'); drive(root, 'claude');
  const manifest = manifestOf(root); delete manifest.createdDirs;
  writeFileSync(join(root, '.dfwsc/install-manifest.json'), JSON.stringify(manifest, null, 2));
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!existsSync(join(root, '.dfwsc')));
  assert.ok(existsSync(join(root, '.claude/skills')));
  assert.ok(r.data.purge.kept.some(entry => entry.path === '.claude/skills' && /older install|predates/.test(entry.reason)));
});
