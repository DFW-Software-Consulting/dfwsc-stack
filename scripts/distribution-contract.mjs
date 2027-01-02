export const RELEASE_DIRECTORIES = ['bin', 'scripts', 'templates'];
export const RELEASE_DOCUMENTS = [
  'docs/engineering-guidance.md', 'docs/frontend-and-handoffs.md', 'docs/host-acceptance.md',
  'docs/host-capabilities.md', 'docs/optional-workflows.md', 'docs/pr-readiness.md',
];
export const RELEASE_ROOT_FILES = ['package.json', 'README.md'];
export const TEMPLATE_FILES = [
  'templates/.claude/agents/dfwsc-reviewer.md', 'templates/.codex/agents/dfwsc-reviewer.toml',
  'templates/.dfwsc/THIRD-PARTY-NOTICES.md', 'templates/.dfwsc/hooks/adapters/claude.mjs',
  'templates/.dfwsc/hooks/adapters/codex.mjs', 'templates/.dfwsc/hooks/dfwsc-hook.mjs',
  'templates/.dfwsc/hooks/lib/config.mjs', 'templates/.dfwsc/hooks/lib/core.mjs',
  'templates/.dfwsc/hooks/lib/delegation.mjs',
  'templates/.dfwsc/hooks/lib/evidence.mjs', 'templates/.dfwsc/hooks/lib/gates/command-rules.mjs',
  'templates/.dfwsc/hooks/lib/gates/completion.mjs', 'templates/.dfwsc/hooks/lib/gates/pr.mjs',
  'templates/.dfwsc/hooks/lib/gates/public-text.mjs', 'templates/.dfwsc/hooks/lib/gates/read-limit.mjs',
  'templates/.dfwsc/hooks/lib/gates/secrets.mjs', 'templates/.dfwsc/hooks/lib/gates/shared-db.mjs',
  'templates/.dfwsc/hooks/lib/gates/subagent.mjs', 'templates/.dfwsc/hooks/lib/gates/verification.mjs',
  'templates/.dfwsc/hooks/lib/gates/worktree.mjs', 'templates/.dfwsc/hooks/lib/git-state.mjs',
  'templates/.dfwsc/hooks/lib/git.mjs', 'templates/.dfwsc/hooks/lib/harmless-command.mjs',
  'templates/.dfwsc/hooks/lib/shell.mjs', 'templates/.dfwsc/hooks/lib/text.mjs',
  'templates/.dfwsc/hooks/lib/validate-config.mjs', 'templates/.opencode/agents/dfwsc-reviewer.md',
  'templates/.opencode/commands/dfwsc.md', 'templates/.opencode/plugins/dfwsc-safety/index.js',
  'templates/.opencode/plugins/dfwsc-safety/plugin.mjs', 'templates/.opencode/plugins/dfwsc-safety/lib/config.mjs',
  'templates/.opencode/plugins/dfwsc-safety/lib/core.mjs', 'templates/.opencode/plugins/dfwsc-safety/lib/delegation.mjs',
  'templates/.opencode/plugins/dfwsc-safety/lib/evidence.mjs',
  'templates/.opencode/plugins/dfwsc-safety/lib/gates/command-rules.mjs', 'templates/.opencode/plugins/dfwsc-safety/lib/gates/completion.mjs',
  'templates/.opencode/plugins/dfwsc-safety/lib/gates/pr.mjs', 'templates/.opencode/plugins/dfwsc-safety/lib/gates/public-text.mjs',
  'templates/.opencode/plugins/dfwsc-safety/lib/gates/read-limit.mjs', 'templates/.opencode/plugins/dfwsc-safety/lib/gates/secrets.mjs',
  'templates/.opencode/plugins/dfwsc-safety/lib/gates/shared-db.mjs', 'templates/.opencode/plugins/dfwsc-safety/lib/gates/subagent.mjs',
  'templates/.opencode/plugins/dfwsc-safety/lib/gates/verification.mjs', 'templates/.opencode/plugins/dfwsc-safety/lib/gates/worktree.mjs',
  'templates/.opencode/plugins/dfwsc-safety/lib/git-state.mjs', 'templates/.opencode/plugins/dfwsc-safety/lib/git.mjs',
  'templates/.opencode/plugins/dfwsc-safety/lib/harmless-command.mjs', 'templates/.opencode/plugins/dfwsc-safety/lib/shell.mjs',
  'templates/.opencode/plugins/dfwsc-safety/lib/text.mjs', 'templates/.opencode/plugins/dfwsc-safety/lib/validate-config.mjs',
  'templates/.opencode/skills/dfwsc-context/SKILL.md', 'templates/.opencode/skills/dfwsc-context/references/templates.md',
  'templates/.opencode/skills/dfwsc-converge/SKILL.md', 'templates/.opencode/skills/dfwsc-design/SKILL.md',
  'templates/.opencode/skills/dfwsc-design/references/code-standards.md', 'templates/.opencode/skills/dfwsc-design/references/domain-design.md',
  'templates/.opencode/skills/dfwsc-design/references/failure-handling.md', 'templates/.opencode/skills/dfwsc-diagnose/SKILL.md',
  'templates/.opencode/skills/dfwsc-frontend/SKILL.md', 'templates/.opencode/skills/dfwsc-frontend/references/journey-checks.md',
  'templates/.opencode/skills/dfwsc-greenlight/SKILL.md',
  'templates/.opencode/skills/dfwsc-impact/SKILL.md', 'templates/.opencode/skills/dfwsc-issues/SKILL.md',
  'templates/.opencode/skills/dfwsc-local-ci/SKILL.md', 'templates/.opencode/skills/dfwsc-preflight/SKILL.md',
  'templates/.opencode/skills/dfwsc-prototype/SKILL.md', 'templates/.opencode/skills/dfwsc-recap/SKILL.md',
  'templates/.opencode/skills/dfwsc-resolve-conflicts/SKILL.md',
  'templates/.opencode/skills/dfwsc-resume/SKILL.md', 'templates/.opencode/skills/dfwsc-review-fixes/SKILL.md',
  'templates/.opencode/skills/dfwsc-review/SKILL.md', 'templates/.opencode/skills/dfwsc-ship/SKILL.md',
  'templates/.opencode/skills/dfwsc-verify/SKILL.md', 'templates/.opencode/skills/dfwsc-wrap/SKILL.md',
  'templates/.opencode/skills/dfwsc/SKILL.md',
  'templates/.omp/commands/dfwsc.md', 'templates/.omp/agents/dfwsc-reviewer.md',
  'templates/.omp/extensions/dfwsc-safety.js',
];
export const RELEASE_REQUIRED_FILES = [
  ...RELEASE_ROOT_FILES, 'bin/dfwsc-stack.mjs', ...RELEASE_DOCUMENTS,
  'scripts/activation.mjs', 'scripts/attribution.mjs', 'scripts/build-release.mjs', 'scripts/check-distribution.mjs',
  'scripts/check-runner.mjs', 'scripts/distribution-contract.mjs', 'scripts/handoff.mjs', 'scripts/host-config.mjs', 'scripts/install.mjs',
  'scripts/launcher.mjs', 'scripts/opencode-permissions.mjs', 'scripts/preflight.mjs', 'scripts/pr-draft.mjs', 'scripts/pr-ready.mjs',
  'scripts/recovery.mjs', 'scripts/release-bundle.mjs', 'scripts/status.mjs', 'scripts/updates.mjs', 'scripts/upstream-watch.mjs',
  'scripts/review-record.mjs', 'scripts/pr-watcher.mjs', ...TEMPLATE_FILES,
];
export const PACKAGE_FILES = ['install.sh', ...RELEASE_DIRECTORIES, ...RELEASE_DOCUMENTS, 'README.md'];
export function isManagedTemplatePath(name) {
  return typeof name === 'string' && !name.includes('\\') && name.split('/').every(part => part && part !== '.' && part !== '..')
    && /^(?:\.dfwsc\/(?:hooks\/.+|config\.json|install-manifest\.json|THIRD-PARTY-NOTICES\.md)|\.(?:opencode|claude|agents|omp)\/skills\/dfwsc(?:-[a-z-]+)?\/.+|\.opencode\/(?:plugins\/dfwsc-safety\/.+|commands\/dfwsc\.md|agents\/dfwsc-reviewer\.md)|\.omp\/(?:commands\/dfwsc\.md|agents\/dfwsc-reviewer\.md|extensions\/dfwsc-safety\.js)|\.claude\/(?:agents\/dfwsc-reviewer\.md|settings\.json)|\.codex\/(?:agents\/dfwsc-reviewer\.toml|hooks\.json)|opencode\.json)$/.test(name);
}

