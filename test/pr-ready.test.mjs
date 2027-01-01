import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { githubLookupError, prReady } from '../scripts/pr-ready.mjs';

const head = 'a'.repeat(40), baseSha = 'b'.repeat(40);
const repo = 'example/project';
const review = `<!-- dfwsc-review -->\n## Review\n\n**Verdict:** Ready to merge\n\n<!-- reviewed-head: ${head} -->`;
function fixture(overrides = {}) {
  const pull = { state: 'open', merged: false, draft: false, mergeable: true, mergeable_state: 'clean',
    head: { sha: head }, base: { sha: baseSha, ref: 'main' } };
  const values = {
    pull, final: pull, checks: [{ id: 1, name: 'unit', status: 'completed', conclusion: 'success', app: { id: 10, slug: 'ci' } }],
    statuses: [], reviews: [], comments: [{ id: 1, user: { login: 'owner' }, body: review }],
    branch: { protected: false }, protection: { contexts: [], checks: [] }, rules: [], threads: [], contents: [], ...overrides,
  };
  let reads = 0;
  const calls = [];
  const run = args => {
    calls.push(args);
    const path = args[1];
    if (path === 'graphql') return { data: { repository: { pullRequest: { reviewThreads: {
      nodes: values.threads, pageInfo: { hasNextPage: false },
    } } } } };
    if (path === 'user') return { login: 'owner' };
    if (path === `repos/${repo}/pulls/1`) return reads++ ? values.final : values.pull;
    if (path.includes('/protection/required_status_checks')) return values.protection;
    if (path.includes('/branches/main') && !path.includes('/rules/')) return values.branch;
    if (path.includes('/rules/branches/')) return values.rules;
    if (path.includes('/check-runs')) return { check_runs: values.checks };
    if (path.includes('/statuses')) return values.statuses;
    if (path.includes('/reviews?')) return values.reviews;
    if (path.includes('/comments?')) return values.comments;
    if (path.includes('/contents?')) return values.contents;
    throw new Error(`Unexpected test request: ${path}`);
  };
  return { run, values, calls };
}
const check = (changes, policy = 'auto') => prReady({ repo, pr: 1, coderabbit: policy, run: fixture(changes).run });

test('ready snapshot uses only read-only API calls and no local stamp', () => {
  const f = fixture();
  const result = prReady({ repo, pr: 1, run: f.run });
  assert.equal(result.ready, true);
  assert.equal(result.head, head);
  assert.equal(f.calls.every(args => args[0] === 'api' && !args.includes('--method')), true);
});
test('attribution records authoritative PR identity and unknown Deck metadata explicitly', () => {
  const f = fixture({ pull: { ...fixture().values.pull, number: 1, head: { sha: head, ref: 'feature', repo: { full_name: repo } } } });
  const result = prReady({ repo, pr: 1, run: f.run });
  assert.deepEqual(result.attribution, {
    deckId: null, repository: repo, issuePrNumber: 1, branch: 'feature', headSha: head,
    source: 'github-pr', consistency: 'validated',
    diagnostics: [
      'Local checkout is not bound to the PR repository; local attribution was not used.',
      'Deck ID is unknown; no authoritative Deck/Craft metadata source is configured.',
    ],
  });
});

test('conflicting and malformed attribution cannot authorize readiness', () => {
  assert.equal(check({ pull: { ...fixture().values.pull, number: 2 } }).missing.includes('attribution-conflict'), true);
  assert.equal(check({ pull: { ...fixture().values.pull, head: { sha: head, repo: { full_name: 'other/repo' } } } }).missing.includes('attribution-conflict'), true);
  assert.throws(() => check({ pull: { ...fixture().values.pull, head: { sha: head, ref: 3 } } }), /branch/);
  assert.throws(() => prReady({ repo, pr: 1, deckId: '!', run: fixture().run }), /Malformed Deck ID/);
});

