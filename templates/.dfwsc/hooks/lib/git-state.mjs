import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

// Read-only git probes for the secrets, pr and completion gates.
export function run(directory, args) {
  const result = spawnSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd: directory,
    encoding: 'utf8',
    timeout: 10_000,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  })
  // A timeout or an output over maxBuffer leaves status null: not ok.
  return { ok: result.status === 0 && !result.error, out: result.stdout ?? '', err: result.stderr || result.error?.message || '' }
}

export function gitDir(directory) {
  const r = run(directory, ['rev-parse', '--path-format=absolute', '--absolute-git-dir'])
  return r.ok ? r.out.trim() : null
}

export function currentBranch(directory) {
  const r = run(directory, ['symbolic-ref', '--short', '-q', 'HEAD'])
  return r.ok ? r.out.trim() : null
}

export function branchExists(directory, branch) {
  return run(directory, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).ok
}

export function upstreamOf(directory, branch) {
  const r = run(directory, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch}@{u}`])
  return r.ok ? r.out.trim() : null
}

export function unpushedCount(directory, branch) {
  const r = run(directory, ['rev-list', '--count', `${branch}@{u}..${branch}`])
  return r.ok ? Number.parseInt(r.out.trim(), 10) : null
}

/**
 * Added lines per file from a unified diff: [{ file, line }].
 * Tracks hunk state: `+++ b/<path>` is a file header only before the first `@@`
 * of a file; inside a hunk every line starting with `+` is an added line, even
 * one whose content begins with "++ ".
 */
export function addedLines(diff) {
  const added = []
  let file = null
  let inHunk = false
  for (const row of diff.split('\n')) {
    if (row.startsWith('diff --git ')) { file = null; inHunk = false; continue }
    if (!inHunk) {
      if (row.startsWith('+++ ')) file = row.slice(4).replace(/^"|"$/g, '').replace(/^b\//, '')
      else if (row.startsWith('@@')) inHunk = true
      continue
    }
    if (row.startsWith('+') && file && file !== '/dev/null') added.push({ file, line: row.slice(1) })
  }
  return added
}

/**
 * Changes a commit would contain: staged, plus tracked worktree changes when
 * `tracked` (commit -a / paths, git add), plus untracked files when `untracked`
 * (git add -A / . / paths). `stage` is the old name for both.
 * `error` is set when a diff or listing could not be produced (failed, timed out,
 * over the output limit): the caller must not treat the change set as complete.
 */
export function changeSet(directory, { stage = false, tracked = stage, untracked = stage } = {}) {
  const names = new Set()
  const lines = []
  let error = null
  const fail = (what, r) => { error ??= `${what} failed${r.err ? `: ${r.err.trim().split('\n')[0]}` : ''}` }
  const collect = (args) => {
    const diff = run(directory, ['diff', '--no-color', '-U0', '--diff-filter=d', ...args])
    if (diff.ok) lines.push(...addedLines(diff.out))
    else fail(`git diff ${args.join(' ')}`.trim(), diff)
    const list = run(directory, ['diff', '--name-only', '--diff-filter=d', ...args])
    if (list.ok) list.out.split('\n').filter(Boolean).forEach((n) => names.add(n))
    else fail(`git diff --name-only ${args.join(' ')}`.trim(), list)
  }
  collect(['--cached'])
  if (tracked) collect([])
  if (untracked) {
    const root = run(directory, ['rev-parse', '--show-toplevel']).out.trim() || directory
    const listed = run(directory, ['ls-files', '--others', '--exclude-standard', '-z', '--full-name'])
    if (!listed.ok) fail('git ls-files --others', listed)
    for (const name of listed.out.split('\0').filter(Boolean)) {
      names.add(name)
      const path = resolve(root, name)
      try {
        if (statSync(path).size > 1_000_000) continue
        const content = readFileSync(path, 'utf8')
        if (content.includes('\0')) continue
        for (const line of content.split('\n')) lines.push({ file: name, line })
      } catch { /* unreadable file: skip */ }
    }
  }
  return { names: [...names], lines, error }
}

/** Snapshot of the tree: hash of `git status --porcelain` plus HEAD. Null if not inspectable. */
export function treeSnapshot(directory) {
  const status = run(directory, ['status', '--porcelain'])
  if (!status.ok) return null
  const head = run(directory, ['rev-parse', 'HEAD'])
  return createHash('sha256').update(`${head.ok ? head.out.trim() : 'none'}\n${status.out}`).digest('hex')
}

const stateName = 'dfwsc-completion.json'

function statePath(directory) {
  const dir = gitDir(directory)
  return dir ? resolve(dir, stateName) : null
}

function readState(path) {
  try {
    const state = JSON.parse(readFileSync(path, 'utf8'))
    if (state && typeof state === 'object' && state.sessions && typeof state.sessions === 'object') return state
  } catch { /* missing, corrupt or half-written: treat as empty */ }
  return { schemaVersion: 1, sessions: {} }
}

export function readSnapshot(directory, sessionId) {
  const path = statePath(directory)
  if (!path || !existsSync(path)) return null
  return readState(path).sessions[sessionId] ?? null
}

/** Idempotent: writing the same value twice leaves the same file content. Never throws. */
export function writeSnapshot(directory, sessionId, snapshot) {
  const path = statePath(directory)
  if (!path) return false
  const sessions = { ...readState(path).sessions, [sessionId]: snapshot }
  // Keep the file small: remember only the 20 newest sessions.
  const keys = Object.keys(sessions)
  for (const key of keys.slice(0, Math.max(0, keys.length - 20))) delete sessions[key]
  // Atomic: write a temp file in the same directory, then rename over the state file.
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, sessions }))
    renameSync(tmp, path)
    return true
  } catch {
    try { rmSync(tmp, { force: true }) } catch { /* nothing to clean */ }
    return false
  }
}
