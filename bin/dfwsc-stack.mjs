#!/usr/bin/env node

import process from 'node:process';
import { doctorProject, installProject, uninstallProject, verifyProject } from '../scripts/install.mjs';
import { preflightProject } from '../scripts/preflight.mjs';
import { rollbackProject } from '../scripts/recovery.mjs';
import { prReady } from '../scripts/pr-ready.mjs';
import { prDraft } from '../scripts/pr-draft.mjs';
import { unknownAttribution } from '../scripts/attribution.mjs';
import { statusProject } from '../scripts/status.mjs';
import { launchHost, prelaunch, refreshUpdates, setupUpdates, defaultHome } from '../scripts/updates.mjs';
import { inspectUpstreams, advanceBaseline, markdown as upstreamMarkdown } from '../scripts/upstream-watch.mjs';
import { recordReview, readReview } from '../scripts/review-record.mjs';
import { prWatch } from '../scripts/pr-watcher.mjs';
import { listHandoffs, loadHandoff, saveHandoff } from '../scripts/handoff.mjs';
import { readFileSync } from 'node:fs';

function usage() {
  return `DFWSC Stack

Usage:
  dfwsc-stack setup-launchers
  dfwsc-stack update
  dfwsc-stack launch <opencode|claude|codex|omp> -- [HOST ARGS...]
  dfwsc-stack init [--target PATH] [--dry-run] [--omp-mode project]
  dfwsc-stack doctor [--target PATH]
  dfwsc-stack verify [--target PATH]
  dfwsc-stack verify-worktree [--target PATH]
  dfwsc-stack status [--target PATH] [--json]
  dfwsc-stack preflight [--target PATH] [--base REF]
  dfwsc-stack pr-ready --repo OWNER/REPO --pr NUMBER [--deck-id ID] [--coderabbit auto|required|off]
  dfwsc-stack pr-draft <status|record|ready|undo> --repo OWNER/REPO --pr NUMBER [--target PATH] [--confirmed (ready, undo)]
  dfwsc-stack rollback --operation UUID [--target PATH]
  dfwsc-stack uninstall [--target PATH] [--dry-run]
  dfwsc-stack upstream status [--target PATH] [--markdown]
  dfwsc-stack upstream diff [--target PATH] [--markdown] [--advance-baseline]
  dfwsc-stack review-record --verdict approved|rejected|blocked [--reason TEXT] [--finding TEXT]...
  dfwsc-stack review-status [--target PATH] [--json] [--mode worktree|publication]
  dfwsc-stack pr-watch <observe|wait|stop|status> --repo OWNER/REPO --pr NUMBER
  dfwsc-stack handoff save --kind plan|pause --name SLUG --from FILE [--target PATH]
  dfwsc-stack handoff list [--target PATH]
  dfwsc-stack handoff load --name ID [--target PATH]
  dfwsc-stack capabilities`;
}

