import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { verifyProject } from '../scripts/install.mjs'
import { readReview, recordReview, reviewStatus } from '../scripts/review-record.mjs'

const check = code => ({ id: 'unit', executable: process.execPath, args: ['-e', code], timeoutMs: 5000 })
function fixture(t, commands = [check('')]) {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-review-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => { const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); assert.equal(result.status, 0, result.stderr); return result.stdout }
  git('init'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'test@example.invalid')
  mkdirSync(join(root, '.dfwsc')); writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ verification: { commands } })); writeFileSync(join(root, 'source'), 'initial')
  git('add', '.'); git('commit', '-m', 'fixture')
  return { root, git, config: () => readFileSync(join(root, '.dfwsc/config.json')) }
}

test('records approved verdict against current checks and detects source drift', t => {
  const f = fixture(t)
  assert.equal(verifyProject(f.root, { worktree: true }).ok, true)
  const saved = recordReview(f.root, { verdict: 'approved', findings: ['minor note'], reasons: ['checks passed'], reviewer: 'coordinator' })
  assert.equal(saved.ok, true)
  assert.equal(readReview(f.root).passing, true)
  writeFileSync(join(f.root, 'source'), 'changed')
  const stale = reviewStatus(f.root)
  assert.equal(stale.passing, false)
  assert.match(stale.reason, /stale|changed/i)
})

test('rejects approval with missing evidence and preserves blocked outcome', t => {
  const f = fixture(t, [check('process.exit(2)')])
  assert.equal(verifyProject(f.root, { worktree: true }).ok, false)
  assert.throws(() => recordReview(f.root, { verdict: 'approved' }), /current verification evidence/)
  const blocked = recordReview(f.root, { verdict: 'blocked', reasons: ['configured check failed'] })
  assert.equal(blocked.ok, true)
  assert.equal(readReview(f.root).passing, false)
})

test('blocking finding cannot be hidden behind approved verdict', t => {
  const f = fixture(t)
  assert.equal(verifyProject(f.root, { worktree: true }).ok, true)
  assert.throws(() => recordReview(f.root, { verdict: 'approved', findings: [{ severity: 'must-fix', text: 'unsafe' }] }), /blocking findings/)
  assert.throws(() => recordReview(f.root, { verdict: 'approved', findings: ['MUST-FIX: unsafe'] }), /blocking findings/)
  for (const heading of ['[MUST-FIX] unsafe write', '### [MUST-FIX] unsafe write', '- [must-fix] unsafe write', '**[BLOCKING]** unsafe write', 'BLOCKING: unsafe write']) assert.throws(() => recordReview(f.root, { verdict: 'approved', findings: [heading] }), /blocking findings/, heading)
  assert.equal(recordReview(f.root, { verdict: 'approved', findings: ['[SHOULD-FIX] improve wording'] }).record.verdict, 'approved')
  assert.equal(recordReview(f.root, { verdict: 'approved', findings: ['SHOULD-FIX: improve wording'] }).record.verdict, 'approved')
})

test('config changes stale an existing review', t => {
  const f = fixture(t)
  assert.equal(verifyProject(f.root, { worktree: true }).ok, true)
  recordReview(f.root, { verdict: 'approved' })
  writeFileSync(join(f.root, '.dfwsc/config.json'), JSON.stringify({ verification: { commands: [check('console.log(1)')] } }))
  const result = readReview(f.root)
  assert.equal(result.passing, false)
  assert.match(result.reason, /stale|changed/i)
})

test('linked worktree review binds its own head and receipt', t => {
  const f = fixture(t)
  const linked = join(f.root, '..', 'linked-review')
  f.git('worktree', 'add', linked)
  t.after(() => rmSync(linked, { recursive: true, force: true }))
  assert.equal(verifyProject(linked, { worktree: true }).ok, true)
  assert.equal(recordReview(linked, { verdict: 'approved' }).ok, true)
  assert.equal(readReview(linked).passing, true)
  assert.notEqual(readReview(f.root).passing, true)
})
