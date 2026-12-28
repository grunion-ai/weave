import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { tempDir } from '../lib/temp.mjs';
process.env.WEAVE_KEYSTORE ??= join(tempDir('weave-sec-'), 'keystore.json');
const { Weave } = await import('../../src/engine.js');
const { createRequestHandler, MAX_BODY_BYTES } = await import('../../src/routes.js');
const { createWorkspaceHub, startServer } = await import('../../src/server.js');

const withPasscode = (value, fn) => {
  const prior = process.env.WEAVE_APPLET_PASSCODE;
  if (value == null) delete process.env.WEAVE_APPLET_PASSCODE; else process.env.WEAVE_APPLET_PASSCODE = value;
  return Promise.resolve().then(fn).finally(() => { if (prior == null) delete process.env.WEAVE_APPLET_PASSCODE; else process.env.WEAVE_APPLET_PASSCODE = prior; });
};

function handler() {
  const w = new Weave();
  w.createSpace({ name: 'Product' });
  w.createTable({ space: 'Product', name: 'Task' });
  const handle = createRequestHandler(createWorkspaceHub(w), { version: 'test' });
  return async (method, path, { headers = {}, body = {} } = {}) => {
    const url = new URL(path, 'http://localhost:4400');
    const h = { host: 'localhost:4400', ...headers };
    let reads = 0;
    const res = await handle({
      method, path: decodeURIComponent(url.pathname), searchParams: url.searchParams,
      header: (n) => h[n.toLowerCase()], readBody: async () => { reads += 1; return body; }, remote: '127.0.0.1',
    });
    let json = null;
    try { json = JSON.parse(res.body); } catch {}
    return { status: res.status, json, reads };
  };
}

test('the applet path reads no body while the applet is off', () => withPasscode(null, async () => {
  const call = handler();
  for (const path of ['/t/unlock', '/t/data', '/t/file']) {
    const { reads } = await call('POST', path, { body: { passcode: 'x' } });
    assert.equal(reads, 0, `${path} read the body with no applet configured`);
  }
}));

test('with the applet on, a body larger than the cap is refused before it is read', () => withPasscode('1234', async () => {
  const call = handler();
  const big = await call('POST', '/t/unlock', { headers: { 'content-length': String(MAX_BODY_BYTES + 1) }, body: { passcode: '1234' } });
  assert.equal(big.status, 413);
  assert.equal(big.reads, 0, 'nothing was buffered');
  const ok = await call('POST', '/t/unlock', { headers: { 'content-length': '20' }, body: { passcode: '1234' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.reads, 1);
}));

test('over HTTP the declared size is refused with 413 and the 10 MiB streaming cap stays', () => withPasscode('1234', async () => {
  const { server, port } = await startServer(new Weave(), { port: 0 });
  const send = (length, chunk) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/t/unlock', headers: { 'Content-Type': 'application/json', 'Content-Length': length } }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    if (chunk) req.write(chunk);
    req.end();
  });
  try {
    const declared = await send(String(MAX_BODY_BYTES + 1), null);
    assert.equal(declared.status, 413, declared.text);
    assert.equal(MAX_BODY_BYTES, 10 * 1024 * 1024);
  } finally { server.close(); }
}));

