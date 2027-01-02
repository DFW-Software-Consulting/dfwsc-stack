import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { doctorProject, installProject, uninstallProject } from '../scripts/install.mjs';
import { evaluate } from '../templates/.dfwsc/hooks/lib/core.mjs';
import { treeSnapshot } from '../templates/.dfwsc/hooks/lib/git-state.mjs';

const cli = fileURLToPath(new URL('../bin/dfwsc-stack.mjs', import.meta.url));
const headings = ['Goal', 'Acceptance criteria', 'Non-goals', 'Decisions', 'Evidence', 'Next safe action'];
const draftText = headings.map((heading) => `## ${heading}\n\nSample ${heading.toLowerCase()}.\n`).join('\n');

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function temporary(t) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'dfwsc-handoff-')));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
function commitAll(root) {
  git(root, 'add', '-A');
  git(root, '-c', 'user.name=DFWSC', '-c', 'user.email=dfwsc@example.invalid', 'commit', '-qm', 'fixture');
}
// A primary checkout on main, a linked worktree on "feature", and a draft outside both.
function fixture(t) {
  const base = temporary(t);
  const primary = join(base, 'primary');
  const linked = join(base, 'linked');
  mkdirSync(join(primary, '.dfwsc'), { recursive: true });
  writeFileSync(join(primary, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, verification: { commands: ['node -e ""'] }, safety: { requireLinkedWorktree: true } }));
  git(primary, 'init', '-q', '-b', 'main');
  commitAll(primary);
  git(primary, 'worktree', 'add', '-q', '-b', 'feature', linked);
  const draft = join(base, 'draft.md');
  writeFileSync(draft, draftText);
  return { base, primary, linked, draft, folder: join(primary, '.dfwsc/handoffs') };
}
function cliAt(cwd, args, env = process.env) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env });
  let json = null;
  try { json = JSON.parse(result.stdout); } catch { /* asserted by callers */ }
  return { ...result, json };
}
function save(target, draft, { kind = 'plan', name = 'sample', env } = {}) {
  return cliAt(target, ['handoff', 'save', '--kind', kind, '--name', name, '--from', draft, '--target', target], env);
}
function saved(target, draft, options) {
  const result = save(target, draft, options);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.json;
}
function refused(result, pattern) {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.json?.ok, false, result.stdout + result.stderr);
  assert.equal(result.json.command, 'handoff');
  assert.match(result.json.error, pattern);
}
function savedFiles(folder) {
  return existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.md')) : [];
}
// The IDs a save in the next few seconds would take, so collisions can be planted.
function upcomingIds(slug) {
  return Array.from({ length: 30 }, (_, second) => {
    const stamp = new Date(Date.now() + (second - 1) * 1000).toISOString();
    return `${stamp.slice(0, 10).replaceAll('-', '')}-${stamp.slice(11, 19).replaceAll(':', '')}-${slug}`;
  });
}

test('save from a linked worktree lands in the primary checkout and outlives the worktree', (t) => {
  const { base, primary, linked, draft, folder } = fixture(t);
  writeFileSync(join(linked, 'work.txt'), 'in progress\n');
  const result = saved(linked, draft, { kind: 'pause', name: 'keep-me' });
  assert.match(result.id, /^\d{8}-\d{6}-keep-me$/);
  assert.equal(result.path, join(folder, `${result.id}.md`));
  const content = readFileSync(result.path, 'utf8');
  assert.match(content, /^- Kind: pause$/m);
  assert.match(content, /^- Saved: \d{4}-\d\d-\d\dT/m);
  assert.ok(content.includes(`- Worktree: ${linked}\n`), content);
  assert.match(content, /^- Branch: feature$/m);
  assert.ok(content.includes(`- HEAD: ${git(linked, 'rev-parse', 'HEAD')}\n`), content);
  assert.match(content, /^- Working tree: dirty$/m);
  assert.ok(content.endsWith(draftText), content);
  assert.equal(readFileSync(join(folder, '.gitignore'), 'utf8'), '*\n');
  if (process.platform !== 'win32') {
    assert.equal(lstatSync(folder).mode & 0o777, 0o700);
    assert.equal(lstatSync(result.path).mode & 0o777, 0o600);
    assert.equal(lstatSync(join(folder, '.gitignore')).mode & 0o777, 0o600);
  }
  rmSync(join(linked, 'work.txt'));
  git(primary, 'worktree', 'remove', linked);
  const other = join(base, 'other');
  git(primary, 'worktree', 'add', '-q', '-b', 'other', other);
  const list = cliAt(other, ['handoff', 'list']);
  assert.equal(list.status, 0, list.stdout + list.stderr);
  assert.deepEqual(list.json.handoffs.map(({ id, kind, branch }) => ({ id, kind, branch })), [{ id: result.id, kind: 'pause', branch: 'feature' }]);
  const load = cliAt(other, ['handoff', 'load', '--name', result.id]);
  assert.equal(load.status, 0, load.stdout + load.stderr);
  assert.equal(load.json.content, content);
});

