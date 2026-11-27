import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, lstatSync, symlinkSync, rmSync, chmodSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { installProject, uninstallProject, doctorProject } from '../scripts/install.mjs';
import { onboardProject } from '../scripts/onboarding.mjs';

// The firm: thirteen dfwsc-* specialist agents installed for Claude Code and OpenCode. The expected list is a constant
// here on purpose; no test imports the renderer, so each fails on behaviour, not on a missing module.
const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(source, 'bin/dfwsc.mjs');
const ROLES = {
  'codebase-locator': { access: 'read', tier: 'small' },
  'codebase-analyzer': { access: 'read', tier: 'standard' },
  'context-synthesis': { access: 'read', tier: 'standard' },
  'antipattern-sniffer': { access: 'read', tier: 'standard' },
  'check': { access: 'run', tier: 'small' },
  'devops-troubleshooter': { access: 'run', tier: 'standard' },
  'frontend-developer': { access: 'edit', tier: 'standard' },
  'backend-architect': { access: 'edit', tier: 'standard' },
  'database-optimizer': { access: 'edit', tier: 'standard' },
  'deployment-engineer': { access: 'edit', tier: 'standard' },
  'performance-engineer': { access: 'edit', tier: 'standard' },
  'test-automator': { access: 'edit', tier: 'standard' },
  'executor': { access: 'edit', tier: 'standard' }
};
const NAMES = Object.keys(ROLES).map(role => `dfwsc-${role}`).sort();
const CLAUDE_TOOLS = { read: 'Read, Glob, Grep', run: 'Read, Glob, Grep, Bash', edit: 'Read, Glob, Grep, Write, Edit, Bash' };
const CLAUDE_MODEL = { small: 'haiku', standard: 'sonnet' };
const accessOf = name => ROLES[name.replace(/^dfwsc-/, '')].access;
const agentPath = (host, name) => `.${host}/agents/${name}.md`;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc firm '));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}
function put(root, path, value) { const absolute = join(root, path); mkdirSync(resolve(absolute, '..'), { recursive: true }); writeFileSync(absolute, value); }
function manifestOf(root) { return JSON.parse(readFileSync(join(root, '.dfwsc/install-manifest.json'), 'utf8')); }
function writeManifest(root, value) { writeFileSync(join(root, '.dfwsc/install-manifest.json'), JSON.stringify(value)); }
function listing(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap(item => {
    const name = `${prefix}${item.name}`;
    return item.isDirectory() ? [`${name}/`, ...listing(root, `${name}/`)] : [name];
  }).sort();
}
function agentFiles(root, host) {
  const folder = join(root, `.${host}/agents`);
  return existsSync(folder) ? readdirSync(folder).filter(f => /^dfwsc-.*\.md$/.test(f)).sort() : [];
}
function installed(root, hosts) {
  const r = installProject(root, { hosts });
  assert.equal(r.ok, true, r.error ?? JSON.stringify(r.conflicts));
  return r;
}
// Frontmatter with scalar keys and one level of nested scalar maps (OpenCode `permission:`).
function frontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, 'file starts with a frontmatter block');
  const data = {}; let parent = null;
  for (const line of match[1].split('\n')) {
    const nested = /^ {2}([^:\s]+):\s*(.*)$/.exec(line);
    if (nested && parent) { data[parent][nested[1]] = nested[2]; continue; }
    const top = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    assert.ok(top, `frontmatter line is key: value: ${line}`);
    if (top[2] === '') { data[top[1]] = {}; parent = top[1]; } else { data[top[1]] = top[2].replace(/^"(.*)"$/, '$1'); parent = null; }
  }
  return data;
}
// A rendered agent must only restrict: no allow value, wildcard key, webfetch, or bash pattern map.
function grantProblems(text) {
  const problems = [];
  if (/\ballow\b/.test(text)) problems.push('contains the value allow');
  if (/^\s*["']?\*["']?\s*:/m.test(text) || /["']\*["']\s*:/.test(text)) problems.push('has a wildcard key');
  if (/webfetch/i.test(text)) problems.push('mentions webfetch');
  if (/^\s{4,}\S.*:\s*(?:allow|deny|ask)\b/m.test(text)) problems.push('has a bash pattern map');
  return problems;
}
// Routing table in methods/dfwsc-firm/SKILL.md: stage, work, specialist cells.
const ALLOWED = {
  scout: ['read', 'run'], understand: ['read', 'run'], impact: ['read'], design: ['read'], challenge: ['read'], teach: ['read'],
  explore: ['read'], build: ['read', 'run', 'edit'], verify: ['read', 'run'],
  frame: [], deliver: [], remember: [], reflect: []
};
function routingProblems(markdown) {
  const problems = [];
  for (const line of markdown.split('\n')) {
    const cells = line.split('|').slice(1, -1).map(c => c.trim());
    if (cells.length < 3) continue;
    const used = [...cells[cells.length - 1].matchAll(/`(dfwsc-[a-z-]+)`/g)].map(m => m[1]);
    if (!used.length) continue;
    const prototype = /\(prototype\)/.test(cells[0]);
    const stages = cells[0].replace(/\s*\(prototype\)/, '').split(',').map(s => s.trim());
    for (const stage of stages) {
      for (const name of used) {
        if (!NAMES.includes(name)) { problems.push(`${stage}: unknown agent ${name}`); continue; }
        const allowed = stage === 'explore' && prototype ? ['read', 'edit'] : ALLOWED[stage];
        if (!allowed) problems.push(`${stage}: unknown stage`);
        else if (!allowed.includes(accessOf(name))) problems.push(`${stage}: ${name} has ${accessOf(name)} access`);
      }
    }
  }
  return problems;
}
function dfwsc(root, args) {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });
  let data = null; try { data = JSON.parse(r.stdout); } catch { /* not JSON */ }
  return { ...r, data };
}