const TEMPLATE_OWNERS = { '.claude': 'claude', '.codex': 'codex', '.dfwsc': 'dfwsc', '.omp': 'omp', '.opencode': 'opencode' };
const OMP_PROJECT_TEMPLATES = /^(?:\.omp\/|\.dfwsc\/(?:hooks\/lib\/|THIRD-PARTY-NOTICES\.md$))/;

/** Installed files for template names (relative to templates/), in installation order. */
export function inventory(names) {
  const entries = [];
  const copies = [];
  const add = (list, path, source, owner, ompProject) => list.push({ path, source, owner, modes: ompProject ? ['full', 'omp-project'] : ['full'] });
  for (const source of names) {
    const owner = TEMPLATE_OWNERS[source.split('/')[0]];
    if (!owner) continue;
    add(entries, source, source, owner, OMP_PROJECT_TEMPLATES.test(source));
    const skill = source.match(/^\.opencode\/skills\/(.+)$/);
    if (!skill) continue;
    for (const host of ['.claude', '.agents', '.omp']) add(copies, `${host}/skills/${skill[1]}`, source, owner, host === '.omp');
  }
  return [...entries, ...copies];
}

/** The one reader of an installation manifest's mode: 'full', 'omp-project', or null when invalid. */
export function manifestMode(manifest) {
  if (manifest?.schemaVersion === 1) return Object.hasOwn(manifest, 'mode') ? null : 'full';
  if (manifest?.schemaVersion !== 2 || manifest.mode !== 'omp-project') return null;
  if (Object.hasOwn(manifest, 'merged') || Object.hasOwn(manifest, 'opencode')) return null;
  return Object.keys(manifest.files ?? {}).every(name => /^\.(?:omp|dfwsc)\//.test(name)) ? 'omp-project' : null;
}