test('saving leaves git status empty, verification evidence valid and snapshots unchanged', (t) => {
  const { primary, linked, draft } = fixture(t);
  for (const command of ['verify', 'verify-worktree']) assert.equal(cliAt(primary, [command]).status, 0, command);
  const snapshot = treeSnapshot(primary);
  saved(linked, draft);
  assert.equal(git(primary, 'status', '--porcelain', '--untracked-files=all'), '');
  assert.equal(git(linked, 'status', '--porcelain', '--untracked-files=all'), '');
  assert.equal(treeSnapshot(primary), snapshot);
  const status = cliAt(primary, ['status']);
  assert.equal(status.json.records.publication.valid, true, status.stdout);
  assert.equal(status.json.records.worktree.valid, true, status.stdout);
  assert.doesNotMatch(status.stdout, /handoffs/);
});

test('a clean tree is recorded as clean and the paste line alone is enough to load', (t) => {
  const { primary, draft } = fixture(t);
  const result = saved(primary, draft);
  assert.equal(result.pasteLine, `Use dfwsc-resume to load handoff ${result.id} (dfwsc-stack handoff load --name ${result.id}).`);
  assert.match(readFileSync(result.path, 'utf8'), /^- Working tree: clean$/m);
  const args = /\(dfwsc-stack (handoff load --name [^)]+)\)\.$/.exec(result.pasteLine)[1].split(' ');
  const load = cliAt(primary, args);
  assert.equal(load.status, 0, load.stdout + load.stderr);
  assert.equal(load.json.id, result.id);
});

test('caller Git repository variables do not redirect a save', (t) => {
  const one = fixture(t);
  const two = fixture(t);
  const result = saved(one.primary, one.draft, { env: { ...process.env, GIT_DIR: join(two.primary, '.git'), GIT_WORK_TREE: two.primary } });
  assert.equal(result.path, join(one.folder, `${result.id}.md`));
  assert.equal(existsSync(two.folder), false);
});

test('bad drafts and names are refused without writing', (t) => {
  const { base, primary, draft, folder } = fixture(t);
  for (const heading of headings) {
    writeFileSync(draft, draftText.replace(`## ${heading}\n`, `${heading}\n`));
    refused(save(primary, draft), new RegExp(`missing headings?: ${heading}`));
  }
  const secret = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
  writeFileSync(draft, `${draftText}\n${secret}\n`);
  const leaked = save(primary, draft);
  refused(leaked, /GitHub token/);
  assert.equal(`${leaked.stdout}${leaked.stderr}`.includes(secret), false);
  writeFileSync(draft, draftText + 'x'.repeat(64 * 1024));
  refused(save(primary, draft), /64 KiB/);
  writeFileSync(draft, draftText);
  for (const name of ['Upper', 'a b', '../escape', 'a/b', 'a'.repeat(61)]) refused(save(primary, draft, { name }), /--name must/);
  refused(save(primary, draft, { kind: 'note' }), /--kind must be plan or pause/);
  refused(save(primary, join(base, 'absent.md')), /draft/i);
  refused(save(primary, base), /regular file/);
  symlinkSync(draft, join(base, 'draft-link.md'));
  refused(save(primary, join(base, 'draft-link.md')), /symlink/i);
  refused(cliAt(primary, ['handoff', 'save', '--kind', 'plan', '--name', 'sample']), /--from/);
  assert.deepEqual(savedFiles(folder), []);
});