// ---- D1 fresh init --------------------------------------------------------------------------------------------------

test('D1 claude init installs the thirteen specialists with name and tools per access', t => {
  const root = fixture(t); installed(root, ['claude']);
  assert.deepEqual(agentFiles(root, 'claude'), NAMES.map(n => `${n}.md`));
  for (const name of NAMES) {
    const data = frontmatter(readFileSync(join(root, agentPath('claude', name)), 'utf8'));
    const role = ROLES[name.replace(/^dfwsc-/, '')];
    assert.equal(data.name, name);
    assert.equal(data.tools, CLAUDE_TOOLS[role.access], `${name} tools`);
    assert.equal(data.model, CLAUDE_MODEL[role.tier], `${name} model`);
    assert.ok(data.description && data.description.length > 20, `${name} has a description`);
  }
  assert.deepEqual(agentFiles(root, 'opencode'), [], 'a claude-only init installs no OpenCode agents');
});

test('D1 opencode init installs the thirteen specialists as subagents without a name key', t => {
  const root = fixture(t); installed(root, ['opencode']);
  assert.deepEqual(agentFiles(root, 'opencode'), NAMES.map(n => `${n}.md`));
  for (const name of NAMES) {
    const data = frontmatter(readFileSync(join(root, agentPath('opencode', name)), 'utf8'));
    assert.equal(data.mode, 'subagent', `${name} mode`);
    assert.equal(data.name, undefined, `${name} has no name key (OpenCode names agents by path)`);
    assert.ok(data.description && data.description.length > 20, `${name} has a description`);
  }
  assert.deepEqual(agentFiles(root, 'claude'), [], 'an opencode-only init installs no Claude agents');
});

// Guard, not red today: codex and cursor never get agents, now or after the feature. It would pass for the wrong reason
// today (nothing installs agents), so it also pins that the same init with claude does add them.
test('D1 codex and cursor get no agents folder, and claude on top of them does', t => {
  const root = fixture(t); installed(root, ['codex', 'cursor']);
  assert.deepEqual(listing(root).filter(p => /(?:^|\/)agents(?:\/|$)/.test(p) && !p.startsWith('.dfwsc/engine/') && !p.startsWith('.agents/skills')), []);
  assert.equal(existsSync(join(root, '.claude/agents')) || existsSync(join(root, '.opencode/agents')), false);
  installed(root, ['claude']);
  assert.equal(agentFiles(root, 'claude').length, 13, 'adding claude later installs the agents');
  assert.ok(Object.keys(manifestOf(root).files).every(p => !p.startsWith('.cursor/agents') && !p.startsWith('.codex/agents')));
});

// ---- D2 no grants ---------------------------------------------------------------------------------------------------

test('D2 rendered agents never grant: no allow, wildcard, webfetch or bash pattern map', t => {
  const root = fixture(t); installed(root, ['claude', 'opencode']);
  let seen = 0;
  for (const host of ['claude', 'opencode']) for (const name of NAMES) {
    const path = agentPath(host, name); assert.ok(existsSync(join(root, path)), `${path} installed`);
    assert.deepEqual(grantProblems(readFileSync(join(root, path), 'utf8')), [], path); seen++;
  }
  assert.equal(seen, 26);
});

test('D2 OpenCode permissions only restrict, per access', t => {
  const root = fixture(t); installed(root, ['opencode']);
  assert.deepEqual(agentFiles(root, 'opencode'), NAMES.map(n => `${n}.md`), 'agents installed');
  for (const name of NAMES) {
    const { permission } = frontmatter(readFileSync(join(root, agentPath('opencode', name)), 'utf8'));
    assert.ok(permission, `${name} has a permission block`);
    assert.equal(permission.task, 'deny', `${name} task`);
    const access = accessOf(name);
    if (access === 'read') { assert.equal(permission.edit, 'deny', `${name} edit`); assert.equal(permission.bash, 'deny', `${name} bash`); }
    if (access === 'run') { assert.equal(permission.edit, 'deny', `${name} edit`); assert.equal(permission.bash, undefined, `${name} sets no bash key`); }
    if (access === 'edit') { assert.equal(permission.edit, undefined, `${name} sets no edit key`); assert.equal(permission.bash, undefined, `${name} sets no bash key`); }
    assert.equal(permission.webfetch, undefined, `${name} never sets webfetch`);
  }
});

// Guard, not red: the checker helper itself must catch each way of granting.
test('D2 the grant checker flags allow, wildcard, webfetch and bash pattern maps', () => {
  assert.deepEqual(grantProblems('---\npermission:\n  edit: deny\n---\nbody\n'), []);
  assert.ok(grantProblems('---\npermission:\n  bash: allow\n---\n').includes('contains the value allow'));
  assert.ok(grantProblems('---\npermission:\n  bash:\n    "*": deny\n---\n').includes('has a wildcard key'));
  assert.ok(grantProblems('---\npermission:\n  webfetch: deny\n---\n').includes('mentions webfetch'));
  assert.ok(grantProblems('---\npermission:\n  bash:\n    "git status": deny\n---\n').includes('has a bash pattern map'));
});

// ---- D3 doctor ------------------------------------------------------------------------------------------------------

test('D3 doctor stays ok and reports one specialists check per host', t => {
  const root = fixture(t); installed(root, ['claude', 'opencode']);
  const report = doctorProject(root);
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter(c => !c.ok)));
  const checks = report.checks.filter(c => c.name === 'specialists');
  assert.equal(checks.length, 2, 'one specialists check per claude/opencode host');
  assert.ok(checks.every(c => c.ok === true && /13/.test(c.detail)), JSON.stringify(checks));
  assert.ok(!report.checks.find(c => c.name === 'installed files').detail.includes('agents/'), 'agents are not part of the installed-files check');
});

