import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { createServer } from '../src/server.js';
import { fresh, withServer } from './lib/fixtures.mjs';
import { dispatchTool } from '../src/mcp.js';
import { startServer } from '../src/server.js';

const listen = (srv) => new Promise((res) => srv.listen(0, '127.0.0.1', () => res(srv.address().port)));
const req = async (port, path, opts = {}) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers ?? {}) },
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
};

test('the workspace itself has a unique id, minted once and kept forever', () => {
  const w = fresh();
  const id = w.state.meta.id;
  assert.match(id, /^[0-9a-f-]{36}$/, 'a uuid');
  const json = w.exportJSON();
  const w2 = new Weave();
  w2.importJSON(json);
  assert.equal(w2.state.meta.id, id, 'import keeps the identity');
  w2.state.meta.name = 'renamed';
  assert.equal(w2.state.meta.id, id, 'a rename never touches it');
  delete json.meta.id;
  const w3 = new Weave();
  w3.importJSON(json);
  assert.match(w3.state.meta.id, /^[0-9a-f-]{36}$/);
});

test('every level answers to its id and reports an id-based permalink', () => {
  const w = fresh();
  const space = w.getSpace('Dev');
  const db = w.getTable('Task');
  const row = w.createEntity(db.id, { Name: 'ship' });

  w.updateSpace(space.id, { name: 'Engineering' });
  w.updateTable(db.id, { name: 'Story' });
  w.updateEntity(row.id, { Name: 'ship it' });
  assert.equal(w.getSpace(space.id).name, 'Engineering');
  assert.equal(w.getTable(db.id).name, 'Story');
  assert.equal(w.readEntity(row.id).name, 'ship it');

  assert.equal(w.readEntity(row.id).url, `/e/${row.id}`, 'the host or the holder lookup names the workspace, so the link carries none');
  const schema = w.describeSchema();
  const sp = schema.find((x) => x.spaceId === space.id);
  assert.equal(sp.url, `/s/${space.id}`);
  const tb = sp.tables.find((x) => x.id === db.id);
  assert.equal(tb.url, `/t/${db.id}`);
});

test('GET /api/workspace exposes the id and its permalink', async () => {
  const srv = createServer(fresh());
  const port = await listen(srv);
  try {
    const { json } = await req(port, '/api/workspace');
    assert.match(json.id, /^[0-9a-f-]{36}$/);
    assert.equal(json.url, `/w/${json.id}/`, 'the canonical workspace permalink is id-based');
  } finally { srv.close(); }
});

test('/w/<workspace-id>/ routes to the workspace, before and after a rename', async () => {
  const w = fresh();
  const srv = createServer(w);
  const port = await listen(srv);
  try {
    const id = w.state.meta.id;
    const byId = await req(port, `/w/${id}/api/workspace`);
    assert.equal(byId.status, 200);
    assert.equal(byId.json.id, id);

    const oldName = w.state.meta.name;
    await req(port, '/api/workspace', { method: 'PATCH', body: JSON.stringify({ name: 'renamedws' }) });
    const still = await req(port, `/w/${id}/api/workspace`);
    assert.equal(still.status, 200, 'the id permalink survives the rename');
    assert.equal(still.json.name, 'renamedws');
    const newAlias = await req(port, '/w/renamedws/api/workspace');
    assert.equal(newAlias.status, 200, 'the friendly name still works as an alias');
    assert.notEqual(oldName, 'renamedws');
  } finally { srv.close(); }
});

test('the workspace list carries ids and id-based urls', async () => {
  const srv = createServer(fresh());
  const port = await listen(srv);
  try {
    const { json } = await req(port, '/api/workspaces');
    for (const ws of json) {
      assert.match(ws.id, /^[0-9a-f-]{36}$/, `${ws.name} has an id`);
      assert.equal(ws.url, `/w/${ws.id}/`, `${ws.name} advertises its id permalink`);
    }
  } finally { srv.close(); }
});

