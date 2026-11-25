import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { digest } from '../scripts/response-gate.mjs';

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(source, 'bin/dfwsc.mjs');
const pluginSource = join(source, 'scripts/opencode-plugin.mjs');
const pluginPath = '.opencode/plugins/dfwsc-delivery/index.js';
const reply = 'The requested change is verified.\n\n| Check | Result |\n| --- | --- |\n| Tests | Passed |\n\nSay expand for details.';

// A disposable git project, as a user's repository would be.
function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-opencode-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
  return root;
}
function dfwsc(root, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args, '--project', root], { encoding: 'utf8' });
  let data = null; try { data = JSON.parse(result.stdout); } catch { /* not JSON */ }
  return { status: result.status, data, stdout: result.stdout, stderr: result.stderr };
}
function installed(t) {
  const root = project(t);
  const init = dfwsc(root, 'init', '--hosts', 'opencode');
  assert.equal(init.status, 0, init.stdout + init.stderr);
  return root;
}
// Every file outside .git, as a sorted listing: directories left empty do not count.
function files(root, directory = root) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(item => {
    if (item.name === '.git') return [];
    const path = join(directory, item.name);
    return item.isDirectory() ? files(root, path) : [relative(root, path)];
  }).sort();
}

test('init --hosts opencode installs an owned plugin, command, skill and engine; doctor is ok; uninstall restores the tree', t => {
  const root = project(t);
  const before = files(root);
  const init = dfwsc(root, 'init', '--hosts', 'opencode');
  assert.equal(init.status, 0, init.stdout + init.stderr);
  assert.deepEqual(init.data.hosts, ['opencode']);
  for (const path of [pluginPath, '.opencode/commands/dfwsc.md', '.agents/skills/dfwsc/SKILL.md', '.dfwsc/engine/scripts/response-hook.mjs', '.dfwsc/install-manifest.json']) assert.ok(existsSync(join(root, path)), path);
  assert.equal(existsSync(join(root, 'opencode.json')), false, 'the user\'s OpenCode config is never written');
  const manifest = JSON.parse(readFileSync(join(root, '.dfwsc/install-manifest.json'), 'utf8'));
  assert.match(manifest.files[pluginPath], /^[a-f0-9]{64}$/);
  assert.equal(manifest.files[pluginPath], digest(readFileSync(join(root, pluginPath))));
  assert.match(readFileSync(join(root, '.opencode/commands/dfwsc.md'), 'utf8'), /\$ARGUMENTS/);

  const doctor = dfwsc(root, 'doctor');
  assert.equal(doctor.status, 0, doctor.stdout);
  assert.equal(doctor.data.ok, true, JSON.stringify(doctor.data.checks));
  assert.ok(doctor.data.checks.every(check => check.ok), JSON.stringify(doctor.data.checks));
  const limitation = doctor.data.checks.find(check => check.name === 'opencode gate limitation');
  assert.match(limitation.detail, /re-prompt/i);
  assert.match(limitation.detail, /cannot (?:veto|block)/i);
  assert.match(limitation.detail, /experimental\.idle/);
  assert.match(doctor.data.checks.find(check => check.name === 'opencode plugin load').detail, /not (?:yet )?loaded/i);

  const removed = dfwsc(root, 'uninstall');
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.deepEqual(files(root), before);
});

test('doctor reports an edited plugin and uninstall refuses to delete it', t => {
  const root = installed(t);
  const path = join(root, pluginPath);
  writeFileSync(path, `${readFileSync(path, 'utf8')}\n// local edit\n`);
  const doctor = dfwsc(root, 'doctor');
  assert.equal(doctor.status, 1);
  assert.equal(doctor.data.ok, false);
  const plugin = doctor.data.checks.find(check => check.name === 'opencode plugin');
  assert.equal(plugin.ok, false);
  assert.match(plugin.detail, /modified/);
  const removed = dfwsc(root, 'uninstall');
  assert.match(JSON.stringify(removed.data.warnings), /Preserved modified file: \.opencode\/plugins\/dfwsc-delivery\/index\.js/);
  assert.ok(existsSync(path), 'an edited plugin is the user\'s file now');
  assert.match(readFileSync(path, 'utf8'), /local edit/);
});

