import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { Weave } from '../../src/engine.js';
import { withServer } from '../lib/fixtures.mjs';
import { startIdp } from '../lib/idp.mjs';
import { createOidc } from '../../src/oidc.js';
import { ID, listRoutes } from '../lib/routes.mjs';

const ENDINGS = ['%23x.png', '%3F.css', '%3Fa=1%23x.js', '%2Fx.svg', '.png', '%20.ico'];
const ASSET = /\.(css|js|mjs|map|woff2?|ttf|otf|svg|png|jpe?g|gif|webp|ico)$/i;
const MARKS = ['Quarterly plan', 'Budget draft', 'Ledger', 'Finance'];

function build() {
  const w = new Weave();
  w.createSpace({ name: 'Finance' });
  const table = w.createTable({ space: 'Finance', name: 'Ledger' });
  w.addField(table.id, { name: 'Note', type: 'text' });
  const row = w.createEntity(table.id, { Name: 'Quarterly plan', Note: 'Budget draft' });
  w.setDoc(row.id, 'Budget draft');
  const reader = w.createAccount({ name: 'reader', role: 'observer' });
  w.createAccount({ name: 'root', role: 'architect' });
  w.setRequireAuth(true);
  return { w, table, row, reader };
}

const refused = async (res, label) => {
  const text = await res.text();
  assert.equal(res.status, 401, `${label} answered ${res.status} to a signed-out caller`);
  for (const mark of MARKS) assert.ok(!text.includes(mark), `${label} printed '${mark}' to a signed-out caller`);
};

test('a signed-out request for a record meets the wall whatever its address ends in', async () => {
  const { w, table, row } = build();
  const addresses = [`/api/entities/${row.id}`, `/e/${row.id}`, `/e/${row.id}/entity.md`, `/api/tables/${table.id}`, `/api/tables/${table.id}/entities`, '/api/tables/Ledge', '/api/spaces/Finance', '/api/schema'];
  await withServer(w, {}, async ({ fetch }) => {
    for (const address of addresses) {
      for (const mount of ['', `/w/${w.state.meta.name}`]) {
        for (const ending of ['', ...ENDINGS]) {
          for (const method of ['GET', 'HEAD']) await refused(await fetch(mount + address + ending, { method, redirect: 'manual' }), `${method} ${mount}${address}${ending}`);
        }
      }
    }
  });
});

test('no route the dispatcher serves changes its answer to a signed-out caller for a static ending', async () => {
  const { w, row } = build();
  await withServer(w, {}, async ({ fetch }) => {
    let walled = 0;
    for (const { path } of listRoutes().filter((r) => r.method === 'GET' && !r.path.startsWith('/api/auth/'))) {
      const address = path.replaceAll(ID, row.id);
      const plain = await fetch(address, { redirect: 'manual' });
      await plain.arrayBuffer();
      if (plain.status !== 401) continue;
      walled += 1;
      for (const ending of ENDINGS) await refused(await fetch(address + ending, { redirect: 'manual' }), `GET ${address}${ending}`);
    }
    assert.ok(walled > 40, `only ${walled} walled routes checked`);
  });
});

test('a session that ended is refused at a static ending as it is without one', async () => {
  const { w, row, reader } = build();
  const session = w.createSession('reader');
  const cookie = `wv_session_${w.state.meta.id}=${session.token}`;
  await withServer(w, {}, async ({ fetch }) => {
    const read = (address) => fetch(address, { headers: { cookie }, redirect: 'manual' });
    assert.equal((await read(`/api/entities/${row.id}`)).status, 200);
    w.deleteAccount(reader.account.id);
    const plain = await read(`/api/entities/${row.id}`);
    assert.notEqual(plain.status, 200);
    for (const ending of ENDINGS) {
      const res = await read(`/api/entities/${row.id}${ending}`);
      assert.equal(res.status, plain.status, `the ended session read ${ending} with ${res.status}`);
      assert.ok(!(await res.text()).includes('Quarterly plan'));
    }
  });
});

test('every asset under public/ still loads for a signed-out visitor, and a missing one meets the wall', async () => {
  const { w } = build();
  const files = readdirSync('public', { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && ASSET.test(f.name))
    .map((f) => `/${f.parentPath ?? f.path}/${f.name}`.replace(/^\/public/, ''));
  assert.ok(files.length > 300, `only ${files.length} assets found`);
  const mount = `/w/${w.state.meta.name}`;
  await withServer(w, {}, async ({ fetch }) => {
    for (const file of [...files, '/favicon.ico', '/vendor/vditor/dist/js/mermaid/mermaid.min.js', '/app.js?v=old', `${mount}/app.js`, `${mount}/favicon.ico`]) {
      const res = await fetch(file, { redirect: 'manual' });
      assert.equal(res.status, 200, `${file} answered ${res.status} to a signed-out visitor`);
      await res.arrayBuffer();
    }
    for (const gone of ['/no-such-file.png', '/vendor/no-such-file.js', '/vendor/vditor/dist/js/highlight.js', '/brand/no-such-page.html', '/app.js/x.png', '/app.js%23x.png', '/x%00.png']) {
      await refused(await fetch(gone, { redirect: 'manual' }), `GET ${gone}`);
    }
  });
});

test('the sign-in page and everything it loads stay open', async () => {
  const { w } = build();
  await withServer(w, {}, async ({ fetch }) => {
    const seen = new Set();
    for (const page of ['/auth', '/privacy', '/terms', '/support', '/docs', '/status']) {
      const res = await fetch(page);
      assert.equal(res.status, 200, `${page} answered ${res.status}`);
      for (const [, url] of (await res.text()).matchAll(/<(?:script|link|img)\b[^>]*?\b(?:src|href)="(\/[^"/][^"]*)"/g)) if (ASSET.test(url.split('?')[0])) seen.add(url);
    }
    assert.ok(seen.size > 0, 'the pages name no asset');
    for (const url of seen) assert.equal((await fetch(url, { redirect: 'manual' })).status, 200, `${url} is loaded by a signed-out page`);
  });
});

test('with a sign-in provider on, a missing icon answers 401 and starts no sign-in, while a page still redirects', async () => {
  const { w, row } = build();
  const session = w.createSession('reader');
  w.revokeSession('reader', { all: true });
  const idp = await startIdp();
  const oidc = createOidc({ issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, name: 'TestID' });
  try {
    await withServer(w, { oidc }, async ({ fetch }) => {
      for (const cookie of ['', `wv_session_${w.state.meta.id}=${session.token}`]) {
        for (const address of ['/apple-touch-icon.png', `/e/${row.id}%23.png`]) {
          const res = await fetch(address, { headers: { cookie }, redirect: 'manual' });
          assert.equal(res.headers.get('location'), null, `${address} sends the browser to sign in`);
          assert.equal(res.headers.get('set-cookie'), null, `${address} touches the cookies of a sign-in under way`);
          await refused(res, `GET ${address}`);
        }
        const page = await fetch(`/e/${row.id}/doc.html`, { headers: { cookie }, redirect: 'manual' });
        assert.equal(page.status, 302);
        assert.match(page.headers.get('location'), /^\/auth\?next=/);
      }
    });
  } finally {
    idp.stop?.();
  }
});
