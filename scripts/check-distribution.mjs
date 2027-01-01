import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentPermissions, reviewerFrontmatterProblems, reviewerPolicyProblems } from './opencode-permissions.mjs';
import { HOST_REVIEWER_PINS } from '../templates/.dfwsc/hooks/lib/delegation.mjs';
import { inventory, isManagedTemplatePath, PACKAGE_FILES, RELEASE_DOCUMENTS, RELEASE_REQUIRED_FILES, TEMPLATE_FILES } from './distribution-contract.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
function files(directory, prefix = '') {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const name = `${prefix}${entry.name}`;
    if (entry.isSymbolicLink()) throw new Error(`Distribution contains a symlink: ${name}`);
    if (entry.isDirectory()) return files(join(directory, entry.name), `${name}/`);
    return entry.isFile() ? [name] : [];
  });
}
function libDrift(source, mirror) {
  const sourceFiles = files(source).sort();
  if (JSON.stringify(sourceFiles) !== JSON.stringify(files(mirror).sort())) return 'Mirrored plugin lib file list differs from templates/.dfwsc/hooks/lib.';
  const name = sourceFiles.find(file => sha(join(source, file)) !== sha(join(mirror, file)));
  return name ? `Mirrored plugin lib differs from source: ${name}` : null;
}
export function checkInventory(entries, sources) {
  const owners = new Map();
  for (const { path, source, owner } of entries) {
    if (!sources.includes(source)) throw new Error(`Missing template source: ${source}`);
    owners.set(path, [...(owners.get(path) ?? []), owner]);
  }
  for (const [path, claimed] of owners) {
    if (claimed.length < 2) continue;
    const distinct = [...new Set(claimed)];
    throw new Error(`Duplicate destination ${path}${distinct.length > 1 ? `: more than one owner (${distinct.join(', ')})` : ''}.`);
  }
}
function packageFiles(pkg) {
  return Array.isArray(pkg.files) ? [...pkg.files].sort() : [];
}

