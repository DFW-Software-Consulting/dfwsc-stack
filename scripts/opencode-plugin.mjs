// DFWSC delivery bridge for OpenCode (V2 plugin API). Installed by `dfwsc init --hosts opencode` as
// .opencode/plugins/dfwsc-delivery/index.js. It holds no gate logic: each event is turned into the
// Claude-shaped payload the installed engine's response-hook.mjs reads, and its answer is applied.
//
// What OpenCode allows, and so what this gate is:
//  - the documented `prompt` and `context` hooks carry the gate's instructions into the model request;
//  - OpenCode has no blocking stop hook. The undocumented `experimental.idle` hook fires when a reply
//    ends, so a failed check queues a follow-up turn (ctx.session.synthetic) instead of vetoing the
//    reply. The re-prompt was observed working once on OpenCode 2.4.1 (non-interactive run,
//    2026-11-25), not elsewhere; the setup marker records whether the hook registered.
//  - a halt, an allow or an engine fault queues nothing: a fault must never trap the session in a loop.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const engineHook = '.dfwsc/engine/scripts/response-hook.mjs';
const markerPath = '.dfwsc/runtime/opencode-plugin.json';
const timeoutMs = 60000;
// Backstop on the re-prompt loop, whatever OpenCode does with the queued text: corrections in a row
// since the last prompt this plugin did not send itself.
const maxCorrections = 3;
// Most recent idle events kept in the load marker.
const maxIdleTrace = 5;

