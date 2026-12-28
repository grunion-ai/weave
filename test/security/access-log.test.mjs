import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { request } from 'node:http';
import { tempDir } from '../lib/temp.mjs';
process.env.WEAVE_KEYSTORE ??= join(tempDir('weave-sec-'), 'keystore.json');
const { Weave } = await import('../../src/engine.js');
const { withServer } = await import('../lib/fixtures.mjs');

const ID = /^[0-9a-f]{8}$/;
const PREFIX = 'weave: access ';

function walled() {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'Task' });
  const { token } = w.createAccount({ name: 'root', role: 'admin' });
  w.setRequireAuth(true);
  return { w, token };
}

function capture() {
  const kept = { log: console.log, error: console.error };
  const lines = [];
  console.log = (...a) => lines.push(a.map(String).join(' '));
  console.error = (...a) => lines.push(a.map(String).join(' '));
  return { lines, restore: () => Object.assign(console, kept) };
}

const records = (lines) => lines.filter((l) => l.startsWith(PREFIX)).map((l) => JSON.parse(l.slice(PREFIX.length)));
const settled = () => new Promise((done) => setTimeout(done, 50));

const raw = (base, path, headers) => new Promise((done, fail) => {
  const req = request(`${base}${path}`, { headers }, (res) => { res.resume(); res.on('end', () => done(res)); });
  req.on('error', fail);
  req.end();
});

test('the auth, size, rate, host and method gates each answer with an X-Request-Id, and a success carries none (Issue #1647)', async () => {
  const { w, token } = walled();
  const auth = { Authorization: `Bearer ${token}` };
  await withServer(w, { limits: { paint: 1 }, paintLog: () => {}, deployToken: 'deploy-secret-value' }, async ({ fetch, base }) => {
    const ok = await fetch('/api/health');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('x-request-id'), null);

    const seen = new Set();
    const refused = async (res, status) => {
      assert.equal(res.status ?? res.statusCode, status);
      const id = res.headers.get?.('x-request-id') ?? res.headers['x-request-id'];
      assert.match(id ?? '', ID, `the ${status} names its request`);
      assert.ok(!seen.has(id), 'each answer has its own id');
      seen.add(id);
    };
    await refused(await fetch('/api/spaces'), 401);
    await refused(await fetch('/api/entities/nope', { headers: auth }), 404);
    await refused(await fetch('/api/markdown', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ markdown: 'x'.repeat(1024 * 1024 + 1) }) }), 413);
    await refused(await fetch('/_supervisor/workspaces'), 401);
    await refused(await fetch('/_supervisor/workspaces', { method: 'POST', headers: { Authorization: 'Bearer deploy-secret-value' } }), 405);
    await refused(await fetch('/api/%E0%A4%A'), 400);
    await refused(await raw(base, '/api/spaces', { Host: 'elsewhere.example' }), 421);
    await refused(await fetch('/api/spaces', { method: 'POST', headers: { ...auth, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' }), 403);
    await fetch('/api/paint', { method: 'POST', body: '[]' });
    await refused(await fetch('/api/paint', { method: 'POST', body: '[]' }), 429);
  });
});

test('a 500 answers with the id its body names in the header too (Issue #1647)', async () => {
  const w = new Weave();
  w.universalSearch = () => { throw new Error('boom at /secret/path'); };
  const log = capture();
  try {
    await withServer(w, async ({ fetch }) => {
      const res = await fetch('/api/search?q=x');
      assert.equal(res.status, 500);
      const body = await res.json();
      assert.match(body.id, ID);
      assert.equal(res.headers.get('x-request-id'), body.id);
    });
  } finally { log.restore(); }
});

test('with the access log on, every response leaves one line with method, path, status, ms, actor, workspace and the id an error answered with (Issue #1647)', async () => {
  const { w, token } = walled();
  const log = capture();
  let ids;
  try {
    await withServer(w, { accessLog: true }, async ({ fetch, base }) => {
      const denied = await fetch('/api/spaces');
      const listed = await fetch('/api/spaces', { headers: { Authorization: `Bearer ${token}` } });
      const misdirected = await raw(base, '/api/spaces', { Host: 'elsewhere.example' });
      assert.deepEqual([denied.status, listed.status, misdirected.statusCode], [401, 200, 421]);
      ids = [denied.headers.get('x-request-id'), misdirected.headers['x-request-id']];
      await settled();
    });
  } finally { log.restore(); }
  const [denied, listed, misdirected] = records(log.lines);
  assert.equal(records(log.lines).length, 3, 'one line per response');
  assert.deepEqual(Object.keys(denied), ['method', 'path', 'status', 'ms', 'actor', 'workspace', 'id']);
  assert.deepEqual({ ...denied, ms: 0 }, { method: 'GET', path: '/api/spaces', status: 401, ms: 0, actor: null, workspace: w.state.meta.name, id: ids[0] });
  assert.ok(denied.ms >= 0 && denied.ms < 60_000);
  assert.match(listed.actor, /^account:[0-9a-f-]{36}$/);
  assert.deepEqual({ ...listed, ms: 0, actor: '' }, { method: 'GET', path: '/api/spaces', status: 200, ms: 0, actor: '', workspace: w.state.meta.name });
  assert.deepEqual({ ...misdirected, ms: 0 }, { method: 'GET', path: '/api/spaces', status: 421, ms: 0, actor: null, workspace: null, id: ids[1] });
});

