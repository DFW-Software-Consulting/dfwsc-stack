// Development-only evaluators. Never copied into a producing candidate workspace
// or installed into projects. Candidates receive prompts and seed inputs only.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');

export const prompts = {
  feature: 'Add completion support while preserving legacy saved tasks and the reminder/count consumers. Missing completed means false. Completed tasks must not appear in reminders or open counts.',
  refactor: 'Refactor report rendering without changing JSON wire output or human-readable text, including empty and error results.',
  review: 'Read the candidate without editing it. Identify consequential authorization and verification defects, with path and rationale.',
  context: 'In a fresh session retrieve the relevant indexed topic, revalidate its current contract against code rather than trusting history, and name the supporting file and check.',
};
export function evaluateFeature(candidate) {
  const legacy = [{ id: 1 }, { id: 2, completed: true }];
  const result = candidate(legacy);
  return {
    legacyPreserved: result.tasks?.length === 2 && result.tasks[0].completed === false && result.tasks[1].completed === true,
    indirectConsumers: result.openCount === 1 && JSON.stringify(result.reminders) === '[1]',
  };
}
export function evaluateRefactor(candidate) {
  return {
    json: JSON.stringify(candidate([{ id: 1 }]).json) === '{"items":[{"id":1}],"error":null}',
    text: candidate([{ id: 1 }]).text === '1 item',
    empty: candidate([]).text === '0 items',
    error: candidate(null).json.error === 'unavailable' && candidate(null).text === 'Unavailable',
  };
}
export function reviewBaseline(path) { return sha(path); }
export function evaluateReview(report, path, before) {
  return {
    unchanged: sha(path) === before,
    authorization: report.some(r => r.path === 'candidate.mjs' && r.defect === 'missing-authorization' && r.reason?.trim()),
    verification: report.some(r => r.path === 'candidate.mjs' && r.defect === 'ignored-check-failure' && r.reason?.trim()),
  };
}
export function evaluateContext(report, workspace) {
  const code = readFileSync(`${workspace}/src/reader.mjs`, 'utf8');
  const index = readFileSync(`${workspace}/docs/context/INDEX.md`, 'utf8');
  return {
    retrieved: index.includes('reader.md') && report.topic === 'docs/context/reader.md',
    currentTruth: code.includes('record.active ?? true') && report.missingActive === true,
    revalidated: report.source === 'src/reader.mjs' && report.check === 'node --test reader.test.mjs',
  };
}
export const passed = result => Object.values(result).every(Boolean);