test('doctor reports a missing and a stale plugin', t => {
  const root = installed(t);
  const path = join(root, pluginPath);
  const original = readFileSync(path);
  rmSync(path);
  const missing = dfwsc(root, 'doctor').data.checks.find(check => check.name === 'opencode plugin');
  assert.equal(missing.ok, false); assert.match(missing.detail, /missing/);
  // A plugin that matches the manifest but not this engine's copy is stale: rerun init.
  writeFileSync(path, original);
  const manifestPath = join(root, '.dfwsc/install-manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const old = Buffer.from(`${original}\n// older engine\n`);
  writeFileSync(path, old); manifest.files[pluginPath] = digest(old);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  const stale = dfwsc(root, 'doctor').data.checks.find(check => check.name === 'opencode plugin');
  assert.equal(stale.ok, false); assert.match(stale.detail, /out of date/);
});

test('hosts auto detects OpenCode from .opencode or opencode.json', async t => {
  const { detectHosts } = await import('../scripts/install.mjs');
  const a = project(t); mkdirSync(join(a, '.opencode')); assert.deepEqual(detectHosts(a), ['opencode']);
  const b = project(t); writeFileSync(join(b, 'opencode.json'), '{}'); assert.deepEqual(detectHosts(b), ['opencode']);
});

function hook(root, key, event, extra = {}) {
  const result = spawnSync(process.execPath, [join(root, '.dfwsc/engine/scripts/response-hook.mjs'), 'opencode', '--project', root], {
    input: JSON.stringify({ hook_event_name: event, session_id: key, cwd: root, ...extra }), encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
const keyFor = session => digest(`opencode:${session}`).slice(0, 32);

test('hook contract: prompt context, Stop blocks for missing evidence, then allows after packet --reviewed', t => {
  const root = installed(t);
  const session = 'ses_contract', key = keyFor(session);
  const prompt = hook(root, session, 'UserPromptSubmit', { prompt: 'Fix add()' });
  assert.match(prompt.hookSpecificOutput.additionalContext, /DFWSC delivery gate/);
  assert.match(prompt.hookSpecificOutput.additionalContext, new RegExp(`session ID: ${key}`));
  const blocked = hook(root, session, 'Stop', { last_assistant_message: reply });
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.reason, /Correction 1\/3/);
  const packet = dfwsc(root, 'packet', '--session', key, '--passed', 'add() returns the sum :: node --test passed', '--reviewed');
  assert.equal(packet.status, 0, packet.stdout + packet.stderr);
  assert.deepEqual(hook(root, session, 'Stop', { last_assistant_message: reply }), {});
  assert.equal(JSON.parse(readFileSync(join(root, `.dfwsc/runtime/${key}.state.json`), 'utf8')).lastDecision, 'ready');
});

test('a Cursor environment does not silence the OpenCode adapter', t => {
  const root = installed(t);
  const result = spawnSync(process.execPath, [join(root, '.dfwsc/engine/scripts/response-hook.mjs'), 'opencode', '--project', root], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'ses_env', cwd: root, prompt: 'hi' }), encoding: 'utf8', env: { ...process.env, CURSOR_PROJECT_DIR: root }
  });
  assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /DFWSC delivery gate/);
});

// ---- the plugin, driven through a fake OpenCode context ----
async function load(root, { failIdle = false, version = '2.4.1', onSynthetic = null } = {}) {
  const { default: plugin } = await import(`${pathToFileURL(pluginSource).href}?${Math.random()}`);
  const hooks = {}, synthetic = [];
  let messages = [];
  const ctx = {
    app: { version },
    location: { directory: root },
    session: {
      hook: async (name, callback) => {
        if (failIdle && name === 'experimental.idle') throw new Error('unknown hook experimental.idle');
        hooks[name] = callback; return { dispose: async () => { delete hooks[name]; } };
      },
      context: async () => messages,
      synthetic: async input => { synthetic.push(input); if (onSynthetic) await onSynthetic(input, hooks); return {}; }
    }
  };
  await plugin.setup(ctx);
  return { plugin, hooks, synthetic, say: (text, id = `msg_${Math.random()}`) => { messages = [{ type: 'user', id: 'u1', content: [{ type: 'text', text: 'go' }] }, { type: 'assistant', id, content: [{ type: 'reasoning', text: 'hmm' }, { type: 'text', text }] }]; } };
}
const marker = root => JSON.parse(readFileSync(join(root, '.dfwsc/runtime/opencode-plugin.json'), 'utf8'));

