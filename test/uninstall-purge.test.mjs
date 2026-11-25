import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, lstatSync, symlinkSync, rmSync, chmodSync } from 'node:fs';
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
  mkdirSync(join(root, '.dfwsc/queues/0b9f5d2e-6a1c-4c3e-9d57-1f2a3b4c5d6e'), { recursive: true });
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

// ---- second review: what purge may delete must be provably the tool's ----
const put = (root, name, content = 'user data\n') => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), content); };
const keptPaths = r => (r.data.purge?.kept ?? []).map(entry => entry.path);

test('F1: an edited .dfwsc/.gitignore survives a purge byte for byte and is listed as kept (manifest present)', t => {
  const { root } = fixture(t);
  init(root, 'codex'); drive(root, 'codex');
  const edited = 'runtime/\nruns/\nmy-own-rule\n';
  writeFileSync(join(root, '.dfwsc/.gitignore'), edited);
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(root, '.dfwsc/.gitignore'), 'utf8'), edited);
  assert.ok(keptPaths(r).includes('.dfwsc/.gitignore'), JSON.stringify(r.data.purge.kept));
  assert.ok(!r.data.purge.removed.includes('.dfwsc/.gitignore') && !r.data.purge.removed.includes('.dfwsc'));
  assert.ok(existsSync(join(root, '.dfwsc')));
});

test('F1: without a manifest a .gitignore with other content survives and is listed as kept; the exact tool file goes', t => {
  const { root } = fixture(t);
  put(root, '.dfwsc/.gitignore', 'runtime/\n'); put(root, '.dfwsc/runtime/abcd1234.state.json', '{}');
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(root, '.dfwsc/.gitignore'), 'utf8'), 'runtime/\n');
  assert.ok(keptPaths(r).includes('.dfwsc/.gitignore'));
  assert.ok(!existsSync(join(root, '.dfwsc/runtime')));
});

test('F2: without a manifest, user files inside .dfwsc/runs, runtime and queues survive and each tree is kept with a reason', t => {
  const { root } = fixture(t);
  const files = { '.dfwsc/runs/notes.txt': 'n', '.dfwsc/runtime/data.db': 'd', '.dfwsc/queues/mine/item.json': '{}' };
  for (const [name, content] of Object.entries(files)) put(root, name, content);
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const [name, content] of Object.entries(files)) assert.equal(readFileSync(join(root, name), 'utf8'), content, name);
  for (const [tree, entry] of [['.dfwsc/runs', 'notes.txt'], ['.dfwsc/runtime', 'data.db'], ['.dfwsc/queues', 'mine']]) {
    const kept = r.data.purge.kept.find(item => item.path === tree);
    assert.ok(kept, `${tree} kept: ${JSON.stringify(r.data.purge.kept)}`);
    assert.ok(kept.reason.includes(entry), kept.reason);
  }
});

test('F2: without a manifest, a mixed tree (genuine records plus one foreign file) is kept whole', t => {
  const { root } = fixture(t);
  init(root, 'claude'); drive(root, 'claude');
  assert.equal(uninstall(root).status, 0);
  const genuine = readdirSync(join(root, '.dfwsc/runtime'));
  put(root, '.dfwsc/runtime/zzz-mine.txt');
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(readdirSync(join(root, '.dfwsc/runtime')).sort(), [...genuine, 'zzz-mine.txt'].sort());
  assert.match(r.data.purge.kept.find(item => item.path === '.dfwsc/runtime').reason, /zzz-mine\.txt/);
});

