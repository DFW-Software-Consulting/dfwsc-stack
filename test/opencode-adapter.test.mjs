import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { doctorProject, installProject } from '../scripts/install.mjs';
import { REVIEWER_PROBES, agentPermissions, permissionEffect, reviewerFrontmatterProblems, reviewerPolicyProblems } from '../scripts/opencode-permissions.mjs';
import { patchFilePaths } from '../templates/.opencode/plugins/dfwsc-safety/lib/core.mjs';
import plugin from '../templates/.opencode/plugins/dfwsc-safety/index.js';

const sh = (cwd, ...args) => assert.equal(spawnSync('git', args, { cwd, encoding: 'utf8' }).status, 0, args.join(' '));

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

// primary checkout with requireLinkedWorktree plus a sibling linked worktree
function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-oc-')));
  const primary = join(base, 'primary');
  mkdirSync(join(primary, '.dfwsc'), { recursive: true });
  writeFileSync(join(primary, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety: { requireLinkedWorktree: true } }));
  sh(primary, 'init', '-q');
  sh(primary, 'config', 'user.name', 't');
  sh(primary, 'config', 'user.email', 't@example.invalid');
  sh(primary, 'add', '.');
  sh(primary, 'commit', '-q', '-m', 'x');
  const linked = join(base, 'linked');
  sh(primary, 'worktree', 'add', '-q', '-b', 'feat', linked);
  return { base, primary, linked };
}

test('subagent: OpenCode agent role does not inherit reviewer overrides', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-oc-delegation-')));
  try {
    mkdirSync(join(root, '.dfwsc'), { recursive: true });
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({
      schemaVersion: 1,
      delegation: { enabled: true, overrides: { reviewer: 'Fable' } },
    }));
    const run = await harness(root);
    const event = { tool: 'subagent', input: { agent: 'general' } };
    assert.equal(await run(event), null);
    assert.equal(event.input.model, 'openai-codex/gpt-5.6-sol');
    assert.notEqual(event.input.model, 'Fable');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
})

test('subagent: a resumed OpenCode session (sessionID) skips delegation resolution and model injection', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-oc-resume-')));
  try {
    mkdirSync(join(root, '.dfwsc'), { recursive: true });
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({
      schemaVersion: 1,
      delegation: { enabled: true, overrides: { reviewer: 'Fable' } },
    }));
    const run = await harness(root);
    const event = { tool: 'subagent', input: { agent: 'reviewer', sessionID: 'ses_1' } };
    assert.equal(await run(event), null);
    assert.equal(Object.hasOwn(event.input, 'model'), false);
    const bad = { tool: 'subagent', input: { agent: 'reviewer', sessionID: 'ses_1', model: 'gpt-4' } };
    assert.equal(await run(bad), null);
    assert.equal(bad.input.model, 'gpt-4');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
})

test('subagent: OpenCode injects a providerID/modelID default and refuses bare pool names it would reject', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-oc-bare-')));
  try {
    mkdirSync(join(root, '.dfwsc'), { recursive: true });
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, delegation: { tier: 'small' } }));
    const run = await harness(root);
    const small = { tool: 'subagent', input: { agent: 'worker' } };
    assert.equal(await run(small), null);
    assert.equal(small.input.model, 'opencode-go/subq-savant-1.4-free');
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, delegation: { tier: 'high' } }));
    const high = { tool: 'subagent', input: { agent: 'worker' } };
    assert.match(await run(high), /high tier cannot run on OpenCode.*resolved "Astra".*standard or small tier/);
    assert.equal(Object.hasOwn(high.input, 'model'), false);
    const explicit = { tool: 'subagent', input: { agent: 'worker', model: 'Fable' } };
    assert.match(await run(explicit), /high tier cannot run on OpenCode.*resolved "Fable".*standard or small tier/);
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, delegation: { tier: 'standard' } }));
    assert.equal(await run({ tool: 'subagent', input: { agent: 'worker', model: 'openai-codex/gpt-5.6-sol' } }), null);
    const sonnet = { tool: 'subagent', input: { agent: 'worker', model: 'Sonnet' } };
    const sonnetDeny = await run(sonnet);
    assert.match(sonnetDeny, /Model "Sonnet" cannot run on OpenCode.*"openai-codex\/gpt-5\.6-sol"/);
    assert.doesNotMatch(sonnetDeny, /tier cannot run/);
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, delegation: { tier: 'small' } }));
    assert.match(await run({ tool: 'subagent', input: { agent: 'worker', model: 'Haiku' } }), /Model "Haiku" cannot run on OpenCode.*"opencode-go\/subq-savant-1\.4-free"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
})

