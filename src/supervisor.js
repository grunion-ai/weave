import { createServer, request } from 'node:http';
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import { createReleaseCheck, newerVersion } from './update-check.js';
import { streamTar } from './backup.js';

export const REPO_API = 'https://api.github.com/repos/grunion-ai/weave';
export const REPO_GIT = 'https://github.com/grunion-ai/weave.git';
export const REPO_CODELOAD = 'https://codeload.github.com/grunion-ai/weave';
const IMAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const INTERVAL = 10 * 60 * 1000;
const WATCH = 10 * 60 * 1000;
const MB = 1024 * 1024;
const OK_MARK = '.weave-release-ok';
const COMMIT = /^[0-9a-f]{40}$/;
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade']);
const GITHUB = { accept: 'application/vnd.github+json', 'user-agent': 'weave' };
const GIT = { accept: 'application/x-git-upload-pack-advertisement', 'user-agent': 'weave' };
const UA = { 'user-agent': 'weave' };
const REF_LINE = /([0-9a-f]{40}) ([^\0\n]+)/;
const TOKEN_HEADER = 'x-weave-deploy-token';
const BOOTING_RETRY_SECONDS = 2;
const BOOTING_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>weave is starting</title>
<meta http-equiv="refresh" content="${BOOTING_RETRY_SECONDS}">
<style>
:root{--ground:#eceff3; --surface:#ffffff; --line:#d9dee6; --ink:#24292e; --body:#374151; --muted:#6b7280;
  --app:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",sans-serif}
@media (prefers-color-scheme: dark){:root{--ground:#0f1115; --surface:#181b21; --line:#2a2f38; --ink:#e0dcd4; --body:#cfd3dd; --muted:#9099ad}}
body{margin:0;background:var(--ground);color:var(--body);font-family:var(--app);font-size:15px;line-height:1.5;-webkit-font-smoothing:antialiased}
main{max-width:440px;margin:10vh auto 0;padding:0 20px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:24px 22px}
h1{font-size:20px;margin:0 0 8px;color:var(--ink);letter-spacing:-.01em}
p{margin:0}
p.sub{margin-top:10px;color:var(--muted);font-size:13.5px}
</style></head>
<body><main><div class="card">
<h1>weave is starting</h1>
<p>This server is booting. The page reloads itself every couple of seconds.</p>
<p class="sub">Your workspace file is untouched.</p>
</div></main>
</body></html>
`;
function bootingAnswer(accept) {
  return String(accept ?? '').includes('text/html')
    ? { type: 'text/html; charset=utf-8', body: BOOTING_PAGE }
    : { type: 'application/json', body: JSON.stringify({ error: 'weave is starting', code: 'unavailable' }) };
}

export function shaFromRefs(advertisement, ref) {
  for (const line of String(advertisement).split('\n')) {
    const m = REF_LINE.exec(line);
    if (m && m[2].trim() === ref) return m[1];
  }
  return null;
}

export function rateLimitReset(status, headers, now = Date.now()) {
  if (status !== 403 && status !== 429) return null;
  if (headers?.get?.('x-ratelimit-remaining') === '0') {
    const reset = Number(headers.get('x-ratelimit-reset'));
    return Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : '';
  }
  const after = headers?.get?.('retry-after');
  if (!after) return null;
  const seconds = Number(after);
  const at = Number.isFinite(seconds) ? now + Math.max(0, seconds) * 1000 : Date.parse(after);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

export function alertRequest(env, line) {
  return { method: 'POST', body: line, headers: env.WEAVE_ALERT_TOKEN ? { Authorization: `Bearer ${env.WEAVE_ALERT_TOKEN}` } : {}, signal: AbortSignal.timeout(10_000) };
}

export const alertLine = (e) => {
  const fields = Object.entries(e).filter(([k]) => k !== 'type').map(([k, v]) => `${k}=${v}`).join(' ');
  return `weave ${e.type}${fields ? `: ${fields}` : ''}`;
};

export function alertPoster(env, { fetch = globalThis.fetch, log = console } = {}) {
  const url = String(env.WEAVE_ALERT_URL ?? '').trim();
  if (!url) return () => Promise.resolve(false);
  return (line) => fetch(url, alertRequest(env, line)).then(() => true, (err) => {
    log.warn?.(`weave: alert post failed: ${err.message}`);
    return false;
  });
}

export const autoUpdateFromEnv = (env = process.env) => ['1', 'true', 'yes', 'on'].includes(String(env.WEAVE_AUTO_UPDATE ?? '').trim().toLowerCase());

export function trackFromEnv(env = process.env) {
  const v = String(env.WEAVE_TRACK ?? '').trim();
  if (v === 'main') return 'main';
  if (!v.startsWith('branch:')) return null;
  const branch = v.slice('branch:'.length);
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/.test(branch) || branch.includes('..')) throw new Error(`WEAVE_TRACK=${v} names no usable branch`);
  return branch;
}

class Refusal extends Error {}
class Throttled extends Error {
  constructor(message, until) {
    super(message);
    this.until = until;
  }
}

const versionOf = (dir) => { try { return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version; } catch { return null; } };
const forwardable = (headers, drop = []) => Object.fromEntries(Object.entries(headers).filter(([k]) => !HOP.has(k) && !drop.includes(k)));
const sameSecret = (given, want) => {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function unpackRelease(tgz, dir) {
  const root = resolve(dir);
  const open = (name) => {
    const rel = name.split('/').slice(1).join('/');
    if (!rel) return null;
    const out = resolve(root, rel);
    if (!out.startsWith(root + sep)) throw new Refusal(`a tarball entry escapes the release directory: ${name}`);
    mkdirSync(dirname(out), { recursive: true });
    const fd = openSync(out, 'w');
    return { write: (buf) => writeSync(fd, buf), close: () => closeSync(fd) };
  };
  await pipeline(Buffer.isBuffer(tgz) ? [tgz] : tgz, createGunzip(), (chunks) => streamTar(chunks, open));
}

function goodReleases(releasesDir, failed) {
  let names;
  try { names = readdirSync(releasesDir); } catch { return []; }
  const good = [];
  for (const name of names) {
    const commit = /^c([0-9a-f]{40})$/.exec(name)?.[1];
    const tag = /^v(\d+\.\d+\.\d+)$/.exec(name)?.[1];
    const dir = join(releasesDir, name);
    const version = versionOf(dir);
    if (!(commit || tag) || failed[commit ?? tag] || !version || (tag && version !== tag)) continue;
    let at;
    try { at = readFileSync(join(dir, OK_MARK), 'utf8'); } catch { continue; }
    good.push({ dir, version, release: name, ...(commit ? { commit } : {}), at });
  }
  return good.sort((a, b) => b.at.localeCompare(a.at));
}

export function pruneReleases(releasesDir, { serving, failed = {}, log = console } = {}) {
  let names;
  try { names = readdirSync(releasesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; }
  const rollback = goodReleases(releasesDir, failed).find((r) => r.dir !== serving)?.release;
  const removed = [];
  for (const name of names) {
    if (name === rollback || join(releasesDir, name) === serving) continue;
    try {
      rmSync(join(releasesDir, name), { recursive: true, force: true });
      removed.push(name);
    } catch (err) {
      log.warn(`weave supervise: could not remove releases/${name}: ${err.message}`);
    }
  }
  return removed;
}

const imageRelease = (imageDir, commit) => ({ dir: imageDir, version: versionOf(imageDir), release: 'image', ...(COMMIT.test(commit ?? '') ? { commit } : {}) });
const keyOf = (rel) => (rel.release.startsWith('c') ? rel.commit : rel.version);
function bootRelease({ releasesDir, imageDir, failed, tracking, commit, imageCommit }) {
  const good = goodReleases(releasesDir, failed);
  const image = imageRelease(imageDir, imageCommit);
  if (tracking) return good.find((r) => r.commit && r.commit === commit) ?? good[0] ?? image;
  return good.filter((r) => !r.commit).reduce((best, r) => (newerVersion(r.version, best.version) ? r : best), image);
}

export async function startSupervisor({
  port = 4400, host = '127.0.0.1', dataPath, imageDir = IMAGE_DIR, env = process.env, fetch = globalThis.fetch,
  interval = INTERVAL, healthTimeoutMs = 60_000, drainTimeoutMs = 30_000, log = console, onEvent = () => {},
  onWorkerDied = () => process.exit(1),
  watchMs = Number(env.WEAVE_WATCH_MS ?? WATCH), watchPollMs = 10_000,
  watchErrorRate = Number(env.WEAVE_WATCH_5XX_RATE ?? 0.25), watchMinRequests = 20, retryMs = 1000,
  crashWindowMs = Number(env.WEAVE_CRASH_WINDOW_MS ?? WATCH),
  minFreeBytes = Number(env.WEAVE_RELEASE_FREE_MB ?? 128) * MB,
} = {}) {
  const releasesDir = join(dirname(resolve(dataPath)), 'releases');
  const track = trackFromEnv(env);
  const githubToken = String(env.WEAVE_GITHUB_TOKEN ?? '').trim();
  const githubHeaders = githubToken ? { ...GITHUB, authorization: `Bearer ${githubToken}` } : GITHUB;
  const deployToken = String(env.WEAVE_DEPLOY_TOKEN ?? '').length >= 32 ? env.WEAVE_DEPLOY_TOKEN : null;
  const stateFile = join(releasesDir, 'state.json');
  let state = { failed: {}, lastSwap: null, attempting: null, deaths: {} };
  try { state = { ...state, ...JSON.parse(readFileSync(stateFile, 'utf8')) }; } catch {}
  const save = () => { mkdirSync(releasesDir, { recursive: true }); writeFileSync(stateFile, JSON.stringify(state, null, 1)); };
  if (state.attempting) {
    state.failed[state.attempting] = { at: new Date().toISOString(), reason: 'the supervisor stopped during the swap' };
    state.attempting = null;
    save();
  }
  if (state.watch && state.watch.ok === null) {
    state.watch = { ...state.watch, ok: false, reason: 'the supervisor stopped during the watch' };
    save();
  }
  const target = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
  const origin = (w) => `http://${target.includes(':') ? `[${target}]` : target}:${w.port}`;
  const release = createReleaseCheck({ version: versionOf(imageDir), fetch, interval });
  let current = null;
  let pending = null;
  let closing = false;
  let swapping = null;
  let hook = () => {};
  const post = alertPoster(env, { fetch, log });
  const postAlert = (e) => post(alertLine(e));
  const workerDied = (w, reason) => postAlert({ type: 'worker-died', release: w.release, reason }).then(() => onWorkerDied());
  const emit = (e) => { onEvent(e); hook(e); };
  const prune = (serving) => pruneReleases(releasesDir, { serving, failed: state.failed, log });
  const disk = () => {
    try {
      const fs = statfsSync(existsSync(releasesDir) ? releasesDir : dirname(resolve(dataPath)));
      return { freeMB: Math.floor((fs.bavail * fs.bsize) / MB), totalMB: Math.floor((fs.blocks * fs.bsize) / MB) };
    } catch { return null; }
  };

  function spawnWorker(rel, { defer }) {
    const child = spawn(process.execPath, [join(rel.dir, 'bin', 'weave.js'), 'serve', '--port', '0', '--host', host, '--data', dataPath], {
      cwd: rel.dir,
      env: { ...env, ...(defer ? { WEAVE_DEFER_MIGRATIONS: '1' } : {}) },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    const w = { ...rel, child, port: null, inflight: 0, idle: null, settling: defer, queue: [], since: null };
    w.exited = new Promise((r) => child.once('exit', r));
    w.listening = new Promise((res, rej) => {
      child.on('message', (m) => {
        if (m?.weave === 'update') installFor(w);
        if (m?.weave !== 'listening') return;
        w.port = m.port;
        w.reported = m.version;
        if (!track) child.send({ weave: 'installs' });
        res();
      });
      child.once('exit', (code, signal) => rej(new Refusal(`the worker exited before it listened (${signal ?? `code ${code}`})`)));
      child.once('error', rej);
    });
    w.listening.catch(() => {});
    child.once('exit', (code, signal) => {
      if (w !== current || closing) return;
      const reason = `the serving worker exited (${signal ?? `code ${code}`})`;
      log.error(`weave supervise: ${reason}`);
      if (trip(w, reason)) return;
      recordDeath(w, reason);
      workerDied(w, reason);
    });
    return w;
  }

  function installFor(w) {
    const tell = ({ version, latest, reason }) => { if (w.child.connected) w.child.send({ weave: 'update-failed', version: version ?? latest ?? null, reason: reason ?? 'no newer release to install' }); };
    check({ again: true }).then((r) => { if (r.action !== 'swapped') tell(r); }, (err) => tell({ reason: err.message }));
  }

  function recordDeath(w, reason) {
    const key = keyOf(w);
    if (w.release === 'image' || !key) return;
    const lived = Date.now() - Date.parse(w.since);
    if (w.watch?.migrated || (state.watch?.migrated && state.watch.release === w.release)) {
      log.warn(`weave supervise: ${w.release} is not marked failed: its deferred migration wrote to the workspace`);
      return;
    }
    if (!(lived <= crashWindowMs)) {
      delete state.deaths[key];
      save();
      return;
    }
    const at = new Date().toISOString();
    const count = (state.deaths[key]?.count ?? 0) + 1;
    state.deaths[key] = { count, at, afterMs: lived, reason };
    if (count > 1) {
      state.failed[key] = { at, reason: `crashed ${count} times within ${Math.round(crashWindowMs / 1000)}s of starting: ${reason}` };
      log.error(`weave supervise: ${w.release} crashed ${count} times within ${Math.round(crashWindowMs / 1000)}s of starting; the next boot serves another release`);
    }
    save();
  }

  async function waitHealthy(w) {
    const until = Date.now() + healthTimeoutMs;
    let timer;
    try {
      await Promise.race([w.listening, new Promise((_, reject) => { timer = setTimeout(() => reject(new Refusal('the worker never listened')), healthTimeoutMs); })]);
    } finally {
      clearTimeout(timer);
    }
    let last = 'no answer';
    while (Date.now() < until) {
      if (w.child.exitCode !== null || w.child.signalCode) throw new Refusal(`the worker exited (${w.child.signalCode ?? `code ${w.child.exitCode}`})`);
      let wrong = null;
      try {
        const r = await globalThis.fetch(`${origin(w)}/api/health`, { signal: AbortSignal.timeout(5000) });
        const h = await r.json();
        const version = h.version ?? w.reported;
        if (r.ok && h.ok && version === w.version) return h;
        if (r.ok && h.ok) wrong = version;
        last = `HTTP ${r.status}, version ${version}`;
      } catch (err) { last = err.message; }
      if (wrong !== null) throw new Refusal(`/api/health answered ok as version ${wrong}, not ${w.version}`);
      await sleep(100);
    }
    throw new Refusal(`/api/health never answered ok for ${w.version}: ${last}`);
  }

  function status() {
    return {
      release: current.release,
      dir: current.dir,
      pid: current.child.pid,
      since: current.since,
      commit: current.commit ?? null,
      track,
      lastSwap: state.lastSwap,
      watch: state.watch ?? null,
      failed: Object.keys(state.failed),
      disk: disk(),
    };
  }

  function forward(req, res, w) {
    if (res.destroyed) return;
    w.inflight++;
    let done = false;
    res.once('close', () => {
      if (!done) { done = true; if (--w.inflight === 0) w.idle?.(); }
      if (!res.writableFinished) up.destroy();
    });
    const health = !!deployToken && req.method === 'GET' && /^\/api\/health(\?|$)/.test(req.url) && sameSecret(req.headers[TOKEN_HEADER], deployToken);
    const up = request({ host: target, port: w.port, method: req.method, path: req.url, headers: forwardable(req.headers, health ? [TOKEN_HEADER, 'accept-encoding'] : [TOKEN_HEADER]), agent: false }, (ur) => {
      tally(w, ur.statusCode);
      if (!health || ur.statusCode !== 200) {
        res.writeHead(ur.statusCode, forwardable(ur.headers));
        ur.pipe(res);
        return;
      }
      const chunks = [];
      ur.on('data', (c) => chunks.push(c));
      ur.on('end', () => {
        let body = Buffer.concat(chunks);
        try { body = Buffer.from(JSON.stringify({ ...JSON.parse(body), supervisor: status() })); } catch {}
        res.writeHead(200, { ...forwardable(ur.headers, ['content-length', 'content-encoding']), 'content-length': body.length });
        res.end(body);
      });
    });
    up.on('error', (err) => {
      tally(w, 502);
      if (res.headersSent) return res.destroy(err);
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'The weave worker did not answer', code: 'unavailable' }));
    });
    req.pipe(up);
  }

  function deployHook(req, res) {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'POST') return send(405, { error: 'POST only' });
    if (!sameSecret(req.headers.authorization, `Bearer ${deployToken}`)) return send(401, { error: 'unauthorized' });
    check().then((r) => send(200, { ...r, commit: current.commit ?? null }), (err) => (err instanceof Throttled
      ? send(200, { action: 'waiting', until: err.until || null, reason: err.message, commit: current.commit ?? null })
      : send(502, { error: err.message })));
  }

  function booting(req, res) {
    const { type, body } = bootingAnswer(req.headers.accept);
    res.writeHead(503, { 'content-type': type, 'content-length': Buffer.byteLength(body), 'retry-after': String(BOOTING_RETRY_SECONDS), 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  function route(req, res) {
    const w = current;
    if (w.settling && (!READS.has(req.method) || req.url.startsWith('/api/auth/'))) w.queue.push([req, res]);
    else forward(req, res, w);
  }

  const server = createServer((req, res) => {
    if (!current) return booting(req, res);
    if (deployToken && req.url === '/_supervisor/check') return deployHook(req, res);
    route(req, res);
  });

  async function github(url, tries = 3) {
    for (let attempt = 1; ; attempt++) {
      const r = await fetch(url, { headers: githubHeaders, signal: AbortSignal.timeout(15_000) });
      if (r.ok) return r.json();
      const reset = rateLimitReset(r.status, r.headers);
      if (reset === null || attempt >= tries) {
        const when = reset ? ` (rate limit resets ${reset})` : '';
        const message = `GitHub answered HTTP ${r.status} for ${url}${when}`;
        throw reset === null ? new Error(message) : new Throttled(message, reset);
      }
      log.warn(`weave supervise: GitHub rate limit on ${url}${reset ? `, resets ${reset}` : ''}; retrying`);
      await sleep(retryMs * attempt);
    }
  }

  async function refSha(branch) {
    const url = `${REPO_GIT}/info/refs?service=git-upload-pack`;
    const r = await fetch(url, { headers: GIT, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) {
      const reset = rateLimitReset(r.status, r.headers);
      const message = `the grunion-ai/weave ref advertisement answered HTTP ${r.status}${reset ? ` (rate limit resets ${reset})` : ''}`;
      throw reset === null ? new Error(message) : new Throttled(message, reset);
    }
    const sha = shaFromRefs(await r.text(), `refs/heads/${branch}`);
    if (!COMMIT.test(sha ?? '')) throw new Error(`grunion-ai/weave advertises no refs/heads/${branch}`);
    return sha;
  }

  async function unpackCommit(name, sha) {
    const free = disk()?.freeMB;
    if (free != null && free * MB < minFreeBytes) {
      const floorMB = Math.round(minFreeBytes / MB);
      postAlert({ type: 'disk-floor', release: name, freeMB: free, floorMB });
      throw new Error(`${name} not downloaded: ${free} MB free on the releases volume, under the ${floorMB} MB floor`);
    }
    const r = await fetch(`${REPO_CODELOAD}/tar.gz/${sha}`, { headers: UA, signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`the ${name} tarball answered HTTP ${r.status}`);
    const part = join(releasesDir, `${name}.part`);
    rmSync(part, { recursive: true, force: true });
    await unpackRelease(r.body, part);
    return part;
  }

  function settle(part, name) {
    const dir = join(releasesDir, name);
    rmSync(dir, { recursive: true, force: true });
    renameSync(part, dir);
    return dir;
  }

  async function download(version) {
    const tag = `v${version}`;
    const cmp = await github(`${REPO_API}/compare/${tag}...main`);
    if (cmp.status !== 'ahead' && cmp.status !== 'identical') throw new Refusal(`${tag} is not on grunion-ai/weave main (compare: ${cmp.status ?? 'no status'})`);
    const sha = cmp.base_commit?.sha;
    if (!COMMIT.test(sha ?? '')) throw new Error(`GitHub named no commit for ${tag}`);
    const part = await unpackCommit(tag, sha);
    const inside = versionOf(part);
    if (inside !== version) throw new Refusal(`the ${tag} tarball's package.json says ${inside}`);
    return { dir: settle(part, tag), version, release: tag };
  }

  async function downloadCommit(sha) {
    const name = `c${sha}`;
    const part = await unpackCommit(name, sha);
    const version = versionOf(part);
    if (!version) throw new Refusal(`the ${name} tarball names no package.json version`);
    return { dir: settle(part, name), version, release: name, commit: sha };
  }

  const dead = (w) => w.child.exitCode !== null || !!w.child.signalCode;
  const markGood = (w, at) => { if (w.release !== 'image') writeFileSync(join(w.dir, OK_MARK), at); };

  function migrate(w) {
    return new Promise((r) => {
      const done = () => { clearTimeout(timer); w.child.off('message', on); r(); };
      const on = (m) => { if (m?.weave === 'migrated') done(); };
      const timer = setTimeout(done, healthTimeoutMs);
      w.child.on('message', on);
      try { w.child.send({ weave: 'migrate' }); } catch { done(); }
    }).then(() => {
      w.settling = false;
      for (const [q, r] of w.queue.splice(0)) forward(q, r, w);
    });
  }

  function dataVersions() {
    const dir = dirname(resolve(dataPath));
    const dbs = [];
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.db'))) {
      let db = null;
      try {
        db = new DatabaseSync(join(dir, name), { readOnly: true });
        dbs.push([db, db.prepare('PRAGMA data_version').get().data_version]);
      } catch {
        try { db?.close(); } catch {}
      }
    }
    return () => dbs.reduce((moved, [db, was]) => {
      let now = null;
      try { now = db.prepare('PRAGMA data_version').get().data_version; } catch {}
      try { db.close(); } catch {}
      return moved || now !== was;
    }, false);
  }

  function tally(w, code) {
    const watch = w.watch;
    if (!watch?.live) return;
    watch.hits++;
    if (code >= 500) watch.errors++;
    if (watch.hits >= watchMinRequests && watch.errors / watch.hits >= watchErrorRate) trip(w, `${watch.errors} of ${watch.hits} responses were 5xx`);
  }

  function watch(w, key, at) {
    const until = Date.now() + watchMs;
    w.watch = { key, at, live: true, migrated: false, tripped: null, hits: 0, errors: 0, misses: 0 };
    state.watch = { release: w.release, until: new Date(until).toISOString(), ok: null, migrated: false };
    save();
    let busy = false;
    const poll = setInterval(async () => {
      if (busy || !w.watch.live) return;
      busy = true;
      let ok = false;
      try {
        const r = await globalThis.fetch(`${origin(w)}/api/health`, { signal: AbortSignal.timeout(5000) });
        ok = r.ok && (await r.json()).ok === true;
      } catch {}
      busy = false;
      w.watch.misses = ok ? 0 : w.watch.misses + 1;
      if (w.watch.misses >= 3) trip(w, `/api/health failed ${w.watch.misses} checks in a row`);
    }, watchPollMs);
    const end = setTimeout(() => {
      if (!w.watch.live || w !== current) return;
      w.watch.stop();
      markGood(w, at);
      state.watch = { ...state.watch, ok: true };
      save();
      emit({ type: 'watch-passed', release: w.release });
    }, watchMs);
    w.watch.stop = () => { w.watch.live = false; clearInterval(poll); clearTimeout(end); };
  }

  function alert(w, reason) {
    const why = 'not rolled back: its deferred migration wrote to the workspace';
    state.watch = { ...state.watch, ok: false, reason, alert: why };
    save();
    log.error(`weave supervise: ALERT ${w.release} tripped its watch (${reason}); ${why}`);
    postAlert({ type: 'watch-alert', release: w.release, reason, note: why });
    emit({ type: 'watch-alert', release: w.release, reason });
  }

  function trip(w, reason) {
    if (!w.watch?.live || w !== current || closing) return false;
    w.watch.stop();
    w.watch.tripped = reason;
    if (w.watch.migrated) { alert(w, reason); return false; }
    rollBack(w, reason).catch((err) => log.error(`weave supervise: rollback failed: ${err.message}`));
    return true;
  }

  function rollBack(w, reason) {
    return serially(async () => {
      if (w !== current || closing) return { action: 'current' };
      if (w.watch.migrated) {
        alert(w, reason);
        if (dead(w)) workerDied(w, reason);
        return { action: 'alert', reason };
      }
      state.failed[w.watch.key] = { at: new Date().toISOString(), reason: `watch: ${reason}` };
      state.watch = { ...state.watch, ok: false, reason };
      save();
      const back = goodReleases(releasesDir, state.failed).find((r) => r.dir !== w.dir) ?? imageRelease(imageDir, env.RAILWAY_GIT_COMMIT_SHA);
      log.error(`weave supervise: ${w.release} tripped its watch (${reason}); rolling back to ${back.release}`);
      const result = await swapTo(keyOf(back), back.release, () => back, { rollback: reason });
      if (result.action === 'swapped') {
        postAlert({ type: 'rolled-back', from: w.release, to: back.release, reason });
        emit({ type: 'rolled-back', from: w.release, to: back.release, reason });
      } else if (current === w && dead(w)) workerDied(w, reason);
      else if (current === w && w.settling) await migrate(w);
      return result;
    });
  }

  async function swapTo(key, to, prepare, { rollback = null } = {}) {
    const at = new Date().toISOString();
    const from = current.release;
    const record = (ok, reason) => { state.lastSwap = { at, from, to, ok, ...(reason ? { reason } : {}), ...(rollback ? { rollback } : {}) }; save(); };
    let version = key;
    try {
      const rel = await prepare();
      version = rel.version;
      state.attempting = key;
      save();
      pending = spawnWorker(rel, { defer: true });
      await waitHealthy(pending);
    } catch (err) {
      if (pending) { pending.child.kill('SIGKILL'); await pending.exited; pending = null; }
      state.attempting = null;
      const verdict = err instanceof Refusal;
      if (verdict && to !== 'image') state.failed[key] = { at, reason: err.message };
      record(false, err.message);
      prune(current.dir);
      log.warn(`weave supervise: ${to} not installed: ${err.message}${verdict ? '' : ' (tried again next check)'}`);
      emit({ type: 'failed', version: key, reason: err.message });
      return { action: 'failed', version: key, reason: err.message, retry: !verdict };
    }
    const next = pending;
    const old = current;
    pending = null;
    next.since = new Date().toISOString();
    old.watch?.stop();
    current = next;
    for (const [q, r] of old.queue.splice(0)) route(q, r);
    if (!rollback && watchMs > 0) watch(next, key, at);
    emit({ type: 'switched', version });
    if (old.inflight) await new Promise((r) => { old.idle = r; setTimeout(r, drainTimeoutMs); });
    old.child.kill('SIGTERM');
    await old.exited;
    emit({ type: 'old-exited', pid: old.child.pid });
    const moved = next.watch?.live ? dataVersions() : null;
    const skip = !!next.watch?.tripped;
    if (!skip) await migrate(next);
    if (moved?.() && !skip) {
      next.watch.migrated = true;
      state.watch = { ...state.watch, migrated: true };
      log.warn(`weave supervise: ${to}'s deferred migration wrote to the workspace; it will not be rolled back automatically`);
    }
    emit({ type: 'migrated', version });
    if (!next.watch || next.watch.migrated) markGood(next, at);
    state.attempting = null;
    if (next.commit) state.commit = next.commit;
    if (!next.watch?.tripped) {
      delete state.failed[key];
      delete state.deaths[key];
    }
    record(true);
    prune(next.dir);
    log.log(`weave supervise: ${from} -> ${to}`);
    return { action: 'swapped', from, to, ...(next.commit ? { commit: next.commit } : {}), ...(rollback ? { rollback } : {}) };
  }

  async function tick(again) {
    if (track) {
      const sha = await refSha(track);
      if (sha === current.commit) return { action: 'current', commit: sha };
      if (state.failed[sha]) return { action: 'skipped', version: sha, reason: state.failed[sha].reason };
      return swapTo(sha, `c${sha}`, () => downloadCommit(sha));
    }
    await release.refresh(again);
    const latest = release.status()?.latestRelease;
    if (!latest || !newerVersion(latest, current.version)) return { action: 'current', latest: latest ?? null };
    if (state.failed[latest] && !again) return { action: 'skipped', version: latest, reason: state.failed[latest].reason };
    return swapTo(latest, `v${latest}`, () => download(latest));
  }

  function serially(fn) {
    const p = (swapping ?? Promise.resolve()).catch(() => {}).then(fn).finally(() => { if (swapping === p) swapping = null; });
    swapping = p;
    return p;
  }

  function check({ onEvent: once, again = false } = {}) {
    if (closing) return Promise.resolve({ action: 'closed' });
    if (!swapping) {
      hook = once ?? (() => {});
      serially(() => tick(again).finally(() => { hook = () => {}; }));
    }
    return swapping;
  }

  await new Promise((r, j) => { server.once('error', j); server.listen(port, host, r); });
  let boot = bootRelease({ releasesDir, imageDir, failed: state.failed, tracking: !!track, commit: state.commit, imageCommit: env.RAILWAY_GIT_COMMIT_SHA });
  let first;
  try {
    for (;;) {
      first = spawnWorker(boot, { defer: false });
      try {
        await waitHealthy(first);
        break;
      } catch (err) {
        first.child.kill('SIGKILL');
        await first.exited;
        if (boot.release === 'image') throw err;
        state.failed[keyOf(boot)] = { at: new Date().toISOString(), reason: `failed at boot: ${err.message}` };
        save();
        const next = goodReleases(releasesDir, state.failed)[0] ?? imageRelease(imageDir, env.RAILWAY_GIT_COMMIT_SHA);
        log.warn(`weave supervise: ${boot.release} failed at boot (${err.message}); serving ${next.release}`);
        boot = next;
      }
    }
  } catch (err) {
    server.close();
    server.closeAllConnections?.();
    throw err;
  }
  first.since = new Date().toISOString();
  current = first;
  prune(current.dir);
  const timer = interval > 0 ? setInterval(() => check().catch((err) => log.warn(`weave supervise: check failed: ${err.message}`)), interval) : null;
  if (timer) check().catch(() => {});

  async function close() {
    closing = true;
    if (timer) clearInterval(timer);
    current.watch?.stop();
    await swapping?.catch(() => {});
    current.watch?.stop();
    server.close();
    server.closeAllConnections?.();
    for (const w of [current, pending]) {
      if (!w || w.child.exitCode !== null || w.child.signalCode) continue;
      w.child.kill('SIGTERM');
      await w.exited;
    }
  }

  return { port: server.address().port, status, check, close };
}
