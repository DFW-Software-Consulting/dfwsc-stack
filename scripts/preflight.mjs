import { spawnSync } from 'node:child_process';
import { localAttribution } from './attribution.mjs';

export function preflightProject(root, { base } = {}) {
  const result = { ok: false, action: 'preflight', projectRoot: root, attribution: localAttribution(root) };
  let cwd = root;
  const git = args => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 10000, maxBuffer: 32 * 1024 * 1024 });
    if (r.error || r.status !== 0) throw new Error(`Cannot resolve preflight range: ${r.error?.message ?? r.stderr.trim()}`);
    return r.stdout.trim();
  };
  try {
    cwd = git(['rev-parse', '--show-toplevel']);
    result.projectRoot = cwd;
    const target = base ?? git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
    if (!target || target.startsWith('-')) throw new Error('Set --base to a valid base ref; no default branch is configured.');
    const baseHead = git(['rev-parse', '--verify', `${target}^{commit}`]);
    const mergeBase = git(['merge-base', 'HEAD', baseHead]);
    if (!/^[a-f0-9]{40,64}$/.test(mergeBase)) throw new Error('Invalid merge-base.');
    const committed = git(['diff', '--name-status', mergeBase, 'HEAD', '--']);
    const uncommitted = git(['diff', '--name-status', 'HEAD', '--']);
    const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
    const numstat = git(['diff', '--numstat', mergeBase, '--']);
    const lines = numstat.split('\n').reduce((sum, row) => sum + row.split('\t').slice(0, 2).reduce((s, n) => s + (Number(n) || 0), 0), 0);
    Object.assign(result, { ok: true, base: target, baseHead, mergeBase, committed, uncommitted, untracked, largeDiff: lines > 2000 || untracked.length > 100, changedLines: lines,
      limitation: 'Range inventory only, not semantic review or executed checks. Read relevant untracked files separately; binary and untracked sizes are not included in changedLines.' });
  } catch (error) { result.error = error.message; }
  return result;
}