export function checkDistribution(distributionRoot = root) {
  const hasPackage = existsSync(join(distributionRoot, 'package.json'));
  const hasReadme = existsSync(join(distributionRoot, 'README.md'));
  const missing = RELEASE_REQUIRED_FILES.filter(name => !['package.json', 'README.md'].includes(name) && !existsSync(join(distributionRoot, name)));
  if (missing.length || hasPackage !== hasReadme) throw new Error(`Missing distribution files: ${[...missing, ...(hasPackage === hasReadme ? [] : [hasPackage ? 'README.md' : 'package.json'])].join(', ')}`);
  if (hasPackage) {
    const pkg = JSON.parse(readFileSync(join(distributionRoot, 'package.json'), 'utf8'));
    if (JSON.stringify(packageFiles(pkg)) !== JSON.stringify(PACKAGE_FILES.slice().sort())) throw new Error('package.json files do not match documented product files.');
    const readme = readFileSync(join(distributionRoot, 'README.md'), 'utf8');
    for (const link of readme.matchAll(/\]\((docs\/[^)#]+)(?:#[^)]+)?\)/g)) {
      if (!RELEASE_DOCUMENTS.includes(link[1]) || !existsSync(join(distributionRoot, link[1]))) throw new Error(`README links to an unavailable product document: ${link[1]}`);
    }
  }
  const templateRoot = join(distributionRoot, 'templates');
  if (lstatSync(templateRoot).isSymbolicLink()) throw new Error('Distribution contains a symlink: templates');
  const templateNames = files(templateRoot).sort();
  const entries = inventory(templateNames);
  const orphan = templateNames.find(name => !entries.some(entry => entry.source === name));
  if (orphan) throw new Error(`Orphaned template: ${orphan}`);
  checkInventory(entries, templateNames);
  const actualTemplates = templateNames.map(name => `templates/${name}`).sort();
  if (JSON.stringify(actualTemplates) !== JSON.stringify(TEMPLATE_FILES.slice().sort())) throw new Error('Template file list differs from the required distribution contract.');
  for (const name of actualTemplates) {
    const managed = name.slice('templates/'.length);
    if (!isManagedTemplatePath(managed)) throw new Error(`Template path is outside managed-name policy: ${managed}`);
  }
  const skillsRoot = join(templateRoot, '.opencode/skills');
  for (const directory of readdirSync(skillsRoot, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
    const path = join(skillsRoot, directory.name, 'SKILL.md');
    const content = readFileSync(path, 'utf8');
    if (!content.startsWith('---\n')) throw new Error(`Missing frontmatter: ${path}`);
    if (!content.includes(`name: ${directory.name}\n`)) throw new Error(`Skill name does not match directory: ${path}`);
    if (!content.includes('description: Use when ')) throw new Error(`Skill description must start with "Use when": ${path}`);
  }
  const openCodeAgent = readFileSync(join(templateRoot, '.opencode/agents/dfwsc-reviewer.md'), 'utf8');
  if (!openCodeAgent.includes('mode: subagent')) throw new Error('OpenCode reviewer must be a subagent.');
  const reviewerProblems = [...reviewerFrontmatterProblems(openCodeAgent), ...reviewerPolicyProblems(agentPermissions(openCodeAgent))];
  if (reviewerProblems.length) throw new Error(`OpenCode reviewer must be read/search only: ${reviewerProblems.join('; ')}`);
  const claudeAgent = readFileSync(join(templateRoot, '.claude/agents/dfwsc-reviewer.md'), 'utf8');
  if (!claudeAgent.includes('name: dfwsc-reviewer')) throw new Error('Claude reviewer name is missing.');
  if (!claudeAgent.includes('tools: Read, Grep, Glob')) throw new Error('Claude reviewer must be read-only.');
  const codexAgent = readFileSync(join(templateRoot, '.codex/agents/dfwsc-reviewer.toml'), 'utf8');
  for (const field of ['name = ', 'description = ', 'developer_instructions = ']) if (!codexAgent.includes(field)) throw new Error(`Codex reviewer is missing ${field.trim()}.`);
  if (!claudeAgent.includes(`\nmodel: ${HOST_REVIEWER_PINS.claude}\n`)) throw new Error(`Claude reviewer must pin ${HOST_REVIEWER_PINS.claude}.`);
  if (!codexAgent.includes(`\nmodel = "${HOST_REVIEWER_PINS.codex}"\n`)) throw new Error(`Codex reviewer must pin ${HOST_REVIEWER_PINS.codex}.`);
  if (!codexAgent.includes('without modifying files')) throw new Error('Codex reviewer must be instructed not to edit.');
  const ompAgent = readFileSync(join(templateRoot, '.omp/agents/dfwsc-reviewer.md'), 'utf8').split('\n---\n')[0];
  if (!/^name: dfwsc-reviewer$/m.test(ompAgent) || !/^tools: read, grep, glob$/m.test(ompAgent) || !/^mcp: none$/m.test(ompAgent)) {
    throw new Error('OMP reviewer must be named and limit built-ins to read/search with no MCP servers.');
  }
  const libSource = join(templateRoot, '.dfwsc/hooks/lib');
  const libMirror = join(templateRoot, '.opencode/plugins/dfwsc-safety/lib');
  const drift = libDrift(libSource, libMirror);
  if (drift) throw new Error(drift);
  const scratch = mkdtempSync(join(tmpdir(), 'dfwsc-drift-'));
  try {
    cpSync(libMirror, scratch, { recursive: true });
    const victim = files(scratch)[0];
    if (victim) { appendFileSync(join(scratch, victim), '\n// drift\n'); if (!libDrift(libSource, scratch)) throw new Error('Drift self-test failed: a modified mirror file was not detected.'); }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  checkDistribution();
  console.log('Distribution check passed.');
}
