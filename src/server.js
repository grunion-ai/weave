import { createServer as createHttpServer } from 'node:http';
import { spawnSync, execFile } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, statSync, mkdirSync, renameSync, copyFileSync, mkdtempSync, writeFileSync, rmSync, createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { join, dirname, extname, basename } from 'node:path';
import { gzipSync, brotliCompress, constants as zlibConstants } from 'node:zlib';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Weave, WeaveError, detachHubRegistry } from './engine.js';
import { workspaceName, workspaceSlug, nameFromFile, hostSlugRefusal, slugTaken, slugOfHost } from './workspace-name.js';
import { createRequestHandler, decodePath, MAX_BODY_BYTES, errorBody, statusFor, COMPRESSIBLE } from './routes.js';
import { refuseOnDocs, ensureBugForm } from './forms.js';
import { createOidc, oidcFromEnv } from './oidc.js';
import { mailerFromEnv } from './mail-send.js';
import { sweepTrialMail, TRIAL_MAIL_EVERY } from './trial-mail.js';
import { billingFromEnv } from './billing.js';
import { createMinified } from './minify.js';
import { cloudStore, restore as restoreArchive, isEncrypted, inspect as inspectDb } from './backup.js';
import { armSchedules } from './schedule.js';

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
export const VERSION = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const gitOut = (...a) => {
  const r = spawnSync('git', ['-C', ROOT, ...a], { encoding: 'utf8', timeout: 4000 });
  return r.status === 0 ? r.stdout.trim() : null;
};
const BUILD = { head: gitOut('rev-parse', 'HEAD'), remote: gitOut('remote')?.split('\n')[0] || null, latest: null, contains: null, checkedAt: 0, disk: null, diskCheckedAt: 0 };
export function servingCommit(head, directory) {
  return /^[a-f0-9]{40}$/.test(head ?? '') ? head : /^c([a-f0-9]{40})$/.exec(basename(directory))?.[1] ?? null;
}
const SERVING_COMMIT = servingCommit(BUILD.head, ROOT);
function refreshLatest() {
  BUILD.checkedAt = Date.now();
  if (!BUILD.remote) return;
  execFile('git', ['-C', ROOT, 'ls-remote', BUILD.remote, 'main'], { encoding: 'utf8', timeout: 4000 },
    async (err, out) => {
      if (err) return;
      const latest = (out ?? '').split(/\s/)[0] || null;
      BUILD.contains = latest ? await headContains(ROOT, latest, BUILD.head) : null;
      BUILD.latest = latest;
    });
}
export function headContains(root, sha, head = 'HEAD') {
  return new Promise((resolve) => execFile('git', ['-C', root, 'merge-base', '--is-ancestor', sha, head],
    { timeout: 4000 }, (err) => resolve(!err)));
}
function diskHead() {
  if (Date.now() - BUILD.diskCheckedAt > 5000) {
    BUILD.diskCheckedAt = Date.now();
    BUILD.disk = gitOut('rev-parse', 'HEAD');
  }
  return BUILD.disk;
}
export function describeBuild({ head, disk = null, latest = null, contains = null }) {
  if (!head) return null;
  return {
    sha: head.slice(0, 7),
    ...(disk ? { diskSha: disk.slice(0, 7), stale: disk !== head } : {}),
    ...(latest ? { latestSha: latest.slice(0, 7), behind: latest !== head && contains !== true } : {}),
  };
}
let RELEASE = null;
export function armReleaseCheck(check) { RELEASE = check; }
export function buildInfo() {
  const release = RELEASE?.status() ?? null;
  if (!BUILD.head) return SERVING_COMMIT ? { ...release, servingSha: SERVING_COMMIT } : release;
  if (Date.now() - BUILD.checkedAt > 5 * 60 * 1000) refreshLatest();
  return { ...describeBuild({ head: BUILD.head, disk: diskHead(), latest: BUILD.latest, contains: BUILD.contains }), ...release, servingSha: BUILD.head };
}
export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

const GZIP_MIN = 1024;

export function acceptsCoding(header, coding) {
  const q = {};
  for (const part of String(header ?? '').toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map((x) => x.trim());
    if (!name) continue;
    const qp = params.find((x) => x.startsWith('q='));
    q[name] = qp ? Number(qp.slice(2)) : 1;
  }
  const v = q[coding] ?? q['*'];
  return v > 0;
}

export const acceptsGzip = (header) => acceptsCoding(header, 'gzip');

export const COMPRESSED_CACHE_BYTES = 16 * 1024 * 1024;

export function createByteCache(cap) {
  const entries = new Map();
  let bytes = 0;
  const drop = (key) => {
    bytes -= entries.get(key)?.length ?? 0;
    return entries.delete(key);
  };
  return {
    get(key) {
      const value = entries.get(key);
      if (value !== undefined) {
        entries.delete(key);
        entries.set(key, value);
      }
      return value;
    },
    set(key, value) {
      drop(key);
      const size = value?.length ?? 0;
      if (size > cap) return;
      entries.set(key, value);
      bytes += size;
      for (const old of entries.keys()) {
        if (bytes <= cap) break;
        drop(old);
      }
    },
    delete: drop,
    get size() { return entries.size; },
    get bytes() { return bytes; },
  };
}

function brotliLater(cache, key, body, size) {
  cache.set(key, null);
  const params = { [zlibConstants.BROTLI_PARAM_QUALITY]: 11, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: size };
  brotliCompress(body, { params }, (err, out) => (err ? cache.delete(key) : cache.set(key, out)));
}

export function gzipOutcome({ status, headers, body }, acceptEncoding, { cache = null, path = '' } = {}) {
  const type = headers['Content-Type'] ?? '';
  if (!COMPRESSIBLE.test(type) || headers['Content-Encoding']) return { headers, body };
  const vary = headers.Vary ? `${headers.Vary}, Accept-Encoding` : 'Accept-Encoding';
  const size = typeof body === 'string' ? Buffer.byteLength(body) : body?.length ?? 0;
  if (status !== 200 || size < GZIP_MIN) return { headers: { ...headers, Vary: vary }, body };
  const policy = headers['Cache-Control'] ?? '';
  const perRequest = /^text\/html/i.test(type) && /\bno-(?:cache|store)\b/.test(policy);
  const key = headers.ETag && !perRequest && !/\bprivate\b/.test(policy) && `${path} ${headers.ETag}`;
  if (key && cache && acceptsCoding(acceptEncoding, 'br')) {
    const br = cache.get(`br ${key}`);
    if (br) return { headers: { ...headers, Vary: vary, 'Content-Encoding': 'br' }, body: br };
    if (br === undefined) brotliLater(cache, `br ${key}`, body, size);
  }
  if (!acceptsGzip(acceptEncoding)) return { headers: { ...headers, Vary: vary }, body };
  let zipped = key && cache?.get(key);
  if (!zipped) {
    zipped = gzipSync(body);
    if (key && cache) cache.set(key, zipped);
  }
  return { headers: { ...headers, Vary: vary, 'Content-Encoding': 'gzip' }, body: zipped };
}