test('mentions resolve by id, so a rename never breaks a document', () => {
  const w = fresh();
  const db = w.getTable('Task');
  const row = w.createEntity(db.id, { Name: 'ship' });
  const doc = w.createEntity(db.id, { Name: 'notes' });
  w.setDoc(doc.id, `See [[${row.id}]] and [[table:${db.id}]] and [[space:${w.getSpace('Dev').id}]].`);

  const before = w.readEntity(doc.id);
  w.updateEntity(row.id, { Name: 'ship it' });
  w.updateTable(db.id, { name: 'Story' });
  w.updateSpace('Dev', { name: 'Engineering' });

  assert.equal(w.readEntity(doc.id).docs.Description, before.docs.Description);
  const html = w.renderDoc ? null : null;
});

test('the server renders id mentions as live links with the CURRENT names', async () => {
  const w = fresh();
  const db = w.getTable('Task');
  const row = w.createEntity(db.id, { Name: 'ship' });
  const srv = createServer(w);
  const port = await listen(srv);
  try {
    const doc = w.createEntity(db.id, { Name: 'notes' });
    w.setDoc(doc.id, `See [[${row.id}]] and [[table:${db.id}]].`);
    w.updateEntity(row.id, { Name: 'renamed row' });
    w.updateTable(db.id, { name: 'Story' });
    const { text } = await req(port, `/e/${doc.id}/doc.html`);
    assert.match(text, /renamed row/, 'the entity mention shows the current name');
    assert.match(text, /Story/, 'the table mention shows the current name');
    assert.match(text, new RegExp(row.id), 'and links by id');
  } finally { srv.close(); }
});

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const SVG_LOGO = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>').toString('base64');

const decode = (s) => s.replace(/&#10;/g, '\n').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const metaOf = (html, key) => {
  const m = html.match(new RegExp(`<meta (?:property|name)="${key.replace(/[.:]/g, '\\$&')}" content="([^"]*)"`));
  return m ? decode(m[1]) : null;
};
const titleOf = (html) => decode(html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '');
const routeOf = (html) => { const m = html.match(/<meta name="weave-route" content="([^"]*)"/); return m ? decode(m[1]) : null; };

function previewHub({ requireAuth = false } = {}) {
  const root = fresh();
  const w = new Weave();
  w.updateWorkspace({ name: 'Acme Docs' });
  const space = w.createSpace({ name: 'Development' });
  const issue = w.createTable({ space: 'Development', name: 'Issue' });
  w.addField(issue.id, { name: 'Status', type: 'workflow', config: { states: [
    { name: 'Open', category: 'not-started', default: true },
    { name: 'Fixed', category: 'done' },
  ] } });
  w.addField(issue.id, { name: 'Severity', type: 'text' });
  w.addField(issue.id, { name: 'Symptom', type: 'text' });
  w.addField(issue.id, { name: 'Secret', type: 'text' });
  const row = w.createEntity(issue.id, { Name: 'Totals <drift> & "rounding"', Severity: 'Medium', Symptom: 'Wrong data', Secret: 'classified-detail' });
  w.setState(row.id, 'Status', 'Fixed');
  if (requireAuth) w.setRequireAuth(true);
  return { root, w, space, issue, row };
}
async function previewServer(opts = {}, serverOpts = {}) {
  const h = previewHub(opts);
  const srv = createServer(h.root, { workspaces: { 'acme-docs': h.w }, ...serverOpts });
  const port = await listen(srv);
  const base = `http://127.0.0.1:${port}`;
  const get = async (path, headers = {}) => {
    const r = await fetch(base + path, { redirect: 'manual', headers });
    return { status: r.status, headers: r.headers, text: await r.text() };
  };
  return { ...h, srv, base, get };
}