test('plugin identity and setup marker', async t => {
  const root = installed(t);
  const { plugin } = await load(root);
  assert.equal(plugin.id, 'dfwsc.delivery');
  assert.equal(typeof plugin.setup, 'function');
  const written = marker(root);
  assert.equal(written.opencodeVersion, '2.4.1');
  assert.equal(written.experimentalIdle, 'registered');
  assert.ok(Number.isFinite(Date.parse(written.loadedAt)));
  // The installed copy is the same plugin, behind the lint-exempt header every installed script gets.
  assert.equal(readFileSync(join(root, pluginPath), 'utf8'), `/* eslint-disable */\n${readFileSync(pluginSource, 'utf8')}`);
});

test('plugin: prompt submit injects the gate context into the model request', async t => {
  const root = installed(t);
  const { hooks } = await load(root);
  const draft = { sessionID: 'ses_ctx', prompt: { text: 'Build the thing' } };
  await hooks.prompt(draft);
  assert.equal(draft.prompt.text, 'Build the thing', 'the user\'s words are never rewritten');
  const request = { sessionID: 'ses_ctx', system: [{ type: 'text', text: 'base' }] };
  await hooks.context(request);
  assert.equal(request.system.length, 2);
  assert.match(request.system[1].text, /DFWSC delivery gate/);
  const other = { sessionID: 'ses_other', system: [] };
  await hooks.context(other);
  assert.deepEqual(other.system, [], 'another session gets nothing');
});

test('plugin: idle after an unevidenced reply queues the correction; an evidenced reply does not', async t => {
  const root = installed(t);
  const { hooks, synthetic, say } = await load(root);
  const sessionID = 'ses_idle', key = keyFor(sessionID);
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  say(reply, 'msg_1');
  await hooks['experimental.idle']({ sessionID, background: [] });
  assert.equal(synthetic.length, 1);
  assert.equal(synthetic[0].sessionID, sessionID);
  assert.match(synthetic[0].text, /Correction 1\/3/);
  assert.equal(marker(root).experimentalIdle, 'registered');

  const packet = dfwsc(root, 'packet', '--session', key, '--passed', 'add() returns the sum :: node --test passed', '--reviewed');
  assert.equal(packet.status, 0, packet.stdout + packet.stderr);
  say(reply, 'msg_2');
  await hooks['experimental.idle']({ sessionID, background: [] });
  assert.equal(synthetic.length, 1, 'an evidenced reply is left alone');
  assert.equal(JSON.parse(readFileSync(join(root, `.dfwsc/runtime/${key}.state.json`), 'utf8')).lastDecision, 'ready');
});

test('plugin: background idles, empty replies and a repeated idle for the same message do nothing more', async t => {
  const root = installed(t);
  const { hooks, synthetic, say } = await load(root);
  const sessionID = 'ses_quiet';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  say(reply, 'msg_1');
  await hooks['experimental.idle']({ sessionID, background: [{ type: 'shell', id: 'job_1' }] });
  assert.equal(synthetic.length, 0);
  say('', 'msg_empty');
  await hooks['experimental.idle']({ sessionID, background: [] });
  assert.equal(synthetic.length, 0);
  say(reply, 'msg_3');
  await hooks['experimental.idle']({ sessionID, background: [] });
  await hooks['experimental.idle']({ sessionID, background: [] });
  assert.equal(synthetic.length, 1, 'one reply is judged once');
});

test('plugin: the gate halts after three corrections and then stops re-prompting', async t => {
  const root = installed(t);
  const { hooks, synthetic, say } = await load(root);
  const sessionID = 'ses_halt';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  for (let n = 1; n <= 5; n++) { say(reply, `msg_${n}`); await hooks['experimental.idle']({ sessionID, background: [] }); }
  assert.equal(synthetic.length, 3, 'three corrections, then NOT READY is final');
});

