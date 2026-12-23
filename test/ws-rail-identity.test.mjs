import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { startIdp, serveOidc, cookieOf } from './lib/idp.mjs';

const KYLE = { sub: 'user_kyle', email: 'kyle@example.com', email_verified: true };
const EVE = { sub: 'user_eve', email: 'eve@example.com', email_verified: true };

function workspace(name, issuer) {
  const w = new Weave();
  w.state.meta.name = name;
  w.createSpace({ name: 'Dev' });
  for (const [account, who] of [['kyle', KYLE], ['eve', EVE]]) {
    w.createAccount({ name: account, role: 'editor' });
    w.redeemIdentityInvite(w.linkIdentity(account, { issuer }).code, { issuer, subject: who.sub });
  }
  w.setRequireAuth(true);
  return w;
}

async function serve() {
  const idp = await startIdp();
  try {
    const s = await serveOidc(workspace('home', idp.issuer), idp, { workspaces: { alpha: workspace('alpha', idp.issuer), beta: workspace('beta', idp.issuer) } });
    return { ...s, idp };
  } catch (err) { idp.stop(); throw err; }
}

function browser(s) {
  const jar = new Map();
  const sets = [];
  const take = (res) => {
    for (const c of res.headers.getSetCookie()) {
      sets.push(c);
      const [pair, ...attrs] = c.split('; ');
      const i = pair.indexOf('=');
      if (!pair.slice(i + 1) || attrs.includes('Max-Age=0')) jar.delete(pair.slice(0, i));
      else jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  };
  const header = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  return {
    jar, sets,
    call: async (method, path) => take(await s.call(method, path, { cookie: header() || undefined })),
    signIn: async (ws, claims) => {
      const start = await s.call('GET', `/w/${ws}/api/auth/oidc/start?next=${encodeURIComponent(`/w/${ws}/`)}`);
      const back = s.idp.approve(start.headers.get('location'), claims);
      return take(await s.call('GET', back.pathname + back.search, { cookie: [header(), cookieOf(start)].filter(Boolean).join('; ') }));
    },
  };
}

test('the app shell stamps a readable rail identity that names nobody (Issue #1850)', async () => {
  const s = await serve();
  try {
    const b = browser(s);
    await b.signIn('alpha', KYLE);
    const page = await b.call('GET', '/w/alpha/');
    assert.equal(page.status, 200);
    const stamp = b.sets.findLast((c) => c.startsWith('wv_rail_id='));
    assert.ok(stamp, 'the shell response carries the stamp, so it is on the document before ws-boot.js runs');
    assert.match(stamp, /^wv_rail_id=[0-9a-f]{16}; SameSite=Lax; Path=\/; Max-Age=\d+$/, 'host-only, readable by the boot script, an opaque hex digest');
    assert.doesNotMatch(stamp, /HttpOnly/);
    const value = b.jar.get('wv_rail_id');
    for (const secret of ['user_kyle', 'kyle', 'example.com', ...[...b.jar].filter(([k]) => k.startsWith('wv_session')).map(([, v]) => v)]) {
      assert.ok(!value.includes(secret), `the stamp carries no ${secret}`);
    }
    await b.signIn('beta', KYLE);
    await b.call('GET', '/w/beta/');
    assert.equal(b.jar.get('wv_rail_id'), value, 'one person keeps one stamp across the workspaces of an origin, so a switch still paints from the cache');
    const before = b.sets.length;
    await b.call('GET', '/w/alpha/');
    assert.equal(b.sets.slice(before).filter((c) => c.startsWith('wv_rail_id=')).length, 0, 'an unchanged stamp is not resent');
  } finally { s.stop(); }
});

test('a second account signing in on the same browser rotates the stamp (Issue #1850)', async () => {
  const s = await serve();
  try {
    const b = browser(s);
    await b.signIn('alpha', KYLE);
    await b.call('GET', '/w/alpha/');
    const kyle = b.jar.get('wv_rail_id');
    await b.signIn('alpha', EVE);
    await b.call('GET', '/w/alpha/');
    assert.ok(b.jar.get('wv_rail_id'), 'eve gets a stamp of her own');
    assert.notEqual(b.jar.get('wv_rail_id'), kyle, 'a cache kyle wrote no longer matches, so eve never sees his chips');
  } finally { s.stop(); }
});

test('signing out clears the rail identity (Issue #1850)', async () => {
  const s = await serve();
  try {
    const b = browser(s);
    await b.signIn('alpha', KYLE);
    await b.call('GET', '/w/alpha/');
    assert.ok(b.jar.has('wv_rail_id'));
    const bye = await b.call('POST', '/w/alpha/api/auth/logout');
    assert.equal(bye.status, 200);
    assert.ok(bye.headers.getSetCookie().some((c) => /^wv_rail_id=; SameSite=Lax; Path=\/; Max-Age=0$/.test(c)), 'the logout answer expires the stamp');
    assert.equal(b.jar.has('wv_rail_id'), false);
  } finally { s.stop(); }
});