test('an entity permalink answers 200 with the shell and the exact preview head', async () => {
  const s = await previewServer();
  try {
    const r = await s.get(`/w/acme-docs/e/${s.row.id}`);
    assert.equal(r.status, 200, 'no bare 302: a fetcher reads this page');
    assert.match(r.headers.get('content-type'), /text\/html/);
    const html = r.text;
    assert.equal(titleOf(html), 'Issue #1 · Totals <drift> & "rounding" · Acme Docs');
    assert.equal(metaOf(html, 'og:title'), 'Totals <drift> & "rounding"', 'a sent preview titles itself with the name alone');
    assert.equal(metaOf(html, 'og:description'), 'Acme Docs › Development › Issue #1\nStatus Fixed · Severity Medium · Symptom Wrong data');
    assert.equal(metaOf(html, 'description'), metaOf(html, 'og:description'));
    assert.equal(metaOf(html, 'og:site_name'), 'Acme Docs');
    assert.equal(metaOf(html, 'og:url'), `${s.base}/e/${s.row.id}`);
    assert.equal(metaOf(html, 'og:type'), 'article');
    assert.equal(metaOf(html, 'og:image'), `${s.base}/brand/weave-share-1.png`, 'no logo: the weave picture');
    assert.deepEqual(['og:image:width', 'og:image:height'].map((k) => metaOf(html, k)), ['1200', '630']);
    assert.ok(metaOf(html, 'og:image:alt'));
    assert.equal(metaOf(html, 'twitter:card'), 'summary_large_image');
    for (const key of ['og:image', 'og:image:alt']) assert.ok(!metaOf(html, key).includes('Totals'), 'the picture names no record');
    assert.deepEqual([1, 2, 3].map((i) => [metaOf(html, `twitter:label${i}`), metaOf(html, `twitter:data${i}`)]),
      [['Status', 'Fixed'], ['Severity', 'Medium'], ['Symptom', 'Wrong data']]);
    assert.equal(metaOf(html, 'twitter:label4'), null, 'the preview fields stop at three');
    assert.match(html, /<link rel="icon"/);
    assert.equal(routeOf(html), `/w/acme-docs/#/entity/${s.row.id}`);
    assert.match(html, /<script src="\/permalink\.js[^"]*"><\/script>/);
    assert.match(html, /id="app"/, 'the app shell itself, so a person lands with no second request');
    assert.ok(!html.includes('<drift>'), 'a name never reaches the page unescaped');
    assert.equal((html.match(/<title>/g) ?? []).length, 1, 'one title, the server-rendered one');
  } finally { s.srv.close(); }
});

test('a Table#n ref previews the same row under its canonical uuid address', async () => {
  const s = await previewServer();
  try {
    const r = await s.get('/w/acme-docs/e/Issue%231');
    assert.equal(r.status, 200);
    assert.equal(metaOf(r.text, 'og:title'), 'Totals <drift> & "rounding"');
    assert.equal(metaOf(r.text, 'og:url'), `${s.base}/e/${s.row.id}`);
    assert.equal(routeOf(r.text), `/w/acme-docs/#/entity/${s.row.id}`);
  } finally { s.srv.close(); }
});

test('an unnamed row previews as its table and id, and the tab keeps both beside the name', async () => {
  const s = await previewServer();
  try {
    s.w.updateEntity(s.row.id, { Name: '' });
    const html = (await s.get(`/w/acme-docs/e/${s.row.id}`)).text;
    assert.equal(metaOf(html, 'og:title'), 'Issue #1');
    assert.equal(titleOf(html), 'Issue #1 · Acme Docs');
    s.w.updateEntity(s.row.id, { Name: 'Totals' });
    assert.equal(titleOf((await s.get(`/w/acme-docs/e/${s.row.id}`)).text), 'Issue #1 · Totals · Acme Docs', 'the tab carries table, id and name');
  } finally { s.srv.close(); }
});

test('a long name is cut near 80 characters in og:title', async () => {
  const s = await previewServer();
  try {
    s.w.updateEntity(s.row.id, { Name: 'word '.repeat(40).trim() });
    const t = metaOf((await s.get(`/w/acme-docs/e/${s.row.id}`)).text, 'og:title');
    assert.ok(t.length <= 80, `${t.length} characters`);
    assert.ok(t.startsWith('word word') && t.endsWith('…'));
  } finally { s.srv.close(); }
});