test('F2: without a manifest, a real run tree, queue and check output are recognised and purged', t => {
  const { root } = fixture(t);
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e', q = '1f8fad5b-d9cb-469f-a165-70867728950e', u = '2f8fad5b-d9cb-469f-a165-70867728950e';
  for (const name of [`.dfwsc/runs/${id}/state.json`, `.dfwsc/runs/${id}/state.json.${u}.tmp`, `.dfwsc/runs/${id}/progress.json`, `.dfwsc/runs/${id}/handoff-build-1.json`, `.dfwsc/runs/${id}/finish-template.json`,
    `.dfwsc/runs/${id}/checks/proof-${u}.json`, `.dfwsc/runs/${id}/check-logs/check-aB3dE9/stdout`, `.dfwsc/runs/${id}/check-logs/check-aB3dE9/runner.cjs`, `.dfwsc/runs/${id}/original-source/${'a'.repeat(64)}`,
    `.dfwsc/runs/${id}/reviews/${u}-record.json`, `.dfwsc/runs/${id}/operations/${u}.cancel.json`, `.dfwsc/runs/${id}/context-staging/${u}.context`, '.dfwsc/runs/workspace.lock', '.dfwsc/runs/source-cache.json', '.dfwsc/runs/lock-reclaims.jsonl',
    `.dfwsc/queues/.gitignore`, `.dfwsc/queues/${q}/queue.json`, `.dfwsc/queues/${q}/board.json`, `.dfwsc/queues/${q}/start-unit-a-1.json`,
    '.dfwsc/runtime/cursor-abcd.review.json', '.dfwsc/runtime/reply.md', `.dfwsc/runtime/recipes/lint/1700000000000-${u}.json`, '.dfwsc/runtime/checks/dfwsc-check-xY12zQ/spec.json', '.dfwsc/runtime/opencode-plugin.json']) put(root, name, '{}');
  put(root, '.dfwsc/runs/' + id + '/state.json', JSON.stringify({ status: 'stopped' }));
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!existsSync(join(root, '.dfwsc')), JSON.stringify(r.data.purge));
});

test('F2: with a manifest the manifest is the evidence: record trees go whatever they hold', t => {
  const { root } = fixture(t);
  init(root, 'codex'); put(root, '.dfwsc/runs/anything.txt'); put(root, '.dfwsc/queues/x/y.bin');
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!existsSync(join(root, '.dfwsc')));
});

test('F5: a user skill named dfwsc-notes and a user hook script survive a no-manifest purge; empty dfwsc-notes too; an empty real skill directory goes', t => {
  const { root } = fixture(t);
  put(root, '.claude/skills/dfwsc-notes/SKILL.md', '# mine\n'); put(root, 'scripts/claude-hooks/user.js', 'x\n');
  mkdirSync(join(root, '.claude/skills/dfwsc-empty')); mkdirSync(join(root, '.claude/skills/dfwsc'));
  mkdirSync(join(root, '.agents/skills/dfwsc-scout'), { recursive: true });
  put(root, '.dfwsc/runtime/abcd1234.state.json', '{}');
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(root, '.claude/skills/dfwsc-notes/SKILL.md'), 'utf8'), '# mine\n');
  assert.equal(readFileSync(join(root, 'scripts/claude-hooks/user.js'), 'utf8'), 'x\n');
  assert.ok(existsSync(join(root, '.claude/skills/dfwsc-empty')), 'empty non-installed name kept');
  assert.ok(!existsSync(join(root, '.claude/skills/dfwsc')), 'empty real skill removed');
  assert.ok(!existsSync(join(root, '.agents/skills/dfwsc-scout')), 'empty name from methods/ removed');
});

