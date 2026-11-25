// Finds a branch in a git checkout the way a fresh clone has it: the local branch when there is one,
// otherwise the remote-tracking ref (origin/<name>), which is all `git clone` creates.
import { spawnSync } from 'node:child_process';

export function resolveBranch(repository, name, remote = 'origin') {
  for (const ref of [name, `${remote}/${name}`]) {
    const result = spawnSync('git', ['-C', repository, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' });
    if (result.status === 0 && result.stdout.trim()) return { ref, commit: result.stdout.trim() };
  }
  return null;
}