test('a space and a table get a permalink of the same shape', async () => {
  const s = await previewServer();
  try {
    const sp = await s.get(`/w/acme-docs/s/${s.space.id}`);
    assert.equal(sp.status, 200);
    assert.equal(metaOf(sp.text, 'og:title'), 'Development · space');
    assert.equal(metaOf(sp.text, 'og:description'), 'Acme Docs › Development\n1 table · 1 record');
    assert.equal(metaOf(sp.text, 'og:url'), `${s.base}/s/${s.space.id}`);
    assert.equal(titleOf(sp.text), 'Development · space · Acme Docs');
    assert.equal(routeOf(sp.text), `/w/acme-docs/#/space/${s.space.id}`);

    const tb = await s.get(`/w/acme-docs/t/${s.issue.id}`);
    assert.equal(tb.status, 200);
    assert.equal(metaOf(tb.text, 'og:title'), 'Development / Issue · table');
    assert.equal(metaOf(tb.text, 'og:description'), 'Acme Docs › Development › Issue\n1 record');
    assert.equal(metaOf(tb.text, 'og:url'), `${s.base}/t/${s.issue.id}`);
    assert.equal(routeOf(tb.text), `/w/acme-docs/#/table/${s.issue.id}`);
    assert.match(tb.text, /id="app"/);
  } finally { s.srv.close(); }
});

test('a table permalink is not swallowed by the task applet mounted at /t', async () => {
  const prior = process.env.WEAVE_APPLET_PASSCODE;
  process.env.WEAVE_APPLET_PASSCODE = '1234';
  const s = await previewServer();
  try {
    assert.equal((await s.get(`/w/acme-docs/t/${s.issue.id}`)).status, 200);
    assert.equal((await s.get('/w/acme-docs/t')).status, 200, 'the applet still answers its own mount');
  } finally {
    s.srv.close();
    if (prior === undefined) delete process.env.WEAVE_APPLET_PASSCODE; else process.env.WEAVE_APPLET_PASSCODE = prior;
  }
});

test('the workspace root carries the head with the workspace title and no jump', async () => {
  const s = await previewServer();
  try {
    const r = await s.get('/w/acme-docs/');
    assert.equal(r.status, 200);
    assert.equal(titleOf(r.text), 'Acme Docs');
    assert.equal(metaOf(r.text, 'og:title'), 'Acme Docs');
    assert.equal(metaOf(r.text, 'og:site_name'), 'Acme Docs');
    assert.equal(metaOf(r.text, 'og:description'), '1 space · 1 table');
    assert.equal(metaOf(r.text, 'og:url'), `${s.base}/w/acme-docs/`);
    assert.equal(routeOf(r.text), null, 'the root is already where the app lives');
    s.w.updateWorkspace({ description: 'The **docs** for Acme.\n\nMore below.' });
    assert.equal(metaOf((await s.get('/w/acme-docs/')).text, 'og:description'), 'The docs for Acme.');
    const again = await s.get('/w/acme-docs/', { 'If-None-Match': r.headers.get('etag') });
    assert.equal(again.status, 200, 'the head changed, so the old validator no longer matches');
  } finally { s.srv.close(); }
});

test('an unknown or deleted ref still renders the branded 404', async () => {
  const s = await previewServer();
  try {
    for (const p of ['/w/acme-docs/e/00000000-0000-4000-8000-000000000000', '/w/acme-docs/e/Issue%2399',
      '/w/acme-docs/s/00000000-0000-4000-8000-000000000000', '/w/acme-docs/t/00000000-0000-4000-8000-000000000000']) {
      const r = await s.get(p);
      assert.equal(r.status, 404, p);
      assert.match(r.text, /Not found — weave/, `${p} is the branded page`);
      assert.equal(metaOf(r.text, 'og:title'), null);
    }
    s.w.deleteEntity(s.row.id);
    const gone = await s.get(`/w/acme-docs/e/${s.row.id}`);
    assert.equal(gone.status, 404, 'a trashed row previews nothing');
    assert.ok(!gone.text.includes('drift'), 'and names nothing');
  } finally { s.srv.close(); }
});

