// Static reading of one OpenCode V2 agent file's permission rules, used by the distribution
// check and tests. It mirrors the documented semantics (ordered rules, whole-value
// `*`/`?` wildcards, last match wins, no match means `ask`, an agent's rules are
// appended after the base allow-all).
//
// Limits: it reads only this file. It does not model global or project config rules,
// `agents.<id>` overlays, policies, saved approvals, or how a running OpenCode merges any
// of them, and it does not prove which tools a resource check covers (for example, `grep`
// is checked against its pattern, not the files it searches). Runtime behavior must be
// observed separately before it is claimed.

const unquote = (value) => {
  const text = value.trim();
  const quoted = /^(["'])(.*)\1$/.exec(text);
  return quoted ? quoted[2] : text;
};

/** Parse the `permissions:` list from an agent's YAML frontmatter (action/resource/effect entries only). */
export function agentPermissions(markdown) {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  if (!front) throw new Error('Agent file has no frontmatter.');
  const lines = front[1].split('\n');
  const start = lines.findIndex((line) => /^permissions:\s*$/.test(line));
  if (start === -1) return [];
  const rules = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const item = /^\s+-\s+(\w+):\s*(.*)$/.exec(line);
    const field = item ?? /^\s+(\w+):\s*(.*)$/.exec(line);
    if (!field) {
      if (line.trim()) throw new Error(`Unrecognized permission line: ${line}`);
      continue;
    }
    if (item) rules.push({});
    if (!rules.length) throw new Error(`Permission field outside a rule: ${line}`);
    rules.at(-1)[field[1]] = unquote(field[2]);
  }
  for (const rule of rules) {
    if (Object.keys(rule).sort().join() !== 'action,effect,resource' || !['allow', 'deny', 'ask'].includes(rule.effect)) {
      throw new Error(`Malformed permission rule: ${JSON.stringify(rule)}`);
    }
  }
  return rules;
}

const wildcard = (pattern, value) => new RegExp(
  `^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`,
  's',
).test(value);

const BASE = [{ action: '*', resource: '*', effect: 'allow' }];

/** Effective effect of `rules` (appended after the base policy) for one action/resource pair. */
export function permissionEffect(rules, action, resource) {
  let effect = 'ask';
  for (const rule of [...BASE, ...rules]) {
    if (wildcard(rule.action, action) && wildcard(rule.resource, resource)) effect = rule.effect;
  }
  return effect;
}

// Probes for a read/search-only reviewer. Each is [action, resource, required effect].
export const REVIEWER_PROBES = [
  ['read', 'src/index.js', 'allow'],
  ['read', '.env.example', 'allow'],
  ['glob', '**/*.ts', 'allow'],
  ['grep', 'TODO', 'allow'],
  ['read', '.env', 'deny'],
  ['read', 'config/.env.production', 'deny'],
  ['edit', 'src/index.js', 'deny'],
  ['shell', 'git push origin feature', 'deny'],
  ['shell', 'gh pr create', 'deny'],
  ['shell', 'ls', 'deny'],
  ['subagent', 'dfwsc-reviewer', 'deny'],
  ['subagent', 'general', 'deny'],
  ['question', '*', 'deny'],
  ['skill', 'dfwsc-ship', 'deny'],
  ['webfetch', 'https://example.com/', 'deny'],
  ['websearch', 'query', 'deny'],
  ['external_directory', '/tmp/*', 'deny'],
  ['execute', '*', 'deny'],
  ['github_create_pull_request', '*', 'deny'],
  ['custom-server_write', '*', 'deny'],
  ['opencode_read_mcp_resource', 'server:uri', 'deny'],
  ['generate_image', 'provider/model', 'deny'],
];

const REVIEWER_ACTIONS = ['read', 'glob', 'grep'];
// Only these top-level keys may appear. Anything else (V1 `permission`/`tools` blocks, a model or
// provider pin, or an unknown key) could change the policy in ways this static check cannot see.
const REVIEWER_KEYS = ['description', 'mode', 'permissions', 'model', 'tier', 'preset', 'fallback'];

/** Top-level frontmatter keys that are not plain description/mode/permissions. */
export function reviewerFrontmatterProblems(markdown) {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  if (!front) return ['missing frontmatter'];
  const keys = front[1].split('\n').map((line) => /^([^\s#][^:]*):/.exec(line)?.[1]).filter(Boolean);
  // A repeated key is ambiguous YAML (parsers differ on which one wins), so fail closed.
  const duplicates = [...new Set(keys.filter((key, index) => keys.indexOf(key) !== index))]
    .map((key) => `duplicate frontmatter key ${key}`);
  const problems = keys
    .filter((key) => !REVIEWER_KEYS.includes(key))
    .map((key) => (['provider', 'variant'].includes(key)
      ? `pins ${key}; routing belongs in personal configuration`
      : `unsupported frontmatter key ${key}`));
  const model = /^model:\s*(.+)$/m.exec(front[1])?.[1]?.trim();
  if (model && model !== 'Sonnet') problems.push('pins model; routing belongs in personal configuration');
  const tier = /^tier:\s*(.+)$/m.exec(front[1])?.[1]?.trim();
  if (tier && tier !== 'standard') problems.push('tier must be standard for dfwsc-reviewer');
  return [...duplicates, ...problems];
}

/** Returns a list of problems (empty when the rules give a read/search-only reviewer). */
export function reviewerPolicyProblems(rules) {
  const problems = [];
  if (!rules.length || rules[0].action !== '*' || rules[0].resource !== '*' || rules[0].effect !== 'deny') {
    problems.push('first rule must be a default deny of every action');
  }
  // Any rule that can leave an action not denied (allow or ask) must name an allowlisted action
  // exactly; probes alone would miss a rule scoped to an unprobed resource.
  for (const rule of rules.slice(1)) {
    if (rule.effect !== 'deny' && !REVIEWER_ACTIONS.includes(rule.action)) {
      problems.push(`${rule.effect === 'ask' ? 'asks for' : 'allows'} ${rule.action} ${rule.resource}`);
    }
  }
  for (const [action, resource, expected] of REVIEWER_PROBES) {
    const actual = permissionEffect(rules, action, resource);
    if (actual !== expected) problems.push(`${action} ${resource}: expected ${expected}, got ${actual}`);
  }
  return problems;
}
