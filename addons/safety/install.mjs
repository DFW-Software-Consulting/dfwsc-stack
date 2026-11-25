// Installer for the optional safety add-on (OpenCode only). Not part of `dfwsc init`: it is reached only
// through `dfwsc-stack safety install|status|uninstall` and is never copied into .dfwsc/engine/.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginSource = join(dirname(fileURLToPath(import.meta.url)), 'plugin/index.js');
const pluginFile = '.opencode/plugins/dfwsc-safety/index.js';
const configFile = '.opencode/plugins/dfwsc-safety/config.json';
const ownerFile = '.opencode/plugins/dfwsc-safety/.owned.json';

// Every gate, with its settings when on or off. All start off.
export const GATES = {
  git: {},
  'public-text': { blockedTerms: [] },
  'sql-scope': { allowedTables: [], deniedTables: [], denySchemaChanges: true, requireWhereForUpdateDelete: true },
  'read-limit': { maxLines: 300, maxBytes: 30000 },
  worktree: {},
  delegation: {},
  subagent: { requireModel: true, requireAcceptanceCriteria: true },
};
export const UNPROVEN = [
  'OpenCode built-in tool names (shell, bash, edit, write, patch, read, subagent, task) and input field names (command, cwd, path, filePath, limit, sessionID, model, prompt) were taken from OpenCode documentation and were never observed on a live tool call. A gate keyed on a name OpenCode does not use never fires.',
  'The execute.before and context hooks are documented for OpenCode 2.4.1; this add-on has not been run inside a live OpenCode session.',
];

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const exists = (root, name) => existsSync(join(root, name));
const readIf = (root, name) => { try { return readFileSync(join(root, name)); } catch { return null; } };

function project(target) {
  const path = resolve(target);
  if (!existsSync(path) || !lstatSync(path).isDirectory()) throw new Error('Target must be an existing project directory.');
  return realpathSync(path);
}
const hasOpenCode = root => ['.opencode', 'opencode.json', 'opencode.jsonc'].some(name => exists(root, name));
function owned(root) {
  const bytes = readIf(root, ownerFile);
  try { const value = bytes && JSON.parse(bytes.toString('utf8')); return value?.owner === 'dfwsc-stack-safety' && value.files ? value : null; } catch { return null; }
}
// 'absent', 'present' (as installed) or 'edited' (differs from what the installer wrote).
const stateOf = (root, name, record) => {
  const bytes = readIf(root, name);
  return !bytes ? 'absent' : record && digest(bytes) === record[name] ? 'present' : 'edited';
};
const gateStates = root => {
  let config;
  try { config = JSON.parse(readIf(root, configFile)?.toString('utf8') ?? '{}'); }
  catch (error) { throw new Error(`${configFile} cannot be read (${error.message}). The gates' state is unknown; fix or delete the file, or rerun safety install.`); }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`${configFile} is not valid: it must be a JSON object. The gates' state is unknown; fix or delete the file, or rerun safety install.`);
  const gates = config.gates ?? {};
  return Object.fromEntries(Object.keys(GATES).map(name => [name, gates?.[name]?.enabled === true ? 'on' : 'off']));
};