// ---- D4 best-effort cases -------------------------------------------------------------------------------------------

function coreIntact(root, result) {
  assert.equal(result.ok, true, result.error ?? JSON.stringify(result.conflicts));
  assert.deepEqual(result.conflicts, []);
  for (const path of ['.dfwsc/engine/scripts/runtime.mjs', '.claude/skills/dfwsc/SKILL.md', '.dfwsc/install-manifest.json']) assert.ok(existsSync(join(root, path)), `${path} present`);
  const report = doctorProject(root);
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter(c => !c.ok)));
  assert.equal(onboardProject(root).steps.find(s => s.id === 'installation').status, 'passed');
}
const skipWarning = (result, name, reason) => result.warnings.some(w => w.includes(`Specialist ${name} not installed for claude`) && w.includes(reason));

test('D4a a pre-change manifest with no agent entries still installs all thirteen on the next init', t => {
  const root = fixture(t); installed(root, ['claude']);
  assert.equal(agentFiles(root, 'claude').length, 13, 'first init installed the agents');
  const value = manifestOf(root);
  for (const name of Object.keys(value.files)) if (name.startsWith('.claude/agents/')) delete value.files[name];
  writeManifest(root, value);
  for (const file of agentFiles(root, 'claude')) rmSync(join(root, '.claude/agents', file));
  const report = doctorProject(root);
  assert.equal(report.ok, true);
  assert.match(report.checks.find(c => c.name === 'specialists')?.detail ?? '', /rerun init/);
  const again = installed(root, ['claude']);
  coreIntact(root, again);
  assert.deepEqual(agentFiles(root, 'claude'), NAMES.map(n => `${n}.md`));
  assert.deepEqual(again.specialists.claude.skipped, []);
  assert.equal(Object.keys(manifestOf(root).files).filter(n => n.startsWith('.claude/agents/')).length, 13);
});

test('D4b an unowned same-name file is left untouched, skipped and named, and the other twelve install', t => {
  const root = fixture(t);
  const mine = '---\nname: dfwsc-executor\ndescription: mine\n---\nmy own agent\n';
  put(root, '.claude/agents/dfwsc-executor.md', mine);
  const first = installed(root, ['claude']);
  coreIntact(root, first);
  assert.equal(readFileSync(join(root, '.claude/agents/dfwsc-executor.md'), 'utf8'), mine);
  assert.ok(skipWarning(first, 'dfwsc-executor', 'not owned by DFWSC'), JSON.stringify(first.warnings));
  assert.equal(first.specialists.claude.installed.length, 12);
  assert.deepEqual(first.specialists.claude.skipped.map(s => s.name), ['dfwsc-executor']);
  assert.ok(!('.claude/agents/dfwsc-executor.md' in manifestOf(root).files), 'not recorded in the manifest');
  assert.equal(agentFiles(root, 'claude').length, 13);
  const second = installed(root, ['claude']);
  assert.ok(skipWarning(second, 'dfwsc-executor', 'not owned by DFWSC'), 'skipped again on a later init');
  const gone = uninstallProject(root);
  assert.equal(gone.ok, true, gone.error);
  assert.equal(readFileSync(join(root, '.claude/agents/dfwsc-executor.md'), 'utf8'), mine, 'uninstall never touches it');
  assert.deepEqual(agentFiles(root, 'claude'), ['dfwsc-executor.md']);
});

test('D4c a user-edited owned agent is kept by init (old hash kept) and by uninstall (Preserved modified file)', t => {
  const root = fixture(t); installed(root, ['claude']);
  const path = '.claude/agents/dfwsc-check.md';
  assert.ok(existsSync(join(root, path)), 'installed first');
  const recorded = manifestOf(root).files[path]; assert.match(recorded, /^[a-f0-9]{64}$/);
  const edited = readFileSync(join(root, path), 'utf8') + '\nMy own rule.\n';
  writeFileSync(join(root, path), edited);
  const again = installed(root, ['claude']);
  coreIntact(root, again);
  assert.equal(readFileSync(join(root, path), 'utf8'), edited, 'the edit is kept');
  assert.equal(manifestOf(root).files[path], recorded, 'the old hash is kept');
  assert.ok(skipWarning(again, 'dfwsc-check', 'edited since install'), JSON.stringify(again.warnings));
  assert.deepEqual(again.specialists.claude.skipped.map(s => s.name), ['dfwsc-check']);
  const gone = uninstallProject(root);
  assert.equal(gone.ok, true, gone.error);
  assert.equal(readFileSync(join(root, path), 'utf8'), edited);
  assert.ok(gone.warnings.some(w => w === `Preserved modified file: ${path}`), JSON.stringify(gone.warnings));
  assert.deepEqual(agentFiles(root, 'claude'), ['dfwsc-check.md'], 'the other twelve were removed');
});

test('D4d a symlinked agents folder is not followed: outside folder untouched, core installed, host skipped', t => {
  const root = fixture(t);
  const outside = mkdtempSync(join(tmpdir(), 'dfwsc firm outside '));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'theirs.md'), 'not ours\n');
  mkdirSync(join(root, '.claude'));
  symlinkSync(outside, join(root, '.claude/agents'), process.platform === 'win32' ? 'junction' : 'dir');
  const result = installed(root, ['claude']);
  coreIntact(root, result);
  assert.deepEqual(readdirSync(outside), ['theirs.md'], 'nothing written outside the project');
  assert.equal(lstatSync(join(root, '.claude/agents')).isSymbolicLink(), true);
  assert.ok(result.warnings.some(w => /Specialist/.test(w) && /claude/.test(w)), JSON.stringify(result.warnings));
  assert.deepEqual(result.specialists.claude.installed, []);
  assert.ok(Object.keys(manifestOf(root).files).every(p => !p.startsWith('.claude/agents/')));
  const gone = uninstallProject(root);
  assert.equal(gone.ok, true, gone.error);
  assert.deepEqual(readdirSync(outside), ['theirs.md']);
});