// Same lookup as the other hosts' bootstrap: the nearest ancestor holding the installed engine.
function projectRoot(start) {
  let directory = resolve(start ?? process.cwd());
  while (!existsSync(join(directory, engineHook))) {
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
  return directory;
}

// OpenCode runs plugins inside its own binary, where process.execPath is not node.
const nodeBinary = () => process.env.DFWSC_NODE || (/(?:^|[\\/])node(?:\.exe)?$/i.test(process.execPath) ? process.execPath : 'node');

// One engine call. Never throws: a fault comes back as { error }.
function callEngine(root, payload) {
  return new Promise(done => {
    let out = '', err = '', settled = false;
    const finish = value => { if (!settled) { settled = true; clearTimeout(timer); done(value); } };
    let child;
    try { child = spawn(nodeBinary(), [join(root, engineHook), 'opencode', '--project', root], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) { return done({ error: `response-hook: ${error.message}` }); }
    const timer = setTimeout(() => { child.kill(); finish({ error: `response-hook: timed out after ${timeoutMs / 1000}s` }); }, timeoutMs);
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('error', error => finish({ error: `response-hook: ${error.message}` }));
    child.on('close', code => {
      if (code !== 0) return finish({ error: `response-hook exited ${code}${err.trim() ? `: ${err.trim().slice(0, 300)}` : ''}` });
      try { finish({ output: JSON.parse(out.trim() || '{}') }); }
      catch { finish({ error: `response-hook: unreadable output: ${out.slice(0, 200)}` }); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

// The text of the newest assistant reply: its text parts, without reasoning or tool calls.
export function lastAssistantReply(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let index = list.length - 1; index >= 0; index--) {
    const message = list[index];
    if (message?.type !== 'assistant' && message?.role !== 'assistant') continue;
    const parts = Array.isArray(message.content) ? message.content : typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : [];
    const text = parts.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n').trim();
    return { id: message.id, text };
  }
  return null;
}

export default {
  id: 'dfwsc.delivery',
  async setup(ctx) {
    const directory = ctx?.location?.directory;
    // Looked up per call: the engine can be removed (uninstall) or added (init) while OpenCode runs.
    const findRoot = () => projectRoot(directory);
    const registrations = [];
    const gateContext = new Map();   // sessionID -> text for the model request
    const judged = new Map();        // sessionID -> id of the last reply sent to the gate
    const busy = new Set();
    const corrections = new Map();   // sessionID -> corrections queued since the last real user prompt
    const ownTexts = new Map();      // sessionID -> the correction texts this plugin queued in that stretch
    const marker = {};

    // Load marker for `dfwsc doctor`: written only inside a project that has DFWSC installed.
    const writeMarker = patch => {
      Object.assign(marker, patch);
      const root = findRoot();
      if (!root) return;
      try {
        const path = join(root, markerPath);
        mkdirSync(dirname(path), { recursive: true });
        const temporary = `${path}.${process.pid}.tmp`;
        writeFileSync(temporary, `${JSON.stringify(marker, null, 2)}\n`);
        renameSync(temporary, path);
      } catch { /* a marker that cannot be written is not worth breaking OpenCode for */ }
    };
    const register = async (name, callback) => {
      const registration = await ctx.session.hook(name, callback);
      if (registration) registrations.push(registration);
    };
    const fault = message => writeMarker({ lastError: message, lastErrorAt: new Date().toISOString() });

    try {
      writeMarker({ schemaVersion: 1, loadedAt: new Date().toISOString(), opencodeVersion: ctx?.app?.version ?? null, directory: directory ?? null, engine: Boolean(findRoot()), experimentalIdle: 'not registered' });

      await register('prompt', async event => {
        const sessionID = event?.sessionID;
        if (!sessionID || typeof event?.prompt?.text !== 'string') return;
        // Our own correction coming back through this hook is not a new user prompt: the engine still sees
        // it (so its budget works), but the plugin's count carries on.
        if (!ownTexts.get(sessionID)?.has(event.prompt.text)) { corrections.delete(sessionID); ownTexts.delete(sessionID); }
        try {
          const root = findRoot();
          if (!root) { gateContext.delete(sessionID); return; }
          const { output, error } = await callEngine(root, { hook_event_name: 'UserPromptSubmit', session_id: sessionID, cwd: root, prompt: event.prompt.text });
          if (error) throw new Error(error);
          const text = output?.hookSpecificOutput?.additionalContext;
          if (typeof text === 'string' && text) gateContext.set(sessionID, text); else gateContext.delete(sessionID);
          writeMarker({ lastPromptAt: new Date().toISOString() });
        } catch (error) {
          // Same as the other hosts: the request goes ahead, and the model is told the gate needs repair.
          fault(error.message);
          gateContext.set(sessionID, `DFWSC delivery gate could not prepare this request (${error.message}). Tell the user the DFWSC OpenCode plugin needs repair; this response cannot be certified until it is fixed.`);
        }
      });

      await register('context', event => {
        const text = gateContext.get(event?.sessionID);
        if (text && Array.isArray(event.system)) event.system.push({ type: 'text', text });
      });

      try {
        await register('experimental.idle', async event => {
          const sessionID = event?.sessionID;
          // OpenCode sends the running background jobs (shell, subagent, ...) as an array, [] when there are
          // none. Only a non-empty list means the turn has not truly ended; OpenCode triggers idle again when
          // it does. Anything else (undefined, null, a non-array) means judge now.
          const background = event?.background;
          const running = Array.isArray(background) && background.length > 0;
          // One trace entry per idle event, written at every exit: no path is silent. Lengths and kinds only,
          // never reply or prompt text.
          const trace = (outcome, patch = {}) => {
            const entry = { at: new Date().toISOString(), backgroundType: background === null ? 'null' : Array.isArray(background) ? 'array' : typeof background, backgroundLength: Array.isArray(background) ? background.length : null, outcome };
            writeMarker({ ...patch, lastIdleAt: entry.at, idles: [...(marker.idles ?? []), entry].slice(-maxIdleTrace) });
          };
          if (!sessionID) return trace('skipped:no-session');
          if (running) return trace('skipped:background-jobs');
          if (busy.has(sessionID)) return trace('skipped:busy');
          busy.add(sessionID);
          let correction = null, outcome = 'error';
          try {
            const reply = lastAssistantReply(await ctx.session.context({ sessionID }));
            if (!reply?.text) { outcome = 'skipped:no-reply'; return; }
            const root = findRoot();
            if (!root) { outcome = 'skipped:no-engine'; return; }
            // One reply is judged once, even if OpenCode reports the same idle twice.
            if (reply.id && judged.get(sessionID) === reply.id) { outcome = 'skipped:already-judged'; return; }
            if (reply.id) judged.set(sessionID, reply.id);
            const { output, error } = await callEngine(root, { hook_event_name: 'Stop', session_id: sessionID, cwd: root, last_assistant_message: reply.text });
            if (error) return fault(error);
            const decided = decision => writeMarker({ lastStopDecision: decision, lastStopDecisionAt: new Date().toISOString() });
            if (output?.decision === 'block' && typeof output.reason === 'string' && output.reason) {
              if ((corrections.get(sessionID) ?? 0) >= maxCorrections) { outcome = 'cap'; decided('cap'); return writeMarker({ lastHalt: `stopped after ${maxCorrections} corrections in a row without a new user prompt`, lastHaltAt: new Date().toISOString() }); }
              corrections.set(sessionID, (corrections.get(sessionID) ?? 0) + 1);
              if (!ownTexts.has(sessionID)) ownTexts.set(sessionID, new Set());
              ownTexts.get(sessionID).add(output.reason);
              correction = output.reason;
              outcome = 'block'; decided('block');
            } else if (output?.continue === false) { outcome = 'halt'; decided('halt'); writeMarker({ lastHalt: output.stopReason ?? 'halted', lastHaltAt: new Date().toISOString() }); }
            else { outcome = 'allow'; decided('allow'); }
          } catch (error) { fault(error.message); }
          finally { busy.delete(sessionID); trace(outcome); }
          // Queued after the guard is released: synthetic() may not settle until the follow-up turn is over,
          // and that turn's own idle must still be judged.
          if (correction) {
            writeMarker({ syntheticCalledAt: new Date().toISOString(), syntheticSettledAt: null, syntheticError: null });
            try { await ctx.session.synthetic({ sessionID, text: correction }); writeMarker({ syntheticSettledAt: new Date().toISOString() }); }
            catch (error) { fault(error.message); writeMarker({ syntheticSettledAt: new Date().toISOString(), syntheticError: String(error?.message ?? error).slice(0, 200) }); }
          }
        });
        writeMarker({ experimentalIdle: 'registered' });
      } catch (error) { writeMarker({ experimentalIdle: `failed: ${error.message}` }); }
    } catch (error) { fault(error.message); }

    return async () => { for (const registration of registrations.splice(0)) { try { await registration.dispose?.(); } catch { /* shutting down */ } } };
  }
};