function stalenessFixture(t, remote) {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-attribution-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'test@example.invalid');
  git('checkout', '-b', 'feature');
  if (remote) git('remote', 'add', 'origin', remote);
  writeFileSync(join(root, 'file'), 'one'); git('add', '.'); git('commit', '-m', 'one');
  const oldHead = git('rev-parse', 'HEAD');
  writeFileSync(join(root, 'file'), 'two'); git('commit', '-am', 'two');
  const f = fixture({ pull: { ...fixture().values.pull, head: { sha: oldHead, ref: 'feature', repo: { full_name: repo } } } });
  return prReady({ repo, pr: 1, cwd: root, run: f.run });
}

test('local branch pushed past the observed PR head is stale and cannot authorize publication', t => {
  for (const remote of ['git@github.com:Example/Project.git', 'https://github.com/example/project']) {
    const result = stalenessFixture(t, remote);
    assert.equal(result.ready, false);
    assert.equal(result.attribution.consistency, 'stale');
    assert.ok(result.missing.includes('attribution-stale'));
  }
});

test('a checkout of a different or unknown repository is never reported stale', t => {
  for (const remote of [null, 'git@github.com:other/project.git']) {
    const result = stalenessFixture(t, remote);
    assert.equal(result.missing.includes('attribution-stale'), false);
    assert.notEqual(result.attribution.consistency, 'stale');
    assert.ok(result.attribution.diagnostics.some(d => /not bound/.test(d)));
  }
});

test('no checks, missing required check, wrong integration, pending and failure cannot pass', () => {
  assert.deepEqual(check({ checks: [] }).missing, ['ci']);
  for (const status of ['queued', 'in_progress']) assert.equal(check({ checks: [{ id: 1, name: 'unit', status, app: { id: 10 } }] }).ready, false);
  for (const conclusion of ['failure', 'cancelled', 'timed_out', 'action_required', null, 'new-unknown']) {
    assert.deepEqual(check({ checks: [{ id: 1, name: 'unit', status: 'completed', conclusion, app: { id: 10 } }] }).ci.failed, ['unit']);
  }
  assert.equal(check({ branch: { protected: true, protection: { enabled: true, required_status_checks: { contexts: ['absent'], checks: [] } } } }).ready, false);
  assert.equal(check({ branch: { protected: true, protection: { enabled: true, required_status_checks: { contexts: [], checks: [{ context: 'unit', app_id: 20 }] } } } }).ready, false);
  assert.equal(check({ rules: [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'unit', integration_id: 20 }] } }] }).ready, false);
});

test('latest legacy statuses supersede old failure; distinct check suites never hide failure', () => {
  const statuses = [
    { id: 1, context: 'deploy', state: 'failure' }, { id: 3, context: 'deploy', state: 'success' },
  ];
  assert.equal(check({ statuses }).ready, true);
  assert.equal(check({ statuses: statuses.reverse() }).ready, true);
  const c = fixture().values.checks[0];
  assert.equal(check({ checks: [{ ...c, id: 0, conclusion: 'failure', check_suite: { id: 100 } }, { ...c, check_suite: { id: 200 } }] }).ready, false);
  assert.deepEqual(check({ checks: [{ ...c, conclusion: 'skipped' }] }).ci.skipped, ['unit']);
  assert.equal(check({ statuses: [{ id: 1, context: 'deploy', state: 'pending' }] }).ready, false);
});

test('protected branches use readable branch metadata without requiring admin access', () => {
  const f = fixture({ branch: { protected: true, protection: { enabled: true, required_status_checks: { contexts: ['unit'], checks: [] } } } });
  const result = prReady({ repo, pr: 1, run: args => {
    if (args[1].includes('/protection/')) throw new Error('admin access denied');
    return f.run(args);
  } });
  assert.equal(result.ready, true);
  assert.equal(check({ branch: { protected: true, protection: { enabled: true } } }).ready, true);
  assert.throws(() => check({ branch: { protected: true } }), /protection/);
});

