import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { inspectUpstreams, advanceBaseline } from '../scripts/upstream-watch.mjs';

const response = (value, status = 200, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: new Map(Object.entries(headers)), text: async () => JSON.stringify(value) });
function fixture(t, baseline = null) {
  const cwd = mkdtempSync(join(tmpdir(), 'upstream-watch-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, '.github-upstreams.json'), JSON.stringify({ schemaVersion: 1, upstreams: [
    { id: 'cyc', repository: 'TheDThompsonDev/cyc-stack', kind: 'cyc', watchedPaths: ['src'], localMappings: [{ upstream: 'src', local: 'vendor/src' }] },
    { id: 'craft', repository: 'Craft-Digital-Ai/craft-stack', kind: 'craft', watchedPaths: ['src'], localMappings: [] },
  ] }));
  if (baseline) writeFileSync(join(cwd, 'baseline.json'), JSON.stringify(baseline));
  return cwd;
}

test('first run requires baseline and missing Craft token is auth error', async (t) => {
  const cwd = fixture(t);
  const report = await inspectUpstreams({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: 'baseline.json', fetchImpl: async () => response([]), env: {} });
  assert.deepEqual(report.results.map((r) => r.state), ['auth-error', 'baseline-required']);
});

test('compare filters watched paths and preserves rename names without patches', async (t) => {
  const cwd = fixture(t, { schemaVersion: 1, upstreams: { craft: { sha: 'old' }, cyc: { release: null, tag: null } } });
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('/commits?')) return response([{ sha: 'new' }]);
    if (url.includes('/compare/')) return response({ files: [
      { filename: 'src/new.js', previous_filename: 'src/old.js', status: 'renamed', additions: 1, deletions: 2, changes: 3, patch: 'SECRET' },
      { filename: 'docs/noise.md', status: 'modified' },
    ] });
    if (url.includes('/releases')) return response([]);
    return response([]);
  };
  const report = await inspectUpstreams({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: 'baseline.json', fetchImpl, env: { CRAFTSTACK_GITHUB_TOKEN: 'secret' } });
  const craft = report.results.find((r) => r.id === 'craft');
  assert.equal(craft.state, 'changed');
  assert.deepEqual(craft.files[0], { filename: 'src/new.js', previous_filename: 'src/old.js', status: 'renamed', additions: 1, deletions: 2, changes: 3 });
  assert.ok(calls.every((url) => !url.includes('secret')));
});

test('baseline advancement is explicit and atomic', async (t) => {
  const cwd = fixture(t);
  const report = await advanceBaseline({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: 'baseline.json', fetchImpl: async (url) => url.includes('/commits?') ? response([{ sha: 'sha' }]) : response([]), env: { CRAFTSTACK_GITHUB_TOKEN: 'x' } });
  assert.equal(report.advanced, true);
});

test('timeout is unavailable without mutating the abort error', async (t) => {
  const cwd = fixture(t, { schemaVersion: 1, upstreams: { craft: { sha: 'old' }, cyc: { release: null, tag: null } } });
  const abort = Object.assign(new Error('original'), { name: 'AbortError' });
  const report = await inspectUpstreams({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: 'baseline.json', fetchImpl: async () => { throw abort; }, env: { CRAFTSTACK_GITHUB_TOKEN: 'x' } });
  const cyc = report.results.find((result) => result.id === 'cyc');
  assert.equal(cyc.state, 'unavailable');
  assert.equal(cyc.reason, 'timeout');
  assert.equal(abort.message, 'original');
});

test('compare responses at the 300-file cap are partial and prevent baseline advancement', async (t) => {
  const cwd = fixture(t, { schemaVersion: 1, upstreams: { craft: { sha: 'old' }, cyc: { release: null, tag: null } } });
  const fetchImpl = async (url) => {
    if (url.includes('/commits?')) return response([{ sha: 'new' }]);
    if (url.includes('/compare/')) {
      return response({ files: Array.from({ length: 300 }, (_, index) => ({ filename: `src/${index}.js`, status: 'modified' })) });
    }
    if (url.includes('/releases') || url.includes('/tags')) return response([]);
    return response([]);
  };
  const report = await inspectUpstreams({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: 'baseline.json', fetchImpl, env: { CRAFTSTACK_GITHUB_TOKEN: 'x' } });
  const craft = report.results.find((result) => result.id === 'craft');
  assert.equal(craft.state, 'partial');
  assert.equal(craft.partial, true);
  assert.equal(craft.partialReason, 'compare-file-cap-or-malformed');
  await assert.rejects(() => advanceBaseline({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: 'baseline.json', fetchImpl, env: { CRAFTSTACK_GITHUB_TOKEN: 'x' } }), /partial upstream comparison/);
});