test('F3: an entry that vanishes from inside a record tree between planning and execution is not a crash', t => {
  const { root } = fixture(t);
  init(root, 'claude'); drive(root, 'claude');
  put(root, '.dfwsc/queues/main/queue.json', '{}'); put(root, '.dfwsc/queues/main/sub/deep.json', '{}');
  const r = uninstallProject(root, { purge: true, beforeExecute: () => { rmSync(join(root, '.dfwsc/queues/main/sub'), { recursive: true }); rmSync(join(root, '.dfwsc/queues/main/queue.json')); } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(!existsSync(join(root, '.dfwsc')));
});

test('F4: an rmdir refused for permissions makes the purge not ok, names the path, and exits non-zero', t => {
  if (process.platform === 'win32') return t.skip('POSIX permissions only');
  if (process.getuid?.() === 0) return t.skip('running as root: permission errors cannot be produced');
  const { root } = fixture(t);
  init(root, 'claude');
  const parent = join(root, '.claude/skills');
  chmodSync(parent, 0o555);
  let r; try { r = uninstall(root, '--purge'); } finally { chmodSync(parent, 0o755); }
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.data.ok, false);
  assert.ok(r.data.purge.errors.some(entry => entry.path === '.claude/skills/dfwsc' && /EACCES|EPERM/.test(entry.error)), JSON.stringify(r.data.purge));
  assert.ok(!r.data.purge.kept.some(entry => entry.path === '.claude/skills/dfwsc'));
});

for (const withManifest of [true, false]) {
  test(`F6: a run whose state.json cannot be parsed refuses the purge and changes nothing (${withManifest ? 'with' : 'without'} manifest)`, t => {
    const { root } = fixture(t);
    if (withManifest) init(root, 'claude'); else { init(root, 'claude'); assert.equal(uninstall(root).status, 0); }
    put(root, '.dfwsc/runs/run-9/state.json', '{ not json');
    const before = listing(root);
    const r = uninstall(root, '--purge');
    assert.notEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.data.purge.refused, /run-9\/state\.json/);
    assert.deepEqual(listing(root), before);
    assert.equal(readFileSync(join(root, '.dfwsc/runs/run-9/state.json'), 'utf8'), '{ not json');
  });
}

test('F7: --dry-run --purge reports performed false with dryRun true and changes nothing; plain --dry-run output has no purge', t => {
  const { root } = fixture(t);
  init(root, 'claude'); drive(root, 'claude');
  const before = listing(root);
  const dry = uninstall(root, '--dry-run', '--purge');
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.equal(dry.data.purge.dryRun, true);
  assert.notEqual(dry.data.purge.performed, true);
  assert.deepEqual(listing(root), before);
  const plain = uninstall(root, '--dry-run');
  assert.equal(plain.data.purge, undefined);
  assert.equal(plain.data.dryRun, true);
  assert.equal(uninstall(root).status, 0);
  const leftovers = uninstall(root, '--dry-run', '--purge');
  assert.equal(leftovers.data.purge.dryRun, true); assert.notEqual(leftovers.data.purge.performed, true);
});

const runId = '0b9f5d2e-6a1c-4c3e-9d57-1f2a3b4c5d6e';
const otherId = '7c1e9a40-3b2d-4f68-8a15-9e0d4c2b7a31';

test('G1: after a failed directory removal the manifest survives and a retry restores the original listing', t => {
  if (process.platform === 'win32') return t.skip('POSIX permissions only');
  if (process.getuid?.() === 0) return t.skip('running as root: permission errors cannot be produced');
  const { root } = fixture(t);
  const before = listing(root);
  init(root, 'claude');
  const parent = join(root, '.claude/skills');
  chmodSync(parent, 0o555);
  let r; try { r = uninstall(root, '--purge'); } finally { chmodSync(parent, 0o755); }
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.data.ok, false);
  assert.match(r.data.error, /Fix the permissions and run uninstall --purge again/);
  assert.ok(existsSync(join(root, '.dfwsc/install-manifest.json')), 'manifest kept for the retry');
  assert.ok(existsSync(join(root, '.dfwsc')), '.dfwsc kept');
  assert.ok(!r.data.changes.some(c => /install-manifest\.json$/.test(c.path)), 'manifest not claimed as removed: ' + JSON.stringify(r.data.changes));
  assert.ok(!(r.data.warnings || []).some(w => /Purged/.test(w)), 'no success warning: ' + JSON.stringify(r.data.warnings));
  assert.match(r.data.error, /uninstall part is done.*purge is incomplete.*installation manifest was kept.*uninstall --purge.*again.*doctor will report missing files/s);
  const retry = uninstall(root, '--purge');
  assert.equal(retry.status, 0, retry.stdout + retry.stderr);
  assert.equal(retry.data.ok, true);
  assert.ok(retry.data.changes.some(c => /install-manifest\.json$/.test(c.path) && c.action === 'remove'), 'success lists the manifest as removed');
  assert.ok(retry.data.warnings.some(w => /^Purged DFWSC run records/.test(w)), 'success line kept');
  assert.deepEqual(listing(root), before);
});

