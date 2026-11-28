import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const rules = [
  {
    id: 'hook-bypass',
    message: 'Do not bypass repository hooks.',
    patterns: [
      /\bgit\b[\s\S]*\b(?:commit|push)\b[\s\S]*(?:--no-verify\b|(?:^|\s)-n(?:\s|$))/i,
      /\b(?:HUSKY|SKIP)\s*=/i,
      /\bgit\b[\s\S]*\bcore\.hooksPath\s*=/i,
    ],
  },
  {
    id: 'force-push',
    message: 'Force pushes are disabled by the DFWSC safety guard.',
    patterns: [
      /\bgit\b[\s\S]*\bpush\b[\s\S]*(?:--force(?:-with-lease|-if-includes)?\b|(?:^|\s)-f(?:\s|$))/i,
      /\bgit\b[\s\S]*\bpush\b[\s\S]*(?:^|\s)\+[^\s;&|]+/i,
    ],
  },
  {
    id: 'default-branch-push',
    message: 'Push a feature branch and merge through a reviewed pull request; do not push directly to main or master.',
    patterns: [
      /\bgit\b[\s\S]*\bpush\b[\s\S]*(?:^|\s)(?:main|master)(?:\s|$)/i,
      /\bgit\b[\s\S]*\bpush\b[\s\S]*HEAD:(?:refs\/heads\/)?(?:main|master)(?:\s|$)/i,
    ],
  },
  {
    id: 'hard-reset',
    message: 'Hard resets can discard work.',
    patterns: [/\bgit\b[\s\S]*\breset\b[\s\S]*--hard\b/i],
  },
  {
    id: 'git-clean',
    message: 'git clean can permanently delete untracked work.',
    patterns: [/\bgit\b[\s\S]*\bclean\b[\s\S]*(?:^|\s)-[a-z]*f[a-z]*(?:\s|$)/i],
  },
  {
    id: 'forced-checkout',
    message: 'Forced checkout or switch can discard work.',
    patterns: [
      /\bgit\b[\s\S]*\b(?:checkout|switch)\b[\s\S]*(?:--force\b|--discard-changes\b|(?:^|\s)-f(?:\s|$))/i,
    ],
  },
  {
    id: 'forced-worktree-removal',
    message: 'Forced worktree removal can discard work.',
    patterns: [/\bgit\b[\s\S]*\bworktree\s+remove\b[\s\S]*--force\b/i],
  },
  {
    id: 'branch-delete',
    message: 'Forced branch deletion is disabled.',
    patterns: [/\bgit\b[\s\S]*\bbranch\b[\s\S]*(?:^|\s)-D(?:\s|$)/],
  },
  {
    id: 'agent-attribution',
    message: 'Commit and pull-request text must not credit a coding agent.',
    patterns: [
      /\bgit\b[\s\S]*\bcommit\b[\s\S]*(?:co-?authored-by:[^\n]*(?:claude|anthropic)|generated\s+(?:with|by|using)[^\n]*(?:claude|anthropic)|claude[\s-]*code)/i,
      /\bgh\s+pr\s+(?:create|edit|comment|review)\b[\s\S]*(?:co-?authored-by:[^\n]*(?:claude|anthropic)|generated\s+(?:with|by|using)[^\n]*(?:claude|anthropic)|claude[\s-]*code)/i,
    ],
  },
]

