import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { originFromEnv, trustProxyFromEnv } from '../src/server.js';
import { startIdp, serveOidc } from './lib/idp.mjs';

test('engine: a session is a hash at rest with a sliding 30-day expiry; revoke by id, all, or all-but-this', () => {
  const w = new Weave();
  w.createAccount({ name: 'kara', role: 'admin' });
  const s1 = w.createSession('kara', { ua: 'Safari on iPhone' });
  const s2 = w.createSession('kara', { ua: 'Chrome on Mac' });
  assert.ok(!JSON.stringify(w.state.meta.sessions).includes(s1.token), 'the raw session token is not at rest');
  const me = w.verifySession(s1.token);
  assert.equal(me.name, 'kara');
  assert.equal(me.role, 'architect');
  assert.ok(!('tokenHash' in me));
  assert.equal(w.verifySession('nope'), null);
  const h1 = me.sessionId;
  const row = w.state.meta.sessions[h1];
  row.lastSeenAt = new Date(Date.now() - 10 * 60_000).toISOString();
  row.expiresAt = new Date(Date.now() + 60_000).toISOString();
  w.verifySession(s1.token);
  assert.ok(Date.parse(row.expiresAt) > Date.now() + 29 * 24 * 3600_000, 'expiry slid 30 days out');
  row.expiresAt = new Date(Date.now() - 1).toISOString();
  assert.equal(w.verifySession(s1.token), null);
  assert.ok(!(h1 in w.state.meta.sessions));
  assert.equal(w.listSessions('kara').length, 1);
  assert.equal(w.listSessions('kara')[0].ua, 'Chrome on Mac');
  const s3 = w.createSession('kara');
  const h3 = w.verifySession(s3.token).sessionId;
  assert.deepEqual(w.revokeSession('kara', { all: true, except: h3 }), { revoked: 1 });
  assert.equal(w.verifySession(s2.token), null);
  assert.equal(w.verifySession(s3.token).name, 'kara');
  assert.deepEqual(w.revokeSession('kara', { id: h3.slice(0, 12) }), { revoked: 1 }, 'a prefix of the id is enough');
  assert.throws(() => w.revokeSession('kara', { id: 'zzz' }), /not found/);
  assert.deepEqual(w.revokeSession('kara', { all: true }), { revoked: 0 });
  const actions = w.listAudit({ limit: 20 }).map((e) => e.action);
  assert.equal(actions.filter((a) => a === 'session-created').length, 3);
  assert.equal(actions.filter((a) => a === 'session-revoked').length, 2);
});

test('engine: sessions never leave through an export', () => {
  const w = new Weave();
  w.createAccount({ name: 'kara', role: 'admin' });
  w.createSession('kara');
  const dump = w.exportJSON();
  assert.equal(dump.meta.sessions, undefined);
  const far = new Weave();
  far.importJSON(dump);
  assert.equal(far.listAccounts()[0].name, 'kara');
  assert.equal(far.state.meta.sessions, undefined);
});

const KARA = { sub: 'user_kara', email: 'kara@example.com', email_verified: true };
const EYE = { sub: 'user_eye', email: 'eye@example.com', email_verified: true };

async function serve({ requireAuth = true, origin, limits = { options: 1000, failed: 1000 }, trustProxy } = {}) {
  const idp = await startIdp();
  try {
    const w = new Weave();
    w.createSpace({ name: 'Dev' });
    const db = w.createTable({ space: 'Dev', name: 'Task' });
    const task = w.createEntity(db.id, { Name: 'One' });
    const admin = w.createAccount({ name: 'root', role: 'admin' }).token;
    w.createAccount({ name: 'kara', role: 'admin' });
    w.createAccount({ name: 'eye', role: 'reader' });
    for (const [name, who] of [['kara', KARA], ['eye', EYE]]) w.redeemIdentityInvite(w.linkIdentity(name, { issuer: idp.issuer }).code, { issuer: idp.issuer, subject: who.sub });
    if (requireAuth) w.setRequireAuth(true);
    return { w, task, admin, ...await serveOidc(w, idp, { origin: origin ?? null, limits, ...(trustProxy ? { trustProxy } : {}) }) };
  } catch (err) { idp.stop(); throw err; }
}