test('subagent: OpenCode denies a configured bare override rather than injecting a model it rejects', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-oc-override-')));
  try {
    mkdirSync(join(root, '.dfwsc'), { recursive: true });
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({
      schemaVersion: 1,
      safety: { subagents: { requireModel: true } },
      delegation: { roles: { worker: {} }, overrides: { worker: 'Fable' } },
    }));
    const run = await harness(root);
    const event = { tool: 'subagent', input: { agent: 'worker' } };
    assert.match(await run(event), /high tier cannot run on OpenCode.*resolved "Astra".*standard or small tier/);
    assert.equal(Object.hasOwn(event.input, 'model'), false);
    const conflict = { tool: 'subagent', input: { agent: 'worker', model: 'Haiku' } };
    assert.match(await run(conflict), /conflicts with the configured delegation override/);
    assert.equal(conflict.input.model, 'Haiku');
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, delegation: { tier: 'high' } }));
    const tier = { tool: 'subagent', input: { agent: 'worker', model: 'Haiku' } };
    assert.match(await run(tier), /configured high tier/);
    assert.equal(tier.input.model, 'Haiku');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
})

test('subagent: a configured override is paired to the OpenCode member of its tier', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-oc-override-pair-')));
  try {
    mkdirSync(join(root, '.dfwsc'), { recursive: true });
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, delegation: { override: 'Sonnet' } }));
    const run = await harness(root);
    const omitted = { tool: 'subagent', input: { agent: 'worker' } };
    assert.equal(await run(omitted), null);
    assert.equal(omitted.input.model, 'openai-codex/gpt-5.6-sol');
    const own = { tool: 'subagent', input: { agent: 'worker', model: 'openai-codex/gpt-5.6-sol' } };
    assert.equal(await run(own), null);
    assert.match(await run({ tool: 'subagent', input: { agent: 'worker', model: 'Haiku' } }), /conflicts with the configured delegation override/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
})

test('subagent: unsupported explicit model is denied before OpenCode injection', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-oc-unsupported-')));
  try {
    mkdirSync(join(root, '.dfwsc'), { recursive: true });
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({
      schemaVersion: 1,
      delegation: { tier: 'small' },
    }));
    const run = await harness(root);
    const event = { tool: 'subagent', input: { subagent_type: 'general', model: 'gpt-4' } };
    assert.equal(await run(event), '[dfwsc-safety:delegation] Unsupported requested model');
    assert.equal(event.input.model, 'gpt-4');
    for (const model of [7, true, { name: 'Haiku' }, ['Haiku']]) {
      const nonString = { tool: 'subagent', input: { subagent_type: 'general', model } };
      assert.equal(await run(nonString), '[dfwsc-safety:delegation] Unsupported requested model', JSON.stringify(model));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
})

test('subagent: a bare Codex slug is forwarded as the canonical providerID/modelID; a bare pool name is refused', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-oc-canonical-')));
  try {
    mkdirSync(join(root, '.dfwsc'), { recursive: true });
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({
      schemaVersion: 1,
      delegation: { tier: 'high' },
    }));
    const run = await harness(root);
    const event = { tool: 'subagent', input: { subagent_type: 'general', model: 'astra' } };
    assert.match(await run(event), /high tier cannot run on OpenCode.*resolved "Astra".*standard or small tier/);
    assert.equal(event.input.model, 'astra');
    const bare = { tool: 'subagent', input: { subagent_type: 'general', model: 'GPT-5.6-SOL' } };
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, delegation: { tier: 'standard' } }));
    assert.equal(await run(bare), null);
    assert.equal(bare.input.model, 'openai-codex/gpt-5.6-sol');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
})

