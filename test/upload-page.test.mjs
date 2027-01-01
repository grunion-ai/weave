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
async function guardedServer(options = {}) {
  const w = new Weave();
  const row = seed(w);
  w.createAccount({ name: 'root', role: 'architect' });
  w.createAccount({ name: 'agent', role: 'editor' });
  const idp = await startIdp();
  w.redeemIdentityInvite(w.linkIdentity('agent', { issuer: idp.issuer }).code, { issuer: idp.issuer, subject: 'agent' });
  w.setRequireAuth(true);
  const s = await serveOidc(w, idp, { workspaces: { other: new Weave() }, ...options });
  return { ...s, w, row, attach: caller(s.base, row.id, { Authorization: `Bearer ${idp.mint({ sub: 'agent' })}` }) };
}
async function openServer(workspaces = {}) {
  const w = new Weave({ path: join(tempDir('weave-upload-page-'), 'w.db') });
  const row = seed(w);
  const { server } = await startServer(w, { port: 0, workspaces });
  const base = `http://localhost:${server.address().port}`;
  return { w, row, base, attach: caller(base, row.id), stop: () => server.close() };
}
const tokenOf = (link) => new URL(link.uploadPage).hash.slice(1);
const apiOf = (link) => link.uploadPage.replace(/\/upload#.*$/, '/api/uploads');
const look = (link) => fetch(apiOf(link), { headers: { Authorization: `Bearer ${tokenOf(link)}` } });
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
    assert.deepEqual(await (await look(link)).json(), { state: 'used', attempt: 'tab-one', placed: 'picture' });
  } finally { s.stop(); }
});

for (const [label, bytes, name, type] of [
  ['300 KB photo', noisePng(300 * KB), 'IMG_0042.PNG', 'image/png'],
  ['5 MB photo', noisePng(5 * MB), 'IMG_0043.PNG', 'image/png'],
  ['2 MB PDF', paddedPdf(2 * MB), 'scan.pdf', 'application/pdf'],
]) {
  test(`a ${label} arrives byte for byte through the page, the direct address and a self-hosted server`, async () => {
    for (const s of [await guardedServer(), await openServer()]) {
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
        for (const f of files) assert.equal(notes(s).includes(`${type === 'application/pdf' ? '' : '!'}[${f.name}](/api/files/${f.id})`), true, notes(s));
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

test('a file placed in a document takes its type from its bytes and its pointer from the workspace address', async () => {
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
    assert.equal(other.getDoc(row.id, 'Notes'), `![a b.png](/w/other/api/files/${a.id})\n\n[receipt.heic](/w/other/api/files/${b.id})`);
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
