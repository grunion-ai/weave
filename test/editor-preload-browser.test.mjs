import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let table;
const s = await launch('editor preload', (weave) => {
  weave.createSpace({ name: 'Scratch' });
  table = weave.createTable({ space: 'Scratch', name: 'Note' });
});

if (s) {
  const { base, browser } = s;
  const EDITORS = /\/vendor\/(vditor|tiptap|crepe)\//;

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

  test('a tiptap user boots without downloading Vditor and preloads tiptap (Issue #1993)', async () => {
    const seen = await preloads('tiptap');
    assert.deepEqual(seen.filter((p) => p.includes('/vendor/vditor/')), [], `tiptap boot fetched ${seen.join(', ')}`);
    assert.ok(seen.some((p) => p.includes('/vendor/tiptap/')), `tiptap was not preloaded: ${seen.join(', ')}`);
  });

  test('a crepe user boots without downloading Vditor and preloads crepe (Issue #1993)', async () => {
    const seen = await preloads('crepe');
    assert.deepEqual(seen.filter((p) => p.includes('/vendor/vditor/')), [], `crepe boot fetched ${seen.join(', ')}`);
    assert.ok(seen.some((p) => p.includes('/vendor/crepe/')), `crepe was not preloaded: ${seen.join(', ')}`);
  });

  test('a Vditor user still gets Vditor preloaded after boot (Issue #1993)', async () => {
    const seen = await preloads(null);
    assert.ok(seen.some((p) => p.includes('/vendor/vditor/')), `vditor was not preloaded: ${seen.join(', ')}`);
    assert.deepEqual(seen.filter((p) => /\/vendor\/(tiptap|crepe)\//.test(p)), []);
  });
}
