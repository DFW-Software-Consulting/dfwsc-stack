# Development behavioral fixtures

Run `node --test test/evals.test.mjs` (also part of `npm test`).
`contracts.mjs` holds prompts and deterministic evaluators outside the temporary
producing workspaces. Do not copy evaluators/reference answers into candidates.
Nothing under `evals/` is installed or included in the package.

| Contract | Observed positive case | Negative candidates rejected |
| --- | --- | --- |
| Feature | Legacy missing field defaults, reminder and count readers | Lost legacy field, stale derived consumers |
| Refactor | JSON, text, empty and error outputs | Each changed output independently |
| Review | Both consequential defects with rationale; no candidate edits | Missing either finding, edited source |
| Fresh session | Indexed topic plus code revalidation | Stale history, wrong topic, unsupported source |

These are evaluator self-tests using known candidates, not runs of an LLM or live
client. They establish specific fixture contracts only, not general model quality,
production reliability, actual discovery or future-session comprehension.
For model trials, give only each prompt and seed workspace to a fresh session,
retain its outputs/head identity externally, then run the evaluator separately.
Never mark a trial complete just because evaluator self-tests passed.

Usability/friction observed during local fixture construction: explicit
criterion/scenario/check outputs are easy to score; legacy defaults and indirect
consumers need separate assertions; fixture context must distinguish current truth
from history. Runtime model usability, skill selection, search access and user
friction remain unverified pending fresh-session host trials.