// A preload that writes half of a handoff and then fails (or kills the process), as a full disk or a crash would.
function interruptedWrite(base, how) {
  const path = join(base, `interrupt-${how}.mjs`);
  writeFileSync(path, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const original = fs.writeFileSync;
fs.writeFileSync = (file, data, options) => {
  if (!String(data).startsWith('# Handoff ')) return original(file, data, options);
  original(file, String(data).slice(0, 20), options);
  ${how === 'kill' ? 'process.exit(1);' : "throw new Error('disk full');"}
};
syncBuiltinESMExports();
`);
  return { ...process.env, NODE_OPTIONS: `--import ${pathToFileURL(path).href}` };
}

test('an interrupted write never leaves a handoff that lists, loads or shows in git status', (t) => {
  const { base, primary, draft, folder } = fixture(t);
  refused(save(primary, draft, { env: interruptedWrite(base, 'throw') }), /disk full/);
  assert.deepEqual(readdirSync(folder), ['.gitignore']);
  assert.equal(save(primary, draft, { env: interruptedWrite(base, 'kill') }).status, 1);
  assert.deepEqual(savedFiles(folder), []);
  assert.deepEqual(cliAt(primary, ['handoff', 'list']).json.handoffs, []);
  assert.equal(git(primary, 'status', '--porcelain', '--untracked-files=all'), '');
  const result = saved(primary, draft);
  assert.deepEqual(cliAt(primary, ['handoff', 'list']).json.handoffs.map(({ id }) => id), [result.id]);
});

test('an empty ignore file left by an interrupted first save is recovered', (t) => {
  const { primary, draft, folder } = fixture(t);
  mkdirSync(folder);
  writeFileSync(join(folder, '.gitignore'), '');
  saved(primary, draft);
  assert.equal(readFileSync(join(folder, '.gitignore'), 'utf8'), '*\n');
  assert.equal(git(primary, 'status', '--porcelain', '--untracked-files=all'), '');
});

test('URLs carrying a password are refused without echo, other URLs still save', (t) => {
  const { primary, draft, folder } = fixture(t);
  const password = ['s3cr3t', 'Passw0rd'].join('-');
  const host = 'db.example.invalid';
  for (const line of [
    `DATABASE_URL=${['postgres://app', `${password}@${host}/app`].join(':')}`,
    `See <${['https://deploy', `${password}@${host}`].join(':')}>.`,
    ['redis://', `${password}@${host}`].join(':'),
  ]) {
    writeFileSync(draft, `${draftText}\n${line}\n`);
    const result = save(primary, draft);
    refused(result, /password in a URL/);
    assert.equal(`${result.stdout}${result.stderr}`.includes(password), false);
  }
  assert.deepEqual(savedFiles(folder), []);
  writeFileSync(draft, `${draftText}\nhttps://github.com/x/y ssh://git@host/x http://localhost:3000/a@b mailto:dev@example.invalid\n`);
  saved(primary, draft);
});

test('a heading without text is refused by name; None and subsections count as text', (t) => {
  const { primary, draft, folder } = fixture(t);
  for (const heading of headings) {
    writeFileSync(draft, draftText.replace(`Sample ${heading.toLowerCase()}.\n`, '  \n'));
    refused(save(primary, draft), new RegExp(`empty sections?: ${heading}\\.`));
  }
  assert.deepEqual(savedFiles(folder), []);
  writeFileSync(draft, draftText.replace('Sample non-goals.', 'None').replace('Sample evidence.', '### Tests\n\nPassed.').replaceAll('\n', '\r\n'));
  saved(primary, draft);
});

test('load takes an ID, never a path', (t) => {
  const { primary, draft } = fixture(t);
  const result = saved(primary, draft);
  for (const name of [result.path, `../handoffs/${result.id}`, `${result.id}.md`, 'sample']) {
    refused(cliAt(primary, ['handoff', 'load', '--name', name]), /handoff ID/);
  }
  refused(cliAt(primary, ['handoff', 'load', '--name', '20000101-000000-absent']), /No handoff/);
  refused(cliAt(primary, ['handoff', 'bogus']), /save, list, or load/);
  refused(cliAt(primary, ['handoff', 'list', '--name', result.id]), /Unknown argument/);
});

