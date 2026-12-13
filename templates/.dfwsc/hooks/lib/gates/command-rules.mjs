import { commandLines } from '../text.mjs'
import { ghPrPattern, mentionsGit, parseShell } from '../shell.mjs'

// Which text the raw regexes below see. They used to run over the whole command line, so any command that
// only mentioned a guarded command (grep, a commit message, a heredoc written to a file) was denied. Now they
// run over text that can be executed: parsed git segments with the values of message-style options removed,
// segments the parser could not fully model, and `echo`/`printf` (kept, they commonly feed a shell). The whole
// command text is scanned as before whenever the parser cannot tell what runs (opaque segment, text that ends
// inside a quote, a variable that holds git, an unknown program fed by a pipe/heredoc/redirect).
const safeProgs = new Set([
  'grep', 'egrep', 'fgrep', 'rg', 'cat', 'ls', 'wc', 'head', 'tail', 'test', '[', 'true', 'false', ':',
  'pwd', 'mkdir', 'touch', 'cp', 'mv', 'rm', 'ln', 'chmod', 'cut', 'tr', 'nl', 'diff',
  'stat', 'date', 'which', 'whoami', 'realpath', 'dirname', 'basename', 'sleep', 'jq',
])
const readOnlySubs = new Set(['status', 'log', 'show', 'diff', 'grep', 'blame', 'shortlog', 'rev-list', 'rev-parse', 'ls-files', 'ls-tree', 'cat-file', 'describe', 'show-ref', 'for-each-ref'])
// A read-only sub-command is exempt from the raw scan only if every option is positively known to run nothing:
// exact long names (no abbreviations, which git accepts) and short clusters made of these letters.
const safeLong = new Set([
  '--grep', '--author', '--committer', '--since', '--until', '--after', '--before', '--max-count', '--oneline', '--stat', '--shortstat', '--numstat',
  '--name-only', '--name-status', '--no-merges', '--merges', '--all', '--branches', '--tags', '--remotes', '--decorate', '--graph', '--pretty',
  '--format', '--abbrev-commit', '--abbrev', '--date', '--follow', '--reverse', '--first-parent', '--patch', '--no-patch', '--short', '--porcelain',
  '--branch', '--cached', '--staged', '--line-number', '--ignore-case', '--fixed-strings', '--extended-regexp', '--perl-regexp', '--count',
  '--files-with-matches', '--files-without-match', '--quiet', '--no-color', '--color', '--and', '--or', '--not', '--all-match', '--invert-match',
  '--word-regexp', '--untracked', '--no-index', '--exit-code', '--check', '--oneline', '--full-history', '--skip', '--topo-order', '--date-order',
])
const safeShort = /^-[nivwlLcqEFPeHhIapsuzSG0-9]+$/
const safeOption = (a) => (a.startsWith('--') ? safeLong.has(a.split('=')[0]) : safeShort.test(a))
// Anything not positively recognised after the sub-command means the raw scan stays on.
const knownReadOnly = (git) => {
  if (!readOnlySubs.has(git.sub) || git.unknownOpts) return false
  const dashes = git.args.indexOf('--')
  return (dashes < 0 ? git.args : git.args.slice(0, dashes)).every((a) => !a.startsWith('-') || a === '-' || safeOption(a))
}
const messageLong = ['--message', '--file', '--author', '--date', '--cleanup', '--fixup', '--squash', '--reuse-message', '--reedit-message', '--template']
// Sub-commands whose message-style options take free text that is data, never run.
const messageSubs = {
  commit: { short: 'mFCct', long: messageLong },
  tag: { short: 'mF', long: ['--message', '--file'] },
  merge: { short: 'mF', long: ['--message', '--file'] },
  notes: { short: 'mFCc', long: ['--message', '--file', '--reuse-message'] },
  stash: { short: 'm', long: ['--message'] },
}

// `git <sub> <args>` for the regexes, with option values that are plain data removed. null: nothing to scan.
function gitText(git) {
  const { sub, args } = git
  if (!sub) return null
  if (knownReadOnly(git)) return null
  const spec = messageSubs[sub]
  if (!spec) return ['git', sub, ...args].join(' ')
  const out = ['git', sub]
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]
    if (a === '--') { out.push(...args.slice(i)); break }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      const name = eq < 0 ? a : a.slice(0, eq)
      if (spec.long.includes(name)) { out.push(name); if (eq < 0) i += 1; continue }
      out.push(a)
      continue
    }
    if (/^-[A-Za-z]+$/.test(a)) {
      let kept = '-'
      for (let c = 1; c < a.length; c += 1) {
        kept += a[c]
        if (spec.short.includes(a[c])) { if (c === a.length - 1) i += 1; break }
      }
      out.push(kept)
      continue
    }
    out.push(a)
  }
  return out.join(' ')
}

