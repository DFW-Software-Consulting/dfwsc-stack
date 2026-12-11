import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { atomicEvidence, probe } from '../templates/.dfwsc/hooks/lib/evidence.mjs';

const hosts = ['claude', 'codex', 'opencode'];
export function activationIdentity(root) {
  root = resolve(root);
  const h = createHash('sha256');
  function scan(path) {
    if (!existsSync(path)) { h.update(`missing:${relative(root, path)}`); return; }
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error('Activation inspection does not follow symlinks.');
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) scan(join(path, name));
    } else {
      if (stat.size > 32 * 1024 * 1024) throw new Error('Activation input too large.');
      h.update(relative(root, path)); h.update(readFileSync(path));
    }
  }
  for (const name of ['.dfwsc/config.json', '.dfwsc/install-manifest.json', '.dfwsc/hooks', '.claude/settings.json', '.codex/hooks.json', 'opencode.json', '.opencode/opencode.json', 'opencode.jsonc', '.opencode/plugins/dfwsc-safety', '.opencode/agents/dfwsc-reviewer.md', '.claude/agents/dfwsc-reviewer.md', '.codex/agents/dfwsc-reviewer.toml']) scan(join(root, name));
  const common = probe(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  const gitDir = probe(root, ['rev-parse', '--absolute-git-dir']).trim();
  if (common !== gitDir && basename(common) === '.git') {
    const main = dirname(common);
    // A linked worktree may run the main checkout's untracked hooks/config.
    for (const name of ['.dfwsc/config.json', '.dfwsc/hooks', '.dfwsc/install-manifest.json']) {
      if (!existsSync(join(root, name))) scan(join(main, name));
    }
  }
  h.update(JSON.stringify([process.env.OPENCODE_CONFIG ?? null, process.env.OPENCODE_CONFIG_CONTENT ?? null]));
  if (process.env.OPENCODE_CONFIG) {
    const path = resolve(root, process.env.OPENCODE_CONFIG);
    if (!lstatSync(path).isFile()) throw new Error('Environment override is not a regular config file.');
    scan(path);
  }
  return { project: probe(root, ['rev-parse', '--show-toplevel']).trim(), gitDir: probe(root, ['rev-parse', '--absolute-git-dir']).trim(), fingerprint: h.digest('hex') };
}
function observationPath(root, host) {
  if (!hosts.includes(host)) throw new Error('Unknown host.');
  return probe(root, ['rev-parse', '--path-format=absolute', '--git-path', `dfwsc-activation-${host}.json`]).trim();
}
// Explicit local diagnostic import, never called by hooks. The caller supplies
// real session evidence; an assertion here is not authenticated host attestation.
export function recordObservation(root, observation) {
  if (!observation || !hosts.includes(observation.host) || typeof observation.session !== 'string' || !observation.session.trim() || !['simulation', 'live-session-report'].includes(observation.source) || !['cli', 'desktop'].includes(observation.surface) || !observation.capabilities || typeof observation.capabilities !== 'object' || Array.isArray(observation.capabilities)) throw new Error('Invalid activation observation.');
  for (const [capability, result] of Object.entries(observation.capabilities)) {
    if (!capability || !['observed', 'unverified', 'unavailable'].includes(result?.status) || typeof result.evidence !== 'string' || !result.evidence.trim()) throw new Error('Each capability needs an explicit status and evidence reference.');
  }
  const record = { schemaVersion: 1, ...observation, ...activationIdentity(root), observedAt: new Date().toISOString() };
  atomicEvidence(observationPath(root, observation.host), record);
  return record;
}
export function activationStatus(root, host, { session, surface } = {}) {
  try {
    const identity = activationIdentity(root), path = observationPath(root, host);
    if (!existsSync(path)) return { status: 'unverified', detail: 'Configured files alone do not establish activation.' };
    const record = JSON.parse(readFileSync(path, 'utf8'));
    if (record.schemaVersion !== 1 || record.host !== host || !record.session || !record.surface || !Number.isFinite(Date.parse(record.observedAt)) || !record.capabilities) return { status: 'unverified', detail: 'Invalid observation record.' };
    if (Object.keys(identity).some(key => record[key] !== identity[key])) return { status: 'stale', detail: 'Project, implementation or config changed.' };
    if (record.source === 'simulation') return { status: 'simulated', detail: 'Simulation does not certify host activation.' };
    if (record.source !== 'live-session-report' || !session || !surface || record.session !== session || record.surface !== surface) return { status: 'unverified', detail: 'Observation is not from the requested current host/session/surface.' };
    return { status: 'observed', capabilities: record.capabilities, detail: 'Caller-reported live session observation, not authenticated certification.' };
  } catch (error) { return { status: 'unavailable', detail: error.message }; }
}
