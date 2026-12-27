import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadConfig } from '../templates/.dfwsc/hooks/lib/config.mjs'
import { atomicEvidence, evidencePath, probe, receiptStatus, sourceIdentity } from '../templates/.dfwsc/hooks/lib/evidence.mjs'

const VERDICTS = new Set(['approved', 'rejected', 'blocked'])
const recordPath = cwd => probe(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'dfwsc-review-record.json']).trim()
const cleanList = (value, name) => {
  if (value == null) return []
  if (!Array.isArray(value)) throw new Error(`${name} must be an array.`)
  return value.map((entry, index) => {
    if (typeof entry === 'string' && entry.trim()) return entry
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) return entry
    throw new Error(`${name}[${index}] must be a non-empty string or object.`)
  })
}
const identityMatches = (record, identity) => ['root', 'gitDir', 'head', 'sourceHash', 'configHash'].every(key => record[key] === identity[key])
const blockingFinding = finding => {
  if (typeof finding === 'string') return /^[\s#>*_-]*(?:\[\s*(?:MUST[-_ ]FIX|BLOCK(?:ING)?)\s*\]|(?:MUST[-_ ]FIX|BLOCK(?:ING)?)\s*:)/i.test(finding)
  return finding && typeof finding === 'object' && !Array.isArray(finding) &&
    (finding.blocking === true || ['block', 'blocking', 'must-fix', 'must_fix'].includes(String(finding.severity ?? '').toLowerCase()))
}

function configFor(target) {
  const root = resolve(target)
  const config = loadConfig(root, root)
  if (!config.content || config.malformed) throw new Error(config.malformed ? `DFWSC configuration ${config.path} is malformed.` : 'DFWSC configuration is missing.')
  return { root, config }
}

function evidenceSnapshot(root, configContent, mode) {
  const state = receiptStatus(root, configContent, mode)
  if (!state.ok) return { status: 'unavailable', reason: state.reason, checks: [] }
  const path = evidencePath(root, mode)
  const receipt = JSON.parse(readFileSync(path, 'utf8'))
  return {
    status: 'current',
    verifiedAt: receipt.verifiedAt,
    checks: receipt.checks.map(({ command, ok, status, signal, timedOut }) => ({ command, ok, status, signal, timedOut })),
  }
}

/** Persist a local review. Only an observed, current verification receipt can support approved. */
export function recordReview(target, { verdict, findings = [], reasons = [], reviewer = null, mode = 'worktree' } = {}) {
  if (!VERDICTS.has(verdict)) throw new Error(`Invalid review verdict: ${verdict ?? '(missing)'}`)
  if (!['worktree', 'publication'].includes(mode)) throw new Error(`Invalid review evidence mode: ${mode}`)
  const { root, config } = configFor(target)
  const identity = sourceIdentity(root, config.content, { mode })
  const evidence = evidenceSnapshot(root, config.content, mode)
  const normalizedFindings = cleanList(findings, 'findings')
  if (verdict === 'approved' && normalizedFindings.some(blockingFinding)) throw new Error('Cannot approve while blocking findings remain.')
  if (verdict === 'approved' && evidence.status !== 'current') throw new Error(`Cannot approve without current verification evidence: ${evidence.reason}`)
  if (verdict === 'approved' && evidence.checks.some(check => check.ok !== true || check.status !== 0 || check.signal || check.timedOut)) throw new Error('Cannot approve with an unsuccessful verification check.')
  const record = {
    schemaVersion: 1,
    kind: 'dfwsc-review',
    verdict,
    findings: normalizedFindings,
    reasons: cleanList(reasons, 'reasons'),
    reviewer: reviewer == null ? null : String(reviewer),
    recordedAt: new Date().toISOString(),
    mode,
    ...identity,
    evidence,
  }
  const path = recordPath(root)
  atomicEvidence(path, record)
  return { ok: true, path, record }
}

/** Read and validate a review record without mutating it or running project checks. */
export function readReview(target, { mode = null } = {}) {
  try {
    const { root, config } = configFor(target)
    const path = recordPath(root)
    if (!existsSync(path)) return { ok: false, passing: false, reason: 'No review record exists.', path }
    const record = JSON.parse(readFileSync(path, 'utf8'))
    if (record.schemaVersion !== 1 || record.kind !== 'dfwsc-review' || !VERDICTS.has(record.verdict) || (mode && record.mode !== mode)) throw new Error('Review record is incomplete or incompatible.')
    const identity = sourceIdentity(root, config.content, { mode: record.mode })
    if (!identityMatches(record, identity)) throw new Error('Review record is stale: source or configuration changed.')
    const evidence = evidenceSnapshot(root, config.content, record.mode)
    const evidenceCurrent = evidence.status === 'current' && JSON.stringify(evidence.checks) === JSON.stringify(record.evidence?.checks) && evidence.verifiedAt === record.evidence?.verifiedAt
    if (record.verdict === 'approved' && !evidenceCurrent) throw new Error(`Approved review evidence is stale or unavailable: ${evidence.reason ?? 'receipt changed.'}`)
    return { ok: true, passing: record.verdict === 'approved' && evidenceCurrent, stale: !evidenceCurrent, path, record }
  } catch (error) {
    return { ok: false, passing: false, reason: error.message }
  }
}

export const reviewStatus = (target, options) => readReview(target, options)