/** The lines the regex rules should test: executable text only, or every line when that cannot be told. */
function scannedLines(command, segments, incomplete, lines, flags) {
  // `alias g=git` makes later words stand for git; the parser does not model it.
  // A heredoc on a group, subshell or loop keyword is expanded by the shell; a variable set to git text may run later.
  if (flags.heredocCarrier || flags.gitAssign) return lines
  if (incomplete || segments.some((seg) => seg.opaque || seg.prog === 'alias' || seg.prog === 'shopt')) return lines
  if (segments.some((seg) => Object.values(seg.env).some((v) => mentionsGit(v)))) return lines
  const texts = []
  let unknown = false
  for (const seg of segments) {
    // Text written to a file or fed to another program may run later (hook, alias, script, bisect/rebase -x): raw scan.
    if (seg.writes || seg.piped) texts.push(seg.text)
    else if (seg.unresolved) texts.push(seg.text)
    else if (seg.git) {
      if (seg.git.configs.length || seg.git.unknownOpts) texts.push(seg.text)
      else { const text = gitText(seg.git); if (text) texts.push(text) }
    } else if (seg.prog === 'gh') {
      const sub = seg.argv.slice(1).find((a) => !a.startsWith('-'))
      if (['alias', 'extension', 'ext'].includes(sub)) texts.push(seg.text)
    } else if (seg.prog === 'echo' || seg.prog === 'printf') texts.push(seg.raw)
    else if (!safeProgs.has(seg.prog)) unknown = true
  }
  // An unknown program may run text this command wrote or piped to it.
  if (unknown && /[|<>]/.test(command)) return lines
  return texts.flatMap(commandLines)
}

// Segment-level checks run on the parsed command (wrappers, env prefixes, -C,
// multi-line text). The old line regexes stay as a backstop: deny if either hits.
const bypassEnv = /^(?:HUSKY|SKIP)$/i
const commitRunners = new Set(['npm', 'npx', 'yarn', 'pnpm', 'bun', 'make', 'lefthook', 'pre-commit', 'cz', 'git-cz'])
const valueOpts = new Set(['-m', '-F', '-C', '-c', '-t', '--message', '--file', '--author', '--date'])
const forceLong = /^--force(?:-with-lease|-if-includes)?(?:=.*)?$/
const credit = String.raw`(?:co-?authored-by:[^\n]*(?:claude|anthropic)|generated\s+(?:with|by|using)[^\n]*(?:claude|anthropic)|claude[\s-]*code)`
const commitCredit = new RegExp(String.raw`\bgit\b[\s\S]*\bcommit\b[\s\S]*${credit}`, 'i')
const ghPrText = ghPrPattern('create|edit|comment|review')
const prCredit = new RegExp(String.raw`${ghPrText.source}[\s\S]*${credit}`, 'i')
const attribution = { test: (text) => commitCredit.test(text) || prCredit.test(text) }
// `--no-verify` and the abbreviations git accepts for it (fail closed: also the ambiguous --no-v / --no-ve / --no-ver).
const noVerify = /^--no-v(?:e(?:r(?:i(?:fy?)?)?)?)?$/
const pushValueOpts = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec'])
// Destination of a push refspec as a branch name: strips `+`, `<src>:` and `refs/heads/` / `heads/`.
const dst = (p) => p.replace(/^\+/, '').split(':').pop().replace(/^(?:refs\/)?heads\//, '')
// A remote given as a URL or path (not a configured remote name): has no remote-tracking HEAD to probe.
const isRemoteUrl = (remote) => typeof remote === 'string' && /^(?:[.~/\\]|[A-Za-z]:|.*:)/.test(remote)

// Options of a git sub-command, skipping the values of message-style options.
function flagsOf(args, extra = new Set()) {
  const flags = []
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--') break
    if (valueOpts.has(args[i]) || extra.has(args[i])) { i += 1; continue }
    if (args[i].startsWith('-')) flags.push(args[i])
  }
  return flags
}
const positionals = (args, extra = new Set()) => {
  const out = []
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--') { out.push(...args.slice(i + 1)); break }
    if (valueOpts.has(args[i]) || extra.has(args[i])) { i += 1; continue }
    if (!args[i].startsWith('-')) out.push(args[i])
  }
  return out
}

