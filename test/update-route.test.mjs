import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir } from './lib/temp.mjs';

process.env.WEAVE_KEYSTORE ??= join(tempDir('weave-update-'), 'keystore.json');
const { Weave } = await import('../src/engine.js');
const { startServer } = await import('../src/server.js');

const RELEASE = { latestRelease: '9.9.9', releaseBehind: true, releaseCheckedAt: '2026-12-23T00:00:00.000Z' };
async function serving(options, run) {
  const w = new Weave();
  w.createSpace({ name: 'S' });
  const token = (name, role) => w.createSession(w.createAccount({ name, role }).account.id).token;
  const who = { architect: token('Ada', 'architect'), editor: token('Ed', 'editor'), observer: token('Ob', 'observer') };
  w.setRequireAuth(true);
  const { server, port } = await startServer(w, { port: 0, build: () => RELEASE, ...options });
  const call = (role, method, path) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(role ? { cookie: `wv_session_${w.state.meta.id}=${who[role]}` } : {}) }, ...(method === 'POST' ? { body: '{}' } : {}) });
  try { await run(call, port); } finally { server.close(); }
}

test('POST /api/update starts the install for an architect and refuses everyone else (Feature #408)', async () => {
  let started = 0;
  const installer = { ready: true, failed: { version: '9.9.8', reason: 'old news' }, start: () => { started++; } };
  await serving({ installer }, async (call) => {
    for (const [role, status] of [[null, 401], ['observer', 403], ['editor', 403]]) assert.equal((await call(role, 'POST', '/api/update')).status, status, `${role ?? 'nobody'}`);
    assert.equal(started, 0);
    const r = await call('architect', 'POST', '/api/update');
    assert.deepEqual([r.status, await r.json(), started, installer.failed], [202, { ok: true }, 1, null]);
  });
});

test('a server that cannot install a release says so, and health offers the install only where it can (Feature #408)', async () => {
  await serving({}, async (call) => {
    const r = await call('architect', 'POST', '/api/update');
    assert.deepEqual([r.status, (await r.json()).code], [409, 'unsupported']);
    assert.equal((await (await call('architect', 'GET', '/api/health')).json()).installs, undefined);
  });
  const installer = { ready: true, failed: null, start() {} };
  await serving({ installer }, async (call) => {
    const health = async (role) => (await call(role, 'GET', '/api/health')).json();
    const h = await health('architect');
    assert.deepEqual([h.installs, h.updateFailed, h.latestRelease], [true, undefined, '9.9.9']);
    installer.failed = { version: '9.9.9', reason: 'the worker never listened' };
    assert.deepEqual((await health('architect')).updateFailed, installer.failed);
    const e = await health('editor');
    assert.deepEqual([e.installs, e.latestRelease, typeof e.version], [undefined, undefined, 'string'], 'an editor learns the running version and nothing about installs');
    assert.equal((await health(null)).version, undefined, 'a visitor who is not signed in learns no version');
  });
});

test('with the release check off, health tells a signed-in page never to offer an update (Feature #408)', async () => {
  await serving({ updates: false }, async (call) => {
    for (const role of ['architect', 'observer']) assert.equal((await (await call(role, 'GET', '/api/health')).json()).updates, false, role);
  });
  await serving({}, async (call) => {
    assert.equal((await (await call('observer', 'GET', '/api/health')).json()).updates, undefined);
  });
});

test('only the workspace the server is built on decides who installs, whatever workspace the request names (Feature #408)', async () => {
  const [other, open] = [new Weave(), new Weave()];
  for (const w of [other, open]) w.createSpace({ name: 'S' });
  const olga = other.createSession(other.createAccount({ name: 'Olga', role: 'architect' }).account.id).token;
  other.setRequireAuth(true);
  let started = 0;
  const installer = { ready: true, failed: { version: '9.9.9', reason: 'the worker never listened' }, start: () => { started++; } };
  await serving({ installer, workspaces: { other, open } }, async (call, port) => {
    const as = (cookie, method, path) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, ...(method === 'POST' ? { body: '{}' } : {}) });
    for (const [who, at] of [[null, '/w/open'], [`wv_session_${other.state.meta.id}=${olga}`, '/w/other']]) {
      assert.equal((await as(who, 'POST', `${at}/api/update`)).status, 401, at);
      const h = await (await as(who, 'GET', `${at}/api/health`)).json();
      assert.deepEqual([h.ok, h.installs, h.updateFailed], [true, undefined, undefined], at);
    }
    assert.equal(started, 0);
    assert.equal((await call('editor', 'POST', '/w/open/api/update')).status, 403);
    assert.equal((await call('architect', 'POST', '/w/open/api/update')).status, 202, 'the architect of the server may press from any workspace');
    assert.equal(started, 1);
  });
});