test('og:image is the workspace logo when it is raster, the weave picture otherwise', async () => {
  const s = await previewServer();
  try {
    assert.equal((await s.get('/brand/weave-share-1.png')).status, 200, 'the fallback picture is served');
    s.w.setWorkspaceLogo({ name: 'logo.svg', bytes: SVG_LOGO });
    assert.equal(metaOf((await s.get(`/w/acme-docs/e/${s.row.id}`)).text, 'og:image'), `${s.base}/brand/weave-share-1.png`,
      'Messages and Slack ignore SVG');
    s.w.setWorkspaceLogo({ name: 'logo.png', bytes: PNG_1PX });
    const img = metaOf((await s.get(`/w/acme-docs/e/${s.row.id}`)).text, 'og:image');
    assert.match(img, new RegExp(`^${s.base}/w/acme-docs/api/workspace/logo\\?v=[0-9a-f]{8}$`));
    const root = (await s.get('/w/acme-docs/')).text;
    assert.equal(metaOf(root, 'og:image'), img, 'the root wears the logo too');
    assert.equal(metaOf(root, 'twitter:card'), 'summary', 'a logo is square, so it keeps the small card');
    assert.equal(metaOf(root, 'og:image:width'), null);
  } finally { s.srv.close(); }
});

const PROVIDER = { name: 'TestID', issuer: 'https://id.example.com' };

test('the sign-in page carries the weave picture and names no record', async () => {
  const s = await previewServer({ requireAuth: true });
  try {
    const page = await s.get(`/w/acme-docs/auth?next=${encodeURIComponent(`/w/acme-docs/e/${s.row.id}`)}`);
    assert.equal(page.status, 200);
    assert.match(metaOf(page.text, 'og:image'), /^http:\/\/[^/]+\/brand\/weave-share-1\.png$/);
    assert.equal(metaOf(page.text, 'twitter:card'), 'summary_large_image');
    assert.equal(metaOf(page.text, 'og:title'), null);
    assert.ok(!page.text.includes('Totals') && !page.text.includes('classified-detail'));
  } finally { s.srv.close(); }
});

test('the wall: with the setting off an anonymous permalink is a 302 to sign-in and no meta', async () => {
  const s = await previewServer({ requireAuth: true }, { oidc: PROVIDER });
  try {
    assert.equal(s.w.getWorkspace().linkPreview, false, 'off by default');
    for (const p of [`/w/acme-docs/e/${s.row.id}`, `/w/acme-docs/s/${s.space.id}`, `/w/acme-docs/t/${s.issue.id}`, '/w/acme-docs/']) {
      const r = await s.get(p);
      assert.equal(r.status, 302, p);
      assert.match(r.headers.get('location'), /^\/w\/acme-docs\/auth\?next=/);
      assert.equal(metaOf(r.text, 'og:title'), null);
    }
    assert.equal((await s.get('/w/acme-docs/api/workspace/logo')).status, 401, 'the logo stays behind the wall');
  } finally { s.srv.close(); }
});

