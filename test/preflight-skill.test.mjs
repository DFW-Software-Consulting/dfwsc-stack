import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = name => readFileSync(new URL(`../templates/.opencode/skills/${name}/SKILL.md`, import.meta.url), 'utf8');
const flat = text => text.replace(/\s+/g, ' ').trim();
// One numbered step of a skill, so a rule is asserted where it applies.
function step(name, number) {
  const found = read(name).split(/^(?=\d+\. |## |[A-Z])/m).find(part => part.startsWith(`${number}. `));
  assert.ok(found, `missing step ${number} in ${name}`);
  return flat(found);
}
// Complete sentences, so removing, weakening or reversing a rule fails.
function says(number, ...sentences) {
  const text = step('dfwsc-preflight', number);
  const startsSentence = sentence => new RegExp(`(^|[.?:;] |\\*\\* )${sentence.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(text);
  assert.deepEqual(sentences.filter(sentence => !startsSentence(sentence)), [], `step ${number}`);
}

test('preflight gives a fresh reviewer the diff and criteria on every run, without author reasoning', () => {
  says(3,
    'On every run, after collecting the range, give a fresh `dfwsc-reviewer` the diff (committed, staged, unstaged and relevant untracked changes) and the acceptance criteria.',
    'Never give it your explanation or defence of the change.',
    'The reviewer cannot run commands, so the coordinator supplies the diffs.',
    'Ask it to label each finding MUST-FIX, SHOULD-FIX or CONSIDER, the `dfwsc-review` terms.',
    'Ask it for a verdict too: approved, rejected or blocked.');
});

test('preflight stops on an empty diff and discloses what an oversized diff left unseen', () => {
  says(3,
    'If the diff is empty, stop: there is nothing to review.',
    'If the diff is too large for one pass, send it in bounded passes and disclose every file no pass saw.',
    'A range with unseen files has not had a reviewer pass.');
});

test('preflight falls back to the coordinator, then to a disclosed self-review', () => {
  says(3,
    'If `dfwsc-reviewer` is installed but cannot be launched from where you are (for example, you are a delegated worker), hand the review to your coordinator and do not skip it.',
    'If no reviewer is available at all, do the same pass yourself and say it was not independent.',
    "For high-risk changes, then get the user's go-ahead before calling the change ready.");
});

test('preflight validates reviewer findings and fixes only within authorized scope', () => {
  says(5,
    "Validate your findings and the reviewer's against current code.",
    'Fix valid MUST-FIX and SHOULD-FIX findings within authorized scope, and report those outside it as open.');
});

test('preflight records a user decision for each CONSIDER and never dismisses an unanswered one', () => {
  says(6,
    'Put each CONSIDER finding to the user, in one numbered list with a recommendation for each.',
    'Record each as fix or dismiss, with the reason.',
    'Never dismiss an unanswered one; report it as unanswered.',
    'Make the chosen fixes within authorized scope and rerun the affected checks.');
});

test('preflight re-reviews fixes once with a fresh reviewer and does not loop', () => {
  says(7,
    'If fixes were made, send the changed diff back to a fresh reviewer once, under the rules of step 3.',
    'Report the remaining findings; do not loop.',
    'New CONSIDER findings go to the user as in step 6.',
    'Report any edit made after this pass as not independently reviewed.',
    'A second pass over only the changed diff counts only when the first pass covered everything else.');
});

test('preflight reports what ship needs to decide whether to review again', () => {
  says(8,
    'Report whether the reviewer pass was independent, the commit SHA that was `HEAD` at the last independent pass, its base commit, whether the tree was clean then and is still unchanged, and every open MUST-FIX and SHOULD-FIX.',
    'A self-review never lets `dfwsc-ship` skip its local review.',
    'Report whether the independent passes together covered the whole `<base>..HEAD` range with no unseen file.',
    "Report the reviewer's verdict, and each reviewer MUST-FIX or SHOULD-FIX you judged invalid, with the reason.");
});

test('ship skips its local review only on an exact independent preflight pass, and reviews on any doubt', () => {
  const sentence = "Skip this local review only when a `dfwsc-preflight` in this session had an independent reviewer pass on exactly the current `HEAD`, with a clean tree, the same `<base>`, passes that together covered the whole `<base>..HEAD` range with no unseen file, no open MUST-FIX or SHOULD-FIX, and no reviewer MUST-FIX or SHOULD-FIX rejected as invalid; the coordinator still records that reviewer's verdict in the publication review record, and any doubt means review again.";
  assert.ok(step('dfwsc-ship', 1).endsWith(`they count as fix round 1. ${sentence}`), step('dfwsc-ship', 1));
});

test('characterisation: preflight authorizes no commit or push', () => {
  assert.match(flat(read('dfwsc-preflight')), /No commit, push, issue, PR, deploy or merge is authorized by this method\./);
});