test('routes: a provider sign-in sets a session cookie that opens the wall; logout closes it again', async () => {
  const s = await serve();
  try {
    const walled = await s.call('GET', `/e/${s.task.id}/doc.html`);
    assert.equal(walled.status, 302);
    assert.equal(walled.headers.get('location'), `/auth?next=${encodeURIComponent(`/e/${s.task.id}/doc.html`)}`);
    const door = await s.call('GET', '/auth');
    assert.equal(door.status, 302, 'the sign-in door is open and goes straight to the provider');
    assert.equal(door.headers.get('location'), '/api/auth/oidc/start');
    const kara = await s.signIn(KARA);
    assert.equal(kara.res.status, 302);
    const set = kara.res.headers.getSetCookie();
    assert.ok(set.every((c) => !/;\s*Secure/i.test(c)), 'no cookie carries Secure on http');
    assert.match(set.find((c) => c.startsWith('wv_session_')) ?? '', new RegExp(`^wv_session_${s.w.state.meta.id}=[A-Za-z0-9_-]+; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000$`), 'the session cookie keeps its exact shape');
    assert.equal((await s.call('GET', `/e/${s.task.id}/doc.html`, { cookie: kara.cookie })).status, 200);
    assert.equal((await s.call('GET', '/api/schema', { cookie: kara.cookie })).status, 200);
    const me = await (await s.call('GET', '/api/auth/me', { cookie: kara.cookie })).json();
    assert.equal(me.account.name, 'kara');
    assert.equal(me.role, 'architect');
    assert.equal(me.sessions.length, 1);
    assert.equal(me.sessions[0].current, true);
    const row = await (await s.call('POST', '/api/tables/Task/entities', { cookie: kara.cookie, body: { name: 'By cookie' } })).json();
    assert.equal(s.w.readEntity(row.id).createdBy, 'kara');
    const bye = await s.call('POST', '/api/auth/logout', { cookie: kara.cookie });
    assert.match(bye.headers.get('set-cookie'), new RegExp(`^wv_session_${s.w.state.meta.id}=; .*Max-Age=0`));
    const after = await s.call('GET', `/e/${s.task.id}/doc.html`, { cookie: kara.cookie });
    assert.equal(after.status, 302, 'a dead cookie on a page redirects to the sign-in page');
    assert.match(after.headers.get('location'), /^\/auth\?next=%2Fe%2F/);
    assert.equal((await s.call('GET', '/api/schema', { cookie: kara.cookie })).status, 401, 'a dead cookie on the API is a JSON 401');
    const back = await s.signIn(KARA);
    assert.equal((await s.call('GET', '/api/schema', { cookie: back.cookie })).status, 200);
  } finally { s.stop(); }
});

test('routes: Bearer wins when both are present; a reader session is read-only; the You verbs list and revoke sessions', async () => {
  const s = await serve();
  try {
    const kara = await s.signIn(KARA);
    const me = await (await s.call('GET', '/api/auth/me', { cookie: kara.cookie, token: s.admin })).json();
    assert.equal(me.account.name, 'root');
    const eye = await s.signIn(EYE);
    assert.equal((await s.call('GET', `/e/${s.task.id}/doc.md`, { cookie: eye.cookie })).status, 200);
    assert.equal((await s.call('POST', '/api/tables/Task/entities', { cookie: eye.cookie, body: { name: 'x' } })).status, 403);
    assert.equal((await s.call('POST', '/api/auth/logout', { cookie: eye.cookie })).status, 200);
    const again = await s.signIn(KARA);
    assert.equal((await (await s.call('GET', '/api/auth/me', { cookie: kara.cookie })).json()).sessions.length, 2);
    assert.deepEqual(await (await s.call('DELETE', '/api/auth/sessions/others', { cookie: kara.cookie })).json(), { revoked: 1 });
    assert.equal((await s.call('GET', '/api/schema', { cookie: again.cookie })).status, 401);
    assert.equal((await s.call('GET', '/api/schema', { cookie: kara.cookie })).status, 200);
    const third = await s.signIn(KARA);
    const other = (await (await s.call('GET', '/api/auth/me', { cookie: kara.cookie })).json()).sessions.find((x) => !x.current);
    assert.deepEqual(await (await s.call('DELETE', `/api/auth/sessions/${other.id}`, { cookie: kara.cookie })).json(), { revoked: 1 });
    assert.equal((await s.call('GET', '/api/schema', { cookie: third.cookie })).status, 401);
    assert.equal(s.w.listSessions('kara').length, 1);
    assert.deepEqual(s.w.revokeSession('kara', { all: true }), { revoked: 1 });
    assert.equal((await s.call('GET', '/api/schema', { cookie: kara.cookie })).status, 401);
    assert.equal((await s.call('GET', '/api/auth/me')).status, 401);
    assert.equal((await s.call('DELETE', '/api/auth/sessions/others')).status, 401);
  } finally { s.stop(); }
});

test('routes: with requireAuth off the page is open, a session still names the actor, and the cookie is Secure under an https origin', async () => {
  const s = await serve({ requireAuth: false, origin: 'https://weave.example.com' });
  try {
    assert.equal((await s.call('GET', '/')).status, 200);
    const kara = await s.signIn(KARA);
    assert.equal(kara.res.status, 302);
    assert.match(kara.res.headers.get('set-cookie'), /; Secure$/);
    const row = await (await s.call('POST', '/api/tables/Task/entities', { cookie: kara.cookie, body: { name: 'named' } })).json();
    assert.equal(s.w.readEntity(row.id).createdBy, 'kara');
  } finally { s.stop(); }
});

const DAY = 24 * 3600_000;

