import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { installProject, uninstallProject, verifyProject } from '../scripts/install.mjs';
import { validateConfig } from '../templates/.dfwsc/hooks/lib/validate-config.mjs';

function fixture(config = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dfwsc-omp-'));
  mkdirSync(join(root, '.dfwsc'), { recursive: true });
  writeFileSync(join(root, '.dfwsc/config.json'), JSON.stringify({ schemaVersion: 1, ...config }));
  writeFileSync(join(root, 'small.txt'), 'ok\n');
  installProject(root);
  return root;
}

const ctx = (root) => ({ cwd: root });

// The extension expands `~` through os.homedir(), which honours $HOME. A literal (unexpanded) `~/..` reading
// resolves against the cwd, so `~/` forms built relative to the real home depend on how deep that home is
// compared with the fixture; pin HOME next to the fixture so the layout is the same on every machine.
function pinHome(dir) {
  const previous = process.env.HOME;
  process.env.HOME = dir;
  return () => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
  };
}


async function loadHandlers(root) {
  const handlers = new Map();
  const extension = await import(`${join(root, '.omp/extensions/dfwsc-safety.js')}?test=${Date.now()}-${Math.random()}`);
  await extension.default({
    on: (name, handler) => {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
  });
  return (name) => handlers.get(name) ?? [];
}

async function harness(root) {
  const handlers = await loadHandlers(root);
  const list = handlers('tool_call');
  assert.ok(list.length, 'tool_call handler is registered');
  return list[0];
}

function commitFixture(root) {
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: root });
}

const verificationCommand = { id: 'unit', executable: process.execPath, args: ['-e', ''], timeoutMs: 5000 };

