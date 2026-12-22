#!/usr/bin/env node

import process from 'node:process';
import { doctorProject, installProject, uninstallProject, verifyProject } from '../scripts/install.mjs';
import { preflightProject } from '../scripts/preflight.mjs';
import { rollbackProject } from '../scripts/recovery.mjs';
import { prReady } from '../scripts/pr-ready.mjs';
import { unknownAttribution } from '../scripts/attribution.mjs';
import { statusProject } from '../scripts/status.mjs';
import { launchHost, prelaunch, refreshUpdates, setupUpdates, defaultHome } from '../scripts/updates.mjs';
import { inspectUpstreams, advanceBaseline, markdown as upstreamMarkdown } from '../scripts/upstream-watch.mjs';

function usage() {
  return `DFWSC Stack

Usage:
  dfwsc-stack setup-launchers
  dfwsc-stack update
  dfwsc-stack launch <opencode|claude|codex|omp> -- [HOST ARGS...]
  dfwsc-stack init [--target PATH] [--dry-run]
  dfwsc-stack doctor [--target PATH]
  dfwsc-stack verify [--target PATH]
  dfwsc-stack verify-worktree [--target PATH]
  dfwsc-stack status [--target PATH] [--json]
  dfwsc-stack preflight [--target PATH] [--base REF]
  dfwsc-stack pr-ready --repo OWNER/REPO --pr NUMBER [--deck-id ID] [--coderabbit auto|required|off]
  dfwsc-stack rollback --operation UUID [--target PATH]
  dfwsc-stack uninstall [--target PATH] [--dry-run]
  dfwsc-stack upstream status [--target PATH] [--markdown]
  dfwsc-stack upstream diff [--target PATH] [--markdown] [--advance-baseline]`;
}

function parse(argv) {
  const [command = 'help', ...rest] = argv;
  const options = { target: process.cwd(), dryRun: false };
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
    else if (argument === '--json' && command === 'status') continue; // status always prints JSON
    else if (['--repo', '--pr', '--coderabbit', '--deck-id'].includes(argument)) {
      if (!rest[index + 1] || rest[index + 1].startsWith('--')) throw new Error(`${argument} requires a value.`);
      const key = argument === '--deck-id' ? 'deckId' : argument.slice(2);
      options[key] = rest[++index];
    }
    else if (argument === '--base') {
      if (!rest[index + 1]) throw new Error('--base requires a ref.');
      options.base = rest[++index];
    }
    else if (argument === '--operation') {
      if (!rest[index + 1]) throw new Error('--operation requires a UUID.');
      options.operation = rest[++index];
    }
    else if (argument === '--target') {
      if (!rest[index + 1]) throw new Error('--target requires a path.');
      options.target = rest[index + 1];
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }

  return { command, options };
}

function print(result) {
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

try {
  if (process.argv[2] === 'launch') {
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