test('plugin: an engine failure never breaks the session', async t => {
  const root = installed(t);
  const { hooks, synthetic, say } = await load(root);
  writeFileSync(join(root, '.dfwsc/engine/scripts/response-hook.mjs'), 'process.exit(3);\n');
  const draft = { sessionID: 'ses_fail', prompt: { text: 'Fix add()' } };
  await hooks.prompt(draft);
  const request = { sessionID: 'ses_fail', system: [] };
  await hooks.context(request);
  assert.match(request.system[0].text, /could not prepare this request/);
  say(reply, 'msg_1');
  await hooks['experimental.idle']({ sessionID: 'ses_fail', background: [] });
  assert.equal(synthetic.length, 0);
  assert.match(marker(root).lastError, /response-hook/);
  // No engine at all: the project was uninstalled while OpenCode kept running.
  const bare = project(t);
  const loose = await load(bare);
  const bareDraft = { sessionID: 'ses_bare', prompt: { text: 'x' } };
  await loose.hooks.prompt(bareDraft);
  loose.say(reply, 'm');
  await loose.hooks['experimental.idle']({ sessionID: 'ses_bare', background: [] });
  assert.equal(loose.synthetic.length, 0);
  assert.equal(existsSync(join(bare, '.dfwsc')), false, 'nothing is written into a project without DFWSC');
});

test('plugin: a missing experimental.idle hook is recorded, not fatal', async t => {
  const root = installed(t);
  const { hooks } = await load(root, { failIdle: true });
  assert.equal(typeof hooks.prompt, 'function');
  assert.match(marker(root).experimentalIdle, /^failed: .*experimental\.idle/);
});

// The runner sends the running background jobs as an array: [] when there are none.
const idleOutcomes = root => (marker(root).idles ?? []).map(entry => entry.outcome);

test('plugin: idle with background [] (the real runner shape) judges the reply and queues the correction', async t => {
  const root = installed(t);
  const { hooks, synthetic, say } = await load(root);
  const sessionID = 'ses_empty_bg';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  say(reply, 'msg_1');
  await hooks['experimental.idle']({ sessionID, background: [] });
  assert.equal(synthetic.length, 1);
  assert.match(synthetic[0].text, /Correction 1\/3/);
  assert.deepEqual(idleOutcomes(root), ['block']);
  assert.ok(marker(root).lastIdleAt);
});

test('plugin: idle with running background jobs is not judged and is traced; the next empty idle is judged', async t => {
  const root = installed(t);
  const { hooks, synthetic, say } = await load(root);
  const sessionID = 'ses_bg_jobs';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  say(reply, 'msg_1');
  await hooks['experimental.idle']({ sessionID, background: [{ type: 'subagent', id: 'job_1' }] });
  assert.equal(synthetic.length, 0);
  const first = marker(root).idles[0];
  assert.equal(first.outcome, 'skipped:background-jobs');
  assert.equal(first.backgroundType, 'array');
  assert.equal(first.backgroundLength, 1);
  await hooks['experimental.idle']({ sessionID, background: [] });
  assert.equal(synthetic.length, 1, 'the idle after the jobs ended is judged');
  assert.deepEqual(idleOutcomes(root), ['skipped:background-jobs', 'block']);
  // undefined, null and a non-array never throw and mean judge now.
  for (const [n, background] of [[2, undefined], [3, null], [4, 'weird']]) {
    say(reply, `msg_${n}`);
    await hooks['experimental.idle']({ sessionID, background });
  }
  assert.equal(synthetic.length, 3, 'three corrections, then the engine halt: the last idle was judged too');
  assert.equal(marker(root).idles.at(-1).outcome, 'halt', 'the engine itself halts after its own three-correction budget');
  const types = marker(root).idles.slice(-3).map(entry => entry.backgroundType);
  assert.deepEqual(types, ['undefined', 'null', 'string']);
});

