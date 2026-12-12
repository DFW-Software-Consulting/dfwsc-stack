// Copied into the user's stable launcher with this one value replaced by setup.
// Keep this file independent of the downloaded stack and its modules.
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { constants } from 'node:os';

const settings = /* DFWSC_SETTINGS */ null;

async function supervise(binary, args, options, markStarted) {
  const child = spawn(binary, args, options);
  let cancelled;
  let spawnFailed = false;
  if (markStarted) child.on('message', message => { if (message?.type === 'dfwsc-host-started') markStarted(); });
  const handlers = new Map(['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'].map(signal => [
    signal, () => {
      cancelled = signal;
      // A terminal interrupt reaches the whole foreground process group already.
      if (signal === 'SIGINT' && process.stdin.isTTY) return;
      try { child.kill(signal); } catch { /* already exited */ }
    },
  ]));
  for (const [signal, handler] of handlers) process.on(signal, handler);
  try {
    return await new Promise(resolve => {
      child.once('error', () => { spawnFailed = true; });
      // close follows drained IPC/stdio; exit can precede the startup marker.
      child.once('close', (code, signal) => resolve({ code: spawnFailed ? 1 : code, signal, cancelled }));
    });
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
}

if (settings) {
  process.env.DFWSC_UPDATE_HOME = settings.home;
  const args = process.argv.slice(2);
  if (args[0] !== 'launch') {
    const current = JSON.parse(readFileSync(`${settings.home}/current.json`, 'utf8'));
    await import(pathToFileURL(`${current.directory}/bin/dfwsc-stack.mjs`).href);
  } else {
    const host = args[1];
    const original = settings.hosts[host];
    if (!original || args[2] !== '--') throw new Error('Unknown host or invalid launch arguments.');
    let started = false;
    let result;
    try {
      const current = JSON.parse(readFileSync(`${settings.home}/current.json`, 'utf8'));
      result = await supervise(process.execPath, [`${current.directory}/bin/dfwsc-stack.mjs`, ...args], {
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: process.env,
      }, () => { started = true; });
    } catch { /* missing or damaged pointer: use the captured original binary */ }
    const cancelled = result?.cancelled
      ?? (!started && ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'].includes(result?.signal) ? result.signal : null);
    if (!started && !cancelled) {
      console.error('[dfwsc-stack] Updater unavailable; launching the original host.');
      result = await supervise(original, args.slice(3), { stdio: 'inherit', env: process.env });
    }
    const signal = cancelled ?? result.signal;
    if (signal) {
      process.exitCode = 128 + (constants.signals[signal] ?? 1);
      process.kill(process.pid, signal);
    } else process.exitCode = result.code ?? 1;
  }
}
