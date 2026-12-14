import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentPermissions, reviewerFrontmatterProblems, reviewerPolicyProblems } from './opencode-permissions.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const required = [
  'bin/dfwsc-stack.mjs',
  'docs/optional-workflows.md',
  'templates/.claude/agents/dfwsc-reviewer.md',
  'templates/.codex/agents/dfwsc-reviewer.toml',
  'templates/.opencode/commands/dfwsc.md',
  'templates/.opencode/agents/dfwsc-reviewer.md',
  'templates/.opencode/plugins/dfwsc-safety/index.js',
  'templates/.opencode/plugins/dfwsc-safety/plugin.mjs',
  'scripts/host-config.mjs',
  'scripts/status.mjs',
  'scripts/updates.mjs',
  'scripts/launcher.mjs',
  'scripts/release-bundle.mjs',
  'scripts/build-release.mjs',
  'templates/.dfwsc/hooks/dfwsc-hook.mjs',
  'templates/.dfwsc/hooks/adapters/claude.mjs',
  'templates/.dfwsc/hooks/adapters/codex.mjs',
  'templates/.dfwsc/hooks/lib/core.mjs',
  'templates/.dfwsc/hooks/lib/config.mjs',
  'templates/.dfwsc/hooks/lib/git.mjs',
  'templates/.dfwsc/hooks/lib/text.mjs',
  'templates/.dfwsc/hooks/lib/harmless-command.mjs',
  'templates/.dfwsc/hooks/lib/gates/secrets.mjs',
  'templates/.dfwsc/hooks/lib/gates/pr.mjs',
  'templates/.dfwsc/hooks/lib/gates/completion.mjs',
  'templates/.opencode/skills/dfwsc/SKILL.md',
  'templates/.opencode/skills/dfwsc-context/SKILL.md',
  'templates/.opencode/skills/dfwsc-review/SKILL.md',
  'templates/.opencode/skills/dfwsc-ship/SKILL.md',
  'templates/.opencode/skills/dfwsc-verify/SKILL.md',
  'templates/.opencode/skills/dfwsc-impact/SKILL.md',
  'templates/.opencode/skills/dfwsc-design/SKILL.md',
  'templates/.opencode/skills/dfwsc-design/references/code-standards.md',
  'templates/.opencode/skills/dfwsc-design/references/domain-design.md',
  'templates/.opencode/skills/dfwsc-design/references/failure-handling.md',
  'templates/.opencode/skills/dfwsc-diagnose/SKILL.md',
  'templates/.opencode/skills/dfwsc-preflight/SKILL.md',
  'templates/.opencode/skills/dfwsc-resolve-conflicts/SKILL.md',
  'templates/.opencode/skills/dfwsc-prototype/SKILL.md',
  'templates/.opencode/skills/dfwsc-issues/SKILL.md',
  'templates/.opencode/skills/dfwsc-converge/SKILL.md',
  'templates/.opencode/skills/dfwsc-review-fixes/SKILL.md',
  'templates/.opencode/skills/dfwsc-local-ci/SKILL.md',
  'templates/.opencode/skills/dfwsc-frontend/SKILL.md',
  'templates/.opencode/skills/dfwsc-frontend/references/journey-checks.md',
  'templates/.opencode/skills/dfwsc-resume/SKILL.md',
  'templates/.dfwsc/THIRD-PARTY-NOTICES.md',
];

const missing = required.filter((name) => !existsSync(join(root, name)));
if (missing.length) throw new Error(`Missing distribution files: ${missing.join(', ')}`);

const skillsRoot = join(root, 'templates/.opencode/skills');
for (const directory of readdirSync(skillsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
  const path = join(skillsRoot, directory.name, 'SKILL.md');
  const content = readFileSync(path, 'utf8');
  if (!content.startsWith('---\n')) throw new Error(`Missing frontmatter: ${path}`);
  if (!content.includes(`name: ${directory.name}\n`)) throw new Error(`Skill name does not match directory: ${path}`);
  if (!content.includes('description: Use when ')) throw new Error(`Skill description must start with "Use when": ${path}`);
}

const openCodeAgent = readFileSync(join(root, 'templates/.opencode/agents/dfwsc-reviewer.md'), 'utf8');
if (!openCodeAgent.includes('mode: subagent')) throw new Error('OpenCode reviewer must be a subagent.');
// Static check of this file only; it does not prove the policy a running OpenCode merges.
const reviewerProblems = [
  ...reviewerFrontmatterProblems(openCodeAgent),
  ...reviewerPolicyProblems(agentPermissions(openCodeAgent)),
];
if (reviewerProblems.length) {
  throw new Error(`OpenCode reviewer must be read/search only: ${reviewerProblems.join('; ')}`);
}

const claudeAgent = readFileSync(join(root, 'templates/.claude/agents/dfwsc-reviewer.md'), 'utf8');
if (!claudeAgent.includes('name: dfwsc-reviewer')) throw new Error('Claude reviewer name is missing.');
if (!claudeAgent.includes('tools: Read, Grep, Glob')) throw new Error('Claude reviewer must be read-only.');

const codexAgent = readFileSync(join(root, 'templates/.codex/agents/dfwsc-reviewer.toml'), 'utf8');
for (const field of ['name = ', 'description = ', 'developer_instructions = ']) {
  if (!codexAgent.includes(field)) throw new Error(`Codex reviewer is missing ${field.trim()}.`);
}
if (!codexAgent.includes('without modifying files')) throw new Error('Codex reviewer must be instructed not to edit.');

// The OpenCode plugin ships a mirrored copy of the shared hook lib; it must match the source.
function files(directory, prefix = '') {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const name = `${prefix}${entry.name}`;
    return entry.isDirectory() ? files(join(directory, entry.name), `${name}/`) : [name];
  });
}
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
// Returns the first drift between a source lib and its mirror, or null.
function libDrift(source, mirror) {
  const sourceFiles = files(source).sort();
  if (JSON.stringify(sourceFiles) !== JSON.stringify(files(mirror).sort())) {
    return 'Mirrored plugin lib file list differs from templates/.dfwsc/hooks/lib.';
  }
  const name = sourceFiles.find((file) => sha(join(source, file)) !== sha(join(mirror, file)));
  return name ? `Mirrored plugin lib differs from source: ${name}` : null;
}
const libSource = join(root, 'templates/.dfwsc/hooks/lib');
const libMirror = join(root, 'templates/.opencode/plugins/dfwsc-safety/lib');
const drift = libDrift(libSource, libMirror);
if (drift) throw new Error(drift);

// Self-test: the comparison must fail on a drifted mirror (temporary copy, never the real template).
const scratch = mkdtempSync(join(tmpdir(), 'dfwsc-drift-'));
try {
  cpSync(libMirror, scratch, { recursive: true });
  const victim = files(scratch)[0];
  if (victim) {
    appendFileSync(join(scratch, victim), '\n// drift\n');
    if (!libDrift(libSource, scratch)) throw new Error('Drift self-test failed: a modified mirror file was not detected.');
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log('Distribution check passed.');