test('D4 rejected: a manifest entry for another agents file is invalid', t => {
  const root = fixture(t); installed(root, ['claude']);
  const value = manifestOf(root);
  value.files['.claude/agents/x.md'] = 'a'.repeat(64);
  writeManifest(root, value);
  const result = installProject(root, { hosts: ['claude'] });
  assert.equal(result.ok, false);
  assert.match(result.error, /Invalid managed file in manifest\./);
});

// ---- D5 uninstall and purge -----------------------------------------------------------------------------------------

test('D5 uninstall removes the thirteen owned files per host and keeps a user agent and its folder', t => {
  const root = fixture(t); installed(root, ['claude', 'opencode']);
  assert.equal(agentFiles(root, 'claude').length + agentFiles(root, 'opencode').length, 26, 'installed first');
  put(root, '.claude/agents/mine.md', 'my agent\n'); put(root, '.opencode/agents/mine.md', 'my agent\n');
  const gone = uninstallProject(root);
  assert.equal(gone.ok, true, gone.error);
  for (const host of ['claude', 'opencode']) {
    assert.deepEqual(agentFiles(root, host), [], `${host} owned agents removed`);
    assert.equal(readFileSync(join(root, `.${host}/agents/mine.md`), 'utf8'), 'my agent\n');
  }
});

