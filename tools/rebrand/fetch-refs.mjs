// Fetches the two refs the regeneration test needs into a clone that lacks them (CI's shallow,
// tagless checkout): the upstream pin tag and the vendor branch, from `origin`. Names come from map.mjs.
// Idempotent: a ref that is already present is left alone. The regeneration test checks the pin's commit. Usage: node tools/rebrand/fetch-refs.mjs [repository] [remote]
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UPSTREAM } from './map.mjs';
import { resolveBranch } from './refs.mjs';

const git = (repository, args) => spawnSync('git', ['-C', repository, ...args], { encoding: 'utf8' });

function tagCommit(repository, tag) {
  const result = git(repository, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]);
  return result.status === 0 ? result.stdout.trim() : null;
}

function fetchRef(repository, remote, refspec, what) {
  const result = git(repository, ['fetch', '--no-tags', '--depth=1', remote, refspec]);
  if (result.status !== 0) {
    throw new Error(`could not fetch ${what} from ${remote} (git fetch ${refspec} exited ${result.status}): ${(result.stderr || '').trim()}`);
  }
}

export function fetchRefs(repository, remote = 'origin') {
  const done = [];
  const have = tagCommit(repository, UPSTREAM.pinTag);
  if (have === null) {
    fetchRef(repository, remote, `refs/tags/${UPSTREAM.pinTag}:refs/tags/${UPSTREAM.pinTag}`, `tag ${UPSTREAM.pinTag}`);
    done.push(`fetched tag ${UPSTREAM.pinTag}`);
  }

  if (!resolveBranch(repository, UPSTREAM.vendorBranch, remote)) {
    fetchRef(repository, remote, `+refs/heads/${UPSTREAM.vendorBranch}:refs/remotes/${remote}/${UPSTREAM.vendorBranch}`, `branch ${UPSTREAM.vendorBranch}`);
    done.push(`fetched branch ${remote}/${UPSTREAM.vendorBranch}`);
  }
  return done;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const repository = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '../..');
  try {
    const done = fetchRefs(repository, process.argv[3] ?? 'origin');
    console.log(done.length ? done.join('\n') : 'refs already present');
  } catch (error) {
    console.error(`fetch-refs: ${error.message}`);
    process.exitCode = 1;
  }
}