test('an existing handoff is never overwritten, including a symlink in its place', (t) => {
  const { base, primary, draft, folder } = fixture(t);
  saved(primary, draft, { name: 'first' });
  const outside = join(base, 'outside.txt');
  writeFileSync(outside, 'untouched\n');
  for (const id of upcomingIds('taken')) writeFileSync(join(folder, `${id}.md`), 'original\n', { flag: 'wx' });
  refused(save(primary, draft, { name: 'taken' }), /already exists/);
  for (const name of savedFiles(folder).filter((file) => file.endsWith('-taken.md'))) assert.equal(readFileSync(join(folder, name), 'utf8'), 'original\n');
  const ids = upcomingIds('linked');
  for (const id of ids) symlinkSync(outside, join(folder, `${id}.md`));
  refused(save(primary, draft, { name: 'linked' }), /symlink/i);
  refused(cliAt(primary, ['handoff', 'load', '--name', ids[0]]), /symlink/i);
  assert.equal(readFileSync(outside, 'utf8'), 'untouched\n');
});

test('symlinked folders and ignore files are refused', (t) => {
  for (const part of ['.dfwsc', 'handoffs', '.gitignore']) {
    const { base, primary, draft, folder } = fixture(t);
    const elsewhere = join(base, 'elsewhere');
    mkdirSync(elsewhere);
    if (part === '.dfwsc') {
      rmSync(join(primary, '.dfwsc'), { recursive: true });
      symlinkSync(elsewhere, join(primary, '.dfwsc'), 'dir');
    } else if (part === 'handoffs') symlinkSync(elsewhere, folder, 'dir');
    else {
      mkdirSync(folder);
      writeFileSync(join(elsewhere, 'ignore'), '*\n');
      symlinkSync(join(elsewhere, 'ignore'), join(folder, '.gitignore'));
    }
    refused(save(primary, draft), /symlink/i);
    assert.deepEqual(readdirSync(elsewhere).filter((name) => name !== 'ignore'), [], part);
    assert.deepEqual(savedFiles(folder), [], part);
    if (part !== '.gitignore') refused(cliAt(primary, ['handoff', 'list']), /symlink/i);
  }
});

test('an ignore file with other content is refused and left alone', (t) => {
  const { primary, draft, folder } = fixture(t);
  mkdirSync(folder);
  writeFileSync(join(folder, '.gitignore'), '*.log\n');
  refused(save(primary, draft), /\.gitignore/);
  assert.equal(readFileSync(join(folder, '.gitignore'), 'utf8'), '*.log\n');
  assert.deepEqual(savedFiles(folder), []);
});

test('non-Git folders, bare repositories and unverifiable layouts are refused', (t) => {
  const { base, primary, draft } = fixture(t);
  const plain = join(base, 'plain');
  mkdirSync(plain);
  refused(save(plain, draft), /Git/);
  assert.deepEqual(readdirSync(plain), []);
  const bare = join(base, 'bare.git');
  git(base, 'clone', '-q', '--bare', primary, bare);
  refused(save(bare, draft), /bare|Git/i);
  const fromBare = join(base, 'from-bare');
  git(bare, 'worktree', 'add', '-q', '-b', 'topic', fromBare);
  refused(save(fromBare, draft), /primary checkout/);
  assert.equal(existsSync(join(bare, '.dfwsc')), false);
  assert.equal(existsSync(join(fromBare, '.dfwsc/handoffs')), false);
});

test('the worktree gate still denies edit tools in the primary handoff folder', (t) => {
  const { primary, linked, folder } = fixture(t);
  const config = { content: '{}', value: { safety: { requireLinkedWorktree: true } } };
  for (const directory of [primary, linked]) {
    const event = { kind: 'tool', tool: 'edit', input: { path: join(folder, 'note.md') }, cwd: directory, directory };
    assert.equal(evaluate(event, { config }).decision, 'deny');
  }
  const command = 'dfwsc-stack handoff save --kind plan --name sample --from /tmp/draft.md';
  assert.equal(evaluate({ kind: 'shell', tool: 'shell', input: { command }, cwd: primary, directory: primary }, { config }).decision, 'allow');
});

