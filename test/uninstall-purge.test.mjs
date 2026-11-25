import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, lstatSync, symlinkSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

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

test('a tampered createdDirs removes nothing outside what init made, and each entry is reported as skipped', t => {
  const { root, base } = fixture(t);
  mkdirSync(join(root, 'src')); mkdirSync(join(base, 'outside'));
  init(root, 'claude');
  const manifest = manifestOf(root);
  const entries = ['src', '.git/hooks', '../outside', resolve(base, 'outside')];
  manifest.createdDirs = [...manifest.createdDirs, ...entries];
  writeFileSync(join(root, '.dfwsc/install-manifest.json'), JSON.stringify(manifest, null, 2));
  const r = uninstall(root, '--purge');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const entry of entries) assert.ok(r.data.purge.skipped.some(item => item.path === entry), `${entry} reported as skipped: ${JSON.stringify(r.data.purge.skipped)}`);
  assert.ok(existsSync(join(root, 'src')) && existsSync(join(root, '.git/hooks')) && existsSync(join(base, 'outside')));
});

test('a symlinked .dfwsc/runtime is not followed: the target survives and the case is reported', t => {
  const { root, base } = fixture(t);
  init(root, 'claude');
  const target = join(base, 'elsewhere'); mkdirSync(target); writeFileSync(join(target, 'precious.txt'), 'keep');
  rmSync(join(root, '.dfwsc/runtime'), { recursive: true, force: true });
  symlinkSync(target, join(root, '.dfwsc/runtime'));
  const r = uninstall(root, '--purge');
  assert.ok(existsSync(join(target, 'precious.txt')));
  assert.ok(lstatSync(join(root, '.dfwsc/runtime')).isSymbolicLink());
  assert.ok(r.data.purge.kept.some(entry => entry.path === '.dfwsc/runtime' && /symlink/.test(entry.reason)), JSON.stringify(r.data));
  assert.equal(r.status, 0, r.stdout + r.stderr);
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

test('an active run refuses the purge part, and the normal uninstall still happens', t => {
  const { root } = fixture(t);
  init(root, 'claude');
  mkdirSync(join(root, '.dfwsc/runs/run-1'), { recursive: true });
  writeFileSync(join(root, '.dfwsc/runs/run-1/state.json'), JSON.stringify({ status: 'running' }));
  drive(root, 'claude');
  const r = uninstall(root, '--purge');
  assert.notEqual(r.status, 0);
  assert.match(r.data.purge.refused, /run-1/); assert.match(r.data.purge.refused, /--dry-run/);
  assert.ok(existsSync(join(root, '.dfwsc/runs/run-1/state.json')));
  assert.ok(existsSync(join(root, '.dfwsc/runtime')));
  assert.ok(!existsSync(join(root, '.dfwsc/engine/scripts/response-hook.mjs')) && !existsSync(join(root, '.dfwsc/install-manifest.json')));
});

test('an edited owned file means no purge deletions, with the normal uninstall as today', t => {
  const { root } = fixture(t);
  init(root, 'claude'); drive(root, 'claude');
  writeFileSync(join(root, '.claude/skills/dfwsc/SKILL.md'), 'edited by hand');
  const r = uninstall(root, '--purge');
  assert.notEqual(r.status, 0);
  assert.match(r.data.purge.refused, /SKILL\.md/);
  assert.ok(existsSync(join(root, '.dfwsc/runtime')) && existsSync(join(root, '.dfwsc/.gitignore')));
  assert.equal(readFileSync(join(root, '.claude/skills/dfwsc/SKILL.md'), 'utf8'), 'edited by hand');
  assert.ok(!existsSync(join(root, '.dfwsc/engine/scripts/response-hook.mjs')));
});

test('a hook conflict means nothing at all changes, purge or not', t => {
  const { root } = fixture(t);
  init(root, 'claude');
  const path = join(root, '.claude/settings.json'); const settings = JSON.parse(readFileSync(path, 'utf8'));
  settings.hooks.PreToolUse = [{ hooks: [{ type: 'command', command: 'node .dfwsc/engine/scripts/other.mjs' }] }];
  writeFileSync(path, JSON.stringify(settings, null, 2));
  const before = listing(root);
  const r = uninstall(root, '--purge');
  assert.notEqual(r.status, 0);
  assert.deepEqual(listing(root), before);
  assert.match(r.data.purge.refused ?? '', /conflict/i);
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