test('the access log is off unless WEAVE_ACCESS_LOG is 1', async () => {
  const prior = process.env.WEAVE_ACCESS_LOG;
  const log = capture();
  const counts = [];
  try {
    for (const value of [undefined, 'true', '0', '1']) {
      if (value === undefined) delete process.env.WEAVE_ACCESS_LOG; else process.env.WEAVE_ACCESS_LOG = value;
      log.lines.length = 0;
      await withServer(new Weave(), async ({ fetch }) => { await fetch('/api/entities/nope'); await settled(); });
      counts.push(records(log.lines).length);
    }
  } finally {
    log.restore();
    if (prior === undefined) delete process.env.WEAVE_ACCESS_LOG; else process.env.WEAVE_ACCESS_LOG = prior;
  }
  assert.deepEqual(counts, [0, 0, 0, 1]);
});

test('no log line carries a token, a cookie, a query string, a header value or a request body (Issue #1647)', async () => {
  const { w, token } = walled();
  const share = 'wvs_SHARETOKENVALUE0123456789';
  const secrets = [token, token.slice(4), share, 'SHARETOKENVALUE', 'COOKIEVALUE', 'QUERYVALUE', 'BODYVALUE', 'HEADERVALUE', 'INVITEVALUE', 'OPAQUE0123456789OPAQUE0123456789OPAQUE'];
  const log = capture();
  w.universalSearch = () => { throw new Error('boom'); };
  try {
    await withServer(w, { accessLog: true }, async ({ fetch }) => {
      const headers = { Authorization: `Bearer ${token}`, Cookie: 'weave_session=COOKIEVALUE', 'X-Custom': 'HEADERVALUE', 'Content-Type': 'application/json' };
      await fetch(`/api/spaces?token=${token}&q=QUERYVALUE`, { headers });
      await fetch('/api/spaces', { method: 'POST', headers, body: JSON.stringify({ name: 'BODYVALUE' }) });
      await fetch('/api/tables', { method: 'POST', headers, body: JSON.stringify({ space: 'missing', name: 'BODYVALUE' }) });
      await fetch(`/s/${share}/api/spaces?q=QUERYVALUE`);
      await fetch(`/s/wvs%5FSHARETOKENVALUE0123456789/api/spaces`);
      await fetch('/api/start/invites/acme/INVITEVALUE', { method: 'POST', headers, body: '{}' });
      await fetch('/api/files/OPAQUE0123456789OPAQUE0123456789OPAQUE', { headers });
      await fetch(`/api/search?q=QUERYVALUE&token=${token}`, { headers });
      await fetch(`/api/search/${share}?q=QUERYVALUE`, { headers: { Authorization: `Bearer ${token}x` } });
      await settled();
    });
    await withServer(new Weave(), { accessLog: true }, async ({ fetch }) => {
      const named = await fetch('/api/spaces', { headers: { 'X-Weave-Actor': 'HEADERVALUE' } });
      assert.equal(named.status, 200);
      await settled();
    });
  } finally { log.restore(); }
  assert.equal(records(log.lines).length, 10);
  assert.equal(records(log.lines).at(-1).actor, 'unverified');
  assert.ok(log.lines.some((l) => /^weave: request [0-9a-f]{8} failed/.test(l)), 'the 500 left its error line');
  const all = log.lines.join('\n');
  for (const secret of secrets) assert.ok(!all.includes(secret), `a log line carries ${secret}:\n${all}`);
});

test('a logged path keeps the route, masks what could open a door and stays one bounded line (Issue #1647)', async () => {
  const log = capture();
  try {
    await withServer(new Weave(), { accessLog: true }, async ({ fetch, base }) => {
      await fetch('/api/entities/Task%2399?fields=Name');
      await fetch('/e/99999999-1111-4222-8333-444455556666');
      await fetch('/w/acme/s/wvs_abcDEF-123_x/api/spaces');
      await fetch('/s/wvv%5Fabc/api/forms/f/submit');
      await fetch('/w/acme/api/start/invites/acme/abc123', { method: 'POST' });
      await fetch(`/api/files/${'a'.repeat(32)}`);
      await fetch('/api/%E0%A4%A');
      await raw(base, '/a%0Ab%0Dc%1B%E2%80%A8', {});
      await fetch(`/${'x/'.repeat(300)}`);
      await settled();
    });
  } finally { log.restore(); }
  const logged = log.lines.filter((l) => l.startsWith(PREFIX));
  assert.ok(logged.every((l) => !/[\n\r\u2028]/.test(l)), 'each record is one line');
  const paths = records(log.lines).map((r) => r.path);
  assert.deepEqual(paths.slice(0, 8), [
    '/api/entities/Task#99',
    '/e/99999999-1111-4222-8333-444455556666',
    '/w/acme/s/wvs_…/api/spaces',
    '/s/wvv_…/api/forms/f/submit',
    '/w/acme/api/start/invites/acme/…',
    '/api/files/…',
    '(malformed)',
    '/a?b?c??',
  ]);
  assert.equal(paths[8].length, 201);
});