test('ruleset-only protection is assessed even when classic protection is disabled', () => {
  const branch = { protected: true, protection: { enabled: false } };
  const rule = context => ({ type: 'required_status_checks', parameters: {
    required_status_checks: [{ context, integration_id: 10 }],
  } });
  assert.equal(check({ branch, rules: [rule('unit')] }).ready, true);
  assert.equal(check({ branch, rules: [rule('absent')] }).ready, false);
  assert.throws(() => check({ branch: { protected: true, protection: { enabled: 'false' } } }), /protection/);
});

test('root listings are not paginated and the endpoint cap fails closed', () => {
  const f = fixture({ contents: Array.from({ length: 150 }, (_, i) => ({ name: `file-${i}` })) });
  assert.equal(prReady({ repo, pr: 1, run: f.run }).ready, true);
  assert.equal(f.calls.filter(args => args[1].includes('/contents?')).length, 1);
  assert.throws(() => check({ contents: Array.from({ length: 1000 }, (_, i) => ({ name: `file-${i}` })) }), /listing/);
});

test('final mergeability changes and CodeRabbit legacy activity are not ignored', () => {
  const { pull } = fixture().values;
  assert.equal(check({ final: { ...pull, mergeable: false } }).ready, false);
  assert.equal(check({ final: { ...pull, mergeable_state: 'blocked' } }).ready, false);
  assert.equal(check({ statuses: [{ id: 1, context: 'CodeRabbit', state: 'success' }] }).ready, false);
});

test('stale, foreign, conflicting, malformed and superseded review verdicts cannot pass', () => {
  for (const comments of [
    [{ id: 1, user: { login: 'other' }, body: review }],
    [{ id: 1, user: { login: 'owner' }, body: review.replace(head, baseSha) }],
    [{ id: 1, user: { login: 'owner' }, body: `${review}\ntrailing text` }],
    [{ id: 1, user: { login: 'owner' }, body: review.replace('## Review', '**Verdict:** Needs rework') }],
    [{ id: 1, user: { login: 'owner' }, body: review }, { id: 2, user: { login: 'owner' }, body: review.replace('Ready to merge', 'Needs rework') }],
  ]) assert.equal(check({ comments }).missing.includes('review'), true);
  assert.equal(check({ threads: [{ isResolved: false }] }).ready, false);
  const r = { id: 1, user: { login: 'person' }, state: 'CHANGES_REQUESTED', commit_id: baseSha };
  assert.equal(check({ reviews: [r] }).ready, false);
  assert.equal(check({ reviews: [r, { ...r, id: 2, state: 'APPROVED', commit_id: head }] }).ready, true);
});

test('CodeRabbit is configurable but requires current-head approval when active', () => {
  assert.equal(check({}, 'required').ready, false);
  assert.equal(check({ contents: [{ name: '.coderabbit.yaml' }] }).ready, false);
  assert.equal(check({ contents: [{ name: '.coderabbit.yaml' }] }, 'off').ready, true);
  const r = { id: 1, user: { login: 'coderabbitai[bot]' }, state: 'APPROVED', commit_id: head };
  assert.equal(check({ reviews: [r] }).ready, true);
  assert.equal(check({ reviews: [{ ...r, commit_id: baseSha }] }).ready, false);
  assert.equal(check({ reviews: [r, { ...r, id: 2, state: 'CHANGES_REQUESTED' }] }).ready, false);
});

test('draft, conflicts, pending mergeability, closed and moving head/base block readiness', () => {
  const { pull } = fixture().values;
  for (const changed of [{ draft: true }, { state: 'closed' }, { merged: true },
    { mergeable: null }, { mergeable: false }, { mergeable_state: 'blocked' }]) {
    const value = { ...pull, ...changed };
    assert.equal(check({ pull: value, final: value }).ready, false);
  }
  assert.equal(check({ final: { ...pull, head: { sha: baseSha } } }).ready, false);
  assert.equal(check({ final: { ...pull, base: { ...pull.base, sha: head } } }).ready, false);
});

