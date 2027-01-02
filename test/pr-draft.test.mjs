import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prDraft } from '../scripts/pr-draft.mjs';

const head = 'a'.repeat(40), nextHead = 'c'.repeat(40), baseSha = 'b'.repeat(40);
const repo = 'example/project';

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function directory(t) {
  const base = mkdtempSync(join(tmpdir(), 'dfwsc-pr-draft-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}
function checkoutAt(root) {
  git(root, 'init', '-q');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'one');
  return root;
}
const recordFile = root => join(root, '.git/dfwsc/pr-draft/example/project/1.json');

// An in-memory pull request behind the same gh arguments the command sends.
function github(initial = {}) {
  const state = { draft: true, open: true, merged: false, head, ci: 'success', events: [], nextId: 100, ...initial };
  const calls = [];
  const toggle = draft => {
    state.draft = draft;
    state.events.push({ id: state.nextId++, event: draft ? 'convert_to_draft' : 'ready_for_review' });
  };
  const verdict = () => `<!-- dfwsc-review -->\n**Verdict:** Ready to merge\n\n<!-- reviewed-head: ${state.head} -->`;
  const run = args => {
    calls.push(args);
    if (state.intercept) {
      const value = state.intercept(args);
      if (value !== undefined) return value;
    }
    if (args[0] === 'pr') {
      assert.deepEqual(args.slice(0, 5), ['pr', 'ready', '1', '--repo', repo]);
      toggle(args.includes('--undo'));
      return '';
    }
    const path = args[1].replace('Example/Project', repo); // GitHub names ignore case
    if (path === 'graphql') return { data: { repository: { pullRequest: { reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } } } } } };
    if (path === 'user') return { login: 'owner' };
    if (path === `repos/${repo}/pulls/1`) return { state: state.open ? 'open' : 'closed', merged: state.merged, draft: state.draft,
      mergeable: true, mergeable_state: 'clean', head: { sha: state.head }, base: { sha: baseSha, ref: 'main' } };
    if (path.startsWith(`repos/${repo}/issues/1/timeline?`)) return [{ event: 'committed' }, ...state.events];
    if (path.includes('/rules/branches/')) return [];
    if (path.includes('/branches/main')) return { protected: false };
    if (path.includes('/check-runs')) return { check_runs: [{ id: 1, name: 'unit', status: 'completed', conclusion: state.ci, app: { id: 10, slug: 'ci' } }] };
    if (path.includes('/statuses')) return [];
    if (path.includes('/reviews?')) return [];
    if (path.includes('/comments?')) return [{ id: 1, user: { login: 'owner' }, body: verdict() }];
    if (path.includes('/contents?')) return [];
    throw new Error(`Unexpected test request: ${args.join(' ')}`);
  };
  return { state, run, calls, toggle, mutations: () => calls.filter(args => args[0] === 'pr') };
}

function setup(t, initial) {
  const root = checkoutAt(directory(t));
  const gh = github({ head: git(root, 'rev-parse', 'HEAD'), ...initial });
  const go = (action, options = {}) => prDraft({ action, repo, pr: 1, target: root, run: gh.run, wait: () => {}, ...options });
  return { root, gh, go };
}
const saved = root => readFileSync(recordFile(root), 'utf8');

test('record then ready then undo tracks the state the stack set', (t) => {
  const { root, gh, go } = setup(t);
  assert.equal(go('record').ok, true);
  assert.deepEqual([go('status').ownership, go('status').draft], ['stack', true]);

  const ready = go('ready');
  assert.deepEqual([ready.ok, ready.outcome, ready.changed, ready.draft], [true, 'confirmed', true, false]);
  assert.deepEqual(gh.mutations(), [['pr', 'ready', '1', '--repo', repo]]);
  assert.deepEqual(JSON.parse(saved(root)), { ...JSON.parse(saved(root)), schemaVersion: 1, repo, pr: 1, draft: false, eventId: 100, head: gh.state.head });
  assert.deepEqual([go('status').ownership, go('status').headMoved], ['stack', false]);
  assert.equal(go('ready').changed, false, 'a repeat changes nothing');

  gh.state.head = nextHead;
  assert.equal(go('status').headMoved, true);
  const undone = go('undo');
  assert.deepEqual([undone.ok, undone.outcome, undone.draft], [true, 'confirmed', true]);
  assert.deepEqual(gh.mutations().at(-1), ['pr', 'ready', '1', '--repo', repo, '--undo']);
  assert.deepEqual([go('status').ownership, go('status').headMoved], ['stack', false]);
  assert.equal(go('undo').changed, false);
  assert.equal(gh.mutations().length, 2);
});

