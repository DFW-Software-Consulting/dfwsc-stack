import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { hookCommand } from '../scripts/host-config.mjs';
import { handle } from '../templates/.dfwsc/hooks/dfwsc-hook.mjs';
import { normalize as normalizeClaude } from '../templates/.dfwsc/hooks/adapters/claude.mjs';
import { normalize as normalizeCodex } from '../templates/.dfwsc/hooks/adapters/codex.mjs';

const hook = resolve(import.meta.dirname, '../templates/.dfwsc/hooks/dfwsc-hook.mjs');

function repo(config) {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-hook-'));
  spawnSync('git', ['init', '-q'], { cwd: root });
  if (config) {
    mkdirSync(join(root, '.dfwsc'));
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify(config));
  }
  return root;
}

function run(host, payload, cwd) {
  return spawnSync('node', [hook, host], { cwd, input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8' });
}

for (const host of ['claude', 'codex']) {
  test(`${host}: force push is denied with the host deny JSON`, () => {
    const root = repo();
    try {
      const result = run(host, {
        cwd: root, tool_name: 'Bash', tool_input: { command: 'git push --force origin feature' },
        hook_event_name: 'PreToolUse', session_id: 's1',
      }, root);
      assert.equal(result.status, 0, result.stderr);
      const out = JSON.parse(result.stdout);
      assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
      assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
      assert.match(out.hookSpecificOutput.permissionDecisionReason, /Force pushes/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test(`${host}: an ordinary command is allowed silently`, () => {
    const root = repo();
    try {
      const result = run(host, { cwd: root, tool_name: 'Bash', tool_input: { command: 'ls' }, hook_event_name: 'PreToolUse' }, root);
      assert.equal(result.status, 0);
      assert.equal(result.stdout, '');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test(`${host}: malformed input that mentions git fails closed, otherwise fails open`, () => {
    const root = repo();
    try {
      const closed = run(host, '{ not json git push', root);
      assert.equal(closed.status, 2);
      assert.match(closed.stderr, /dfwsc-hook/);
      const open = run(host, '{ not json', root);
      assert.equal(open.status, 0);
      assert.match(open.stderr, /dfwsc-hook/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test(`${host}: a thrown evaluator error exits 2 for git and 0 otherwise`, async () => {
    const evaluate = () => { throw new Error('boom'); };
    const git = await handle(host, JSON.stringify({ cwd: '/', tool_name: 'Bash', tool_input: { command: 'git status' }, hook_event_name: 'PreToolUse' }), { evaluate });
    assert.equal(git.code, 2);
    assert.match(git.stderr, /boom/);
    const other = await handle(host, JSON.stringify({ cwd: '/', tool_name: 'Bash', tool_input: { command: 'ls' }, hook_event_name: 'PreToolUse' }), { evaluate });
    assert.equal(other.code, 0);
    assert.match(other.stderr, /boom/);
  });

  test(`${host}: Stop block is emitted and stop_hook_active allows`, async () => {
    // the core's completion gate allows when stopHookActive is set; the fake mirrors that contract
    const evaluate = (event) => (event.stopHookActive
      ? { decision: 'allow', gate: null, reason: null }
      : { decision: 'block', gate: 'completion', reason: 'unverified changes' });
    const stop = { cwd: '/', hook_event_name: 'Stop', session_id: 's1' };
    const blocked = await handle(host, JSON.stringify(stop), { evaluate });
    assert.equal(blocked.code, 0);
    assert.deepEqual(JSON.parse(blocked.stdout), { decision: 'block', reason: 'unverified changes' });
    const active = await handle(host, JSON.stringify({ ...stop, stop_hook_active: true }), { evaluate });
    assert.equal(active.code, 0);
    assert.equal(active.stdout, '');
  });
}

for (const host of ['claude', 'codex']) {
  test(`${host}: delegation entrypoint notices the resolved model and denies incompatible overrides`, () => {
    const root = repo({ delegation: { tier: 'high' } });
    try {
      const [own, other] = host === 'claude' ? ['Fable', 'Astra'] : ['Astra', 'Fable'];
      const call = (dir, model) => run(host, {
        cwd: dir, tool_name: 'Agent', tool_input: { model, subagent_type: 'reviewer', prompt: 'review' },
        hook_event_name: 'PreToolUse', session_id: 's1',
      }, dir);
      const reason = out => JSON.parse(out.stdout).hookSpecificOutput.permissionDecisionReason;
      if (host === 'claude') {
        for (const model of [own, own.toLowerCase()]) {
          const allowed = call(root, model);
          assert.equal(allowed.status, 0, allowed.stderr);
          assert.match(allowed.stderr, new RegExp(`Delegating: reviewer → ${own} \\(high\\)`));
        }
      } else {
        // Codex runs only the bare standard slug: its high model is not runnable, written either way.
        for (const model of [own, own.toLowerCase()]) {
          const denied = call(root, model);
          assert.match(reason(denied), /high tier cannot run on Codex.*"Astra".*"gpt-5\.6-sol"/);
          assert.equal(denied.stderr, '');
        }
        // The same request is fine when the configured tier is standard and the model is the bare slug.
        const standardRoot = repo({ delegation: { tier: 'standard' } });
        try {
          const ok = call(standardRoot, 'gpt-5.6-sol');
          assert.equal(ok.stdout, '');
          assert.match(ok.stderr, /Delegating: reviewer → openai-codex\/gpt-5\.6-sol \(standard\)/);
        } finally { rmSync(standardRoot, { recursive: true, force: true }); }
        // Under an override to Fable, Codex's paired member Astra is still not runnable.
        const overrideRoot = repo({ delegation: { overrides: { reviewer: 'Fable' } } });
        try {
          assert.match(reason(call(overrideRoot, 'Astra')), /high tier cannot run on Codex.*"Astra"/);
        } finally { rmSync(overrideRoot, { recursive: true, force: true }); }
        // A bare small-tier slug is not runnable either.
        const smallRoot = repo({ delegation: { tier: 'small' } });
        try {
          const denied = call(smallRoot, 'subq-savant-1.4-free');
          assert.match(reason(denied), /small tier cannot run on Codex.*"opencode-go\/subq-savant-1\.4-free"/);
          assert.equal(denied.stderr, '');
        } finally { rmSync(smallRoot, { recursive: true, force: true }); }
      }
      const crossed = run(host, {
        cwd: root, tool_name: 'Agent', tool_input: { model: other.toLowerCase(), subagent_type: 'reviewer', prompt: 'review' },
        hook_event_name: 'PreToolUse', session_id: 's1',
      }, root);
      assert.match(JSON.parse(crossed.stdout).hookSpecificOutput.permissionDecisionReason, new RegExp(`"${other}" belongs to another host.*"${own}"`));
      const conflictRoot = repo({ delegation: { overrides: { 'openai-codex/gpt-5.6-sol': 'Fable' } } });
      try {
        const denied = run(host, {
          cwd: conflictRoot, tool_name: 'Agent', tool_input: { model: 'openai-codex/gpt-5.6-sol', subagent_type: 'reviewer' },
          hook_event_name: 'PreToolUse', session_id: 's1',
        }, conflictRoot);
        assert.equal(denied.status, 0, denied.stderr);
        assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, 'deny');
        assert.equal(denied.stderr, '');
      const unsupportedRoot = repo({ delegation: { overrides: { reviewer: 'Fable' } } });
      try {
        const unsupported = run(host, {
          cwd: unsupportedRoot, tool_name: 'Agent', tool_input: { model: 'gpt-4', subagent_type: 'reviewer' },
          hook_event_name: 'PreToolUse', session_id: 's1',
        }, unsupportedRoot);
        assert.equal(unsupported.status, 0, unsupported.stderr);
        assert.equal(JSON.parse(unsupported.stdout).hookSpecificOutput.permissionDecision, 'deny');
        assert.equal(unsupported.stderr, '');
        for (const model of [7, true, { name: 'Haiku' }, ['Haiku']]) {
          const nonString = run(host, {
            cwd: unsupportedRoot, tool_name: 'Agent', tool_input: { model, subagent_type: 'reviewer' },
            hook_event_name: 'PreToolUse', session_id: 's1',
          }, unsupportedRoot);
          assert.equal(nonString.status, 0, nonString.stderr);
          const output = JSON.parse(nonString.stdout).hookSpecificOutput;
          assert.equal(output.permissionDecision, 'deny', JSON.stringify(model));
          assert.match(output.permissionDecisionReason, /Unsupported requested model/);
        }
      } finally { rmSync(unsupportedRoot, { recursive: true, force: true }); }
      } finally { rmSync(conflictRoot, { recursive: true, force: true }); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test(`${host}: delegation override for an omitted model asks for the resolved model; tier conflicts and role-less requests behave`, () => {
    const root = repo({ delegation: { overrides: { reviewer: 'Fable' } } });
    try {
      const reason = out => JSON.parse(out.stdout).hookSpecificOutput.permissionDecisionReason;
      const omitted = run(host, { cwd: root, tool_name: 'Agent', tool_input: { subagent_type: 'reviewer' }, hook_event_name: 'PreToolUse', session_id: 's1' }, root);
      assert.match(reason(omitted), host === 'claude' ? /Resolved model cannot be enforced.*"Fable"/ : /high tier cannot run on Codex.*"Astra"/);
      const explicit = run(host, { cwd: root, tool_name: 'Agent', tool_input: { subagent_type: 'reviewer', model: 'fable' }, hook_event_name: 'PreToolUse', session_id: 's1' }, root);
      if (host === 'claude') {
        assert.equal(explicit.stdout, '');
        assert.match(explicit.stderr, /Delegating: reviewer → Fable \(high\)/);
      } else {
        assert.match(reason(explicit), /"Fable" belongs to another host.*high tier cannot run on Codex.*"Astra"/);
        assert.equal(explicit.stderr, '');
      }
      const hostOwn = host === 'claude' ? 'Sonnet' : 'gpt-5.6-sol';
      const roleless = run(host, { cwd: root, tool_name: 'Agent', tool_input: { model: hostOwn }, hook_event_name: 'PreToolUse', session_id: 's1' }, root);
      assert.equal(roleless.stdout, '');
      assert.match(roleless.stderr, host === 'claude' ? /Delegating: unspecified → Sonnet \(standard\)/ : /Delegating: unspecified → openai-codex\/gpt-5\.6-sol \(standard\)/);
    } finally { rmSync(root, { recursive: true, force: true }); }
    const tierRoot = repo({ delegation: { tier: 'high' } });
    try {
      const result = run(host, { cwd: tierRoot, tool_name: 'Agent', tool_input: { subagent_type: 'reviewer', model: 'Haiku' }, hook_event_name: 'PreToolUse', session_id: 's1' }, tierRoot);
      assert.match(JSON.parse(result.stdout).hookSpecificOutput.permissionDecisionReason, /configured high tier/);
    } finally { rmSync(tierRoot, { recursive: true, force: true }); }
  });

  test(`${host}: a model-less reviewer call resolves the host's pinned model; conflicts and other roles still deny`, () => {
    const pinned = host === 'claude' ? 'Sonnet' : 'openai-codex/gpt-5.6-sol';
    const decision = out => JSON.parse(out.stdout).hookSpecificOutput;
    const call = (root, input) => run(host, { cwd: root, tool_name: 'Agent', tool_input: input, hook_event_name: 'PreToolUse', session_id: 's1' }, root);
    const root = repo({ delegation: { tier: 'standard', fallback: ['small', 'high'] } });
    try {
      const omitted = call(root, { subagent_type: 'dfwsc-reviewer', prompt: 'review' });
      assert.equal(omitted.status, 0, omitted.stderr);
      assert.equal(omitted.stdout, '');
      assert.match(omitted.stderr, new RegExp(`Delegating: reviewer → ${pinned.replace(/[./]/g, '\\$&')} \\(standard\\)`));
      assert.equal(decision(call(root, { subagent_type: 'general-purpose' })).permissionDecision, 'deny');
      assert.equal(decision(call(root, { subagent_type: 'dfwsc-reviewer', model: 'Haiku' })).permissionDecision, 'deny');
      assert.equal(decision(call(root, { subagent_type: 'dfwsc-reviewer', model: 'gpt-4' })).permissionDecision, 'deny');
    } finally { rmSync(root, { recursive: true, force: true }); }
    const high = repo({ delegation: { tier: 'high' } });
    try {
      const own = host === 'claude' ? 'Fable' : 'Astra';
      const highHint = host === 'claude' ? new RegExp(`Resolved model cannot be enforced.*"${own}"`) : /high tier cannot run on Codex.*"Astra".*bare OpenAI slugs.*"gpt-5\.6-sol"/;
      assert.match(decision(call(high, { subagent_type: 'dfwsc-reviewer' })).permissionDecisionReason, highHint);
      // Model-less non-reviewer calls name the calling host's own model for the tier, never another host's.
      assert.match(decision(call(high, { subagent_type: 'general-purpose' })).permissionDecisionReason, host === 'claude' ? new RegExp(`request model "${own}" explicitly`) : highHint);
    } finally { rmSync(high, { recursive: true, force: true }); }
    const standard = repo({ delegation: { tier: 'standard' } });
    try {
      assert.match(decision(call(standard, { subagent_type: 'general-purpose' })).permissionDecisionReason, new RegExp(`request model "${(host === 'claude' ? pinned : 'gpt-5.6-sol').replace(/[./]/g, '\\$&')}" explicitly`));
    } finally { rmSync(standard, { recursive: true, force: true }); }
    const small = repo({ delegation: { tier: 'small' } });
    try {
      const hint = decision(call(small, { subagent_type: 'dfwsc-reviewer' })).permissionDecisionReason;
      assert.match(hint, host === 'claude' ? /"Haiku"/ : /small tier cannot run on Codex.*"opencode-go\/subq-savant-1\.4-free"/);
    } finally { rmSync(small, { recursive: true, force: true }); }
  });

  test(`${host}: an explicit model from the other side of a pair is denied with the host's pair as the hint`, () => {
    const root = repo({ delegation: { fallback: ['standard'] } });
    try {
      const reason = out => JSON.parse(out.stdout).hookSpecificOutput.permissionDecisionReason;
      const call = model => run(host, { cwd: root, tool_name: 'Agent', tool_input: { subagent_type: 'worker', model }, hook_event_name: 'PreToolUse', session_id: 's1' }, root);
      const cross = host === 'claude'
        ? { 'gpt-5.6-sol': /"openai-codex\/gpt-5\.6-sol" belongs to another host.*request model "Sonnet" explicitly/ }
        : { Sonnet: /"Sonnet" belongs to another host.*request model "gpt-5\.6-sol" explicitly/ };
      for (const [model, pattern] of Object.entries(cross)) {
        const denied = call(model);
        assert.match(reason(denied), pattern);
        assert.equal(denied.stderr, '');
      }
      if (host === 'codex') assert.match(reason(call('openai-codex/gpt-5.6-sol')), /cannot be enforced.*request model "gpt-5\.6-sol" explicitly/);
      const own = call(host === 'claude' ? 'Sonnet' : 'gpt-5.6-sol');
      assert.equal(own.stdout, '');
      assert.match(own.stderr, host === 'claude' ? /Delegating: worker → Sonnet \(standard\)/ : /Delegating: worker → openai-codex\/gpt-5\.6-sol \(standard\)/);
      // High and small models of the other host: Claude hints its own member; Codex has no runnable member for those tiers.
      assert.match(reason(call(host === 'claude' ? 'Astra' : 'Fable')), host === 'claude' ? /"Astra" belongs to another host.*request model "Fable" explicitly/ : /"Fable" belongs to another host.*high tier cannot run on Codex.*"Astra"/);
      assert.match(reason(call(host === 'claude' ? 'opencode-go/subq-savant-1.4-free' : 'Haiku')), host === 'claude' ? /request model "Haiku" explicitly/ : /small tier cannot run on Codex.*"opencode-go\/subq-savant-1\.4-free"/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test(`${host}: a configured override pairs to the host's member, so requesting it is never a deadlock`, () => {
    const reason = out => JSON.parse(out.stdout).hookSpecificOutput.permissionDecisionReason;
    const esc = text => text.replace(/[./]/g, '\\$&');
    // [configured override, the host's paired model as a request, the host's paired model as resolved]
    const [override, request, resolved] = host === 'claude' ? ['Astra', 'Fable', 'Fable'] : ['Sonnet', 'gpt-5.6-sol', 'openai-codex/gpt-5.6-sol'];
    const root = repo({ delegation: { override } });
    try {
      const call = input => run(host, { cwd: root, tool_name: 'Agent', tool_input: { subagent_type: 'worker', ...input }, hook_event_name: 'PreToolUse', session_id: 's1' }, root);
      // Model-less: the hint names the host's pair, and requesting exactly that is accepted.
      assert.match(reason(call({})), new RegExp(`request model "${esc(request)}" explicitly`));
      const accepted = call({ model: request });
      assert.equal(accepted.stdout, '');
      assert.match(accepted.stderr, new RegExp(`Delegating: worker → ${esc(resolved)}`));
      // The configured (other-host) spelling is cross-host, not a conflict, and hints the pair.
      assert.match(reason(call({ model: override })), new RegExp(`"${override}" belongs to another host.*request model "${esc(request)}" explicitly`));
      // A genuinely different model still conflicts.
      assert.match(reason(call({ model: host === 'claude' ? 'Haiku' : 'Fable' })), /conflicts with the configured delegation override/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test(`${host}: enabled false keeps delegation silent`, () => {
    const root = repo({ delegation: { enabled: false, tier: 'high' } });
    try {
      const result = run(host, {
        cwd: root, tool_name: 'Agent', tool_input: { model: 'Fable', subagent_type: 'reviewer' },
        hook_event_name: 'PreToolUse', session_id: 's1',
      }, root);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, '');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('claude adapter maps tools', () => {
  const base = { cwd: '/p', hook_event_name: 'PreToolUse' };
  assert.equal(normalizeClaude({ ...base, tool_name: 'Bash', tool_input: { command: 'ls' } }).kind, 'shell');
  const edit = normalizeClaude({ ...base, tool_name: 'Write', tool_input: { file_path: '/p/a.js' } });
  assert.equal(edit.tool, 'edit');
  assert.deepEqual(edit.input.paths, ['/p/a.js']);
  const read = normalizeClaude({ ...base, tool_name: 'Read', tool_input: { file_path: '/p/a.js', limit: 50 } });
  assert.equal(read.tool, 'read');
  assert.equal(read.input.limit, 50);
  const agent = normalizeClaude({ ...base, tool_name: 'Agent', tool_input: { prompt: 'x', model: 'haiku' } });
  assert.equal(agent.tool, 'subagent');
  assert.equal(agent.input.model, 'haiku');
  assert.equal(normalizeClaude({ ...base, tool_name: 'mcp__db__execute_sql', tool_input: { query: 'select 1' } }).tool, 'mcp__db__execute_sql');
});

test('codex adapter extracts apply_patch paths relative to cwd', () => {
  const patch = '*** Begin Patch\n*** Add File: src/new.js\n+x\n*** Update File: /abs/b.js\n@@\n-a\n+b\n*** Delete File: old.txt\n*** End Patch\n';
  const event = normalizeCodex({ cwd: '/p', tool_name: 'apply_patch', tool_input: { command: patch }, hook_event_name: 'PreToolUse', turn_id: 't' });
  assert.equal(event.tool, 'edit');
  assert.deepEqual(event.input.paths, ['/p/src/new.js', '/abs/b.js', '/p/old.txt']);
  assert.equal(event.input.path, '/p/src/new.js');
});

test('codex: apply_patch into a primary checkout is denied by the worktree gate', () => {
  const root = repo({ safety: { requireLinkedWorktree: true } });
  try {
    const result = run('codex', {
      cwd: root, tool_name: 'apply_patch', hook_event_name: 'PreToolUse',
      tool_input: { command: '*** Begin Patch\n*** Add File: a.txt\n+x\n*** End Patch\n' },
    }, root);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const host of ['claude', 'codex']) {
  test(`${host}: launch wrapper with the script missing blocks only git/gh`, () => {
    const root = mkdtempSync(join(tmpdir(), 'dfwsc-wrap-'));
    try {
      const command = hookCommand(host, 'PreToolUse');
      assert.match(command, /dfwsc-hook/);
      const env = { ...process.env, CLAUDE_PROJECT_DIR: root };
      const go = (cmd) => spawnSync('sh', ['-c', command], {
        cwd: root, env, encoding: 'utf8',
        input: JSON.stringify({ cwd: root, tool_name: 'Bash', tool_input: { command: cmd }, hook_event_name: 'PreToolUse' }),
      });
      const blocked = go('git push origin x');
      assert.equal(blocked.status, 2);
      assert.match(blocked.stderr, /dfwsc-hook/);
      assert.equal(go('ls').status, 0);
      assert.equal(spawnSync('sh', ['-c', hookCommand(host, 'Stop')], { cwd: root, env, input: '{"hook_event_name":"Stop"}', encoding: 'utf8' }).status, 0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('claude Stop through the real core: stop_hook_active allows, disabled completion allows', () => {
  const root = repo({ safety: { completion: { enabled: true, hosts: ['claude'] } } });
  try {
    const stop = { cwd: root, hook_event_name: 'Stop', session_id: 's', stop_hook_active: true };
    const result = run('claude', stop, root);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    const codexResult = run('codex', { ...stop, stop_hook_active: false }, root);
    assert.equal(codexResult.stdout, '');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- review findings A1-A6
function malformedRepo() {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-bad-'));
  spawnSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, '.dfwsc'));
  writeFileSync(join(root, '.dfwsc/config.json'), '{ not json');
  return root;
}

for (const host of ['claude', 'codex']) {
  test(`A1 ${host}: empty stdin on PreToolUse exits 2 with a reason; on Stop exits 0 with a warning`, () => {
    const root = repo();
    try {
      const closed = run(host, '', root);
      assert.equal(closed.status, 2);
      assert.match(closed.stderr, /dfwsc-hook: .*stdin/i);
      const stop = run(host, '{"hook_event_name":"Stop"', root);
      assert.equal(stop.status, 0);
      assert.match(stop.stderr, /dfwsc-hook/);
      const viaArg = spawnSync('node', [hook, host, 'Stop'], { cwd: root, input: '', encoding: 'utf8' });
      assert.equal(viaArg.status, 0);
      assert.match(viaArg.stderr, /dfwsc-hook/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test(`A3 ${host}: a Stop internal failure never exits 2, even when the payload mentions git`, async () => {
    const evaluate = () => { throw new Error('boom'); };
    const payload = { cwd: '/', hook_event_name: 'Stop', session_id: 's', last_assistant_message: 'ran git push and gh pr create' };
    const result = await handle(host, JSON.stringify(payload), { evaluate });
    assert.equal(result.code, 0);
    assert.match(result.stderr, /boom/);
    const garbled = await handle(host, '{"hook_event_name":"Stop", git push', { evaluate });
    assert.equal(garbled.code, 0);
  });

  test(`A2 ${host}: a malformed config denies mutating git and gh pr, allows the rest`, () => {
    const root = malformedRepo();
    try {
      const go = (command) => run(host, { cwd: root, tool_name: 'Bash', tool_input: { command }, hook_event_name: 'PreToolUse' }, root);
      const mutating = ['git commit -m x', 'git push origin f', 'git merge x', 'git rebase main', 'git reset HEAD~1', 'git cherry-pick abc',
        'git revert abc', 'git pull', 'git tag v1', 'git branch -d x', 'git checkout main', 'git switch main',
        'git stash', 'git am p.patch', 'git -C . commit -m x', 'gh pr view 3'];
      for (const command of mutating) {
        const result = go(command);
        assert.equal(result.status, 0, command);
        const out = JSON.parse(result.stdout || '{}');
        assert.equal(out.hookSpecificOutput?.permissionDecision, 'deny', command);
        assert.match(out.hookSpecificOutput.permissionDecisionReason, /\.dfwsc\/config\.json/, command);
      }
      // static rules keep precedence over the config deny for forced branch deletion
      const forced = JSON.parse(go('git branch -D x').stdout);
      assert.match(forced.hookSpecificOutput.permissionDecisionReason, /branch-delete/);
      for (const command of ['ls', 'git status', 'git diff', 'git log', 'git branch', 'git branch -a', 'gh issue list']) {
        const result = go(command);
        assert.equal(result.status, 0, command);
        assert.equal(result.stdout, '', command);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('A5 config resolves from a linked worktree, then the main worktree, then the project root', async () => {
  const { loadConfig } = await import('../templates/.dfwsc/hooks/lib/config.mjs');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-cfg-')));
  const sh = (cwd, ...args) => assert.equal(spawnSync('git', args, { cwd, encoding: 'utf8' }).status, 0, args.join(' '));
  try {
    const main = join(root, 'main');
    mkdirSync(main);
    sh(main, 'init', '-q');
    sh(main, 'config', 'user.name', 't');
    sh(main, 'config', 'user.email', 't@example.invalid');
    // config is NOT committed, so a fresh linked worktree does not contain it
    mkdirSync(join(main, '.dfwsc'));
    writeFileSync(join(main, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, marker: 'main' }));
    writeFileSync(join(main, 'a.txt'), 'a');
    sh(main, 'add', 'a.txt');
    sh(main, 'commit', '-q', '-m', 'x');
    const linked = join(root, 'linked');
    sh(main, 'worktree', 'add', '-q', '-b', 'feat', linked);
    assert.equal(loadConfig(linked, linked).value.marker, 'main');
    // a config inside the linked worktree wins
    mkdirSync(join(linked, '.dfwsc'));
    writeFileSync(join(linked, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, marker: 'linked' }));
    assert.equal(loadConfig(linked, linked).value.marker, 'linked');
    // project root is the last resort when git gives nothing
    const plain = join(root, 'plain');
    mkdirSync(join(plain, '.dfwsc'), { recursive: true });
    writeFileSync(join(plain, '.dfwsc/config.json'), JSON.stringify({ marker: 'plain' }));
    assert.equal(loadConfig(plain, plain).value.marker, 'plain');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('A5 config does not resolve from the parent of a bare repo common dir', async () => {
  const { loadConfig } = await import('../templates/.dfwsc/hooks/lib/config.mjs');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-cfg-bare-')));
  const sh = (cwd, ...args) => assert.equal(spawnSync('git', args, { cwd, encoding: 'utf8' }).status, 0, args.join(' '));
  try {
    const source = join(root, 'source');
    mkdirSync(source);
    sh(source, 'init', '-q');
    sh(source, 'config', 'user.name', 't');
    sh(source, 'config', 'user.email', 't@example.invalid');
    writeFileSync(join(source, 'a.txt'), 'a');
    sh(source, 'add', 'a.txt');
    sh(source, 'commit', '-q', '-m', 'x');
    sh(root, 'clone', '-q', '--bare', source, join(root, 'repo.git'));
    const linked = join(root, 'linked');
    sh(join(root, 'repo.git'), 'worktree', 'add', '-q', '-b', 'feat', linked);
    // an unrelated project's config next to the bare repo must not govern the worktree
    mkdirSync(join(root, '.dfwsc'));
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, marker: 'unrelated' }));
    assert.notEqual(loadConfig(linked, linked)?.value?.marker, 'unrelated');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const [host, normalize] of [['claude', normalizeClaude], ['codex', normalizeCodex]]) {
  test(`A6 ${host}: SessionStart maps to phase session-start`, () => {
    const event = normalize({ cwd: '/p', hook_event_name: 'SessionStart', session_id: 's1' });
    assert.equal(event.phase, 'session-start');
    assert.equal(event.sessionId, 's1');
  });
}

test('A6 core routes session-start to the completion snapshot so the first Stop can block (needs batch B)', () => {
  const root = repo({ safety: { completion: { enabled: true } } });
  try {
    const sh = (...args) => assert.equal(spawnSync('git', args, { cwd: root, encoding: 'utf8' }).status, 0);
    sh('config', 'user.name', 't');
    sh('config', 'user.email', 't@example.invalid');
    writeFileSync(join(root, 'a.txt'), 'a');
    sh('add', '.');
    sh('commit', '-q', '-m', 'x');
    const start = run('claude', { cwd: root, hook_event_name: 'SessionStart', session_id: 'sess' }, root);
    assert.equal(start.status, 0, start.stderr);
    assert.equal(start.stdout, '');
    writeFileSync(join(root, 'a.txt'), 'changed');
    const stop = run('claude', { cwd: root, hook_event_name: 'Stop', session_id: 'sess' }, root);
    assert.equal(stop.status, 0, stop.stderr);
    assert.equal(JSON.parse(stop.stdout).decision, 'block');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- cross-platform gate fixes
test('codex apply_patch: Move to targets are included in paths', () => {
  const patch = '*** Begin Patch\n*** Update File: a.js\n*** Move to: moved/b.js\n@@\n-a\n+b\n*** End Patch\n';
  const event = normalizeCodex({ cwd: '/p', tool_name: 'apply_patch', tool_input: { command: patch }, hook_event_name: 'PreToolUse' });
  assert.deepEqual(event.input.paths, ['/p/a.js', '/p/moved/b.js']);
});

test('malformed config: gh -R o/r pr create is denied', () => {
  const root = malformedRepo();
  try {
    for (const command of ['gh -R o/r pr create --title x', 'gh --repo o/r pr create', 'gh --hostname h pr create']) {
      const result = run('claude', { cwd: root, tool_name: 'Bash', tool_input: { command }, hook_event_name: 'PreToolUse' }, root);
      assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny', command);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Copy the shipped hooks dir, optionally break it, and run the entrypoint from the copy.
function brokenHooks(damage) {
  const dir = mkdtempSync(join(tmpdir(), 'dfwsc-boot-'));
  cpSync(resolve(import.meta.dirname, '../templates/.dfwsc/hooks'), join(dir, 'hooks'), { recursive: true });
  damage(join(dir, 'hooks'));
  return dir;
}
for (const [label, damage] of [
  ['a missing lib file', (h) => rmSync(join(h, 'lib/shell.mjs'))],
  ['a syntax error in lib', (h) => writeFileSync(join(h, 'lib/core.mjs'), 'export const = ;')],
  ['a missing adapter', (h) => rmSync(join(h, 'adapters/claude.mjs'))],
]) {
  test(`bootstrap: ${label} fails closed for git/gh and open for the rest and Stop`, () => {
    const dir = brokenHooks(damage);
    try {
      const entry = join(dir, 'hooks/dfwsc-hook.mjs');
      const go = (payload, ...args) => spawnSync('node', [entry, 'claude', ...args], { cwd: dir, input: JSON.stringify(payload), encoding: 'utf8' });
      const git = go({ cwd: dir, tool_name: 'Bash', tool_input: { command: 'git push origin x' }, hook_event_name: 'PreToolUse' });
      assert.equal(git.status, 2, git.stderr);
      assert.match(git.stderr, /dfwsc-hook/);
      const gh = go({ cwd: dir, tool_name: 'Bash', tool_input: { command: 'gh pr create' }, hook_event_name: 'PreToolUse' });
      assert.equal(gh.status, 2);
      const other = go({ cwd: dir, tool_name: 'Bash', tool_input: { command: 'ls' }, hook_event_name: 'PreToolUse' });
      assert.equal(other.status, 0);
      assert.match(other.stderr, /dfwsc-hook/);
      const stop = go({ cwd: dir, hook_event_name: 'Stop', last_assistant_message: 'git push' }, 'Stop');
      assert.equal(stop.status, 0);
      assert.match(stop.stderr, /dfwsc-hook/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

for (const host of ['claude', 'codex']) {
  test(`${host}: invalid delegation denies subagent requests but not unrelated git/gh commands; other invalid config still blocks them`, () => {
    const bad = repo({ schemaVersion: 1, delegation: { teir: 'high' } });
    const other = repo({ schemaVersion: 1, verification: 'nope' });
    try {
      const agent = run(host, { cwd: bad, tool_name: 'Agent', tool_input: { subagent_type: 'reviewer', prompt: 'x' }, hook_event_name: 'PreToolUse', session_id: 's1' }, bad);
      assert.equal(agent.status, 0, agent.stderr);
      const denied = JSON.parse(agent.stdout).hookSpecificOutput;
      assert.equal(denied.permissionDecision, 'deny');
      assert.match(denied.permissionDecisionReason, /Invalid delegation configuration: delegation\.teir.*run doctor/);
      for (const command of ['git add -A', 'gh pr view 1', 'git commit --allow-empty -m x']) {
        const shell = run(host, { cwd: bad, tool_name: 'Bash', tool_input: { command }, hook_event_name: 'PreToolUse', session_id: 's1' }, bad);
        assert.doesNotMatch(shell.stdout, /malformed/, command);
      }
      const still = run(host, { cwd: other, tool_name: 'Bash', tool_input: { command: 'git commit --allow-empty -m x' }, hook_event_name: 'PreToolUse', session_id: 's1' }, other);
      assert.match(JSON.parse(still.stdout).hookSpecificOutput.permissionDecisionReason, /malformed/);
    } finally { rmSync(bad, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
  });
}
