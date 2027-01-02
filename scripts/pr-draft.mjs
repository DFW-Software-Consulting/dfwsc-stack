import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { githubLookupError, prReady } from './pr-ready.mjs';
import { repositoryVariables } from './status.mjs';

// The only command that changes a pull request's draft state. GitHub shows only the user's login for a
// toggle, so it remembers what the stack itself set: anything else belongs to the user and needs --confirmed.
const ACTIONS = new Set(['status', 'record', 'ready', 'undo']);
const TOGGLES = new Set(['ready_for_review', 'convert_to_draft']);
const SHA = /^[a-f0-9]{40}$/;
const ATTEMPTS = 3;

function gh(args, cwd) {
  try {
    const output = execFileSync('gh', args, {
      cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return args[0] === 'api' ? JSON.parse(output) : output;
  } catch (error) {
    // Never echo subprocess stderr: authentication/proxy failures can contain sensitive data.
    // A failed change keeps its raw error; prDraft only matches it and never prints it.
    throw args[0] === 'api' ? githubLookupError(error) : error;
  }
}

const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);

function git(target, args) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
  for (const name of repositoryVariables) delete env[name];
  return spawnSync('git', args, { cwd: resolve(target), env, encoding: 'utf8', timeout: 10_000, windowsHide: true });
}

