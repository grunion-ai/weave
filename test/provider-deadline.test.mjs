import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { createOidc } from '../src/oidc.js';
import { createBilling } from '../src/billing.js';
import { WeaveError } from '../src/store.js';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc');
const quick = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(500) });
const DISCOVERY = '/.well-known/openid-configuration';

async function provider(t, { stalls = null, moves = null } = {}) {
  const hits = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://provider').pathname;
    hits.push(path);
    if (path === moves) { res.writeHead(302, { Location: '/elsewhere' }); res.end(); return; }
    if (path === stalls) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{');
      setTimeout(() => { gc(); gc(); }, 10);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(path === DISCOVERY
      ? { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks`, userinfo_endpoint: `${base}/userinfo` }
      : {}));
  });
  await new Promise((up) => server.listen(0, '127.0.0.1', up));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { hits, oidc: createOidc({ issuer: base, clientId: 'weave', ...(stalls ? { fetch: quick } : {}) }) };
}

const CALLS = {
  'the discovery read': [DISCOVERY, (oidc) => oidc.begin({ redirectUri: 'http://127.0.0.1/callback' })],
  'the token request': ['/token', (oidc) => oidc.redeem({ code: 'c', redirectUri: 'http://127.0.0.1/callback', verifier: 'v', nonce: 'n' })],
  'the account read': ['/userinfo', (oidc) => oidc.identify('token')],
};

for (const [name, [path, call]] of Object.entries(CALLS)) {
  test(`${name} ends at its deadline when the body stalls and a GC runs after the headers (Issue #1952)`, { timeout: 5000 }, async (t) => {
    const { oidc } = await provider(t, { stalls: path });
    await assert.rejects(call(oidc), /The identity provider answered 200 at/);
  });

  test(`${name} never follows a redirect and reads as a provider that does not answer (Issue #1952)`, { timeout: 5000 }, async (t) => {
    const { oidc, hits } = await provider(t, { moves: path });
    await assert.rejects(call(oidc), (err) => !(err instanceof WeaveError));
    assert.equal(hits.at(-1), path);
    assert.ok(!hits.includes('/elsewhere'));
  });
}

test('the sign-in probe ends at its deadline too, and reports a redirect as unreachable (Issue #1952)', { timeout: 5000 }, async (t) => {
  const stalled = await provider(t, { stalls: '/token' });
  assert.equal((await stalled.oidc.probe()).status, 200);
  const moved = await provider(t, { moves: '/token' });
  const seen = await moved.oidc.probe();
  assert.deepEqual([seen.ok, seen.code], [false, 'unreachable']);
  assert.ok(!moved.hits.includes('/elsewhere'));
});

test('a billing read ends at its deadline when the body stalls and a GC runs after the headers (Issue #1952)', { timeout: 5000 }, async (t) => {
  const server = createServer((_, res) => { res.writeHead(200); res.write('{'); setTimeout(() => { gc(); gc(); }, 10); });
  await new Promise((up) => server.listen(0, '127.0.0.1', up));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const billing = createBilling({ secretKey: 'sk_test_fixture', plan: 'pro', fetch: (url, init) => quick(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`, init) });
  assert.equal(await billing.seatPrice(), null);
});

test('no server call asks fetch to fail on a redirect, the mode that loses the deadline (Issue #1952)', () => {
  const dir = new URL('../src/', import.meta.url);
  const named = readdirSync(dir).filter((f) => f.endsWith('.js') && /redirect:\s*['"]error['"]/.test(readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(named, []);
});