test('the wall: with the setting on an anonymous permalink gets the head only, then the sign-in jump', async () => {
  const s = await previewServer({ requireAuth: true }, { oidc: PROVIDER });
  try {
    s.w.updateWorkspace({ linkPreview: true });
    s.w.setWorkspaceLogo({ name: 'logo.png', bytes: PNG_1PX });
    const r = await s.get(`/w/acme-docs/e/${s.row.id}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(metaOf(r.text, 'og:title'), 'Totals <drift> & "rounding"');
    assert.equal(metaOf(r.text, 'og:description'), 'Acme Docs › Development › Issue #1\nStatus Fixed · Severity Medium · Symptom Wrong data');
    assert.equal(metaOf(r.text, 'twitter:data1'), 'Fixed');
    assert.equal(routeOf(r.text), `/w/acme-docs/auth?next=${encodeURIComponent(`/w/acme-docs/e/${s.row.id}`)}`);
    assert.match(r.text, /data-sign-in/);
    assert.ok(!/id="app"|\/app\.js/.test(r.text), 'no app shell: nothing runs that would call the API');
    assert.ok(!r.text.includes('classified-detail'), 'no field past the preview reaches the page');
    const logo = await fetch(metaOf(r.text, 'og:image'));
    assert.equal(logo.status, 200);
    assert.equal(logo.headers.get('content-type'), 'image/png');
    assert.equal(metaOf((await s.get(`/w/acme-docs/s/${s.space.id}`)).text, 'og:title'), 'Development · space');
    assert.equal(metaOf((await s.get(`/w/acme-docs/t/${s.issue.id}`)).text, 'og:title'), 'Development / Issue · table');
    assert.equal(metaOf((await s.get('/w/acme-docs/')).text, 'og:title'), 'Acme Docs');
    assert.equal((await s.get('/w/acme-docs/api/schema')).status, 401);
    assert.equal((await s.get(`/w/acme-docs/e/${s.row.id}/doc.html`)).status, 302);
    assert.equal((await s.get('/w/acme-docs/e/00000000-0000-4000-8000-000000000000')).status, 302, 'a miss says nothing either way');
    assert.equal((await s.get('/w/acme-docs/e/Issue%231')).status, 302, 'only the unguessable uuid form previews signed out');
  } finally { s.srv.close(); }
});

test('the wall: a Bearer GET is unchanged by the setting and gets the full shell', async () => {
  const s = await previewServer({ requireAuth: true }, { oidc: PROVIDER });
  try {
    const token = s.w.createAccount({ name: 'eye', role: 'observer' }).token;
    for (const on of [false, true]) {
      s.w.updateWorkspace({ linkPreview: on });
      const r = await s.get(`/w/acme-docs/e/${s.row.id}`, { Authorization: `Bearer ${token}` });
      assert.equal(r.status, 200, `setting ${on ? 'on' : 'off'}`);
      assert.match(r.text, /id="app"/);
      assert.equal(routeOf(r.text), `/w/acme-docs/#/entity/${s.row.id}`);
      assert.ok(!/data-sign-in/.test(r.text));
    }
  } finally { s.srv.close(); }
});

test('Link preview before sign-in is an architect setting on the workspace record', async () => {
  const s = await previewServer({ requireAuth: true }, { oidc: PROVIDER });
  try {
    const admin = s.w.createAccount({ name: 'root', role: 'architect' }).token;
    const editor = s.w.createAccount({ name: 'bot', role: 'editor' }).token;
    const patch = (token, body) => fetch(`${s.base}/w/acme-docs/api/workspace`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
    });
    assert.equal((await patch(null, { linkPreview: true })).status, 401);
    assert.equal((await patch(editor, { linkPreview: true })).status, 403);
    const ok = await patch(admin, { linkPreview: true });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).linkPreview, true);
    assert.equal(s.w.getWorkspace().linkPreview, true);
    assert.equal(s.w.state.meta.linkPreview, true, 'stored on the workspace row');
  } finally { s.srv.close(); }
});

test('the default workspace: og:url carries no workspace segment, the jump keeps the prefix it came in on', async () => {
  const w = fresh();
  const row = w.createEntity(w.getTable('Task').id, { Name: 'ship' });
  const srv = createServer(w);
  const port = await listen(srv);
  try {
    const slug = w.state.meta.name;
    for (const [path, route] of [[`/e/${row.id}`, `/#/entity/${row.id}`], [`/w/${slug}/e/${row.id}`, `/w/${slug}/#/entity/${row.id}`]]) {
      const r = await fetch(`http://127.0.0.1:${port}${path}`);
      const html = await r.text();
      assert.equal(r.status, 200, path);
      assert.equal(metaOf(html, 'og:url'), `http://127.0.0.1:${port}/e/${row.id}`, `${path}: one canonical address`);
      assert.equal(routeOf(html), route, `${path}: the address bar stays under the prefix it came in on`);
    }
  } finally { srv.close(); }
});