// Under the git common directory, so every worktree shares it and a new clone has none.
function recordPath(target, repo, pr) {
  const result = git(target, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (result.status !== 0) throw new Error('pr-draft needs a Git repository; the target is not inside one.');
  return join(result.stdout.trim(), 'dfwsc', 'pr-draft', ...repo.toLowerCase().split('/'), `${pr}.json`);
}

function readRecord(path, repo, pr) {
  try {
    if (!lstatSync(path).isFile()) return { reason: 'damaged-record' };
    const record = JSON.parse(readFileSync(path, 'utf8'));
    if (record?.schemaVersion !== 1 || record.kind !== 'dfwsc-pr-draft' || record.repo !== repo.toLowerCase()
      || record.pr !== pr || typeof record.draft !== 'boolean' || !SHA.test(record.head ?? '')
      || !(record.eventId === null || Number.isSafeInteger(record.eventId))) return { reason: 'damaged-record' };
    return { record };
  } catch (error) {
    return { reason: error.code === 'ENOENT' ? 'no-record' : 'damaged-record' };
  }
}

function writeRecord(path, repo, pr, { draft, eventId, head }) {
  const record = { schemaVersion: 1, kind: 'dfwsc-pr-draft', repo: repo.toLowerCase(), pr, draft, eventId, head,
    recordedAt: new Date().toISOString() };
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  renameSync(temp, path);
}

// The live draft state and the id of the newest draft toggle in the timeline (null when there is none).
function observe(run, repo, pr) {
  const pull = run(['api', `repos/${repo}/pulls/${pr}`]);
  if (typeof pull?.draft !== 'boolean' || typeof pull.state !== 'string' || !SHA.test(pull.head?.sha ?? '')) {
    throw new Error('Unreadable pull request; its draft state is unknown.');
  }
  let eventId = null;
  for (let page = 1; ; page++) {
    if (page > 50) throw new Error('GitHub pagination limit reached; the draft state is unknown.');
    const rows = run(['api', `repos/${repo}/issues/${pr}/timeline?per_page=100&page=${page}`]);
    if (!Array.isArray(rows)) throw new Error('Unreadable timeline; the draft state is unknown.');
    for (const row of rows) {
      if (!TOGGLES.has(row?.event)) continue;
      if (!Number.isSafeInteger(row.id)) throw new Error('Unreadable timeline event; the draft state is unknown.');
      if (eventId === null || row.id > eventId) eventId = row.id;
    }
    if (rows.length < 100) break;
  }
  const state = pull.merged === true ? 'merged' : pull.state;
  return { draft: pull.draft, head: pull.head.sha, state, eventId };
}

export function prDraft({ action, repo, pr, target = process.cwd(), confirmed = false, coderabbit, deckId,
  run, wait = pause }) {
  if (!ACTIONS.has(action)) throw new Error('pr-draft requires status, record, ready, or undo.');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? '') || repo.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('--repo must be OWNER/REPO.');
  }
  if (!/^[1-9]\d*$/.test(String(pr ?? '')) || !Number.isSafeInteger(Number(pr))) throw new Error('--pr must be a positive safe integer.');
  const number = Number(pr);
  const path = recordPath(target, repo, number);
  const call = run ?? (args => gh(args, resolve(target)));
  const before = observe(call, repo, number);
  const { record, reason } = readRecord(path, repo, number);
  const owned = Boolean(record) && record.draft === before.draft && record.eventId === before.eventId;

  const report = (live, extra = {}) => ({
    ok: true, command: 'pr-draft', action, repo, pr: number, draft: live.draft, head: live.head, state: live.state,
    ownership: owned ? 'stack' : 'unknown', ...(owned ? {} : { reason: reason ?? 'changed-since-recorded' }),
    headMoved: Boolean(record) && record.draft === false && record.head !== live.head,
    changed: false, ...extra,
  });
  const refuse = (refused, error, extra = {}) => report(before, { ok: false, refused, error, ...extra });

  if (action === 'status') return report(before);
  if (action === 'record') {
    if (before.state !== 'open' || !before.draft || before.eventId !== null) {
      return refuse('not-new-draft', 'Only a new open draft that nobody has toggled can be recorded.');
    }
    const local = git(target, ['rev-parse', '--verify', 'HEAD']);
    if (local.status !== 0 || local.stdout.trim() !== before.head) {
      return refuse('head-mismatch', "The pull request head is not this checkout's HEAD, so it is not the one just opened from here.");
    }
    writeRecord(path, repo, number, before);
    return report(before, { ownership: 'stack', reason: undefined });
  }

  const draft = action === 'undo';
  if (before.state !== 'open') return refuse('not-open', `The pull request is ${before.state}.`);
  if (before.draft === draft) return report(before);
  if (!owned && !confirmed) {
    return refuse('needs-confirmation', 'The draft state was set by the user or is unknown. Ask the user, then use --confirmed.');
  }
  let head = before.head;
  if (!draft) {
    const readiness = prReady({ repo, pr: number, cwd: resolve(target), coderabbit, deckId, run: call });
    if (!readiness.promotable || readiness.head !== head) {
      return refuse('not-promotable', 'pr-ready does not pass for the current head.', { missing: readiness.missing });
    }
  }

  // The user may have acted during the reads above. A toggle between this read and GitHub applying the
  // change cannot be detected; their event would then be recorded as the stack's.
  const now = observe(call, repo, number);
  if (now.draft !== before.draft || now.eventId !== before.eventId || now.head !== head) {
    const same = Boolean(record) && record.draft === now.draft && record.eventId === now.eventId;
    return report(now, { ok: false, refused: 'changed-before-write', ownership: same ? 'stack' : 'unknown',
      reason: same ? undefined : reason ?? 'changed-since-recorded',
      error: 'The pull request changed while it was being checked; nothing was changed.' });
  }

  let sent = true, unsupported = false;
  try { call(['pr', 'ready', String(number), '--repo', repo, ...(draft ? ['--undo'] : [])]); }
  catch (error) {
    sent = false;
    unsupported = /draft pull requests are not supported/i.test(String(error.stderr));
  }
  // Record only what GitHub shows: the new state together with a new toggle event.
  let after = null;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try { after = observe(call, repo, number); } catch { after = null; }
    const toggled = after?.draft === draft && after.eventId !== null && after.eventId !== before.eventId;
    if (sent && toggled) {
      const outcome = { outcome: 'confirmed', changed: true, ownership: 'stack', reason: undefined,
        headMoved: !draft && after.head !== head };
      try { writeRecord(path, repo, number, { draft, eventId: after.eventId, head }); } catch {
        return report(after, { ...outcome, ok: false, ownership: 'unknown', reason: 'record-not-written',
          error: 'GitHub changed the draft state, but it could not be recorded.' });
      }
      return report(after, outcome);
    }
    if (!sent) break;
    if (attempt < ATTEMPTS) wait();
  }
  if (!sent && after && after.draft === before.draft && after.eventId === before.eventId) {
    return report(before, { ok: false, outcome: 'failed', ...(unsupported ? { draftsUnsupported: true } : {}),
      error: 'GitHub did not change the draft state.' });
  }
  return report(after ?? { ...before, draft: null }, { ok: false, outcome: 'unknown', changed: null, ownership: 'unknown',
    reason: 'unconfirmed', error: 'The draft state could not be confirmed; check the pull request before doing anything else.' });
}
