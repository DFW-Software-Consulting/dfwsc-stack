#!/usr/bin/env node
// Rebrand a vendored upstream tree: node tools/rebrand/rebrand.mjs <src> <out>
//   node tools/rebrand/rebrand.mjs --check <dir>   audit only
// Deterministic: the same <src> always gives the same <out> bytes. Exit 0 ok, 1 audit failed,
// 2 usage error or a targeted edit/drop that no longer matches.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditEntries, formatFindings } from './audit.mjs';
import { DROP_PATHS, REBRANDED_MARKER, RULES, TARGETED_EDITS, VENDOR_KEEP_LIST, VERBATIM } from './map.mjs';

class Stop extends Error {}
const sha = buffer => createHash('sha256').update(buffer).digest('hex');

export function applyRules(text) {
  return RULES.reduce((value, rule) => value.replace(rule.from, rule.to), text);
}

export function readTree(root) {
  const files = new Map();
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name === '.git') continue;
      const location = join(directory, entry.name);
      if (entry.isDirectory()) walk(location);
      else if (entry.isFile()) files.set(location.slice(root.length + 1).split('\\').join('/'), { data: readFileSync(location), exec: (statSync(location).mode & 0o111) !== 0 });
    }
  };
  walk(root);
  return files;
}

const asText = data => {
  if (data.includes(0)) return null;
  const text = data.toString('utf8');
  return Buffer.from(text, 'utf8').equals(data) ? text : null;
};

const RECORD = /([A-Za-z0-9_.\/-]+)@sha256:([0-9a-f]{64})/g;
const JSON_RECORD = /"([^"\n]+)":(\s*)"([0-9a-f]{64})"/g;

// Pure function: Map(path -> {data, exec}) in, { files, stats } out.
export function rebrandFiles(source) {
  const stats = { files: source.size, contentChanged: 0, renamed: 0, dropped: 0, edits: 0, hashesRefreshed: 0 };
  const rebranded = source.has(REBRANDED_MARKER);
  const drops = new Set();
  for (const path of DROP_PATHS) {
    if (source.has(path)) drops.add(path);
    else if (!rebranded) throw new Stop(`drop target missing: ${path}`);
  }
  const out = new Map(); // new path -> { data, exec, oldPath }
  for (const [oldPath, file] of source) {
    if (drops.has(oldPath)) { stats.dropped++; continue; }
    const path = applyRules(oldPath);
    if (path !== oldPath) stats.renamed++;
    if (out.has(path)) throw new Stop(`two files map to ${path}`);
    const text = VERBATIM.includes(oldPath) ? null : asText(file.data);
    let data = file.data;
    if (text !== null) {
      const next = applyRules(text);
      if (next !== text) data = Buffer.from(next, 'utf8');
    }
    out.set(path, { data, exec: file.exec, oldPath, text: text === null ? null : data.toString('utf8') });
  }
  for (const edit of TARGETED_EDITS) {
    const entry = out.get(edit.file);
    if (!entry || entry.text === null) throw new Stop(`targeted edit "${edit.name}": ${edit.file} not found`);
    if (entry.text.includes(edit.find)) {
      entry.text = entry.text.replace(edit.find, () => edit.replace);
      entry.data = Buffer.from(entry.text, 'utf8');
      stats.edits++;
    } else if (!(rebranded && entry.text.includes(edit.applied))) {
      throw new Stop(`targeted edit "${edit.name}" no longer matches ${edit.file}`);
    }
  }
  // Refresh recorded hashes: a record that was true against the source stays true. Records that
  // were already stale in the source are left as they are. Iterate because a record file can
  // itself be recorded by another record file.
  const oldHash = new Map([...source].map(([path, file]) => [path, sha(file.data)]));
  const refreshed = new Set();
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    const finalHash = new Map([...out].map(([path, entry]) => [path, sha(entry.data)]));
    const lookup = (recordedPath, hash) => {
      // recordedPath is already rebranded text; find its source path.
      const entry = out.get(recordedPath);
      if (!entry) return null;
      return oldHash.get(entry.oldPath) === hash ? finalHash.get(recordedPath) : null;
    };
    for (const [path, entry] of out) {
      if (entry.text === null || !/sha256|[0-9a-f]{64}/.test(entry.text)) continue;
      const swap = (all, recordedPath, hash, rebuild) => {
        const fresh = lookup(recordedPath, hash);
        if (fresh === null || fresh === hash) return all;
        refreshed.add(`${path} ${recordedPath}`);
        return rebuild(fresh);
      };
      const next = entry.text
        .replace(RECORD, (all, p, h) => swap(all, p, h, fresh => `${p}@sha256:${fresh}`))
        .replace(JSON_RECORD, (all, p, gap, h) => swap(all, p, h, fresh => `"${p}":${gap}"${fresh}"`));
      if (next !== entry.text) { entry.text = next; entry.data = Buffer.from(next, 'utf8'); changed = true; }
    }
    if (!changed) break;
    if (pass === 7) throw new Stop('hash refresh did not converge');
  }
  stats.hashesRefreshed = refreshed.size;
  for (const [, entry] of out) if (entry.text !== null && !entry.data.equals(source.get(entry.oldPath).data)) stats.contentChanged++;
  return { files: new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, e]) => [path, { data: e.data, exec: e.exec }])), stats };
}

export function auditTree(files, keep = VENDOR_KEEP_LIST) {
  return auditEntries([...files].map(([path, file]) => ({ path, text: asText(file.data) })), keep);
}

function writeTree(files, out) {
  for (const [path, file] of files) {
    const target = join(out, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.data);
    chmodSync(target, file.exec ? 0o755 : 0o644);
  }
}

function main(argv) {
  if (argv[0] === '--check' && argv.length === 2) {
    const findings = auditTree(readTree(argv[1]));
    if (findings.length) { console.error(`audit: ${findings.length} unclassified name token(s)\n${formatFindings(findings)}`); return 1; }
    console.log('audit: clean'); return 0;
  }
  if (argv.length !== 2 || argv[0].startsWith('--')) { console.error('usage: rebrand.mjs <src> <out> | --check <dir>'); return 2; }
  const [src, out] = argv;
  if (!existsSync(src)) { console.error(`source not found: ${src}`); return 2; }
  if (existsSync(out) && readdirSync(out).length) { console.error(`output directory must be empty: ${out}`); return 2; }
  let result;
  try { result = rebrandFiles(readTree(src)); } catch (error) {
    if (error instanceof Stop) { console.error(`rebrand stopped: ${error.message}`); return 2; }
    throw error;
  }
  writeTree(result.files, out);
  console.log(JSON.stringify(result.stats));
  const findings = auditTree(result.files);
  if (findings.length) { console.error(`audit: ${findings.length} unclassified name token(s)\n${formatFindings(findings)}`); return 1; }
  console.log('audit: clean');
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