const pasted = (id) => [
  `http://127.0.0.1:4400/w/studio/e/${id}`,
  `https://weave.grunion.ai/w/studio/e/${id}`,
  `/w/studio/e/${id}`,
  `/w/studio/e/${id}/doc.html`,
  `/e/${id}`,
  id,
  id.toUpperCase(),
  ` ${id} `,
];

test('a pasted permalink, its path, /e/<uuid> or a bare uuid names the row on every door (Feature #203)', () => {
  const w = new Weave({ name: 'studio' });
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'Task' });
  const row = w.createEntity('Task', { Name: 'target' });
  for (const ref of pasted(row.id)) {
    assert.equal(w.getEntity(ref).id, row.id, `getEntity ${ref}`);
    assert.equal(w.findEntity('Task', ref).id, row.id, `findEntity ${ref}`);
    assert.equal(dispatchTool(w, 'weave_get_entity', { entity: ref }).id, row.id, `weave_get_entity ${ref}`);
  }
  dispatchTool(w, 'weave_update_entity', { entity: `http://127.0.0.1:4400/w/studio/e/${row.id}`, values: { Name: 'renamed' } });
  assert.equal(w.readEntity(row.id).name, 'renamed', 'a write takes the pasted link');
  assert.throws(() => w.getEntity(`/w/studio/e/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`), /not found/);
});

test('search treats a pasted permalink or uuid as the exact row, ahead of every text hit (Feature #203)', async () => {
  const w = new Weave({ name: 'studio' });
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'Task' });
  const row = w.createEntity('Task', { Name: 'target' });
  const link = `https://weave.grunion.ai/w/studio/e/${row.id}`;
  const mention = w.createEntity('Task', { Name: `cites ${row.id}` });
  w.setDoc(mention.id, `see ${link}`);
  for (const q of [link, `/w/studio/e/${row.id}`, row.id, row.id.toUpperCase()]) {
    assert.equal(w.search(q)[0].id, row.id, `search ${q}`);
    assert.equal(w.universalSearch(q)[0].id, row.id, `universalSearch ${q}`);
    assert.equal(w.universalSearch(q, { tables: ['Task'] })[0].id, row.id, `scoped search ${q}`);
  }
  const { server } = await startServer(new Weave({ name: 'main' }), { port: 0, workspaces: { studio: w } });
  try {
    const base = `http://127.0.0.1:${server.address().port}/w/studio/api/search?q=`;
    for (const q of [link, row.id]) {
      const hits = await (await fetch(base + encodeURIComponent(q))).json();
      assert.equal(hits[0].id, row.id, `GET /api/search?q=${q}`);
      assert.equal(hits[0].url, w.permalink('entity', row.id));
    }
  } finally {
    server.close();
  }
});

test('an encoded permalink in the /api/entities/:id path names the row (Issue #1140)', async () => {
  const w = new Weave({ name: 'studio' });
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'Task' });
  const row = w.createEntity('Task', { Name: 'target' });
  const link = `https://weave.grunion.ai/w/studio/e/${row.id}`;
  assert.equal(w.getEntity(encodeURIComponent(link).replace('%3A', ':')).id, row.id, 'the engine reads %2F as a slash');
  const { server } = await startServer(new Weave({ name: 'main' }), { port: 0, workspaces: { studio: w } });
  try {
    const base = `http://127.0.0.1:${server.address().port}/w/studio/api/entities/`;
    for (const ref of [link, `/w/studio/e/${row.id}`, `/e/${row.id}`]) {
      const r = await fetch(base + encodeURIComponent(ref));
      assert.equal(r.status, 200, `GET /api/entities/${encodeURIComponent(ref)}`);
      assert.equal((await r.json()).id, row.id);
    }
  } finally {
    server.close();
  }
});

