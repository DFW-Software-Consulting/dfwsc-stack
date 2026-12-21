// Format-preserving merge of DFWSC hook entries into host settings files
// (.claude/settings.json, .codex/hooks.json). Only entries whose command exactly matches a
// command we generated (current or previous versions) are ever touched. The same splice helpers
// also manage two keys in the project-root opencode.json (see mergeOpenCodeConfig).

export const HOSTS = {
  claude: {
    path: '.claude/settings.json',
    preToolMatcher: 'Bash|Edit|Write|MultiEdit|NotebookEdit|Read|Agent|Task|mcp__.*',
  },
  codex: {
    path: '.codex/hooks.json',
    preToolMatcher: 'Bash|apply_patch|Agent|mcp__.*',
  },
};

export const HOOK_TIMEOUT_SECONDS = 30;
const EVENTS = ['PreToolUse', 'Stop', 'SessionStart'];

// POSIX-portable (no \b): the word git or gh anywhere in the hook input.
const GUARDED = '(^|[^[:alnum:]_])(git|gh)([^[:alnum:]_]|$)';

const GIT_FALLBACK = `i=$(cat); if printf %s "$i" | grep -Eiq "${GUARDED}"; then echo "dfwsc-hook: hook script missing or node unavailable; git and gh commands are blocked until dfwsc-stack is reinstalled" >&2; exit 2; fi; exit 0`;
const MAIN_LOOKUP = '[ -f "$S" ] || { M="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)")"; [ -f "$M/.dfwsc/hooks/dfwsc-hook.mjs" ] && S="$M/.dfwsc/hooks/dfwsc-hook.mjs"; }';

/**
 * Hook command text. Variants: 'current' (written by init), 'exec' (previous: `exec node`, so a
 * node crash was non-blocking), 'legacy' (older still: no linked-worktree lookup, no event arg).
 * The script is looked up at the project root first, then at the main worktree root (linked
 * worktrees do not carry the untracked .dfwsc directory). Without the script: PreToolUse blocks
 * only git/gh (exit 2); Stop and SessionStart never block. With the script (current): its exit 0
 * and 2 pass through; any other status (a crash) blocks PreToolUse only for git/gh or empty input.
 */
export function hookCommand(host, event, variant = 'current') {
  const root = host === 'claude'
    ? 'R="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"'
    : 'R="$(git rev-parse --show-toplevel 2>/dev/null || echo .)"';
  const fallback = event === 'PreToolUse' ? GIT_FALLBACK : 'exit 0';
  const lookup = variant === 'legacy' ? '' : `${MAIN_LOOKUP}; `;
  const args = variant === 'legacy' ? host : `${host} ${event}`;
  const failure = event === 'PreToolUse'
    ? `if [ -z "$i" ] || printf %s "$i" | grep -Eiq "${GUARDED}"; then echo "dfwsc-hook: hook script failed (status $c); git and gh commands are blocked until it is fixed" >&2; exit 2; fi; exit 0`
    : 'echo "dfwsc-hook: hook script failed (status $c); ignored" >&2; exit 0';
  const run = variant === 'current'
    ? `i=$(cat); printf %s "$i" | node "$S" ${args}; c=$?; if [ "$c" -eq 0 ] || [ "$c" -eq 2 ]; then exit "$c"; fi; ${failure}`
    : `exec node "$S" ${args}`;
  return `sh -c '${root}; S="$R/.dfwsc/hooks/dfwsc-hook.mjs"; ${lookup}if command -v node >/dev/null 2>&1 && [ -f "$S" ]; then ${run}; fi; ${fallback}'`;
}

/** Command written before linked-worktree support and the SessionStart hook; updated in place on re-install. */
export const legacyHookCommand = (host, event) => hookCommand(host, event, 'legacy');

function knownCommands(host, event) {
  const variants = event === 'SessionStart' ? ['current', 'exec'] : ['current', 'exec', 'legacy'];
  return new Set(variants.map((variant) => hookCommand(host, event, variant)));
}

function desiredGroup(host, event) {
  const hook = { type: 'command', command: hookCommand(host, event), timeout: HOOK_TIMEOUT_SECONDS };
  return event !== 'PreToolUse' ? { hooks: [hook] } : { matcher: HOSTS[host].preToolMatcher, hooks: [hook] };
}

