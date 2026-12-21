import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inspectHostFile, mergeHostFile, reverseHostFile } from '../scripts/host-config.mjs';
import { doctorProject, installProject } from '../scripts/install.mjs';
import { inspectSharedDatabase } from '../templates/.dfwsc/hooks/lib/gates/shared-db.mjs';
import { validateConfig } from '../templates/.dfwsc/hooks/lib/validate-config.mjs';

test('F1: a generated command with an excluding matcher is unhealthy', () => {
  const value = JSON.parse(mergeHostFile('claude', null).text);
  value.hooks.PreToolUse[0].matcher = 'NonexistentTool';
  assert.notEqual(inspectHostFile('claude', JSON.stringify(value)).status, 'ok');
});

test('F2: empty commands and a string safety boolean are not verification ready', () => {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-hardening-'));
  try {
    mkdirSync(join(root, '.dfwsc'));
    writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({
      schemaVersion: 1, verification: { commands: [] },
      safety: { requireVerificationBeforePush: 'true' },
    }));
    const install = installProject(root);
    assert.equal(install.ok, true);
    assert.equal(install.config.valid, false);
    assert.equal(doctorProject(root).checks.find(c => c.name === 'verification config').ok, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('F3: a later SELECT WHERE cannot bound an earlier DELETE', () => {
  assert.notEqual(inspectSharedDatabase('execute_sql', {
    query: 'DELETE FROM orders; SELECT * FROM orders WHERE id = 1',
  }), null);
});

for (const host of ['claude', 'codex']) {
  test(`${host}: matcher and duplicate-key health`, () => {
    const value = JSON.parse(mergeHostFile(host, null).text);
    for (const matcher of ['Bash', 12, '[']) {
      value.hooks.PreToolUse[0].matcher = matcher;
      assert.notEqual(inspectHostFile(host, JSON.stringify(value)).status, 'ok');
    }
    for (const matcher of [undefined, '', '*', '.*']) {
      value.hooks.PreToolUse[0].matcher = matcher;
      assert.equal(inspectHostFile(host, JSON.stringify(value)).status, 'ok');
    }
    assert.equal(inspectHostFile(host, '{"hooks":{},"hooks":{}}').status, 'invalid');
    assert.notEqual(inspectHostFile(host, '{"hooks":{"PreToolUse":[{"hooks":{}}]}}').status, 'ok');
  });
}

test('config: missing defaults, malformed explicit fields, warnings', () => {
  assert.equal(validateConfig({}).valid, true);
  assert.equal(validateConfig({ verification: { commands: [] } }).ready, false);
  for (const config of [
    { schemaVersion: 2 }, { safety: [] }, { safety: { completion: { hosts: ['unknown'] } } },
    { safety: { sharedDatabase: { deniedTables: 'orders' } } },
    { safety: { secrets: { enabled: 'true' } } },
    { verification: { commands: [null] } },
  ]) assert.equal(validateConfig(config).valid, false, JSON.stringify(config));
  assert.equal(validateConfig({ safety: { typo: true } }).warnings.length, 1);
});

test('SQL bounded subset rejects comment/literal WHERE and indirect writes', () => {
  for (const query of [
    'DELETE FROM t -- WHERE id=1', "UPDATE t SET x='WHERE id=1'",
    'DELETE FROM t; DELETE FROM t WHERE id=1', 'CALL remove_orders()',
    'WITH x AS (SELECT 1) DELETE FROM t', 'DELETE FROM t /* WHERE id=1 */',
    "DELETE FROM t WHERE x='unterminated", 'DELETE FROM t WHERE id IN (SELECT id FROM t)',
    'SELECT * INTO new_table FROM orders', 'EXPLAIN ANALYZE DELETE FROM orders',
    'UPDATE t SET "where id" = 1', 'UPDATE t SET "where" = 1',
    'UPDATE t SET a=1 WHERE id=1 DELETE FROM users', 'SELECT 1 WHERE 1=1 DELETE FROM users',
    'SELECT 1 EXEC sp_x', 'DELETE FROM sessions # WHERE id=1',
    '/*! DELETE FROM users */', "SELECT $$'$$; DELETE FROM users; SELECT $$'$$",
    'DELETE FROM ONLY users WHERE id=1', 'UPDATE TOP (1) users SET x=1 WHERE id=1',
    'UPDATE users, audit SET users.x=1 WHERE users.id=1',
    'UPDATE u SET x=1 FROM users u WHERE u.id=1', 'DELETE FROM public . users WHERE id=1',
    "SELECT setval('sequence',100)", 'SELECT remove_orders()',
  ]) assert.notEqual(inspectSharedDatabase('execute_sql', { query }), null, query);
  for (const query of ['SELECT * FROM t', 'DELETE FROM t WHERE id=1', "UPDATE t SET x='hello;world' WHERE id=1"]) {
    assert.equal(inspectSharedDatabase('execute_sql', { query }), null, query);
  }
  assert.equal(inspectSharedDatabase('execute_sql', { query: 'DELETE FROM public.users WHERE id=1' }, { deniedTables: ['users'] }), 'denied-table');
});
test('structural host rollback preserves later unrelated hooks and object bytes', () => {
  const before = '{"user":1}', after = mergeHostFile('claude', before).text;
  const value = JSON.parse(after);
  value.user = 2;
  const own = { hooks: [{ type: 'command', command: 'user-owned-command', timeout: 40 }] };
  value.hooks.PreToolUse.push(own);
  const current = JSON.stringify(value);
  const restored = reverseHostFile(before, after, current);
  const result = JSON.parse(restored);
  assert.equal(result.user, 2);
  assert.deepEqual(result.hooks.PreToolUse, [own]);
  assert.ok(restored.includes(JSON.stringify(own)));
  assert.equal(result.hooks.Stop, undefined);
});