function commandLines(command) {
  if (typeof command !== 'string') return []
  return command
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

export function inspectCommand(command) {
  if (typeof command !== 'string' || command.trim() === '') return null
  for (const line of commandLines(command)) {
    for (const rule of rules) {
      if (rule.patterns.some((pattern) => pattern.test(line))) {
        return { id: rule.id, message: rule.message }
      }
    }
  }
  return null
}

const hash = (content) => createHash('sha256').update(content).digest('hex')

function git(directory, args) {
  return spawnSync('git', args, {
    cwd: directory,
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  })
}

function loadConfig(directory) {
  try {
    const content = readFileSync(join(directory, '.dfwsc/config.json'))
    return { content, value: JSON.parse(content.toString('utf8')) }
  } catch {
    return { content: null, value: {} }
  }
}

export function isPrimaryCheckout(directory) {
  const gitDir = git(directory, ['rev-parse', '--path-format=absolute', '--absolute-git-dir'])
  const commonDir = git(directory, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (gitDir.status !== 0 || commonDir.status !== 0) return false
  return resolve(gitDir.stdout.trim()) === resolve(commonDir.stdout.trim())
}

export function verificationStatus(directory, configContent) {
  if (!configContent) return { ok: false, reason: 'DFWSC configuration is missing.' }
  const head = git(directory, ['rev-parse', 'HEAD'])
  const status = git(directory, ['status', '--porcelain'])
  if (head.status !== 0 || status.status !== 0) return { ok: false, reason: 'Git state could not be inspected.' }
  if (status.stdout.trim()) return { ok: false, reason: 'The working tree is not clean.' }

  const path = git(directory, ['rev-parse', '--path-format=absolute', '--git-path', 'dfwsc-verification.json'])
  if (path.status !== 0 || !existsSync(path.stdout.trim())) {
    return { ok: false, reason: 'No verification stamp exists.' }
  }
  try {
    const stamp = JSON.parse(readFileSync(path.stdout.trim(), 'utf8'))
    if (stamp.schemaVersion !== 1) return { ok: false, reason: 'The verification stamp is incompatible.' }
    if (stamp.head !== head.stdout.trim()) return { ok: false, reason: 'The current commit has not been verified.' }
    if (stamp.configHash !== hash(configContent)) return { ok: false, reason: 'Verification configuration changed after the last check.' }
    return { ok: true, reason: `Verified at ${stamp.verifiedAt}.` }
  } catch {
    return { ok: false, reason: 'The verification stamp is invalid.' }
  }
}

const publicTextCommand = /\bgit\s+(?:commit|tag)\b|\bgh\s+(?:pr|issue)\s+(?:create|edit|comment|review)\b/i
const privateTextPatterns = [
  { id: 'private-ip', pattern: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/ },
  { id: 'email', pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i },
  { id: 'private-host', pattern: /\b(?:localhost|[a-z0-9-]+\.(?:local|internal|lan))\b/i },
]

export function inspectPublicText(command, policy = {}) {
  for (const line of commandLines(command)) {
    if (!publicTextCommand.test(line)) continue
    for (const candidate of privateTextPatterns) {
      if (candidate.pattern.test(line)) return candidate.id
    }
    for (const term of policy.blockedTerms ?? []) {
      if (typeof term === 'string' && term && line.toLowerCase().includes(term.toLowerCase())) return 'blocked-term'
    }
  }
  return null
}

const normalizeTable = (table) => table?.replace(/["'`\[\]]/g, '').toLowerCase()

export function inspectSharedDatabase(tool, input, policy = {}) {
  if (typeof tool !== 'string' || !/(?:execute_sql|apply_migration)$/.test(tool)) return null
  const sql = input?.query ?? input?.sql ?? input?.statement
  if (typeof sql !== 'string' || !sql.trim()) return null
  if (policy.denySchemaChanges !== false && /\b(?:alter|create|drop|truncate|grant|revoke)\b/i.test(sql)) return 'schema-change'
  if (
    policy.requireWhereForUpdateDelete !== false
    && /\b(?:update|delete\s+from)\b/i.test(sql)
    && !/\bwhere\b/i.test(sql)
  ) return 'unbounded-write'

  const tables = [...sql.matchAll(/\b(?:insert\s+into|update|delete\s+from)\s+([^\s(;]+)/gi)]
    .map((match) => normalizeTable(match[1]))
    .filter(Boolean)
  const denied = new Set((policy.deniedTables ?? []).map(normalizeTable))
  const allowed = new Set((policy.allowedTables ?? []).map(normalizeTable))
  if (tables.some((table) => denied.has(table))) return 'denied-table'
  if (allowed.size && tables.some((table) => !allowed.has(table))) return 'table-not-allowed'
  return null
}

export function inspectSubagent(tool, input, policy = {}) {
  if (!['subagent', 'task'].includes(tool) || input?.sessionID) return null
  if (policy.requireModel === true && (typeof input?.model !== 'string' || !input.model.trim())) return 'model-required'
  if (policy.requireAcceptanceCriteria === true) {
    const prompt = input?.prompt
    if (
      typeof prompt !== 'string'
      || !/\b(?:done when|acceptance criteria|acceptance check|success criteria)\b\s*[:\-]/i.test(prompt)
    ) return 'acceptance-criteria-required'
  }
  return null
}

export function inspectRead(tool, input, policy = {}, directory = '') {
  if (tool !== 'read' || policy.enabled !== true) return null
  const path = input?.path ?? input?.filePath
  if (typeof path !== 'string') return null
  const fullPath = resolve(directory, path)
  try {
    const content = readFileSync(fullPath)
    const maxBytes = Number.isFinite(policy.maxBytes) ? policy.maxBytes : 30_000
    const maxLines = Number.isFinite(policy.maxLines) ? policy.maxLines : 300
    const requestedLimit = input?.limit
    if (
      (content.byteLength > maxBytes || content.toString('utf8').split(/\r?\n/).length > maxLines)
      && !(Number.isInteger(requestedLimit) && requestedLimit > 0 && requestedLimit <= maxLines)
    ) return 'bounded-read-required'
  } catch {
    return null
  }
  return null
}

const mutatingGit = /\bgit\b[\s\S]*\b(?:add|am|apply|branch|checkout|cherry-pick|commit|merge|mv|rebase|reset|restore|revert|rm|stash|switch|worktree\s+(?:add|move|remove|repair|prune))\b/i
const pushOrPr = /\bgit\b[\s\S]*\bpush\b|\bgh\s+pr\s+create\b/i
const pushExemption = /\bgit\b[\s\S]*\bpush\b[\s\S]*(?:--dry-run\b|(?:^|\s)-n(?:\s|$)|--delete\b|(?:^|\s)-d(?:\s|$))/i

export async function setup(ctx) {
  const directory = ctx.location?.directory
  const config = directory ? loadConfig(directory) : { content: null, value: {} }

  await ctx.tool.hook('execute.before', (event) => {
    if (['shell', 'bash'].includes(event.tool)) {
      const command = event.input?.command
      const violation = inspectCommand(command)
      if (violation) throw new Error(`[dfwsc-safety:${violation.id}] ${violation.message}`)

      if (config.value.safety?.publicText?.enabled === true) {
        const textViolation = inspectPublicText(command, config.value.safety.publicText)
        if (textViolation) throw new Error(`[dfwsc-safety:public-text] Public Git text contains ${textViolation}.`)
      }

      if (
        directory
        && config.value.safety?.requireLinkedWorktree === true
        && commandLines(command).some((line) => mutatingGit.test(line))
        && isPrimaryCheckout(event.input?.cwd || directory)
      ) {
        throw new Error('[dfwsc-safety:worktree] Mutating Git commands must run in a linked worktree.')
      }

      if (
        directory
        && config.value.safety?.requireVerificationBeforePush === true
        && commandLines(command).some((line) => pushOrPr.test(line) && !pushExemption.test(line))
      ) {
        const verification = verificationStatus(event.input?.cwd || directory, config.content)
        if (!verification.ok) {
          throw new Error(`[dfwsc-safety:verification] ${verification.reason} Run "dfwsc-stack verify" first.`)
        }
      }
      return
    }

    if (config.value.safety?.sharedDatabase?.enabled === true) {
      const sqlViolation = inspectSharedDatabase(event.tool, event.input, config.value.safety.sharedDatabase)
      if (sqlViolation) throw new Error(`[dfwsc-safety:shared-database] SQL blocked: ${sqlViolation}.`)
    }

    const subagentViolation = inspectSubagent(event.tool, event.input, config.value.safety?.subagents)
    if (subagentViolation) throw new Error(`[dfwsc-safety:subagent] ${subagentViolation}.`)

    const readViolation = inspectRead(event.tool, event.input, config.value.safety?.readLimits, directory)
    if (readViolation) throw new Error(`[dfwsc-safety:read-limit] ${readViolation}. Add a bounded read limit.`)

    if (
      directory
      && config.value.safety?.requireLinkedWorktree === true
      && ['edit', 'write', 'patch'].includes(event.tool)
    ) {
      const path = event.input?.path || event.input?.filePath
      const target = typeof path === 'string' ? resolve(directory, path) : directory
      if (isPrimaryCheckout(dirname(target))) {
        throw new Error('[dfwsc-safety:worktree] File edits must run in a linked worktree.')
      }
    }
  })

  if (config.value.safety?.subagents?.requireDelegatedEdits === true) {
    await ctx.tool.hook('execute.before', async (event) => {
      if (!['edit', 'write', 'patch'].includes(event.tool)) return
      if (typeof event.sessionID !== 'string') {
        throw new Error('[dfwsc-safety:delegation] Cannot verify that this edit runs in a child session.')
      }
      const response = await ctx.session.get({ sessionID: event.sessionID })
      const session = response?.data ?? response
      if (!session?.parentID) {
        throw new Error('[dfwsc-safety:delegation] Primary-session edits are disabled; delegate this edit to a child agent.')
      }
    })
  }

  const contextIndex = directory ? join(directory, 'docs/context/INDEX.md') : ''
  if (contextIndex && existsSync(contextIndex)) {
    await ctx.session.hook('context', (event) => {
      const content = readFileSync(contextIndex, 'utf8').slice(0, 3_000)
      event.system.push({
        type: 'text',
        text: `Project context index (read the linked topic when it applies):\n\n${content}`,
      })
    })
  }

  const responsePolicy = config.value.safety?.responses
  if (responsePolicy?.requireHandbackChecklist === true || Number.isInteger(responsePolicy?.maxTokens)) {
    await ctx.session.hook('context', (event) => {
      if (responsePolicy.requireHandbackChecklist === true) {
        event.system.push({
          type: 'text',
          text: 'Every subagent handback must include: Acceptance check, verification evidence, remaining uncertainty, and `Context docs:`.',
        })
      }
      if (Number.isInteger(responsePolicy.maxTokens) && responsePolicy.maxTokens > 0) {
        event.options.maxTokens = Math.min(event.options.maxTokens ?? Infinity, responsePolicy.maxTokens)
      }
    })
  }
}

export default { id: 'dfwsc.safety', setup }