// ---- Position-aware JSON splicing -------------------------------------------------------
// We never re-serialize a user's file: a tiny tree parser records byte offsets so install can
// insert only our text and uninstall can cut exactly that text back out.

function parseTree(text) {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const ws = () => { while (i < text.length && ' \t\r\n'.includes(text[i])) i += 1; };
  function string() {
    const start = i;
    i += 1;
    while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    i += 1;
    return { t: 'string', start, end: i, value: JSON.parse(text.slice(start, i)) };
  }
  function value() {
    ws();
    const start = i;
    if (text[i] === '"') return string();
    if (text[i] === '{' || text[i] === '[') {
      const object = text[i] === '{';
      const node = { t: object ? 'object' : 'array', start, children: [] };
      i += 1;
      ws();
      while (text[i] !== (object ? '}' : ']')) {
        if (object) {
          const key = string();
          ws();
          i += 1; // :
          const child = value();
          node.children.push({ key: key.value, start: key.start, end: child.end, node: child });
        } else {
          const child = value();
          node.children.push({ start: child.start, end: child.end, node: child });
        }
        ws();
        if (text[i] === ',') { i += 1; ws(); }
      }
      i += 1;
      node.end = i;
      return node;
    }
    while (i < text.length && !',]} \t\r\n'.includes(text[i])) i += 1;
    return { t: 'other', start, end: i };
  }
  return value();
}

const member = (node, key) => (node?.t === 'object' ? node.children.find((c) => c.key === key) : undefined);
const splice = (text, start, end, insert) => text.slice(0, start) + insert + text.slice(end);

function lineIndent(text, pos) {
  const from = text.lastIndexOf('\n', pos - 1) + 1;
  return text.slice(from).match(/^[ \t]*/)[0];
}

function detectStyle(text) {
  const match = text.match(/^([ \t]+)\S/m);
  return { unit: match ? match[1] : '  ', eol: text.includes('\r\n') ? '\r\n' : '\n' };
}

function render(value, multiline, indent, style) {
  if (!multiline) return JSON.stringify(value);
  return JSON.stringify(value, null, style.unit).split('\n').join(style.eol + indent);
}

/** Appends a child (array item, or object member when key is given) matching the container's layout. */
function insertChild(text, container, key, value, style) {
  const kids = container.children;
  let lead;
  let at;
  let prefix = '';
  if (kids.length) {
    const last = kids[kids.length - 1];
    let from = last.start;
    while (from > container.start && ' \t\r\n'.includes(text[from - 1])) from -= 1;
    lead = text.slice(from, last.start);
    at = last.end;
    prefix = ',';
  } else {
    const inner = text.slice(container.start + 1, container.end - 1);
    lead = inner.includes('\n')
      ? (inner.includes('\r\n') ? '\r\n' : '\n') + lineIndent(text, container.start) + style.unit
      : inner;
    at = container.start + 1;
  }
  const multiline = lead.includes('\n');
  const indent = lead.slice(lead.lastIndexOf('\n') + 1);
  const body = key === null ? render(value, multiline, indent, style)
    : `${JSON.stringify(key)}${multiline ? ': ' : ':'}${render(value, multiline, indent, style)}`;
  return splice(text, at, at, `${prefix}${lead}${body}`);
}

/** Cuts child i out of a container, restoring the bytes that surrounded our insertion. */
function removeChild(text, container, i) {
  const kids = container.children;
  if (kids.length === 1) return splice(text, container.start + 1, kids[0].end, '');
  if (i === kids.length - 1) return splice(text, kids[i - 1].end, kids[i].end, '');
  return splice(text, kids[i].start, kids[i + 1].start, '');
}

function parse(text) {
  try {
    const value = JSON.parse(text.replace(/^﻿/, ''));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value;
  } catch {
    return null;
  }
}

/** First key repeated within one object (member() is first-match, JSON.parse last-match), or null. */
function duplicateKey(node) {
  if (!node?.children) return null;
  const seen = new Set();
  for (const child of node.children) {
    if (node.t === 'object') {
      if (seen.has(child.key)) return child.key;
      seen.add(child.key);
    }
    const nested = duplicateKey(child.node);
    if (nested !== null) return nested;
  }
  return null;
}

