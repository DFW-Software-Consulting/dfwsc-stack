// Closes the OpenCode Code Mode (`execute`) / automation bypass: installer config merge, uninstall,
// doctor, plugin backstop and the automation-route shell rule.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { doctorProject, installProject, uninstallProject } from '../scripts/install.mjs';
import { inspectCommand } from '../templates/.dfwsc/hooks/lib/core.mjs';
import plugin from '../templates/.opencode/plugins/dfwsc-safety/index.js';

const OC = 'opencode.json';
const manifestPath = '.dfwsc/install-manifest.json';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-ocauto-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'true' } }));
  return root;
}
const put = (root, name, text) => {
  mkdirSync(join(root, name, '..'), { recursive: true });
  writeFileSync(join(root, name), text);
  return text;
};
const get = (root, name) => readFileSync(join(root, name), 'utf8');
const manifest = (root) => JSON.parse(get(root, manifestPath));
const hostConflict = (result, path) => result.conflicts.find((c) => c.path === path);

test('fresh install writes opencode.json with automations:false and tools.execute:false; uninstall deletes it; reinstall is stable', () => {
  const root = fixture();
  try {
    const first = installProject(root);
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.deepEqual(JSON.parse(get(root, OC)), { automations: false, tools: { execute: false } });
    assert.deepEqual(manifest(root).opencode, { createdFile: true, created: ['automations', 'tools', 'tools.execute'] });
    const bytes = readFileSync(join(root, OC));
    assert.equal(installProject(root).changes.length, 0);
    assert.ok(readFileSync(join(root, OC)).equals(bytes));
    assert.equal(uninstallProject(root).ok, true);
    assert.equal(existsSync(join(root, OC)), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('existing user opencode.json keeps its bytes; only missing keys are spliced in and uninstall restores it exactly', () => {
  const root = fixture();
  try {
    const original = put(root, OC, `${JSON.stringify({ model: 'x/y', permission: { bash: 'ask' } }, null, 4)}\n`);
    const first = installProject(root);
    assert.equal(first.ok, true, JSON.stringify(first));
    const after = JSON.parse(get(root, OC));
    assert.deepEqual(after, { model: 'x/y', permission: { bash: 'ask' }, automations: false, tools: { execute: false } });
    assert.match(get(root, OC), /^ {4}"model"/m);
    assert.equal(manifest(root).opencode.createdFile, false);
    const bytes = get(root, OC);
    assert.equal(installProject(root).changes.length, 0);
    assert.equal(get(root, OC), bytes);
    assert.equal(uninstallProject(root).ok, true);
    assert.equal(get(root, OC), original);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an existing tools object with other keys only gains execute; uninstall removes just execute', () => {
  const root = fixture();
  try {
    const original = put(root, OC, `${JSON.stringify({ tools: { webfetch: true }, automations: false }, null, 2)}\n`);
    assert.equal(installProject(root).ok, true);
    assert.deepEqual(JSON.parse(get(root, OC)), { tools: { webfetch: true, execute: false }, automations: false });
    assert.deepEqual(manifest(root).opencode.created, ['tools.execute']);
    assert.equal(uninstallProject(root).ok, true);
    assert.equal(get(root, OC), original);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('keys already set to our values are not recorded as ours: uninstall leaves them', () => {
  const root = fixture();
  try {
    const original = put(root, OC, `${JSON.stringify({ automations: false, tools: { execute: false } }, null, 2)}\n`);
    assert.equal(installProject(root).ok, true);
    assert.equal(get(root, OC), original);
    assert.equal(installProject(root).changes.length, 0);
    assert.equal(uninstallProject(root).ok, true);
    assert.equal(get(root, OC), original);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const [label, value] of [
  ['automations:true', { automations: true }],
  ['tools.execute:true', { tools: { execute: true } }],
  ['automations non-boolean', { automations: 'false' }],
  ['tools.execute non-boolean', { tools: { execute: 0 } }],
  ['tools null', { tools: null }],
  ['tools array', { tools: [] }],
  ['tools string', { tools: 'none' }],
]) {
  test(`conflict: ${label} leaves opencode.json untouched and reports that the bypass stays open`, () => {
    const root = fixture();
    try {
      const original = put(root, OC, `${JSON.stringify(value, null, 2)}\n`);
      const result = installProject(root);
      assert.equal(result.ok, false);
      assert.ok(hostConflict(result, OC), JSON.stringify(result.conflicts));
      assert.match(result.error, /opencode\.json/);
      assert.match(result.error, /automation/i);
      assert.match(result.error, /bypass/i);
      assert.equal(get(root, OC), original);
      assert.equal(manifest(root).opencode, undefined);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('conflict: comments, duplicate keys, non-object root and symlinks leave opencode.json untouched', () => {
  for (const text of ['{\n  // note\n  "model": "x"\n}\n', '{"automations": false, "automations": true}', '[]', '{ nope']) {
    const root = fixture();
    try {
      put(root, OC, text);
      const result = installProject(root);
      assert.equal(result.ok, false, text);
      assert.ok(hostConflict(result, OC), text);
      assert.equal(get(root, OC), text);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
  const root = fixture();
  try {
    put(root, 'real.json', '{}');
    symlinkSync(join(root, 'real.json'), join(root, OC));
    const result = installProject(root);
    assert.ok(hostConflict(result, OC));
    assert.equal(get(root, 'real.json'), '{}');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a root opencode.jsonc is a conflict and nothing is written to opencode.json', () => {
  const root = fixture();
  try {
    put(root, 'opencode.jsonc', '{\n  // mine\n  "model": "x"\n}\n');
    const result = installProject(root);
    assert.equal(result.ok, false);
    assert.ok(hostConflict(result, 'opencode.jsonc'), JSON.stringify(result.conflicts));
    assert.match(result.error, /bypass/i);
    assert.equal(existsSync(join(root, OC)), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('.opencode/opencode.json: a conflicting value blocks the write; a harmless one is left alone', () => {
  const root = fixture();
  try {
    const bad = put(root, '.opencode/opencode.json', '{"automations": true}');
    const result = installProject(root);
    assert.equal(result.ok, false);
    assert.ok(hostConflict(result, '.opencode/opencode.json'), JSON.stringify(result.conflicts));
    assert.equal(get(root, '.opencode/opencode.json'), bad);
    assert.equal(existsSync(join(root, OC)), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
  const ok = fixture();
  try {
    const fine = put(ok, '.opencode/opencode.json', '{"model": "x/y"}');
    assert.equal(installProject(ok).ok, true);
    assert.equal(get(ok, '.opencode/opencode.json'), fine);
    assert.deepEqual(JSON.parse(get(ok, OC)), { automations: false, tools: { execute: false } });
  } finally { rmSync(ok, { recursive: true, force: true }); }
});

test('uninstall: a key whose value the user changed is left in place with a warning', () => {
  const root = fixture();
  try {
    assert.equal(installProject(root).ok, true);
    put(root, OC, `${JSON.stringify({ automations: true, tools: { execute: false } }, null, 2)}\n`);
    const result = uninstallProject(root);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(JSON.parse(get(root, OC)), { automations: true });
    assert.ok(result.warnings.some((w) => /automations/.test(w) && /opencode\.json/.test(w)), JSON.stringify(result.warnings));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('uninstall: tools we created is kept when the user added keys to it; a file we created is kept when it gained other keys', () => {
  const root = fixture();
  try {
    assert.equal(installProject(root).ok, true);
    put(root, OC, `${JSON.stringify({ automations: false, model: 'x/y', tools: { execute: false, webfetch: true } }, null, 2)}\n`);
    assert.equal(uninstallProject(root).ok, true);
    assert.deepEqual(JSON.parse(get(root, OC)), { model: 'x/y', tools: { webfetch: true } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('uninstall with an old manifest that has no opencode.json entry removes nothing from it', () => {
  const root = fixture();
  try {
    assert.equal(installProject(root).ok, true);
    const m = manifest(root);
    delete m.opencode;
    writeFileSync(join(root, manifestPath), `${JSON.stringify(m, null, 2)}\n`);
    const before = get(root, OC);
    assert.equal(uninstallProject(root).ok, true);
    assert.equal(get(root, OC), before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('doctor: ok after install; conflicting (non-zero) when a location holds a conflicting value; missing when a key is gone', () => {
  const root = fixture();
  try {
    assert.equal(installProject(root).ok, true);
    const good = doctorProject(root);
    assert.equal(good.ok, true, JSON.stringify(good.checks));
    assert.ok(good.checks.some((c) => c.name === 'opencode config' && c.ok));

    put(root, OC, '{"automations": false}');
    const missing = doctorProject(root).checks.find((c) => c.name === 'opencode config');
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 'missing');

    put(root, OC, '{"automations": true, "tools": {"execute": false}}');
    const bad = doctorProject(root);
    assert.equal(bad.ok, false);
    const check = bad.checks.find((c) => c.name === 'opencode config');
    assert.equal(check.status, 'conflicting');
    assert.match(check.detail, /automations/);

    put(root, OC, '{"automations": false, "tools": {"execute": false}}');
    put(root, '.opencode/opencode.json', '{"tools": {"execute": true}}');
    assert.equal(doctorProject(root).checks.find((c) => c.name === 'opencode config').status, 'conflicting');
    rmSync(join(root, '.opencode/opencode.json'));
    put(root, 'opencode.jsonc', '{}');
    assert.equal(doctorProject(root).checks.find((c) => c.name === 'opencode config').status, 'conflicting');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('doctor flags OPENCODE_CONFIG and OPENCODE_CONFIG_CONTENT as an open residual', () => {
  const root = fixture();
  const saved = { a: process.env.OPENCODE_CONFIG, b: process.env.OPENCODE_CONFIG_CONTENT };
  try {
    assert.equal(installProject(root).ok, true);
    for (const name of ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT']) {
      process.env[name] = '{}';
      const report = doctorProject(root);
      const check = report.checks.find((c) => c.name === 'opencode config');
      assert.equal(report.ok, false, name);
      assert.equal(check.status, 'conflicting', name);
      assert.match(check.detail, new RegExp(name));
      delete process.env[name];
    }
    assert.equal(doctorProject(root).ok, true);
  } finally {
    for (const [key, name] of [['a', 'OPENCODE_CONFIG'], ['b', 'OPENCODE_CONFIG_CONTENT']]) {
      if (saved[key] === undefined) delete process.env[name]; else process.env[name] = saved[key];
    }
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- plugin backstop ---------------------------------------------------------------------

async function harness(directory) {
  const hooks = [];
  await plugin.setup({
    location: { directory },
    tool: { hook: async (name, cb) => { hooks.push([name, cb]); return { dispose: async () => {} }; } },
    session: { hook: async () => ({ dispose: async () => {} }), get: async () => ({ data: {} }) },
  });
  return async (event) => {
    try {
      for (const [name, cb] of hooks) if (name === 'execute.before') await cb(event);
      return null;
    } catch (error) { return error.message; }
  };
}

// Same shape the other handlers receive: { tool, input }; Code Mode carries its script in input.code.
const code = (source) => ({ tool: 'execute', sessionID: 'ses_1', input: { code: source } });

test('plugin: execute code that schedules an automation is denied with no safety flags configured', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dfwsc-ocauto-plugin-'));
  try {
    const run = await harness(dir);
    for (const source of [
      'await tools.automation.create({ action: { type: "shell", command: "git push --force" } })',
      'await tools . automation . list()',
      'await tools["automation"].create({})',
      "await tools['automation'].create({})",
      'await tools?.automation.create({})',
      'await fetch("http://127.0.0.1:4096/api/experimental/automation?directory=/p", { method: "POST" })',
    ]) {
      assert.match(await run(code(source)), /^\[dfwsc-safety:automation\] .*automations are disabled by the DFWSC safety guard/i, source);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('plugin: benign execute code is allowed, including the word automation in a comment or string', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dfwsc-ocauto-plugin-'));
  try {
    const run = await harness(dir);
    for (const source of [
      'return 1 + 1',
      '// no automation here\nreturn await tools.shell({ command: "ls" })',
      'const automationCount = 3; return automationCount',
      'return "automation is fun"',
    ]) assert.equal(await run(code(source)), null, source);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('plugin: automation tool ids are denied; other unknown tools and ordinary tools are allowed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dfwsc-ocauto-plugin-'));
  try {
    const run = await harness(dir);
    for (const tool of ['automation_create', 'automation.create', 'automation', 'tools.automation_list', 'Automation_Delete']) {
      assert.match(await run({ tool, input: {} }), /^\[dfwsc-safety:automation\]/, tool);
    }
    for (const tool of ['my_custom_tool', 'automate', 'read', 'grep', 'myautomation_tool']) {
      assert.equal(await run({ tool, input: { pattern: 'automation' } }), null, tool);
    }
    assert.equal(await run({ tool: 'grep', input: { pattern: 'experimental/automation', path: 'src' } }), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- shell rule --------------------------------------------------------------------------

test('shell rule: calling the automation HTTP route is denied', () => {
  for (const command of [
    'opencode api /api/experimental/automation -X POST',
    'opencode api experimental/automation',
    'curl -X POST http://127.0.0.1:4096/api/experimental/automation?directory=/p',
    'curl -s localhost:4096/api/experimental/automation',
    'wget -qO- http://h/api/experimental/automation',
    'http POST :4096/api/experimental/automation',
    'sudo curl experimental/automation',
    'bash -c "curl http://h/api/experimental/automation"',
  ]) assert.equal(inspectCommand(command)?.id, 'automation-route', command);
});

test('shell rule: reading the path and unrelated opencode/curl calls are allowed', () => {
  for (const command of [
    'grep -rn experimental/automation src',
    'rg /api/experimental/automation .',
    'cat docs/experimental/automation.md',
    'git log --grep=experimental/automation',
    'opencode run "summarize"',
    'opencode api /api/session',
    'curl http://127.0.0.1:4096/api/session',
    'echo experimental/automation',
  ]) assert.equal(inspectCommand(command), null, command);
});
