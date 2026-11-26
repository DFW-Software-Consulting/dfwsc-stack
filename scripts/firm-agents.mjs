import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = resolve(dirname(fileURLToPath(import.meta.url)), '../methods/dfwsc-firm');
export const agentRoles = () => { try { return readdirSync(resolve(folder, 'agents')).filter(f => /^[a-z0-9-]+\.md$/.test(f)).map(f => f.slice(0, -3)); } catch { return []; } };
const dirs = { claude: '.claude/agents', opencode: '.opencode/agents' };
// read: no edit tools or shell; run: shell but no edit tools (a shell command can still write files); edit: both.
const tools = { read: 'Read, Glob, Grep', run: 'Read, Glob, Grep, Bash', edit: 'Read, Glob, Grep, Write, Edit, Bash' };
const denies = { read: ['edit', 'bash', 'task'], run: ['edit', 'task'], edit: ['task'] };
const models = { small: 'haiku', standard: 'sonnet' };

// Neutral sources rendered per host. Permissions only narrow what an agent can do; nothing is granted.
export function agentFiles(host) {
  if (!dirs[host]) return [];
  const rules = readFileSync(resolve(folder, 'agent-rules.md'), 'utf8').trim();
  return agentRoles().sort().map(role => {
    const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(resolve(folder, 'agents', `${role}.md`), 'utf8').replace(/\r\n/g, '\n'));
    const meta = Object.fromEntries(head.split('\n').map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]));
    const front = host === 'claude'
      ? [`name: dfwsc-${role}`, `description: ${meta.description}`, `tools: ${tools[meta.access]}`, `model: ${models[meta.tier]}`]
      : [`description: ${meta.description}`, 'mode: subagent', 'permission:', ...denies[meta.access].map(key => `  ${key}: deny`)];
    return [`${dirs[host]}/dfwsc-${role}.md`, Buffer.from(`---\n${front.join('\n')}\n---\n\n${body.trim()}\n\n${rules}\n`)];
  });
}