const duplicateConflict = (name, key) => ({
  ok: false,
  reason: `${name} has a duplicate JSON key "${key}", which parsers read differently; remove the duplicate, then re-run init.`,
});

const conflict = (name) => ({
  ok: false,
  reason: `${name} is not strict JSON (invalid syntax or comments); add the DFWSC hooks by hand or fix the file, then re-run init.`,
});

const isOursNode = (host, event, node) => {
  const command = member(node, 'command')?.node;
  return command?.t === 'string' && knownCommands(host, event).has(command.value);
};

/** First group in an event array holding one of our hooks: { group, hook } nodes plus indexes. */
function findOurs(host, event, arrayNode) {
  for (let gi = 0; gi < arrayNode.children.length; gi += 1) {
    const group = arrayNode.children[gi].node;
    const hooks = member(group, 'hooks')?.node;
    if (hooks?.t !== 'array') continue;
    const hi = hooks.children.findIndex((c) => isOursNode(host, event, c.node));
    if (hi !== -1) return { gi, hi, group, hooks, hook: hooks.children[hi].node };
  }
  return null;
}

/** Edits (descending offsets applied) that bring our existing entry up to date; [] when current. */
function updateEdits(text, host, event, found) {
  const want = desiredGroup(host, event);
  const edits = [];
  const values = want.hooks[0];
  const missing = Object.keys(values).some((key) => !member(found.hook, key));
  if (missing) {
    const existing = JSON.parse(text.slice(found.hook.start, found.hook.end));
    const merged = { ...existing, ...values };
    if (existing.timeout !== undefined) merged.timeout = existing.timeout;
    edits.push([found.hook.start, found.hook.end, JSON.stringify(merged)]);
  } else {
    for (const [key, v] of Object.entries(values)) {
      if (key === 'timeout') continue; // a user-chosen timeout is theirs to keep
      const node = member(found.hook, key).node;
      const next = JSON.stringify(v);
      if (text.slice(node.start, node.end) !== next) edits.push([node.start, node.end, next]);
    }
  }
  if (event === 'PreToolUse') {
    const matcher = member(found.group, 'matcher')?.node?.value;
    let functional = matcher === undefined || matcher === '' || matcher === '*' || matcher === '.*';
    if (typeof matcher === 'string' && !functional) {
      try {
        const expression = new RegExp(`^(?:${matcher})$`);
        const required = host === 'claude'
          ? ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Agent', 'Task', 'mcp__probe']
          : ['Bash', 'apply_patch', 'Agent', 'mcp__probe'];
        functional = required.every(tool => expression.test(tool));
      } catch { functional = false; }
    }
    if (!functional) {
      const memberNode = member(found.group, 'matcher');
      if (memberNode) edits.push([memberNode.node.start, memberNode.node.end, JSON.stringify(HOSTS[host].preToolMatcher)]);
      else {
        const groupText = JSON.parse(text.slice(found.group.start, found.group.end));
        groupText.matcher = HOSTS[host].preToolMatcher;
        edits.push([found.group.start, found.group.end, JSON.stringify(groupText)]);
      }
    }
  }
  return edits;
}

/**
 * text: current file content or null. Returns { ok, text, changed, createdFile, created } or
 * { ok: false, reason }. `created` lists the containers this call added (e.g. "hooks.Stop").
 */