test('with no record, ready and undo ask first and --confirmed works', (t) => {
  for (const [action, draft] of [['ready', true], ['undo', false]]) {
    const { root, gh, go } = setup(t, { draft });
    assert.equal(go('status').ownership, 'unknown');
    assert.equal(go('status').reason, 'no-record');
    const refused = go(action);
    assert.deepEqual([refused.ok, refused.refused, refused.changed], [false, 'needs-confirmation', false]);
    assert.equal(gh.mutations().length, 0);
    assert.equal(existsSync(recordFile(root)), false);
    const confirmed = go(action, { confirmed: true });
    assert.deepEqual([confirmed.ok, confirmed.draft], [true, !draft]);
    assert.equal(go('status').ownership, 'stack');
  }
});

test('a toggle by the user makes the state theirs again', (t) => {
  const { root, gh, go } = setup(t);
  go('record');
  gh.toggle(false);
  gh.toggle(true);
  const before = saved(root);
  assert.deepEqual([go('status').ownership, go('status').reason], ['unknown', 'changed-since-recorded']);
  assert.equal(go('ready').refused, 'needs-confirmation');
  assert.equal(gh.mutations().length, 0);
  assert.equal(saved(root), before);
  assert.equal(go('ready', { confirmed: true }).ok, true);
});

test('a pull request the user marked ready is not put back without asking', (t) => {
  const { gh, go } = setup(t);
  go('record');
  gh.toggle(false);
  assert.equal(go('undo').refused, 'needs-confirmation');
  assert.equal(gh.state.draft, false);
});

test('ready refuses a head that is not promotable, confirmed or not', (t) => {
  const { gh, go } = setup(t, { ci: 'failure' });
  go('record');
  for (const confirmed of [false, true]) {
    const result = go('ready', { confirmed });
    assert.deepEqual([result.ok, result.refused], [false, 'not-promotable']);
    assert.deepEqual(result.missing, ['draft', 'ci']);
  }
  assert.equal(gh.mutations().length, 0);
});

test('ready passes the review bot policy to the readiness check', (t) => {
  const { go } = setup(t);
  go('record');
  assert.deepEqual(go('ready', { coderabbit: 'required' }).missing, ['draft', 'coderabbit']);
});

test('a draft without the required bot approval is not promoted and nothing changes', (t) => {
  const { root, gh, go } = setup(t);
  go('record');
  const before = saved(root);
  const result = go('ready', { coderabbit: 'required' });
  assert.deepEqual([result.ok, result.refused, result.changed], [false, 'not-promotable', false]);
  assert.deepEqual(result.missing, ['draft', 'coderabbit']);
  assert.equal(gh.mutations().length, 0);
  assert.equal(gh.state.draft, true);
  assert.equal(saved(root), before);
});

test('record only claims a new open draft that nobody toggled', (t) => {
  for (const initial of [{ draft: false }, { open: false }, { events: [{ id: 5, event: 'convert_to_draft' }] }]) {
    const { root, go } = setup(t, initial);
    const result = go('record');
    assert.deepEqual([result.ok, result.refused], [false, 'not-new-draft']);
    assert.equal(existsSync(recordFile(root)), false);
  }
});

test('closed and merged pull requests are never changed', (t) => {
  for (const initial of [{ open: false }, { open: false, merged: true }]) {
    const { gh, go } = setup(t, initial);
    for (const action of ['ready', 'undo']) assert.equal(go(action, { confirmed: true }).refused, 'not-open');
    assert.equal(gh.mutations().length, 0);
  }
});

test('a failed GitHub call leaves the record unchanged', (t) => {
  const { root, gh, go } = setup(t);
  go('record');
  const before = saved(root);
  gh.state.intercept = args => { if (args[0] === 'pr') throw new Error('denied'); };
  const result = go('ready');
  assert.deepEqual([result.ok, result.outcome, result.changed, result.draft], [false, 'failed', false, true]);
  assert.equal(saved(root), before);
});

test('a half-succeeded or unreadable result is unknown and never recorded', (t) => {
  const cases = {
    'error after the change applied': gh => args => { if (args[0] === 'pr') { gh.toggle(false); throw new Error('timeout'); } },
    'success but no visible event': gh => args => { if (args[0] === 'pr') { gh.state.draft = false; return ''; } },
    'success but nothing changed': () => args => (args[0] === 'pr' ? '' : undefined),
    'the reread fails': gh => {
      let sent = false;
      return args => {
        if (args[0] === 'pr') { sent = true; return ''; }
        if (sent) throw new Error('offline');
      };
    },
  };
  for (const [name, intercept] of Object.entries(cases)) {
    const { root, gh, go } = setup(t);
    go('record');
    const before = saved(root);
    gh.state.intercept = intercept(gh);
    const result = go('ready');
    assert.deepEqual([result.ok, result.outcome, result.changed], [false, 'unknown', null], name);
    assert.equal(saved(root), before, name);
  }
});

test('a delayed timeline event is read again before giving up', (t) => {
  const { gh, go } = setup(t);
  go('record');
  let hidden = 2;
  gh.state.intercept = args => {
    if (args[0] === 'api' && args[1].includes('/timeline?') && gh.mutations().length && hidden-- > 0) return [];
  };
  assert.equal(go('ready').outcome, 'confirmed');
});

