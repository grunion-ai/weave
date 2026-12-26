#!/usr/bin/env node
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Weave } from '../src/engine.js';
import { openSecurityCitations } from './changelog-fold.mjs';
import { ARTICLE, fetchTerms, parseTerms, redact } from './private-terms.mjs';

const KEPT_DOMAINS = new Set(['grunion.ai']);
const HELD_AREAS = new Set(['Auth']);
const TABLES = { issues: 'Development/Issue', features: 'Development/Feature', releases: 'Development/Release' };

export const scrub = (text) => String(text)
  .replace(/\/Users\/[^/\s`'"]+(?=\/|\b)/g, '~')
  .replace(/[\w.+-]+@([\w-]+(?:\.[\w-]+)*\.[a-z]{2,})/gi, (m, domain) => (KEPT_DOMAINS.has(domain.toLowerCase()) ? m : '<email removed>'));

const scrubValue = (v, terms) => (typeof v === 'string' ? redact(scrub(v), terms) : Array.isArray(v) ? v.map((x) => scrubValue(x, terms)) : v);
export const scrubRow = (row, terms = []) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, scrubValue(v, terms)]));

const areaOf = (e) => e.fields.Area ?? null;
const isSecurity = (e) => areaOf(e) === 'Security' || /\bsecurity finding\b/i.test(e.name);
const newerThan = (name, version) => {
  const [a, b] = [name, version].map((v) => v.replace(/^v/, '').split('.').map(Number));
  const i = a.findIndex((n, at) => n !== b[at]);
  return i >= 0 && a[i] > b[i];
};
export const heldName = (e) => `Issue #${e.publicId}: details held until a fix ships`;
export function heldIssues(tracker, { version, previous = null, terms = [] }) {
  const fixedBy = (releases) => new Set(releases.flatMap((r) => (r.fields.Fixes ?? []).map((x) => x.name ?? x)));
  const shipped = fixedBy(tracker.releases);
  const shipsNow = fixedBy(tracker.releases.filter((r) => r.name === `v${version}`));
  const before = previous?.issues ?? [];
  const wasHeld = new Set(before.filter((i) => i.held).map((i) => i.name));
  const wasNamed = new Set(before.filter((i) => i.status === 'Fixed' && !i.held).map((i) => i.name));
  return new Set(tracker.issues.filter((e) => {
    if (!isSecurity(e) && !HELD_AREAS.has(areaOf(e)) && areaOf(e)) return false;
    if (e.fields.Status !== 'Fixed') return true;
    if (shipsNow.has(e.name) || wasNamed.has(scrubValue(e.name, terms))) return false;
    return wasHeld.has(heldName(e)) || !shipped.has(e.name);
  }));
}

export function readFileTracker(source) {
  const w = new Weave({ path: source });
  try {
    if (w.state.meta.name !== 'weave') throw new Error(`${source} is the '${w.state.meta.name}' workspace, not the canonical weave docs workspace`);
    const read = (qualified) => {
      const db = w.listTables().find((t) => `${w.getSpace(t.spaceId)?.name}/${t.name}` === qualified);
      if (!db) throw new Error(`No ${qualified} table in ${source}`);
      return w.listEntities(db.id).map((e) => ({ ...w.readEntity(e.id), publicId: e.publicId }));
    };
    return Object.fromEntries(Object.entries(TABLES).map(([k, q]) => [k, read(q)]));
  } finally {
    w.store.close?.();
  }
}

export function readFileTerms(source) {
  const w = new Weave({ path: source });
  try {
    const db = w.listTables().find((t) => `${w.getSpace(t.spaceId)?.name}/${t.name}` === ARTICLE.table);
    const article = db && w.listEntities(db.id).find((e) => w.entityName(e) === ARTICLE.name);
    if (!article) throw new Error(`No ${ARTICLE.name} article in ${source}`);
    return parseTerms(w.readEntity(article.id).docs?.Description);
  } finally {
    w.store.close?.();
  }
}

export async function readHttpTracker(base, token, { fetchImpl = fetch, pageSize = 500, timeoutMs = 30_000 } = {}) {
  const url = new URL(base);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
      || (token && url.protocol !== 'https:' && !loopback)) throw new Error('Unsafe tracker URL');
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) throw new Error('Invalid tracker pagination page size');
  const root = url.href.replace(/\/+$/, '');
  const headers = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const call = async (path, init = {}) => {
    const res = await fetchImpl(`${root}${path}`, { ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`${root}${path} answered ${res.status}`);
    return res.json();
  };
  const ws = await call('/api/workspace');
  if (ws.name !== 'weave') throw new Error(`${root} is the '${ws.name}' workspace, not the canonical weave docs workspace`);
  const read = async (qualified) => {
    const items = [];
    const ids = new Set();
    let total;
    for (;;) {
      const offset = items.length;
      const page = await call(`/api/tables/${encodeURIComponent(qualified)}/query`, { method: 'POST', body: JSON.stringify({ limit: pageSize, offset }) });
      if (!page || !Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < 0
          || (total !== undefined && page.total !== total) || items.length + page.items.length > page.total
          || (!page.items.length && items.length < page.total)) throw new Error(`Invalid tracker pagination for ${qualified}`);
      for (const item of page.items) {
        if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id)) throw new Error(`Invalid tracker pagination identity for ${qualified}`);
        ids.add(item.id);
      }
      total = page.total;
      items.push(...page.items);
      if (items.length === total) return items;
    }
  };
  const out = {};
  for (const [k, q] of Object.entries(TABLES)) out[k] = await read(q);
  return out;
}