export function mergeHostFile(host, text, name = HOSTS[host].path) {
  const createdFile = text === null;
  if (createdFile) {
    const hooks = Object.fromEntries(EVENTS.map((event) => [event, [desiredGroup(host, event)]]));
    return {
      ok: true,
      text: `${JSON.stringify({ hooks }, null, 2)}\n`,
      changed: true,
      createdFile,
      created: ['hooks', ...EVENTS.map((event) => `hooks.${event}`)],
    };
  }
  const value = parse(text);
  if (!value) return conflict(name);
  const dup = duplicateKey(parseTree(text));
  if (dup !== null) return duplicateConflict(name, dup);
  if (value.hooks !== undefined && (typeof value.hooks !== 'object' || value.hooks === null || Array.isArray(value.hooks))) {
    return { ok: false, reason: `${name} has an unexpected "hooks" shape.` };
  }
  for (const event of EVENTS) {
    if (value.hooks?.[event] !== undefined && !Array.isArray(value.hooks[event])) {
      return { ok: false, reason: `${name} has an unexpected hooks.${event} shape.` };
    }
  }
  const style = detectStyle(text);
  const created = [];
  let next = text;
  if (value.hooks === undefined) {
    const hooks = Object.fromEntries(EVENTS.map((event) => [event, [desiredGroup(host, event)]]));
    next = insertChild(next, parseTree(next), 'hooks', hooks, style);
    created.push('hooks', ...EVENTS.map((event) => `hooks.${event}`));
  } else {
    for (const event of EVENTS) {
      const hooksNode = member(parseTree(next), 'hooks').node;
      const eventMember = member(hooksNode, event);
      if (!eventMember) {
        next = insertChild(next, hooksNode, event, [desiredGroup(host, event)], style);
        created.push(`hooks.${event}`);
        continue;
      }
      const found = findOurs(host, event, eventMember.node);
      if (!found) {
        next = insertChild(next, eventMember.node, null, desiredGroup(host, event), style);
        continue;
      }
      if (event === 'PreToolUse' && !matcherCovers(host, member(found.group, 'matcher')?.node?.value)) {
        return { ok: false, reason: `${name} has an incompatible user-owned PreToolUse matcher; refusing to widen it.` };
      }
      for (const [start, end, insert] of updateEdits(next, host, event, found).sort((x, y) => y[0] - x[0])) {
        next = splice(next, start, end, insert);
      }
    }
  }
  return { ok: true, text: next, changed: next !== text, createdFile, created };
}

/**
 * Removes only our entries, then prunes just the containers install created (`created`). Without
 * a `created` record nothing is pruned, except in a file we created ourselves (legacy manifests).
 * Returns { ok, text|null (delete), changed }.
 */
export function unmergeHostFile(host, text, { createdFile = false, created, name = HOSTS[host].path } = {}) {
  if (!parse(text)) return conflict(name);
  const dup = duplicateKey(parseTree(text));
  if (dup !== null) return duplicateConflict(name, dup);
  const owned = new Set(created ?? (createdFile ? ['hooks', ...EVENTS.map((event) => `hooks.${event}`)] : []));
  let next = text;
  for (const event of EVENTS) {
    for (;;) {
      const array = member(member(parseTree(next), 'hooks')?.node, event)?.node;
      const found = array?.t === 'array' ? findOurs(host, event, array) : null;
      if (!found) break;
      next = found.hooks.children.length === 1
        ? removeChild(next, array, found.gi)
        : removeChild(next, found.hooks, found.hi);
    }
  }
  for (const event of EVENTS) {
    const hooksNode = member(parseTree(next), 'hooks')?.node;
    const eventMember = member(hooksNode, event);
    if (owned.has(`hooks.${event}`) && eventMember?.node.t === 'array' && eventMember.node.children.length === 0) {
      next = removeChild(next, hooksNode, hooksNode.children.indexOf(eventMember));
    }
  }
  const root = parseTree(next);
  const hooksMember = member(root, 'hooks');
  if (owned.has('hooks') && hooksMember?.node.t === 'object' && hooksMember.node.children.length === 0) {
    next = removeChild(next, root, root.children.indexOf(hooksMember));
  }
  if (createdFile && parseTree(next).children.length === 0) return { ok: true, text: null, changed: true, leftovers: [] };
  return { ok: true, text: next, changed: next !== text, leftovers: scanLeftovers(next) };
}

/**
 * Locations of hook entries still referencing dfwsc-hook (e.g. user-edited commands, or a file we
 * cannot parse). Each is something the user must delete by hand once our entries cannot be removed.
 */
export function scanLeftovers(text) {
  const value = parse(text);
  if (!value) return text.includes('dfwsc-hook') ? ['the whole file is not strict JSON; delete every hook command containing "dfwsc-hook"'] : [];
  const found = [];
  for (const [event, groups] of Object.entries(value.hooks && typeof value.hooks === 'object' ? value.hooks : {})) {
    if (!Array.isArray(groups)) continue;
    groups.forEach((group, gi) => (Array.isArray(group?.hooks) ? group.hooks : []).forEach((hook, hi) => {
      if (typeof hook?.command === 'string' && hook.command.includes('dfwsc-hook')) {
        found.push(`hooks.${event}[${gi}].hooks[${hi}]: delete this hook entry`);
      }
    }));
  }
  return found;
}

