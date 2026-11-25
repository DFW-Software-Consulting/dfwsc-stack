import { BRAND_PATTERNS } from './map.mjs';

export function isKept(path, keep) {
  return keep.some(pattern => (pattern.endsWith('/**') ? path.startsWith(pattern.slice(0, -2)) : path === pattern));
}

// Returns [{ path, where, token, kind, line }] for every unclassified name token in `text`.
export function scanText(path, text, where) {
  const found = [];
  for (const { name, re, allowed } of BRAND_PATTERNS) {
    for (const match of text.matchAll(new RegExp(re.source, re.flags))) {
      if (allowed?.includes(match[0])) continue;
      const line = where === 'path' ? 0 : text.slice(0, match.index).split('\n').length;
      found.push({ path, where, kind: name, token: match[0], line });
    }
  }
  return found;
}

// entries: [{ path, text }] with text === null for binary files (only the path is scanned).
export function auditEntries(entries, keep) {
  const findings = [];
  for (const { path, text } of entries) {
    if (isKept(path, keep)) continue;
    findings.push(...scanText(path, path, 'path'));
    if (text !== null) findings.push(...scanText(path, text, 'content'));
  }
  return findings;
}

export function formatFindings(findings, limit = 40) {
  const lines = findings.slice(0, limit).map(f => `  ${f.path}${f.line ? ':' + f.line : ''} [${f.where}] ${f.kind}: ${JSON.stringify(f.token)}`);
  if (findings.length > limit) lines.push(`  ... and ${findings.length - limit} more`);
  return lines.join('\n');
}