test('routes: a session used daily still opens on day 29 and comes back with a refreshed cookie; one idle past 30 days goes to sign-in (Issue #710)', async () => {
  const s = await serve();
  try {
    const kara = await s.signIn(KARA);
    const [name, token] = kara.cookie.split('=');
    assert.equal(name, `wv_session_${s.w.state.meta.id}`);
    const row = () => Object.values(s.w.state.meta.sessions)[0];
    const now = Date.now();
    Object.assign(row(), {
      createdAt: new Date(now - 29 * DAY).toISOString(),
      lastSeenAt: new Date(now - 5 * 60_000).toISOString(),
      expiresAt: new Date(now - 5 * 60_000 + 30 * DAY).toISOString(),
    });
    const day29 = await s.call('GET', `/e/${s.task.id}/doc.html`, { cookie: kara.cookie });
    assert.equal(day29.status, 200);
    assert.equal(day29.headers.get('set-cookie'), `${name}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`, 'the slid session reissues the same token with a fresh lifetime');
    assert.ok(Date.parse(row().expiresAt) > now + 29.9 * DAY);
    const again = await s.call('GET', '/api/schema', { cookie: kara.cookie });
    assert.equal(again.status, 200);
    assert.equal(again.headers.get('set-cookie'), null, 'inside the minute nothing slides, so nothing is reissued');
    Object.assign(row(), { lastSeenAt: new Date(now - 31 * DAY).toISOString(), expiresAt: new Date(now - DAY).toISOString() });
    const idle = await s.call('GET', `/e/${s.task.id}/doc.html`, { cookie: kara.cookie });
    assert.equal(idle.status, 302);
    assert.match(idle.headers.get('location'), /^\/auth\?next=%2Fe%2F/);
    assert.equal(idle.headers.get('set-cookie'), `${name}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    assert.equal((await s.call('GET', '/api/schema', { cookie: kara.cookie })).status, 401);
  } finally { s.stop(); }
});

test('routes: rate limits — 10 sign-in starts a minute per IP, 5 failed callbacks; X-Forwarded-For only counts behind a trusted proxy', async () => {
  const s = await serve({ limits: null });
  try {
    let last;
    for (let i = 0; i < 10; i++) last = await s.call('GET', '/api/auth/oidc/start');
    assert.equal(last.status, 302);
    const eleventh = await s.call('GET', '/api/auth/oidc/start');
    assert.equal(eleventh.status, 429);
    assert.match(await eleventh.text(), /Too many sign-in attempts[\s\S]*href="\/auth\?signed-out=1"/);
    assert.equal((await s.call('GET', '/api/auth/oidc/start', { headers: { 'X-Forwarded-For': '203.0.113.9' } })).status, 429);
    for (let i = 0; i < 5; i++) assert.equal((await s.call('GET', '/api/auth/oidc/callback?code=x&state=nope')).status, 400);
    assert.equal((await s.call('GET', '/api/auth/oidc/callback?code=x&state=nope')).status, 429);
  } finally { s.stop(); }
  const proxied = await serve({ limits: null, trustProxy: true });
  try {
    for (let i = 0; i < 10; i++) await proxied.call('GET', '/api/auth/oidc/start', { headers: { 'X-Forwarded-For': '203.0.113.1' } });
    assert.equal((await proxied.call('GET', '/api/auth/oidc/start', { headers: { 'X-Forwarded-For': '203.0.113.1' } })).status, 429);
    assert.equal((await proxied.call('GET', '/api/auth/oidc/start', { headers: { 'X-Forwarded-For': '203.0.113.2' } })).status, 302, 'another client behind the proxy has its own bucket');
  } finally { proxied.stop(); }
});

test('WEAVE_ORIGIN is read as a bare origin, and refused otherwise; WEAVE_TRUST_PROXY is a switch', () => {
  assert.equal(originFromEnv({}), null);
  assert.equal(originFromEnv({ WEAVE_ORIGIN: 'https://weave.example.com' }), 'https://weave.example.com');
  assert.equal(originFromEnv({ WEAVE_ORIGIN: 'https://weave.example.com/' }), 'https://weave.example.com');
  assert.throws(() => originFromEnv({ WEAVE_ORIGIN: 'weave.example.com' }), /absolute URL/);
  assert.throws(() => originFromEnv({ WEAVE_ORIGIN: 'https://weave.example.com/w/studio' }), /bare origin/);
  assert.equal(trustProxyFromEnv({}), false);
  assert.equal(trustProxyFromEnv({ WEAVE_TRUST_PROXY: '1' }), true);
});

test('routes: a non-Bearer Authorization header beside a valid session cookie leaves the session in charge (Issue #1084)', async () => {
  const s = await serve();
  try {
    const kara = await s.signIn(KARA);
    const basic = { Authorization: 'Basic eDp5' };
    const withCookie = await s.call('GET', '/api/auth/me', { cookie: kara.cookie, headers: basic });
    assert.equal(withCookie.status, 200);
    assert.equal((await withCookie.json()).account.name, 'kara', 'the session account answers, not an anonymous caller');
    const bare = await s.call('GET', '/api/auth/me', { headers: basic });
    const anon = await s.call('GET', '/api/auth/me');
    assert.equal(bare.status, anon.status, 'a Basic header alone is the usual anonymous answer');
    assert.equal(bare.status, 401);
  } finally { s.stop(); }
});