function matcherCovers(host, matcher) {
  if (matcher === undefined || matcher === '' || matcher === '*' || matcher === '.*' || matcher === HOSTS[host].preToolMatcher) return true;
  if (typeof matcher !== 'string') return false;
  try {
    const expression = new RegExp(`^(?:${matcher})$`);
    const required = host === 'claude'
      ? ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Agent', 'Task', 'mcp__probe']
      : ['Bash', 'apply_patch', 'Agent', 'mcp__probe'];
    return required.every(tool => expression.test(tool));
  } catch {
    return false;
  }
}

/** Health of our entries in a host file: { status: 'ok' | 'missing' | 'modified' | 'invalid', detail }. */
export function inspectHostFile(host, text) {
  const value = parse(text);
  if (!value) return { status: 'invalid', detail: 'not strict JSON' };
  const duplicate = duplicateKey(parseTree(text));
  if (duplicate !== null) return { status: 'invalid', detail: `duplicate JSON key "${duplicate}"` };
  const problems = [];
  for (const event of EVENTS) {
    const groups = Array.isArray(value.hooks?.[event]) ? value.hooks[event] : [];
    const hooks = groups.flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : []));
    const want = desiredGroup(host, event);
    const match = hooks.find((hook) => hook?.command === want.hooks[0].command);
    if (!match) {
      problems.push(hooks.some((hook) => typeof hook?.command === 'string' && hook.command.includes('dfwsc-hook'))
        ? `${event} entry modified` : `${event} entry missing`);
    } else if (!(typeof match.timeout === 'number' && match.timeout > 0) || match.type !== 'command' || Object.keys(match).length !== 3) {
      problems.push(`${event} entry modified`);
    }
    const group = groups.find((g) => Array.isArray(g?.hooks) && g.hooks.includes(match));
    if (match && event === 'PreToolUse' && !matcherCovers(host, group?.matcher)) {
      problems.push(`${event} matcher modified or missing`);
    }
    if (match && event !== 'PreToolUse' && group?.matcher !== undefined) {
      problems.push(`${event} matcher modified; expected no matcher`);
    }
  }
  return problems.length
    ? { status: problems.some((p) => p.includes('modified')) ? 'modified' : 'missing', detail: problems.join('; ') }
    : { status: 'ok', detail: 'present' };
}

/** Reverse owned changes at their JSON paths, never by searching an arbitrary byte fragment.
 * Changed arrays must still match the recorded output, except for pure additions
 * whose exact entries can be removed uniquely. Unrelated object members survive.
 */
export function reverseHostFile(before, after, current) {
  for (const text of [before, after, current]) {
    if (!parse(text) || duplicateKey(parseTree(text)) !== null) throw new Error('Rollback requires unambiguous strict JSON.');
  }
  const oldTree = parseTree(before), newTree = parseTree(after);
  let next = current;
  const raw = (text, node) => node ? text.slice(node.start, node.end) : undefined;
  const value = (text, node) => node ? JSON.stringify(JSON.parse(raw(text, node))) : undefined;
  const at = (path) => path.reduce((node, key) => member(node, key)?.node, parseTree(next));
  const remove = path => {
    const parent = at(path.slice(0, -1)), key = path.at(-1);
    next = removeChild(next, parent, parent.children.findIndex(c => c.key === key));
  };
  function undo(path, old, added) {
    if (value(before, old) === value(after, added)) return;
    const now = at(path);
    if (value(next, now) === value(before, old)) return; // already restored
    if (!old && now && value(next, now) === value(after, added)) { remove(path); return; }
    if (old && !added && !now) {
      const parent = at(path.slice(0, -1));
      if (parent?.t !== 'object') throw new Error('Rollback object path changed.');
      next = insertChild(next, parent, path.at(-1), JSON.parse(raw(before, old)), detectStyle(next));
      const inserted = at(path);
      next = splice(next, inserted.start, inserted.end, raw(before, old));
      return;
    }
    if ((!old || old.t === 'object') && added?.t === 'object' && now?.t === 'object') {
      const keys = new Set([...(old?.children ?? []).map(c => c.key), ...added.children.map(c => c.key)]);
      for (const key of keys) undo([...path, key], member(old, key)?.node, member(added, key)?.node);
      if (!old && at(path)?.children.length === 0) remove(path);
      return;
    }
    if (old && added && now && raw(next, now) === raw(after, added)) {
      next = splice(next, now.start, now.end, raw(before, old));
      return;
    }
    if ((!old || old.t === 'array') && added?.t === 'array' && now?.t === 'array') {
      const remaining = added.children.map(c => c.node);
      for (const child of old?.children ?? []) {
        const index = remaining.findIndex(n => value(after, n) === value(before, child.node));
        if (index < 0) throw new Error('Rollback array update conflicts with later changes.');
        remaining.splice(index, 1);
      }
      for (const child of remaining) {
        const array = at(path);
        const matches = array.children.map((c, i) => value(next, c.node) === value(after, child) ? i : -1).filter(i => i >= 0);
        if (matches.length !== 1) throw new Error('Rollback array entry changed or ambiguous.');
        next = removeChild(next, array, matches[0]);
      }
      if (!old && at(path).children.length === 0) remove(path);
      return;
    }
    throw new Error(`Rollback JSON path changed: ${path.join('.')}`);
  }
  undo([], oldTree, newTree);
  return next;
}