function parse(argv) {
  const [command = 'help', ...rest] = argv;
  const options = { target: process.cwd(), dryRun: false };
  if (command === 'review-record' || command === 'review-status') {
    options.findings = [];
    options.reasons = [];
    options.mode = 'worktree';
  }
  if (command === 'pr-watch') {
    options.action = rest.shift();
    options.reset = false;
    if (!['observe', 'wait', 'stop', 'status'].includes(options.action)) throw new Error('pr-watch requires observe, wait, stop, or status.');
  }
  if (command === 'handoff') {
    options.action = rest.shift();
    const allowed = { save: ['--kind', '--name', '--from', '--target'], list: ['--target'], load: ['--name', '--target'] };
    if (!Object.hasOwn(allowed, options.action ?? '')) throw new Error('handoff requires save, list, or load.');
    for (let index = 0; index < rest.length; index += 2) {
      const argument = rest[index];
      if (!allowed[options.action].includes(argument)) throw new Error(`Unknown argument: ${argument}`);
      if (!rest[index + 1] || rest[index + 1].startsWith('--')) throw new Error(`${argument} requires a value.`);
      options[argument.slice(2)] = rest[index + 1];
    }
    return { command, options };
  }
  if (command === 'pr-draft') {
    options.action = rest.shift();
    const values = { '--repo': 'repo', '--pr': 'pr', '--target': 'target' };
    const allowed = { status: {}, record: {}, ready: { '--coderabbit': 'coderabbit', '--deck-id': 'deckId' }, undo: {} };
    if (!Object.hasOwn(allowed, options.action ?? '')) throw new Error('pr-draft requires status, record, ready, or undo.');
    Object.assign(values, allowed[options.action]);
    for (let index = 0; index < rest.length; index += 1) {
      const argument = rest[index];
      if (argument === '--confirmed' && ['ready', 'undo'].includes(options.action)) options.confirmed = true;
      else if (Object.hasOwn(values, argument)) {
        if (!rest[index + 1] || rest[index + 1].startsWith('--')) throw new Error(`${argument} requires a value.`);
        options[values[argument]] = rest[++index];
      } else throw new Error(`Unknown argument: ${argument}`);
    }
    if (!options.repo || options.pr == null) throw new Error('pr-draft requires --repo and --pr.');
    if (options.coderabbit && !['auto', 'required', 'off'].includes(options.coderabbit)) throw new Error('--coderabbit must be auto, required or off.');
    return { command, options };
  }
  if (command === 'upstream') {
    const subcommand = rest.shift() ?? 'status';
    options.upstreamCommand = subcommand;
    options.markdown = false;
    options.advanceBaseline = false;
    for (let index = 0; index < rest.length; index += 1) {
      const argument = rest[index];
      if (argument === '--markdown') options.markdown = true;
      else if (argument === '--advance-baseline') options.advanceBaseline = true;
      else if (argument === '--target') {
        if (!rest[index + 1]) throw new Error('--target requires a path.');
        options.target = rest[++index];
      } else throw new Error(`Unknown argument: ${argument}`);
    }
    if (!['status', 'diff'].includes(subcommand)) throw new Error(`Unknown upstream command: ${subcommand}`);
    if (subcommand === 'status' && options.advanceBaseline) throw new Error('--advance-baseline is only valid with upstream diff.');
    return { command, options };
  }

  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--omp-mode') {
      if (command !== 'init') throw new Error('--omp-mode is only valid with init.');
      if (rest[index + 1] !== 'project') throw new Error('--omp-mode accepts only the value "project".');
      options.ompMode = rest[++index];
    }
    else if (argument === '--json' && (command === 'status' || command === 'review-status')) continue;
    else if (argument === '--verdict') {
      if (!rest[index + 1]) throw new Error('--verdict requires a value.');
      options.verdict = rest[++index];
    } else if (argument === '--finding' || argument === '--reason') {
      if (!rest[index + 1] || rest[index + 1].startsWith('--')) throw new Error(`${argument} requires text.`);
      options[argument === '--finding' ? 'findings' : 'reasons'].push(rest[++index]);
    } else if (argument === '--reviewer') {
      if (!rest[index + 1]) throw new Error('--reviewer requires a name.');
      options.reviewer = rest[++index];
    }     else if (argument === '--mode') {
      if (!rest[index + 1] || rest[index + 1].startsWith('--')) throw new Error('--mode requires a value.');
      const mode = rest[++index];
      if (!['worktree', 'publication'].includes(mode)) throw new Error('--mode must be worktree or publication.');
      options.mode = mode;
    } else if (argument === '--timeout-ms' || argument === '--interval-ms') {
      if (!rest[index + 1] || rest[index + 1].startsWith('--')) throw new Error(`${argument} requires a number.`);
      const value = Number(rest[++index]);
      if (!Number.isInteger(value) || value < 0 || (argument === '--interval-ms' && value < 20)) throw new Error(`${argument} must be an integer${argument === '--interval-ms' ? ' >= 20' : ' >= 0'}.`);
      options[argument === '--timeout-ms' ? 'timeoutMs' : 'intervalMs'] = value;
    } else if (argument === '--reset') {
      if (command !== 'pr-watch' || options.action !== 'observe') throw new Error('--reset is only valid with pr-watch observe.');
      options.reset = true;
    } else if (['--repo', '--pr', '--coderabbit', '--deck-id'].includes(argument)) {
      if (!rest[index + 1] || rest[index + 1].startsWith('--')) throw new Error(`${argument} requires a value.`);
      const key = argument === '--deck-id' ? 'deckId' : argument.slice(2);
      options[key] = rest[++index];
    } else if (argument === '--base') {
      if (!rest[index + 1]) throw new Error('--base requires a ref.');
      options.base = rest[++index];
    } else if (argument === '--operation') {
      if (!rest[index + 1]) throw new Error('--operation requires a UUID.');
      options.operation = rest[++index];
    } else if (argument === '--target') {
      if (!rest[index + 1]) throw new Error('--target requires a path.');
      options.target = rest[++index];
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }

  if (command === 'review-record' && !options.verdict) throw new Error('--verdict is required.');
  if (command === 'pr-watch' && (!options.repo || options.pr == null)) throw new Error('pr-watch requires --repo and --pr.');
  if (command === 'pr-watch' && !/^[1-9]\d*$/.test(String(options.pr))) throw new Error('--pr must be a positive integer.');
  return { command, options };
}