// `--no-verify` (or an abbreviation), or for commit `-n` inside a short-flag
// cluster that comes before any value-taking flag (-m/-F/-C/-c/-t): in
// `-mnothing` the n belongs to the value. For push, -n is --dry-run.
const clusterValueFlags = new Set(['m', 'F', 'C', 'c', 't'])
function skipsHooks(args, sub) {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]
    if (a === '--') break
    if (noVerify.test(a)) return true
    if (a.startsWith('--')) { if (!a.includes('=') && valueOpts.has(a)) i += 1; continue }
    if (!a.startsWith('-') || a === '-' || sub !== 'commit') continue
    for (let c = 1; c < a.length; c += 1) {
      if (a[c] === 'n') return true
      if (clusterValueFlags.has(a[c])) { if (c === a.length - 1) i += 1; break }
    }
  }
  return false
}
// The OpenCode automation HTTP route schedules shell commands this guard never sees. Only a parsed
// segment whose executable is an HTTP client (or `opencode api`) with the path as an argument is denied;
// grep/cat/git or `opencode api` to another path are not.
const httpClients = new Set(['curl', 'wget', 'http', 'https', 'httpie', 'xh'])
const automationRoute = /experimental\/automation/i
const gitConfigEnv = /^GIT_CONFIG_(?:COUNT|PARAMETERS|KEY_\d+)$/i

const segmentChecks = {
  'hook-bypass': (seg) => {
    if (Object.keys(seg.env).some((k) => bypassEnv.test(k)) && (seg.git || commitRunners.has(seg.prog))) return true
    if (!seg.git) return false
    if (seg.git.configs.some((c) => /^core\.hooksPath\s*=/i.test(c))) return true
    if (Object.keys(seg.env).some((k) => gitConfigEnv.test(k))) return true
    if (seg.git.sub === 'config') {
      const pos = positionals(seg.git.args)
      if (pos.length >= 2 && /^core\.hookspath$/i.test(pos[0])) return true
    }
    if (!['commit', 'push', 'merge', 'rebase', 'am'].includes(seg.git.sub)) return false
    return skipsHooks(seg.git.args, seg.git.sub)
  },
  'force-push': (seg) => {
    if (seg.git?.sub !== 'push') return false
    return flagsOf(seg.git.args).some((f) => forceLong.test(f) || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(f))
      || positionals(seg.git.args).some((p) => p.startsWith('+'))
  },
  'default-branch-push': (seg, ctx) => {
    if (seg.git?.sub !== 'push') return false
    if (seg.git.targetUnresolved) {
      return { message: 'The push target could not be determined (dynamic argument); push a literal feature branch, not the default branch.' }
    }
    const configured = ctx.protectedBranches
    if (configured !== undefined && !(Array.isArray(configured) && configured.every((b) => typeof b === 'string' && b !== ''))) {
      return { message: 'safety.protectedBranches in .dfwsc/config.json must be an array of non-empty branch names; pushes are blocked until it is fixed.' }
    }
    const args = seg.git.args
    // --all and --mirror update every branch, the default branch included.
    if (flagsOf(args, pushValueOpts).some((f) => f === '--all' || f === '--mirror')) {
      return { message: 'git push --all and --mirror update the default branch; push a literal feature branch: git push origin <branch>.' }
    }
    const [remoteArg, ...refspecs] = positionals(args, pushValueOpts)
    const protectedSet = new Set(['main', 'master', ...(configured ?? [])])
    const git = ctx.git
    const probing = typeof git?.defaultBranch === 'function'
    const unknown = { message: 'The branch this push would update could not be determined; push a literal feature branch: git push origin <branch>.' }
    const noDir = { message: 'The directory this push runs in could not be resolved (dynamic cd/-C target or GIT_DIR), so the remote default branch cannot be checked; use a literal path: cd <path> && git push origin <branch>.' }
    const probeFailed = (error) => ({ message: `The remote's default branch could not be probed (${error?.message ?? error}); fix git or list the branch in safety.protectedBranches, then retry.` })
    const nonLiteral = /[*?[\]^~\\\s]/
    const dsts = refspecs.map(dst)
    // Destinations that are not a literal branch/ref name (globs etc.) can match the default branch.
    if (dsts.some((d) => nonLiteral.test(d))) {
      return { message: 'This push refspec has a wildcard or non-literal destination and could update the default branch; push a literal feature branch: git push origin <branch>.' }
    }
    if (dsts.some((d) => protectedSet.has(d))) return true
    // No refspec (or HEAD / @) pushes the current branch. Needs the injected git probe.
    const current = refspecs.length === 0 ? !args.some((a) => ['--tags', '--delete', '-d'].includes(a)) : refspecs.some((p) => p === 'HEAD' || p === '@')
    const needsBranch = current && typeof git?.currentBranch === 'function'
    const needsProbe = probing && !isRemoteUrl(remoteArg) && (current || dsts.length > 0)
    // --work-tree/--git-dir (before the sub-command) redirect git away from the directory it runs in, so a
    // probe there would not see the repo git pushes from.
    const redirected = seg.argv.slice(0, Math.max(0, seg.argv.indexOf('push'))).some((a) => /^--(?:work-tree|git-dir)(?:=|$)/.test(a))
    if ((needsBranch || needsProbe) && (seg.dir == null || redirected)) return noDir
    let branch = null
    if (needsBranch) {
      branch = git.currentBranch(seg.dir)
      if (branch == null) return unknown
    }
    if (needsProbe) {
      try {
        const remote = remoteArg ?? (typeof git.pushRemote === 'function' ? git.pushRemote(seg.dir, branch) : 'origin')
        let head = git.defaultBranch(seg.dir, remote)
        if (head == null && remote !== 'origin') head = git.defaultBranch(seg.dir, 'origin')
        if (head) protectedSet.add(head)
      } catch (error) {
        return probeFailed(error)
      }
    }
    if (dsts.some((d) => protectedSet.has(d))) return true
    return branch != null && protectedSet.has(branch)
  },
  'branch-delete': (seg) => {
    if (seg.git?.sub !== 'branch') return false
    const flags = flagsOf(seg.git.args)
    const shorts = flags.filter((f) => !f.startsWith('--')).map((f) => f.slice(1)).join('')
    const del = flags.includes('--delete') || /[dD]/.test(shorts)
    const force = flags.includes('--force') || /f/.test(shorts) || /D/.test(shorts)
    return del && force
  },
  'automation-route': (seg) => {
    const client = httpClients.has(seg.prog) || (seg.prog === 'opencode' && seg.argv[1] === 'api')
    return client && seg.argv.slice(1).some((arg) => automationRoute.test(arg))
  },
  'agent-attribution': (seg) => {
    const text = seg.raw ?? ''
    return /\b(?:commit|pr)\b/.test(text) && attribution.test(text)
  },
}