test('D5 purge removes the agent folders it created and leaves one holding a user file', t => {
  const base = mkdtempSync(join(tmpdir(), 'dfwsc-firm-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = join(base, 'project'); mkdirSync(root);
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
  writeFileSync(join(root, 'README.md'), '# project\n');
  const before = listing(root);
  const init = dfwsc(root, ['init', '--hosts', 'claude,opencode', '--project', root]);
  assert.equal(init.status, 0, init.stdout + init.stderr);
  assert.equal(agentFiles(root, 'claude').length + agentFiles(root, 'opencode').length, 26, 'init installed the agents');
  put(root, '.opencode/agents/mine.md', 'my agent\n');
  const purge = dfwsc(root, ['uninstall', '--purge', '--project', root]);
  assert.equal(purge.status, 0, purge.stdout + purge.stderr);
  assert.equal(existsSync(join(root, '.claude/agents')), false, 'empty claude agents folder removed');
  assert.deepEqual(readdirSync(join(root, '.opencode/agents')), ['mine.md'], 'folder with a user file left alone');
  rmSync(join(root, '.opencode'), { recursive: true });
  assert.deepEqual(listing(root), before);
});

// ---- D6 routing and sources -----------------------------------------------------------------------------------------

test('D6 routing table names only shipped agents, with access allowed for the stage', () => {
  const path = join(source, 'methods/dfwsc-firm/SKILL.md');
  assert.ok(existsSync(path), 'methods/dfwsc-firm/SKILL.md exists');
  const text = readFileSync(path, 'utf8');
  assert.deepEqual(routingProblems(text), []);
  const named = new Set([...text.matchAll(/`(dfwsc-[a-z-]+)`/g)].map(m => m[1]));
  assert.ok(named.size >= 8, `routing names the specialists (${named.size})`);
  // Edit agents appear only in build and the explore prototype row.
  for (const line of text.split('\n')) {
    const cells = line.split('|').slice(1, -1).map(c => c.trim());
    if (cells.length < 3 || !/`dfwsc-/.test(cells[cells.length - 1])) continue;
    const edits = [...cells[cells.length - 1].matchAll(/`(dfwsc-[a-z-]+)`/g)].filter(m => NAMES.includes(m[1]) && accessOf(m[1]) === 'edit');
    if (edits.length) assert.ok(/^build$|^explore \(prototype\)$/.test(cells[0]), `edit agent outside build or prototype: ${cells[0]}`);
  }
});

// Guard, not red: the routing checker rejects a stage that gets an agent its access does not allow.
test('D6 the routing checker flags an edit agent in a read-only stage and an unknown agent', () => {
  assert.deepEqual(routingProblems('| design | x | `dfwsc-codebase-analyzer` |'), []);
  assert.deepEqual(routingProblems('| design | x | `dfwsc-backend-architect` |'), ['design: dfwsc-backend-architect has edit access']);
  assert.deepEqual(routingProblems('| explore | x | `dfwsc-backend-architect` |'), ['explore: dfwsc-backend-architect has edit access']);
  assert.deepEqual(routingProblems('| explore (prototype) | x | `dfwsc-backend-architect` |'), []);
  assert.deepEqual(routingProblems('| verify | x | `dfwsc-executor` |'), ['verify: dfwsc-executor has edit access']);
  assert.deepEqual(routingProblems('| scout | x | `dfwsc-nobody` |'), ['scout: unknown agent dfwsc-nobody']);
  assert.deepEqual(routingProblems('| deliver | x | `dfwsc-check` |'), ['deliver: dfwsc-check has run access']);
});

test('D6 sources: methods/dfwsc-firm/agents holds exactly the thirteen with matching access and tier', () => {
  const folder = join(source, 'methods/dfwsc-firm/agents');
  assert.ok(existsSync(folder), 'methods/dfwsc-firm/agents exists');
  assert.deepEqual(readdirSync(folder).sort(), Object.keys(ROLES).sort().map(r => `${r}.md`));
  for (const [role, expected] of Object.entries(ROLES)) {
    const data = frontmatter(readFileSync(join(folder, `${role}.md`), 'utf8'));
    assert.equal(data.name, `dfwsc-${role}`);
    assert.equal(data.access, expected.access, `${role} access`);
    assert.equal(data.tier, expected.tier, `${role} tier`);
    assert.ok(data.description && data.description.length > 20, `${role} description`);
  }
  assert.ok(existsSync(join(source, 'methods/dfwsc-firm/agent-rules.md')), 'agent-rules.md exists');
});

// ---- D7 hand-off lines ----------------------------------------------------------------------------------------------

test('D7 the nine stage methods link the specialists and say where they apply', () => {
  for (const stage of ['scout', 'understand', 'impact', 'explore', 'design', 'challenge', 'build', 'verify', 'teach']) {
    const text = readFileSync(join(source, `methods/dfwsc-${stage}/SKILL.md`), 'utf8');
    assert.ok(text.includes('](../dfwsc-firm/SKILL.md)'), `${stage} links ../dfwsc-firm/SKILL.md`);
    assert.ok(text.includes('Where this host has'), `${stage} has the conditional hand-off line`);
  }
});

test('D7 the installed controller skill links the specialists inside the engine', t => {
  const root = fixture(t); installed(root, ['claude']);
  const skill = join(root, '.claude/skills/dfwsc/SKILL.md');
  const links = [...readFileSync(skill, 'utf8').matchAll(/\]\(([^)]*dfwsc-firm\/SKILL\.md[^)]*)\)/g)].map(m => m[1]);
  assert.ok(links.length > 0, 'the controller skill has a Specialists link');
  for (const target of links) {
    const resolved = resolve(dirname(skill), target.split('#')[0]);
    assert.ok(existsSync(resolved), `${target} resolves`);
    assert.ok(resolved.startsWith(join(root, '.dfwsc/engine/methods/dfwsc-firm')), `${target} points into the engine`);
  }
});

// ---- D8 self-contained ----------------------------------------------------------------------------------------------

test('D8 rendered agents carry the shared rules and no private or machine-specific text', t => {
  const root = fixture(t); installed(root, ['claude', 'opencode']);
  const rulesPath = join(source, 'methods/dfwsc-firm/agent-rules.md');
  assert.ok(existsSync(rulesPath), 'agent-rules.md exists');
  const rules = readFileSync(rulesPath, 'utf8').trim();
  assert.match(rules, /Never start another agent\./);
  const forbidden = ['Suggested model', 'fallow', '~/', 'ai-code-agents', 'codebase-research', 'orchestrator'];
  for (const host of ['claude', 'opencode']) for (const name of NAMES) {
    const path = agentPath(host, name); assert.ok(existsSync(join(root, path)), `${path} installed`);
    const text = readFileSync(join(root, path), 'utf8');
    for (const token of forbidden) assert.ok(!text.includes(token), `${path} contains ${token}`);
    assert.ok(text.includes(rules), `${path} contains the shared rules text`);
    assert.ok(text.endsWith('\n') && !text.includes('\r'), `${path} is LF with a final newline`);
  }
});

// ---- D10 determinism ------------------------------------------------------------------------------------------------

test('D10 a second init rewrites no agent file and not the manifest', t => {
  const root = fixture(t); installed(root, ['claude', 'opencode']);
  const files = [...NAMES.map(n => agentPath('claude', n)), ...NAMES.map(n => agentPath('opencode', n))];
  for (const path of files) assert.ok(existsSync(join(root, path)), `${path} installed`);
  const snapshot = () => files.map(path => [path, readFileSync(join(root, path)), lstatSync(join(root, path)).mtimeMs]);
  const before = snapshot(), manifest = readFileSync(join(root, '.dfwsc/install-manifest.json'));
  const again = installed(root, ['claude', 'opencode']);
  assert.deepEqual(again.changes, []);
  assert.deepEqual(again.specialists.claude.skipped, []);
  const after = snapshot();
  before.forEach(([path, bytes, mtime], i) => { assert.ok(bytes.equals(after[i][1]), `${path} bytes`); assert.equal(after[i][2], mtime, `${path} not rewritten`); });
  assert.ok(manifest.equals(readFileSync(join(root, '.dfwsc/install-manifest.json'))));
});

// ---- review fixes ---------------------------------------------------------------------------------------------------

const sha = value => createHash('sha256').update(value).digest('hex');
const fresh = (root, host) => agentFiles(root, host).length;

// Requirement changed (round 3): an agent-shaped manifest path never invalidates the manifest; it is set aside, kept in
// the manifest, never written, adopted or deleted, and reported. Only a path that is not agent-shaped still throws.
test('F1 a manifest entry for an unshipped dfwsc-* agent is set aside: init, doctor and uninstall succeed and the user file survives', t => {
  const root = fixture(t); installed(root, ['claude']);
  const mine = 'my own agent\n'; const path = '.claude/agents/dfwsc-unknown.md'; put(root, path, mine);
  const value = manifestOf(root); value.files[path] = sha(mine); writeManifest(root, value);
  const again = installed(root, ['claude']);
  assert.ok(again.warnings.some(w => w.includes(path) && /left in place/.test(w)), JSON.stringify(again.warnings));
  assert.equal(readFileSync(join(root, path), 'utf8'), mine, 'init kept it');
  assert.equal(manifestOf(root).files[path], sha(mine), 'ownership record carried forward unchanged');
  assert.equal(doctorProject(root).ok, true);
  const gone = uninstallProject(root); assert.equal(gone.ok, true, gone.error);
  assert.equal(readFileSync(join(root, path), 'utf8'), mine, 'uninstall kept it');
});

for (const [label, prepare] of [['empty', dir => { for (const f of readdirSync(dir)) rmSync(join(dir, f)); }], ['missing', dir => rmSync(dir, { recursive: true })]]) {
  test(`B1 with the roles folder ${label} all thirteen entries are set aside and nothing fails or is deleted`, async t => {
    const a = fixture(t); installed(a, ['claude']);
    prepare(join(a, '.dfwsc/engine/methods/dfwsc-firm/agents'));
    const engine = await import(pathToFileURL(join(a, '.dfwsc/engine/scripts/install.mjs')).href);
    const b = fixture(t); installed(b, ['claude']);
    const before = readdirSync(join(b, '.claude/agents')).sort();
    const again = engine.installProject(b, { hosts: ['claude'] });
    assert.equal(again.ok, true, again.error ?? JSON.stringify(again.conflicts));
    assert.equal(Object.keys(manifestOf(b).files).filter(n => n.startsWith('.claude/agents/')).length, 13, 'entries carried forward');
    const reason = again.specialists.claude.skipped.map(s => s.reason).join(' ');
    assert.match(reason, /no specialist roles shipped/); assert.doesNotMatch(reason, /Cannot read|TypeError/);
    const report = engine.doctorProject(b); assert.equal(report.ok, true);
    assert.match(report.checks.find(c => c.name === 'specialists').detail, /could not be read.*13 (?:entries )?left in place/);
    const gone = engine.uninstallProject(b); assert.equal(gone.ok, true, gone.error);
    assert.deepEqual(readdirSync(join(b, '.claude/agents')).sort(), before, 'no agent file deleted');
  });
}

test('S2 entries under a symlinked folder are carried forward and owned again once the folder is restored', t => {
  const root = fixture(t); installed(root, ['claude']);
  const outside = mkdtempSync(join(tmpdir(), 'dfwsc firm outside '));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  renameSync(join(root, '.claude/agents'), join(root, '.claude/agents-real'));
  symlinkSync(outside, join(root, '.claude/agents'), process.platform === 'win32' ? 'junction' : 'dir');
  installed(root, ['claude']);
  assert.equal(Object.keys(manifestOf(root).files).filter(n => n.startsWith('.claude/agents/')).length, 13, 'carried while the link is there');
  rmSync(join(root, '.claude/agents')); renameSync(join(root, '.claude/agents-real'), join(root, '.claude/agents'));
  const again = installed(root, ['claude']);
  assert.deepEqual(again.specialists.claude.skipped, []);
  assert.deepEqual(again.changes, []);
  const gone = uninstallProject(root); assert.equal(gone.ok, true, gone.error);
  assert.deepEqual(agentFiles(root, 'claude'), []);
});

const posix = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
test('S4 a failed final manifest write keeps the install ok and reports the agents as not recorded', posix, t => {
  const root = fixture(t); installed(root, ['claude']);
  const path = '.claude/agents/dfwsc-check.md'; const real = manifestOf(root).files[path];
  put(root, path, 'older render\n'); const value = manifestOf(root); value.files[path] = sha('older render\n'); writeFileSync(join(root, '.dfwsc/install-manifest.json'), `${JSON.stringify(value, null, 2)}\n`);
  chmodSync(join(root, '.dfwsc'), 0o555); t.after(() => { try { chmodSync(join(root, '.dfwsc'), 0o755); } catch { /* removed */ } });
  const result = installProject(root, { hosts: ['claude'] });
  chmodSync(join(root, '.dfwsc'), 0o755);
  assert.equal(result.ok, true, result.error);
  assert.ok(result.specialists.claude.skipped.some(s => s.name === 'dfwsc-check' && /not recorded/.test(s.reason)), JSON.stringify(result.specialists));
  assert.equal(manifestOf(root).files[path], sha('older render\n'));
  const next = installed(root, ['claude']);
  assert.deepEqual(next.specialists.claude.skipped, []);
  assert.equal(manifestOf(root).files[path], real, 'the next init records it');
});

test('M2 after a failed host commit the report lists only agents the manifest still records', posix, t => {
  const root = fixture(t); installed(root, ['claude', 'opencode']);
  const value = manifestOf(root); for (const n of Object.keys(value.files)) if (n.startsWith('.opencode/agents/')) delete value.files[n]; writeManifest(root, value);
  rmSync(join(root, '.opencode/agents/dfwsc-check.md'));
  chmodSync(join(root, '.opencode/agents'), 0o555);
  let result; try { result = installed(root, ['claude', 'opencode']); } finally { chmodSync(join(root, '.opencode/agents'), 0o755); }
  assert.deepEqual(result.specialists.opencode.installed, []);
  assert.equal(result.specialists.opencode.skipped.length, 13);
  assert.equal(Object.keys(manifestOf(root).files).filter(n => n.startsWith('.opencode/agents/')).length, 0);
});

test('F2 agent files on disk with no manifest entries are adopted by init and removed by uninstall', t => {
  const root = fixture(t); installed(root, ['claude']);
  const value = manifestOf(root);
  for (const name of Object.keys(value.files)) if (name.startsWith('.claude/agents/')) delete value.files[name];
  writeManifest(root, value);
  const again = installed(root, ['claude']);
  assert.deepEqual(again.specialists.claude.skipped, []);
  assert.equal(again.specialists.claude.installed.length, 13);
  assert.equal(Object.keys(manifestOf(root).files).filter(n => n.startsWith('.claude/agents/')).length, 13);
  const gone = uninstallProject(root); assert.equal(gone.ok, true, gone.error);
  assert.deepEqual(agentFiles(root, 'claude'), []);
});

test('F2 an owned file whose bytes equal the new render is not reported as edited', t => {
  const root = fixture(t); installed(root, ['claude']);
  const path = '.claude/agents/dfwsc-check.md'; const real = manifestOf(root).files[path];
  const value = manifestOf(root); value.files[path] = 'a'.repeat(64); writeManifest(root, value);
  const again = installed(root, ['claude']);
  assert.deepEqual(again.specialists.claude.skipped, []);
  assert.equal(manifestOf(root).files[path], real);
});

test('F3 a renderer fault is reported under specialists; the core install and doctor stay ok', async t => {
  const a = fixture(t); installed(a, ['claude']);
  writeFileSync(join(a, '.dfwsc/engine/methods/dfwsc-firm/agents/check.md'), 'no frontmatter here\n');
  const engine = await import(pathToFileURL(join(a, '.dfwsc/engine/scripts/install.mjs')).href);
  const b = fixture(t);
  const result = engine.installProject(b, { hosts: ['claude'] });
  coreIntact(b, result);
  assert.deepEqual(result.specialists.claude.installed, []);
  assert.ok(result.specialists.claude.skipped.length > 0);
  assert.ok(result.warnings.some(w => /Specialist/.test(w) && /claude/.test(w)), JSON.stringify(result.warnings));
  const report = engine.doctorProject(b);
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter(c => !c.ok)));
  assert.ok(report.checks.some(c => c.name === 'specialists'));
});

test('F4 a failed agent write for one host is reported for that host only; changes and manifest stay true', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, t => {
  const root = fixture(t); mkdirSync(join(root, '.opencode/agents'), { recursive: true });
  chmodSync(join(root, '.opencode/agents'), 0o555); t.after(() => { try { chmodSync(join(root, '.opencode/agents'), 0o755); } catch { /* removed */ } });
  const first = installed(root, ['claude', 'opencode']);
  coreIntact(root, first);
  assert.equal(first.specialists.claude.installed.length, 13);
  assert.deepEqual(first.specialists.opencode.installed, []);
  assert.equal(first.specialists.opencode.skipped.length, 13);
  assert.ok(first.specialists.opencode.skipped.every(s => /write failed/.test(s.reason)));
  assert.ok(first.changes.every(c => !c.path.startsWith('.opencode/agents/')), 'rolled-back writes are not in changes');
  assert.ok(first.changes.filter(c => c.path.startsWith('.claude/agents/')).length === 13);
  assert.deepEqual(agentFiles(root, 'opencode'), []);
  const files = Object.keys(manifestOf(root).files);
  assert.equal(files.filter(n => n.startsWith('.claude/agents/')).length, 13);
  assert.equal(files.filter(n => n.startsWith('.opencode/agents/')).length, 0);
  chmodSync(join(root, '.opencode/agents'), 0o755);
  const second = installed(root, ['claude', 'opencode']);
  assert.equal(second.specialists.opencode.installed.length, 13);
  assert.deepEqual(second.specialists.opencode.skipped, []);
});

test('F5 a symlink swapped in for the agents folder after install is not followed, and uninstall says so', t => {
  const root = fixture(t); installed(root, ['claude']);
  const outside = mkdtempSync(join(tmpdir(), 'dfwsc firm outside '));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const copy = readFileSync(join(root, '.claude/agents/dfwsc-check.md')); writeFileSync(join(outside, 'dfwsc-check.md'), copy);
  renameSync(join(root, '.claude/agents'), join(root, '.claude/agents-moved'));
  symlinkSync(outside, join(root, '.claude/agents'), process.platform === 'win32' ? 'junction' : 'dir');
  const preview = uninstallProject(root, { dryRun: true });
  assert.ok(preview.warnings.some(w => /Specialist agent files left in place/.test(w)), JSON.stringify(preview.warnings));
  const again = installed(root, ['claude']);
  assert.deepEqual(again.specialists.claude.installed, []);
  assert.deepEqual(readdirSync(outside), ['dfwsc-check.md']);
  assert.ok(copy.equals(readFileSync(join(outside, 'dfwsc-check.md'))));
  const gone = uninstallProject(root); assert.equal(gone.ok, true, gone.error);
  assert.deepEqual(readdirSync(outside), ['dfwsc-check.md'], 'nothing behind the link is deleted');
});

test('F5 purge keeps a user-created empty agents folder', t => {
  const base = mkdtempSync(join(tmpdir(), 'dfwsc-firm-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = join(base, 'project'); mkdirSync(join(root, '.claude/agents'), { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
  const init = dfwsc(root, ['init', '--hosts', 'claude', '--project', root]); assert.equal(init.status, 0, init.stdout + init.stderr);
  assert.equal(fresh(root, 'claude'), 13);
  const purge = dfwsc(root, ['uninstall', '--purge', '--project', root]); assert.equal(purge.status, 0, purge.stdout + purge.stderr);
  assert.equal(existsSync(join(root, '.claude/agents')), true, 'the folder the user made stays');
  assert.deepEqual(agentFiles(root, 'claude'), []);
});

test('P1 after a failed final manifest write, installed lists only agents the manifest on disk records', posix, t => {
  const root = fixture(t); installed(root, ['claude']);
  const value = manifestOf(root); for (const n of Object.keys(value.files)) if (n.startsWith('.claude/agents/')) delete value.files[n];
  writeFileSync(join(root, '.dfwsc/install-manifest.json'), `${JSON.stringify(value, null, 2)}\n`);
  rmSync(join(root, '.claude/agents/dfwsc-check.md'));
  chmodSync(join(root, '.dfwsc'), 0o555);
  let result; try { result = installProject(root, { hosts: ['claude'] }); } finally { chmodSync(join(root, '.dfwsc'), 0o755); }
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.specialists.claude.installed, []);
  assert.equal(result.specialists.claude.skipped.length, 13);
  assert.equal(Object.keys(manifestOf(root).files).filter(n => n.startsWith('.claude/agents/')).length, 0);
});

// ---- G1-G3 wording that makes the lead use the specialists ------------------------------------------------------------

function tableAgents(markdown) {
  const byStage = {};
  for (const line of markdown.split('\n')) {
    const cells = line.split('|').slice(1, -1).map(c => c.trim());
    if (cells.length < 3 || /\(prototype\)/.test(cells[0])) continue;
    const used = [...cells[cells.length - 1].matchAll(/`(dfwsc-[a-z-]+)`/g)].map(m => m[1]);
    for (const stage of cells[0].split(',').map(s => s.trim())) if (used.length) { byStage[stage] ||= new Set(); used.forEach(u => byStage[stage].add(u)); }
  }
  return byStage;
}

test('G1 the entry skill carries a one-line stage map that matches the routing table', () => {
  const entry = readFileSync(join(source, 'skills/dfwsc/SKILL.md'), 'utf8');
  const line = entry.split('\n').find(l => l.startsWith('Map ('));
  assert.ok(line, 'skills/dfwsc/SKILL.md has a "Map (" line');
  assert.ok(line.includes('`dfwsc-`'), 'the line says names are written without the dfwsc- prefix');
  const table = tableAgents(readFileSync(join(source, 'methods/dfwsc-firm/SKILL.md'), 'utf8'));
  const segments = line.slice(line.indexOf('): ') + 3).replace(/\.$/, '').split(';').map(s => s.trim());
  const seen = new Set();
  let buildNames = [];
  for (const segment of segments) {
    const [stages, agents] = segment.split(': ');
    for (const stage of stages.split('/')) {
      seen.add(stage);
      const names = agents.split(/[,|]|\bthen\b|\belse\b/).map(a => a.trim()).filter(Boolean).map(a => `dfwsc-${a}`);
      if (stage === 'build') buildNames = names;
      for (const name of names) {
        assert.ok(NAMES.includes(name), `${name} is a shipped agent`);
        assert.ok(table[stage]?.has(name), `${stage}: ${name} is in the routing table`);
      }
    }
  }
  for (const stage of ['scout', 'understand', 'impact', 'explore', 'design', 'challenge', 'build', 'verify', 'teach']) assert.ok(seen.has(stage), `${stage} is in the map`);
  for (const name of table.build) if (NAMES.includes(name) && accessOf(name) === 'edit') assert.ok(buildNames.includes(name), `the map's build entry names ${name}`);
});

test('G2 G3 the routing file says who runs commands and keeps specialists off the stage method files', () => {
  const text = readFileSync(join(source, 'methods/dfwsc-firm/SKILL.md'), 'utf8');
  assert.ok(/lead keeps[^.]*`investigate`[^.]*git[^.]*`dfwsc-check`[^.]*read(?:ing)? only/i.test(text), 'lead keeps CLI steps or gives a command to dfwsc-check; read agents are briefed for reading only');
  assert.ok(/does not point a specialist at a stage method file/.test(text), 'the brief does not point a specialist at a stage method file');
  assert.ok(text.includes('Where this host has `dfwsc-*` agents'), 'host-conditional wording stays');
});

// Review wording defects: the build method must not call its hand-off targets read-only, and the access text must say what a shell can still do.
test('W1 the build method does not call its hand-off targets read-only while the build row names edit agents', () => {
  const routing = readFileSync(join(source, 'methods/dfwsc-firm/SKILL.md'), 'utf8');
  const buildRow = routing.split('\n').find(l => l.startsWith('| build |'));
  assert.ok(buildRow && [...buildRow.matchAll(/dfwsc-([a-z-]+)/g)].some(m => ROLES[m[1]]?.access === 'edit'), 'build row names an edit agent');
  const build = readFileSync(join(source, 'methods/dfwsc-build/SKILL.md'), 'utf8');
  const line = build.split('\n').find(l => /read-only/i.test(l) && /worker/i.test(l));
  assert.ok(line, 'the worker sentence exists');
  assert.match(line, /parallel|host/i, 'read-only is tied to the parallel host workers');
  assert.doesNotMatch(line.replace(/Parallel workers? [^.]*read-only/i, ''), /Workers are bounded\/read-only/, 'no unqualified "Workers are read-only"');
});

test('W2 the routing file and the installation guide say a run agent shell can still write files', () => {
  for (const file of ['methods/dfwsc-firm/SKILL.md', 'docs/installation.md']) {
    const text = readFileSync(join(source, file), 'utf8').replace(/\s+/g, ' ');
    assert.match(text, /run agents?[^.]*(shell|command)[^.]*(still )?(write|change)[^.]*files|(shell|command)[^.]*(can )?still (write|change) files/i, `${file} says a shell can still write files`);
  }
});

test('W3 the routing file ties the verify sniffer pass to the fresh-context review, its record and a brief without author rationale', () => {
  const text = readFileSync(join(source, 'methods/dfwsc-firm/SKILL.md'), 'utf8').replace(/\s+/g, ' ');
  const tie = text.split(/(?<=\.) /).find(s => /fresh-context/i.test(s) && /antipattern-sniffer/.test(s) && /review-capture/.test(s));
  assert.ok(tie, 'one sentence names the fresh-context review, the sniffer and review-capture');
  assert.match(tie, /review-record/, 'the lead records it');
  assert.match(tie, /diff/i); assert.match(tie, /criteria/i); assert.match(tie, /principles/i);
  assert.match(tie, /not the author|without the author|omit[^.]*(rationale|reasoning)|no (author|implementation) (rationale|reasoning)/i, 'brief carries no author rationale');
  assert.match(tie, /where|when|if/i, 'conditional on the skill calling for a review');
  assert.ok(text.includes('../../skills/dfwsc/SKILL.md'), 'links the skill that owns the rule');
});
