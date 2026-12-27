import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const exec = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function waitPause(path, epoch, ms) { return new Promise((resolve) => { let poll; const timer = setTimeout(() => { clearInterval(poll); resolve(); }, ms); poll = setInterval(() => { if (readJson(epochStopPath(path, epoch))) { clearTimeout(timer); clearInterval(poll); resolve(); } }, 25); }); }
const safe = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function parseRepo(repo) { if (!/^[^/\s]+\/[\w.-]+$/.test(repo)) throw new Error('repo must be OWNER/REPOSITORY'); return repo; }
function runGh(args, options = {}) { return exec('gh', args, { encoding: 'utf8', timeout: Math.max(1, Math.min(10_000, options.timeoutMs ?? 10_000)), maxBuffer: 64 * 1024 * 1024, windowsHide: true }).then(({ stdout }) => { try { return JSON.parse(stdout); } catch { throw new Error('GitHub response was not JSON'); } }); }
async function gitCommon(target) { const { stdout } = await exec('git', ['rev-parse', '--git-common-dir'], { cwd: target, encoding: 'utf8', timeout: 10_000 }); return resolve(target, stdout.trim()); }
function key(repo, pr) { return `${Buffer.from(repo).toString('base64url')}__${pr}`; }
function checkpointPath(common, repo, pr) { return join(common, 'dfwsc-pr-watch', key(repo, pr), 'head.json'); }
function legacyPath(common, repo, pr) { return join(common, 'dfwsc-pr-watch', `${key(repo, pr)}.json`); }
function epochDir(path, epoch) { return join(dirname(path), `epoch-${epoch}`); }
function snapshotPath(path, epoch) { return join(epochDir(path, epoch), 'snapshot.json'); }
function epochStopPath(path, epoch) { return join(epochDir(path, epoch), 'stopped'); }
function readJson(path) { try { return JSON.parse(readFileSync(path, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw new Error(`watch checkpoint is invalid: ${error.message}`); } }
function atomic(path, value) { mkdirSync(dirname(path), { recursive: true }); const temp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`; writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); renameSync(temp, path); }
function publishOnce(path, value) { mkdirSync(dirname(path), { recursive: true }); const temp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`; writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); try { linkSync(temp, path); } catch (error) { if (error.code !== 'EEXIST') throw error; } finally { try { unlinkSync(temp); } catch {} } }
function idOf(item) { return item?.id ?? item?.databaseId ?? item?.node_id ?? `${item?.name ?? item?.context ?? ''}:${item?.createdAt ?? item?.updated_at ?? item?.submitted_at ?? ''}`; }
function summarize(items) { if (!Array.isArray(items)) throw new Error('GitHub response pagination was incomplete'); const pages = items.length && Array.isArray(items[0]) ? items.flat() : items; const entries = pages.flatMap((page) => page && Array.isArray(page.check_runs) ? page.check_runs : page && Array.isArray(page.statuses) ? page.statuses : [page]); return entries.map((item) => ({ id: idOf(item), state: item.state ?? item.status ?? item.conclusion ?? null, conclusion: item.conclusion ?? null, at: item.updated_at ?? item.updatedAt ?? item.submitted_at ?? item.completedAt ?? item.completed_at ?? null, contentHash: (item.body || item.comment || item.text) ? safe(item.body || item.comment || item.text) : null })).sort((a, b) => String(a.id).localeCompare(String(b.id))); }
async function observe(repo, pr, runner, deadline = Infinity) {
  const call = (args) => { const pending = runner(args, Number.isFinite(deadline) ? { timeoutMs: Math.max(1, deadline - Date.now()) } : {}); if (!Number.isFinite(deadline)) return pending; let timer; const expiry = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('watch poll deadline exceeded'), { code: 'WATCH_DEADLINE', expired: true })), Math.max(1, deadline - Date.now())); timer.unref?.(); }); return Promise.race([pending, expiry]).catch((error) => { if (error?.expired) throw error; if (error?.code === 'WATCH_DEADLINE' || error?.code === 'ETIMEDOUT' || error?.killed) throw Date.now() >= deadline - 50 ? Object.assign(error, { code: 'WATCH_DEADLINE' }) : Object.assign(new Error(`GitHub poll failed before the watch deadline: ${error.message}`), { code: 'WATCH_POLL_FAILED', cause: error }); throw error; }).finally(() => clearTimeout(timer)); };
  const view = await call(['pr', 'view', String(pr), '--repo', repo, '--json', 'number,state,mergedAt,headRefOid,headRepository,reviewDecision']);
  if (!view || typeof view !== 'object' || view.number == null) throw new Error('GitHub PR response was incomplete');
  const checks = await call(['api', '--paginate', '--slurp', `repos/${repo}/commits/${view.headRefOid}/check-runs`]); const statuses = await call(['api', '--paginate', '--slurp', `repos/${repo}/commits/${view.headRefOid}/status`]); const reviews = await call(['api', '--paginate', '--slurp', `repos/${repo}/pulls/${pr}/reviews`]); const comments = await call(['api', '--paginate', '--slurp', `repos/${repo}/issues/${pr}/comments`]); const reviewComments = await call(['api', '--paginate', '--slurp', `repos/${repo}/pulls/${pr}/comments`]);
  const snapshot = { state: view.state, mergedAt: view.mergedAt ?? null, head: view.headRefOid ?? null, reviewDecision: view.reviewDecision ?? null, ci: [...summarize(checks?.check_runs ?? checks), ...summarize(statuses?.statuses ?? statuses)], feedback: [...summarize(reviews), ...summarize(comments), ...summarize(reviewComments)].sort((a, b) => String(a.id).localeCompare(String(b.id))) };
  return { snapshot, fingerprint: safe(snapshot), terminal: view.state === 'CLOSED' || Boolean(view.mergedAt), reason: null };
}
function changed(previous, current) { if (!previous) return 'snapshot'; if (previous.snapshot.head !== current.snapshot.head) return 'head-changed'; if (previous.snapshot.state !== current.snapshot.state || previous.snapshot.mergedAt !== current.snapshot.mergedAt) return 'pr-state-changed'; if (safe(previous.snapshot.ci) !== safe(current.snapshot.ci)) return 'ci-changed'; if (safe(previous.snapshot.feedback) !== safe(current.snapshot.feedback)) return 'review-feedback-changed'; if (previous.snapshot.reviewDecision !== current.snapshot.reviewDecision) return 'review-decision-changed'; return null; }
function redactedObservation(value) {
  if (!value || typeof value !== 'object' || !value.snapshot || typeof value.snapshot !== 'object') throw new Error('watch checkpoint is invalid: legacy observation is malformed');
  const source = value.snapshot;
  if (typeof source.head !== 'string' || (source.state !== null && typeof source.state !== 'string') || (source.mergedAt !== null && typeof source.mergedAt !== 'string') || (source.reviewDecision !== null && typeof source.reviewDecision !== 'string')) throw new Error('watch checkpoint is invalid: legacy snapshot is malformed');
  const list = (items) => {
    if (!Array.isArray(items)) throw new Error('watch checkpoint is invalid: legacy snapshot lists are malformed');
    return items.map((item) => {
      if (!item || typeof item !== 'object' || item.id == null) throw new Error('watch checkpoint is invalid: legacy snapshot item is malformed');
      return { id: String(item.id), state: item.state ?? null, conclusion: item.conclusion ?? null, at: item.at ?? null, contentHash: item.contentHash ?? null };
    });
  };
  return { snapshot: { state: source.state, mergedAt: source.mergedAt, head: source.head, reviewDecision: source.reviewDecision, ci: list(source.ci), feedback: list(source.feedback) }, fingerprint: typeof value.fingerprint === 'string' ? value.fingerprint : safe(source), terminal: value.terminal === true, reason: null };
}
function migrate(common, repo, pr, path) { const old = readJson(legacyPath(common, repo, pr)); if (!old) return null; if (old.schemaVersion !== 1 || (!old.observation && !old.stopped)) throw new Error('watch checkpoint is invalid: unsupported legacy checkpoint'); const epoch = 1; const record = { schemaVersion: 2, repo, pr, epoch, stopped: old.stopped === true, createdAt: new Date().toISOString() }; if (old.observation) { const observation = redactedObservation(old.observation); atomic(snapshotPath(path, epoch), observation); record.snapshot = observation; record.observedAt = old.observedAt ?? new Date().toISOString(); } atomic(path, record); if (record.stopped) publishOnce(epochStopPath(path, epoch), { epoch, stoppedAt: old.stoppedAt ?? new Date().toISOString() }); return record; }
function state(common, repo, pr, path) { if (!existsSync(path)) return migrate(common, repo, pr, path); const record = readJson(path); if (!record || record.schemaVersion !== 2 || !Number.isInteger(record.epoch) || record.epoch < 1) throw new Error('watch checkpoint is invalid'); const published = readJson(snapshotPath(path, record.epoch)); if (published) record.snapshot = published; record.stopped = Boolean(readJson(epochStopPath(path, record.epoch))); return record; }
function newEpoch(path, record) {
  let highest = record?.epoch ?? 0;
  try {
    for (const name of readdirSync(dirname(path))) {
      const match = /^epoch-(\d+)$/.exec(name);
      if (match) highest = Math.max(highest, Number(match[1]));
    }
  } catch {}
  const epoch = highest + 1;
  const next = { schemaVersion: 2, repo: record?.repo, pr: record?.pr, epoch, stopped: false, createdAt: new Date().toISOString() };
  atomic(path, next);
  return next;
}
async function context(options) { const target = resolve(options.target ?? process.cwd()); const repo = parseRepo(options.repo); const pr = Number(options.pr); if (!Number.isInteger(pr) || pr < 1) throw new Error('pr must be a positive integer'); const common = options.commonDir ? resolve(options.commonDir) : await gitCommon(target); const path = checkpointPath(common, repo, pr); return { target, repo, pr, common, path, runner: options.runner ?? runGh }; }
function attemptPath(path, epoch, kind) { return join(epochDir(path, epoch), `${kind}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`); }
function pruneOutcomes(path, epoch) { try { for (const name of readdirSync(epochDir(path, epoch))) if (name.startsWith('outcome-')) unlinkSync(join(epochDir(path, epoch), name)); } catch {} }
function writeOutcome(path, epoch, value) { pruneOutcomes(path, epoch); atomic(attemptPath(path, epoch, 'outcome'), value); }
export async function observePr(options = {}) {
  const c = await context(options);
  let record;
  try { record = state(c.common, c.repo, c.pr, c.path); } catch (error) {
    if (!options.reset) throw error;
    record = null;
  }
  const needsEpoch = Boolean(record?.stopped || options.reset || options.resetEpoch);
  const previous = !record || needsEpoch ? null : record.snapshot ?? null;
  let current;
  try { current = await observe(c.repo, c.pr, c.runner); } catch (error) { return { ok: false, command: 'pr-watch-observe', status: error.code === 'WATCH_DEADLINE' ? 'timeout' : 'unknown', error: error.message, checkpoint: c.path }; }
  if (!record) {
    let concurrent;
    try { concurrent = state(c.common, c.repo, c.pr, c.path); } catch (error) { if (!options.reset) throw error; }
    if (concurrent?.stopped) return { ok: false, command: 'pr-watch-observe', status: 'stopped', checkpoint: c.path };
    record = newEpoch(c.path, { repo: c.repo, pr: c.pr, epoch: 0 });
  } else if (needsEpoch) record = newEpoch(c.path, record);
  const latest = state(c.common, c.repo, c.pr, c.path);
  if (latest?.epoch !== record.epoch || latest.stopped) return { ok: false, command: 'pr-watch-observe', status: latest?.stopped ? 'stopped' : 'superseded', checkpoint: c.path };
  const result = { ok: true, command: 'pr-watch-observe', repo: c.repo, pr: c.pr, event: changed(previous, current) ?? 'unchanged', observation: current.snapshot, checkpoint: c.path };
  atomic(snapshotPath(c.path, record.epoch), current);
  atomic(c.path, { ...latest, schemaVersion: 2, epoch: record.epoch, snapshot: current, observedAt: new Date().toISOString(), stopped: false });
  return result;
}
export async function waitPr(options = {}) {
  const c = await context(options);
  const timeoutMs = Math.max(0, Number(options.timeoutMs ?? options.timeout ?? 300_000));
  const intervalMs = Math.max(20, Number(options.intervalMs ?? 5_000));
  const deadline = Date.now() + timeoutMs;
  let record = state(c.common, c.repo, c.pr, c.path);
  if (!record) record = newEpoch(c.path, { repo: c.repo, pr: c.pr, epoch: 0 });
  if (record.stopped) return { ok: false, command: 'pr-watch-wait', status: 'stopped', checkpoint: c.path };
  const epoch = record.epoch;
  let baseline = record.snapshot ?? null;
  atomic(attemptPath(c.path, epoch, 'baseline'), { epoch, baseline, startedAt: new Date().toISOString() });
  while (true) {
    if (state(c.common, c.repo, c.pr, c.path)?.stopped) return { ok: false, command: 'pr-watch-wait', status: 'stopped', checkpoint: c.path };
    let current;
    try { current = await observe(c.repo, c.pr, c.runner, deadline); } catch (error) {
      if (state(c.common, c.repo, c.pr, c.path)?.stopped) return { ok: false, command: 'pr-watch-wait', status: 'stopped', checkpoint: c.path };
      if (error.code === 'WATCH_DEADLINE') return { ok: true, command: 'pr-watch-wait', status: 'timeout', checkpoint: c.path };
      return { ok: false, command: 'pr-watch-wait', status: 'unknown', error: error.message, checkpoint: c.path };
    }
    record = state(c.common, c.repo, c.pr, c.path);
    if (record?.stopped || record?.epoch !== epoch) return { ok: false, command: 'pr-watch-wait', status: record?.stopped ? 'stopped' : 'superseded', checkpoint: c.path };
    if (!baseline && record.snapshot) baseline = record.snapshot;
    const event = baseline ? changed(baseline, current) : null;
    writeOutcome(c.path, epoch, { epoch, status: event || (current.terminal ? 'terminal' : 'unchanged'), observation: current, at: new Date().toISOString() });
    if (current.terminal || event) return { ok: true, command: 'pr-watch-wait', status: current.terminal ? 'terminal' : 'resumed', event: event ?? 'terminal', observation: current.snapshot, checkpoint: c.path };
    if (!baseline) {
      publishOnce(snapshotPath(c.path, epoch), current);
      const published = readJson(snapshotPath(c.path, epoch));
      baseline = published ?? current;
      atomic(c.path, { ...record, snapshot: baseline, observedAt: new Date().toISOString(), stopped: false });
      atomic(attemptPath(c.path, epoch, 'baseline'), { epoch, baseline, startedAt: new Date().toISOString() });
    }
    if (Date.now() >= deadline) return { ok: true, command: 'pr-watch-wait', status: 'timeout', checkpoint: c.path };
    await waitPause(c.path, epoch, Math.min(intervalMs, Math.max(1, deadline - Date.now())));
  }
}
export async function stopPr(options = {}) { const c = await context(options); let record = state(c.common, c.repo, c.pr, c.path); if (!record) record = newEpoch(c.path, { repo: c.repo, pr: c.pr, epoch: 0 }); publishOnce(epochStopPath(c.path, record.epoch), { epoch: record.epoch, stoppedAt: new Date().toISOString() }); return { ok: true, command: 'pr-watch-stop', status: 'stopped', checkpoint: c.path }; }
export async function statusPr(options = {}) { const c = await context(options); const record = state(c.common, c.repo, c.pr, c.path); return { ok: true, command: 'pr-watch-status', status: record ? (record.stopped ? 'stopped' : 'attached') : 'not-found', checkpoint: c.path, observation: record?.snapshot?.snapshot ?? null }; }
export async function prWatch(options = {}) { const action = options.action ?? 'wait'; if (action === 'observe') return observePr(options); if (action === 'wait') return waitPr(options); if (action === 'stop') return stopPr(options); if (action === 'status') return statusPr(options); throw new Error(`unknown pr-watch action: ${action}`); }
export const _internals = { observe, changed, checkpointPath, runGh };
