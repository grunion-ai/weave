import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { handleMcpMessage } from '../src/mcp.js';
import { startServer } from '../src/server.js';
import { startIdp, serveOidc } from './lib/idp.mjs';
import { unwrapData } from './lib/fixtures.mjs';
import { tempDir } from './lib/temp.mjs';
import { noisePng, paddedPdf, sha256 } from './lib/synthetic-files.mjs';
import { hit } from './lib/host-request.mjs';

const KB = 1000;
const MB = 1000 * KB;
const JPEG = Buffer.concat([Buffer.from('ffd8ffe000104a464946', 'hex'), Buffer.alloc(40, 7)]);
const HEIC = Buffer.concat([Buffer.from('00000018667479706865696300000000', 'hex'), Buffer.alloc(40, 7)]);

function seed(w) {
  w.createSpace({ name: 'Ledger' });
  w.createTable({ space: 'Ledger', name: 'Purchase' });
  w.addField('Purchase', { name: 'Papers', type: 'attachments' });
  w.addField('Purchase', { name: 'Notes', type: 'document' });
  return w.createEntity('Purchase', { Name: 'Private dinner' });
}
const caller = (base, rowId, headers = {}) => async (args = {}, prefix = '') => {
  const res = await fetch(`${base}${prefix}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_attach_file', arguments: { entity: rowId, name: 'receipt.png', mime: 'image/png', ...args } } }) });
  const { result } = await res.json();
  const text = result.content[0].text;
  return result.isError ? { isError: true, text } : JSON.parse(unwrapData(text));
};
async function guardedServer({ name = null, ...options } = {}) {
  const w = new Weave();
  if (name) w.state.meta.name = name;
  const row = seed(w);
  w.createAccount({ name: 'root', role: 'architect' });
  w.createAccount({ name: 'agent', role: 'editor' });
  const idp = await startIdp();
  w.redeemIdentityInvite(w.linkIdentity('agent', { issuer: idp.issuer }).code, { issuer: idp.issuer, subject: 'agent' });
  w.setRequireAuth(true);
  const s = await serveOidc(w, idp, { workspaces: { other: new Weave() }, ...options });
  return { ...s, w, row, attach: caller(s.base, row.id, { Authorization: `Bearer ${idp.mint({ sub: 'agent' })}` }) };
}
async function openServer(workspaces = {}, options = {}) {
  const w = new Weave({ path: join(tempDir('weave-upload-page-'), 'w.db') });
  const row = seed(w);
  const { server } = await startServer(w, { port: 0, workspaces, ...options });
  const base = `http://localhost:${server.address().port}`;
  return { w, row, base, attach: caller(base, row.id), stop: () => server.close() };
}
const tokenOf = (link) => new URL(link.uploadPage).hash.slice(1);
const apiOf = (link) => link.uploadPage.replace(/\/upload#.*$/, '/api/uploads');
const look = (link, attempt) => fetch(apiOf(link), { headers: { Authorization: `Bearer ${tokenOf(link)}`, ...(attempt ? { 'X-Weave-Upload-Attempt': attempt } : {}) } });
const send = (link, bytes, { name = 'IMG_0042.PNG', type = 'image/png', headers = {} } = {}) => fetch(apiOf(link), {
  method: 'PUT', body: bytes, headers: { Authorization: `Bearer ${tokenOf(link)}`, 'Content-Type': 'application/octet-stream', 'X-Weave-File-Name': encodeURIComponent(name), 'X-Weave-File-Type': type, ...headers },
});
const filesOf = (s) => s.w.getEntity(s.row.id).files;
const notes = (s) => s.w.getDoc(s.row.id, 'Notes') ?? '';

test('a call with no file says nothing is saved and hands back a page link that lasts an hour (Issue #2224)', async () => {
  const s = await guardedServer();
  const clock = Date.now;
  const asked = clock();
  try {
    Date.now = () => asked;
    const link = await s.attach();
    assert.equal(link.saved, false);
    assert.match(link.uploadPage, /\/upload#wvu_[A-Za-z0-9_-]{43}$/);
    assert.match(link.next, /Nothing is saved yet/);
    assert.match(link.next, /weave_get_entity/);
    assert.equal(link.expiresAt, new Date(asked + 60 * 60 * 1000).toISOString());
    assert.equal(filesOf(s).length, 0);
    const put = await s.attach({ prepare: true, size: 4 });
    assert.equal(put.saved, false);
    assert.match(put.next, /without prepare/);
  } finally { Date.now = clock; s.stop(); }
});

test('an agent with no HTTP caller hears that nothing was saved and how to attach from the CLI', () => {
  const w = new Weave();
  const row = seed(w);
  const ask = (args) => handleMcpMessage(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_attach_file', arguments: { entity: row.id, name: 'receipt.png', ...args } } }).result;
  const bare = ask({});
  assert.equal(bare.isError, true);
  assert.match(bare.content[0].text, /Nothing was saved/);
  assert.match(bare.content[0].text, /weave file attach/);
  const cut = ask({ contentBase64: JPEG.toString('base64').slice(0, 20), size: JPEG.length });
  assert.equal(cut.isError, true);
  assert.match(cut.content[0].text, /15 bytes.*50|50.*15 bytes/);
  assert.match(cut.content[0].text, /Nothing was saved/);
  assert.equal(w.getEntity(row.id).files.length, 0);
});

test('opening the page shows nothing from the workspace and a link preview never uses it up', async () => {
  const s = await guardedServer();
  try {
    const link = await s.attach({ document: 'Notes' });
    const page = link.uploadPage.split('#')[0];
    for (const method of ['HEAD', 'GET', 'GET']) {
      const res = await fetch(page, { method, headers: { 'User-Agent': 'Slackbot-LinkExpanding 1.0' } });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('referrer-policy'), 'same-origin');
      assert.match(res.headers.get('content-security-policy'), /default-src 'none'.*connect-src 'self'/);
      assert.doesNotMatch(await res.text(), /Private dinner|Purchase|Ledger|receipt|wvu_[A-Za-z0-9]/);
    }
    const state = await (await look(link)).json();
    assert.deepEqual(Object.keys(state).sort(), ['expiresAt', 'maxBytes', 'name', 'picture', 'state']);
    assert.deepEqual([state.state, state.name, state.picture], ['ready', 'receipt.png', true]);
    assert.equal((await send(link, JPEG, { headers: { 'X-Weave-Upload-Attempt': 'tab-one' } })).status, 201);
    assert.deepEqual(await (await look(link, 'tab-one')).json(), { state: 'used', mine: true, placed: 'picture' });
    assert.deepEqual(await (await look(link, 'tab-two')).json(), { state: 'used', mine: false, placed: 'picture' });
  } finally { s.stop(); }
});

for (const [label, bytes, name, type] of [
  ['300 KB photo', noisePng(300 * KB), 'IMG_0042.PNG', 'image/png'],
  ['5 MB photo', noisePng(5 * MB), 'IMG_0043.PNG', 'image/png'],
  ['2 MB PDF', paddedPdf(2 * MB), 'scan.pdf', 'application/pdf'],
]) {
  test(`a ${label} arrives byte for byte through the page, the direct address and a self-hosted server`, async () => {
    for (const start of [guardedServer, openServer]) {
      const s = await start();
      try {
        const link = await s.attach({ field: 'Papers', document: 'Notes', name: 'paper', mime: type });
        const res = await send(link, bytes, { name, type });
        assert.equal(res.status, 201, await res.clone().text());
        const grant = await s.attach({ document: 'Notes', name, mime: type, prepare: true, size: bytes.length });
        const direct = await fetch(grant.url, { method: grant.method, headers: grant.headers, body: bytes });
        assert.equal(direct.status, 201, await direct.clone().text());
        const files = filesOf(s);
        assert.deepEqual(files.map((f) => f.size), [bytes.length, bytes.length]);
        for (const f of files) assert.equal(sha256(s.w.readFile(f.id).bytes), sha256(bytes));
        for (const f of files) assert.equal(f.mime, type);
        assert.ok(files[0].name.startsWith('paper.'), files[0].name);
        assert.deepEqual(s.w.getEntity(s.row.id).values[s.w.getField('Purchase', 'Papers').id], [files[0].id]);
        for (const f of files) assert.equal(notes(s).includes(type === 'application/pdf' ? `[${f.name}](/w/${s.w.state.meta.id}/api/files/${f.id})` : `![${f.name}](/api/files/${f.id})`), true, notes(s));
      } finally { s.stop(); }
    }
  });
}

test('a failed try leaves the page usable, one file uses it, and a second is refused', async () => {
  const s = await guardedServer();
  try {
    const link = await s.attach();
    const over = await send(link, Buffer.alloc(10 * 1024 * 1024 + 1));
    assert.equal(over.status, 413);
    const url = new URL(apiOf(link));
    await new Promise((done) => {
      const sock = connect(Number(url.port), '127.0.0.1', () => {
        sock.write(`PUT ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\nAuthorization: Bearer ${tokenOf(link)}\r\nContent-Length: 5000\r\n\r\npartial`);
        setTimeout(() => { sock.destroy(); done(); }, 100);
      });
    });
    for (let n = 0; n < 50 && (await (await look(link)).json()).state !== 'ready'; n++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(filesOf(s).length, 0);
    assert.equal((await send(link, Buffer.alloc(0))).status, 400);
    assert.equal((await send(link, JPEG)).status, 201);
    assert.equal((await send(link, JPEG)).status, 401);
    assert.equal(filesOf(s).length, 1);
  } finally { s.stop(); }
});

test('two sends at once on one page store one file', async () => {
  const s = await openServer();
  try {
    const link = await s.attach();
    const replies = await Promise.all([1, 2, 3].map(() => send(link, noisePng(300 * KB))));
    assert.equal(replies.filter((r) => r.status === 201).length, 1, replies.map((r) => r.status).join());
    assert.ok(replies.every((r) => [201, 401, 409].includes(r.status)));
    assert.equal(filesOf(s).length, 1);
  } finally { s.stop(); }
});

test('the page holds no more than the account that asked for it, and ends with the hour', async () => {
  const s = await guardedServer();
  try {
    const link = await s.attach();
    const auth = { Authorization: `Bearer ${tokenOf(link)}` };
    for (const path of [`/api/entities/${s.row.id}`, '/api/schema', '/api/files/x', '/w/other/api/uploads']) assert.equal((await fetch(s.base + path, { headers: auth })).status, 401, path);
    assert.equal((await fetch(`${s.base}/w/other/api/uploads`, { method: 'PUT', headers: auth, body: 'x' })).status, 401);
    assert.equal((await fetch(apiOf(link).replace('localhost', '127.0.0.1'), { method: 'PUT', headers: auth, body: 'x' })).status, 401);
    assert.equal((await fetch(apiOf(link), { headers: { Authorization: 'Bearer wvu_guess' } })).status, 401);
    s.w.setAccountRole('agent', 'observer');
    assert.equal((await send(link, JPEG)).status, 403);
    assert.equal((await s.attach()).isError, true);
    s.w.setAccountRole('agent', 'editor');
    const now = Date.now;
    Date.now = () => now() + 61 * 60 * 1000;
    try {
      assert.equal((await send(link, JPEG)).status, 401);
      assert.equal((await look(link)).status, 401);
    } finally { Date.now = now; }
    const orphan = await s.attach();
    s.w.deleteAccount('agent');
    assert.equal((await send(orphan, JPEG)).status, 401);
    assert.equal(filesOf(s).length, 0);
  } finally { s.stop(); }
});

test('a deleted record takes no file, and one account holds twenty open pages at most', async () => {
  const s = await guardedServer();
  try {
    const link = await s.attach();
    for (let n = 1; n < 20; n++) assert.equal((await s.attach()).saved, false);
    const more = await s.attach();
    assert.equal(more.isError, true);
    assert.match(more.text, /20 upload pages/);
    s.w.deleteEntity(s.row.id);
    assert.equal((await send(link, JPEG)).status, 404);
  } finally { s.stop(); }
});

test('a file placed in a document takes its type from its bytes, a picture by its short address and a link by the workspace id', async () => {
  const other = new Weave();
  const row = seed(other);
  const s = await openServer({ other });
  try {
    const inOther = caller(s.base, row.id);
    const typed = await inOther({ name: 'a]b.png', document: 'Notes', contentBase64: JPEG.toString('base64') }, '/w/other');
    assert.equal(typed.mime, 'image/jpeg');
    assert.equal(typed.document, 'Notes');
    assert.equal(typed.placed, 'picture');
    const link = await inOther({ document: 'Notes' }, '/w/other');
    const heic = await send(link, HEIC, { name: 'IMG_1.HEIC', type: 'image/heic' });
    assert.equal((await heic.json()).placed, 'link');
    const [a, b] = other.getEntity(row.id).files;
    assert.equal(b.name, 'receipt.heic');
    assert.equal(other.getDoc(row.id, 'Notes'), `![a b.png](/api/files/${a.id})\n\n[receipt.heic](/w/${other.state.meta.id}/api/files/${b.id})`);
    for (const f of [a]) assert.equal((await fetch(`${s.base}/w/other/api/files/${f.id}`)).headers.get('content-type'), 'image/jpeg');
  } finally { s.stop(); }
});

test('a document that refuses the picture leaves no file behind', async () => {
  const s = await openServer();
  try {
    const dir = join(s.w.store.path, '..', 'files');
    for (const args of [{ document: 'Papers' }, { document: 'Nope' }]) {
      assert.equal((await s.attach({ ...args, contentBase64: JPEG.toString('base64') })).isError, true);
      assert.equal((await s.attach(args)).isError, true);
    }
    s.w.appendDoc = () => { throw new Error('the write failed'); };
    assert.equal((await s.attach({ document: 'Notes', contentBase64: JPEG.toString('base64') })).isError, true);
    delete s.w.appendDoc;
    assert.equal(filesOf(s).length, 0);
    assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], []);
  } finally { s.stop(); }
});

const slowSend = (link, attempt = '') => {
  let feed;
  const body = new ReadableStream({ start(c) { feed = c; c.enqueue(JPEG.subarray(0, 20)); } });
  const answer = fetch(apiOf(link), { method: 'PUT', body, duplex: 'half', headers: { Authorization: `Bearer ${tokenOf(link)}`, 'X-Weave-File-Name': 'a.jpg', 'X-Weave-File-Type': 'image/jpeg', 'X-Weave-Upload-Attempt': attempt } });
  answer.catch(() => {});
  return { answer, finish: () => { try { feed.enqueue(JPEG.subarray(20)); feed.close(); } catch {} } };
};
const until = async (link, want) => {
  for (let n = 0; n < 200; n++) {
    if ((await (await look(link)).json()).state === want) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`the page never read ${want}`);
};

test('the same attempt sent again answers with the saved result and stores nothing more', async () => {
  const s = await openServer();
  try {
    const link = await s.attach({ document: 'Notes' });
    const headers = { 'X-Weave-Upload-Attempt': 'photo-one' };
    const first = await send(link, JPEG, { headers });
    assert.deepEqual(await first.json(), { saved: true, placed: 'picture' });
    const again = await send(link, JPEG, { headers });
    assert.equal(again.status, 201);
    assert.deepEqual(await again.json(), { saved: true, placed: 'picture' });
    assert.equal((await send(link, JPEG, { headers: { 'X-Weave-Upload-Attempt': 'photo-two' } })).status, 401);
    assert.equal((await send(link, JPEG)).status, 401);
    assert.equal(filesOf(s).length, 1);
  } finally { s.stop(); }
});

test('no refusal on an upload page names the workspace, its tables or its fields', async () => {
  const words = /Purchase|Papers|Notes|Ledger|Private dinner|Memo|agent|root|account|workspace|schema/i;
  const breaks = {
    'the field is gone': (s) => s.w.deleteField('Purchase', 'Papers'),
    'the document is gone': (s) => s.w.deleteField('Purchase', 'Notes'),
    'the record is gone': (s) => s.w.deleteEntity(s.row.id),
    'the role is lower': (s) => s.w.setAccountRole('agent', 'observer'),
    'the account is gone': (s) => s.w.deleteAccount('agent'),
    'the store throws': (s) => { s.w.attachAndPlace = () => { throw new Error('UNIQUE constraint failed: Purchase.Papers'); }; },
    'the file is empty': null,
    'the file is too large': null,
  };
  for (const [label, act] of Object.entries(breaks)) {
    const s = await guardedServer();
    try {
      const link = await s.attach({ field: 'Papers', document: 'Notes' });
      act?.(s);
      const bytes = label === 'the file is empty' ? Buffer.alloc(0) : label === 'the file is too large' ? Buffer.alloc(10 * 1024 * 1024 + 1) : JPEG;
      const res = await send(link, bytes);
      assert.ok(res.status >= 400, `${label}: ${res.status}`);
      const body = await res.json();
      assert.doesNotMatch(JSON.stringify(body), words, label);
      assert.equal(typeof body.code, 'string');
      assert.doesNotMatch(await (await look(link)).text(), words, label);
      assert.equal(filesOf(s).length, 0);
    } finally { s.stop(); }
  }
});

for (const [label, act, status] of [['a role lowered', (s) => s.w.setAccountRole('agent', 'observer'), 403], ['a record trashed', (s) => s.w.deleteEntity(s.row.id), 404]]) {
  test(`${label} while the file is on its way stores nothing`, async () => {
    const s = await guardedServer();
    try {
      const link = await s.attach();
      const sending = slowSend(link);
      await until(link, 'busy');
      act(s);
      sending.finish();
      assert.equal((await sending.answer).status, status);
      assert.equal(filesOf(s).length, 0);
    } finally { s.stop(); }
  });
}

test('a send that stops arriving gives the link back, and a slow one that keeps arriving lands', async () => {
  const s = await openServer({}, { limits: { uploadIdle: 400 } });
  let stalled;
  try {
    const link = await s.attach();
    stalled = slowSend(link);
    await until(link, 'busy');
    await until(link, 'ready');
    const pieces = Array.from({ length: 8 }, (_, n) => JPEG.subarray(n * 7, n === 7 ? undefined : (n + 1) * 7));
    const body = new ReadableStream({ async pull(c) { const next = pieces.shift(); if (!next) return c.close(); await new Promise((r) => setTimeout(r, 120)); c.enqueue(next); } });
    const res = await fetch(apiOf(link), { method: 'PUT', body, duplex: 'half', headers: { Authorization: `Bearer ${tokenOf(link)}` } });
    assert.equal(res.status, 201);
    assert.equal(sha256(s.w.readFile(filesOf(s)[0].id).bytes), sha256(JPEG));
  } finally { stalled?.finish(); s.stop(); }
});

test('the stored name keeps what the agent called it and takes the extension of the picked file', async () => {
  const s = await openServer();
  try {
    const names = [['report v1.2', 'IMG_1.jpg', 'report v1.2.jpg'], ['receipt.png', 'IMG_2.JPG', 'receipt.jpg'], ['notes.final', 'a.pdf', 'notes.final.pdf'], ['scan.pdf', 'scan.pdf', 'scan.pdf'], ['photo.jpg', 'image', 'photo.jpg'], ['photo', 'v2.1', 'photo']];
    for (const [name, picked] of names) assert.equal((await send(await s.attach({ name }), JPEG, { name: picked })).status, 201);
    assert.deepEqual(filesOf(s).map((f) => f.name), names.map(([, , stored]) => stored));
  } finally { s.stop(); }
});

test('inline bytes that are empty or not base64 are refused, and an empty file is saved only when size says so', async () => {
  const s = await openServer();
  try {
    for (const contentBase64 of ['', '   ', '<the photo>', 'data:image/png;base64,iVBORw0KGgo=', 'iVBOR', '[image]']) {
      const answer = await s.attach({ contentBase64 });
      assert.equal(answer.isError, true, JSON.stringify(contentBase64));
      assert.match(answer.text, /Nothing was saved/);
    }
    assert.equal(filesOf(s).length, 0);
    const wrapped = await s.attach({ contentBase64: JPEG.toString('base64').replace(/(.{20})/g, '$1\n') });
    assert.equal(wrapped.size, JPEG.length);
    assert.equal((await s.attach({ name: 'empty.txt', mime: 'text/plain', contentBase64: '', size: 0 })).size, 0);
  } finally { s.stop(); }
});

async function hostedServer() {
  const other = new Weave({ name: 'other' });
  other.state.meta.name = 'other';
  const row = seed(other);
  const token = other.createAccount({ name: 'owner', role: 'architect' }).token;
  other.setRequireAuth(true);
  const s = await guardedServer({ name: 'home', baseDomain: 'weave.test', workspaces: { other } });
  const at = (host, method, path, opts) => hit(s.port, host, method, path, opts);
  const attach = async (host, mount, args) => {
    const res = await at(host, 'POST', `${mount}/mcp`, { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_attach_file', arguments: { entity: row.id, name: 'a.jpg', mime: 'image/jpeg', document: 'Notes', ...args } } } });
    const { result } = res.json();
    assert.ok(result && !result.isError, res.text);
    return JSON.parse(unwrapData(result.content[0].text));
  };
  return { ...s, other, row, token, at, attach };
}

test('on a base domain the link opens and takes its file on the host that made it', async () => {
  const s = await hostedServer();
  try {
    for (const [host, mount] of [['other.weave.test', ''], ['home.weave.test', '/w/other'], ['weave.test', '/w/other']]) {
      const url = new URL((await s.attach(host, mount)).uploadPage);
      const page = await s.at(url.host, 'GET', url.pathname);
      assert.equal(page.status, 200, `${host}${mount}: ${page.status} ${page.headers.location ?? ''}`);
      const api = page.text.match(/data-mount="([^"]*)"/)[1] + '/api/uploads';
      const sent = await s.at(url.host, 'PUT', api, { token: url.hash.slice(1), body: { any: 'bytes' } });
      assert.equal(sent.status, 201, `${host}${mount}: ${sent.text}`);
    }
  } finally { s.stop(); }
});

const drawnIn = (html) => [...html.matchAll(/<img\b[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);

test('a placed picture still draws at every address of the workspace after a rename', async () => {
  const s = await hostedServer();
  try {
    for (const [host, mount] of [['other.weave.test', ''], ['weave.test', '/w/other']]) await s.attach(host, mount, { contentBase64: JPEG.toString('base64') });
    const everywhere = async (places) => {
      for (const [host, mount] of places) {
        const page = await s.at(host, 'GET', `${mount}/e/${s.row.id}/entity.html`, { token: s.token });
        const pictures = drawnIn(page.text);
        assert.equal(pictures.length, 2, `${host}${mount}: ${page.status}`);
        for (const picture of pictures) assert.equal((await s.at(host, 'GET', picture, { token: s.token })).text, JPEG.toString(), `${host}${picture}`);
      }
    };
    const id = `/w/${s.other.state.meta.id}`;
    await everywhere([['other.weave.test', ''], ['weave.test', '/w/other'], ['weave.test', id]]);
    assert.equal((await s.at('weave.test', 'PATCH', '/w/other/api/workspace', { token: s.token, body: { name: 'Renamed' } })).status, 200);
    await everywhere([['renamed.weave.test', ''], ['weave.test', '/w/renamed'], ['weave.test', id]]);
  } finally { s.stop(); }
});

const PLACE = {
  'the upload page': async (attach, bytes) => send(await attach({ document: 'Notes' }, '/w/other'), bytes),
  'the direct address': async (attach, bytes) => {
    const grant = await attach({ document: 'Notes', prepare: true, size: bytes.length }, '/w/other');
    return fetch(grant.url, { method: grant.method, headers: grant.headers, body: bytes });
  },
  'inline bytes': async (attach, bytes) => {
    const answer = await attach({ document: 'Notes', contentBase64: bytes.toString('base64') }, '/w/other');
    return { status: answer.isError ? 400 : 201 };
  },
};

async function besideOther({ locked = true, ...more } = {}) {
  const other = new Weave();
  other.state.meta.name = 'other';
  const row = seed(other);
  const auth = locked ? { Authorization: `Bearer ${other.createAccount({ name: 'owner', role: 'architect' }).token}` } : {};
  if (locked) other.setRequireAuth(true);
  const s = await openServer({ other, ...more });
  const bytesAt = async (path, headers = {}) => {
    const res = await fetch(s.base + path, { headers });
    return res.status === 200 ? sha256(Buffer.from(await res.arrayBuffer())) : res.status;
  };
  return { ...s, other, row, auth, attach: caller(s.base, row.id, auth), bytesAt };
}

for (const [way, place] of Object.entries(PLACE)) {
  test(`a picture placed through ${way} shows for a signed-out visitor on a share page (Issue #2225)`, async () => {
    const s = await besideOther();
    try {
      assert.equal((await place(s.attach, JPEG)).status, 201);
      const [file] = s.other.getEntity(s.row.id).files;
      const { token } = s.other.mintShare({ scope: { kind: 'entity', id: s.row.id }, mode: 'read' });
      for (const page of ['entity.html', 'doc/Notes.html']) {
        const [picture, ...rest] = drawnIn(await (await fetch(`${s.base}/w/other/s/${token}/e/${s.row.id}/${page}`)).text());
        assert.deepEqual(rest, []);
        assert.equal(await s.bytesAt(picture), sha256(JPEG), `${page} draws ${picture}`);
      }
      assert.equal(await s.bytesAt(`/w/other/api/files/${file.id}`), 401, 'the file itself stays behind the sign-in');
      assert.equal(await s.bytesAt(`/api/files/${file.id}`), 404, 'the open workspace beside it does not have the file');
      assert.equal(s.other.getDoc(s.row.id, 'Notes'), `![${file.name}](/api/files/${file.id})`);
      const apart = s.other.createEntity('Purchase', { Name: 'Kept back' });
      const secret = s.other.attachFile(apart.id, { name: 'b.jpg', mime: 'image/jpeg', bytes: JPEG });
      s.other.appendDoc(s.row.id, `![b](/api/files/${secret.id})`, 'Notes');
      const [, kept] = drawnIn(await (await fetch(`${s.base}/w/other/s/${token}/e/${s.row.id}/entity.html`)).text());
      assert.equal(typeof await s.bytesAt(kept), 'number', 'a share never shows a file of a record it does not reach');
    } finally { s.stop(); }
  });

  test(`a picture placed through ${way} points at the copy's own file in an imported workspace`, async () => {
    const copy = new Weave();
    copy.state.meta.name = 'copy';
    const s = await besideOther({ locked: false, copy });
    try {
      assert.equal((await place(s.attach, JPEG)).status, 201);
      const dump = await (await fetch(`${s.base}/w/other/api/export`, { headers: s.auth })).json();
      const [file] = s.other.getEntity(s.row.id).files;
      const changed = Buffer.concat([JPEG, Buffer.from('copy')]);
      dump.fileBlobs[file.id] = changed.toString('base64');
      const landed = await fetch(`${s.base}/w/copy/api/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dump) });
      assert.equal(landed.status, 200, await landed.clone().text());
      const draw = async (name) => drawnIn(await (await fetch(`${s.base}/w/${name}/e/${s.row.id}/entity.html`, { headers: s.auth })).text())[0];
      const [ours, theirs] = [await draw('other'), await draw('copy')];
      assert.ok(theirs.startsWith('/w/copy/'), `the copy draws ${theirs}`);
      assert.equal(await s.bytesAt(theirs, s.auth), sha256(changed));
      assert.equal(await s.bytesAt(ours, s.auth), sha256(JPEG));
    } finally { s.stop(); }
  });
}

test('a document that already holds the longer address keeps it, and a new picture is placed after it', async () => {
  const s = await besideOther();
  try {
    const old = s.other.attachFile(s.row.id, { name: 'old.jpg', mime: 'image/jpeg', bytes: JPEG });
    const written = `![old](/w/${s.other.state.meta.id}/api/files/${old.id})`;
    s.other.setDoc(s.row.id, written, 'Notes');
    const added = await s.attach({ document: 'Notes', contentBase64: JPEG.toString('base64') }, '/w/other');
    assert.equal(s.other.getDoc(s.row.id, 'Notes'), `${written}\n\n![${added.name}](/api/files/${added.id})`);
    const pictures = drawnIn(await (await fetch(`${s.base}/w/other/e/${s.row.id}/entity.html`, { headers: s.auth })).text());
    assert.deepEqual(pictures, [`/w/${s.other.state.meta.id}/api/files/${old.id}`, `/w/other/api/files/${added.id}`]);
    for (const picture of pictures) assert.equal(await s.bytesAt(picture, s.auth), sha256(JPEG));
  } finally { s.stop(); }
});
