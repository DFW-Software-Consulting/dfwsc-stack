import { spawnSync } from 'node:child_process';

const SHA = /^[a-f0-9]{40}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DECK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{1,127}$/;

export function attributionRecord({ repository = null, headRepository = null, pr = null, branch = null, headSha = null,
  deckId = null, source = 'unknown', consistency = 'unknown', diagnostics = [] } = {}) {
  return {
    deckId: deckId ?? null,
    repository: repository ?? null,
    ...(headRepository && (!repository || headRepository.toLowerCase() !== repository.toLowerCase()) ? { headRepository } : {}),
    issuePrNumber: pr == null ? null : Number(pr),
    branch: branch ?? null,
    headSha: headSha ?? null,
    source,
    consistency,
    diagnostics: [...diagnostics],
  };
}

export function unknownAttribution(reason = 'No authoritative attribution source was supplied.') {
  return attributionRecord({ source: 'none', consistency: 'unknown', diagnostics: [reason] });
}

export function validateDeckId(deckId) {
  if (deckId == null || deckId === '') return null;
  if (typeof deckId !== 'string' || !DECK_ID.test(deckId)) throw new Error('Malformed Deck ID; attribution is unknown.');
  return deckId;
}

/** Lower-cased GitHub owner/repo identities of every remote configured in cwd. */
function localGithubRepositories(cwd) {
  const out = spawnSync('git', ['remote', '-v'], { cwd, encoding: 'utf8', timeout: 5000 });
  if (out.error || out.status !== 0) return new Set();
  const found = new Set();
  for (const line of out.stdout.split('\n')) {
    const url = line.split(/\s+/)[1] ?? '';
    const match = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url);
    if (match) found.add(match[1].toLowerCase());
  }
  return found;
}

export function githubAttribution({ repo, pr, pull, deckId = null, cwd = null }) {
  const checkedDeckId = validateDeckId(deckId);
  const diagnostics = [];
  const branch = typeof pull?.head?.ref === 'string' ? pull.head.ref : null;
  const remoteRepo = pull?.head?.repo?.full_name;
  const remotePr = pull?.number;
  if (remoteRepo !== undefined && (typeof remoteRepo !== 'string' || !REPOSITORY.test(remoteRepo))) {
    return attributionRecord({ repository: repo, pr, branch, headSha: pull?.head?.sha, deckId: checkedDeckId,
      source: 'github-pr', consistency: 'malformed', diagnostics: ['GitHub repository identity is malformed.'] });
  }
  if (remotePr !== undefined && (!Number.isSafeInteger(remotePr) || remotePr !== Number(pr))) {
    return attributionRecord({ repository: repo, pr, branch, headSha: pull?.head?.sha, deckId: checkedDeckId,
      source: 'github-pr', consistency: 'conflict', diagnostics: ['GitHub PR number conflicts with the requested PR.'] });
  }
  const baseRepo = pull?.base?.repo?.full_name;
  if (baseRepo !== undefined && (typeof baseRepo !== 'string' || !REPOSITORY.test(baseRepo))) {
    return attributionRecord({ repository: repo, headRepository: remoteRepo, pr, branch, headSha: pull?.head?.sha, deckId: checkedDeckId,
      source: 'github-pr', consistency: 'malformed', diagnostics: ['GitHub base repository identity is malformed.'] });
  }
  if (baseRepo && baseRepo.toLowerCase() !== repo.toLowerCase()) {
    return attributionRecord({ repository: repo, headRepository: remoteRepo, pr, branch, headSha: pull?.head?.sha, deckId: checkedDeckId,
      source: 'github-pr', consistency: 'conflict', diagnostics: ['GitHub base repository conflicts with --repo.'] });
  }
  if (!baseRepo && remoteRepo && remoteRepo.toLowerCase() !== repo.toLowerCase()) {
    return attributionRecord({ repository: repo, headRepository: remoteRepo, pr, branch, headSha: pull?.head?.sha, deckId: checkedDeckId,
      source: 'github-pr', consistency: 'conflict', diagnostics: ['GitHub repository conflicts with --repo.'] });
  }
  if (cwd && branch) {
    const current = spawnSync('git', ['branch', '--show-current'], { cwd, encoding: 'utf8', timeout: 5000 });
    const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', timeout: 5000 });
    if (!current.error && current.status === 0 && !sha.error && sha.status === 0) {
      const localBranch = current.stdout.trim(), localSha = sha.stdout.trim();
      const sameRepository = !remoteRepo || remoteRepo.toLowerCase() === repo.toLowerCase();
      const bound = localGithubRepositories(cwd).has(repo.toLowerCase());
      if (!bound) diagnostics.push('Local checkout is not bound to the PR repository; local attribution was not used.');
      if (bound && sameRepository && localBranch === branch && SHA.test(localSha) && localSha !== pull.head.sha) {
        return attributionRecord({ repository: repo, pr, branch, headSha: pull.head.sha, deckId: checkedDeckId,
          source: 'github-pr+local-git', consistency: 'stale', diagnostics: ['Local branch HEAD differs from the observed PR head.'] });
      }
      if (bound && localBranch && localBranch !== branch) diagnostics.push('Local branch differs from the observed PR branch; local attribution was not used.');
    }
  }
  if (!branch) diagnostics.push('GitHub PR did not provide an authoritative head branch.');
  if (checkedDeckId == null) diagnostics.push('Deck ID is unknown; no authoritative Deck/Craft metadata source is configured.');
  return attributionRecord({ repository: repo, headRepository: remoteRepo, pr, branch, headSha: pull.head.sha, deckId: checkedDeckId,
    source: checkedDeckId ? 'github-pr+caller-supplied-deck-id' : 'github-pr', consistency: 'validated', diagnostics });
}

export function localAttribution(root, { base = null } = {}) {
  const branch = spawnSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8', timeout: 5000 });
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', timeout: 5000 });
  const branchName = !branch.error && branch.status === 0 ? branch.stdout.trim() : null;
  const sha = !head.error && head.status === 0 && SHA.test(head.stdout.trim()) ? head.stdout.trim() : null;
  return attributionRecord({ branch: branchName, headSha: sha, source: sha ? 'local-git' : 'none',
    consistency: sha ? 'validated' : 'unknown', diagnostics: [
      'Deck ID is unknown; no authoritative Deck/Craft metadata source is configured.',
      ...(base ? [] : ['Repository/PR attribution is unknown outside a hosted PR snapshot.']),
    ] });
}