async function serveRows(n = 620) {
  const w = new Weave();
  w.createSpace({ name: 'Product' });
  w.createTable({ space: 'Product', name: 'Task' });
  for (let i = 0; i < n; i++) w.createEntity('Product/Task', { name: `needle ${i}` });
  const { server, port } = await startServer(w, { port: 0 });
  const get = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json();
  const post = async (path, body) => (await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  return { get, post, stop: () => server.close() };
}

test('every limit a route takes is capped at 500, the most the UI asks for; a row read with no limit answers its default page', async () => {
  const { get, post, stop } = await serveRows();
  try {
    assert.equal((await get('/api/tables/Product%2FTask/entities?limit=100000')).items.length, 500, 'GET entities');
    assert.equal((await get('/api/tables/Product%2FTask/entities')).items.length, 200, 'GET entities, no limit: the default page (Issue #1267)');
    const listedWhole = await get('/api/tables/Product%2FTask/entities?limit=-1');
    assert.equal(listedWhole.items.length, 500, 'GET entities, limit -1: one page at the row cap (Issue #1995)');
    assert.equal(listedWhole.total, 620, 'GET entities, limit -1: the total counts every row');
    assert.equal(listedWhole.nextOffset, 500, 'GET entities, limit -1: and names the next page');
    assert.equal((await post('/api/tables/Product%2FTask/query', { limit: 100000 })).items.length, 500, 'POST query');
    assert.equal((await post('/api/tables/Product%2FTask/query', {})).items.length, 200, 'POST query, no limit: the default page (Issue #1267)');
    const whole = await post('/api/tables/Product%2FTask/query', { limit: -1 });
    assert.equal(whole.items.length, 500, 'POST query, limit -1 with no fields list: one page at the row cap (Issue #1995)');
    assert.equal(whole.total, 620, 'POST query, limit -1: the total counts every row');
    assert.equal(whole.nextOffset, 500, 'POST query, limit -1: and names the next page');
    assert.equal((await post('/api/tables/Product%2FTask/query', { limit: -1, fields: [] })).items.length, 620, 'POST query, limit -1 with a fields list: every row');
    assert.equal((await get('/api/activity?limit=100000')).items.length, 500, 'activity');
    assert.ok((await get('/api/audit?limit=100000')).length <= 500, 'audit');
    assert.ok((await get('/api/undo?limit=100000')).length <= 500, 'undo');
    const search = await get('/api/search?q=needle&limit=100000');
    assert.equal(search.filter((h) => h.kind === 'entity').length, 500, 'search');
    const all = await get('/api/search?q=needle&all=1&limit=100000');
    assert.equal(all.filter((h) => h.kind === 'entity').length, 500, 'search across workspaces');
  } finally { stop(); }
});

test('a whole read with no fields list pages to the end and loses no row; one that names fields stays whole (Issue #1995)', async () => {
  const { get, post, stop } = await serveRows();
  try {
    const ids = [];
    let pages = 0;
    for (let offset = 0; offset != null; pages += 1) {
      const page = await post('/api/tables/Product%2FTask/query', { limit: -1, offset });
      assert.equal(page.total, 620, 'every page carries the total');
      ids.push(...page.items.map((r) => r.id));
      offset = page.nextOffset;
    }
    assert.equal(pages, 2, '620 rows at a cap of 500 are two pages');
    assert.equal(ids.length, 620, 'paging on nextOffset to the end returns every row');
    assert.equal(new Set(ids).size, 620, 'each row exactly once');
    const listed = [];
    for (let offset = 0; offset != null;) {
      const page = await get(`/api/tables/Product%2FTask/entities?limit=-1&offset=${offset}`);
      listed.push(...page.items.map((r) => r.id));
      offset = page.nextOffset;
    }
    assert.deepEqual([...listed].sort(), [...ids].sort(), 'GET entities pages to the same rows');
    const lean = await post('/api/tables/Product%2FTask/query', { limit: -1, fields: ['Name'] });
    assert.equal(lean.items.length, 620, 'limit -1 with a fields list answers the whole table in one call');
    assert.equal(lean.total, 620);
    assert.equal(lean.nextOffset, undefined, 'a whole answer names no next page');
  } finally { stop(); }
});

test('a table under the row cap answers limit -1 whole, with no nextOffset (Issue #1995)', async () => {
  const prior = process.env.WEAVE_MAX_ROWS;
  process.env.WEAVE_MAX_ROWS = '700';
  const { get, post, stop } = await serveRows();
  try {
    const whole = await post('/api/tables/Product%2FTask/query', { limit: -1 });
    assert.equal(whole.items.length, 620, 'every row in one answer');
    assert.equal(whole.total, 620);
    assert.equal(whole.nextOffset, undefined, 'no next page to ask for');
    const listed = await get('/api/tables/Product%2FTask/entities?limit=-1');
    assert.equal(listed.items.length, 620, 'GET entities too');
    assert.equal(listed.nextOffset, undefined);
  } finally {
    stop();
    if (prior == null) delete process.env.WEAVE_MAX_ROWS; else process.env.WEAVE_MAX_ROWS = prior;
  }
});

test('WEAVE_MAX_ROWS raises the cap for an operator who needs more', async () => {
  const prior = process.env.WEAVE_MAX_ROWS;
  process.env.WEAVE_MAX_ROWS = '600';
  const { get, stop } = await serveRows();
  try {
    assert.equal((await get('/api/tables/Product%2FTask/entities?limit=100000')).items.length, 600);
    assert.equal((await get('/api/activity?limit=100000')).items.length, 600);
  } finally { stop(); if (prior == null) delete process.env.WEAVE_MAX_ROWS; else process.env.WEAVE_MAX_ROWS = prior; }
});

async function serveMarkdown() {
  const exported = (await import('../../src/routes.js')).MARKDOWN_MAX_BYTES;
  const MARKDOWN_MAX_BYTES = 1024 * 1024;
  const w = new Weave();
  w.createSpace({ name: 'Product' });
  const task = w.createTable({ space: 'Product', name: 'Task' });
  const one = w.createEntity(task.id, { name: 'One' });
  const share = w.mintShare({ scope: { kind: 'entity', id: one.id } });
  const side = new Weave();
  side.state.meta.name = 'side';
  const { server, port } = await startServer(w, { port: 0, workspaces: { side } });
  const envelope = Buffer.byteLength(JSON.stringify({ md: '' }));
  const post = async (path, md, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ md }) });
    return { status: res.status, json: await res.json() };
  };
  const chunked = (path, text) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path, headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' } }, (res) => {
      let out = '';
      res.on('data', (d) => { out += d; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(out) }));
    });
    req.on('error', reject);
    for (let at = 0; at < text.length; at += 65536) req.write(text.slice(at, at + 65536));
    req.end();
  });
  return { MARKDOWN_MAX_BYTES, exported, envelope, post, chunked, share, stop: () => server.close() };
}

