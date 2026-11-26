import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, mkdirSync, writeFileSync, renameSync, unlinkSync, rmdirSync, realpathSync } from 'node:fs';
import { dirname, resolve, relative, sep, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FOREIGN_GATE_DIRS } from './foreign-gates.mjs';
import { agentFiles, agentRoles } from './firm-agents.mjs';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version, files: releaseFiles } = JSON.parse(readFileSync(resolve(sourceRoot, 'package.json'), 'utf8'));
// Share npm's literal release selection; development directories never enter a project copy.
const engineFolders = new Set(['bin', 'scripts', 'skills', 'methods', 'catalog', 'docs', 'rules']);
const engineFiles = releaseFiles.filter(name => engineFolders.has(name.split('/')[0]));
const manifestPath = '.dfwsc/install-manifest.json';
const hostSpecs = {
  codex: { path: '.codex/hooks.json', events: ['UserPromptSubmit', 'Stop'], skills: '.agents/skills' },
  claude: { path: '.claude/settings.json', events: ['UserPromptSubmit', 'Stop'], skills: '.claude/skills', agents: '.claude/agents', files: { 'scripts/claude-hooks/dfwsc.mjs': 'scripts/claude-project-hook.mjs' } },
  // Cursor reads .agents/skills; its hooks need the response event to see the final text.
  cursor: { path: '.cursor/hooks.json', events: ['beforeSubmitPrompt', 'afterAgentResponse', 'stop'], skills: '.agents/skills', files: { '.cursor/rules/dfwsc-delivery.mdc': 'rules/dfwsc-delivery.mdc' } }
};
// OpenCode has no hook file to merge: its host is one owned plugin (and a command, since a skill is not
// a slash command there) that bridges to the engine. Hosts without a hook file have path null.
hostSpecs.opencode = { path: null, events: [], skills: '.agents/skills', agents: '.opencode/agents', files: { '.opencode/plugins/dfwsc-delivery/index.js': 'scripts/opencode-plugin.mjs', '.opencode/commands/dfwsc.md': 'rules/dfwsc-opencode-command.md' } };
const hostPaths = Object.fromEntries(Object.entries(hostSpecs).filter(([, spec]) => spec.path).map(([host, spec]) => [host, spec.path]));
const hookHosts = host => Boolean(hostSpecs[host]?.path);
const opencodePlugin = '.opencode/plugins/dfwsc-delivery/index.js';
// An agent-shaped manifest path never invalidates the manifest: manifest() keeps it as owned only for a shipped role on a
// safe path, otherwise sets it aside (never written, adopted or deleted; carried forward unchanged).
const agentShaped = /^\.(?:claude|opencode)\/agents\/dfwsc-([a-z0-9-]+)\.md$/;
const digest = value => createHash('sha256').update(value).digest('hex');
// A project's linter can reach DFWSC's files: ESLint flat config lints dot-folders such as
// .dfwsc/engine, and the Claude launcher sits in the project's scripts/. DFWSC's style is not the
// project's, so each installed script turns lint rules off for itself (after any shebang).
// An installed engine can install DFWSC elsewhere; its files already carry the header.
const lintExempt = (name, bytes) => {
  if (!/\.(?:mjs|cjs|js)$/.test(name)) return bytes;
  const source = bytes.toString('utf8');
  const shebang = source.startsWith('#!') ? source.slice(0, source.indexOf('\n') + 1) : '';
  const body = source.slice(shebang.length);
  return body.startsWith('/* eslint-disable */\n') ? bytes : Buffer.from(`${shebang}/* eslint-disable */\n${body}`);
};
const json = value => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const defaults = { schemaVersion: 1, verification: { commands: [] }, limits: { maxAttempts: 3, maxNoProgress: 2 } };
const noChecksWarning = 'No verification commands are configured. Code playbooks (feature, bug-fix, refactor, performance, verify, experience) refuse to start until .dfwsc/config.json lists the project\'s real checks; /dfwsc runs Setup to add them before the first run.';

function project(target) {
  const path = resolve(target);
  if (!existsSync(path) || !lstatSync(path).isDirectory()) throw new Error('Target must be an existing project directory.');
  return realpathSync(path);
}

// Never follow a destination symlink/junction or a path outside the requested project.
function safePath(root, name) {
  if (typeof name !== 'string' || name.includes('\\') || name.split('/').some(p => !p || p === '.' || p === '..')) throw new Error(`Unsafe managed path: ${name}`);
  const path = resolve(root, name);
  const rel = relative(root, path);
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || resolve(name) === name) throw new Error(`Path escapes project: ${name}`);
  let current = root;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    try { if (lstatSync(current).isSymbolicLink()) throw new Error(`Refusing symlink/junction: ${name}`); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return path;
}

function read(root, name) {
  const path = safePath(root, name);
  if (!existsSync(path)) return null;
  if (!lstatSync(path).isFile()) throw new Error(`Expected a file: ${name}`);
  return readFileSync(path);
}

function parse(buffer, name) {
  try { const value = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, '')); if (!object(value)) throw new Error(); return value; }
  catch { throw new Error(`Invalid JSON object: ${name}`); }
}

function validConfig(value) {
  if (value.schemaVersion !== 1 || !object(value.verification) || !Array.isArray(value.verification.commands) || !object(value.limits)) return false;
  return ['maxAttempts', 'maxNoProgress'].every(k => Number.isSafeInteger(value.limits[k]) && value.limits[k] > 0)
    && (value.limits.maxDurationMs === undefined || value.limits.maxDurationMs === null || (Number.isSafeInteger(value.limits.maxDurationMs) && value.limits.maxDurationMs > 0));
}

