import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let row, table;
const s = await launch('the copy icon on a code block', (weave) => {
  weave.createSpace({ name: 'Work' });
  table = weave.createTable({ space: 'Work', name: 'Note' });
  row = weave.createEntity(table, { name: 'Snippet' });
  weave.setDoc(row.id, '```\nlet x = 1\n```\n', 'Description');
}, { editor: 'vditor' });

if (s) {
  const { base, browser } = s;
  const ICONS = '**/vendor/vditor@*/dist/js/icons/ant.js';
  const COPY = '.doc-section[data-doc-field="Description"] .vditor-copy span';

  const copyDrawing = async ({ holdIcons }) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      if (holdIcons) {
        await page.route(ICONS, async (route) => {
          await new Promise((done) => setTimeout(done, 1500));
          await route.continue();
        });
      }
      await page.goto(`${base}/#/entity/${row.id}`, { waitUntil: 'networkidle' });
      const copy = page.locator(COPY).first();
      await copy.waitFor({ timeout: 30000 });
      return {
        markup: (await copy.innerHTML()).replace(/\s+/g, ' ').trim(),
        symbol: await page.locator('#vditor-icon-copy').count(),
      };
    } finally {
      await page.close();
    }
  };

  test('the copy button on a code block draws the sprite icon whether the icon script lands before or after the first render (Issue #2032)', async () => {
    const early = await copyDrawing({ holdIcons: false });
    const late = await copyDrawing({ holdIcons: true });
    for (const [when, drawing] of [['immediately', early], ['late', late]]) {
      assert.match(drawing.markup, /<use[^>]+#vditor-icon-copy/, `the icon script landing ${when} must still draw the sprite icon`);
      assert.equal(drawing.symbol, 1, `the sprite symbol must be in the page when the icon script lands ${when}`);
    }
    assert.equal(late.markup, early.markup, 'a held icon script must not change the drawing');
  });

  test('the boot preload of the editor writes nothing into a page that shows no document, and the first document brings the sprite (Issue #2037)', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      const icons = page.waitForResponse(ICONS, { timeout: 30000 });
      await page.goto(`${base}/#/table/${table.id}`);
      await page.waitForSelector('.wv-grid tbody tr[data-eid]');
      await page.evaluate(() => {
        window.__bodyWrites = [];
        new MutationObserver((records) => {
          for (const r of records) for (const n of r.addedNodes) window.__bodyWrites.push(n.nodeName);
        }).observe(document.body, { childList: true });
      });
      await (await icons).finished();
      await page.waitForFunction(() => typeof window.Vditor === 'function');
      await page.evaluate(() => new Promise((done) => { let n = 5; const step = () => (n-- ? requestAnimationFrame(step) : done()); step(); }));
      assert.deepEqual(await page.evaluate(() => window.__bodyWrites), [], 'the preload must not write to the body');
      assert.equal(await page.locator('#vditor-icon-copy').count(), 0, 'no sprite before a document mounts');
      await page.evaluate((id) => { location.hash = `#/entity/${id}`; }, row.id);
      const copy = page.locator(COPY).first();
      await copy.waitFor({ timeout: 30000 });
      assert.match(await copy.innerHTML(), /<use[^>]+#vditor-icon-copy/, 'the first document still draws the sprite icon');
      assert.equal(await page.locator('#vditor-icon-copy').count(), 1, 'the sprite is in the page once');
    } finally {
      await page.close();
    }
  });
}