test('a damaged, old or foreign record is unknown', (t) => {
  const { root, go } = setup(t);
  go('record');
  const good = JSON.parse(saved(root));
  for (const text of ['{', 'null', JSON.stringify({ ...good, schemaVersion: 0 }), JSON.stringify({ ...good, repo: 'other/project' }),
    JSON.stringify({ ...good, pr: 2 }), JSON.stringify({ ...good, draft: 'true' })]) {
    writeFileSync(recordFile(root), text);
    assert.deepEqual([go('status').ownership, go('status').reason], ['unknown', 'damaged-record'], text);
    assert.equal(go('ready').refused, 'needs-confirmation');
  }
  assert.equal(go('ready', { confirmed: true }).ok, true);
  assert.equal(go('status').ownership, 'stack');
});

test('worktrees share one record and a new clone has none', (t) => {
  const { root, gh, go } = setup(t);
  go('record');
  const linked = join(directory(t), 'linked');
  git(root, 'worktree', 'add', '-q', '-b', 'feature', linked);
  assert.equal(prDraft({ action: 'status', repo: 'Example/Project', pr: 1, target: linked, run: gh.run }).ownership, 'stack');
  const clone = join(directory(t), 'clone');
  git(root, 'clone', '-q', root, clone);
  assert.equal(prDraft({ action: 'status', repo, pr: 1, target: clone, run: gh.run }).ownership, 'unknown');
  assert.deepEqual(readdirSync(join(root, '.git/dfwsc/pr-draft/example/project')), ['1.json']);
});

test('bad input and a target outside Git are refused before any GitHub call', (t) => {
  const { root, gh } = setup(t);
  const plain = directory(t);
  for (const options of [{ repo: '../..' }, { repo: 'bad' }, { pr: '1;x' }, { action: 'merge' }, { target: plain }]) {
    assert.throws(() => prDraft({ action: 'status', repo, pr: 1, target: root, run: gh.run, ...options }));
  }
  assert.equal(gh.calls.length, 0);
});

test('a repository without drafts is reported as such, without echoing GitHub output', (t) => {
  const { root, gh, go } = setup(t, { draft: false });
  gh.state.intercept = args => {
    if (args[0] === 'pr') throw Object.assign(new Error('exit 1'), { stderr: 'Draft pull requests are not supported in this repository. secret' });
  };
  const result = go('undo', { confirmed: true });
  assert.deepEqual([result.ok, result.outcome, result.draftsUnsupported, result.draft], [false, 'failed', true, false]);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.equal(existsSync(recordFile(root)), false);
});

test('record refuses a draft whose head is not the checkout HEAD', (t) => {
  const { root, go } = setup(t, { head: nextHead });
  const result = go('record');
  assert.deepEqual([result.ok, result.refused], [false, 'head-mismatch']);
  assert.match(result.error, /not this checkout's HEAD/);
  assert.equal(existsSync(recordFile(root)), false);
});

test('a change between the readiness read and the write is refused', (t) => {
  const changes = {
    'the user toggles': gh => { gh.toggle(false); gh.toggle(true); },
    'the user marks it ready': gh => gh.toggle(false),
    'the head moves': gh => { gh.state.head = nextHead; },
  };
  for (const [name, change] of Object.entries(changes)) {
    const { root, gh, go } = setup(t);
    go('record');
    const before = saved(root);
    // After the root listing, readiness reads the pull request once more; the next read is the one before the write.
    let listed = false, reads = 0;
    gh.state.intercept = args => {
      if (args[1]?.includes('/contents?')) listed = true;
      else if (listed && args[1] === `repos/${repo}/pulls/1` && ++reads === 2) change(gh);
    };
    const result = go('ready');
    assert.deepEqual([result.ok, result.refused, result.changed], [false, 'changed-before-write', false], name);
    assert.equal(gh.mutations().length, 0, name);
    assert.equal(saved(root), before, name);
  }
});

test('a head that moves between the first read and readiness is not promoted', (t) => {
  const { gh, go } = setup(t);
  go('record');
  let reads = 0;
  gh.state.intercept = args => {
    if (args[1] === `repos/${repo}/pulls/1` && ++reads === 2) gh.state.head = nextHead;
  };
  assert.equal(go('ready').refused, 'not-promotable');
  assert.equal(gh.mutations().length, 0);
});

test('a confirmed change that cannot be recorded is not ok', (t) => {
  const { root, gh, go } = setup(t);
  go('record');
  gh.state.intercept = args => {
    if (args[0] !== 'pr') return;
    rmSync(recordFile(root));
    mkdirSync(recordFile(root));
  };
  const result = go('ready');
  assert.deepEqual([result.ok, result.outcome, result.reason, result.ownership], [false, 'confirmed', 'record-not-written', 'unknown']);
});