test('malformed shapes, failed reads and pagination truncation never produce ready', () => {
  for (const values of [{ branch: {} }, { checks: null }, { statuses: [{}] }, { reviews: [{}] }, { comments: [{}] }, { threads: [{}] }]) {
    assert.throws(() => check(values));
  }
  assert.throws(() => prReady({ repo, pr: 1, run: () => { throw new Error('denied'); } }));
  assert.throws(() => check({ checks: Array(100).fill(fixture().values.checks[0]) }), /pagination limit/);
  for (const invalid of [{ repo: '-bad', pr: 1 }, { repo, pr: 0 }, { repo, pr: '1;write' }, { repo, pr: 1, coderabbit: 'yes' }]) {
    assert.throws(() => prReady({ ...invalid, run: () => { throw new Error('must not call'); } }));
  }
});

test('CLI rejects missing and invalid pr-ready arguments before any API read', () => {
  const result = spawnSync(process.execPath, ['bin/dfwsc-stack.mjs', 'pr-ready', '--repo', repo], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).ready, false);
  assert.match(JSON.parse(result.stdout).error, /--pr must/);
});

test('only the exact unsupported-plan response may omit unavailable rulesets', () => {
  const error = githubLookupError({
    stdout: JSON.stringify({ status: '403', message: 'Upgrade to GitHub Pro or make this repository public to enable this feature.' }),
    stderr: 'gh: upgrade (HTTP 403)',
  });
  assert.equal(error.rulesetsUnavailable, true);
  assert.equal(githubLookupError({ stdout: '{"status":"403","message":"Resource not accessible"}', stderr: '(HTTP 403)' }).rulesetsUnavailable, false);
  assert.equal(githubLookupError({ stdout: 'not JSON', stderr: '(HTTP 403)' }).rulesetsUnavailable, false);
  const f = fixture();
  const result = prReady({ repo, pr: 1, run: args => {
    if (args[1].includes('/rules/branches/')) throw error;
    return f.run(args);
  } });
  assert.equal(result.ready, true);
  assert.equal(result.rulesets, 'unsupported-plan');
  assert.throws(() => prReady({ repo, pr: 1, run: args => {
    if (args[1].includes('/rules/branches/')) throw githubLookupError({});
    return fixture().run(args);
  } }));
});

// GitHub may report mergeable_state "draft" for a draft; both shapes must be promotable.
const draftPull = (changes = {}) => {
  const value = { ...fixture().values.pull, draft: true, ...changes };
  return { pull: value, final: value };
};
const byDefault = changes => prReady({ repo, pr: 1, run: fixture(changes).run });

test('a clean draft is promotable and not ready', () => {
  for (const mergeable_state of ['clean', 'draft']) {
    const result = byDefault(draftPull({ mergeable_state }));
    assert.equal(result.draft, true);
    assert.equal(result.promotable, true);
    assert.equal(result.ready, false);
    assert.equal(result.ok, false);
    assert.deepEqual(result.missing, ['draft']);
  }
  const ready = byDefault({});
  assert.equal(ready.draft, false);
  assert.equal(ready.promotable, false);
});

test('a draft with failed CI, a stale review, conflicts or a moved head is not promotable', () => {
  const failing = [{ id: 1, name: 'unit', status: 'completed', conclusion: 'failure', app: { id: 10 } }];
  const stale = [{ id: 1, user: { login: 'owner' }, body: review.replace(head, baseSha) }];
  for (const [changes, missing] of [
    [{ ...draftPull(), checks: failing }, 'ci'],
    [{ ...draftPull(), comments: stale }, 'review'],
    [draftPull({ mergeable: false, mergeable_state: 'dirty' }), 'mergeability'],
    [draftPull({ mergeable: null, mergeable_state: 'draft' }), 'mergeability'],
    [draftPull({ mergeable: false, mergeable_state: 'draft' }), 'mergeability'],
    [{ ...draftPull(), final: { ...draftPull().pull, head: { sha: baseSha } } }, 'pull-request-moved'],
  ]) {
    const result = byDefault(changes);
    assert.equal(result.promotable, false);
    assert.ok(result.missing.includes(missing), `${missing}: ${result.missing}`);
  }
  // Only a draft may report mergeable_state "draft".
  const value = { ...fixture().values.pull, mergeable_state: 'draft' };
  assert.ok(byDefault({ pull: value, final: value }).missing.includes('mergeability'));
});