const rules = [
  {
    id: 'hook-bypass',
    message: 'Do not bypass repository hooks.',
    patterns: [
      /\bgit\b[^;&|\n]*\bcommit\b[^;&|\n]*(?:^|\s)-n(?:\s|$)/i,
      /\bgit\b[\s\S]*\b(?:commit|push|merge|rebase|am)\b[\s\S]*--no-v(?:e(?:r(?:i(?:fy?)?)?)?)?(?![\w-])/i,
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
    message: 'Push a feature branch and merge through a reviewed pull request; do not push directly to the default branch (main, master, the remote\'s default, or safety.protectedBranches).',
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
    patterns: [/\bgit\b[\s\S]*\bclean\b[\s\S]*(?:^|\s)(?:-[a-z]*f[a-z]*|--force)(?:\s|$)/i],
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
    patterns: [/\bgit\b[\s\S]*\bworktree\s+remove\b[\s\S]*(?:--force\b|(?:^|\s)-[a-z]*f[a-z]*(?:\s|$))/i],
  },
  {
    id: 'branch-delete',
    message: 'Forced branch deletion is disabled.',
    patterns: [
      /\bgit\b[\s\S]*\bbranch\b[\s\S]*(?:^|\s)-[a-zA-Z]*D[a-zA-Z]*(?:\s|$)/,
      /\bgit\b[\s\S]*\bbranch\b[\s\S]*--delete\b[\s\S]*--force\b/,
      /\bgit\b[\s\S]*\bbranch\b[\s\S]*--force\b[\s\S]*--delete\b/,
    ],
  },
  {
    id: 'automation-route',
    message: 'Calling the OpenCode automation API is disabled by the DFWSC safety guard.',
    patterns: [],
  },
  {
    id: 'agent-attribution',
    raw: true, // reads message text on purpose
    message: 'Commit and pull-request text must not credit a coding agent.',
    patterns: [
      /\bgit\b[\s\S]*\bcommit\b[\s\S]*(?:co-?authored-by:[^\n]*(?:claude|anthropic)|generated\s+(?:with|by|using)[^\n]*(?:claude|anthropic)|claude[\s-]*code)/i,
      prCredit,
    ],
  },
]

/**
 * Static command rules. `ctx` is optional: { cwd, git, protectedBranches } with git.currentBranch(dir)
 * enabling the no-refspec push check and git.defaultBranch(dir, remote) the remote-default check;
 * without a probe those are skipped. `protectedBranches` (safety config) only adds to main/master.
 */
export function inspectCommand(command, ctx = {}) {
  if (typeof command !== 'string' || command.trim() === '') return null
  const lines = commandLines(command)
  const { segments, incomplete, heredocCarrier, gitAssign } = parseShell(command, { cwd: ctx?.cwd ?? null })
  const executable = scannedLines(command, segments, incomplete, lines, { heredocCarrier, gitAssign })
  for (const rule of rules) {
    if ((rule.raw ? lines : executable).some((line) => rule.patterns.some((pattern) => pattern.test(line)))) {
      return { id: rule.id, message: rule.message }
    }
    const check = segmentChecks[rule.id]
    if (!check) continue
    for (const seg of segments) {
      const hit = check(seg, ctx ?? {})
      if (hit) return { id: rule.id, message: hit.message ?? rule.message }
    }
  }
  return null
}
