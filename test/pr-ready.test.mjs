import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { prReady } from '../scripts/pr-ready.mjs';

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

test('no checks, missing required check, wrong integration, pending and failure cannot pass', () => {
  assert.deepEqual(check({ checks: [] }).missing, ['ci']);
  for (const status of ['queued', 'in_progress']) assert.equal(check({ checks: [{ id: 1, name: 'unit', status, app: { id: 10 } }] }).ready, false);
  for (const conclusion of ['failure', 'cancelled', 'timed_out', 'action_required', null, 'new-unknown']) {
    assert.deepEqual(check({ checks: [{ id: 1, name: 'unit', status: 'completed', conclusion, app: { id: 10 } }] }).ci.failed, ['unit']);
  }
  assert.equal(check({ branch: { protected: true }, protection: { contexts: ['absent'] } }).ready, false);
  assert.equal(check({ branch: { protected: true }, protection: { checks: [{ context: 'unit', app_id: 20 }] } }).ready, false);
  assert.equal(check({ rules: [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'unit', integration_id: 20 }] } }] }).ready, false);
});

test('newest status and check attempts supersede old failure, skipped is disclosed', () => {
  const statuses = [
    { id: 1, context: 'deploy', state: 'failure' }, { id: 3, context: 'deploy', state: 'success' },
  ];
  assert.equal(check({ statuses }).ready, true);
  assert.equal(check({ statuses: statuses.reverse() }).ready, true);
  const c = fixture().values.checks[0];
  assert.equal(check({ checks: [{ ...c, id: 0, conclusion: 'failure' }, c] }).ready, true);
  assert.deepEqual(check({ checks: [{ ...c, conclusion: 'skipped' }] }).ci.skipped, ['unit']);
  assert.equal(check({ statuses: [{ id: 1, context: 'deploy', state: 'pending' }] }).ready, false);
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
  assert.match(result.stderr, /--pr must/);
});
