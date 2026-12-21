import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const API = 'https://api.github.com';
const MAX_FILES = 1000;
const MAX_COMPARE_FILES = 300;
const COMPARE_PAGE_SIZE = 100;

function parseJson(path, label) {
  try { return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) { throw new Error(`${label} is invalid: ${error.message}`); }
}
function safeConfig(config) {
  if (config?.schemaVersion !== 1 || !Array.isArray(config.upstreams)) throw new Error('upstreams.json has an unsupported schema.');
  for (const item of config.upstreams) {
    if (!/^[a-z0-9-]+$/.test(item.id) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(item.repository)) throw new Error(`Invalid upstream configuration for ${item.id ?? 'unknown'}.`);
    if (!['cyc', 'craft'].includes(item.kind)) throw new Error(`Unsupported upstream kind for ${item.id}.`);
    if (!Array.isArray(item.watchedPaths) || !Array.isArray(item.localMappings)) throw new Error(`Paths and mappings must be arrays for ${item.id}.`);
  }
  return config;
}
function pathMatches(path, watched) {
  if (!watched.length) return true;
  return watched.some((prefix) => typeof prefix === 'string' && prefix && (path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)));
}
function mapPath(path, mappings) {
  for (const mapping of mappings) {
    if (mapping && typeof mapping.upstream === 'string' && typeof mapping.local === 'string' && (path === mapping.upstream || path.startsWith(`${mapping.upstream.replace(/\/$/, '')}/`))) {
      return `${mapping.local.replace(/\/$/, '')}${path.slice(mapping.upstream.replace(/\/$/, '').length)}`;
    }
  }
  return null;
}
function request(fetchImpl, path, token, { signal, headers = {}, withHeaders = false, phase = null } = {}) {
  const url = `${API}${path}`;
  return fetchImpl(url, { redirect: 'manual', signal, headers: {
    accept: 'application/vnd.github+json', 'user-agent': 'dfwsc-stack-upstream-watch', ...headers,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  }}).then(async (response) => {
    if (response.status >= 300 && response.status < 400) throw new Error('redirect-not-allowed');
    const body = await response.text();
    let value; try { value = body ? JSON.parse(body) : null; } catch { value = null; }
    if (!response.ok) {
      const error = new Error(response.status === 429 || (response.status === 403 && (response.headers.get('retry-after') || response.headers.get('x-ratelimit-remaining') === '0')) ? 'rate-limit' : response.status === 401 || response.status === 403 ? 'auth' : response.status === 404 ? 'not-found' : `http-${response.status}`);
      error.httpStatus = response.status;
      error.rateReset = response.headers.get('x-ratelimit-reset') || null;
      error.detail = typeof value?.message === 'string' ? value.message.slice(0, 200) : null;
      error.requestPath = path;
      error.phase = phase;
      throw error;
    }
    return withHeaders ? { value, headers: response.headers } : value;
  });
}
function errorResult(item, error) {
  const kind = error.message === 'auth' ? 'auth-error' : error.message === 'rate-limit' ? 'rate-limit' : error.message === 'not-found' ? 'unavailable' : 'unavailable';
  const reason = error.name === 'AbortError'
    ? 'timeout'
    : item.kind === 'craft' && error.phase === 'compare' && (error.httpStatus === 404 || error.httpStatus === 409)
      ? 'compare-diverged-or-not-found'
      : error.httpStatus === 404
        ? 'not-found'
        : error.message === 'auth' || error.httpStatus === 403
          ? 'auth-unavailable'
          : undefined;
  return {
    id: item.id, repository: item.repository, state: kind,
    ...(reason ? { reason } : {}),
    ...(error.requestPath ? { requestPath: error.requestPath } : {}),
    ...(error.phase ? { phase: error.phase } : {}),
    ...(error.rateReset ? { rateReset: error.rateReset } : {}),
  };
}
function timeoutSignal(timeoutMs, clock) {
  const controller = new AbortController();
  const timer = (clock?.setTimeout ?? setTimeout)(() => controller.abort(), timeoutMs);
  return { signal: controller.signal, clear: () => (clock?.clearTimeout ?? clearTimeout)(timer) };
}
function filesFor(compare, item) {
  const files = Array.isArray(compare?.files) ? compare.files : [];
  const total = files.length;
  const selected = files.filter((file) => pathMatches(file.filename, item.watchedPaths) || (file.previous_filename && pathMatches(file.previous_filename, item.watchedPaths)));
  const output = selected.slice(0, MAX_FILES).map((file) => ({
    filename: mapPath(file.filename, item.localMappings) ?? file.filename,
    ...(file.previous_filename ? { previous_filename: mapPath(file.previous_filename, item.localMappings) ?? file.previous_filename } : {}),
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    changes: file.changes,
  }));
  return { files: output.sort((a, b) => a.filename.localeCompare(b.filename)), total, ...(total > MAX_FILES ? { partial: true } : {}) };
}
async function compareAll(fetchImpl, path, token, timer) {
  const separator = path.includes('?') ? '&' : '?';
  const requestPath = `${path}${separator}per_page=${COMPARE_PAGE_SIZE}`;
  const response = await request(fetchImpl, requestPath, token, { ...timer, withHeaders: true, phase: 'compare' });
  const files = response.value?.files;
  const hasNextPage = response.headers?.get?.('link')?.match(/;\s*rel=(?:"next"|'next'|next)(?:\s*[,]|$)/i);
  return { files: Array.isArray(files) ? files : [], partial: !Array.isArray(files) || files.length >= COMPARE_PAGE_SIZE || Boolean(hasNextPage) };
}
async function inspect(item, baseline, options) {
  const tokenName = item.kind === 'craft' ? 'CRAFTSTACK_GITHUB_TOKEN' : null;
  const token = tokenName ? options.env?.[tokenName] : null;
  if (item.kind === 'craft' && !token) return { id: item.id, repository: item.repository, state: 'auth-error', reason: 'missing-token' };
  const timer = timeoutSignal(options.timeoutMs ?? 10000, options.clock);
  try {
    if (item.kind === 'cyc') {
      const [releases, tags] = await Promise.all([
        request(options.fetchImpl, `/repos/${item.repository}/releases?per_page=20`, null, { ...timer, phase: 'releases' }),
        request(options.fetchImpl, `/repos/${item.repository}/tags?per_page=20`, null, { ...timer, phase: 'tags' }),
      ]);
      const latestRelease = Array.isArray(releases) && releases[0] ? { tag: releases[0].tag_name, id: releases[0].id } : null;
      const tagMetadata = await Promise.all((Array.isArray(tags) ? tags : []).map((tag) => request(
        options.fetchImpl,
        `/repos/${item.repository}/commits/${encodeURIComponent(tag.name)}`,
        null,
        { ...timer, phase: 'tag-commit' },
      ).then((commit) => ({
        tag: tag.name,
        sha: commit?.sha ?? tag.commit?.sha,
        date: commit?.commit?.committer?.date ?? commit?.commit?.author?.date ?? '',
      }))));
      const latestTag = tagMetadata.sort((a, b) => b.date.localeCompare(a.date) || a.tag.localeCompare(b.tag))[0]
        ? (({ tag, sha }) => ({ tag, sha }))(tagMetadata[0])
        : null;
      const value = { release: latestRelease, tag: latestTag };
      if (!baseline) return { id: item.id, repository: item.repository, state: 'baseline-required', ...value };
      const changed = JSON.stringify(value) !== JSON.stringify({ release: baseline.release ?? null, tag: baseline.tag ?? null });
      return { id: item.id, repository: item.repository, state: changed ? 'changed' : 'unchanged', ...value };
    }
    if (!baseline?.sha) {
      const commits = await request(options.fetchImpl, `/repos/${item.repository}/commits?per_page=1`, token, { ...timer, phase: 'commits' });
      const sha = commits?.[0]?.sha;
      return { id: item.id, repository: item.repository, state: 'baseline-required', sha };
    }
    const commits = await request(options.fetchImpl, `/repos/${item.repository}/commits?per_page=1`, token, { ...timer, phase: 'commits' });
    const sha = commits?.[0]?.sha;
    if (!sha) throw new Error('malformed-response');
    if (sha === baseline.sha) return { id: item.id, repository: item.repository, state: 'unchanged', sha };
    const compare = await compareAll(options.fetchImpl, `/repos/${item.repository}/compare/${encodeURIComponent(baseline.sha)}...${encodeURIComponent(sha)}`, token, timer);
      const detail = filesFor(compare, item);
      const ignored = detail.files.length === 0;
      const state = compare.partial ? 'partial' : ignored ? 'unchanged' : 'changed';
      return { id: item.id, repository: item.repository, state, previous: baseline.sha, sha, ...detail, ...(ignored ? { reason: 'ignored-paths', ignoredFiles: detail.total } : {}), ...(compare.partial ? { partial: true, partialReason: 'compare-file-cap-or-malformed' } : {}) };
  } catch (error) {
    return errorResult(item, error);
  } finally { timer.clear(); }
}
function load(options) {
  const cwd = resolve(options.cwd ?? process.cwd());
  const configPath = options.configPath ?? join(cwd, '.github/upstreams.json');
  const config = safeConfig(parseJson(configPath, 'upstreams.json'));
  const baselineValue = options.baselinePath ?? config.baselinePath ?? '.dfwsc/upstream-baseline.json';
  if (typeof baselineValue !== 'string' || isAbsolute(baselineValue) || /^[A-Za-z]:[\\/]/.test(baselineValue) || baselineValue.split(/[\\/]+/).includes('..')) {
    throw new Error('upstream baselinePath must be target-relative and cannot be absolute or contain ..');
  }
  const baselinePath = resolve(cwd, baselineValue);
  let baseline = null;
  if (existsSync(baselinePath)) baseline = parseJson(baselinePath, 'upstream baseline');
  if (baseline !== null && (baseline?.schemaVersion !== 1 || typeof baseline.upstreams !== 'object' || Array.isArray(baseline.upstreams))) throw new Error('upstream baseline is invalid: unsupported schema.');
  return { cwd, config, baseline, baselinePath };
}
export async function inspectUpstreams(options = {}) {
  const loaded = load(options);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable.');
  const results = [];
  for (const item of loaded.config.upstreams) results.push(await inspect(item, loaded.baseline?.upstreams?.[item.id] ?? null, { ...options, fetchImpl, env: options.env ?? process.env }));
  results.sort((a, b) => a.id.localeCompare(b.id));
  return { schemaVersion: 1, command: options.command ?? 'status', results };
}
export async function advanceBaseline(options = {}) {
  const loaded = load(options);
  const report = await inspectUpstreams({ ...options, command: 'diff' });
  const failed = report.results.some((result) => ['auth-error', 'rate-limit', 'unavailable'].includes(result.state));
  if (failed) throw new Error('Cannot advance baseline while an upstream is unavailable or authentication is failing.');
      if (report.results.some((result) => result.state === 'partial' || result.partial)) throw new Error('Cannot advance baseline from a partial upstream comparison.');
  const upstreams = Object.fromEntries(report.results.map((result) => [result.id, Object.fromEntries(['release', 'tag', 'sha'].filter((key) => result[key] !== undefined).map((key) => [key, result[key]]))]));
  const path = loaded.baselinePath;
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify({ schemaVersion: 1, upstreams }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
  return { ...report, advanced: true };
}
export function markdown(report) {
  const escape = (value) => String(value ?? '').replaceAll('\\', '\\\\').replaceAll('|', '\\|').replaceAll('\r', '\\r').replaceAll('\n', '\\n');
  const detail = (result) => {
    const values = [];
    for (const key of ['sha', 'previous', 'reason', 'partial', 'rateReset', 'ignoredFiles']) {
      if (result[key] !== undefined) values.push(`${key}=${escape(result[key])}`);
    }
    for (const key of ['release', 'tag']) {
      if (result[key] !== undefined) values.push(`${key}=${escape(typeof result[key] === 'object' ? JSON.stringify(result[key]) : result[key])}`);
    }
    const filenames = (result.files ?? []).map((file) => file.filename).filter((filename) => typeof filename === 'string').sort().slice(0, 20);
    if (filenames.length) values.push(`files=${escape(filenames.join(','))}`);
    return values.join('; ');
  };
  const rows = report.results.map((result) => `| ${escape(result.id)} | ${escape(result.state)} | ${escape(result.repository)} | ${detail(result)} |`).join('\n');
  return `## Upstream watch\n\n| Upstream | State | Repository | Details |\n| --- | --- | --- | --- |\n${rows}\n`;
}
