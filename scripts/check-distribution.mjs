import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const required = [
  'bin/dfwsc-stack.mjs',
  'templates/.opencode/commands/dfwsc.md',
  'templates/.opencode/agents/dfwsc-reviewer.md',
  'templates/.opencode/plugins/dfwsc-safety/index.js',
  'templates/.opencode/skills/dfwsc/SKILL.md',
  'templates/.opencode/skills/dfwsc-context/SKILL.md',
  'templates/.opencode/skills/dfwsc-review/SKILL.md',
  'templates/.opencode/skills/dfwsc-verify/SKILL.md',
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

console.log('Distribution check passed.');