const bot = { login: 'coderabbitai[bot]' };
const botPending = { id: 9, context: 'CodeRabbit', state: 'pending', creator: bot };
const botCheck = { id: 9, name: 'CodeRabbit', status: 'in_progress', app: { id: 347564, slug: 'coderabbitai' } };
const botChanges = { id: 1, user: bot, state: 'CHANGES_REQUESTED', commit_id: baseSha };
const unit = fixture().values.checks[0];

test('by default the review bot never holds a pull request back', () => {
  for (const changes of [
    { contents: [{ name: '.coderabbit.yaml' }] },
    { statuses: [botPending] },
    { statuses: [{ ...botPending, state: 'failure' }] },
    { checks: [unit, botCheck] },
    { reviews: [botChanges], threads: [{ isResolved: true }] },
  ]) {
    const result = byDefault({ ...draftPull(), ...changes });
    assert.equal(result.promotable, true, JSON.stringify([changes, result.missing]));
    assert.equal(result.coderabbit.policy, 'off');
    assert.equal(result.coderabbit.active, false);
  }
  assert.deepEqual(byDefault({ statuses: [botPending] }).ci.pending, ['CodeRabbit'], 'still reported');
});

test('by default unresolved threads, a person and branch protection still block', () => {
  const blocks = (changes, missing) => {
    const result = byDefault({ ...draftPull(), ...changes });
    assert.equal(result.promotable, false, JSON.stringify(changes));
    assert.ok(result.missing.includes(missing), `${missing}: ${result.missing}`);
  };
  blocks({ reviews: [botChanges], threads: [{ isResolved: false }] }, 'review-threads');
  blocks({ reviews: [botChanges, { ...botChanges, id: 2, user: { login: 'person' } }] }, 'changes-requested');
  blocks({ statuses: [botPending], branch: { protected: true, protection: { enabled: true,
    required_status_checks: { contexts: ['CodeRabbit'], checks: [] } } } }, 'ci');
  blocks({ checks: [unit, botCheck], rules: [{ type: 'required_status_checks',
    parameters: { required_status_checks: [{ context: 'CodeRabbit', integration_id: 347564 }] } }] }, 'ci');
  // The bot's own check is not evidence that CI ran.
  blocks({ checks: [], statuses: [{ ...botPending, state: 'success' }] }, 'ci');
  // Another check with a similar name is not the bot's.
  blocks({ statuses: [{ id: 9, context: 'coderabbit-config-lint', state: 'failure' }] }, 'ci');
});

test('required and auto keep waiting for the review bot', () => {
  for (const policy of ['required', 'auto']) {
    const result = check({ ...draftPull(), statuses: [botPending] }, policy);
    assert.equal(result.promotable, false);
    assert.deepEqual(result.missing, ['draft', 'ci', 'coderabbit']);
  }
  assert.ok(check({ reviews: [botChanges] }, 'auto').missing.includes('changes-requested'));
});

test('only a status the bot created is exempt', () => {
  for (const creator of [undefined, null, {}, { login: 'person' }, { login: 'coderabbitai' }]) {
    for (const state of ['pending', 'failure']) {
      const result = byDefault({ ...draftPull(), statuses: [{ ...botPending, state, creator }] });
      assert.equal(result.promotable, false, JSON.stringify([state, creator]));
      assert.ok(result.missing.includes('ci'));
    }
  }
});