test('OMP extension loads as a factory and resolves project config for tool events', async () => {
  const root = fixture({ safety: { readLimits: { enabled: true, maxBytes: 100 } } });
  try {
    const onToolCall = await harness(root);
    assert.equal(await onToolCall({ toolName: 'read', input: { path: 'small.txt' } }, ctx(root)), undefined);
    assert.equal(JSON.parse(readFileSync(join(root, '.dfwsc/config.json'))).safety.readLimits.enabled, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP extension blocks guarded git commands and bounded-read violations', async () => {
  const root = fixture({ safety: { readLimits: { enabled: true, maxBytes: 2, maxLines: 1 } } });
  try {
    const onToolCall = await harness(root);
    const git = await onToolCall({ toolName: 'bash', input: { command: 'git push' } }, ctx(root));
    assert.match(git.reason, /dfwsc-safety/);
    const read = await onToolCall({ toolName: 'read', input: { path: 'small.txt' } }, ctx(root));
    assert.match(read.reason, /bounded-read-required/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP normalizes edit input and apply_patch targets for the worktree gate', async () => {
  const root = fixture({ safety: { requireLinkedWorktree: true } });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: root });
  try {
    const onToolCall = await harness(root);
    const text = '*** Update File: small.txt\n@@\n-ok\n+changed\n';
    const edit = await onToolCall({ toolName: 'edit', input: { input: text } }, ctx(root));
    assert.match(edit.reason, /worktree/);
    const patch = await onToolCall({ toolName: 'apply_patch', input: { patchText: text } }, ctx(root));
    assert.match(patch.reason, /worktree/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP normalizes task arrays and preserves session bypass semantics', async () => {
  const root = fixture({ safety: { subagents: { requireModel: true, requireAcceptanceCriteria: true } } });
  try {
    const onToolCall = await harness(root);
    assert.equal(await onToolCall({ toolName: 'task', input: { tasks: [{ task: 'Implement this. Done when: tests pass.', model: 'x' }] } }, ctx(root)), undefined);
    for (const input of [
      { sessionID: 'resume-1', tasks: [{ task: 'continue', model: '' }] },
      { tasks: [{ sessionID: 'resume-1', task: 'continue', model: 'x' }] },
      { tasks: [{ task: 'continue', prompt: 'Done when: ok.', model: 'x' }] },
    ]) assert.match((await onToolCall({ toolName: 'task', input }, ctx(root))).reason, /dfwsc-safety/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP blocks explicit bypass tools but allows ordinary reads', async () => {
  const root = fixture();
  try {
    const onToolCall = await harness(root);
    for (const [toolName, input] of [['github', { op: 'issue_create' }], ['github', { op: 'pr_merge' }], ['gitlab', { op: 'pipeline_retry' }], ['gitlab', { op: 'mystery_verb' }], ['lsp', { action: 'rename' }], ['lsp', { action: 'rename_file' }], ['lsp', { action: 'code_actions' }], ['lsp', { action: 'apply_edit' }], ['lsp', { action: 'execute_command' }]]) {
      assert.match((await onToolCall({ toolName, input }, ctx(root))).reason, /bypass tool/);
    }
    for (const toolName of ['eval', 'debug', 'ssh', 'ast_edit', 'github.create_issue', 'gitlab.write', 'mcp__github__create_issue', 'mcp__gitlab__merge_merge_request', 'github']) {
      assert.match((await onToolCall({ toolName, input: toolName === 'github' ? { operation: 'create_issue', note: 'read' } : {} }, ctx(root))).reason, /bypass tool/);
    }
    assert.equal(await onToolCall({ toolName: 'read', input: { path: 'small.txt' } }, ctx(root)), undefined);
    for (const [toolName, input] of [['github', { op: 'repo_view' }], ['github', { op: 'file_read' }], ['github', { op: 'run_watch' }], ['github', { op: 'issue_view' }], ['github', { op: 'search_issues' }], ['gitlab', { op: 'mr_discussions' }], ['gitlab', { op: 'pipeline_status' }], ['gitlab', { op: 'job_log' }], ['gitlab', { op: 'search_code' }], ['lsp', { action: 'hover' }], ['lsp', { action: 'references' }], ['mcp__github__get_issue', {}], ['mcp__gitlab__list_merge_requests', { body: 'x' }]]) {
      assert.equal(await onToolCall({ toolName, input }, ctx(root)), undefined);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP real handler shape: cwd only from ctx, gates enforced, flat task payloads', async () => {
  const root = fixture({ safety: { readLimits: { enabled: true, maxBytes: 2, maxLines: 1 }, subagents: { requireModel: true, requireAcceptanceCriteria: true } } });
  try {
    const onToolCall = await harness(root);
    const event = { toolName: 'read', input: { path: 'small.txt' } };
    assert.match((await onToolCall(event, ctx(root))).reason, /bounded-read-required/);
    // no usable ctx.cwd: mutating calls fail closed
    assert.match((await onToolCall({ toolName: 'bash', input: { command: 'git push' }, cwd: root }, {})).reason, /ctx\.cwd/);
    assert.match((await onToolCall({ toolName: 'bash', input: { command: 'git push' } }, ctx(root))).reason, /dfwsc-safety/);
    assert.equal(await onToolCall({ toolName: 'task', input: { task: 'Implement this. Done when: tests pass.', model: 'x' } }, ctx(root)), undefined);
    assert.match((await onToolCall({ toolName: 'task', input: { task: 'Implement this.', model: 'x' } }, ctx(root))).reason, /dfwsc-safety/);
    assert.match((await onToolCall({ toolName: 'task', input: { task: 'Implement this. Done when: ok.' } }, ctx(root))).reason, /dfwsc-safety/);
    assert.match((await onToolCall({ toolName: 'task', input: { sessionID: 'r1', task: 'continue' } }, ctx(root))).reason, /dfwsc-safety/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP sloppy and hashline edit targets are gated through the worktree check', async () => {
  const root = fixture({ safety: { requireLinkedWorktree: true } });
  const linked = join(root, 'worktrees', 'feature');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: root });
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'feature', linked], { cwd: root });
  try {
    const onToolCall = await harness(root);
    const sloppy = (path) => `@@:open ${path}\n@@:find\nok\n@@:rep\nchanged\n`;
    const hashline = (path) => `[${path}#AB12]\n1#XY:changed\n`;
    for (const toolName of ['edit', 'write', 'apply_patch']) {
      for (const make of [sloppy, hashline]) {
        const denied = await onToolCall({ toolName, input: { input: make(join(root, 'small.txt')) } }, ctx(linked));
        assert.match(denied.reason, /worktree/, `${toolName} ${make.name} primary target`);
      }
    }
    for (const make of [sloppy, hashline]) {
      assert.equal(await onToolCall({ toolName: 'edit', input: { input: make('small.txt') } }, ctx(linked)), undefined);
      assert.equal(await onToolCall({ toolName: 'edit', input: { input: make(join(linked, 'small.txt')) } }, ctx(linked)), undefined);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP lsp allows only read actions; real mutators and passthroughs are blocked', async () => {
  const root = fixture();
  try {
    const onToolCall = await harness(root);
    for (const input of [{ action: 'rename_file' }, { action: 'request' }, { action: 'reload' }, { action: 'rename' }, { action: 'code_actions' }, {}, { operation: 'hover', action: 'rename_file' }, { action: 'hover', operation: 'rename_file' }]) {
      if (input.action === 'hover') { assert.equal(await onToolCall({ toolName: 'lsp', input }, ctx(root)), undefined); continue; }
      assert.match((await onToolCall({ toolName: 'lsp', input }, ctx(root))).reason, /bypass tool/, JSON.stringify(input));
    }
    for (const action of ['diagnostics', 'definition', 'type_definition', 'implementation', 'references', 'hover', 'symbols', 'status']) {
      assert.equal(await onToolCall({ toolName: 'lsp', input: { action } }, ctx(root)), undefined, action);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP github/gitlab trust op, not secondary operation fields', async () => {
  const root = fixture();
  try {
    const onToolCall = await harness(root);
    for (const [toolName, input] of [['github', { op: 'pr_create', operation: 'search_code' }], ['gitlab', { op: 'mr_merge', action: 'job_log', method: 'get' }], ['github', { operation: 'search_code' }]]) {
      assert.match((await onToolCall({ toolName, input }, ctx(root))).reason, /bypass tool/, JSON.stringify(input));
    }
    assert.equal(await onToolCall({ toolName: 'github', input: { op: 'search_code', operation: 'pr_create' } }, ctx(root)), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP MV, quoted open, and magic-mode path headers are gated', async () => {
  const root = fixture({ safety: { requireLinkedWorktree: true } });
  const linked = join(root, 'worktrees', 'feature');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: root });
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'feature', linked], { cwd: root });
  try {
    const onToolCall = await harness(root);
    const forms = {
      mv: (p) => `[small.txt#AB12]\nMV ${p}\n`,
      quoted: (p) => `@@:open "${p}"\n@@:find\nok\n@@:rep\nchanged\n`,
      magic: (p) => `# ${p}\nchanged\n`,
    };
    for (const [name, make] of Object.entries(forms)) {
      for (const toolName of ['edit', 'write']) {
        const denied = await onToolCall({ toolName, input: { input: make(join(root, 'small.txt')) } }, ctx(linked));
        assert.match(denied.reason, /worktree/, `${toolName} ${name} primary target`);
      }
      assert.equal(await onToolCall({ toolName: 'edit', input: { input: make('small.txt') } }, ctx(linked)), undefined, `${name} relative`);
      assert.equal(await onToolCall({ toolName: 'edit', input: { input: make(join(linked, 'small.txt')) } }, ctx(linked)), undefined, `${name} linked`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP wrapped [path#TAG] fields and edit rename targets cannot bypass the worktree gate', async () => {
  const root = fixture({ safety: { requireLinkedWorktree: true } });
  const linked = join(root, 'worktrees', 'feature');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: root });
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'feature', linked], { cwd: root });
  try {
    const onToolCall = await harness(root);
    const primary = join(root, 'small.txt');
    const wrap = (p) => `[${p}#AB12]`;
    for (const toolName of ['write', 'edit']) {
      for (const field of ['path', 'filePath', 'file', 'filename']) {
        const denied = await onToolCall({ toolName, input: { [field]: wrap(primary) } }, ctx(linked));
        assert.match(denied?.reason ?? '', /worktree/, `${toolName} wrapped ${field}`);
        assert.equal(await onToolCall({ toolName, input: { [field]: wrap(join(linked, 'small.txt')) } }, ctx(linked)), undefined, `${toolName} wrapped ${field} linked`);
        assert.equal(await onToolCall({ toolName, input: { [field]: wrap('small.txt') } }, ctx(linked)), undefined, `${toolName} wrapped ${field} relative`);
      }
    }
    for (const key of ['path', 'rename']) {
      for (const target of [primary, wrap(primary)]) {
        const edits = [{ path: join(linked, 'small.txt'), [key]: target }];
        const denied = await onToolCall({ toolName: 'edit', input: { edits } }, ctx(linked));
        assert.match(denied?.reason ?? '', /worktree/, `edits[].${key} ${target}`);
      }
      const edits = [{ path: wrap('small.txt'), [key]: wrap(join(linked, 'small.txt')) }];
      assert.equal(await onToolCall({ toolName: 'edit', input: { edits } }, ctx(linked)), undefined, `edits[].${key} linked`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP ~/ and file:// targets resolve before the worktree gate', async () => {
  const root = fixture({ safety: { requireLinkedWorktree: true } });
  const linked = join(root, 'worktrees', 'feature');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: root });
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'feature', linked], { cwd: root });
  const restoreHome = pinHome(dirname(root));
  try {
    const onToolCall = await harness(root);
    const forms = (file) => ({
      tilde: `~/${relative(homedir(), file)}`,
      url: pathToFileURL(file).href,
    });
    const primary = forms(join(root, 'small.txt'));
    const inside = forms(join(linked, 'small.txt'));
    const modes = {
      sloppy: (p) => `@@:open ${p}\n@@:find\nok\n@@:rep\nno\n`,
      indentedSloppy: (p) => `  \t@@:open ${p}\n`,
      hashline: (p) => `[${p}#AB12]\n1ab|x\n`,
      indentedHashline: (p) => ` \t[${p}#AB12]\n`,
      move: (p) => `[small.txt#AB12]\n MV ${p}\n`,
      magic: (p) => `# ${p}\nbody\n`,
      indentedMagic: (p) => `\t# ${p}\nbody\n`,
      patch: (p) => `*** Begin Patch\n*** Update File: ${p}\n*** End Patch\n`,
    };
    for (const kind of ['tilde', 'url']) {
      for (const toolName of ['write', 'edit']) {
        for (const field of ['path', 'filePath', 'file', 'filename']) {
          const denied = await onToolCall({ toolName, input: { [field]: primary[kind] } }, ctx(linked));
          assert.match(denied?.reason ?? '', /worktree/, `${toolName} ${field} ${kind}`);
          assert.match((await onToolCall({ toolName, input: { [field]: `[${primary[kind]}#AB12]` } }, ctx(linked)))?.reason ?? '', /worktree/, `${toolName} wrapped ${field} ${kind}`);
          assert.equal(await onToolCall({ toolName, input: { [field]: inside[kind] } }, ctx(linked)), undefined, `${toolName} ${field} ${kind} linked`);
        }
      }
      for (const key of ['path', 'rename']) {
        const edits = [{ path: join(linked, 'small.txt'), [key]: primary[kind] }];
        assert.match((await onToolCall({ toolName: 'edit', input: { edits } }, ctx(linked)))?.reason ?? '', /worktree/, `edits[].${key} ${kind}`);
        const ok = [{ path: join(linked, 'small.txt'), [key]: inside[kind] }];
        assert.equal(await onToolCall({ toolName: 'edit', input: { edits: ok } }, ctx(linked)), undefined, `edits[].${key} ${kind} linked`);
      }
      for (const [mode, make] of Object.entries(modes)) {
        const toolName = mode === 'patch' ? 'apply_patch' : 'edit';
        const input = mode === 'patch' ? { patchText: make(primary[kind]) } : { input: make(primary[kind]) };
        assert.match((await onToolCall({ toolName, input }, ctx(linked)))?.reason ?? '', /worktree/, `${mode} ${kind} primary`);
        const okInput = mode === 'patch' ? { patchText: make(inside[kind]) } : { input: make(inside[kind]) };
        assert.equal(await onToolCall({ toolName, input: okInput }, ctx(linked)), undefined, `${mode} ${kind} linked`);
      }
    }
    for (const bad of ['file://remote.example/etc/x', 'file:///tmp/a%2Fb']) {
      for (const toolName of ['write', 'edit']) {
        const denied = await onToolCall({ toolName, input: { path: bad } }, ctx(linked));
        assert.match(denied?.reason ?? '', /unsupported path target/, `${toolName} ${bad}`);
      }
      const viaEdits = await onToolCall({ toolName: 'edit', input: { edits: [{ path: 'small.txt', rename: bad }] } }, ctx(linked));
      assert.match(viaEdits?.reason ?? '', /unsupported path target/, `edits rename ${bad}`);
      const viaHeader = await onToolCall({ toolName: 'edit', input: { input: `@@:open ${bad}\n` } }, ctx(linked));
      assert.match(viaHeader?.reason ?? '', /unsupported path target/, `header ${bad}`);
    }
  } finally { restoreHome(); rmSync(root, { recursive: true, force: true }); }
});

function linkedFixture() {
  const root = fixture({ safety: { requireLinkedWorktree: true } });
  const linked = join(root, 'worktrees', 'feature');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: root });
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'feature', linked], { cwd: root });
  return { root, linked };
}

test('OMP-normalized prefixes and JSON-quoted headers cannot bypass the worktree gate', async () => {
  const { root, linked } = linkedFixture();
  const restoreHome = pinHome(dirname(root));
  try {
    const onToolCall = await harness(root);
    const fromHome = (file) => relative(homedir(), file);
    const fromLinked = (file) => relative(linked, file);
    const json = (text) => `"${text}"`;
    const slash = (text, to) => text.replaceAll('/', to);
    // [form name, build(file)] -- usable in every field, edits array and header.
    const plain = {
      'at-abs': (f) => `@${f}`,
      'colon-abs': (f) => `:${f}`,
      'at-tilde': (f) => `@~/${fromHome(f)}`,
      'colon-tilde': (f) => `:~/${fromHome(f)}`,
      'colon-relative': (f) => `:./${fromLinked(f)}`,
      'tilde-name': (f) => `~${fromHome(f)}`,
      'tilde-backslash': (f) => `~\\${fromHome(f)}`,
      'wrapped-at-abs': (f) => `[@${f}#AB12]`,
    };
    // Header paths that OMP decodes as JSON strings.
    const quoted = {
      'json-u002f': (f) => json(`\\u002f${f.slice(1)}`),
      'json-escaped-slash': (f) => json(slash(f, '\\/')),
      'json-u007e-tilde': (f) => json(`\\u007e/${fromHome(f)}`),
      'json-at-abs': (f) => json(`@${f}`),
    };
    const primary = join(root, 'small.txt');
    const inside = join(linked, 'small.txt');
    const headers = {
      sloppy: (p) => `@@:open ${p}\n@@:find\nok\n@@:rep\nno\n`,
      move: (p) => `[small.txt#AB12]\nMV ${p}\n`,
      magic: (p) => `# ${p}\nbody\n`,
    };
    const patches = {
      indentedPatch: (p) => `  *** Begin Patch\n  *** Update File: ${p}\n  *** End Patch\n`,
      indentedFirstHeader: (p) => `*** Begin Patch\n\t*** Add File: ${p}\n+x\n*** End Patch\n`,
      editFile: (p) => `*** Begin Patch\n*** Edit File: ${p}\n*** End Patch\n`,
      moveTo: (p) => `*** Begin Patch\n*** Update File: small.txt\n*** Move to: ${p}\n*** End Patch\n`,
    };
    const deny = async (toolName, input, label) => assert.match((await onToolCall({ toolName, input }, ctx(linked)))?.reason ?? '', /worktree/, `${label} should be denied`);
    const allow = async (toolName, input, label) => assert.equal(await onToolCall({ toolName, input }, ctx(linked)), undefined, `${label} should be allowed`);
    for (const [name, build] of Object.entries({ ...plain, ...quoted })) {
      const header = name.startsWith('json-');
      if (!header) {
        for (const toolName of ['write', 'edit']) {
          for (const field of ['path', 'filePath', 'file', 'filename']) {
            await deny(toolName, { [field]: build(primary) }, `${toolName}.${field} ${name}`);
            await allow(toolName, { [field]: build(inside) }, `${toolName}.${field} ${name} linked`);
          }
        }
        for (const key of ['path', 'rename']) {
          await deny('edit', { edits: [{ path: inside, [key]: build(primary) }] }, `edits[].${key} ${name}`);
          await allow('edit', { edits: [{ path: inside, [key]: build(inside) }] }, `edits[].${key} ${name} linked`);
        }
      }
      const texts = header || name.startsWith('wrapped') ? headers : { ...headers, hashline: (p) => `[${p}#AB12]\n1ab|x\n` };
      for (const [mode, make] of Object.entries(texts)) {
        await deny('edit', { input: make(build(primary)) }, `${mode} ${name}`);
        await allow('edit', { input: make(build(inside)) }, `${mode} ${name} linked`);
      }
      if (!header) {
        for (const [mode, make] of Object.entries(patches)) {
          await deny('apply_patch', { patchText: make(build(primary)) }, `${mode} ${name}`);
          await allow('apply_patch', { patchText: make(build(inside)) }, `${mode} ${name} linked`);
        }
      }
    }
    // Patch headers accept the same JSON/prefix forms as edit headers only through the shared canonicalizer.
    for (const mode of ['indentedPatch', 'indentedFirstHeader', 'editFile', 'moveTo']) {
      await deny('apply_patch', { patchText: patches[mode](primary) }, `${mode} plain absolute`);
      await allow('apply_patch', { patchText: patches[mode](inside) }, `${mode} plain absolute linked`);
    }
    await allow('edit', { input: `@@:open ${json('small.txt')}\n` }, 'quoted relative header');
    await allow('edit', { input: `@@:open ${json(inside.replaceAll('/', '\\u002f'))}\n` }, 'quoted u002f linked header');
  } finally { restoreHome(); rmSync(root, { recursive: true, force: true }); }
});

test('OMP path forms without a convertible reading keep their literal reading instead of being rejected', async () => {
  const { root, linked } = linkedFixture();
  try {
    const onToolCall = await harness(root);
    const forms = ['@foo/bar', ':foo', '@\\abs', ':.\\x', '@\\x', ':.', '@', ':', '@:/x', 'local://notes.md', 'https://example.com/x', 'ftp://host/x',
      'file:x', '/non-existent-dfwsc-dir/\u00a0x', '"/tmp/x', '"\\x"', '"a" "b"'];
    for (const form of forms) {
      for (const toolName of ['write', 'edit']) {
        const result = await onToolCall({ toolName, input: { path: form } }, ctx(linked));
        assert.equal(result, undefined, `${toolName} ${JSON.stringify(form)} literal reading allowed`);
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP path-target readings are a union: tag-less wrappers, file: prefix and quoted forms deny any primary reading', async () => {
  const { root, linked } = linkedFixture();
  try {
    const onToolCall = await harness(root);
    const primary = join(root, 'small.txt');
    const inside = join(linked, 'small.txt');
    const outside = '/tmp/zzz-dfwsc-union';
    const reasoned = async (cwd, toolName, input, label) => assert.match((await onToolCall({ toolName, input }, ctx(cwd)))?.reason ?? '', /worktree/, `${label} should be denied`);
    const allowed = async (cwd, toolName, input, label) => assert.equal(await onToolCall({ toolName, input }, ctx(cwd)), undefined, `${label} should be allowed`);
    // Target forms whose OMP-unwrapped reading is the primary checkout, from a linked worktree.
    const toPrimary = {
      tagless: `[${primary}]`,
      taglessTrailingSpace: `[${primary}]  \t`,
      taggedTrailingNewline: `[${primary}#AB12]\n`,
      nestedHash: `[${join(linked, 'a')}#/../../../small.txt#AB12]`,
      quotedWrapped: `["${primary}"#AB12]`,
      jsonQuoted: `"${primary}"`,
      singleQuoted: `'${primary}'`,
      colonQuoted: `:"${primary}"`,
    };
    for (const [name, target] of Object.entries(toPrimary)) {
      for (const toolName of ['write', 'edit']) {
        for (const field of ['path', 'filePath', 'file', 'filename']) await reasoned(linked, toolName, { [field]: target }, `${toolName}.${field} ${name}`);
      }
      for (const key of ['path', 'rename']) await reasoned(linked, 'edit', { edits: [{ path: inside, [key]: target }] }, `edits[].${key} ${name}`);
      const headers = {
        hashline: `${target.startsWith('[') ? target.trimEnd() : `[${target}]`}\n1ab|x\n`,
        sloppy: `@@:open ${target.trimEnd()}\n`,
        move: `[small.txt#AB12]\nMV ${target.trimEnd()}\n`,
        magic: `# ${target.trimEnd()}\nbody\n`,
        indented: `  \t[${target.trim().replace(/^\[|\]$/g, '')}]  \n`,
      };
      for (const [mode, text] of Object.entries(headers)) await reasoned(linked, 'edit', { input: text }, `${mode} ${name}`);
      await reasoned(linked, 'apply_patch', { patchText: `*** Begin Patch\n*** Update File:   ${target.trimEnd()}\n*** End Patch\n` }, `patch ${name}`);
    }
    await reasoned(linked, 'edit', { input: `[${primary}]\n` }, 'tagless header primary');
    await reasoned(linked, 'edit', { input: `[${join(linked, 'a')}#/../../../small.txt#AB12]\n` }, 'nested hash header');
    await reasoned(linked, 'apply_patch', { patchText: `*** Begin Patch\n*** Update File:\t${primary}\n*** End Patch\n` }, 'patch tab after colon');
    // Linked targets in the same forms stay allowed.
    for (const target of [`[${inside}]`, `[${inside}]  `, `[${inside}#AB12]\n`, `["${inside}"#AB12]`, `"${inside}"`, `'${inside}'`, `:"${inside}"`, '[small.txt]']) {
      await allowed(linked, 'write', { path: target }, `write ${JSON.stringify(target)}`);
      await allowed(linked, 'edit', { edits: [{ path: inside, rename: target }] }, `rename ${JSON.stringify(target)}`);
      await allowed(linked, 'edit', { input: `[${target.replace(/^\[|\]\s*$/g, '').trim()}]\n1ab|x\n` }, `header ${JSON.stringify(target)}`);
    }
    // `file:` without `//` is a literal relative path: a denial from the primary checkout, allowed in a linked worktree.
    for (const form of ['file:x', 'file:/tmp/zzz-dfwsc-union', `["${outside}"#AB12]`, `"${outside}"`, `[${outside}]`]) {
      for (const field of ['path', 'filePath']) {
        await reasoned(root, 'write', { [field]: form }, `primary checkout ${field} ${form}`);
      }
      await reasoned(root, 'edit', { edits: [{ path: 'small.txt', rename: form }] }, `primary checkout rename ${form}`);
    }
    await reasoned(root, 'edit', { input: `# "${outside}"\nbody\n` }, 'primary checkout quoted magic header');
    await reasoned(root, 'edit', { input: `["${outside}"#AB12]\n1ab|x\n` }, 'primary checkout quoted hashline header');
    await reasoned(root, 'edit', { input: `[${primary}]\n` }, 'primary checkout tagless header');
    await reasoned(root, 'write', { path: `[${primary}]` }, 'primary checkout tagless field');
    await reasoned(root, 'write', { path: `[/linked/a#/../../../small.txt#AB12]` }, 'primary checkout nested hash');
    for (const form of ['file:x', 'file:/tmp/zzz-dfwsc-union']) await allowed(linked, 'write', { path: form }, `linked literal ${form}`);
    await allowed(linked, 'edit', { input: `@@:open ${inside}\n@@:find\nok\n@@:rep\nno\n` }, 'linked sloppy absolute');
    await allowed(linked, 'apply_patch', { patchText: `*** Begin Patch\n*** Update File:   small.txt\n*** End Patch\n` }, 'linked patch');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('config validation accepts omp alongside existing completion hosts and rejects unknown ones', () => {
  assert.equal(validateConfig({ safety: { completion: { hosts: ['claude', 'codex', 'opencode', 'omp'] } } }).valid, true);
  assert.equal(validateConfig({ safety: { completion: { hosts: ['omp', 'vim'] } } }).valid, false);
});

test('OMP blocks Git and gh and SQL when the shared safety library cannot load, but allows ordinary tools', async () => {
  const root = fixture();
  try {
    rmSync(join(root, '.dfwsc/hooks/lib/core.mjs'));
    const onToolCall = await harness(root);
    for (const command of ['git status', 'gh pr create']) {
      assert.match((await onToolCall({ toolName: 'bash', input: { command } }, ctx(root))).reason, /load/);
    }
    for (const [toolName, input] of [
      ['mcp__db__execute_sql', { query: 'select 1' }],
      ['apply_migration', { sql: 'create table t(a int)' }],
      ['sql', { query: 'select 1' }],
    ]) {
      assert.match((await onToolCall({ toolName, input }, ctx(root)))?.reason ?? '', /load/, toolName);
    }
    assert.equal(await onToolCall({ toolName: 'bash', input: { command: 'pwd' } }, ctx(root)), undefined);
    assert.equal(await onToolCall({ toolName: 'read', input: { path: 'package.json' } }, ctx(root)), undefined);
    assert.equal(await onToolCall({ toolName: 'write', input: { path: 'small.txt', content: 'new' } }, ctx(root)), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP enforces verification before push and PR create, including invalidation', async () => {
  const root = fixture({ verification: { commands: [verificationCommand] }, safety: { requireVerificationBeforePush: true, pr: { enabled: true } } });
  try {
    commitFixture(root);
    const onToolCall = await harness(root);
    assert.match((await onToolCall({ toolName: 'bash', input: { command: 'git push origin feature' } }, ctx(root)))?.reason ?? '', /verify/i);
    assert.match((await onToolCall({ toolName: 'bash', input: { command: 'gh pr create --title x --body y' } }, ctx(root)))?.reason ?? '', /verify|push/i);
    assert.equal(verifyProject(root).ok, true);
    assert.equal(await onToolCall({ toolName: 'bash', input: { command: 'git push origin feature' } }, ctx(root)), undefined);
    writeFileSync(join(root, 'small.txt'), 'changed\n');
    assert.match((await onToolCall({ toolName: 'bash', input: { command: 'git push origin feature' } }, ctx(root)))?.reason ?? '', /verify|clean/i);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP restricts the reviewer and blocks primary-session edits when delegated edits are required', async () => {
  const root = fixture({ safety: { subagents: { requireDelegatedEdits: true } } });
  try {
    const onToolCall = await harness(root);
    const reviewer = { kind: 'sub', name: 'dfwsc-reviewer' };
    const subagent = { kind: 'sub', name: 'worker' };
    const main = { kind: 'main', name: 'main' };
    for (const [toolName, input] of [['bash', { command: 'echo hi' }], ['edit', { path: 'small.txt' }], ['write', { path: 'small.txt' }], ['task', { task: 'x' }], ['mcp__x__y', {}]]) {
      assert.match((await onToolCall({ toolName, input }, { cwd: root, agent: reviewer }))?.reason ?? '', /reviewer|read, grep, glob/i, toolName);
    }
    for (const toolName of ['read', 'grep', 'glob', 'yield']) {
      assert.equal(await onToolCall({ toolName, input: {} }, { cwd: root, agent: reviewer }), undefined, toolName);
    }
    assert.match((await onToolCall({ toolName: 'write', input: { path: 'small.txt', content: 'x' } }, { cwd: root, agent: main }))?.reason ?? '', /delegation|Primary-session edits/i);
    assert.match((await onToolCall({ toolName: 'edit', input: { input: '@@\u200b:open small.txt\n@@\u200b:find\nok\n@@\u200b:rep\nx\n' } }, { cwd: root, agent: main }))?.reason ?? '', /delegation|Primary-session edits/i);
    assert.equal(await onToolCall({ toolName: 'write', input: { path: 'small.txt', content: 'x' } }, { cwd: root, agent: subagent }), undefined);
    assert.equal(await onToolCall({ toolName: 'bash', input: { command: 'echo hi' } }, { cwd: root, agent: main }), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP session_start records the completion baseline and session_stop blocks unverified changes', async () => {
  const root = fixture({ verification: { commands: [verificationCommand] }, safety: { completion: { enabled: true, hosts: ['omp'] } } });
  try {
    commitFixture(root);
    const handlers = await loadHandlers(root);
    const sessionStart = handlers('session_start');
    const sessionStop = handlers('session_stop');
    assert.equal(sessionStart.length, 1);
    assert.equal(sessionStop.length, 1);
    const context = { cwd: root, sessionManager: { getSessionId: () => 'completion-session' } };
    assert.equal(await sessionStart[0]({}, context), undefined);
    assert.equal(await sessionStop[0]({}, context), undefined);
    writeFileSync(join(root, 'small.txt'), 'changed\n');
    const blocked = await sessionStop[0]({}, context);
    assert.equal(blocked?.decision, 'block');
    assert.match(blocked?.reason ?? '', /verify-worktree|verified/);
    assert.equal(verifyProject(root, { worktree: true }).ok, true);
    assert.equal(await sessionStop[0]({}, context), undefined);
    writeFileSync(join(root, 'small.txt'), 'changed again\n');
    assert.equal((await sessionStop[0]({}, context))?.decision, 'block');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP allows the second consecutive stop after a completion block', async () => {
  const root = fixture({ verification: { commands: [verificationCommand] }, safety: { completion: { enabled: true, hosts: ['omp'] } } });
  try {
    commitFixture(root);
    const handlers = await loadHandlers(root);
    const sessionStart = handlers('session_start');
    const sessionStop = handlers('session_stop');
    const context = { cwd: root, sessionManager: { getSessionId: () => 'stop-loop-session' } };
    await sessionStart[0]({}, context);
    writeFileSync(join(root, 'small.txt'), 'changed\n');
    assert.equal((await sessionStop[0]({}, context))?.decision, 'block');
    assert.equal(await sessionStop[0]({}, context), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP blocks a stop again after a new user prompt clears the blocked-stop flag', async () => {
  const root = fixture({ verification: { commands: [verificationCommand] }, safety: { completion: { enabled: true, hosts: ['omp'] } } });
  try {
    commitFixture(root);
    const handlers = await loadHandlers(root);
    const sessionStart = handlers('session_start');
    const sessionStop = handlers('session_stop');
    const input = handlers('input');
    assert.equal(input.length, 1);
    const context = { cwd: root, sessionManager: { getSessionId: () => 'new-prompt-session' } };
    await sessionStart[0]({}, context);
    writeFileSync(join(root, 'small.txt'), 'changed\n');
    assert.equal((await sessionStop[0]({}, context))?.decision, 'block');
    assert.equal(await input[0]({ text: 'try again' }, context), undefined);
    assert.equal((await sessionStop[0]({}, context))?.decision, 'block');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP completion stays off when safety.completion.hosts omits omp', async () => {
  const root = fixture({ verification: { commands: [verificationCommand] }, safety: { completion: { enabled: true, hosts: ['claude'] } } });
  try {
    commitFixture(root);
    const handlers = await loadHandlers(root);
    const sessionStart = handlers('session_start');
    const sessionStop = handlers('session_stop');
    assert.equal(sessionStart.length, 1);
    assert.equal(sessionStop.length, 1);
    const context = { cwd: root, sessionManager: { getSessionId: () => 'other-host-session' } };
    await sessionStart[0]({}, context);
    writeFileSync(join(root, 'small.txt'), 'changed\n');
    assert.equal(await sessionStop[0]({}, context), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('OMP per-repo extension defers to the global bridge marker at event time with one notice per session', async () => {
  const key = Symbol.for('dfwsc.omp.gate-owner');
  const root = fixture({ verification: { commands: [verificationCommand] }, safety: { requireLinkedWorktree: true, completion: { enabled: true, hosts: ['omp'] } } });
  try {
    commitFixture(root);
    const handlers = await loadHandlers(root);
    const tool = handlers('tool_call');
    const sessionStart = handlers('session_start');
    const sessionStop = handlers('session_stop');
    assert.equal(tool.length, 1);
    assert.equal(sessionStart.length, 1);
    assert.equal(sessionStop.length, 1);
    const notices = [];
    const context = { cwd: root, ui: { notify: (message) => notices.push(message) }, sessionManager: { getSessionId: () => 'session-a' } };
    // Marker absent: the per-repo extension enforces.
    assert.match((await tool[0]({ toolName: 'bash', input: { command: 'git push --force origin feature' } }, context))?.reason ?? '', /force-push|worktree/);
    await sessionStart[0]({}, context);
    writeFileSync(join(root, 'small.txt'), 'dirty\n');
    assert.equal((await sessionStop[0]({}, context))?.decision, 'block');
    // Marker set after load: every handler no-ops at event time, and one notice is emitted for the session.
    globalThis[key] = { owner: 'global-bridge', version: 1 };
    assert.equal(await tool[0]({ toolName: 'bash', input: { command: 'git push --force origin feature' } }, context), undefined);
    assert.equal(await tool[0]({ toolName: 'github', input: { op: 'pr_create' } }, context), undefined);
    assert.equal(await sessionStart[0]({}, context), undefined);
    assert.equal(await sessionStop[0]({}, context), undefined);
    assert.equal(notices.length, 1);
    assert.equal(await tool[0]({ toolName: 'bash', input: { command: 'git status' } }, context), undefined);
    assert.equal(notices.length, 1);
    const otherSession = { ...context, sessionManager: { getSessionId: () => 'session-b' } };
    assert.equal(await sessionStop[0]({}, otherSession), undefined);
    assert.equal(notices.length, 2);
    // Marker removed: enforcement resumes without reloading the extension.
    delete globalThis[key];
    assert.match((await tool[0]({ toolName: 'bash', input: { command: 'git push --force origin feature' } }, context))?.reason ?? '', /force-push|worktree/);
    assert.equal((await sessionStop[0]({}, context))?.decision, 'block');
  } finally {
    delete globalThis[key];
    rmSync(root, { recursive: true, force: true });
  }
});

test('uninstall keeps shared safety files and the manifest while a customized OMP extension remains', async () => {
  const root = fixture();
  try {
    const path = join(root, '.omp/extensions/dfwsc-safety.js');
    const customized = `${readFileSync(path, 'utf8')}\n// customized\n`;
    writeFileSync(path, customized);
    const manifest = join(root, '.dfwsc/install-manifest.json');
    const library = join(root, '.dfwsc/hooks/lib/core.mjs');
    const before = [manifest, library].map(file => readFileSync(file));
    for (const dryRun of [true, false]) {
      const result = uninstallProject(root, { dryRun });
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.match(result.error, /move.*dfwsc-safety\.js.*run uninstall again/i);
      assert.ok(result.leftovers?.some(({ path: leftover }) => leftover === '.omp/extensions/dfwsc-safety.js'));
      assert.deepEqual([manifest, library].map(file => readFileSync(file)), before);
      assert.equal(readFileSync(path, 'utf8'), customized);
    }
    assert.equal(existsSync(join(root, '.omp/agents/dfwsc-reviewer.md')), false);
    rmSync(path);
    const done = uninstallProject(root);
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal(existsSync(library), false);
    assert.equal(existsSync(manifest), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('uninstall succeeds when an unowned file sits at the OMP extension path', async () => {
  const root = fixture();
  try {
    const path = join(root, '.omp/extensions/dfwsc-safety.js');
    const manifestPath = join(root, '.dfwsc/install-manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    delete manifest.files['.omp/extensions/dfwsc-safety.js'];
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(path, '// user-owned file\n');
    const result = uninstallProject(root);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(readFileSync(path, 'utf8'), '// user-owned file\n');
    assert.equal(existsSync(join(root, '.dfwsc/hooks/lib/core.mjs')), false);
    assert.equal(existsSync(manifestPath), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
