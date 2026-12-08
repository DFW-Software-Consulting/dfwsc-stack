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

// ---- review fixes ------------------------------------------------------------------------

test('plugin: multi-line and destructured automation access in execute code is denied', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dfwsc-ocauto-plugin-'));
  try {
    const run = await harness(dir);
    for (const source of [
      'await tools\n  .automation.create({})',
      'await tools.\nautomation.create({})',
      'await tools\r\n.automation\r\n.create({})',
      'await tools[\n  "automation"\n].create({})',
      'await tools?.\n  automation.create({})',
      'const { automation } = tools; await automation.create({})',
      'const {\n  shell,\n  automation: a,\n} = tools\nawait a.create({})',
      'const { automation } = await tools',
      'fetch(`http://h/api/experimental/\nautomation`)'.replace('/\nauto', '/auto'),
    ]) {
      assert.match(await run(code(source)), /^\[dfwsc-safety:automation\]/, JSON.stringify(source));
    }
    for (const source of [
      'const { shell } = tools\nreturn await shell({ command: "ls" })',
      '// automation\nreturn tools.shell({ command: "ls" })',
      'const automate = 1; const myautomation = 2; return automate + myautomation',
    ]) assert.equal(await run(code(source)), null, JSON.stringify(source));
    // a string field other than `code` is inspected too
    assert.match(await run({ tool: 'execute', input: { script: 'tools\n.automation.list()' } }), /dfwsc-safety:automation/);
    assert.match(await run({ tool: 'execute', input: { nested: { deep: ['tools.automation.list()'] } } }), /dfwsc-safety:automation/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('plugin: the lib-load-failure branch still denies automation tools and execute code', async () => {
  const lib = join(import.meta.dirname, '../templates/.opencode/plugins/dfwsc-safety/lib/core.mjs');
  const original = readFileSync(lib);
  // Load a private copy of the plugin whose lib directory is missing, so the dynamic imports fail.
  const base = mkdtempSync(join(tmpdir(), 'dfwsc-ocauto-nolib-'));
  try {
    mkdirSync(join(base, 'p'), { recursive: true });
    for (const file of ['index.js', 'plugin.mjs']) {
      writeFileSync(join(base, 'p', file), readFileSync(join(import.meta.dirname, '../templates/.opencode/plugins/dfwsc-safety', file)));
    }
    const broken = (await import(`${join(base, 'p/index.js')}?nolib`)).default;
    const hooks = [];
    await broken.setup({ location: { directory: base }, tool: { hook: async (n, cb) => { hooks.push([n, cb]); } }, session: { hook: async () => {} } });
    const run = async (event) => { try { for (const [n, cb] of hooks) if (n === 'execute.before') await cb(event); return null; } catch (e) { return e.message; } };
    assert.equal(hooks.filter(([n]) => n === 'execute.before').length, 1, 'fallback hook only');
    assert.match(await run({ tool: 'shell', input: { command: 'git status' } }), /dfwsc-safety:load/);
    assert.match(await run(code('await tools.automation.create({})')), /^\[dfwsc-safety:automation\]/);
    assert.match(await run(code('const { automation } = tools')), /^\[dfwsc-safety:automation\]/);
    assert.match(await run({ tool: 'automation_create', input: {} }), /^\[dfwsc-safety:automation\]/);
    assert.equal(await run(code('return 1')), null);
  } finally {
    assert.ok(readFileSync(lib).equals(original));
    rmSync(base, { recursive: true, force: true });
  }
});

for (const [label, original, expected] of [
  ['empty object', '{}', null],
  ['empty object with newline', '{}\n', null],
  ['tab-indented', '{\n\t"model": "x/y",\n\t"permission": {\n\t\t"bash": "ask"\n\t}\n}\n', null],
  ['CRLF', '{\r\n  "model": "x/y"\r\n}\r\n', null],
  ['no trailing newline', '{\n  "model": "x/y"\n}', null],
  ['single line', '{"model":"x/y"}', null],
]) {
  test(`merge edge: ${label} stays valid, preserves other bytes, reinstalls identically and uninstalls to the original`, () => {
    const root = fixture();
    try {
      put(root, OC, original);
      const first = installProject(root);
      assert.equal(first.ok, true, JSON.stringify(first));
      const text = get(root, OC);
      const parsed = JSON.parse(text);
      assert.equal(parsed.automations, false);
      assert.deepEqual(parsed.tools, { execute: false });
      if (parsed.model) assert.equal(parsed.model, 'x/y');
      if (label === 'CRLF') assert.ok(!/(^|[^\r])\n/.test(text), 'no bare LF in a CRLF file');
      if (label === 'tab-indented') assert.match(text, /\n\t"automations": false/);
      assert.equal(installProject(root).changes.length, 0);
      assert.equal(get(root, OC), text);
      assert.equal(uninstallProject(root).ok, true);
      assert.equal(get(root, OC), original);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

function withEnv(values, fn) {
  const names = ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT'];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  for (const n of names) delete process.env[n];
  Object.assign(process.env, values);
  try { return fn(); } finally {
    for (const n of names) if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n];
  }
}
const ocCheck = (root) => doctorProject(root).checks.find((c) => c.name === 'opencode config');

test('doctor env: OPENCODE_CONFIG_CONTENT and OPENCODE_CONFIG are inspected, not failed just for being set', () => {
  const root = fixture();
  try {
    assert.equal(installProject(root).ok, true);
    put(root, '../env-ok.json', '{"model": "x/y", "automations": false, "tools": {"execute": false}}');
    put(root, '../env-bad.json', '{"automations": true}');
    put(root, '../env-bad2.json', '{"tools": {"execute": true}}');
    put(root, '../env-junk.json', '{ nope');
    const at = (name) => join(root, '..', name);
    // untouched or compliant: fine
    withEnv({ OPENCODE_CONFIG_CONTENT: '{"model":"x/y"}' }, () => assert.equal(ocCheck(root).ok, true));
    withEnv({ OPENCODE_CONFIG_CONTENT: '{"automations":false,"tools":{"execute":false}}' }, () => assert.equal(ocCheck(root).ok, true));
    withEnv({ OPENCODE_CONFIG: at('env-ok.json') }, () => assert.equal(ocCheck(root).ok, true));
    // conflicting values
    withEnv({ OPENCODE_CONFIG_CONTENT: '{"automations":true}' }, () => {
      const c = ocCheck(root);
      assert.equal(c.status, 'conflicting');
      assert.equal(doctorProject(root).ok, false);
      assert.match(c.detail, /OPENCODE_CONFIG_CONTENT/);
    });
    withEnv({ OPENCODE_CONFIG_CONTENT: '{"tools":{"execute":true}}' }, () => assert.equal(ocCheck(root).status, 'conflicting'));
    withEnv({ OPENCODE_CONFIG: at('env-bad.json') }, () => assert.equal(ocCheck(root).status, 'conflicting'));
    withEnv({ OPENCODE_CONFIG: at('env-bad2.json') }, () => assert.equal(ocCheck(root).status, 'conflicting'));
    // cannot inspect: unknown
    for (const env of [{ OPENCODE_CONFIG_CONTENT: '{ nope' }, { OPENCODE_CONFIG: at('env-junk.json') }, { OPENCODE_CONFIG: at('missing.json') }]) {
      withEnv(env, () => {
        const c = ocCheck(root);
        assert.equal(c.status, 'unknown', JSON.stringify(env));
        assert.equal(c.ok, false);
        assert.equal(doctorProject(root).ok, false);
        assert.match(c.detail, /OPENCODE_CONFIG/);
      });
    }
    assert.equal(withEnv({}, () => doctorProject(root).ok), true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- PR review round ---------------------------------------------------------------------

test('plugin: combined optional-chain and bracket forms, and template-literal brackets, are denied', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dfwsc-ocauto-plugin-'));
  try {
    const run = await harness(dir);
    for (const source of [
      'await tools?.["automation"].create({})',
      "await tools?.['automation'].create({})",
      'await tools?.[`automation`].create({})',
      'await tools[`automation`].create({})',
      'await tools\n  ?.\n  [\n  "automation"\n  ].create({})',
      'await tools ?. [ `automation` ] . list()',
      'await tools\r\n[\r\n`automation`\r\n].list()',
    ]) assert.match(await run(code(source)), /^\[dfwsc-safety:automation\]/, JSON.stringify(source));
    for (const source of [
      'return await tools?.["shell"]({ command: "ls" })',
      'return await tools[`shell`]({ command: "ls" })',
      'return tools?.["myautomation"]',
    ]) assert.equal(await run(code(source)), null, JSON.stringify(source));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('incomplete uninstall keeps the opencode.json keys and record; a later complete uninstall removes them', () => {
  const root = fixture();
  try {
    const original = put(root, OC, `${JSON.stringify({ model: 'x/y' }, null, 2)}\n`);
    assert.equal(installProject(root).ok, true);
    const installed = get(root, OC);
    // a hand-edited hook entry that uninstall cannot remove makes the uninstall incomplete
    const settingsFile = '.claude/settings.json';
    const settings = JSON.parse(get(root, settingsFile));
    settings.hooks.PreToolUse[0].hooks[0].command += ' # edited';
    put(root, settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
    const partial = uninstallProject(root);
    assert.equal(partial.ok, false, JSON.stringify(partial));
    assert.equal(get(root, OC), installed);
    assert.deepEqual(manifest(root).opencode.created, ['automations', 'tools', 'tools.execute']);
    // the user deletes the leftover entry, then uninstall completes
    const fixed = JSON.parse(get(root, settingsFile));
    delete fixed.hooks.PreToolUse[0].hooks[0].command;
    fixed.hooks.PreToolUse.splice(0, 1);
    put(root, settingsFile, `${JSON.stringify(fixed, null, 2)}\n`);
    const done = uninstallProject(root);
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal(get(root, OC), original);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