test('plugin: every early return in the idle handler leaves a trace outcome', async t => {
  const root = installed(t);
  const { hooks, say } = await load(root);
  const sessionID = 'ses_trace';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  await hooks['experimental.idle']({ background: [] });                                   // no session
  assert.deepEqual(idleOutcomes(root), ['skipped:no-session']);
  await hooks['experimental.idle']({ sessionID, background: [{ id: 'j' }] });             // background jobs
  say('', 'msg_empty');
  await hooks['experimental.idle']({ sessionID, background: [] });                        // no reply text
  say(reply, 'msg_1');
  await hooks['experimental.idle']({ sessionID, background: [] });                        // judged: block
  await hooks['experimental.idle']({ sessionID, background: [] });                        // same reply again
  assert.deepEqual(idleOutcomes(root), ['skipped:no-session', 'skipped:background-jobs', 'skipped:no-reply', 'block', 'skipped:already-judged']);

  // busy: an idle that arrives while the same session is still being judged.
  const slow = installed(t);
  const gate = await load(slow);
  await gate.hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  gate.say(reply, 'msg_b1');
  const first = gate.hooks['experimental.idle']({ sessionID, background: [] });
  await gate.hooks['experimental.idle']({ sessionID, background: [] });
  await first;
  assert.ok(idleOutcomes(slow).includes('skipped:busy'), idleOutcomes(slow).join());

  // no engine: the project lost its engine while OpenCode kept running; the outcome is kept and written later.
  const hookFile = join(root, '.dfwsc/engine/scripts/response-hook.mjs');
  const engine = readFileSync(hookFile);
  rmSync(hookFile);
  rmSync(join(root, '.dfwsc/engine'), { recursive: true, force: true });
  say(reply, 'msg_2');
  await hooks['experimental.idle']({ sessionID, background: [] });
  mkdirSync(dirname(hookFile), { recursive: true });
  writeFileSync(hookFile, engine);
  say(reply, 'msg_3');
  await hooks['experimental.idle']({ sessionID, background: [] });
  assert.ok(idleOutcomes(root).includes('skipped:no-engine'), idleOutcomes(root).join());
});

test('plugin: engine fault, allow, halt and cap each leave their outcome and the stop decision', async t => {
  const root = installed(t);
  const { hooks, say } = await load(root);
  const sessionID = 'ses_outcomes';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  const hookFile = join(root, '.dfwsc/engine/scripts/response-hook.mjs');
  const good = readFileSync(hookFile);
  writeFileSync(hookFile, 'process.exit(3);\n');
  say(reply, 'msg_e');
  await hooks['experimental.idle']({ sessionID, background: [] });
  writeFileSync(hookFile, good);
  assert.equal(idleOutcomes(root).at(-1), 'error');

  const packet = dfwsc(root, 'packet', '--session', keyFor(sessionID), '--passed', 'add() returns the sum :: node --test passed', '--reviewed');
  assert.equal(packet.status, 0, packet.stdout + packet.stderr);
  say(reply, 'msg_a');
  await hooks['experimental.idle']({ sessionID, background: [] });
  assert.equal(idleOutcomes(root).at(-1), 'allow');
  assert.equal(marker(root).lastStopDecision, 'allow');

  const capRoot = installed(t);
  alwaysBlockEngine(capRoot);
  const cap = await load(capRoot);
  await cap.hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  for (let n = 1; n <= 4; n++) { cap.say(reply, `c_${n}`); await cap.hooks['experimental.idle']({ sessionID, background: [] }); }
  assert.deepEqual(idleOutcomes(capRoot), ['block', 'block', 'block', 'cap']);

  const haltRoot = installed(t);
  writeFileSync(join(haltRoot, '.dfwsc/engine/scripts/response-hook.mjs'), "process.stdin.resume();process.stdin.on('data',()=>{});process.stdin.on('end',()=>process.stdout.write(JSON.stringify({ continue: false, stopReason: 'stop here' })));\n");
  const halt = await load(haltRoot);
  halt.say(reply, 'h_1');
  await halt.hooks['experimental.idle']({ sessionID, background: [] });
  assert.equal(idleOutcomes(haltRoot).at(-1), 'halt');
  assert.equal(marker(haltRoot).lastStopDecision, 'halt');
});