export const CODEX_TRUST_NOTICE = 'Codex: open /hooks and trust the new DFWSC hooks (changed hooks are skipped until re-trusted).';

// ---- OpenCode Code Mode / automation guard ------------------------------------------------
// OpenCode's `execute` tool (Code Mode) can schedule shell commands through tools.automation, which
// the plugin's shell hook never sees. Turning it off takes BOTH keys: `tools.execute: false` alone
// makes OpenCode expose automation_* as direct tools, and `automations: false` alone leaves execute.

export const OPENCODE_CONFIG = 'opencode.json';
/** Other places OpenCode reads project config from; inspected for conflicting values, never written. */
export const OPENCODE_OTHER_CONFIGS = { jsonc: 'opencode.jsonc', dotted: '.opencode/opencode.json' };
export const OPENCODE_ENV_OVERRIDES = ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT'];
export const OPENCODE_OWNED = ['automations', 'tools', 'tools.execute'];
const BYPASS = 'The execute/automation bypass stays open until this is fixed.';

const desiredOpenCode = () => ({ automations: false, tools: { execute: false } });

/** Problems that make the file's effective config leave Code Mode or automations on: [] when none. */
function openCodeProblems(value) {
  const problems = [];
  if (value.automations !== undefined && value.automations !== false) {
    problems.push(`"automations" is ${JSON.stringify(value.automations)}, expected false`);
  }
  if (value.tools !== undefined) {
    if (typeof value.tools !== 'object' || value.tools === null || Array.isArray(value.tools)) {
      problems.push('"tools" is not an object');
    } else if (value.tools.execute !== undefined && value.tools.execute !== false) {
      problems.push(`"tools.execute" is ${JSON.stringify(value.tools.execute)}, expected false`);
    }
  }
  return problems;
}

const openCodeConflict = (name, problems) => ({
  ok: false,
  reason: `${name}: ${problems.join('; ')}. DFWSC needs "automations": false and "tools": {"execute": false}; set them by hand, then re-run init. ${BYPASS}`,
});

/** Strict-JSON object parse for inspection: { value } or { problem }. */
function readOpenCode(text, name) {
  const value = parse(text);
  if (!value) return { problem: `${name} is not strict JSON (invalid syntax or comments), so its automation settings cannot be checked. ${BYPASS}` };
  const dup = duplicateKey(parseTree(text));
  if (dup !== null) return { problem: `${name} has a duplicate JSON key "${dup}", which parsers read differently. ${BYPASS}` };
  return { value };
}

/**
 * Checks a location we never write (.opencode/opencode.json): { ok: true } or { ok: false, reason }.
 * Any value other than false for automations / tools.execute, or a file we cannot read strictly, conflicts.
 */
export function checkOpenCodeConfig(text, name) {
  const read = readOpenCode(text, name);
  if (read.problem) return { ok: false, reason: read.problem };
  const problems = openCodeProblems(read.value);
  return problems.length ? openCodeConflict(name, problems) : { ok: true };
}