function manifest(root) {
  const bytes = read(root, manifestPath);
  if (!bytes) return null;
  const value = parse(bytes, manifestPath);
  if (value.schemaVersion !== 1 || value.owner !== 'dfwsc-stack' || !object(value.files) || !object(value.hooks)) throw new Error('Invalid DFWSC installation manifest.');
  const roles = agentRoles(); value.setAside = {};
  for (const [name, hash] of Object.entries(value.files)) {
    if (agentShaped.test(name)) {
      let owned = /^[a-f0-9]{64}$/.test(hash) && roles.includes(agentShaped.exec(name)[1]);
      if (owned) try { safePath(root, name); } catch { owned = false; }
      if (!owned) { value.setAside[name] = hash; delete value.files[name]; }
      continue;
    }
    if (!(name.startsWith('.dfwsc/engine/') || /^\.(?:agents|claude)\/skills\/dfwsc(?:-[a-z0-9-]+)?\//.test(name) || ['.dfwsc/config.json', '.dfwsc/.gitignore', '.cursor/rules/dfwsc-delivery.mdc', 'scripts/claude-hooks/dfwsc.mjs', opencodePlugin, '.opencode/commands/dfwsc.md'].includes(name)) || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid managed file in manifest.');
    safePath(root, name);
  }
  for (const [host, info] of Object.entries(value.hooks)) {
    if (!hostSpecs[host] || !object(info) || !object(info.entry) || !object(info.original)) throw new Error('Invalid host entry in manifest.');
  }
  // Entries are checked one by one when they are used (purge), so a bad one is skipped, not fatal.
  if (value.createdDirs !== undefined && !Array.isArray(value.createdDirs)) throw new Error('Invalid createdDirs in manifest.');
  return value;
}

function walk(directory, prefix = '') {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap(item => {
    if (item.isSymbolicLink()) throw new Error(`Distribution must not contain symlinks: ${item.name}`);
    const name = `${prefix}${item.name}`;
    if (item.isDirectory()) return walk(join(directory, item.name), `${name}/`);
    return item.isFile() ? [[name, readFileSync(join(directory, item.name))]] : [];
  });
}


function hookEntry(root, host) {
  // 60 seconds: the Stop path allows up to 17 s of git calls plus hashing, and a hook the host kills
  // never reaches the gate's own fail-closed handler.
  if (host === 'claude') return { hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/scripts/claude-hooks/dfwsc.mjs"', shell: 'bash', timeout: 60 }] };
  // A fixed bootstrap works in cmd and POSIX shells. Paths come from the host event,
  // never shell interpolation; clones and nested working directories need no reinstall.
  const bootstrap = `const f=require('node:fs'),p=require('node:path');const b=f.readFileSync(0);const i=JSON.parse(b.toString('utf8').replace(/^\\uFEFF/,''));let d=p.resolve(i.cwd||(i.workspace_roots||[])[0]||process.env.CLAUDE_PROJECT_DIR||process.env.CURSOR_PROJECT_DIR||process.cwd());while(!f.existsSync(p.join(d,'.dfwsc/engine/scripts/response-hook.mjs'))){const n=p.dirname(d);if(n===d)throw Error('DFWSC engine not found for hook project');d=n;}const r=require('node:child_process').spawnSync(process.execPath,[p.join(d,'.dfwsc/engine/scripts/response-hook.mjs'),'${host}','--project',d],{input:b,stdio:['pipe','inherit','inherit'],windowsHide:true});process.exit(r.status===null?1:r.status);`;
  const command = `node -e "${bootstrap}"`;
  // Cursor entries are flat; loop_limit allows three corrections plus the NOT READY notice.
  if (host === 'cursor') return { command, timeout: 60, loop_limit: 4 };
  return { hooks: [{ type: 'command', command, timeout: 60 }] };
}

function validateHooks(value, path, events = ['UserPromptSubmit', 'Stop']) {
  if (value.hooks !== undefined && !object(value.hooks)) throw new Error(`Invalid hooks object: ${path}`);
  for (const event of events) if (value.hooks?.[event] !== undefined && !Array.isArray(value.hooks[event])) throw new Error(`Invalid ${event} hook list: ${path}`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function removeOwnedEntry(entries, entry) {
  const index = entries.findLastIndex(value => same(value, entry));
  return index < 0 ? entries : entries.filter((_, position) => position !== index);
}

function referencesEngine(value) {
  if (Array.isArray(value)) return value.some(referencesEngine);
  if (!object(value)) return false;
  if (typeof value.command === 'string' && /scripts[\\/]claude-hooks[\\/]dfwsc\.mjs\b/i.test(value.command)) return true;
  if (typeof value.command === 'string' && /(?:^|[\\/])\.dfwsc[\\/]engine(?:[\\/]|\b)/i.test(value.command)) return true;
  // Relative commands may begin after a quote or executable, rather than a slash.
  if (typeof value.command === 'string' && /(?:^|[\s"'])\.dfwsc[\\/]engine(?:[\\/]|\b)/i.test(value.command)) return true;
  return Object.values(value).some(referencesEngine);
}

function commit(root, operations) {
  const originals = new Map();
  const createdDirectories = [];
  const applied = [];
  try {
    for (const op of operations) {
      const path = safePath(root, op.path);
      originals.set(op.path, read(root, op.path));
      let parent = dirname(path);
      const missing = [];
      while (parent !== root && !existsSync(parent)) { missing.push(parent); parent = dirname(parent); }
      for (const dir of missing.reverse()) { mkdirSync(dir); createdDirectories.push(dir); }
      if (op.content === null) unlinkSync(path);
      else {
        const temporary = `${path}.${randomUUID()}.tmp`;
        try { writeFileSync(temporary, op.content); renameSync(temporary, path); }
        finally { if (existsSync(temporary)) unlinkSync(temporary); }
      }
      applied.push(op.path);
    }
  } catch (error) {
    const failures = [];
    for (const name of applied.reverse()) {
      try { const bytes = originals.get(name); const path = safePath(root, name); if (bytes === null) unlinkSync(path); else writeFileSync(path, bytes); }
      catch (failure) { failures.push(`${name}: ${failure.message}`); }
    }
    for (const dir of createdDirectories.reverse()) { try { rmdirSync(dir); } catch { /* nonempty or already removed */ } }
    throw new Error(`${error.message}${failures.length ? `; rollback incomplete: ${failures.join('; ')}` : '; changes rolled back'}`);
  }
}

const legacyDurationMs = 900000;
function activeRuns(root) {
  const directory = join(root, '.dfwsc', 'runs');
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory()).filter(entry => {
    try { return JSON.parse(readFileSync(join(directory, entry.name, 'state.json'), 'utf8')).status === 'running'; } catch { return false; }
  }).map(entry => entry.name);
}

function result(action, root) { return { ok: true, action, projectRoot: root, hosts: [], changes: [], warnings: [], conflicts: [] }; }

// What shows another delivery gate governs this project: an installed gate (config.json or engine/) in
// one of its state directories, or a host hook command that points into one. An empty or unrelated
// directory of that name proves nothing. Returns the evidence found, or [].
function foreignGates(root) {
  const found = [];
  for (const dir of FOREIGN_GATE_DIRS) for (const part of ['config.json', 'engine']) if (existsSync(join(root, dir, part))) found.push(`${dir}/${part}`);
  const reaches = new RegExp(`(?:^|[^\\w.-])(?:${FOREIGN_GATE_DIRS.map(dir => dir.replace(/\./g, '\\.')).join('|')})[\\\\/]`);
  const commands = value => Array.isArray(value) ? value.flatMap(commands) : object(value) ? Object.entries(value).flatMap(([key, entry]) => key === 'command' && typeof entry === 'string' ? [entry] : commands(entry)) : [];
  for (const file of Object.values(hostPaths)) {
    const bytes = read(root, file);
    if (!bytes) continue;
    let texts; try { texts = commands(JSON.parse(bytes.toString('utf8'))); } catch { texts = [bytes.toString('utf8')]; }
    if (texts.some(text => reaches.test(text))) found.push(`a hook command in ${file}`);
  }
  return found;
}

export function installProject(target, { hosts = ['codex', 'claude'], dryRun = false } = {}) {
  let root = resolve(target);
  const out = result('install', root);
  try {
    root = project(target); out.projectRoot = root;
    if (!Array.isArray(hosts) || !hosts.length || hosts.some(h => !hostSpecs[h])) throw new Error('hosts must contain codex, claude, cursor, and/or opencode.');
    const foreign = foreignGates(root);
    if (foreign.length) throw new Error(`Another delivery gate already governs this project (found ${foreign.join(', ')}). Two delivery gates on one project conflict: each would run its own checks and hooks on the same work. Uninstall the other gate first, then run init again. Nothing was written.`);
    const old = manifest(root);
    const selected = [...new Set([...Object.keys(old?.hooks ?? {}), ...hosts])]; out.hosts = selected;
    const desired = new Map();
    for (const name of engineFiles) {
      const source = resolve(sourceRoot, name);
      const info = lstatSync(source);
      if (info.isSymbolicLink()) throw new Error(`Distribution must not contain symlinks: ${name}`);
      const entries = info.isDirectory() ? walk(source).map(([entry, bytes]) => [`${name}/${entry}`, bytes]) : [[name, readFileSync(source)]];
      for (const [entry, bytes] of entries) desired.set(`.dfwsc/engine/${entry}`, lintExempt(entry, bytes));
    }
    desired.set('.dfwsc/engine/README.md', readFileSync(resolve(sourceRoot, 'README.md')));
    desired.set('.dfwsc/engine/INSTALL.md', readFileSync(resolve(sourceRoot, 'INSTALL.md')));
    // The engine copy is a distributed copy of the code, so it carries the license its README links to.
    // A source without one (an older copy) still installs; the install test asserts this source ships it.
    if (existsSync(resolve(sourceRoot, 'LICENSE'))) desired.set('.dfwsc/engine/LICENSE', readFileSync(resolve(sourceRoot, 'LICENSE')));
    desired.set('.dfwsc/engine/package.json', json({ name: 'dfwsc-local-engine', version, private: true, type: 'module', files: engineFiles }));
    // ESLint 10 reads the config nearest each file, so this keeps a project's lint off the whole
    // engine without the unused-directive warnings the per-file headers can raise.
    desired.set('.dfwsc/engine/eslint.config.mjs', lintExempt('eslint.config.mjs', Buffer.from("// DFWSC's engine is not this project's source; the project's lint rules do not apply here.\nexport default [{ ignores: ['**/*'] }];\n")));
    const skills = walk(resolve(sourceRoot, 'skills'));
    if (!skills.some(([name]) => name.endsWith('/SKILL.md'))) throw new Error('Distribution has no skills.');
    for (const host of selected) for (const [name, bytes] of skills) {
      if (!/^dfwsc(?:-[a-z0-9-]+)?\//.test(name)) throw new Error(`Skill must use the DFWSC namespace: ${name}`);
      const adjusted = name.endsWith('.md') ? Buffer.from(bytes.toString('utf8').replace(/\.\.\/\.\.\/(docs|catalog|scripts|bin|methods|evals)\//g, '../../../.dfwsc/engine/$1/')) : bytes;
      desired.set(`${hostSpecs[host].skills}/${name}`, adjusted);
    }
    for (const host of selected) for (const [target, source] of Object.entries(hostSpecs[host].files ?? {})) desired.set(target, lintExempt(target, readFileSync(resolve(sourceRoot, source))));
    const config = read(root, '.dfwsc/config.json');
    if (config && !validConfig(parse(config, '.dfwsc/config.json'))) throw new Error('Invalid DFWSC project config schema.');
    if (!config) desired.set('.dfwsc/config.json', json(defaults));
    else if (!old) throw new Error('Unowned .dfwsc/config.json already exists; refusing to adopt or overwrite it.');
    desired.set('.dfwsc/.gitignore', Buffer.from('runtime/\nruns/\n'));
    const next = { schemaVersion: 1, owner: 'dfwsc-stack', version, files: {}, hooks: {} };
    const operations = [];
    for (const [name, content] of desired) {
      const current = read(root, name); const ownedHash = old?.files[name];
      if (current && (!ownedHash || digest(current) !== ownedHash)) out.conflicts.push({ path: name, reason: ownedHash ? 'Installed file was modified; preserve it and resolve before updating.' : 'Existing file is not owned by DFWSC.' });
      else if (!current || !current.equals(content)) operations.push({ path: name, content });
      next.files[name] = digest(content);
    }
    // Config is user-editable and preserved on update. Keep its original ownership hash.
    if (config && old?.files['.dfwsc/config.json']) next.files['.dfwsc/config.json'] = old.files['.dfwsc/config.json'];
    // Early installers wrote a 15-minute run limit into every new config. DFWSC no longer uses a
    // clock, so remove that exact legacy value on update. Never rewrite config under an active run:
    // the controller protects it, and changing it would halt the run.
    const parsedConfig = config ? parse(config, '.dfwsc/config.json') : null;
    if (old && parsedConfig?.limits?.maxDurationMs === legacyDurationMs) {
      if (activeRuns(root).length) out.warnings.push('Legacy 15-minute run limit (limits.maxDurationMs: 900000) left in place because a DFWSC run is active. Rerun this update after the run ends to remove it.');
      else {
        delete parsedConfig.limits.maxDurationMs;
        operations.push({ path: '.dfwsc/config.json', content: json(parsedConfig) });
        out.warnings.push('Removed the legacy 15-minute run limit (limits.maxDurationMs: 900000) from .dfwsc/config.json. Runs are now bounded by failed attempts, not time. Add limits.maxDurationMs back if you want a deadline.');
      }
    }
    for (const [name, hash] of Object.entries(old?.files ?? {})) if (!desired.has(name) && name !== '.dfwsc/config.json' && !agentShaped.test(name)) {
      const current = read(root, name);
      if (current && digest(current) === hash) operations.push({ path: name, content: null });
      else if (current) {
        next.files[name] = hash;
        if (/^\.(?:agents|claude)\/skills\/dfwsc-[^/]+\//.test(name)) out.conflicts.push({ path: name, reason: 'Customized legacy supporting skill. Preserve and migrate its changes to the internal methods before updating; no files changed.' });
        else out.warnings.push(`Preserved modified obsolete file: ${name}`);
      }
    }
    for (const host of selected) {
      if (!hookHosts(host)) { next.hooks[host] = old?.hooks[host] ?? { entry: { plugin: opencodePlugin }, original: { existed: false } }; continue; }
      const name = hostPaths[host]; const bytes = read(root, name); const value = bytes ? parse(bytes, name) : {};
      const events = hostSpecs[host].events; validateHooks(value, name, events);
      const prior = old?.hooks[host]; const entry = hookEntry(root, host);
      if ((value.hooks?.[host === 'cursor' ? 'stop' : 'Stop'] ?? []).some(item => !same(item, prior?.entry))) out.warnings.push(`${host}: existing Stop hooks preserved. If another hook owns reply formatting, set delivery.presentation to "project" in .dfwsc/config.json; DFWSC still checks controller completion.`);
      const original = prior?.original ?? { existed: Boolean(bytes), hooksExisted: Object.hasOwn(value, 'hooks'), versionExisted: Object.hasOwn(value, 'version'), events: Object.fromEntries(events.map(e => [e, Object.hasOwn(value.hooks ?? {}, e)])) };
      if (host === 'cursor') value.version ??= 1;
      value.hooks ??= {};
      for (const event of events) {
        const entries = value.hooks[event] ?? [];
        if (prior && !entries.some(e => same(e, prior.entry))) out.conflicts.push({ path: name, reason: `${event}: owned hook was removed or modified.` });
        value.hooks[event] = [...(prior ? removeOwnedEntry(entries, prior.entry) : entries), entry];
      }
      const content = json(value); if (!bytes || !bytes.equals(content)) operations.push({ path: name, content });
      next.hooks[host] = { entry, original };
    }
    // Specialists are a best-effort layer: a problem here is a warning, never a conflict or a failed install.
    const prior = Object.fromEntries(Object.entries(old?.files ?? {}).filter(([name]) => agentShaped.test(name)));
    const agentOps = []; const agentNext = {}; out.specialists = {}; const aside = Object.keys(old?.setAside ?? {});
    if (aside.length) out.warnings.push(`Specialist agent files left in place (not shipped or unsafe path): ${aside.join(', ')}`);
    for (const host of selected) {
      const dir = hostSpecs[host].agents; if (!dir) continue;
      const sp = out.specialists[host] = { installed: [], skipped: [] };
      const skip = (name, reason) => { sp.skipped.push({ name, reason }); out.warnings.push(`Specialist ${name} not installed for ${host}: ${reason}`); };
      let files; try { files = agentFiles(host); } catch (error) { skip('agents', `cannot render: ${error.message}`); for (const [t, h] of Object.entries(prior)) if (t.startsWith(`${dir}/`)) agentNext[t] = h; continue; }
      try { if (!files.length) throw new Error('no specialist roles shipped'); safePath(root, files[0][0]); } catch (error) { skip('agents', error.message); continue; }
      for (const [target, content] of files) {
        const name = basename(target, '.md');
        try {
          const current = read(root, target); const owned = prior[target]; const match = current?.equals(content);
          if (current && !match && !owned) skip(name, 'not owned by DFWSC; left untouched (delete it and rerun init to get the shipped one)');
          else if (current && !match && digest(current) !== owned) { skip(name, 'edited since install; kept as is (delete it and rerun init to get the shipped one)'); agentNext[target] = owned; }
          else { if (!match) agentOps.push({ path: target, content }); agentNext[target] = digest(content); sp.installed.push(name); }
        } catch (error) { skip(name, error.message); if (prior[target]) agentNext[target] = prior[target]; }
      }
    }
    const coreFiles = next.files;
    const manifestBytes = (entries, ops) => {
      next.files = Object.fromEntries(Object.entries({ ...old?.setAside, ...coreFiles, ...entries }).sort(([a], [b]) => a.localeCompare(b)));
      // Directories this install creates, worked out before anything is written (commit creates them
      // next). Kept as a union with the previous record so a repeat init, or init for another host,
      // never forgets one. Only `uninstall --purge` reads it.
      const missing = new Set();
      for (const name of [...ops.filter(op => op.content !== null).map(op => op.path), manifestPath]) {
        for (let parent = name.slice(0, Math.max(name.lastIndexOf('/'), 0)); parent; parent = parent.slice(0, Math.max(parent.lastIndexOf('/'), 0))) if (!existsSync(join(root, parent))) missing.add(parent);
      }
      const createdDirs = [...new Set([...(old?.createdDirs ?? []).filter(entry => typeof entry === 'string'), ...missing])].sort();
      delete next.createdDirs;
      if (createdDirs.length || old?.createdDirs) next.createdDirs = createdDirs;
      return json(next);
    };
    const oldBytes = read(root, manifestPath); const finalBytes = manifestBytes(agentNext, [...operations, ...agentOps]);
    const firstBytes = agentOps.length ? manifestBytes(prior, operations) : finalBytes;
    const record = bytes => (!oldBytes || !oldBytes.equals(bytes) ? [{ path: manifestPath, content: bytes }] : []);
    out.changes = [...operations, ...agentOps, ...record(finalBytes)].map(op => ({ path: op.path, action: op.content === null ? 'remove' : read(root, op.path) ? 'update' : 'create' }));
    out.ok = !out.conflicts.length; out.dryRun = dryRun;
    if (!(config ? parse(config, '.dfwsc/config.json') : defaults).verification.commands.length) out.warnings.push(noChecksWarning);
    out.warnings.push('Host hook trust and session reload are not verified. Restart/reload the host and check a real session.');
    if (out.ok && !dryRun) {
      // Core first, with a manifest that still holds only the prior agent entries; then each host's agent files;
      // then the final manifest. A host whose write fails is rolled back alone and keeps its prior entries.
      commit(root, [...operations, ...(agentOps.length ? record(firstBytes) : record(finalBytes))]);
      let final = finalBytes;
      for (const [host, sp] of Object.entries(out.specialists)) {
        const dir = `${hostSpecs[host].agents}/`; const ops = agentOps.filter(op => op.path.startsWith(dir)); if (!ops.length) continue;
        try { commit(root, ops); } catch (error) {
          // The manifest reverts to the prior entries, so only an agent it already recorded unchanged stays installed.
          const kept = n => prior[`${dir}${n}.md`] === agentNext[`${dir}${n}.md`] && !ops.some(op => op.path === `${dir}${n}.md`);
          sp.skipped.push(...sp.installed.filter(n => !kept(n)).map(name => ({ name, reason: `write failed: ${error.message}` }))); sp.installed = sp.installed.filter(kept);
          out.warnings.push(`Specialists not fully installed for ${host} (write failed, core install kept): ${error.message}`);
          out.changes = out.changes.filter(c => !c.path.startsWith(dir));
          const value = JSON.parse(final); const keep = Object.entries(value.files).filter(([n]) => !n.startsWith(dir)).concat(Object.entries({ ...old?.setAside, ...prior }).filter(([n]) => n.startsWith(dir)));
          value.files = Object.fromEntries(keep.sort(([x], [y]) => x.localeCompare(y)));
          if (value.createdDirs && !old?.createdDirs?.includes(dir.slice(0, -1))) value.createdDirs = value.createdDirs.filter(d => d !== dir.slice(0, -1));
          final = json(value);
        }
      }
      // If this write fails the agent files stand unrecorded; the next init adopts them (bytes equal the render) and records them.
      if (agentOps.length && !firstBytes.equals(final)) try { commit(root, [{ path: manifestPath, content: final }]); } catch (error) {
        const disk = JSON.parse(firstBytes).files; // what the manifest on disk still records
        for (const [host, sp] of Object.entries(out.specialists)) { const kept = n => disk[`${hostSpecs[host].agents}/${n}.md`] === agentNext[`${hostSpecs[host].agents}/${n}.md`]; sp.skipped.push(...sp.installed.filter(n => !kept(n)).map(name => ({ name, reason: `not recorded in the manifest: ${error.message}` }))); sp.installed = sp.installed.filter(kept); }
        out.warnings.push(`Specialist agents written but not recorded in the manifest (core install kept; rerun init): ${error.message}`);
      }
    }
  } catch (error) { out.ok = false; out.error = error.message; }
  return out;
}

const isLink = path => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };
// A records directory that is really a directory (not missing, not a symlink, not a file).
function recordsDirectory(root, name) { try { return lstatSync(join(root, name)).isDirectory(); } catch { return false; } }
const recordDirectories = ['.dfwsc/runtime', '.dfwsc/runs', '.dfwsc/queues'];
const parentOf = name => name.slice(0, Math.max(name.lastIndexOf('/'), 0));

// Directories whose own names belong to this tool, derived from the paths init writes (hostSpecs): they are
// removed when empty whether or not the manifest recorded creating them. Generic parents (.claude, .codex,
// .cursor/rules, .agents/skills, .opencode/plugins, scripts, ...) are only removed when a validated
// createdDirs entry names them.
// The exact skill directory names this version installs (and the legacy per-method names): its own skills/
// and methods/ folders. A user's own dfwsc-notes is not in the set.
let toolSkillNames;
const toolSkillName = { test: name => (toolSkillNames ??= new Set(['skills', 'methods'].flatMap(folder => { try { return readdirSync(resolve(sourceRoot, folder), { withFileTypes: true }).filter(item => item.isDirectory()).map(item => item.name); } catch { return []; } }))).has(name) };
const toolOwnedRoots = () => [...new Set(Object.values(hostSpecs).flatMap(spec => Object.keys(spec.files ?? {})).map(name => parentOf(name)).filter(name => name === 'scripts/claude-hooks' || /(?:^|\/)dfwsc-[a-z-]+$/.test(name)))];
const genericDirectories = ['.agents', '.agents/skills', '.claude', '.claude/skills', '.codex', '.cursor', '.cursor/rules', '.opencode', '.opencode/commands', '.opencode/plugins', 'scripts'];

// True when a directory holds anything but empty directories (a plain uninstall leaves the empty ones behind).
function holdsFiles(directory) {
  let items; try { items = readdirSync(directory, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  return items.some(item => !item.isDirectory() || holdsFiles(join(directory, item.name)));
}

// Run state files that exist but cannot be read or parsed as a JSON object: for a purge they block, never count as "not running".
function unreadableRuns(root) {
  const directory = join(root, '.dfwsc', 'runs');
  let items; try { items = readdirSync(directory, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return items.filter(entry => entry.isDirectory()).flatMap(entry => {
    const file = join(directory, entry.name, 'state.json');
    try { const value = JSON.parse(readFileSync(file, 'utf8')); return value !== null && typeof value === 'object' && !Array.isArray(value) ? [] : [`.dfwsc/runs/${entry.name}/state.json`]; }
    catch (error) { return error.code === 'ENOENT' ? [] : [`.dfwsc/runs/${entry.name}/state.json`]; }
  });
}

// Why --purge must not start, or null. Decided before anything on disk changes.
function purgeRefusal(root, hasManifest) {
  for (const name of ['.dfwsc', ...recordDirectories]) {
    let info; try { info = lstatSync(join(root, name)); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (info.isSymbolicLink() || !info.isDirectory()) return { error: true, message: `${name} is ${info.isSymbolicLink() ? 'a symlink' : 'not a directory'}, so --purge refused and changed nothing. Remove or replace it yourself, then run uninstall --purge again.` };
  }
  if (!hasManifest && holdsFiles(join(root, '.dfwsc/engine'))) return { message: 'There is a .dfwsc/engine with files in it but no installation manifest, so DFWSC cannot tell what it owns: --purge refused and changed nothing. Restore the manifest or remove .dfwsc/engine yourself, then run uninstall --purge again.' };
  const unreadable = unreadableRuns(root);
  if (unreadable.length) return { message: `The state of ${unreadable.join(', ')} cannot be read or parsed, so DFWSC cannot tell whether a run is still going: --purge refused and changed nothing. Repair or remove the file yourself, then run uninstall --purge again.` };
  const running = activeRuns(root);
  if (running.length) return { message: `Run ${running.join(', ')} is still running, so --purge refused and changed nothing. End it first (dfwsc run stop --run ${running[0]}), or use uninstall without --purge. Try --dry-run --purge to preview.` };
  return null;
}

// What init writes into .dfwsc/.gitignore.
const ignoreContent = 'runtime/\nruns/\n';

// Without a manifest, a record tree is the tool's only when every entry has a shape the controller, the
// response hook, the queue or the OpenCode plugin writes (scripts/runtime.mjs, response-hook.mjs, packet.mjs,
// queue.mjs, queue-board.mjs, project-tools.mjs, onboarding.mjs, context-review.mjs, codex-host.mjs). Anything
// else, and any symlink, makes the whole tree foreign. Each node: { files: [RegExp], dirs: [[RegExp, node]] }.
const uuidPart = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const sessionPart = '[A-Za-z0-9_-]{4,80}';
// A file name, alone or as one of the write-then-rename temporaries (<name>.<uuid>.tmp, <name>.<pid>.tmp).
// The temporary the receipt writers leave (atomicJSON in scripts/runtime.mjs): <name>.<uuid>.tmp.
const receipt = body => new RegExp(`^${body}(?:\\.${uuidPart}\\.tmp)?$`);
const named = (...names) => new RegExp(`^(?:${names.join('|')})(?:\\.(?:${uuidPart}|\\d+)\\.tmp)?$`);
const checkOutput = { files: [/^(?:stdout|stderr|runner\.cjs|spec\.json|result\.json)$/], dirs: [] };
const stagingNode = { files: [new RegExp(`^${uuidPart}\\.context$`)], dirs: [] };
const recordShapes = {
  '.dfwsc/runtime': { files: [named(`${sessionPart}\\.state\\.json(?:\\.corrupt-${uuidPart})?`, `${sessionPart}\\.review\\.json`, 'reply\\.md', 'FINISH\\.json', 'opencode-plugin\\.json', 'onboarding-checks\\.json')], dirs: [
    [/^checks$/, { files: [], dirs: [[/^dfwsc-check-[A-Za-z0-9]{6}$/, checkOutput]] }],
    [/^recipes$/, { files: [], dirs: [[/^[a-z][a-z0-9-]{0,63}$/, { files: [new RegExp(`^\\d+-${uuidPart}\\.json$`)], dirs: [] }]] }],
    [/^context-staging$/, stagingNode]] },
  '.dfwsc/runs': { files: [named('workspace\\.lock(?:\\.reclaim)?', 'source-cache\\.json', 'baseline-cache\\.json', 'lock-reclaims\\.jsonl')], dirs: [[new RegExp(`^${uuidPart}$`), {
    files: [named('state\\.json(?:\\.lock(?:\\.reclaim)?)?', 'progress\\.json', 'baseline\\.json', 'baseline-worker\\.json', 'error-history\\.md', 'review\\.md', 'context\\.md', 'finish-template\\.json', 'finish-context\\.json',
      `finish-proof-${uuidPart}\\.json`, '(?:handoff-[a-z]+-\\d+\\.json)', 'swarm-input\\.json', 'delivery\\.json')],
    dirs: [
      [/^checks$/, { files: [receipt(`(?:proof-|proof-cancelled-)?${uuidPart}\\.json`)], dirs: [] }],
      [/^check-logs$/, { files: [], dirs: [[/^check-[A-Za-z0-9]{6}$/, checkOutput]] }],
      [/^operations$/, { files: [receipt(`${uuidPart}(?:\\.cancel)?\\.json`)], dirs: [] }],
      [/^reviews$/, { files: [receipt(`${uuidPart}(?:-followup|-record)?\\.json`)], dirs: [] }],
      [/^host$/, { files: [receipt('[A-Za-z0-9_-]{1,80}\\.json')], dirs: [] }],
      [/^original-source$/, { files: [/^[0-9a-f]{64}$/], dirs: [] }],
      [/^context-staging$/, stagingNode]] }]] },
  '.dfwsc/queues': { files: [/^\.gitignore$/], dirs: [[new RegExp(`^${uuidPart}$`), { files: [named('queue\\.json', 'board\\.json', 'board\\.lock', 'start-[a-z0-9][a-z0-9-]{0,39}-\\d+\\.json')], dirs: [] }]] }
};
// The first entry (as a project path) that is not one of the recorded shapes, or null.
function firstUnrecognised(root, name, node = recordShapes[name], path = name) {
  for (const item of readdirSync(join(root, path), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const entry = `${path}/${item.name}`;
    if (item.isFile() && node.files.some(pattern => pattern.test(item.name))) continue;
    const child = item.isDirectory() ? node.dirs.find(([pattern]) => pattern.test(item.name)) : null;
    if (!child) return entry;
    const inner = firstUnrecognised(root, name, child[1], entry); if (inner) return inner;
  }
  return null;
}

// Work out, without touching anything, what `uninstall --purge` removes and keeps. `gone` holds the paths
// the normal uninstall removes, so a directory it empties counts as empty. `old` is the manifest, or null when
// only leftovers remain. Dry run prints this plan and a real run carries it out, re-checking each directory first.
function planPurge(root, old, gone, report) {
  const plan = { trees: [], files: [], dirs: [], removed: [] };
  const keptTrees = new Set();
  const keep = (path, reason) => report.kept.push({ path, reason });
  const lstatOrNull = name => { try { return lstatSync(join(root, name)); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
  gone.add(manifestPath);
  for (const name of recordDirectories) {
    const info = lstatOrNull(name); if (!info) continue;
    if (info.isSymbolicLink()) keptTrees.add(name), keep(name, 'is a symlink; nothing was removed through it. Remove the link yourself if it is not wanted.');
    else if (!info.isDirectory()) keptTrees.add(name), keep(name, 'is not a directory; left alone.');
    else {
      // With a manifest, it is the evidence. Without one, every entry must be a shape this tool writes.
      const foreign = old ? null : firstUnrecognised(root, name);
      if (foreign) keptTrees.add(name), keep(name, `contains ${foreign}, which DFWSC does not write and there is no installation manifest to show it owns this folder; the whole folder is left alone. Delete it yourself if it is not wanted.`);
      else { plan.trees.push(name); gone.add(name); plan.removed.push(name); }
    }
  }
  const ignore = lstatOrNull('.dfwsc/.gitignore');
  if (ignore?.isFile()) {
    // With a manifest the hash decides; without one, only the exact file init writes is ours.
    const bytes = readFileSync(join(root, '.dfwsc/.gitignore'));
    const ours = old ? digest(bytes) === old.files['.dfwsc/.gitignore'] : bytes.toString('utf8') === ignoreContent;
    if (ours) { plan.files.push('.dfwsc/.gitignore'); gone.add('.dfwsc/.gitignore'); plan.removed.push('.dfwsc/.gitignore'); }
    else keep('.dfwsc/.gitignore', 'differs from the file init writes; left alone.');
  }
  const config = lstatOrNull('.dfwsc/config.json');
  if (config && !gone.has('.dfwsc/config.json')) keep('.dfwsc/config.json', 'user-owned config (it differs from the default). Delete it yourself to start from scratch; init refuses a config DFWSC does not own.');
  // Directories init created must be ancestors of something this install manages; the manifest can be edited.
  const managed = new Set(old ? [] : genericDirectories);
  if (old) for (const name of [...Object.keys(old.files), ...Object.values(hostSpecs).map(spec => spec.path).filter(Boolean), manifestPath]) for (let parent = parentOf(name); parent; parent = parentOf(parent)) managed.add(parent);
  const candidates = new Set();
  if (Array.isArray(old?.createdDirs)) {
    for (const entry of old.createdDirs) {
      if (typeof entry !== 'string') { report.skipped.push({ path: String(entry), reason: 'not a path' }); continue; }
      try { safePath(root, entry); } catch (error) { report.skipped.push({ path: entry, reason: `unsafe path in the manifest (${error.message})` }); continue; }
      if (!managed.has(entry)) { report.skipped.push({ path: entry, reason: 'not a directory above any file this install manages; never removed' }); continue; }
      if (entry !== '.dfwsc') candidates.add(entry);
    }
  }
  // Tool-named directories are eligible whenever they are empty: everything under .dfwsc, the Claude hook
  // directory, the dfwsc* skill directories and the OpenCode plugin directory.
  const below = name => {
    const info = lstatOrNull(name); if (!info?.isDirectory() || gone.has(name) || keptTrees.has(name)) return;
    candidates.add(name);
    for (const item of readdirSync(join(root, name), { withFileTypes: true })) if (item.isDirectory()) below(`${name}/${item.name}`);
  };
  if (lstatOrNull('.dfwsc')?.isDirectory()) for (const item of readdirSync(join(root, '.dfwsc'), { withFileTypes: true })) if (item.isDirectory()) below(`.dfwsc/${item.name}`);
  for (const name of toolOwnedRoots()) below(name);
  for (const skills of ['.agents/skills', '.claude/skills']) {
    if (!lstatOrNull(skills)?.isDirectory()) continue;
    for (const item of readdirSync(join(root, skills), { withFileTypes: true })) if (item.isDirectory() && toolSkillName.test(item.name)) below(`${skills}/${item.name}`);
  }
  const emptyAfter = name => readdirSync(join(root, name)).every(entry => gone.has(`${name}/${entry}`));
  const depth = name => name.split('/').length;
  const consider = (name, onEmpty, onFull) => {
    const info = lstatOrNull(name); if (!info) return;
    if (info.isSymbolicLink() || !info.isDirectory()) return keep(name, 'is not a plain directory; left alone.');
    if (emptyAfter(name)) onEmpty(); else onFull();
  };
  for (const name of [...candidates].sort((a, b) => depth(b) - depth(a) || a.localeCompare(b))) {
    consider(name, () => { gone.add(name); plan.dirs.push(name); plan.removed.push(name); }, () => keep(name, 'not empty; left alone.'));
  }
  if (!Array.isArray(old?.createdDirs)) {
    const why = old ? 'empty, but this install predates the createdDirs record, so DFWSC cannot tell whether it created it. Remove it yourself if it is not wanted.' : 'empty, but there is no installation manifest, so DFWSC cannot tell whether it created it. Remove it yourself if it is not wanted.';
    for (const name of [...managed].filter(name => !name.startsWith('.dfwsc') && !gone.has(name)).sort((a, b) => depth(b) - depth(a))) {
      consider(name, () => { gone.add(name); keep(name, why); }, () => {});
    }
  }
  const info = lstatOrNull('.dfwsc');
  if (info) {
    if (emptyAfter('.dfwsc')) { plan.dfwsc = true; plan.removed.push('.dfwsc'); }
    else keep('.dfwsc', `not empty (${readdirSync(join(root, '.dfwsc')).filter(entry => !gone.has(`.dfwsc/${entry}`)).join(', ')}); left alone.`);
  }
  plan.removed.sort();
  return plan;
}

// Delete a records directory without following links: a symlink entry is unlinked, never entered. A path that
// is already gone counts as removed.
const ignoreMissing = action => { try { action(); } catch (error) { if (error.code !== 'ENOENT') throw error; } };
function removeTree(directory) {
  let items; try { items = readdirSync(directory, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const item of items) {
    const path = join(directory, item.name);
    // A Dirent does not follow links: a symlink is neither a directory here nor a reason to enter it.
    if (item.isDirectory()) removeTree(path); else ignoreMissing(() => unlinkSync(path));
  }
  ignoreMissing(() => rmdirSync(directory));
}

// rmdir only (never recursive), after checking the directory is still a plain, empty directory.
function removeEmptyDirectory(root, name, report, plan) {
  const path = join(root, name);
  try {
    const info = lstatSync(path);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('is no longer a plain directory');
    if (readdirSync(path).length) throw new Error('is no longer empty');
    rmdirSync(path);
    report.removed.push(name);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    plan.removed = plan.removed.filter(entry => entry !== name);
    // Only the two checks above are a normal "kept"; a failed rmdir (permissions, I/O) is an error.
    if (error.code === 'ENOTEMPTY') report.kept.push({ path: name, reason: 'left alone: is no longer empty' });
    else if (error.code) (report.errors ??= []).push({ path: name, error: `${error.code}: ${error.message}` });
    else report.kept.push({ path: name, reason: `left alone: ${error.message}` });
  }
}

function executePurge(root, plan, report) {
  const lstatOrNull = name => { try { return lstatSync(join(root, name)); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
  for (const name of plan.trees) {
    const info = lstatOrNull(name); if (!info) continue;
    if (info.isSymbolicLink() || !info.isDirectory()) { report.kept.push({ path: name, reason: 'changed since the plan was made; left alone.' }); continue; }
    removeTree(join(root, name)); report.removed.push(name);
  }
  for (const name of plan.files) {
    const info = lstatOrNull(name); if (!info) continue;
    if (!info.isFile()) { report.kept.push({ path: name, reason: 'changed since the plan was made; left alone.' }); continue; }
    ignoreMissing(() => unlinkSync(join(root, name))); report.removed.push(name);
  }
  for (const name of plan.dirs) removeEmptyDirectory(root, name, report, plan);
}

// A directory that could not be removed for a reason other than "no longer empty" fails the run.
function failOnErrors(out) {
  if (!out.purge.errors?.length) return;
  out.ok = false;
  out.error = `The purge could not remove ${out.purge.errors.map(entry => `${entry.path} (${entry.error})`).join('; ')}. Fix the permissions and run uninstall --purge again.`;
  if (out.purge.manifestKept) out.error += ' The uninstall part is done (hooks, engine files and run records already removed), but the purge is incomplete: the installation manifest was kept so uninstall --purge can be run again after fixing the cause. Until then doctor will report missing files.';
}

// Purge with no manifest: the state after a plain uninstall. Only the tool's own record trees, ignore file
// and tool-named empty directories go; an unknown state (an engine with no manifest) is refused.
function purgeLeftovers(root, out, { dryRun, beforeExecute }) {
  out.purge = { requested: true, performed: false, removed: [], kept: [], skipped: [] };
  const refusal = purgeRefusal(root, false);
  if (refusal) { out.ok = false; out.purge.refused = refusal.message; out.error = refusal.message; return out; }
  const plan = planPurge(root, null, new Set(), out.purge);
  if (!plan.removed.length) {
    out.warnings.push('No DFWSC installation manifest found; nothing removed.');
    out.purge.reason = 'No DFWSC installation manifest found: nothing to purge.';
    if (!existsSync(join(root, '.dfwsc'))) out.purge.kept = [];
    return out;
  }
  out.purge.performed = !dryRun; out.purge.dryRun = dryRun; out.dryRun = dryRun;
  if (dryRun) out.purge.removed = [...plan.removed];
  else {
    beforeExecute?.();
    executePurge(root, plan, out.purge);
    if (!out.purge.errors?.length && plan.dfwsc) removeEmptyDirectory(root, '.dfwsc', out.purge, plan);
    out.purge.removed.sort();
    failOnErrors(out);
  }
  if (out.purge.errors?.length) return out;
  out.warnings.push('No DFWSC installation manifest found; purged only the leftover run records and DFWSC-named empty directories.');
  return out;
}

// `beforeExecute` is a test seam: it runs after planning and before the purge deletes anything.
export function uninstallProject(target, { dryRun = false, purge = false, beforeExecute } = {}) {
  let root = resolve(target); const out = result('uninstall', root);
  try {
    root = project(target); out.projectRoot = root; const old = manifest(root);
    if (!old) {
      if (purge) return purgeLeftovers(root, out, { dryRun, beforeExecute });
      out.warnings.push('No DFWSC installation manifest found; nothing removed.');
      return out;
    }
    if (purge) out.purge = { requested: true, performed: false, removed: [], kept: [], skipped: [] };
    const operations = []; out.hosts = Object.keys(old.hooks);
    for (const [host, info] of Object.entries(old.hooks)) {
      if (!hookHosts(host)) continue;
      const name = hostPaths[host]; const bytes = read(root, name); if (!bytes) continue;
      const value = parse(bytes, name); const events = hostSpecs[host].events; validateHooks(value, name, events);
      for (const event of events) if (Array.isArray(value.hooks?.[event])) {
        const before = value.hooks[event]; value.hooks[event] = removeOwnedEntry(before, info.entry);
        if (before.length === value.hooks[event].length) out.warnings.push(`Preserved missing or modified ${host} ${event} hook.`);
        if (!value.hooks[event].length && !info.original.events[event]) delete value.hooks[event];
      }
      if (value.hooks && !Object.keys(value.hooks).length && !info.original.hooksExisted) delete value.hooks;
      if (host === 'cursor' && !value.hooks && !info.original.versionExisted) delete value.version;
      if (referencesEngine(value.hooks)) out.conflicts.push({ path: name, reason: 'A preserved hook still references the DFWSC engine or launcher. Remove or adapt that hook before uninstalling; no files were changed.' });
      const content = !Object.keys(value).length && !info.original.existed ? null : json(value);
      if (content === null || !content.equals(bytes)) operations.push({ path: name, content });
    }
    // A user may have copied an engine command into a host DFWSC did not install.
    for (const [host, name] of Object.entries(hostPaths)) if (!old.hooks[host]) {
      const bytes = read(root, name); if (!bytes) continue;
      const value = parse(bytes, name); validateHooks(value, name, hostSpecs[host].events);
      if (referencesEngine(value.hooks)) out.conflicts.push({ path: name, reason: 'An unmanaged host hook references the DFWSC engine or launcher. Remove or adapt that hook before uninstalling; no files were changed.' });
    }
    if (out.conflicts.length) {
      out.ok = false; out.dryRun = dryRun;
      if (out.purge) out.purge.refused = 'The uninstall reported conflicts, so nothing was changed and nothing was purged.';
      return out;
    }
    // A purge that must be refused changes nothing at all: no engine removal, no hook edits, manifest intact.
    // (An edited owned file is not a reason: it is kept, as the normal uninstall keeps it.)
    if (purge) {
      const refusal = purgeRefusal(root, true);
      if (refusal) { out.ok = false; out.dryRun = dryRun; out.purge.refused = refusal.message; out.error = refusal.message; return out; }
    }
    const retainedRecords = !purge && ['.dfwsc/runtime', '.dfwsc/runs'].some(name => existsSync(safePath(root, name)));
    for (const [name, hash] of Object.entries(old.files)) {
      const bytes = read(root, name); if (!bytes) continue;
      // The purge step removes .gitignore itself, after the records it ignores.
      if (name === '.dfwsc/.gitignore' && purge && digest(bytes) === hash) continue;
      if (name === '.dfwsc/.gitignore' && retainedRecords && digest(bytes) === hash) {
        out.warnings.push('Preserved .dfwsc/.gitignore alongside retained runtime/run records; its existing ignore rules remain in effect.');
        continue;
      }
      if (digest(bytes) === hash) operations.push({ path: name, content: null });
      else {
        out.warnings.push(`Preserved modified file: ${name}`);
        if (purge && name !== '.dfwsc/config.json' && name !== '.dfwsc/.gitignore') out.purge.kept.push({ path: name, reason: 'edited since install; kept, as a normal uninstall keeps it. Its parent directories stay because they are not empty.' });
      }
    }
    if (Object.keys(old.setAside).length) out.warnings.push(`Specialist agent files left in place (not shipped or unsafe path): ${Object.keys(old.setAside).join(', ')}`);
    operations.push({ path: manifestPath, content: null });
    out.changes = operations.map(op => ({ path: op.path, action: op.content === null ? 'remove' : 'update' })); out.dryRun = dryRun;
    if (purge) {
      const plan = planPurge(root, old, new Set(operations.filter(op => op.content === null).map(op => op.path)), out.purge);
      out.purge.performed = !dryRun; out.purge.dryRun = dryRun;
      if (dryRun) out.purge.removed = [...plan.removed];
      else {
        // The manifest goes last, so a purge that stops partway can be run again.
        commit(root, operations.filter(op => op.path !== manifestPath));
        beforeExecute?.();
        executePurge(root, plan, out.purge);
        // After any failure the manifest and .dfwsc stay, so a retry still knows what init created.
        if (!out.purge.errors?.length) {
          commit(root, [{ path: manifestPath, content: null }]);
          if (plan.dfwsc) removeEmptyDirectory(root, '.dfwsc', out.purge, plan);
        }
        out.purge.removed.sort();
        if (out.purge.errors?.length) {
          out.purge.manifestKept = true;
          out.changes = out.changes.filter(change => change.path !== manifestPath);
        }
        failOnErrors(out);
      }
      if (out.purge.errors?.length) return out;
      out.warnings.push('Purged DFWSC run records and the empty directories init created. Reload the AI host to stop previously loaded hooks.');
      return out;
    }
    if (!dryRun) commit(root, operations);
    out.warnings.push('Runtime records and user-modified files are retained. Reload the AI host to stop previously loaded hooks.');
  } catch (error) { out.ok = false; out.error = error.message; }
  return out;
}

// OpenCode: the plugin file is the whole integration. Report whether it is missing, edited or stale, say
// plainly what the gate cannot do, and say whether a real OpenCode has loaded it. The last two are
// information, never failures: nothing here can be repaired by reinstalling.
function doctorOpencode(root, installed, check) {
  const bytes = read(root, opencodePlugin); const recorded = installed.files[opencodePlugin];
  const current = lintExempt(opencodePlugin, readFileSync(resolve(sourceRoot, hostSpecs.opencode.files[opencodePlugin])));
  const detail = !bytes ? `missing (${opencodePlugin}): rerun init`
    : digest(bytes) !== recorded ? `modified by hand (${opencodePlugin}): rerun init to restore it, or keep your edit and expect this notice`
    : !bytes.equals(current) ? 'out of date: the engine\'s plugin changed since this install; rerun init'
    : 'Plugin file matches this engine; whether OpenCode loads it is shown below.';
  check('opencode plugin', Boolean(bytes) && digest(bytes) === recorded && bytes.equals(current), detail);
  check('opencode gate limitation', true, 'Informational: OpenCode has no blocking stop hook, so the DFWSC gate re-prompts after a reply (a queued follow-up turn) and cannot veto it. It relies on the undocumented experimental.idle hook, which may change in any OpenCode release. The re-prompt was observed working once on OpenCode 2.4.1 in a non-interactive run (2026-11-25); it has not been confirmed in the interactive TUI or on other versions.');
  let loaded = null;
  try { const file = read(root, '.dfwsc/runtime/opencode-plugin.json'); loaded = file ? parse(file, 'opencode-plugin.json') : null; } catch { /* unreadable marker counts as absent */ }
  check('opencode plugin load', true, loaded
    ? `Informational: loaded by OpenCode ${loaded.opencodeVersion ?? 'unknown version'} at ${loaded.loadedAt}; experimental.idle ${loaded.experimentalIdle ?? 'unknown'}.`
    : 'Informational: not yet loaded by a real OpenCode (no .dfwsc/runtime/opencode-plugin.json). Start OpenCode in this project to load it.');
  // What the gate has actually done, from the marker's bounded idle trace: informational, never a failure.
  const idles = Array.isArray(loaded?.idles) ? loaded.idles : [];
  const lastIdle = idles.at(-1);
  const queued = Boolean(loaded?.syntheticCalledAt), settled = Boolean(loaded?.syntheticSettledAt);
  check('opencode gate activity', true, !loaded || (!lastIdle && !loaded.lastIdleAt)
    ? 'Informational: no idle event received from OpenCode yet, so the gate has not judged a reply. This is expected before the first reply ends.'
    : `Informational: idle event received (last at ${lastIdle?.at ?? loaded.lastIdleAt}); last outcome: ${lastIdle?.outcome ?? 'unknown'}; ${queued ? `correction queued at ${loaded.syntheticCalledAt} and ${settled ? 'settled' : 'not settled yet'}${loaded.syntheticError ? ` (error: ${loaded.syntheticError})` : ''}` : 'no correction queued yet'}. Recent outcomes: ${idles.map(entry => entry.outcome).join(', ') || 'none recorded'}.`);
  // The plugin has no documented way to show the user a notice without generating a turn, so a halt or an
  // engine fault is visible only here.
  if (loaded?.lastHalt) check('opencode last halt', true, `Informational: the gate last halted at ${loaded.lastHaltAt ?? 'an unknown time'}: ${loaded.lastHalt}`);
  if (loaded?.lastError) check('opencode last error', true, `Informational: the plugin last hit an engine error at ${loaded.lastErrorAt ?? 'an unknown time'}: ${loaded.lastError}`);
}

export function doctorProject(target) {
  let root = resolve(target);
  const out = { ok: true, projectRoot: root, checks: [], activation: { codex: 'unverified', claude: 'unverified', cursor: 'unverified', opencode: 'unverified' } };
  const check = (name, ok, detail) => { out.checks.push({ name, ok, detail }); if (!ok) out.ok = false; };
  try {
    root = project(target); out.projectRoot = root;
    check('node', Number(process.versions.node.split('.')[0]) >= 22, `${process.versions.node} (needs 22 or newer)`);
    safePath(root, '.dfwsc/runtime/probe');
    check('runtime location', true, 'Project-local runtime path contains no symlink or junction.');
    const config = read(root, '.dfwsc/config.json'); check('config', Boolean(config && validConfig(parse(config, '.dfwsc/config.json'))), '.dfwsc/config.json');
    const duration = config ? parse(config, '.dfwsc/config.json').limits?.maxDurationMs : undefined;
    if (duration) out.checks.push({ name: 'run time limit', ok: true, detail: `Runs stop after ${Math.round(duration / 60000)} minutes (limits.maxDurationMs). ${duration === legacyDurationMs ? 'This is the legacy default from an early install; rerun init after active runs finish to remove it.' : 'Remove it for no clock.'}` });
    const installed = manifest(root); check('manifest', Boolean(installed), manifestPath);
    if (installed) {
      out.version = installed.version ?? 'unknown (legacy manifest)';
      for (const [host, info] of Object.entries(installed.hooks)) {
        if (!hookHosts(host)) { doctorOpencode(root, installed, check); continue; }
        const bytes = read(root, hostPaths[host]); const value = bytes ? parse(bytes, hostPaths[host]) : {}; validateHooks(value, hostPaths[host], hostSpecs[host].events);
        // Three different repairs, so name which one: an entry absent from an event (reinstall), an
        // entry edited by hand (reinstall or keep the edit), or an installed entry the engine has since
        // changed (rerun init). Each is checked against the manifest's record of what was installed.
        const missing = hostSpecs[host].events.filter(event => !value.hooks?.[event]?.some(e => same(e, info.entry)));
        const edited = missing.filter(event => value.hooks?.[event]?.some(referencesEngine));
        const stale = !same(info.entry, hookEntry(root, host));
        const detail = !missing.length && !stale ? 'Configuration only; host trust and real-session activation are unverified.'
          : [
            ...(edited.length ? [`modified by hand in ${hostPaths[host]} (${edited.join(', ')}): rerun init to restore it, or keep your edit and expect this notice`] : []),
            ...(missing.filter(event => !edited.includes(event)).length ? [`missing from ${hostPaths[host]} (${missing.filter(event => !edited.includes(event)).join(', ')}): rerun init`] : []),
            ...(stale ? ['out of date: the engine\'s hook entry changed since this install; rerun init'] : [])
          ].join('; ');
        check(`${host} hooks`, !missing.length && !stale, detail);
      }
      const changed = Object.entries(installed.files).filter(([name]) => !agentShaped.test(name)).filter(([name, hash]) => { const bytes = read(root, name); return !bytes || (name !== '.dfwsc/config.json' && digest(bytes) !== hash); }).map(([name]) => name);
      check('installed files', !changed.length, changed.length ? changed.join(', ') : 'Owned distribution files match their recorded hashes.');
      for (const host of Object.keys(installed.hooks)) {
        let names; try { names = agentFiles(host).map(([name]) => name); } catch (error) { out.checks.push({ name: 'specialists', ok: true, detail: `${host}: cannot render specialists: ${error.message}` }); continue; }
        const aside = Object.keys(installed.setAside).filter(name => name.startsWith(`.${host}/`));
        if (!names.length && !aside.length) continue;
        const left = names.filter(name => { try { return !installed.files[name] || !read(root, name); } catch { return true; } });
        const detail = !names.length ? `${host}: specialist roles could not be read; ${aside.length} entries left in place` : !left.length ? `${names.length} dfwsc-* agents installed for ${host}` : left.length === names.length ? `${host}: not installed by this install: rerun init` : `${host}: ${names.length - left.length} installed; skipped: ${left.map(name => basename(name, '.md')).join(', ')} (see init warnings)`;
        out.checks.push({ name: 'specialists', ok: true, detail: aside.length && names.length ? `${detail}; ${aside.length} left in place (not shipped or unsafe)` : detail });
      }
    }
  } catch (error) { check('inspection', false, error.message); }
  return out;
}

// Plugin route: the plugin supplies skills, hooks, and engine; a project only opts in.
export function activateProject(target, { dryRun = false } = {}) {
  const out = result('activate', null);
  try {
    const root = project(target); out.projectRoot = root;
    const operations = [];
    const config = read(root, '.dfwsc/config.json');
    if (config && !validConfig(parse(config, '.dfwsc/config.json'))) throw new Error('Invalid DFWSC project config schema.');
    if (!config) operations.push({ path: '.dfwsc/config.json', content: json(defaults) });
    if (!read(root, '.dfwsc/.gitignore')) operations.push({ path: '.dfwsc/.gitignore', content: Buffer.from('runtime/\nruns/\n') });
    out.changes = operations.map(op => ({ path: op.path, action: 'create' }));
    if (!dryRun) for (const op of operations) { const path = safePath(root, op.path); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, op.content); }
    out.dryRun = dryRun;
    out.warnings.push('Activated for plugin hooks.');
    if (!(config ? parse(config, '.dfwsc/config.json') : defaults).verification.commands.length) out.warnings.push(noChecksWarning);
  } catch (error) { out.ok = false; out.error = error.message; }
  return out;
}

// Pick hosts from what the project already uses; fall back to all three.
export function detectHosts(target) {
  const root = project(target);
  const has = name => existsSync(join(root, name));
  const hosts = [];
  if (has('.claude') || has('CLAUDE.md')) hosts.push('claude');
  if (has('.codex') || has('.agents') || has('AGENTS.md')) hosts.push('codex');
  if (has('.cursor') || has('.cursorrules')) hosts.push('cursor');
  if (has('.opencode') || has('opencode.json') || has('opencode.jsonc')) hosts.push('opencode');
  // With no signal at all the original three are installed; OpenCode only when the project shows it.
  return hosts.length ? hosts : ['codex', 'claude', 'cursor'];
}
