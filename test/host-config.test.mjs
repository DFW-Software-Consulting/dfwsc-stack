import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { doctorProject, installProject, uninstallProject } from '../scripts/install.mjs';
import { HOSTS, hookCommand, inspectHostFile, legacyHookCommand, mergeHostFile } from '../scripts/host-config.mjs';

const settings = '.claude/settings.json';
const codex = '.codex/hooks.json';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-hostcfg-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'true' } }));
  return root;
}

function seed(root, name, value, indent = 4) {
  mkdirSync(join(root, name, '..'), { recursive: true });
  const text = `${JSON.stringify(value, null, indent)}\n`;
  writeFileSync(join(root, name), text);
  return text;
}

const userSettings = {
  permissions: { allow: ['Bash(ls:*)'] },
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-pre', timeout: 5 }] }],
    PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'echo user-post' }] }],
  },
  env: { A: '1' },
};

test('install then uninstall restores user host files byte for byte; reinstall is stable', () => {
  const root = fixture();
  try {
    const originalSettings = seed(root, settings, userSettings);
    const originalCodex = seed(root, codex, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo user-stop' }] }] } });
    const first = installProject(root);
    assert.equal(first.ok, true, JSON.stringify(first));
    const installed = JSON.parse(readFileSync(join(root, settings), 'utf8'));
    assert.deepEqual(installed.hooks.PreToolUse[0], userSettings.hooks.PreToolUse[0]);
    assert.equal(installed.hooks.PreToolUse.length, 2);
    assert.equal(installed.hooks.PreToolUse[1].hooks[0].command, hookCommand('claude', 'PreToolUse'));
    assert.equal(installed.hooks.PreToolUse[1].hooks[0].timeout, 30);
    assert.equal(installed.hooks.Stop[0].hooks[0].command, hookCommand('claude', 'Stop'));
    assert.match(readFileSync(join(root, settings), 'utf8'), /^ {4}"permissions"/m);
    assert.ok(first.warnings.some((w) => /\/hooks/.test(w)));

    const snapshot = [readFileSync(join(root, settings)), readFileSync(join(root, codex))];
    const again = installProject(root);
    assert.equal(again.changes.length, 0);
    assert.ok(readFileSync(join(root, settings)).equals(snapshot[0]));
    assert.ok(readFileSync(join(root, codex)).equals(snapshot[1]));

    assert.equal(uninstallProject(root).ok, true);
    assert.equal(readFileSync(join(root, settings), 'utf8'), originalSettings);
    assert.equal(readFileSync(join(root, codex), 'utf8'), originalCodex);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('invalid JSON host file is left untouched and fails only that host', () => {
  const root = fixture();
  try {
    mkdirSync(join(root, '.codex'));
    const bad = '{\n  // comment\n  "hooks": {}\n}\n';
    writeFileSync(join(root, codex), bad);
    const result = installProject(root);
    assert.equal(result.ok, false);
    assert.match(result.error, /\.codex\/hooks\.json/);
    assert.equal(readFileSync(join(root, codex), 'utf8'), bad);
    assert.ok(existsSync(join(root, settings)));
    assert.equal(JSON.parse(readFileSync(join(root, '.dfwsc/install-manifest.json'), 'utf8')).merged[codex], undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('files created by install are deleted on uninstall', () => {
  const root = fixture();
  try {
    assert.equal(installProject(root).ok, true);
    const manifest = JSON.parse(readFileSync(join(root, '.dfwsc/install-manifest.json'), 'utf8'));
    assert.equal(manifest.schemaVersion, 1);
    assert.deepEqual(manifest.merged, {
      [settings]: { createdFile: true, created: ['hooks', 'hooks.PreToolUse', 'hooks.Stop', 'hooks.SessionStart'] },
      [codex]: { createdFile: true, created: ['hooks', 'hooks.PreToolUse', 'hooks.Stop', 'hooks.SessionStart'] },
    });
    assert.equal(doctorProject(root).ok, true, JSON.stringify(doctorProject(root)));
    assert.equal(uninstallProject(root).ok, true);
    assert.equal(existsSync(join(root, settings)), false);
    assert.equal(existsSync(join(root, codex)), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('doctor reports a modified or missing hook entry', () => {
  const root = fixture();
  try {
    installProject(root);
    const path = join(root, settings);
    writeFileSync(path, readFileSync(path, 'utf8').replace('"timeout": 30', '"timeout": 30, "x": 1').replace(/sh -c/, 'sh -c #'));
    const report = doctorProject(root);
    assert.equal(report.ok, false);
    assert.ok(report.checks.some((c) => !c.ok && /claude/.test(c.name)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a manifest without merged uninstalls cleanly', () => {
  const root = fixture();
  try {
    installProject(root);
    const path = join(root, '.dfwsc/install-manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    delete manifest.merged;
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
    const result = uninstallProject(root);
    assert.equal(result.ok, true);
    assert.equal(existsSync(path), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('new installs write explicit gate config; completion is claude only', () => {
  const root = fixture();
  try {
    installProject(root);
    const { safety } = JSON.parse(readFileSync(join(root, '.dfwsc/config.json'), 'utf8'));
    assert.equal(safety.secrets.enabled, true);
    assert.equal(safety.pr.enabled, true);
    assert.deepEqual(safety.completion, { enabled: true, hosts: ['claude'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const handFormatted = [
  '{',
  '\t"permissions": {"allow":["a","b"],',
  '    "deny": [ ]},',
  '  "hooks": {',
  '\t"PreToolUse": [ {"matcher":"Bash","hooks":[{"type":"command","command":"echo u"}]} ],',
  '  "PostToolUse":[]',
  '  },',
  '"env":{ "A" :"1" }',
  '}',
].join('\n');
const noHooks = '{\n\t"zeta": 1,\n  "permissions": {"allow":["a","b"]},\n    "alpha":   [ 1,2 ]\n}\n';

function roundTrip(original) {
  const root = fixture();
  try {
    mkdirSync(join(root, '.claude'), { recursive: true });
    writeFileSync(join(root, settings), original);
    assert.equal(installProject(root).ok, true);
    const installed = readFileSync(join(root, settings), 'utf8');
    assert.ok(installed.includes(JSON.stringify(hookCommand('claude', 'Stop'))));
    assert.equal(installProject(root).changes.length, 0);
    assert.equal(readFileSync(join(root, settings), 'utf8'), installed);
    assert.equal(uninstallProject(root).ok, true);
    return { installed, restored: readFileSync(join(root, settings), 'utf8') };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('hand-formatted settings (mixed indent, compact arrays, LF/CRLF, no trailing newline) round-trip byte for byte', () => {
  for (const original of [handFormatted, handFormatted.replace(/\n/g, '\r\n'), `${handFormatted}\n`]) {
    const { installed, restored } = roundTrip(original);
    assert.ok(installed.startsWith(original.slice(0, 40)));
    assert.equal(restored, original);
  }
});

test('install differs from the original only by one inserted span', () => {
  const { installed } = roundTrip(noHooks);
  let p = 0;
  while (p < noHooks.length && installed[p] === noHooks[p]) p += 1;
  let s = 0;
  while (s < noHooks.length - p && installed[installed.length - 1 - s] === noHooks[noHooks.length - 1 - s]) s += 1;
  assert.equal(p + s, noHooks.length);
  assert.equal(installed.slice(0, p) + installed.slice(installed.length - s), noHooks);
  assert.ok(installed.length > noHooks.length);
});

test('containers that existed before install survive uninstall', () => {
  const original = '{\n  "hooks": {},\n  "x": 1\n}\n';
  assert.equal(roundTrip(original).restored, original);
  const withStop = '{\n  "hooks": {\n    "Stop": [],\n    "Other": []\n  }\n}\n';
  assert.equal(roundTrip(withStop).restored, withStop);
});

test('manifest without created field prunes nothing the user may own', () => {
  const root = fixture();
  try {
    const original = '{\n  "hooks": {},\n  "x": 1\n}\n';
    mkdirSync(join(root, '.claude'), { recursive: true });
    writeFileSync(join(root, settings), original);
    installProject(root);
    const path = join(root, '.dfwsc/install-manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    delete manifest.merged[settings].created;
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
    assert.equal(uninstallProject(root).ok, true);
    const text = readFileSync(join(root, settings), 'utf8');
    assert.ok(!text.includes('dfwsc-hook'));
    const parsed = JSON.parse(text);
    assert.equal(parsed.x, 1);
    assert.equal(typeof parsed.hooks, 'object');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- C1: linked worktrees ----------------------------------------------------------------
function sh(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function linkedWorktree() {
  const base = mkdtempSync(join(tmpdir(), 'dfwsc-wt-'));
  const main = join(base, 'main');
  mkdirSync(main);
  writeFileSync(join(main, 'package.json'), JSON.stringify({ scripts: { test: 'true' } }));
  sh(main, 'init', '-b', 'main');
  sh(main, 'config', 'user.name', 'T');
  sh(main, 'config', 'user.email', 't@example.invalid');
  sh(main, 'add', '.');
  sh(main, 'commit', '-m', 'init');
  assert.equal(installProject(main).ok, true); // untracked: absent from the linked worktree
  const linked = join(base, 'linked');
  sh(main, 'worktree', 'add', '-b', 'feature', linked);
  assert.equal(existsSync(join(linked, '.dfwsc')), false);
  return { base, main, linked };
}

function runWrapper(host, event, cwd, payload) {
  const env = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  return spawnSync(hookCommand(host, event), { shell: true, cwd, env, input: JSON.stringify(payload), encoding: 'utf8' });
}

test('wrapper in a linked worktree reaches the main checkout script and denies force push', () => {
  const { base, linked } = linkedWorktree();
  try {
    for (const host of ['claude', 'codex']) {
      const r = runWrapper(host, 'PreToolUse', linked, {
        hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: linked, tool_input: { command: 'git push --force origin feature' },
      });
      assert.equal(r.status, 0, `${host}: ${r.stderr}`);
      assert.match(r.stdout, /"permissionDecision":"deny"/, `${host}: ${r.stdout}${r.stderr}`);
      assert.doesNotMatch(r.stderr, /script missing/);
    }
    for (const host of ['claude', 'codex']) {
      const r = runWrapper(host, 'SessionStart', linked, { hook_event_name: 'SessionStart', cwd: linked });
      assert.equal(r.status, 0, `${host}: ${r.stderr}`);
    }
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('wrapper with no script anywhere keeps fail-closed for git and open for others', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dfwsc-nohook-'));
  try {
    sh(dir, 'init', '-b', 'main');
    for (const host of ['claude', 'codex']) {
      const bad = runWrapper(host, 'PreToolUse', dir, { tool_name: 'Bash', tool_input: { command: 'git status' } });
      assert.equal(bad.status, 2);
      assert.match(bad.stderr, /script missing/);
      assert.equal(runWrapper(host, 'PreToolUse', dir, { tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0);
      assert.equal(runWrapper(host, 'Stop', dir, { hook_event_name: 'Stop' }).status, 0);
      assert.equal(runWrapper(host, 'SessionStart', dir, { hook_event_name: 'SessionStart' }).status, 0);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- C2: SessionStart --------------------------------------------------------------------
test('install registers a SessionStart hook without a matcher for both hosts', () => {
  const root = fixture();
  try {
    installProject(root);
    for (const [file, host] of [[settings, 'claude'], [codex, 'codex']]) {
      const group = JSON.parse(readFileSync(join(root, file), 'utf8')).hooks.SessionStart[0];
      assert.equal(group.matcher, undefined);
      assert.equal(group.hooks[0].command, hookCommand(host, 'SessionStart'));
      assert.match(group.hooks[0].command, /exit 0'$/);
    }
    assert.equal(doctorProject(root).ok, true, JSON.stringify(doctorProject(root)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- C5: version bump --------------------------------------------------------------------
test('an install holding older commands is updated in place, changing only the command text', () => {
  const root = fixture();
  try {
    seed(root, settings, userSettings);
    installProject(root);
    const path = join(root, settings);
    const current = readFileSync(path, 'utf8');
    let old = current;
    for (const event of ['PreToolUse', 'Stop']) {
      old = old.replace(JSON.stringify(hookCommand('claude', event)), JSON.stringify(legacyHookCommand('claude', event)));
    }
    assert.notEqual(old, current);
    writeFileSync(path, old);
    const result = installProject(root);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(readFileSync(path, 'utf8'), current);
    assert.equal(doctorProject(root).ok, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an install from before SessionStart existed gains it and still uninstalls to the original', () => {
  const root = fixture();
  try {
    const original = seed(root, settings, userSettings);
    installProject(root);
    const path = join(root, settings);
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    delete parsed.hooks.SessionStart;
    writeFileSync(path, `${JSON.stringify(parsed, null, 4)}\n`);
    const manifestPath = join(root, '.dfwsc/install-manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.merged[settings].created = manifest.merged[settings].created.filter((c) => c !== 'hooks.SessionStart');
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    assert.equal(installProject(root).ok, true);
    assert.ok(JSON.parse(readFileSync(path, 'utf8')).hooks.SessionStart);
    assert.equal(uninstallProject(root).ok, true);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).hooks.SessionStart?.length ?? 0, 0);
    assert.deepEqual({ ...JSON.parse(readFileSync(path, 'utf8')), hooks: { ...JSON.parse(readFileSync(path, 'utf8')).hooks, SessionStart: undefined } }, { ...JSON.parse(original), hooks: { ...JSON.parse(original).hooks, SessionStart: undefined } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- C3: uninstall never leaves a dead hook ----------------------------------------------
test('uninstall keeps the hook scripts and reports when a host file cannot be cleaned', () => {
  const root = fixture();
  try {
    installProject(root);
    const bad = '{\n  // user comment\n  "hooks": { "Stop": [{"hooks":[{"type":"command","command":"sh -c \'dfwsc-hook\'"}]}] }\n}\n';
    writeFileSync(join(root, codex), bad);
    const result = uninstallProject(root);
    assert.equal(result.ok, false);
    assert.ok(result.leftovers.some((l) => l.path === codex && /delete/i.test(l.detail)), JSON.stringify(result.leftovers));
    assert.ok(existsSync(join(root, '.dfwsc/hooks/dfwsc-hook.mjs')));
    assert.equal(readFileSync(join(root, codex), 'utf8'), bad);
    assert.equal(existsSync(join(root, '.opencode/commands/dfwsc.md')), false);
    assert.equal(doctorProject(root).ok, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('uninstall keeps scripts and reports a user-edited entry; clean uninstall removes them', () => {
  const root = fixture();
  try {
    installProject(root);
    const path = join(root, settings);
    writeFileSync(path, readFileSync(path, 'utf8').replace(/sh -c '/, "sh -c 'echo edited; "));
    const result = uninstallProject(root);
    assert.equal(result.ok, false);
    assert.ok(result.leftovers.some((l) => l.path === settings));
    assert.ok(existsSync(join(root, '.dfwsc/hooks/dfwsc-hook.mjs')));
    assert.ok(!JSON.stringify(result.leftovers).includes(codex));
    writeFileSync(path, '{}\n');
    const second = uninstallProject(root);
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(existsSync(join(root, '.dfwsc/hooks/dfwsc-hook.mjs')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('doctor flags a host file that points at a missing hook script', () => {
  const root = fixture();
  try {
    installProject(root);
    rmSync(join(root, '.dfwsc/install-manifest.json'));
    rmSync(join(root, '.dfwsc/hooks'), { recursive: true });
    const report = doctorProject(root);
    assert.ok(report.checks.some((c) => !c.ok && /dead hooks/.test(c.name) && c.detail.includes(settings)), JSON.stringify(report));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- C4 ----------------------------------------------------------------------------------
test('a user-changed timeout survives install and is not flagged by doctor', () => {
  const root = fixture();
  try {
    installProject(root);
    const path = join(root, settings);
    const edited = readFileSync(path, 'utf8').replace(/"timeout": 30/g, '"timeout": 90');
    writeFileSync(path, edited);
    assert.equal(installProject(root).changes.length, 0);
    assert.equal(readFileSync(path, 'utf8'), edited);
    assert.equal(doctorProject(root).ok, true, JSON.stringify(doctorProject(root)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('re-init preserves a user-edited matcher and hook extras while updating only generated command fields', () => {
  const root = fixture();
  const path = join(root, settings);
  const original = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: hookCommand('claude', 'PreToolUse'), timeout: 7, label: 'keep-me' }, { type: 'command', command: 'echo sibling', timeout: 4 }] }] } };
  seed(root, settings, original);
  const result = mergeHostFile('claude', readFileSync(path, 'utf8'));
  assert.equal(result.ok, false);
  assert.match(result.reason, /incompatible.*matcher/i);
  const value = JSON.parse(readFileSync(path, 'utf8'));
  const group = value.hooks.PreToolUse[0];
  assert.equal(group.matcher, 'Bash');
  assert.equal(group.hooks[0].timeout, 7);
  assert.equal(group.hooks[0].label, 'keep-me');
  assert.equal(group.hooks[1].command, 'echo sibling');
});

test('doctor anchors matcher coverage instead of accepting substrings', () => {
  const text = JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'ash|dit|rite|ultiEdit|NotebookEdit|ead|gent|ask|mcp__.*', hooks: [{ type: 'command', command: hookCommand('claude', 'PreToolUse'), timeout: 30 }] }], Stop: [{ hooks: [{ type: 'command', command: hookCommand('claude', 'Stop'), timeout: 30 }] }], SessionStart: [{ hooks: [{ type: 'command', command: hookCommand('claude', 'SessionStart'), timeout: 30 }] }] } });
  const result = inspectHostFile('claude', text);
  assert.equal(result.status, 'modified');
  assert.match(result.detail, /matcher/);
});

test('a UTF-8 BOM is preserved through install and uninstall', () => {
  const root = fixture();
  try {
    const original = '﻿{\n  "x": 1\n}\n';
    mkdirSync(join(root, '.claude'));
    writeFileSync(join(root, settings), original);
    assert.equal(installProject(root).ok, true);
    assert.equal(readFileSync(join(root, settings), 'utf8').charCodeAt(0), 0xfeff);
    assert.equal(uninstallProject(root).ok, true);
    assert.equal(readFileSync(join(root, settings), 'utf8'), original);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a symlinked host file conflicts only that host', () => {
  const root = fixture();
  try {
    mkdirSync(join(root, '.codex'));
    writeFileSync(join(root, 'elsewhere.json'), '{}\n');
    symlinkSync(join(root, 'elsewhere.json'), join(root, codex));
    const result = installProject(root);
    assert.equal(result.ok, false);
    assert.ok(result.conflicts.some((c) => c.path === codex && c.host));
    assert.match(result.error, /symlink/);
    assert.equal(readFileSync(join(root, 'elsewhere.json'), 'utf8'), '{}\n');
    assert.ok(existsSync(join(root, settings)));
    assert.ok(existsSync(join(root, '.dfwsc/install-manifest.json')));
    assert.ok(existsSync(join(root, '.dfwsc/hooks/dfwsc-hook.mjs')));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rewriting a host file preserves its mode', { skip: process.platform === 'win32' }, () => {
  const root = fixture();
  try {
    seed(root, settings, userSettings);
    chmodSync(join(root, settings), 0o600);
    installProject(root);
    assert.equal(statSync(join(root, settings)).mode & 0o777, 0o600);
    uninstallProject(root);
    assert.equal(statSync(join(root, settings)).mode & 0o777, 0o600);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the plugin lib mirror installs as ordinary template files and uninstalls cleanly', () => {
  const root = fixture();
  try {
    installProject(root);
    const manifest = JSON.parse(readFileSync(join(root, '.dfwsc/install-manifest.json'), 'utf8'));
    const mirrored = Object.keys(manifest.files).filter((f) => f.startsWith('.opencode/plugins/dfwsc-safety/lib/'));
    assert.ok(mirrored.length > 0);
    for (const f of mirrored) {
      assert.ok(readFileSync(join(root, f)).equals(readFileSync(join(root, f.replace('.opencode/plugins/dfwsc-safety/lib/', '.dfwsc/hooks/lib/')))), f);
    }
    assert.equal(uninstallProject(root).ok, true);
    for (const f of mirrored) assert.equal(existsSync(join(root, f)), false, f);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- Gate hardening: wrapper exit codes, unrecorded hooks, duplicate keys -----------------
function stubbedRepo(body) {
  const dir = mkdtempSync(join(tmpdir(), 'dfwsc-stub-'));
  sh(dir, 'init', '-b', 'main');
  mkdirSync(join(dir, '.dfwsc/hooks'), { recursive: true });
  writeFileSync(join(dir, '.dfwsc/hooks/dfwsc-hook.mjs'), body);
  return dir;
}

const stubs = { 'exits 1': 'process.exit(1);', 'exits 3': 'process.exit(3);', throws: 'throw new Error("boom");' };

for (const [label, body] of Object.entries(stubs)) {
  test(`wrapper: a hook script that ${label} blocks git/gh and empty input, lets other PreToolUse and Stop through`, () => {
    const dir = stubbedRepo(body);
    try {
      for (const host of ['claude', 'codex']) {
        const git = runWrapper(host, 'PreToolUse', dir, { tool_name: 'Bash', tool_input: { command: 'git push origin main' } });
        assert.equal(git.status, 2, `${host} git: ${git.stderr}`);
        assert.match(git.stderr, /dfwsc-hook/);
        const gh = runWrapper(host, 'PreToolUse', dir, { tool_name: 'Bash', tool_input: { command: 'gh pr create' } });
        assert.equal(gh.status, 2, `${host} gh`);
        assert.equal(runWrapper(host, 'PreToolUse', dir, { tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0, `${host} ls`);
        const empty = spawnSync(hookCommand(host, 'PreToolUse'), { shell: true, cwd: dir, input: '', encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: '' } });
        assert.equal(empty.status, 2, `${host} empty`);
        for (const event of ['Stop', 'SessionStart']) {
          const r = runWrapper(host, event, dir, { hook_event_name: event });
          assert.equal(r.status, 0, `${host} ${event}`);
          assert.match(r.stderr, /dfwsc-hook/);
        }
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

test('wrapper passes through exit 2 with its stdout and exit 0 from the hook script', () => {
  const two = stubbedRepo('process.stdout.write("DENIED"); process.exit(2);');
  const zero = stubbedRepo('process.stdout.write("OK"); process.exit(0);');
  try {
    const a = runWrapper('claude', 'PreToolUse', two, { tool_name: 'Bash', tool_input: { command: 'ls' } });
    assert.equal(a.status, 2);
    assert.equal(a.stdout, 'DENIED');
    const b = runWrapper('codex', 'PreToolUse', zero, { tool_name: 'Bash', tool_input: { command: 'git status' } });
    assert.equal(b.status, 0);
    assert.equal(b.stdout, 'OK');
  } finally { rmSync(two, { recursive: true, force: true }); rmSync(zero, { recursive: true, force: true }); }
});

test('previous exec-style wrapper commands are updated in place on re-install', () => {
  const root = fixture();
  try {
    installProject(root);
    const path = join(root, settings);
    const current = readFileSync(path, 'utf8');
    let old = current;
    for (const event of ['PreToolUse', 'Stop', 'SessionStart']) {
      old = old.replace(JSON.stringify(hookCommand('claude', event)), JSON.stringify(hookCommand('claude', event, 'exec')));
    }
    assert.notEqual(old, current);
    assert.match(hookCommand('claude', 'Stop', 'exec'), /exec node "\$S" claude Stop/);
    writeFileSync(path, old);
    assert.equal(installProject(root).ok, true);
    assert.equal(readFileSync(path, 'utf8'), current);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('uninstall after a conflicted install removes a hook the user later added by hand, or keeps the script and reports it', () => {
  const root = fixture();
  try {
    mkdirSync(join(root, '.claude'), { recursive: true });
    const broken = '{\n  // comment\n  "env": {}\n}\n';
    writeFileSync(join(root, settings), broken);
    const first = installProject(root);
    assert.ok(first.conflicts.some((c) => c.path === settings), JSON.stringify(first.conflicts));
    // user fixes the file and adds our entry by hand
    const handed = `${JSON.stringify({ env: {}, hooks: { Stop: [{ hooks: [{ type: 'command', command: hookCommand('claude', 'Stop'), timeout: 30 }] }] } }, null, 2)}\n`;
    writeFileSync(join(root, settings), handed);
    const result = uninstallProject(root);
    const text = readFileSync(join(root, settings), 'utf8');
    const removed = !text.includes('dfwsc-hook');
    if (removed) {
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(existsSync(join(root, '.dfwsc/hooks/dfwsc-hook.mjs')), false);
    } else {
      assert.equal(result.ok, false);
      assert.ok(result.leftovers.some((l) => l.path === settings));
      assert.ok(existsSync(join(root, '.dfwsc/hooks/dfwsc-hook.mjs')));
    }
    assert.equal(removed, true, 'an exact hand-added entry should be removed');
    assert.deepEqual(JSON.parse(text).env, {});
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('uninstall keeps the script and reports a hand-added entry in an unparsable unrecorded host file; doctor flags it', () => {
  const root = fixture();
  try {
    mkdirSync(join(root, '.codex'), { recursive: true });
    writeFileSync(join(root, codex), '{\n // c\n}\n');
    installProject(root);
    const bad = '{\n // c\n "hooks": {"Stop":[{"hooks":[{"command":"sh -c \'dfwsc-hook\'"}]}]}\n}\n';
    writeFileSync(join(root, codex), bad);
    assert.ok(doctorProject(root).checks.some((c) => !c.ok && c.detail.includes(codex)), JSON.stringify(doctorProject(root).checks));
    const result = uninstallProject(root);
    assert.equal(result.ok, false);
    assert.ok(result.leftovers.some((l) => l.path === codex));
    assert.ok(existsSync(join(root, '.dfwsc/hooks/dfwsc-hook.mjs')));
    assert.equal(readFileSync(join(root, codex), 'utf8'), bad);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('duplicate JSON keys in a host file are a conflict and the file is untouched', () => {
  const root = fixture();
  try {
    mkdirSync(join(root, '.claude'), { recursive: true });
    const dup = '{\n  "hooks": {},\n  "hooks": { "Stop": [] }\n}\n';
    writeFileSync(join(root, settings), dup);
    const result = installProject(root);
    assert.ok(result.conflicts.some((c) => c.path === settings && /duplicate/i.test(c.reason)), JSON.stringify(result.conflicts));
    assert.equal(readFileSync(join(root, settings), 'utf8'), dup);
    assert.ok(existsSync(join(root, codex)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('stack-owned PreToolUse group with absent or empty matcher is match-all and is not refused', () => {
  for (const host of ['claude', 'codex']) {
    for (const matcher of [undefined, '']) {
      const name = HOSTS[host].path;
      const group = { hooks: [{ type: 'command', command: hookCommand(host, 'PreToolUse'), timeout: 5 }] };
      if (matcher !== undefined) group.matcher = matcher;
      const text = `${JSON.stringify({ hooks: { PreToolUse: [group] } }, null, 2)}\n`;
      const merged = mergeHostFile(host, text, name);
      assert.equal(merged.ok, true, `${host} ${JSON.stringify(matcher)}`);
      assert.equal(JSON.parse(merged.text).hooks.PreToolUse.length, 1);
      assert.equal(JSON.parse(merged.text).hooks.PreToolUse[0].matcher, matcher);
      assert.doesNotMatch(inspectHostFile(host, text).detail ?? '', /PreToolUse matcher/);
    }
  }
});