/** A root opencode.jsonc (comments allowed) is never edited, so it is always a conflict. */
export const openCodeJsoncConflict = (name = OPENCODE_OTHER_CONFIGS.jsonc) => ({
  ok: false,
  reason: `${name} exists; DFWSC does not edit JSONC. Add "automations": false and "tools": {"execute": false} to it by hand, then re-run init. ${BYPASS}`,
});

/**
 * text: current opencode.json content or null. Returns { ok, text, changed, createdFile, created }
 * or { ok: false, reason }. `created` lists the keys this call added ("automations", "tools", "tools.execute").
 */
export function mergeOpenCodeConfig(text, name = OPENCODE_CONFIG) {
  if (text === null) {
    return { ok: true, text: `${JSON.stringify(desiredOpenCode(), null, 2)}\n`, changed: true, createdFile: true, created: [...OPENCODE_OWNED] };
  }
  const read = readOpenCode(text, name);
  if (read.problem) return { ok: false, reason: read.problem };
  const problems = openCodeProblems(read.value);
  if (problems.length) return openCodeConflict(name, problems);
  const style = detectStyle(text);
  const created = [];
  let next = text;
  if (read.value.automations === undefined) {
    next = insertChild(next, parseTree(next), 'automations', false, style);
    created.push('automations');
  }
  if (read.value.tools === undefined) {
    next = insertChild(next, parseTree(next), 'tools', { execute: false }, style);
    created.push('tools', 'tools.execute');
  } else if (read.value.tools.execute === undefined) {
    next = insertChild(next, member(parseTree(next), 'tools').node, 'execute', false, style);
    created.push('tools.execute');
  }
  return { ok: true, text: next, changed: next !== text, createdFile: false, created };
}

/**
 * Removes only keys the manifest says we added AND that still hold our value; `tools` only when we
 * created it and it is now empty. Returns { ok, text|null (delete), changed, warnings } or { ok: false, reason }.
 */
export function unmergeOpenCodeConfig(text, { createdFile = false, created = [], name = OPENCODE_CONFIG } = {}) {
  const read = readOpenCode(text, name);
  if (read.problem) return { ok: false, reason: read.problem };
  const owned = new Set(created);
  const warnings = [];
  let next = text;
  const drop = (container, key) => {
    const node = container(parseTree(next));
    next = removeChild(next, node, node.children.indexOf(member(node, key)));
  };
  const ours = (key, current) => {
    if (!owned.has(key)) return false;
    if (current === false) return true;
    warnings.push(`Left ${key.split('.').pop()} in ${name}: it no longer holds the value DFWSC set (false), so it is yours now.`);
    return false;
  };
  const tools = member(parseTree(next), 'tools')?.node;
  if (tools?.t === 'object' && member(tools, 'execute') && ours('tools.execute', read.value.tools?.execute)) {
    drop((root) => member(root, 'tools').node, 'execute');
  }
  const toolsAfter = member(parseTree(next), 'tools')?.node;
  if (owned.has('tools') && toolsAfter?.t === 'object' && toolsAfter.children.length === 0) {
    drop((root) => root, 'tools');
  }
  if (member(parseTree(next), 'automations') && ours('automations', read.value.automations)) {
    drop((root) => root, 'automations');
  }
  if (createdFile && parseTree(next).children.length === 0) return { ok: true, text: null, changed: true, warnings };
  return { ok: true, text: next, changed: next !== text, warnings };
}

/** Health of the root opencode.json: { status: 'ok' | 'missing' | 'conflicting', detail }. */
export function inspectOpenCodeConfig(text, name = OPENCODE_CONFIG) {
  if (text === null) return { status: 'missing', detail: `${name} missing; automations and Code Mode are not disabled` };
  const read = readOpenCode(text, name);
  if (read.problem) return { status: 'conflicting', detail: read.problem };
  const problems = openCodeProblems(read.value);
  if (problems.length) return { status: 'conflicting', detail: `${name}: ${problems.join('; ')}. ${BYPASS}` };
  const missing = [];
  if (read.value.automations !== false) missing.push('"automations": false');
  if (read.value.tools?.execute !== false) missing.push('"tools": {"execute": false}');
  return missing.length
    ? { status: 'missing', detail: `${name} lacks ${missing.join(' and ')}; re-run init` }
    : { status: 'ok', detail: 'automations and Code Mode are disabled' };
}
