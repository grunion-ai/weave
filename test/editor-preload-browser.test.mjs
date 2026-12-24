import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { launch } from './lib/browser.mjs';

let table, row;
const s = await launch('editor preload', (weave) => {
  weave.createSpace({ name: 'Scratch' });
  table = weave.createTable({ space: 'Scratch', name: 'Note' });
  row = weave.createEntity(table, { name: 'Plan' });
  weave.setDoc(row.id, 'First line of the plan.', 'Description');
});

if (s) {
  const { base, browser } = s;
  const EDITORS = /\/vendor\/(vditor|tiptap|crepe)[@/]/;
  const of = (name) => (p) => new RegExp(`/vendor/${name}[@/]`).test(p);

  async function preloads(kind) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    if (kind) await page.addInitScript((k) => localStorage.setItem('weave.editor', k), kind);
    const seen = [];
    page.on('request', (r) => { if (EDITORS.test(r.url())) seen.push(new URL(r.url()).pathname); });
    const first = page.waitForRequest((r) => EDITORS.test(r.url()), { timeout: 15000 });
    await page.goto(`${base}/#/table/${table.id}`, { waitUntil: 'networkidle' });
    await first;
    await page.waitForLoadState('networkidle');
    await page.close();
    return seen;
  }

  test('a user who never picked an editor boots with Tiptap alone (Issue #1881)', async () => {
    const seen = await preloads(null);
    assert.ok(seen.some(of('tiptap')), `tiptap was not preloaded: ${seen.join(', ')}`);
    assert.deepEqual(seen.filter((p) => of('vditor')(p) || of('crepe')(p)), [], `the default boot fetched ${seen.join(', ')}`);
  });

  test('a tiptap user boots without downloading Vditor and preloads tiptap (Issue #1993)', async () => {
    const seen = await preloads('tiptap');
    assert.deepEqual(seen.filter(of('vditor')), [], `tiptap boot fetched ${seen.join(', ')}`);
    assert.ok(seen.some(of('tiptap')), `tiptap was not preloaded: ${seen.join(', ')}`);
  });

  test('a crepe user boots without downloading Vditor and preloads crepe (Issue #1993)', async () => {
    const seen = await preloads('crepe');
    assert.deepEqual(seen.filter(of('vditor')), [], `crepe boot fetched ${seen.join(', ')}`);
    assert.ok(seen.some(of('crepe')), `crepe was not preloaded: ${seen.join(', ')}`);
  });

  test('a user who picked Vditor still gets Vditor preloaded after boot (Issue #1993)', async () => {
    const seen = await preloads('vditor');
    assert.ok(seen.some(of('vditor')), `vditor was not preloaded: ${seen.join(', ')}`);
    assert.deepEqual(seen.filter((p) => of('tiptap')(p) || of('crepe')(p)), []);
  });

  test('each saved editor choice mounts that editor, and no choice mounts Tiptap (Issue #1881)', async () => {
    const surfaces = { tiptap: '.wv-tiptap .ProseMirror', crepe: '.wv-crepe .ProseMirror', vditor: '.vditor-ir .vditor-reset' };
    for (const [kind, want] of [[null, 'tiptap'], ['tiptap', 'tiptap'], ['crepe', 'crepe'], ['vditor', 'vditor'], ['retired', 'tiptap']]) {
      const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
      if (kind) await page.addInitScript((k) => localStorage.setItem('weave.editor', k), kind);
      await page.goto(`${base}/#/entity/${row.id}`);
      await page.locator(surfaces[want], { hasText: 'First line of the plan.' }).waitFor({ timeout: 20000 });
      const mounted = await page.evaluate((all) => Object.keys(all).filter((k) => document.querySelector(all[k])), surfaces);
      assert.deepEqual(mounted, [want], `weave.editor = ${kind}`);
      assert.equal(await page.evaluate(() => localStorage.getItem('weave.editor')), kind, 'the choice itself is left alone');
      await page.close();
    }
  });

  test('a first document open fetches under 300,000 gzip bytes of editor (Issue #1991)', async () => {
    const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    const seen = new Set();
    page.on('request', (r) => { if (EDITORS.test(r.url())) seen.add(r.url()); });
    await page.goto(`${base}/#/entity/${row.id}`, { waitUntil: 'networkidle' });
    await page.locator('.wv-tiptap .ProseMirror', { hasText: 'First line of the plan.' }).waitFor({ timeout: 20000 });
    let total = 0;
    for (const url of seen) total += gzipSync(Buffer.from(await (await fetch(url)).arrayBuffer())).length;
    assert.ok(total > 0 && total < 300000, `${total} bytes from ${[...seen].join(', ')}`);
    await page.close();
  });

  for (const kind of ['tiptap', 'crepe']) {
    test(`a ${kind} boot fetches its editor bundle from a versioned, immutable path (Issue #1994)`, async () => {
      const page = await browser.newPage();
      await page.addInitScript((k) => localStorage.setItem('weave.editor', k), kind);
      const want = new RegExp(`/vendor/${kind}@[0-9a-f]{12}/${kind}\\.js$`);
      const hit = page.waitForResponse((r) => want.test(new URL(r.url()).pathname), { timeout: 15000 });
      await page.goto(`${base}/#/table/${table.id}`, { waitUntil: 'networkidle' });
      const res = await hit;
      assert.match(res.headers()['cache-control'], /immutable/);
      await page.close();
    });
  }

  test('a Vditor document fetches lute from the versioned base as immutable (Issue #1994)', async () => {
    const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    await page.addInitScript(() => localStorage.setItem('weave.editor', 'vditor'));
    const unversioned = [];
    page.on('request', (r) => { const p = new URL(r.url()).pathname; if (/^\/vendor\/vditor\/dist\/js\//.test(p)) unversioned.push(p); });
    const lute = page.waitForResponse((r) => /^\/vendor\/vditor@[0-9a-f]{12}\/dist\/js\/lute\/lute\.min\.js$/.test(new URL(r.url()).pathname), { timeout: 20000 });
    await page.goto(`${base}/#/entity/${row.id}`);
    const res = await lute;
    assert.match(res.headers()['cache-control'], /immutable/);
    await page.locator('.vditor-ir [contenteditable="true"]', { hasText: 'First line of the plan.' }).waitFor();
    assert.deepEqual(unversioned, [], 'no Vditor sub-asset comes from the unversioned path');
    await page.close();
  });
}