function print(result, { fail = !result.ok } = {}) {
  console.log(JSON.stringify(result, null, 2));
  if (fail) process.exitCode = 1;
}

try {
  if (process.argv[2] === '--version' || process.argv[2] === '-v') {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(version);
  } else if (process.argv[2] === 'launch') {
    if (process.argv[4] !== '--') throw new Error('Use launch HOST -- [HOST ARGS...]');
    await launchHost(process.argv[3], process.argv.slice(5), { home: process.env.DFWSC_UPDATE_HOME ?? defaultHome() });
  } else if (process.argv[2] === 'prelaunch') {
    // Internal: run by the client wrappers before they start the client.
    prelaunch(process.argv[3], { home: process.env.DFWSC_UPDATE_HOME ?? defaultHome() });
  } else {
    const { command, options } = parse(process.argv.slice(2));
    if (command === 'setup-launchers') print(setupUpdates({ home: process.env.DFWSC_UPDATE_HOME ?? defaultHome() }));
    else if (command === 'update') print(refreshUpdates({ home: process.env.DFWSC_UPDATE_HOME ?? defaultHome(), force: true }));
    else if (command === 'init') print(installProject(options.target, options));
    else if (command === 'doctor') print(doctorProject(options.target));
    else if (command === 'verify') print(verifyProject(options.target));
    else if (command === 'verify-worktree') print(verifyProject(options.target, { worktree: true }));
    else if (command === 'status') print(statusProject(options.target));
    else if (command === 'preflight') print(preflightProject(options.target, options));
    else if (command === 'pr-ready') print(prReady({ ...options, cwd: options.target }));
    else if (command === 'pr-draft') print(prDraft(options));
    else if (command === 'review-record') print(recordReview(options.target, options));
    else if (command === 'review-status') {
      const result = readReview(options.target, { mode: options.mode });
      print(result, { fail: result.passing !== true });
    }
    else if (command === 'pr-watch') {
      const result = await prWatch(options);
      const normal = result.status === 'stopped' || (result.ok && !['not-found', 'unknown'].includes(result.status));
      print(result, { fail: !normal });
    } else if (command === 'handoff') {
      const handlers = { save: saveHandoff, list: listHandoffs, load: loadHandoff };
      print(handlers[options.action](options.target, options));
    } else if (command === 'capabilities') {
      const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
      print({ ok: true, command: 'capabilities', schemaVersion: 1, version, capabilities: ['review-record', 'review-status', 'pr-watch', 'handoff', 'pr-draft'] });
    }
    else if (command === 'rollback') print(rollbackProject(options.target, options.operation));
    else if (command === 'uninstall') print(uninstallProject(options.target, options));
    else if (command === 'upstream') {
      const report = options.upstreamCommand === 'diff' && options.advanceBaseline
        ? await advanceBaseline({ cwd: options.target, command: 'diff' })
        : await inspectUpstreams({ cwd: options.target, command: options.upstreamCommand });
      if (options.markdown) console.log(upstreamMarkdown(report));
      else console.log(JSON.stringify(report, null, 2));
      if (report.results.some((result) => ['auth-error', 'rate-limit', 'unavailable', 'partial'].includes(result.state))) process.exitCode = 1;
    }
    else {
      console.log(usage());
      if (!['help', '--help', '-h'].includes(command)) process.exitCode = 1;
    }
  }
} catch (error) {
  if (process.argv[2] === 'status') {
    console.log(JSON.stringify({ ok: false, command: 'status', error: error.message }, null, 2));
  } else if (process.argv[2] === 'pr-ready') {
    console.log(JSON.stringify({ ok: false, ready: false, missing: ['lookup-or-input-error'], attribution: unknownAttribution('GitHub lookup or attribution input was unavailable.'), error: error.message }, null, 2));
  } else if (['review-record', 'review-status', 'pr-watch', 'handoff', 'pr-draft', 'capabilities'].includes(process.argv[2])) {
    console.log(JSON.stringify({ ok: false, command: process.argv[2], error: error.message }, null, 2));
  } else if (process.argv[2] === 'upstream') {
    console.error(error.message);
    process.exitCode = 1;
  } else if (['launch', 'prelaunch'].includes(process.argv[2])) {
    console.error(error.message);
  } else {
    console.error(error.message);
    console.log(usage());
  }
  process.exitCode = 1;
}