test('a bare /e/, /t/ or /s/ link opens in whichever workspace holds it, so no link needs /w/', async () => {
  const main = new Weave({ name: 'main' });
  main.createSpace({ name: 'Home' });
  main.createTable({ space: 'Home', name: 'Note' });
  const local = main.createEntity('Note', { Name: 'at home' });
  const acme = new Weave({ name: 'acme' });
  const space = acme.createSpace({ name: 'Ops' });
  const table = acme.createTable({ space: 'Ops', name: 'Task' });
  const row = acme.createEntity('Task', { Name: 'over there' });
  await withServer(main, { workspaces: { acme } }, async ({ base }) => {
    const go = (path, method = 'GET') => fetch(base + path, { method, redirect: 'manual' });
    assert.equal(acme.permalink('entity', row.id), `/e/${row.id}`);
    for (const [path, to] of [
      [`/e/${row.id}`, `/w/acme/e/${row.id}`],
      [`/t/${table.id}`, `/w/acme/t/${table.id}`],
      [`/s/${space.id}`, `/w/acme/s/${space.id}`],
    ]) {
      for (const method of ['GET', 'HEAD']) {
        const r = await go(path, method);
        assert.equal(r.status, 302, `${method} ${path}`);
        assert.equal(r.headers.get('location'), to, `${method} ${path} goes to its holder`);
        assert.equal(r.headers.get('cache-control'), 'no-store', 'a rename can move the holder\'s prefix, so nothing caches the hop');
      }
    }
    const landed = await fetch(base + `/e/${row.id}`);
    assert.equal(landed.status, 200, 'following the hop lands on the row');
    assert.equal(metaOf(await landed.text(), 'og:url'), `${base}/e/${row.id}`, 'the canonical address is still the bare link');

    const home = await go(`/e/${local.id}`);
    assert.equal(home.status, 200, 'a row the default workspace holds opens in place');

    const unknown = await go(`/e/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`);
    assert.equal(unknown.status, 404, 'a uuid nobody holds is the branded 404, not a hop');

    const prefixed = await go(`/w/main/e/${row.id}`);
    assert.notEqual(prefixed.status, 302, 'an explicit /w/ prefix is never rerouted');
  });
});

test('a bare link to a private workspace names it only to a caller who can open it (Issue #2079)', async () => {
  const main = new Weave({ name: 'main' });
  const acme = new Weave({ name: 'acme' });
  acme.createSpace({ name: 'Ops' });
  acme.createTable({ space: 'Ops', name: 'Task' });
  const row = acme.createEntity('Task', { Name: 'over there' });
  const { token } = acme.createAccount({ name: 'ann', role: 'editor' });
  acme.setRequireAuth(true);
  await withServer(main, { workspaces: { acme } }, async ({ base }) => {
    const go = (id, headers = {}) => fetch(`${base}/e/${id}`, { headers, redirect: 'manual' });
    const answer = async (id) => { const r = await go(id); return [r.status, r.headers.get('location'), (await r.text()).replaceAll(id, 'ID')]; };
    assert.deepEqual(await answer(row.id), await answer('0f8fad5b-d9cb-469f-a165-70867728950e'));
    const cookie = `wv_session_${acme.state.meta.id}=${acme.createSession(acme.listAccounts()[0].id).token}`;
    for (const headers of [{ Authorization: `Bearer ${token}` }, { Cookie: cookie }]) {
      assert.equal((await go(row.id, headers)).headers.get('location'), `/w/acme/e/${row.id}`, Object.keys(headers)[0]);
    }
    acme.updateWorkspace({ linkPreview: true });
    assert.equal((await go(row.id)).headers.get('location'), `/w/acme/e/${row.id}`, 'Link preview before sign-in opts the workspace in');
  });
});