const hideNames = (text, unnamed) => [...unnamed].reduce((t, [name, shown]) => t.split(name).join(shown), text);
const rows = (items, fields, { relations = [], notes = false, terms = [], held = new Set(), unnamed = new Map() } = {}) => items
  .filter((e) => e.name)
  .map((e) => {
    if (held.has(e)) return { name: heldName(e), status: e.fields.Status, held: true };
    const row = { name: e.name };
    for (const f of fields) if (e.fields[f] != null && e.fields[f] !== '') row[f.toLowerCase()] = e.fields[f];
    for (const r of relations) {
      const linked = (e.fields[r] ?? []).map((x) => x.name ?? x).filter((name) => name && !unnamed.has(name));
      if (linked.length) row[r.toLowerCase()] = linked;
    }
    const doc = notes ? hideNames(e.docs?.Description ?? '', unnamed) : '';
    if (doc) row.description = doc;
    return scrubRow(row, terms);
  });

export function buildManifest(tracker, { version, generatedAt, fragments = [], previous = null, warn = () => {}, terms = [] }) {
  tracker = { ...tracker, releases: tracker.releases.filter((r) => !newerThan(r.name, version)) };
  const withheld = heldIssues(tracker, { version, previous, terms });
  const unnamed = new Map([...withheld].map((e) => [e.name, heldName(e)]));
  const manifest = {
    version,
    generatedAt,
    issues: rows(tracker.issues, ['Status', 'Severity', 'Symptom'], { terms, held: withheld }),
    features: rows(tracker.features, ['Status', 'Milestone'], { terms }),
    releases: rows(tracker.releases, ['Date', 'Commit'], { relations: ['Fixes', 'Ships'], notes: true, terms, unnamed }),
  };
  const held = new Map((previous?.releases ?? [])
    .filter((r) => (r.description ?? '').trim())
    .map((r) => [r.name, redact(hideNames(r.description, unnamed), terms)]));
  for (const r of manifest.releases) {
    if ((r.description ?? '').trim()) continue;
    if (r.name === `v${version}`) throw new Error(`Release ${r.name} has no notes — write them in the weave workspace first`);
    const kept = held.get(r.name);
    if (kept) r.description = kept;
    warn(kept
      ? `Release ${r.name} has no notes on the tracker. It is a historical row, so it does not block this export: the notes docs/development.json already carries are kept. Restore them on the tracker.`
      : `Release ${r.name} has no notes on the tracker and none in docs/development.json to keep. It is a historical row, so it does not block this export. Restore its notes on the tracker.`);
  }
  if (!manifest.releases.some((r) => r.name === `v${version}`)) {
    throw new Error(`No Development/Release row named v${version} — create it with notes before exporting`);
  }
  const issues = tracker.issues.map((r) => ({ number: r.publicId, name: r.name, status: r.fields.Status, held: isSecurity(r) }));
  const cited = openSecurityCitations(fragments, issues);
  if (cited.length) {
    throw new Error(`${cited.join('\n')}\nGive that work its own Issue or Feature row and cite it instead; the finding's number stays with the finding.`);
  }
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const { values: opts, positionals } = parseArgs({
    allowPositionals: true,
    options: { from: { type: 'string' }, 'token-env': { type: 'string' }, 'private-terms': { type: 'string' }, out: { type: 'string' } },
  });
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const epoch = Number(process.env.SOURCE_DATE_EPOCH);
  const generatedAt = new Date(Number.isFinite(epoch) && process.env.SOURCE_DATE_EPOCH ? epoch * 1000 : Date.now()).toISOString();
  const fragDir = join(root, 'changelog.d');
  const fragments = (existsSync(fragDir) ? readdirSync(fragDir).filter((n) => n.endsWith('.md')) : [])
    .map((name) => ({ name, text: readFileSync(join(fragDir, name), 'utf8') }));
  const out = opts.out ? resolve(opts.out) : join(root, 'docs', 'development.json');
  let manifest;
  try {
    const previous = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;
    if (opts['token-env'] && !opts.from) throw new Error('--token-env reads a bearer token for --from; pass --from <workspace base url>');
    if (opts['token-env'] && !process.env[opts['token-env']]) throw new Error(`--token-env ${opts['token-env']}: that variable is empty`);
    if (!opts.from && !positionals[0]) throw new Error('Nothing to export from. The canonical tracker is the source: node scripts/export-development.mjs --from https://weave.grunion.ai/w/weave --token-env WEAVE_TRACKER_TOKEN. ~/.weave/weave.db is a read copy and is only read when you pass it as an explicit path.');
    const tracker = opts.from
      ? await readHttpTracker(opts.from, opts['token-env'] ? process.env[opts['token-env']] : null)
      : readFileTracker(positionals[0]);
    const terms = opts['private-terms'] ? parseTerms(readFileSync(opts['private-terms'], 'utf8'))
      : opts.from ? await fetchTerms(opts.from, opts['token-env'] ? process.env[opts['token-env']] : null)
        : readFileTerms(positionals[0]);
    manifest = buildManifest(tracker, { terms, version: pkg.version, generatedAt, fragments, previous, warn: (line) => console.warn(line) });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  writeFileSync(out, JSON.stringify(manifest, null, 1) + '\n');
  console.log(`${out}: ${manifest.issues.length} issues, ${manifest.features.length} features, ${manifest.releases.length} releases (v${manifest.version})`);
}