test('shell: workdir (absolute or relative to the session dir) decides the worktree gate; absent means the session dir', async () => {
  const { base, primary, linked } = fixture();
  try {
    const run = await harness(primary);
    for (const tool of ['shell', 'bash']) {
      assert.equal(await run({ tool, input: { command: 'git commit -m x', workdir: linked } }), null, 'absolute workdir');
      assert.equal(await run({ tool, input: { command: 'git commit -m x', workdir: '../linked' } }), null, 'relative workdir');
      assert.equal(await run({ tool, input: { command: 'git commit -m x', cwd: linked } }), null, 'cwd alias');
      assert.match(await run({ tool, input: { command: 'git commit -m x' } }), /^\[dfwsc-safety:worktree\] Mutating Git commands must run in a linked worktree/);
      assert.match(await run({ tool, input: { command: 'git commit -m x', workdir: primary } }), /dfwsc-safety:worktree/);
    }
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('edit/write: path or filePath is gated; patch paths come from patchText', async () => {
  const { base, primary, linked } = fixture();
  try {
    const run = await harness(primary);
    for (const tool of ['edit', 'write']) {
      for (const key of ['path', 'filePath']) {
        assert.equal(await run({ tool, input: { [key]: join(linked, 'a.txt') } }), null, `${tool} ${key} linked`);
        assert.match(await run({ tool, input: { [key]: join(primary, 'a.txt') } }), /^\[dfwsc-safety:worktree\] File edits must run in a linked worktree/, `${tool} ${key} primary`);
      }
    }
    const patch = (file) => `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch\n`;
    assert.equal(await run({ tool: 'patch', input: { patchText: patch(join(linked, 'n.txt')) } }), null);
    assert.match(await run({ tool: 'patch', input: { patchText: patch(join(primary, 'n.txt')) } }), /dfwsc-safety:worktree/);
    assert.match(await run({ tool: 'patch', input: { patchText: patch('n.txt') } }), /dfwsc-safety:worktree/, 'relative resolves to session dir');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('malformed config: mutating git and gh pr are denied naming the config path; other commands pass', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-oc-bad-')));
  try {
    sh(base, 'init', '-q');
    mkdirSync(join(base, '.dfwsc'));
    writeFileSync(join(base, '.dfwsc/config.json'), '{ nope');
    const run = await harness(base);
    for (const command of ['git commit -m x', 'git push origin f', 'git stash', 'git branch -d x', 'git switch x', 'gh pr create']) {
      assert.match(await run({ tool: 'shell', input: { command } }), /^\[dfwsc-safety:config\] .*\.dfwsc\/config\.json/, command);
    }
    assert.match(await run({ tool: 'shell', input: { command: 'git branch -D x' } }), /dfwsc-safety:branch-delete/, 'static rule keeps precedence');
    for (const command of ['ls', 'git status', 'git diff', 'gh issue list']) assert.equal(await run({ tool: 'shell', input: { command } }), null, command);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('linked worktree as the session directory: config resolves from the main worktree and gates apply', async () => {
  const { base, linked, primary } = fixture();
  try {
    // config is only committed in primary; remove it from the linked tree to force the main-root fallback
    rmSync(join(linked, '.dfwsc'), { recursive: true, force: true });
    const run = await harness(linked);
    assert.match(await run({ tool: 'shell', input: { command: 'git push --force origin x' } }), /dfwsc-safety/);
    assert.match(await run({ tool: 'edit', input: { path: join(primary, 'a.txt') } }), /dfwsc-safety:worktree/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('config is resolved per event from the workdir and reloads when the file changes', async () => {
  const { base, primary, linked } = fixture();
  try {
    const run = await harness(base);
    assert.match(await run({ tool: 'shell', input: { command: 'git commit -m x', workdir: primary } }), /dfwsc-safety:worktree/);
    assert.equal(await run({ tool: 'shell', input: { command: 'git commit -m x', workdir: linked } }), null);
    writeFileSync(join(primary, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, safety: {} }));
    assert.equal(await run({ tool: 'shell', input: { command: 'git commit -m x', workdir: primary } }), null);
    writeFileSync(join(primary, '.dfwsc/config.json'), '{ nope');
    assert.match(await run({ tool: 'shell', input: { command: 'gh -R o/r pr create', workdir: primary } }), /malformed/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('no session directory and no workdir: falls back to process.cwd()', async () => {
  const { base, primary } = fixture();
  const before = process.cwd();
  try {
    process.chdir(primary);
    const run = await harness(undefined);
    assert.match(await run({ tool: 'shell', input: { command: 'git commit -m x' } }), /dfwsc-safety:worktree/);
  } finally { process.chdir(before); rmSync(base, { recursive: true, force: true }); }
});

// Static evaluation of the documented V2 rule semantics; runtime loading is proven separately.
const reviewerTemplate = readFileSync(join(import.meta.dirname, '../templates/.opencode/agents/dfwsc-reviewer.md'), 'utf8');

test('reviewer: default deny with only read, glob and grep allowed; .env reads denied', () => {
  const rules = agentPermissions(reviewerTemplate);
  assert.deepEqual(rules[0], { action: '*', resource: '*', effect: 'deny' });
  assert.deepEqual([...new Set(rules.filter((r) => r.effect === 'allow').map((r) => r.action))].sort(), ['glob', 'grep', 'read']);
  assert.deepEqual(reviewerPolicyProblems(rules), []);
  for (const [action, resource, expected] of REVIEWER_PROBES) assert.equal(permissionEffect(rules, action, resource), expected, `${action} ${resource}`);
});

test('reviewer: the previous deny-list policy left network, MCP, skill and Code Mode access open', () => {
  const previous = [
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'shell', resource: '*', effect: 'deny' },
    { action: 'question', resource: '*', effect: 'deny' },
    { action: 'subagent', resource: '*', effect: 'deny' },
  ];
  const problems = reviewerPolicyProblems(previous);
  for (const action of ['webfetch', 'execute', 'github_create_pull_request', 'skill']) {
    assert.ok(problems.some((p) => p.startsWith(`${action} `)), action);
  }
});

test('reviewer: frontmatter holds only description, mode and permissions; non-deny rules outside the allowlist are rejected', () => {
  assert.deepEqual(reviewerFrontmatterProblems(reviewerTemplate), []);
  const withKeys = reviewerTemplate.replace('mode: subagent\n', 'mode: subagent\npermission:\n  bash: allow\ntools:\n  bash: true\nprovider: x\n');
  assert.deepEqual(reviewerFrontmatterProblems(withKeys), [
    'unsupported frontmatter key permission',
    'unsupported frontmatter key tools',
    'pins provider; routing belongs in personal configuration',
  ]);
  // Duplicate permissions: the first block alone looks clean, so only the duplicate check catches it.
  const duplicate = reviewerTemplate.replace(/\n---\n/, '\npermissions:\n  - action: shell\n    resource: "*"\n    effect: allow\n---\n');
  assert.deepEqual(reviewerPolicyProblems(agentPermissions(duplicate)), []);
  assert.deepEqual(reviewerFrontmatterProblems(duplicate), ['duplicate frontmatter key permissions']);
  // OpenCode rejects bare model names, so even the Claude pin `Sonnet` is not allowed on its reviewer.
  assert.deepEqual(reviewerFrontmatterProblems(reviewerTemplate.replace('mode: subagent\n', 'mode: subagent\nmodel: Sonnet\n')), ['pins model; routing belongs in personal configuration']);
  assert.deepEqual(reviewerFrontmatterProblems(reviewerTemplate.replace('mode: subagent\n', 'mode: subagent\nmode: primary\n')), ['duplicate frontmatter key mode']);
  const base = agentPermissions(reviewerTemplate);
  const ask = [...base, { action: 'webfetch', resource: 'https://unprobed.invalid/*', effect: 'ask' }];
  assert.equal(permissionEffect(ask, 'webfetch', 'https://example.com/'), 'deny', 'no probe hits this resource');
  assert.deepEqual(reviewerPolicyProblems(ask), ['asks for webfetch https://unprobed.invalid/*']);
  const wildcardAction = [...base, { action: 're*', resource: '*', effect: 'allow' }];
  // Appended after the .env denies, it also reopens them, which the probes report.
  assert.deepEqual(reviewerPolicyProblems(wildcardAction), [
    'allows re* *',
    'read .env: expected deny, got allow',
    'read config/.env.production: expected deny, got allow',
  ]);
  assert.deepEqual(reviewerPolicyProblems([...base, { action: 'mcp_x', resource: '*', effect: 'deny' }]), [], 'extra denies are fine');
});

test('permission evaluation: base allow, last match wins, wildcards are whole-value', () => {
  assert.equal(permissionEffect([], 'shell', 'ls'), 'allow');
  const rules = [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: 'src/*', effect: 'allow' },
    { action: 'read', resource: 'src/secret?.txt', effect: 'ask' },
  ];
  assert.equal(permissionEffect(rules, 'read', 'src/a/b.js'), 'allow');
  assert.equal(permissionEffect(rules, 'read', 'src/secret1.txt'), 'ask');
  assert.equal(permissionEffect(rules, 'read', 'lib/src/a.js'), 'deny');
  assert.throws(() => agentPermissions('---\npermissions:\n  - action: edit\n    effect: maybe\n    resource: "*"\n---\n'), /Malformed/);
});

test('reviewer: the installer writes the template byte-for-byte; doctor fails on a loosened or missing copy', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-oc-rev-')));
  const installed = join(root, '.opencode/agents/dfwsc-reviewer.md');
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node -e ""' } }));
    assert.equal(installProject(root).ok, true);
    assert.equal(readFileSync(installed, 'utf8'), reviewerTemplate);
    assert.deepEqual(reviewerPolicyProblems(agentPermissions(readFileSync(installed, 'utf8'))), []);
    assert.equal(doctorProject(root).ok, true);

    writeFileSync(installed, reviewerTemplate.replace(/\n---\n/, '\n  - action: shell\n    resource: "*"\n    effect: allow\n---\n'));
    const loosened = doctorProject(root).checks.find((c) => c.name === 'managed files');
    assert.equal(loosened.ok, false);
    assert.match(loosened.detail, /\.opencode\/agents\/dfwsc-reviewer\.md/);
    assert.equal(installProject(root).ok, false, 'init refuses to overwrite the modified copy');

    rmSync(installed);
    const missing = doctorProject(root);
    assert.equal(missing.ok, false);
    assert.match(missing.checks.find((c) => c.name === 'managed files').detail, /dfwsc-reviewer\.md/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('patch: every path, including Move to targets, is resolved against cwd', () => {
  const patchText = '*** Begin Patch\n*** Add File: n.txt\n*** Update File: a.txt\n*** Move to: moved/b.txt\n@@\n-a\n+b\n*** Delete File: /abs/c.txt\n*** End Patch\n';
  assert.deepEqual(patchFilePaths(patchText, '/w'), ['/w/n.txt', '/w/a.txt', '/w/moved/b.txt', '/abs/c.txt']);
});

test('patch tool through the plugin still runs the edit gate on the first path', async () => {
  const { base, primary, linked } = fixture();
  try {
    const run = await harness(linked);
    const patchText = `*** Begin Patch\n*** Update File: ${join(primary, 'a.txt')}\n*** Move to: ${join(linked, 'b.txt')}\n@@\n-a\n+b\n*** End Patch\n`;
    assert.match(await run({ tool: 'patch', input: { patchText } }), /dfwsc-safety:worktree/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
