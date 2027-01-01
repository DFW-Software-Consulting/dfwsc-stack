import { execFileSync } from 'node:child_process';
import { githubAttribution } from './attribution.mjs';

const SHA = /^[a-f0-9]{40}$/;
const PASS = new Set(['success', 'neutral', 'skipped']);
const BOT = 'coderabbitai[bot]';
const BOT_APP = 'coderabbitai';
const BOT_STATUS = /^coderabbit(ai)?$/i;
const MARKER = '<!-- dfwsc-review -->';

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Unreadable ${label}; readiness is unknown.`);
  return value;
}

function array(value, label) {
  if (!Array.isArray(value)) throw new Error(`Unreadable ${label}; readiness is unknown.`);
  return value;
}

export function githubLookupError(error) {
  let response;
  try { response = JSON.parse(String(error.stdout)); } catch { /* Unknown failures stay blocking. */ }
  const rulesetsUnavailable = String(error.stderr).includes('(HTTP 403)')
    && response?.status === '403'
    && response?.message === 'Upgrade to GitHub Pro or make this repository public to enable this feature.';
  return Object.assign(new Error('GitHub lookup failed; readiness is unknown. Check gh authentication, permissions and connectivity.'),
    { rulesetsUnavailable });
}

function request(args, cwd) {
  try {
    return JSON.parse(execFileSync('gh', args, {
      cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
  } catch (error) {
    // Never echo subprocess stderr: authentication/proxy failures can contain sensitive data.
    throw githubLookupError(error);
  }
}

export function reviewAtHead(comments, login, head) {
  const mine = comments.filter(c => c.user?.login === login && typeof c.body === 'string'
    && c.body.replace(/\r\n/g, '\n').split('\n')[0] === MARKER);
  const latest = mine.sort((a, b) => a.id - b.id).at(-1);
  if (!latest) return false;
  const lines = latest.body.replace(/\r\n/g, '\n').trimEnd().split('\n');
  const verdicts = lines.filter(line => line.startsWith('**Verdict:**'));
  return verdicts.length === 1 && verdicts[0] === '**Verdict:** Ready to merge'
    && lines.at(-1) === `<!-- reviewed-head: ${head} -->`;
}

// Pure assessment of a complete snapshot. The reader validates API shapes before calling.
export function assessPullRequest({ pull, checks, statuses, required, reviews, comments, threads, login, coderabbit, botConfigured }) {
  const head = pull.head.sha;
  const missing = [];
  const failed = [], pending = [], skipped = [];
  if (pull.state !== 'open' || pull.merged === true) missing.push('open');
  if (pull.draft !== false) missing.push('draft');
  // A mergeable draft can report the state "draft"; that alone is what `draft` above already says.
  const draftState = pull.draft === true && pull.mergeable_state === 'draft';
  if (pull.mergeable !== true || !(draftState || ['clean', 'has_hooks', 'unstable'].includes(pull.mergeable_state))) missing.push('mergeability');

  // Old attempts and legacy statuses must not override their newest observation.
  const newest = (rows, key) => {
    const map = new Map();
    for (const row of rows) {
      const k = key(row);
      if (!map.has(k) || map.get(k).id < row.id) map.set(k, row);
    }
    return [...map.values()];
  };
  // GitHub's filter=latest handles reruns within suites. Different suites can
  // legitimately share an app/name: every returned check must remain visible.
  statuses = newest(statuses, s => s.context);
  // With the policy off, the bot's own checks are reported but only block when branch protection requires them.
  const requires = (context, appId) => required.some(r => r.context === context && (r.appId === null || r.appId === appId));
  const optionalCheck = c => coderabbit === 'off' && c.app.slug === BOT_APP && !requires(c.name, c.app.id);
  const optionalStatus = s => coderabbit === 'off' && BOT_STATUS.test(s.context) && s.creator?.login === BOT
    && !requires(s.context, null);
  let blocking = 0;
  for (const check of checks) {
    const into = check.status !== 'completed' ? pending : !PASS.has(check.conclusion) ? failed : null;
    if (into) {
      into.push(check.name);
      if (!optionalCheck(check)) blocking++;
    } else if (check.conclusion !== 'success') skipped.push(check.name);
  }
  for (const status of statuses) {
    if (status.state === 'success') continue;
    (status.state === 'pending' ? pending : failed).push(status.context);
    if (!optionalStatus(status)) blocking++;
  }
  for (const requirement of required) {
    const matches = checks.filter(c => c.name === requirement.context
      && (requirement.appId === null || c.app.id === requirement.appId));
    const legacy = requirement.appId === null && statuses.some(s => s.context === requirement.context);
    if (!matches.length && !legacy) {
      pending.push(`${requirement.context} (required, not reported)`);
      blocking++;
    }
  }
  if (checks.every(optionalCheck) && statuses.every(optionalStatus)) {
    pending.push('(no checks reported)');
    blocking++;
  }
  if (blocking) missing.push('ci');
  if (!reviewAtHead(comments, login, head)) missing.push('review');
  if (threads.some(t => !t.isResolved)) missing.push('review-threads');
  // A later APPROVED review can clear the same person's changes request, not another person's.
  const decisions = newest(reviews.filter(r => ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)), r => r.user.login);
  // The bot's findings still block through their review threads.
  if (decisions.some(r => r.state === 'CHANGES_REQUESTED' && !(coderabbit === 'off' && r.user.login === BOT))) missing.push('changes-requested');
  const active = coderabbit === 'required' || (coderabbit === 'auto' && (botConfigured
    || reviews.some(r => r.user.login === BOT) || comments.some(c => c.user?.login === BOT)
    || checks.some(c => c.app.slug === 'coderabbitai')
    || statuses.some(s => /coderabbit/i.test(s.context))));
  const botDecision = decisions.find(r => r.user.login === BOT);
  if (active && !(botDecision?.state === 'APPROVED' && botDecision.commit_id === head)) missing.push('coderabbit');
  return {
    ok: missing.length === 0, ready: missing.length === 0, head, missing,
    ci: { failed, pending, skipped }, coderabbit: { policy: coderabbit, active },
  };
}

export function prReady({ repo, pr, cwd = process.cwd(), coderabbit = 'off', deckId = null, run = args => request(args, cwd) }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? '')) throw new Error('--repo must be OWNER/REPO.');
  if (!/^[1-9]\d*$/.test(String(pr ?? '')) || !Number.isSafeInteger(Number(pr))) throw new Error('--pr must be a positive safe integer.');
  if (!['auto', 'required', 'off'].includes(coderabbit)) throw new Error('--coderabbit must be auto, required or off.');
  const base = `repos/${repo}`;
  const get = path => run(['api', path]);
  const pages = (path, select = x => x) => {
    const rows = [];
    for (let page = 1; page <= 50; page++) {
      const chunk = array(select(get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)), path);
      rows.push(...chunk);
      if (chunk.length < 100) return rows;
    }
    throw new Error('GitHub pagination limit reached; readiness is unknown.');
  };
  const readPull = () => {
    const pull = object(get(`${base}/pulls/${pr}`), 'pull request');
    if (!SHA.test(pull.head?.sha ?? '') || !SHA.test(pull.base?.sha ?? '') || typeof pull.base?.ref !== 'string'
      || typeof pull.draft !== 'boolean' || typeof pull.state !== 'string') throw new Error('Unreadable pull request identity.');
    if (pull.head?.ref !== undefined && typeof pull.head.ref !== 'string') throw new Error('Unreadable pull request branch.');
    if (pull.head?.repo?.full_name !== undefined && typeof pull.head.repo.full_name !== 'string') throw new Error('Unreadable pull request repository.');
    if (pull.number !== undefined && !Number.isSafeInteger(pull.number)) throw new Error('Unreadable pull request number.');
    return pull;
  };
  const pull = readPull();
  const head = pull.head.sha;
  const branchPath = `${base}/branches/${encodeURIComponent(pull.base.ref)}`;
  const branch = object(get(branchPath), 'base branch');
  if (typeof branch.protected !== 'boolean') throw new Error('Unknown base branch protection.');
  const required = [];
  const add = r => {
    object(r, 'required status checks');
    for (const context of array(r.contexts, 'required contexts')) {
      if (typeof context !== 'string') throw new Error('Unreadable required context.');
      required.push({ context, appId: null });
    }
    for (const check of array(r.checks, 'required checks')) {
      if (typeof check?.context !== 'string' || !(check.app_id === null || Number.isSafeInteger(check.app_id))) throw new Error('Unreadable required check source.');
      required.push({ context: check.context, appId: check.app_id });
    }
  };
  if (branch.protected) {
    const protection = object(branch.protection, 'branch protection');
    if (typeof protection.enabled !== 'boolean') throw new Error('Unreadable branch protection.');
    // The branch API is readable without administration permission. Its optional
    // required_status_checks field is absent when classic checks are not required.
    if (Object.hasOwn(protection, 'required_status_checks')) add(protection.required_status_checks);
  }
  // This endpoint returns active rules from repository and inherited rulesets.
  let rules, rulesets = 'read';
  try { rules = pages(`${base}/rules/branches/${encodeURIComponent(pull.base.ref)}`); }
  catch (error) {
    if (!error.rulesetsUnavailable) throw error;
    rules = [];
    rulesets = 'unsupported-plan';
  }
  for (const rule of rules) {
    if (rule.type === 'required_status_checks') {
      for (const check of array(rule.parameters?.required_status_checks, 'ruleset checks')) {
        if (typeof check?.context !== 'string' || !(check.integration_id == null || Number.isSafeInteger(check.integration_id))) throw new Error('Unreadable ruleset check.');
        required.push({ context: check.context, appId: check.integration_id ?? null });
      }
    }
  }
  const checks = pages(`${base}/commits/${head}/check-runs?filter=latest`, x => x.check_runs);
  const statuses = pages(`${base}/commits/${head}/statuses`);
  const reviews = pages(`${base}/pulls/${pr}/reviews`);
  const comments = pages(`${base}/issues/${pr}/comments`);
  for (const c of checks) if (!Number.isSafeInteger(c.id) || typeof c.name !== 'string'
    || !Number.isSafeInteger(c.app?.id) || typeof c.status !== 'string') throw new Error('Unreadable check run.');
  for (const s of statuses) if (!Number.isSafeInteger(s.id) || typeof s.context !== 'string' || typeof s.state !== 'string') throw new Error('Unreadable commit status.');
  for (const r of reviews) if (!Number.isSafeInteger(r.id) || typeof r.user?.login !== 'string'
    || typeof r.state !== 'string' || !SHA.test(r.commit_id ?? '')) throw new Error('Unreadable review.');
  for (const c of comments) if (!Number.isSafeInteger(c.id) || typeof c.user?.login !== 'string' || typeof c.body !== 'string') throw new Error('Unreadable comment.');
  const login = object(get('user'), 'authenticated user').login;
  if (typeof login !== 'string' || !login) throw new Error('Unknown review author.');
  const [owner, name] = repo.split('/');
  const threads = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const args = ['api', 'graphql', '-f', 'query=query($owner:String!,$name:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$cursor){nodes{isResolved}pageInfo{hasNextPage endCursor}}}}}',
      '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${pr}`];
    if (cursor) args.push('-f', `cursor=${cursor}`);
    const response = run(args);
    if (response.errors) throw new Error('Review thread lookup failed.');
    const result = object(response.data?.repository?.pullRequest?.reviewThreads, 'review threads');
    threads.push(...array(result.nodes, 'review threads'));
    if (typeof result.pageInfo?.hasNextPage !== 'boolean') throw new Error('Unreadable thread pagination.');
    if (!result.pageInfo.hasNextPage) break;
    if (!result.pageInfo.endCursor || result.pageInfo.endCursor === cursor || page === 49) throw new Error('Incomplete review thread pagination.');
    cursor = result.pageInfo.endCursor;
  }
  if (threads.some(t => typeof t?.isResolved !== 'boolean')) throw new Error('Unreadable review thread.');
  // A directory listing avoids treating an auth/network 404 as proof a config is absent.
  const entries = array(get(`${base}/contents?ref=${pull.base.sha}`), 'root listing');
  if (entries.length >= 1000) throw new Error('Root listing may be truncated; readiness is unknown.');
  if (entries.some(e => typeof e?.name !== 'string')) throw new Error('Unreadable root listing.');
  const botConfigured = entries.some(e => ['.coderabbit.yaml', '.coderabbit.yml'].includes(e.name));
  const result = assessPullRequest({ pull, checks, statuses, required, reviews, comments, threads, login, coderabbit, botConfigured });
  result.attribution = githubAttribution({ repo, pr: Number(pr), pull, deckId, cwd });
  if (['conflict', 'malformed', 'stale'].includes(result.attribution.consistency)) {
    result.missing.push(`attribution-${result.attribution.consistency}`);
    result.ok = result.ready = false;
  }
  const final = readPull();
  if (final.head.sha !== head || final.base.sha !== pull.base.sha || final.base.ref !== pull.base.ref
    || final.state !== pull.state || final.draft !== pull.draft || final.merged !== pull.merged
    || final.mergeable !== pull.mergeable || final.mergeable_state !== pull.mergeable_state) {
    result.missing.push('pull-request-moved');
    result.ok = result.ready = false;
  }
  // Everything passes except the draft state, so marking the pull request ready is all that is left.
  const promotable = result.missing.length === 1 && result.missing[0] === 'draft';
  return { ...result, draft: pull.draft, promotable, rulesets, repo, pr: Number(pr) };
}