const refusedMarkdown = (r, limit, label) => {
  assert.equal(r.status, 413, label);
  assert.equal(r.json.code, 'too-large', label);
  assert.equal(r.json.limit, limit, label);
  assert.match(r.json.error, /1 MiB \(1,048,576 bytes\)/, label);
  assert.match(r.json.error, /POST \/api\/markdown/, label);
  assert.equal(r.json.html, undefined, label);
};

test('POST /api/markdown takes a body of 1 MiB at most: one byte past the cap answers 413 too-large naming the limit, and a body at the cap renders', async () => {
  const { MARKDOWN_MAX_BYTES, exported, post, stop } = await serveMarkdown();
  try {
    const head = '# Hi\n\n';
    const fits = `${head}${'a'.repeat(MARKDOWN_MAX_BYTES - Buffer.byteLength(JSON.stringify({ md: head })))}`;
    assert.equal(Buffer.byteLength(JSON.stringify({ md: fits })), MARKDOWN_MAX_BYTES);
    const at = await post('/api/markdown', fits);
    assert.equal(at.status, 200, JSON.stringify(at.json).slice(0, 200));
    assert.match(at.json.html, /<h1[^>]*>Hi<\/h1>/);
    refusedMarkdown(await post('/api/markdown', `${fits}a`), MARKDOWN_MAX_BYTES, 'one byte past the cap');
    refusedMarkdown(await post('/api/markdown', 'a'.repeat(MARKDOWN_MAX_BYTES)), MARKDOWN_MAX_BYTES, 'md alone at the cap');
    const small = await post('/api/markdown', 'some **bold** text');
    assert.match(small.json.html, /<strong>bold<\/strong>/);
    assert.equal(exported, MARKDOWN_MAX_BYTES);
  } finally { stop(); }
});

test('the POST /api/markdown cap holds under a workspace prefix, on a share link and with a share token', async () => {
  const { MARKDOWN_MAX_BYTES, post, share, stop } = await serveMarkdown();
  try {
    const big = 'a'.repeat(MARKDOWN_MAX_BYTES);
    const bearer = { Authorization: `Bearer ${share.token}` };
    for (const [path, headers] of [['/w/side/api/markdown', {}], [`/s/${share.token}/api/markdown`, {}], ['/api/markdown', bearer]]) {
      const ok = await post(path, '**bold**', headers);
      assert.equal(ok.status, 200, `${path} renders a small body`);
      assert.match(ok.json.html, /<strong>bold<\/strong>/, path);
      refusedMarkdown(await post(path, big, headers), MARKDOWN_MAX_BYTES, path);
    }
  } finally { stop(); }
});

test('the POST /api/markdown cap holds for a chunked body that declares no length', async () => {
  const { MARKDOWN_MAX_BYTES, envelope, chunked, stop } = await serveMarkdown();
  try {
    const under = await chunked('/api/markdown', JSON.stringify({ md: 'a'.repeat(MARKDOWN_MAX_BYTES - envelope) }));
    assert.equal(under.status, 200);
    refusedMarkdown(await chunked('/api/markdown', JSON.stringify({ md: 'a'.repeat(MARKDOWN_MAX_BYTES - envelope + 1) })), MARKDOWN_MAX_BYTES, 'chunked, one byte past the cap');
  } finally { stop(); }
});

test('the POST /api/markdown cap leaves other routes on the 10 MiB cap', async () => {
  const { MARKDOWN_MAX_BYTES, post, stop } = await serveMarkdown();
  try {
    const res = await post('/api/query', 'a'.repeat(MARKDOWN_MAX_BYTES));
    assert.notEqual(res.status, 413, 'a 1 MiB body on another route is still read');
  } finally { stop(); }
});