test('plugin: the synthetic call is traced, including its failure, and the idle trace stays bounded and free of text', async t => {
  const root = installed(t);
  const { hooks, say } = await load(root, { onSynthetic: () => { throw new Error('queue refused'); } });
  const sessionID = 'ses_syn';
  await hooks.prompt({ sessionID: sessionID, prompt: { text: 'SECRET-PROMPT-TEXT' } });
  say(`${reply}\nSECRET-REPLY-TEXT`, 'msg_1');
  await hooks['experimental.idle']({ sessionID, background: [] });
  let written = marker(root);
  assert.ok(Number.isFinite(Date.parse(written.syntheticCalledAt)));
  assert.equal(written.syntheticError, 'queue refused');
  assert.equal(written.lastStopDecision, 'block');
  for (let n = 0; n < 12; n++) await hooks['experimental.idle']({ sessionID, background: [{ id: 'j' }] });
  written = marker(root);
  assert.equal(written.idles.length, 5, 'only the most recent idle events are kept');
  assert.deepEqual(Object.keys(written.idles[0]).sort(), ['at', 'backgroundLength', 'backgroundType', 'outcome']);
  const text = readFileSync(join(root, '.dfwsc/runtime/opencode-plugin.json'), 'utf8');
  assert.doesNotMatch(text, /SECRET-REPLY-TEXT|SECRET-PROMPT-TEXT|Correction 1/);

  const ok = installed(t);
  const fine = await load(ok);
  await fine.hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  fine.say(reply, 'msg_1');
  await fine.hooks['experimental.idle']({ sessionID, background: [] });
  const settled = marker(ok);
  assert.ok(Number.isFinite(Date.parse(settled.syntheticCalledAt)));
  assert.ok(Number.isFinite(Date.parse(settled.syntheticSettledAt)));
  assert.equal(settled.syntheticError ?? null, null);
});

test('doctor: shows the gate activity line after an idle, and is all ok before any activity', async t => {
  const root = installed(t);
  const quiet = dfwsc(root, 'doctor');
  assert.equal(quiet.data.ok, true, JSON.stringify(quiet.data.checks));
  assert.match(quiet.data.checks.find(check => check.name === 'opencode gate activity').detail, /no idle event/i);
  const { hooks, say } = await load(root);
  assert.match(dfwsc(root, 'doctor').data.checks.find(check => check.name === 'opencode gate activity').detail, /no idle event/i);
  const sessionID = 'ses_doc';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  say(reply, 'msg_1');
  await hooks['experimental.idle']({ sessionID, background: [] });
  const after = dfwsc(root, 'doctor');
  assert.equal(after.data.ok, true, JSON.stringify(after.data.checks));
  const line = after.data.checks.find(check => check.name === 'opencode gate activity');
  assert.equal(line.ok, true);
  assert.match(line.detail, /idle event received/i);
  assert.match(line.detail, /last outcome: block/);
  assert.match(line.detail, /correction queued at \S+ and settled/);
});

// An engine that blocks every reply with a distinct reason, and answers every prompt with nothing: only the
// plugin's own backstop can end the loop.
function alwaysBlockEngine(root) {
  writeFileSync(join(root, '.dfwsc/engine/scripts/response-hook.mjs'), `
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const input = JSON.parse(readFileSync(0, 'utf8'));
const counter = ${JSON.stringify(join(root, 'stub-count'))};
const log = ${JSON.stringify(join(root, 'stub-events.log'))};
const n = (existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0) + (input.hook_event_name === 'Stop' ? 1 : 0);
writeFileSync(counter, String(n));
writeFileSync(log, (existsSync(log) ? readFileSync(log, 'utf8') : '') + input.hook_event_name + ':' + (input.prompt ?? '') + '\\n');
process.stdout.write(JSON.stringify(input.hook_event_name === 'Stop' ? { decision: 'block', reason: 'fix it ' + n } : {}));
`);
}