export function installSafety(target, { gates = '', dryRun = false } = {}) {
  const out = { ok: true, action: 'safety install', dryRun, changes: [], conflicts: [], unproven: UNPROVEN };
  try {
    const root = project(target); out.projectRoot = root;
    const named = String(gates).split(',').map(name => name.trim()).filter(Boolean);
    const unknown = named.filter(name => !Object.hasOwn(GATES, name));
    if (unknown.length) throw new Error(`Unknown gate: ${unknown.join(', ')}. Gates: ${Object.keys(GATES).join(', ')}.`);
    if (!hasOpenCode(root)) throw new Error('The safety add-on is for OpenCode and this project has none (no .opencode/, opencode.json or opencode.jsonc). Nothing was written.');
    const record = owned(root);
    const plugin = readFileSync(pluginSource);
    const pluginState = stateOf(root, pluginFile, record?.files);
    if (pluginState === 'edited') {
      out.conflicts.push(pluginFile);
      throw new Error(`${pluginFile} exists and is not the file this add-on installed (edited by hand, or not owned). It was not overwritten; remove it or restore it, then install again.`);
    }
    // Reinstalling changes which gates are on; settings an unedited config already holds are kept.
    let previous = {};
    if (stateOf(root, configFile, record?.files) === 'present') try { previous = JSON.parse(readIf(root, configFile).toString('utf8')).gates ?? {}; } catch { /* rewritten below */ }
    const config = json({ schemaVersion: 1, gates: Object.fromEntries(Object.entries(GATES).map(([name, settings]) => [name, { ...settings, ...previous[name], enabled: named.includes(name) }])) });
    const configState = stateOf(root, configFile, record?.files);
    if (configState === 'edited') {
      out.conflicts.push(configFile);
      throw new Error(`${configFile} was edited by hand. It was not overwritten; edit its "enabled" flags directly, or remove it and install again.`);
    }
    out.changes = [{ path: pluginFile, action: pluginState === 'present' ? 'unchanged' : 'create' }, { path: configFile, action: configState === 'present' ? 'update' : 'create' }];
    out.gates = Object.fromEntries(Object.keys(GATES).map(name => [name, named.includes(name) ? 'on' : 'off']));
    if (!dryRun) {
      mkdirSync(dirname(join(root, pluginFile)), { recursive: true });
      writeFileSync(join(root, pluginFile), plugin);
      writeFileSync(join(root, configFile), config);
      writeFileSync(join(root, ownerFile), json({ owner: 'dfwsc-stack-safety', files: { [pluginFile]: digest(plugin), [configFile]: digest(config) } }));
    }
  } catch (error) { out.ok = false; out.error = error.message; }
  return out;
}

export function statusSafety(target) {
  const out = { ok: true, action: 'safety status', unproven: UNPROVEN };
  try {
    const root = project(target); out.projectRoot = root;
    const record = owned(root);
    out.opencode = hasOpenCode(root);
    out.plugin = !exists(root, pluginFile) ? 'absent' : stateOf(root, pluginFile, record?.files);
    out.config = !exists(root, configFile) ? 'absent' : stateOf(root, configFile, record?.files);
    out.gates = gateStates(root);
    out.note = out.plugin === 'edited' ? `${pluginFile} differs from what this add-on installed.` : out.plugin === 'absent' ? 'Not installed. Run: dfwsc-stack safety install [--gates git,public-text].' : 'Gates are changed by editing the "enabled" flags in the config file.';
  } catch (error) { out.ok = false; out.error = error.message; }
  return out;
}

export function uninstallSafety(target, { dryRun = false } = {}) {
  const out = { ok: true, action: 'safety uninstall', dryRun, removed: [], kept: [] };
  try {
    const root = project(target); out.projectRoot = root;
    const record = owned(root);
    for (const name of [pluginFile, configFile]) {
      const state = !exists(root, name) ? 'absent' : stateOf(root, name, record?.files);
      if (state === 'present') { out.removed.push(name); if (!dryRun) unlinkSync(join(root, name)); }
      else if (state === 'edited') out.kept.push(name);
    }
    if (!dryRun) {
      if (record) unlinkSync(join(root, ownerFile));
      const directory = dirname(join(root, pluginFile));
      try { if (!readdirSync(directory).length) rmdirSync(directory); } catch { /* absent or not empty */ }
    }
    if (out.kept.length) out.note = 'Edited files were kept; they are now yours to delete.';
  } catch (error) { out.ok = false; out.error = error.message; }
  return out;
}

export function safetyCommand(root, action, { gates, dryRun } = {}) {
  if (action === 'install') return installSafety(root, { gates, dryRun });
  if (action === 'status') return statusSafety(root);
  if (action === 'uninstall') return uninstallSafety(root, { dryRun });
  throw new Error('Use safety install [--gates git,public-text,...], safety status or safety uninstall.');
}
