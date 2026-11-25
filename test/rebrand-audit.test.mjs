// No upstream or Craft brand token may remain in the tracked product tree outside the keep-list.
import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { auditEntries, formatFindings } from '../tools/rebrand/audit.mjs';
import { ALLOWED_FALSE_POSITIVES, KEEP_LIST } from '../tools/rebrand/map.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const listed = spawnSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 });
const inRepo = listed.status === 0;

test('keep-list is exactly the documented set and never hides the legacy kit', () => {
  assert.deepEqual(KEEP_LIST, ['LICENSE', 'NOTICE.md', 'UPSTREAM.md', 'tools/rebrand/**', 'test/rebrand-regeneration.test.mjs', 'test/rebrand-audit.test.mjs']);
  assert.equal(KEEP_LIST.some(entry => entry.startsWith('legacy-opencode-kit')), false);
});

test('audit classifies false positives, rejects every other name token and rejects brand text', () => {
  const clean = ALLOWED_FALSE_POSITIVES.map(word => `${word}`).join(' ');
  assert.deepEqual(auditEntries([{ path: 'a.md', text: clean }], []), []);
  for (const bad of ['CYC Stack', 'cyc run', '.cyc/runs', 'CYC_SESSION', 'cycstack', 'cycling', 'TheDThompsonDev', 'danny  thompson', 'Craft Stack', 'craft-digital', 'craftstack']) {
    assert.equal(auditEntries([{ path: 'a.md', text: bad }], []).length > 0, true, `not flagged: ${bad}`);
  }
  assert.equal(auditEntries([{ path: 'methods/cyc-build/SKILL.md', text: 'ok' }], []).length, 1, 'a path with the token must be flagged');
  assert.deepEqual(auditEntries([{ path: 'LICENSE', text: 'Danny Thompson' }], KEEP_LIST), []);
  assert.deepEqual(auditEntries([{ path: 'skill-craft.md', text: 'skill craft and craft-rules' }], []), []);
});

test('tracked product tree has no unclassified upstream or Craft brand token', { skip: inRepo ? false : 'not a git checkout (packed tarball)' }, () => {
  const paths = listed.stdout.split('\0').filter(path => path && existsSync(join(root, path)));
  const entries = paths.map(path => {
    const data = readFileSync(join(root, path));
    const text = data.includes(0) ? null : data.toString('utf8');
    return { path, text };
  });
  const legacy = entries.filter(entry => entry.path.startsWith('legacy-opencode-kit/'));
  const legacyFindings = auditEntries(legacy, KEEP_LIST);
  console.log(`audit: ${entries.length} tracked files scanned, ${legacy.length} under legacy-opencode-kit/, ${legacyFindings.length} finding(s) there`);
  const findings = auditEntries(entries, KEEP_LIST);
  assert.equal(findings.length, 0, `unclassified name tokens:\n${formatFindings(findings)}`);
});