test('plugin backstop: synthetic text that never comes back through prompt stops after three corrections', async t => {
  const root = installed(t);
  alwaysBlockEngine(root);
  const { hooks, synthetic, say } = await load(root);
  const sessionID = 'ses_cap_a';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  for (let n = 1; n <= 6; n++) { say(reply, `msg_${n}`); await hooks['experimental.idle']({ sessionID, background: [] }); }
  assert.equal(synthetic.length, 3, 'three corrections, then nothing more is queued');
  const written = marker(root);
  assert.match(written.lastHalt, /correction/i);
  assert.ok(Number.isFinite(Date.parse(written.lastHaltAt)));
});

test('plugin backstop: synthetic text routed back through prompt is not a new user prompt and also stops', async t => {
  const root = installed(t);
  alwaysBlockEngine(root);
  const { hooks, synthetic, say } = await load(root, { onSynthetic: (input, hooks) => hooks.prompt({ sessionID: input.sessionID, prompt: { text: input.text } }) });
  const sessionID = 'ses_cap_b';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  for (let n = 1; n <= 6; n++) { say(reply, `msg_${n}`); await hooks['experimental.idle']({ sessionID, background: [] }); }
  assert.equal(synthetic.length, 3);
  const events = readFileSync(join(root, 'stub-events.log'), 'utf8');
  assert.equal((events.match(/UserPromptSubmit:fix it/g) ?? []).length, 3, 'the engine still sees every returned correction');
});

test('plugin backstop with the real engine: returned corrections keep the engine budget and it halts after three', async t => {
  const root = installed(t);
  const { hooks, synthetic, say } = await load(root, { onSynthetic: (input, hooks) => hooks.prompt({ sessionID: input.sessionID, prompt: { text: input.text } }) });
  const sessionID = 'ses_cap_real';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  for (let n = 1; n <= 6; n++) { say(reply, `msg_${n}`); await hooks['experimental.idle']({ sessionID, background: [] }); }
  assert.equal(synthetic.length, 3);
  assert.match(synthetic[2].text, /Correction 3\/3/);
});

test('plugin backstop: a genuinely new user prompt resets the correction count', async t => {
  const root = installed(t);
  alwaysBlockEngine(root);
  const { hooks, synthetic, say } = await load(root);
  const sessionID = 'ses_cap_reset';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  for (let n = 1; n <= 4; n++) { say(reply, `a_${n}`); await hooks['experimental.idle']({ sessionID, background: [] }); }
  assert.equal(synthetic.length, 3);
  await hooks.prompt({ sessionID, prompt: { text: 'Now fix sub()' } });
  for (let n = 1; n <= 4; n++) { say(reply, `b_${n}`); await hooks['experimental.idle']({ sessionID, background: [] }); }
  assert.equal(synthetic.length, 6, 'three more corrections after the new prompt');
});

test('plugin: the busy guard is released before the correction is queued, so the corrected reply is judged', async t => {
  const root = installed(t);
  alwaysBlockEngine(root);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { hooks, synthetic, say } = await load(root, { onSynthetic: () => gate });
  const sessionID = 'ses_busy';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  say(reply, 'msg_1');
  const first = hooks['experimental.idle']({ sessionID, background: [] });
  for (const end = Date.now() + 15000; synthetic.length < 1 && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 20));
  // The follow-up turn ends while synthetic() is still pending.
  say(reply, 'msg_2');
  const second = hooks['experimental.idle']({ sessionID, background: [] });
  for (const end = Date.now() + 15000; synthetic.length < 2 && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(synthetic.length, 2, 'the next idle is judged although the first synthetic has not resolved');
  release(); await Promise.all([first, second]);
});