test('compare response with a next link is partial and prevents baseline advancement', async (t) => {
  const cwd = fixture(t, { schemaVersion: 1, upstreams: { craft: { sha: 'old' }, cyc: { release: null, tag: null } } });
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('/commits?')) return response([{ sha: 'new' }]);
    if (url.includes('/compare/')) return response({ files: Array.from({ length: 100 }, (_, index) => ({ filename: `src/${index}.js`, status: 'modified' })) }, 200, { link: '<https://api.github.com/repos/example/compare?page=2>; rel="next"' });
    if (url.includes('/releases') || url.includes('/tags')) return response([]);
    return response([]);
  };
  const report = await inspectUpstreams({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: 'baseline.json', fetchImpl, env: { CRAFTSTACK_GITHUB_TOKEN: 'x' } });
  const craft = report.results.find((result) => result.id === 'craft');
  assert.equal(craft.state, 'partial');
  assert.equal(craft.partial, true);
  assert.equal(craft.partialReason, 'compare-file-cap-or-malformed');
  assert.equal(calls.filter((url) => url.includes('/compare/')).length, 1);
  await assert.rejects(() => advanceBaseline({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: 'baseline.json', fetchImpl, env: { CRAFTSTACK_GITHUB_TOKEN: 'x' } }), /partial upstream comparison/);
});
test('malformed compare files are partial', async (t) => {
  const cwd = fixture(t, { schemaVersion: 1, upstreams: { craft: { sha: 'old' }, cyc: { release: null, tag: null } } });
  const fetchImpl = async (url) => {
    if (url.includes('/commits?')) return response([{ sha: 'new' }]);
    if (url.includes('/compare/')) return response({ files: null });
    if (url.includes('/releases') || url.includes('/tags')) return response([]);
    return response([]);
  };
  const report = await inspectUpstreams({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: 'baseline.json', fetchImpl, env: { CRAFTSTACK_GITHUB_TOKEN: 'x' } });
  const craft = report.results.find((result) => result.id === 'craft');
  assert.equal(craft.state, 'partial');
  assert.equal(craft.partial, true);
});

test('ignored watched paths are unchanged with review metadata', async (t) => {
  const cwd = fixture(t, { schemaVersion: 1, upstreams: { craft: { sha: 'old' }, cyc: { release: null, tag: null } } });
  const fetchImpl = async (url) => {
    if (url.includes('/commits?')) return response([{ sha: 'new' }]);
    if (url.includes('/compare/')) return response({ files: [{ filename: 'docs/readme.md', status: 'modified' }] });
    if (url.includes('/releases') || url.includes('/tags')) return response([]);
    return response([]);
  };
  const report = await inspectUpstreams({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: 'baseline.json', fetchImpl, env: { CRAFTSTACK_GITHUB_TOKEN: 'x' } });
  const craft = report.results.find((result) => result.id === 'craft');
  assert.equal(craft.state, 'unchanged');
  assert.equal(craft.reason, 'ignored-paths');
  assert.equal(craft.ignoredFiles, 1);
});

test('upstream status rejects baseline advancement flag', () => {
  const result = spawnSync(process.execPath, ['bin/dfwsc-stack.mjs', 'upstream', 'status', '--advance-baseline'], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /only valid with upstream diff/);
});
test('403 retry-after is classified as rate-limit', async (t) => {
  const cwd = fixture(t, { schemaVersion: 1, upstreams: { craft: { sha: 'old' }, cyc: { release: null, tag: null } } });
  const fetchImpl = async (url) => url.includes('/commits?')
    ? response({ message: 'slow down' }, 403, { 'retry-after': '30' })
    : response([]);
  const report = await inspectUpstreams({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: 'baseline.json', fetchImpl, env: { CRAFTSTACK_GITHUB_TOKEN: 'x' } });
  assert.equal(report.results.find((result) => result.id === 'craft').state, 'rate-limit');
});

test('401 is classified as auth error', async (t) => {
  const cwd = fixture(t, { schemaVersion: 1, upstreams: { craft: { sha: 'old' }, cyc: { release: null, tag: null } } });
  const fetchImpl = async (url) => url.includes('/commits?')
    ? response({ message: 'bad credentials' }, 401)
    : response([]);
  const report = await inspectUpstreams({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: 'baseline.json', fetchImpl, env: { CRAFTSTACK_GITHUB_TOKEN: 'x' } });
  assert.equal(report.results.find((result) => result.id === 'craft').state, 'auth-error');
});

test('baseline paths cannot escape the target', async (t) => {
  const cwd = fixture(t);
  await assert.rejects(() => inspectUpstreams({ cwd, configPath: join(cwd, '.github-upstreams.json'), baselinePath: '../outside.json', fetchImpl: async () => response([]), env: {} }), /target-relative/);
});