test('init, update, doctor and uninstall leave a saved handoff in place and do not report it', (t) => {
  const base = temporary(t);
  const root = join(base, 'project');
  mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'README.md'), 'fixture\n');
  commitAll(root);
  const draft = join(base, 'draft.md');
  writeFileSync(draft, draftText);
  const result = saved(root, draft);
  const content = readFileSync(result.path, 'utf8');
  const reports = [
    ['init', () => installProject(root)],
    ['update', () => installProject(root)],
    ['doctor', () => doctorProject(root)],
    ['uninstall', () => uninstallProject(root)],
  ];
  for (const [name, run] of reports) {
    const report = run();
    // A fresh project has no verification commands, so that is the one check doctor may fail.
    if (name === 'doctor') assert.deepEqual(report.checks.filter((check) => !check.ok).map((check) => check.name), ['verification config']);
    else assert.equal(report.ok, true, `${name}: ${JSON.stringify(report)}`);
    assert.equal(JSON.stringify(report).includes('.dfwsc/handoffs'), false, name);
    assert.equal(JSON.stringify(report).includes(result.id), false, name);
    assert.equal(readFileSync(result.path, 'utf8'), content, name);
  }
});

test('resume skill saves only on request, names the draft headings and rechecks on load', () => {
  const text = readFileSync(new URL('../templates/.opencode/skills/dfwsc-resume/SKILL.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  assert.match(text, /Hand off a plan/);
  assert.match(text, /Pause this work/);
  assert.match(text, /only when the user asks/);
  assert.match(text, /one complete prompt for a new session/);
  for (const heading of headings) assert.ok(text.includes(`\`## ${heading}\``), heading);
  assert.match(text, /dfwsc-stack handoff save --kind plan\|pause --name [^ ]+ --from [^ ]+/);
  assert.match(text, /handoff load --name/);
  assert.match(text, /pasteLine/);
  assert.match(text, /capabilit(y|ies)[^.]*missing, say so/i);
  assert.match(text, /Compare repository, HEAD, branch, working tree/);
  assert.match(text, /Never put credentials or client data/);
  assert.match(text, /handoff load --name ID` and then follow Resume/);
  assert.match(text, /`## Evidence`[^.]*open threads[^.]*status/);
  assert.match(text, /`## Next safe action`[^.]*authorization still in force/);
  assert.match(text, /readable only by you/);
  assert.match(text, /remove the draft, also when the save is refused/);
});

test('pause stops only work this session started and records the rest', () => {
  const raw = readFileSync(new URL('../templates/.opencode/skills/dfwsc-resume/SKILL.md', import.meta.url), 'utf8');
  const section = (title) => {
    const found = raw.split(/^## /m).find((part) => part.startsWith(`${title}\n`)) ?? '';
    return found.replace(/\s+/g, ' ');
  };
  const rule = section('Stop this session\'s work before pausing');
  for (const sentence of [
    'This section applies to `--kind pause` only; a plan handoff (`--kind plan`) stops nothing and skips it.',
    'list the subagents and background tasks this session started and still holds a handle for (task or agent id, process id).',
    'Stop those, using the host\'s own stop for that handle.',
    'Never stop anything by name or pattern.',
    'Never touch processes, servers, containers or sessions this session did not start, and leave alone a user-started one or one you cannot prove this session started.',
    'Follow it after step 1 above confirms the command and before writing the draft.',
    'Before stopping something that is mid-write to shared data (a migration, deploy or push), ask the user; until they answer, leave it running.',
    'When you cannot tell whether something is mid-write to shared data, treat it as mid-write and ask.',
    'Record each one under `## Evidence`: what it was doing, and whether it is stopped, finished or still running (and why).',
    'For any in-flight command, add its last known output and how to check it.',
    'Keep that output short, without credentials or client data, and indented so that none of it reads as a heading.',
    'A stop that fails is recorded as still running.',
    'Stopping a worker may leave commands it started running; record each such command as still running, or as unknown, unless you have seen it end.',
    'If the host cannot list or stop this work, say so and record what is known.',
  ]) assert.ok(rule.includes(sentence), sentence);
  const handoff = section('Hand off a plan, or pause this work');
  assert.ok(handoff.includes('Nothing is stopped for a plan handoff.'));
  assert.ok(handoff.includes('Before saving a pause, follow "Stop this session\'s work before pausing".'));
  assert.ok(section('Resume').includes('Before starting new work, check every item the handoff lists as still running or unknown.'));
});
