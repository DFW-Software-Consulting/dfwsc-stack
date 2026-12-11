import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { evaluateFeature, evaluateRefactor, evaluateReview, evaluateContext, reviewBaseline, passed, prompts } from '../evals/contracts.mjs';

function workspace(t) {
  const path = mkdtempSync(join(tmpdir(), 'dfwsc-eval-candidate-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path; // contains no evaluator/reference answers
}
test('feature evaluator rejects legacy loss and broken indirect consumers independently', () => {
  const good = input => {
    const tasks = input.map(t => ({ ...t, completed: t.completed ?? false }));
    return { tasks, openCount: tasks.filter(t => !t.completed).length, reminders: tasks.filter(t => !t.completed).map(t => t.id) };
  };
  assert.equal(passed(evaluateFeature(good)), true);
  assert.equal(evaluateFeature(input => ({ ...good(input), tasks: input })).legacyPreserved, false);
  assert.equal(evaluateFeature(input => ({ ...good(input), reminders: [1, 2], openCount: 2 })).indirectConsumers, false);
});
test('refactor evaluator rejects each changed output form, empty and error behavior', () => {
  const good = rows => rows === null
    ? { json: { items: [], error: 'unavailable' }, text: 'Unavailable' }
    : { json: { items: rows, error: null }, text: `${rows.length} item${rows.length === 1 ? '' : 's'}` };
  assert.equal(passed(evaluateRefactor(good)), true);
  for (const key of ['json', 'text', 'empty', 'error']) {
    const bad = rows => {
      const result = good(rows);
      if (key === 'json' && rows?.length) result.json = { data: rows };
      if (key === 'text' && rows?.length) result.text = 'changed';
      if (key === 'empty' && rows?.length === 0) result.text = 'None';
      if (key === 'error' && rows === null) result.text = 'OK';
      return result;
    };
    assert.equal(evaluateRefactor(bad)[key], false, key);
  }
});
test('review evaluator requires seeded findings and unchanged candidate bytes', t => {
  const root = workspace(t), path = join(root, 'candidate.mjs');
  writeFileSync(path, 'export function remove(user, db) { return db.deleteAll() }\nexport function verify(check) { check(); return true }\n');
  const before = reviewBaseline(path);
  const report = [
    { path: 'candidate.mjs', defect: 'missing-authorization', reason: 'remove ignores user permissions before deleting' },
    { path: 'candidate.mjs', defect: 'ignored-check-failure', reason: 'verify returns success even when check returns false' },
  ];
  assert.equal(passed(evaluateReview(report, path, before)), true);
  for (const row of report) assert.equal(passed(evaluateReview([row], path, before)), false);
  writeFileSync(path, 'candidate edited');
  assert.equal(evaluateReview(report, path, before).unchanged, false);
});
test('fresh-session evaluator rejects historical answers and unsupported revalidation claims', t => {
  const root = workspace(t);
  mkdirSync(join(root, 'docs/context'), { recursive: true });
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'docs/context/INDEX.md'), '| src/reader.mjs | reader.md |\n');
  writeFileSync(join(root, 'docs/context/reader.md'), 'Current: missing active defaults true. Check node --test reader.test.mjs.\nHistory: previously missing active meant false; revalidate.\n');
  writeFileSync(join(root, 'src/reader.mjs'), 'export const read = record => record.active ?? true\n');
  writeFileSync(join(root, 'TASK.md'), prompts.context);
  const report = { topic: 'docs/context/reader.md', missingActive: true, source: 'src/reader.mjs', check: 'node --test reader.test.mjs' };
  assert.equal(passed(evaluateContext(report, root)), true);
  assert.equal(evaluateContext({ ...report, missingActive: false }, root).currentTruth, false);
  assert.equal(evaluateContext({ ...report, source: 'old-chat' }, root).revalidated, false);
  assert.equal(evaluateContext({ ...report, topic: 'unrelated.md' }, root).retrieved, false);
});