const etagMatches = (header, etag) => !!header && String(header).split(',').map((t) => t.trim().replace(/^W\//, '')).some((t) => t === '*' || t === etag.slice(2));

const API_PATH = /^(?:\/w\/[^/]+)?\/api\//;
export function revalidateApi(outcome, { method, path, ifNoneMatch }) {
  const { status, headers, body } = outcome;
  if (method !== 'GET' || status !== 200 || !API_PATH.test(path) || body == null
    || headers.ETag || headers['Cache-Control'] || headers['Set-Cookie'] || headers['Content-Encoding']) return outcome;
  const etag = `W/"${createHash('sha1').update(body).digest('base64url').slice(0, 22)}"`;
  const tagged = { ...headers, ETag: etag, 'Cache-Control': 'private, no-cache' };
  return etagMatches(ifNoneMatch, etag) ? { status: 304, headers: tagged, body: '' } : { status, headers: tagged, body };
}

const sized = (status, headers, body) => (status < 200 || status === 204 || status === 304 || typeof body?.pipe === 'function' || headers['Content-Length'] != null
  ? headers : { ...headers, 'Content-Length': Buffer.byteLength(body ?? '') });

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const requestIsHttps = (req, trustProxy) => !!req.socket?.encrypted
  || (trustProxy && String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase() === 'https');
function crossSiteWrite(req, { origin = null, trustProxy = false } = {}) {
  if (!WRITES.has(req.method)) return false;
  if (String(req.headers['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site') return true;
  const from = req.headers.origin;
  if (from === undefined) return false;
  const port = req.socket?.localPort;
  const own = `${requestIsHttps(req, trustProxy) ? 'https' : 'http'}://${String(req.headers.host ?? '').toLowerCase()}`;
  const ok = [own, origin, ...['localhost', '127.0.0.1', '[::1]'].map((h) => `http://${h}:${port}`)];
  return !ok.includes(String(from).toLowerCase());
}

const CSP_REPORT_PATH = '/csp-report';
const CSP_FRAME_SOURCES = "'self' https://challenges.cloudflare.com https://*.protect.clerk.com https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com";
const CSP_ENFORCED = `frame-src ${CSP_FRAME_SOURCES}; object-src 'none'; base-uri 'self'; form-action 'self'`;
const CSP_REPORT_ONLY = `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; ${CSP_ENFORCED}; report-uri ${CSP_REPORT_PATH}`;
const TIMED_PATH = '/api/health';
export const appTiming = (ns) => `app;dur=${(Number(ns) / 1e6).toFixed(1)}`;
export const frameAncestorsFromEnv = (env = process.env) => String(env.WEAVE_FRAME_ANCESTORS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
function securityHeaders(headers, { https = false, frameAncestors = [] } = {}) {
  const html = /^text\/html/i.test(headers['Content-Type'] ?? '');
  const own = headers['Content-Security-Policy'];
  const ancestors = ["frame-ancestors 'self'", ...frameAncestors].join(' ');
  return {
    ...headers,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    ...(html && own ? { 'Content-Security-Policy': `${own}; ${ancestors}` } : {}),
    ...(html && !own ? {
      'Content-Security-Policy': `${CSP_ENFORCED}; ${ancestors}; report-uri ${CSP_REPORT_PATH}`,
      'Content-Security-Policy-Report-Only': CSP_REPORT_ONLY,
    } : {}),
    ...(https ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
  };
}

const CSP_REPORT_MAX = 16 * 1024;
const CSP_DIRECTIVES = new Set(['default-src', 'script-src', 'script-src-elem', 'script-src-attr', 'style-src', 'style-src-elem', 'style-src-attr', 'img-src', 'font-src', 'connect-src', 'media-src', 'object-src', 'frame-src', 'child-src', 'worker-src', 'manifest-src', 'base-uri', 'form-action', 'frame-ancestors']);
const cspReportOf = (bytes) => {
  let report;
  try { report = JSON.parse(bytes.toString('utf8'))?.['csp-report']; } catch { return null; }
  return report && typeof report === 'object' && !Array.isArray(report) ? report : null;
};
function cspCount() {
  const since = new Date().toISOString();
  const tally = { blocked: {}, reported: {} };
  return {
    add(report) {
      const name = [report['effective-directive'], report['violated-directive']].find((d) => typeof d === 'string')?.split(' ')[0];
      const directive = CSP_DIRECTIVES.has(name) ? name : 'other';
      const kind = report.disposition === 'enforce' ? 'blocked' : 'reported';
      const n = tally[kind][directive] = (tally[kind][directive] ?? 0) + 1;
      if (/^10*$/.test(String(n))) console.warn(`weave: content security policy ${kind} ${directive}: ${n} since ${since}`);
    },
    read: () => ({ since, blocked: { ...tally.blocked }, reported: { ...tally.reported } }),
  };
}

async function readBytes(req, max) {
  if (Number(req.headers['content-length']) > max) throw new WeaveError(`Body too large: ${max} bytes at most`, 'too-large');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new WeaveError(`Body too large: ${max} bytes at most`, 'too-large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readBody(req, { requireJson = false, form = false, max = MAX_BODY_BYTES } = {}) {
  const encoded = form && /^application\/x-www-form-urlencoded\s*(;|$)/i.test(req.headers['content-type'] ?? '');
  const maxSize = form ? 64 * 1024 : max;
  if (Number(req.headers['content-length']) > maxSize) throw new WeaveError('Body too large', 'too-large');
  if (requireJson && !encoded && !/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new WeaveError('A request with an Origin must send its body as application/json', 'invalid');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxSize) throw new WeaveError('Body too large', 'too-large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  if (encoded) {
    const params = new URLSearchParams(raw);
    return Object.fromEntries([...new Set(params.keys())].map((key) => [key, params.getAll(key).length > 1 ? params.getAll(key) : params.get(key)]));
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new WeaveError('Invalid JSON body', 'invalid');
  }
}

function hubRouting(dataDir) {
  const path = join(dataDir, '_hub.json');
  if (!existsSync(path)) return {};
  let routes;
  try { routes = JSON.parse(readFileSync(path, 'utf8')); } catch { throw new WeaveError('The hub routing file is unreadable; restore _hub.json from backup', 'invalid'); }
  if (!routes || typeof routes !== 'object' || Array.isArray(routes) || Object.entries(routes).some(([from, to]) => !/^[^/]+\.(db|json)$/.test(from) || typeof to !== 'string' || !/^[^/]+\.(db|json)$/.test(to))) throw new WeaveError('The hub routing file is invalid; restore _hub.json from backup', 'invalid');
  return routes;
}

export function openDefaultWorkspace(dataPath, { actor } = {}) {
  const dir = dirname(dataPath);
  const routing = hubRouting(dir);
  const seen = new Set();
  while (Object.hasOwn(routing, basename(dataPath))) {
    if (seen.has(dataPath)) throw new WeaveError('The hub routing file contains a loop; restore _hub.json from backup', 'invalid');
    seen.add(dataPath);
    const next = join(dir, routing[basename(dataPath)]);
    if (!existsSync(next)) throw new WeaveError('The hub routing target is missing; restore the workspace from backup', 'not-found');
    dataPath = next;
  }
  const stem = (f) => f.split('/').pop().replace(/\.(json|db)$/, '');
  const taken = existsSync(dir) ? readdirSync(dir).filter((f) => /\.(json|db)$/.test(f)).map(stem) : [];
  const name = nameFromFile(dataPath) ?? workspaceName({ taken }).slug;
  const w = new Weave({ path: dataPath, actor, name });
  if (!w.state.meta.name || w.state.meta.name === 'Weave Workspace') {
    w.state.meta.name = stem(dataPath);
    w.save();
  }
  return w;
}

const SERVER_LOCK_WAIT_MS = 1000;

export function createWorkspaceHub(defaultWeave, { workspaces = {}, walled = false, lockWaitMs = null } = {}) {
  const instances = new Map();
  let defaultName = defaultWeave.state.meta.name || 'workspace';
  instances.set(defaultName, defaultWeave);
  for (const [name, w] of Object.entries(workspaces)) instances.set(name, w);

  const adopt = (w) => {
    w.localKeyAccess = false;
    if (lockWaitMs != null) w.store.waitForLock(lockWaitMs);
  };
  for (const w of instances.values()) adopt(w);

  const dataDir = defaultWeave.store.path ? dirname(defaultWeave.store.path) : null;
  const adoptedPaths = new Set([...instances.values()].map((w) => w.store.path).filter(Boolean));
  let migrationReady = false;
  const scan = () => {
    if (!dataDir) return;
    const added = [];
    for (const file of readdirSync(dataDir)) {
      if (file === '_hub.json' || !/\.(json|db)$/.test(file)) continue;
      const name = file.replace(/\.(json|db)$/, '');
      const dbPath = join(dataDir, `${name}.db`);
      if (instances.has(name) || adoptedPaths.has(dbPath) || added.some(x => x.path === dbPath)) continue;
      let w;
      try { w = new Weave({ path: join(dataDir, file) }); } catch { continue; }
      adopt(w);
      if (!w.state.meta.name || w.state.meta.name === 'Weave Workspace') {
        w.state.meta.name = name;
        w.save();
      }
      if (instances.has(w.state.meta.name)) { w.store.close(); continue; }
      added.push({ w, path: dbPath });
    }
    try {
      if (migrationReady && added.some(({ w }) => w.state.meta.registry === 'hub')) {
        if (![...instances.values()].includes(defaultWeave)) throw new WeaveError('This workspace needs its former registry restored before it can be opened', 'invalid');
        detachHubRegistry(defaultWeave, [...instances.values(), ...added.map(x => x.w)].filter(w => w !== defaultWeave));
      }
    } catch (error) {
      for (const { w } of added) w.store.close();
      throw error;
    }
    for (const { w, path } of added) {
      instances.set(w.state.meta.name, w);
      adoptedPaths.add(path);
    }
  };
  scan();
  detachHubRegistry(defaultWeave, [...instances.values()].filter(w => w !== defaultWeave));
  migrationReady = true;
  try { if (instances.has('weave')) ensureBugForm(instances.get('weave')); } catch {}
  const ordered = (entries, workspace) => {
    const rank = new Map((workspace?.state.meta.workspaceOrder ?? []).map((id, i) => [id, i]));
    return entries.map((entry, index) => ({ entry, index })).sort((a, b) => (rank.get(a.entry[1].state.meta.id) ?? Infinity) - (rank.get(b.entry[1].state.meta.id) ?? Infinity) || a.index - b.index).map(x => x.entry);
  };

  return {
    get defaultName() { return !instances.get(defaultName)?.state.meta.deletedAt && instances.has(defaultName) ? defaultName : [...instances].find(([, w]) => !w.state.meta.deletedAt)?.[0] ?? null; },
    walled,
    move(ref, position, { workspace, visible = () => true } = {}) {
      if (!Number.isInteger(position) || position < 0) throw new WeaveError('position must be a non-negative integer', 'invalid');
      const w = this.get(ref);
      if (!w || !visible(w)) throw new WeaveError(`Workspace '${ref}' not found`, 'not-found');
      const ids = this.list({ workspace }).filter(x => visible(this.get(x.id))).map(x => x.id).filter(id => id !== w.state.meta.id);
      ids.splice(Math.min(position, ids.length), 0, w.state.meta.id);
      if (workspace) {
        workspace.state.meta.workspaceOrder = ids;
        workspace.save();
      }
      return this.list({ workspace });
    },
    rename(oldName, newName) {
      const w = instances.get(oldName);
      if (!w) return;
      instances.delete(oldName);
      instances.set(newName, w);
      if (defaultName === oldName) defaultName = newName;
    },
    get(name) {
      const find = () => {
        if (instances.has(name)) return instances.get(name);
        const lower = String(name).toLowerCase();
        for (const [n, w] of instances) if (w.state.meta.id === name || n.toLowerCase() === lower) return w;
        return null;
      };
      return find() ?? (scan(), find());
    },
    bySlug(label) {
      const find = () => [...instances].find(([n, w]) => n.toLowerCase() === label && !w.state.meta.deletedAt)?.[1] ?? null;
      return find() ?? (scan(), find());
    },
    aliasOf(label) {
      return [...instances.values()].find((w) => w.state.meta.aliases?.includes(label)) ?? null;
    },
    list({ includeDeleted = false, workspace = null } = {}) {
      scan();
      for (const w of instances.values()) w.maybeRefresh();
      return ordered([...instances.entries()], workspace)
        .filter(([, w]) => includeDeleted || !w.state.meta.deletedAt)
        .map(([name, w]) => ({
          name,
          id: w.state.meta.id,
          url: `/w/${w.state.meta.id}/`,
          default: name === this.defaultName,
          spaces: w.listSpaces().length,
          tables: w.userTables().length,
          entities: Object.keys(w.state.entities).length,
          logo: !!w.state.meta.logo,
          deletedAt: w.state.meta.deletedAt ?? null,
          deletable: !!this.remove && name !== 'weave' && !w.state.meta.deletedAt && [...instances.values()].filter(x => !x.state.meta.deletedAt).length > 1,
        }));
    },
    remove(ref, { hard = false, actor = 'web' } = {}) {
      const w = this.get(ref);
      if (!w) throw new WeaveError(`Workspace '${ref}' not found`, 'not-found');
      const name = [...instances.entries()].find(([, x]) => x === w)?.[0];
      refuseOnDocs(w, 'deleted');
      if (!w.state.meta.deletedAt && [...instances.values()].filter(x => !x.state.meta.deletedAt).length === 1) throw new WeaveError('Create another workspace before deleting the last workspace', 'invalid');
      if (w.store.path && dataDir) {
        const next = [...instances.values()].find(x => x !== w && !x.state.meta.deletedAt && x.store.path);
        if (next) {
          const path = join(dataDir, '_hub.json');
          const routes = hubRouting(dataDir);
          for (const [from, to] of Object.entries(routes)) if (to === basename(w.store.path)) routes[from] = basename(next.store.path);
          delete routes[basename(next.store.path)];
          routes[basename(w.store.path)] = basename(next.store.path);
          const legacy = basename(w.store.path).replace(/\.db$/, '.json');
          routes[legacy] = basename(next.store.path);
          writeFileSync(`${path}.tmp`, JSON.stringify(routes));
          renameSync(`${path}.tmp`, path);
        }
      }
      if (!hard) {
        if (w.state.meta.deletedAt) return w;
        w.state.meta.deletedAt = new Date().toISOString();
        w.save();
        w.syncRegistry();
        w.auditWorkspace('workspace-trashed', name, actor);
        return w;
      }
      w.auditWorkspace('workspace-deleted', name, actor);
      const path = w.store.path;
      w.store.close();
      instances.delete(name);
      if (path) {
        adoptedPaths.delete(path);
        const trashDir = join(dirname(path), 'trash');
        mkdirSync(trashDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        for (const suffix of ['', '-wal', '-shm']) {
          if (existsSync(path + suffix)) renameSync(path + suffix, join(trashDir, `${name}-${stamp}.db${suffix}`));
        }
      }
      return { name, trashed: !!path };
    },
    restore(ref, { actor = 'web' } = {}) {
      const w = this.get(ref);
      if (!w) throw new WeaveError(`Workspace '${ref}' not found`, 'not-found');
      if (!w.state.meta.deletedAt) return w;
      w.state.meta.deletedAt = null;
      w.save();
      w.syncRegistry();
      w.auditWorkspace('workspace-restored', w.state.meta.name, actor);
      return w;
    },
    slugState(slug, self = null) {
      const refused = hostSlugRefusal(slug);
      if (refused) return refused.state;
      const held = this.get(slug) ?? this.aliasOf(slug);
      return held && held !== self ? 'taken' : 'available';
    },
    create(asked, { slug = null, from = null, actor = 'web' } = {}) {
      let title, name;
      if (slug != null && slug !== '') {
        name = String(slug);
        title = String(asked ?? '').trim() || name;
      } else if (asked == null || asked === '') {
        scan();
        ({ name: title, slug: name } = workspaceName({ taken: instances.keys() }));
      } else {
        title = String(asked).trim();
        name = workspaceSlug(asked);
      }
      const refused = hostSlugRefusal(name);
      if (refused) throw new WeaveError(refused.message, refused.code);
      const held = this.get(name);
      if (held?.state.meta.deletedAt) throw new WeaveError(`Workspace '${name}' is in the trash — restore it instead`, 'slug_taken');
      if (held || this.aliasOf(name)) throw new WeaveError(slugTaken(name).message, 'slug_taken');
      if (!dataDir) throw new WeaveError('In-memory hub cannot create workspaces', 'invalid');
      const target = join(dataDir, `${name}.db`);
      if (from) {
        if (existsSync(target)) throw new WeaveError(slugTaken(name).message, 'slug_taken');
        copyFileSync(from, target);
      }
      const w = new Weave({ path: target });
      adopt(w);
      if (from && w.state.meta.registry === 'hub') {
        w.store.close();
        for (const suffix of ['', '-wal', '-shm']) rmSync(target + suffix, { force: true });
        throw new WeaveError('Restore the full legacy hub backup and migrate its registry before importing this workspace', 'invalid');
      }
      const twin = from && [...instances.entries()].find(([, x]) => x.state.meta.id === w.state.meta.id);
      if (twin) {
        w.store.close();
        for (const suffix of ['', '-wal', '-shm']) rmSync(target + suffix, { force: true });
        throw new WeaveError(`This archive's workspace is already here as '${twin[0]}'`, 'conflict');
      }
      w.state.meta.name = name;
      if (from) {
        for (const key of ['title', 'aliases', 'billing', 'signup']) delete w.state.meta[key];
        w.state.meta.deletedAt = null;
      }
      if (title !== name) w.state.meta.title = title;
      w.save();
      if (walled) w.setRequireAuth(true);
      instances.set(name, w);
      adoptedPaths.add(w.store.path);
      w.auditWorkspace('workspace-created', name, actor);
      return w;
    },
    async createFrom(asked, { slug = null, archive, key, workspace = null, actor = 'web' } = {}) {
      if (!dataDir) throw new WeaveError('In-memory hub cannot create workspaces', 'invalid');
      const scratch = mkdtempSync(join(tmpdir(), 'weave-migrate-'));
      try {
        const sealed = join(scratch, 'archive.tar.enc');
        await pipeline(archive, createWriteStream(sealed));
        if (!isEncrypted(sealed)) throw new WeaveError('A migration takes a sealed archive only', 'invalid');
        const landed = join(scratch, 'data');
        const r = await restoreArchive({ source: sealed, dataDir: landed, env: { WEAVE_BACKUP_PASSPHRASE: String(key) } });
        const dbs = r.landed.filter((n) => /^[^/]+\.db$/.test(n));
        const pick = workspace != null && workspace !== '' ? `${workspace}.db` : dbs.length === 1 ? dbs[0] : null;
        if (!pick || !dbs.includes(pick)) {
          throw new WeaveError(`The archive holds ${dbs.map((n) => n.slice(0, -3)).join(', ') || 'no workspace'}: name the one to migrate as workspace`, 'invalid');
        }
        const from = join(landed, pick);
        const refs = inspectDb(from).refs.map((f) => f.id);
        const blobs = join(dataDir, 'files');
        for (const id of new Set(refs)) {
          const here = join(blobs, id);
          const carried = join(landed, 'files', id);
          if (existsSync(here) && !(existsSync(carried) && readFileSync(carried).equals(readFileSync(here)))) {
            throw new WeaveError(`The archive names the file ${id} without its own bytes for it, so it cannot be migrated here`, 'conflict');
          }
        }
        const w = this.create(asked == null || asked === '' ? pick.slice(0, -3) : asked, { slug, from, actor });
        w.reissueAccountIds();
        for (const id of new Set(refs)) {
          const src = join(landed, 'files', id);
          if (!existsSync(src) || existsSync(join(blobs, id))) continue;
          mkdirSync(blobs, { recursive: true });
          copyFileSync(src, join(blobs, id));
        }
        return w;
      } finally { rmSync(scratch, { recursive: true, force: true }); }
    },
    entries() {
      scan();
      for (const w of instances.values()) w.maybeRefresh();
      return [...instances.entries()];
    },
    close() {
      for (const w of instances.values()) w.store.close();
      return instances.size;
    },
  };
}

export function originFromEnv(env = process.env, name = 'WEAVE_ORIGIN') {
  const raw = env[name]?.trim();
  if (!raw) return null;
  let url;
  try { url = new URL(raw); } catch { throw new WeaveError(`${name} must be an absolute URL like https://weave.example.com (got '${raw}')`, 'invalid'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.hash) {
    throw new WeaveError(`${name} must be a bare origin — scheme and host only, no path (got '${raw}')`, 'invalid');
  }
  return url.origin;
}
export const mcpOriginsFromEnv = (env = process.env) => String(env.WEAVE_MCP_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean)
  .map((o) => originFromEnv({ WEAVE_MCP_ORIGINS: o }, 'WEAVE_MCP_ORIGINS'));
export const deployTokenFromEnv = (env = process.env) => (String(env.WEAVE_DEPLOY_TOKEN ?? '').length >= 32 ? env.WEAVE_DEPLOY_TOKEN : null);
export const clerkKeyFromEnv = (env = process.env) => (/^pk_(test|live)_[A-Za-z0-9+/=]+$/.test(String(env.WEAVE_CLERK_PUBLISHABLE_KEY ?? '').trim()) ? env.WEAVE_CLERK_PUBLISHABLE_KEY.trim() : null);
export function posthogFromEnv(env = process.env) {
  const key = String(env.POSTHOG_KEY ?? '').trim();
  if (!/^phc_[A-Za-z0-9_-]+$/.test(key)) return null;
  const host = (String(env.POSTHOG_HOST ?? '').trim() || 'https://us.i.posthog.com').replace(/\/+$/, '');
  return { key, host, assets: host.replace(/^(https:\/\/)(us|eu)\.i\.posthog\.com$/, '$1$2-assets.i.posthog.com') };
}
export function openSignupFromEnv(env = process.env) {
  const limit = Number.parseInt(env.WEAVE_SIGNUP_LIMIT ?? '', 10);
  return { on: ['1', 'true', 'yes'].includes(String(env.WEAVE_OPEN_SIGNUP ?? '').toLowerCase()), limit: limit > 0 ? limit : 1 };
}
export const trustProxyFromEnv = (env = process.env) => ['1', 'true', 'yes'].includes(String(env.WEAVE_TRUST_PROXY ?? '').toLowerCase());

const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
const hostnameOf = (host) => { try { return host ? new URL(`http://${host}`).hostname : null; } catch { return null; } };
export const allowedHostsFromEnv = (env = process.env) => String(env.WEAVE_ALLOWED_HOSTS ?? '').split(',').map((h) => hostnameOf(h.trim())).filter(Boolean);
export function baseDomainFromEnv(env = process.env) {
  const raw = env.WEAVE_BASE_DOMAIN?.trim().toLowerCase();
  if (!raw) return null;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(raw)) {
    throw new WeaveError(`WEAVE_BASE_DOMAIN must be a bare host name like weave.example.com, no scheme, port or path (got '${raw}')`, 'invalid');
  }
  return raw;
}
export function hostAllowed(host, { origin = null, allowedHosts = [], baseDomain = null } = {}) {
  const name = hostnameOf(String(host ?? ''));
  if (!name) return false;
  const label = slugOfHost(name, baseDomain);
  return LOOPBACK_NAMES.has(name) || (!!origin && new URL(origin).hostname === name) || allowedHosts.includes(name)
    || (!!baseDomain && name === baseDomain) || (!!label && !label.includes('.'));
}
export function hostCheckFor({ host, env = process.env }) {
  const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
  if (loopback || env.WEAVE_ORIGIN?.trim() || env.WEAVE_MCP_ORIGINS?.trim() || env.WEAVE_BASE_DOMAIN?.trim() || allowedHostsFromEnv(env).length) return { enforce: true, warning: null };
  return { enforce: false, warning: `weave: bound to ${host} with neither WEAVE_ORIGIN nor WEAVE_ALLOWED_HOSTS set, so any Host header is answered; set one to refuse DNS-rebound requests` };
}

const VENDOR_DIR = /^\/vendor\/[a-z0-9-]+$/;
const VENDOR_BASE = /(\bdata-[a-z]+=")(\/vendor\/[a-z0-9-]+)"/g;
const PINNED_VENDOR = /^(\/vendor\/[a-z0-9-]+)@([0-9a-f]{12})(\/.+)$/;
const ASSET_REF = /(\b(?:src|href)="|\bfrom ")(\/[^"?#]+\.(?:js|mjs|css|svg|ico|png))"/g;
export function createAssetVersions(dir) {
  const known = new Map();
  const version = (file) => {
    const full = join(dir, file.replace(/\.\./g, ''));
    let st;
    try { st = statSync(full); } catch { return null; }
    if (!st.isFile()) return null;
    const hit = known.get(full);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.v;
    const v = createHash('sha1').update(readFileSync(full)).digest('hex').slice(0, 12);
    known.set(full, { mtimeMs: st.mtimeMs, size: st.size, v });
    return v;
  };
  const dirs = new Map();
  const base = (vendorDir) => {
    if (!VENDOR_DIR.test(vendorDir)) return null;
    if (dirs.has(vendorDir)) return dirs.get(vendorDir);
    const root = join(dir, vendorDir);
    let v = null;
    try {
      const hash = createHash('sha1');
      for (const f of readdirSync(root, { recursive: true }).map(String).sort()) {
        const full = join(root, f);
        if (statSync(full).isFile()) hash.update(f).update('\0').update(readFileSync(full)).update('\0');
      }
      v = hash.digest('hex').slice(0, 12);
    } catch {}
    dirs.set(vendorDir, v);
    return v;
  };
  const rewrite = (html) => html
    .replace(ASSET_REF, (all, lead, url) => { const v = version(url); return v ? `${lead}${url}?v=${v}"` : all; })
    .replace(VENDOR_BASE, (all, lead, dir) => { const v = base(dir); return v ? `${lead}${dir}@${v}"` : all; });
  return { version, base, rewrite };
}

const SHELL_TITLE = /<title>[^<]*<\/title>/;
const APP_TAG = '<script src="/app.js" defer></script>';
const shellTag = (body) => `W/"${createHash('sha1').update(body).digest('hex').slice(0, 16)}"`;
export function createShell(dir, { assets = createAssetVersions(dir), extra = '', every = 1000, now = Date.now } = {}) {
  const file = join(dir, 'index.html');
  const stamp = (refs, st = statSync(file)) => [st.mtimeMs, st.size, ...refs.map((url) => assets.version(url))].join(' ');
  const build = () => {
    const st = statSync(file);
    const raw = readFileSync(file, 'utf8');
    const text = extra ? raw.replace(APP_TAG, (tag) => `${extra}${tag}`) : raw;
    const refs = [...text.matchAll(ASSET_REF)].map((m) => m[2]);
    const seen = stamp(refs, st);
    const page = assets.rewrite(text);
    const title = SHELL_TITLE.exec(page);
    return { refs, stamp: seen, page, etag: shellTag(page), slot: title && [page.slice(0, title.index), page.slice(title.index + title[0].length)] };
  };
  let shell = null;
  let checked = -Infinity;
  return (head = null) => {
    const t = now();
    if (t - checked >= every) {
      checked = t;
      if (!shell || stamp(shell.refs) !== shell.stamp) shell = build();
    }
    if (!head || !shell.slot) return { body: shell.page, etag: shell.etag };
    const body = `${shell.slot[0]}${assets.rewrite(head)}${shell.slot[1]}`;
    return { body, etag: shellTag(body) };
  };
}
const IMMUTABLE = 'public, max-age=31536000, immutable';
const VENDOR_CACHE = 'public, max-age=3600';
const SHUTDOWN_DRAIN_MS = 5000;

const providerFromEnv = (env = process.env) => { const c = oidcFromEnv(env); return c ? createOidc(c) : null; };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /(wv[a-z]*_)[^/]*/g;
const OPAQUE = /^[A-Za-z0-9_-]{32,}$/;
const INVITE = /(\/api\/start\/invites\/[^/]+\/)[^/]+$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const MAX_PATH = 200;
const ID_CODES = ['internal', 'storage-full'];
const accessLogFromEnv = (env = process.env) => env.WEAVE_ACCESS_LOG === '1';
const requestId = () => randomUUID().slice(0, 8);
function loggedPath(url) {
  let path;
  try { path = decodeURIComponent(String(url ?? '').split(/[?#]/)[0]); } catch { return '(malformed)'; }
  const masked = path
    .replace(CONTROL, '?')
    .replace(INVITE, '$1…')
    .replace(TOKEN, '$1…')
    .split('/')
    .map((part) => (OPAQUE.test(part) && !UUID.test(part) ? '…' : part))
    .join('/');
  return masked.length > MAX_PATH ? `${masked.slice(0, MAX_PATH)}…` : masked;
}
function idOfErrorBody({ headers, body } = {}) {
  if (typeof body !== 'string' || !/json/.test(headers?.['Content-Type'] ?? '')) return null;
  try {
    const { id, code } = JSON.parse(body);
    return ID_CODES.includes(code) && /^[0-9a-f]{8}$/.test(id) ? id : null;
  } catch { return null; }
}
const accessLine = ({ method, url, status, ms, actor = null, workspace = null, id = null }) => JSON.stringify({
  method,
  path: loggedPath(url),
  status,
  ms,
  actor,
  workspace,
  ...(id ? { id } : {}),
});

export function createServer(defaultWeave, { workspaces = {}, build = () => null, backup = () => null, installer = null, updates = true, cloudBackups = cloudStore(), origin = originFromEnv(), trustProxy = trustProxyFromEnv(), limits, allowedHosts = allowedHostsFromEnv(), checkHost = true, frameAncestors = frameAncestorsFromEnv(), oidc = providerFromEnv(), mcpOrigins = mcpOriginsFromEnv(), mail = mailerFromEnv(), baseDomain = baseDomainFromEnv(), openSignup = openSignupFromEnv(), clerkKey = clerkKeyFromEnv(), deployToken = deployTokenFromEnv(), billing = billingFromEnv(), posthog = posthogFromEnv(), paintLog = origin ? (line) => console.log(line) : null, accessLog = accessLogFromEnv(), warmAssets = false, scheduleEvery = 60_000, authProbeEvery = 0, trialMailEvery = TRIAL_MAIL_EVERY } = {}) {
  const hub = createWorkspaceHub(defaultWeave, { workspaces, walled: !!origin, lockWaitMs: SERVER_LOCK_WAIT_MS });
  const schedules = armSchedules(() => {
    for (const { name } of hub.list()) {
      try { hub.get(name)?.runSchedules(); }
      catch (err) { console.error(`weave: schedules on '${name}' failed: ${err?.message ?? err}`); }
      try { hub.get(name)?.runMaintenance({ mail, origin }).catch((err) => console.error(`weave: run maintenance on '${name}' failed: ${err?.message ?? err}`)); }
      catch (err) { console.error(`weave: run maintenance on '${name}' failed: ${err?.message ?? err}`); }
    }
  }, { every: scheduleEvery });
  const sweepTrials = () => sweepTrialMail({ hub, billing, mail, origin })
    .catch((err) => console.error(`weave: the trial mail sweep failed: ${err?.message ?? err}`));
  const trialMail = billing && mail && trialMailEvery > 0 ? armSchedules(sweepTrials, { every: trialMailEvery }) : null;
  if (trialMail) sweepTrials();
  let signIn = null;
  const probeSignIn = () => oidc.probe({ redirectUri: origin ? `${origin}/api/auth/oidc/callback` : null }).then((s) => {
    if (!s.ok) console.error(`weave: sign-in is broken: ${oidc.name} answered ${s.status ?? 'nothing'} ${s.code} to the client-credential probe at its token endpoint${s.detail ? ` (${s.detail})` : ''}`);
    signIn = s;
  }, (err) => console.error(`weave: the sign-in probe failed: ${err?.message ?? err}`));
  const signInProbe = oidc?.probe && authProbeEvery > 0 ? setInterval(probeSignIn, authProbeEvery) : null;
  if (signInProbe) { signInProbe.unref?.(); probeSignIn(); }
  const answers = [...allowedHosts, ...mcpOrigins.map((o) => new URL(o).hostname)];
  const publicNames = origin ? [new URL(origin).hostname, ...mcpOrigins.map((o) => new URL(o).hostname)] : [];
  const elsewhere = new Set(origin ? allowedHosts.filter((h) => !LOOPBACK_NAMES.has(h) && !publicNames.includes(h)) : []);
  const NOT_A_PAGE = /^(?:\/w\/[^/]+)?\/(?:api|mcp|ingest)(?:\/|$)|^\/(?:_supervisor|\.well-known)\//;

  const assets = createAssetVersions(PUBLIC_DIR);
  const shell = createShell(PUBLIC_DIR, {
    assets,
    extra: `${paintLog ? `<script src="/paint.js" data-build="${VERSION}" defer></script>\n` : ''}${posthog ? `<script src="/consent.js" data-posthog-key="${posthog.key}" defer></script>\n` : ''}`,
  });
  const minified = createMinified();
  const staticFile = (path) => {
    const pinned = PINNED_VENDOR.exec(path);
    const asked = pinned ? `${pinned[1]}${pinned[3]}` : path;
    const aliased = asked === '/vendor/vditor/dist/js/mermaid/mermaid.min.js';
    const file = asked === '/' ? '/index.html'
      : asked === '/favicon.ico' ? '/brand/favicon.ico'
      : aliased ? '/vendor/mermaid.min.js'
      : asked;
    const full = join(PUBLIC_DIR, file.replace(/\.\./g, ''));
    if (!existsSync(full)) return null;
    const st = statSync(full);
    return st.isFile() ? { file, full, st, pinned, aliased } : null;
  };
  const serveStatic = (path, rx, { head = null } = {}) => {
    const hit = staticFile(path);
    if (!hit) return null;
    const { file, full, st, pinned, aliased } = hit;
    const match = rx?.header?.('if-none-match');
    const matches = (etag) => etagMatches(match, etag);
    if (file === '/index.html') {
      const { body, etag } = shell(head);
      const headers = { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache', ETag: etag };
      return matches(etag) ? { status: 304, headers, body: '' } : { status: 200, headers, body };
    }
    const v = rx?.searchParams?.get?.('v');
    const { mtime, size } = st;
    const headers = {
      'Content-Type': MIME[extname(full)] ?? 'application/octet-stream',
      'Cache-Control': pinned && !aliased ? (pinned[2] === assets.base(pinned[1]) ? IMMUTABLE : 'no-cache')
        : v ? (v === assets.version(file) ? IMMUTABLE : 'no-cache') : file.startsWith('/vendor/') ? VENDOR_CACHE : 'no-cache',
      'Last-Modified': mtime.toUTCString(),
      ETag: `W/"${size.toString(16)}-${Math.floor(mtime.getTime()).toString(16)}"`,
    };
    const read = () => (/\.(?:m?js|css)$/.test(file) && !file.startsWith('/vendor/') ? minified(full, st, () => readFileSync(full)) : readFileSync(full));
    if (match) return matches(headers.ETag) ? { status: 304, headers, body: '' } : { status: 200, headers, body: read() };
    const since = Date.parse(rx?.header?.('if-modified-since') ?? '');
    if (since && Math.floor(mtime.getTime() / 1000) <= Math.floor(since / 1000)) {
      return { status: 304, headers, body: '' };
    }
    return { status: 200, headers, body: read() };
  };

  const handle = createRequestHandler(hub, {
    version: VERSION,
    uptime: () => process.uptime(),
    build,
    backup,
    installer,
    updates,
    cloudBackups,
    serveStatic,
    isStaticFile: (path) => !!staticFile(path),
    origin,
    trustProxy,
    oidc,
    mcpOrigins,
    mail,
    baseDomain,
    billing,
    openSignup,
    clerkKey,
    posthog,
    paintLog,
    signIn: () => signIn,
    ...(limits ? { limits } : {}),
  });

  const gzCache = createByteCache(COMPRESSED_CACHE_BYTES);
  const violations = cspCount();
  const secure = (req, headers) => securityHeaders(headers, { https: requestIsHttps(req, trustProxy), frameAncestors });
  const fail = (res, status, error, code, id, named = id) => {
    if (res.headersSent) return res.destroy();
    const body = JSON.stringify({ error, code, ...(id ? { id } : {}) });
    res.requestId = named ?? requestId();
    res.writeHead(status, secure(res.req, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Request-Id': res.requestId }));
    res.end(body);
  };
  const inflight = new Set();
  let stopping = null;
  let settle = () => {};
  const server = createHttpServer(async (req, res) => {
    const began = process.hrtime.bigint();
    let rx = null;
    if (accessLog) {
      res.once('close', () => console.log(`weave: access ${accessLine({
        method: req.method,
        url: req.url,
        status: res.headersSent ? res.statusCode : null,
        ms: Number((process.hrtime.bigint() - began) / 1000n) / 1000,
        actor: rx?.trace?.actor,
        workspace: rx?.trace?.workspace,
        id: res.headersSent ? res.requestId : null,
      })}`));
    }
    inflight.add(res);
    res.once('close', () => { inflight.delete(res); settle(); });
    if (stopping) res.shouldKeepAlive = false;
    try {
      const url = new URL(req.url, 'http://localhost');
      let path;
      try { path = decodePath(url.pathname); } catch { return fail(res, 400, 'Malformed percent-escape in the path', 'invalid'); }
      if (checkHost && path !== '/api/health' && !hostAllowed(req.headers.host, { origin, allowedHosts: answers, baseDomain })) {
        return fail(res, 421, 'This server does not answer to that Host; add it to WEAVE_ALLOWED_HOSTS', 'misdirected');
      }
      if (elsewhere.size && ['GET', 'HEAD'].includes(req.method) && elsewhere.has(hostnameOf(String(req.headers.host ?? ''))) && !NOT_A_PAGE.test(path)) {
        res.writeHead(308, secure(req, { Location: `${origin}${req.url}`, 'Cache-Control': 'no-store', 'Content-Length': 0 }));
        return res.end();
      }
      const supervised = !deployToken ? null
        : path === '/_supervisor/workspaces' ? () => hub.list().map(({ name }) => ({ name, requireAuth: !!hub.get(name).state.meta.requireAuth }))
        : path === '/_supervisor/csp' ? violations.read
        : null;
      if (supervised) {
        const given = Buffer.from(String(req.headers.authorization ?? ''));
        const want = Buffer.from(`Bearer ${deployToken}`);
        if (given.length !== want.length || !timingSafeEqual(given, want)) return fail(res, 401, 'unauthorized', 'unauthorized');
        if (req.method !== 'GET') return fail(res, 405, 'GET only', 'method-not-allowed');
        const answer = JSON.stringify(supervised());
        res.writeHead(200, secure(req, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(answer) }));
        return res.end(answer);
      }
      if (crossSiteWrite(req, { origin, trustProxy })) return fail(res, 403, 'Cross-site write refused', 'forbidden');
      if (path === CSP_REPORT_PATH) {
        if (req.method !== 'POST') return fail(res, 405, 'POST a violation report', 'method-not-allowed');
        const report = cspReportOf(await readBytes(req, CSP_REPORT_MAX));
        if (!report) return fail(res, 400, 'A violation report is JSON with a csp-report object', 'invalid');
        violations.add(report);
        res.writeHead(204, secure(req, { 'Cache-Control': 'no-store' }));
        return res.end();
      }
      rx = {
        method: req.method,
        path,
        searchParams: url.searchParams,
        header: (name) => req.headers[name.toLowerCase()],
        readBody: (max) => readBody(req, { max, requireJson: req.headers.origin !== undefined, form: req.method === 'POST' && /^(?:\/w\/[^/]+)?(?:\/s\/wv[sv]_[A-Za-z0-9_-]+)?\/api\/forms\/[^/]+\/submit$/.test(path) }),
        readBytes: (max) => readBytes(req, max),
        bodyStream: () => req,
        remote: req.socket?.remoteAddress ?? null,
      };
      const outcome = await handle(rx);
      const fresh = revalidateApi(outcome, { method: req.method, path, ifNoneMatch: req.headers['if-none-match'] });
      const { headers, body } = gzipOutcome(fresh, req.headers['accept-encoding'], { cache: gzCache, path });
      if (fresh.status >= 400) res.requestId = idOfErrorBody(fresh) ?? requestId();
      const timed = {
        ...headers,
        ...(path === TIMED_PATH ? { 'Server-Timing': appTiming(process.hrtime.bigint() - began) } : {}),
        ...(res.requestId ? { 'X-Request-Id': res.requestId } : {}),
      };
      res.writeHead(fresh.status, secure(req, sized(fresh.status, timed, body)));
      if (typeof body?.pipe === 'function') await pipeline(body, res);
      else res.end(body);
    } catch (err) {
      const { error, code, id } = errorBody(err);
      res.requestId ??= id ?? requestId();
      console.error(`weave: ${req.method} ${loggedPath(req.url)} failed as request ${res.requestId} (${code})`);
      fail(res, statusFor(err), error, code, id, res.requestId);
    }
  });
  server.minifyRuns = () => minified.runs;
  server.warmed = !warmAssets ? Promise.resolve() : new Promise((done) => server.once('listening', () => {
    const files = readdirSync(PUBLIC_DIR, { recursive: true }).filter((f) => /\.(?:m?js|css)$/.test(f) && !f.startsWith('vendor/'));
    const next = () => {
      const file = files.shift();
      if (!file || !server.listening) return done();
      const full = join(PUBLIC_DIR, file);
      try { minified(full, statSync(full), () => readFileSync(full)); } catch {}
      setImmediate(next);
    };
    setImmediate(next);
  }));
  const stopTimers = () => { schedules.stop(); trialMail?.stop(); if (signInProbe) clearInterval(signInProbe); };
  server.on('close', stopTimers);
  server.shutdown = ({ drainMs = SHUTDOWN_DRAIN_MS } = {}) => stopping ??= new Promise((resolve) => {
    let cut = 0;
    const bound = setTimeout(() => {
      cut = inflight.size;
      inflight.clear();
      server.closeAllConnections();
      settle();
    }, drainMs);
    settle = () => {
      if (inflight.size) return;
      settle = () => {};
      clearTimeout(bound);
      stopTimers();
      server.closeAllConnections();
      resolve({ workspaces: hub.close(), cut });
    };
    server.close();
    for (const res of inflight) if (!res.headersSent) res.shouldKeepAlive = false;
    settle();
  });
  return server;
}

export function startServer(weave, { port = 4400, host = '127.0.0.1', workspaces = {}, build = () => null, backup = () => null, installer = null, updates = true, cloudBackups, origin, trustProxy, limits, allowedHosts, frameAncestors, oidc, mcpOrigins, mail, baseDomain, openSignup, clerkKey, deployToken, billing, posthog, paintLog, accessLog, warmAssets, scheduleEvery, authProbeEvery, trialMailEvery } = {}) {
  const { enforce, warning } = origin || allowedHosts?.length || mcpOrigins?.length || baseDomain ? { enforce: true, warning: null } : hostCheckFor({ host });
  if (warning) console.warn(warning);
  const server = createServer(weave, { workspaces, build, backup, installer, updates, limits, ...(cloudBackups !== undefined ? { cloudBackups } : {}), checkHost: enforce, ...(origin !== undefined ? { origin } : {}), ...(trustProxy !== undefined ? { trustProxy } : {}), ...(allowedHosts !== undefined ? { allowedHosts } : {}), ...(frameAncestors !== undefined ? { frameAncestors } : {}), ...(oidc !== undefined ? { oidc } : {}), ...(mcpOrigins !== undefined ? { mcpOrigins } : {}), ...(mail !== undefined ? { mail } : {}), ...(baseDomain !== undefined ? { baseDomain } : {}), ...(openSignup !== undefined ? { openSignup } : {}), ...(clerkKey !== undefined ? { clerkKey } : {}), ...(deployToken !== undefined ? { deployToken } : {}), ...(billing !== undefined ? { billing } : {}), ...(posthog !== undefined ? { posthog } : {}), ...(paintLog !== undefined ? { paintLog } : {}), ...(accessLog !== undefined ? { accessLog } : {}), ...(warmAssets !== undefined ? { warmAssets } : {}), ...(scheduleEvery !== undefined ? { scheduleEvery } : {}), ...(authProbeEvery !== undefined ? { authProbeEvery } : {}), ...(trialMailEvery !== undefined ? { trialMailEvery } : {}) });
  return new Promise((resolve) => {
    server.listen(port, host, () => resolve({ server, port: server.address().port }));
  });
}
