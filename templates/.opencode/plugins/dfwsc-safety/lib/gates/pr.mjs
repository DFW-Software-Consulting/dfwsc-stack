import { branchExists, currentBranch, unpushedCount, upstreamOf } from '../git-state.mjs'
import { ghPrCreateArgs, ghPrPattern, parseShell } from '../shell.mjs'
import { UNPARSED } from './worktree.mjs'

// Opt-in: the core only calls this gate when config.safety.pr.enabled === true.
const protectedBranches = new Set(['main', 'master'])

const ghPrCreate = ghPrPattern('create')

function prCreateArgs(seg) {
  return seg.prog === 'gh' && !seg.opaque ? ghPrCreateArgs(seg.argv) : null
}

function headOption(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--head' || a === '-H') return args[i + 1] ?? null
    if (a.startsWith('--head=')) return a.slice(7)
    if (/^-H./.test(a)) return a.slice(2)
  }
  return null
}

export function inspectPr(event, _config, _git) {
  const base = event.cwd || event.directory
  if (!base) return null
  for (const seg of parseShell(event.input?.command, { cwd: base }).segments) {
    if ((seg.unresolved || seg.opaque) && ghPrCreate.test(seg.text)) return UNPARSED
    const args = prCreateArgs(seg)
    if (!args) continue
    const cwd = seg.dir
    if (cwd == null) return 'The pull request directory could not be determined (dynamic cd target); run gh pr create from a literal directory.'
    const head = headOption(args)
    const branch = head ? head.replace(/^[^:]*:/, '') : currentBranch(cwd)
    if (!branch) return 'Cannot create a pull request from a detached HEAD. Check out a branch first.'
    if (protectedBranches.has(branch)) return `Pull requests must come from a feature branch, not "${branch}".`
    // A --head branch with no local copy (for example a fork) cannot be inspected.
    if (head && !branchExists(cwd, branch)) continue
    if (!upstreamOf(cwd, branch)) return `Branch "${branch}" has no upstream. Push it with "git push -u" first.`
    const count = unpushedCount(cwd, branch)
    if (count === null) return `Could not compare "${branch}" with its upstream. Push it first.`
    if (count > 0) return `Branch "${branch}" has ${count} unpushed commit(s). Push before creating the pull request.`
  }
  return null
}