test('G2: an ENOTEMPTY from rmdir would be a kept entry, not an error (not reachable through beforeExecute)', t => {
  // The emptiness check runs immediately before rmdir, so beforeExecute (which runs before every removal)
  // cannot add an entry in between: a directory that gains an entry there is already reported as kept.
  const { root } = fixture(t);
  init(root, 'claude');
  const r = uninstallProject(root, { purge: true, beforeExecute: () => writeFileSync(join(root, '.claude/skills/dfwsc/late.txt'), 'x') });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(!r.purge.errors?.length);
  assert.ok(r.purge.kept.some(entry => entry.path === '.claude/skills/dfwsc'));
});

test('G3: write-then-rename temporaries inside receipt folders keep the tree purgeable; a lookalike keeps it', t => {
  const { root } = fixture(t);
  init(root, 'claude'); assert.equal(uninstall(root).status, 0);
  for (const [folder, file] of [['checks', `${otherId}.json`], ['checks', `proof-${otherId}.json`], ['operations', `${otherId}.cancel.json`], ['reviews', `${otherId}-record.json`], ['host', 'codex-1.json']]) {
    put(root, `.dfwsc/runs/${runId}/${folder}/${file}.${otherId}.tmp`, '{}');
  }
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!existsSync(join(root, '.dfwsc')), JSON.stringify(r.data.purge));
  for (const bad of ['checks/x.json.tmp', `checks/${otherId}.json.abc.tmp`, `operations/${otherId}.json.tmp`, 'host/a.json.tmp']) {
    const { root: again } = fixture(t);
    init(again, 'claude'); assert.equal(uninstall(again).status, 0);
    put(again, `.dfwsc/runs/${runId}/${bad}`, '{}');
    const kept = uninstall(again, '--purge');
    assert.ok(existsSync(join(again, `.dfwsc/runs/${runId}/${bad}`)), `${bad} kept the tree: ${JSON.stringify(kept.data.purge)}`);
  }
});

test('G4: an edited .dfwsc/.gitignore is listed once in purge.kept', t => {
  const { root } = fixture(t);
  init(root, 'claude');
  writeFileSync(join(root, '.dfwsc/.gitignore'), 'runtime/\nruns/\nmine/\n');
  const r = uninstall(root, '--purge');
  assert.equal(r.data.purge.kept.filter(entry => entry.path === '.dfwsc/.gitignore').length, 1, JSON.stringify(r.data.purge.kept));
});

test('G5: a kept record tree is untouched, including its empty tool directories (real run and dry run)', t => {
  const { root } = fixture(t);
  init(root, 'claude'); assert.equal(uninstall(root).status, 0);
  put(root, `.dfwsc/runs/${runId}/review.md`, '# review\n');
  mkdirSync(join(root, `.dfwsc/runs/${runId}/context-staging`), { recursive: true });
  put(root, '.dfwsc/runs/notes.txt', 'mine\n');
  const before = listing(root, '.dfwsc/runs/');
  const dry = uninstall(root, '--dry-run', '--purge');
  assert.ok(!dry.data.purge.removed.some(path => path.startsWith('.dfwsc/runs')), JSON.stringify(dry.data.purge));
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(listing(root, '.dfwsc/runs/'), before);
  assert.equal(readFileSync(join(root, '.dfwsc/runs/notes.txt'), 'utf8'), 'mine\n');
  assert.ok(!r.data.purge.removed.some(path => path.startsWith('.dfwsc/runs')), JSON.stringify(r.data.purge));
});