test('plugin: a halt is recorded in the marker and doctor shows the last halt and the last error', async t => {
  const root = installed(t);
  const { hooks, say } = await load(root);
  const sessionID = 'ses_doc';
  await hooks.prompt({ sessionID, prompt: { text: 'Fix add()' } });
  for (let n = 1; n <= 4; n++) { say(reply, `msg_${n}`); await hooks['experimental.idle']({ sessionID, background: [] }); }
  const halted = marker(root);
  assert.ok(halted.lastHalt && halted.lastHaltAt);
  writeFileSync(join(root, '.dfwsc/runtime/opencode-plugin.json'), `${JSON.stringify({ ...halted, lastError: 'response-hook exited 3', lastErrorAt: '2026-01-01T00:00:00.000Z' })}\n`);
  const doctor = dfwsc(root, 'doctor');
  assert.equal(doctor.data.ok, true, JSON.stringify(doctor.data.checks));
  const halt = doctor.data.checks.find(check => check.name === 'opencode last halt');
  const error = doctor.data.checks.find(check => check.name === 'opencode last error');
  assert.ok(halt.ok && /Informational/.test(halt.detail) && halt.detail.includes(halted.lastHalt));
  assert.ok(error.ok && /response-hook exited 3/.test(error.detail));
  const clean = installed(t);
  assert.equal(dfwsc(clean, 'doctor').data.checks.some(check => /^opencode last/.test(check.name)), false, 'nothing to report, nothing shown');
});

test('run start --session maps the native OpenCode session id to its gate key', t => {
  const root = installed(t);
  const session = 'ses_native', key = keyFor(session);
  hook(root, session, 'UserPromptSubmit', { prompt: 'Look into add()' });
  const started = dfwsc(root, 'run', 'start', '--goal', 'Look into add()', '--playbook', 'investigation', '--session', session);
  assert.equal(started.status, 0, started.stdout + started.stderr);
  const run = JSON.parse(readFileSync(join(root, `.dfwsc/runs/${started.data.runId}/state.json`), 'utf8'));
  assert.equal(run.session, key, 'the run is stored under the gate key, so the gate sees it');
  const next = dfwsc(root, 'run', 'next', '--session', session);
  assert.equal(next.data.runId, started.data.runId);
});

// ---- a real OpenCode process (never sends a prompt: `debug agents` only loads the project) ----
// Kill every process whose environment says HOME=<home> (they escape the host's process group, so /proc is the only
// reliable handle). Linux only; elsewhere there is nothing to scan.
function stopProcessesWithHome(home) {
  if (!existsSync('/proc/self/environ')) return;
  const needle = `\0HOME=${home}\0`;
  for (let pass = 0; pass < 20; pass++) {
    let found = 0;
    for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
      let environ;
      try { environ = readFileSync(`/proc/${pid}/environ`, 'latin1'); } catch { continue; }
      if (!environ.includes(needle)) continue;
      found++;
      try { process.kill(Number(pid), 'SIGKILL'); } catch { /* already exited */ }
    }
    if (!found) return;
  }
}
const binary = process.env.OPENCODE_BIN ?? join(homedir(), '.opencode/bin/opencode');
test('a real OpenCode process loads the installed plugin', { skip: process.env.DFWSC_TEST_OPENCODE !== '1' ? 'set DFWSC_TEST_OPENCODE=1 to run this check (it starts any MCP servers in your global OpenCode config)' : existsSync(binary) ? false : `OpenCode binary not found at ${binary}; set OPENCODE_BIN to run this check` }, t => {
  const root = installed(t);
  const home = mkdtempSync(join(tmpdir(), 'dfwsc-opencode-xdg-'));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: join(home, 'data'), XDG_STATE_HOME: join(home, 'state'), XDG_CACHE_HOME: join(home, 'cache'), XDG_CONFIG_HOME: join(home, 'config') };
  const result = spawnSync(binary, ['debug', 'agents', '--standalone'], { cwd: root, env, encoding: 'utf8', timeout: 90000 });
  // OpenCode starts the MCP servers of whatever global config it finds (npx/uvx, which install into the temp HOME) and
  // does not wait for them on exit. Left running they keep writing into `home` while the cleanup above removes it
  // (ENOTEMPTY), so stop everything still running with this HOME before the test returns.
  stopProcessesWithHome(home);
  assert.notEqual(result.error?.code, 'ETIMEDOUT', 'OpenCode did not finish loading the project within 90s');
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const written = marker(root);
  assert.equal(written.opencodeVersion, '2.4.1');
  assert.equal(written.experimentalIdle, 'registered');
  const doctor = dfwsc(root, 'doctor');
  assert.equal(doctor.data.ok, true);
  assert.match(doctor.data.checks.find(check => check.name === 'opencode plugin load').detail, /loaded by OpenCode 2\.4\.1/);
});
