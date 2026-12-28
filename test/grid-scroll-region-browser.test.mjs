import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { hold } from './lib/hold.mjs';

const DESC = Array.from({ length: 10 }, (_, i) => `Line ${i + 1} of the table description.`).join('\n\n');

let wide;
const s = await launch('one scroll region on the table page', (weave) => {
  weave.createSpace({ name: 'Ledger' });
  wide = weave.createTable({ space: 'Ledger', name: 'Wide', description: DESC });
  for (let i = 0; i < 12; i++) weave.addField(wide, { name: `A long column name ${i}`, type: 'number' });
  for (let i = 0; i < 40; i++) weave.createEntity('Wide', { name: `w${i}`, values: i ? { 'A long column name 0': i } : Object.fromEntries(Array.from({ length: 12 }, (_, c) => [`A long column name ${c}`, i])) });
});

if (s) {
  const { base, browser } = s;

  const geometry = async (height) => {
    const page = await browser.newPage({ viewport: { width: 1470, height } });
    try {
      await page.goto(`${base}/#/table/${wide.id}`, { waitUntil: 'load' });
      await page.waitForSelector('.wv-grid tbody tr.entity-row');
      await page.waitForFunction(() => {
        const w = document.querySelector('.table-wrap.wv-grid-scroll');
        if (!w || !w.style.maxHeight) return false;
        const top = Math.round(w.getBoundingClientRect().top);
        const rested = window.__gridTop === top;
        window.__gridTop = top;
        return rested;
      });
      return await page.evaluate(() => {
        const wrap = document.querySelector('.table-wrap.wv-grid-scroll');
        const cs = getComputedStyle(wrap);
        return {
          wrapScrolls: wrap.scrollHeight > wrap.clientHeight + 1 && /auto|scroll/.test(cs.overflowY),
          wrapHeight: wrap.clientHeight,
          wrapTop: Math.round(wrap.getBoundingClientRect().top + window.scrollY),
          pageOverflow: document.documentElement.scrollHeight - innerHeight,
          innerHeight,
        };
      });
    } finally {
      await page.close();
    }
  };

  for (const height of [794, 700, 600, 560, 520]) {
    test(`a ${height}px-tall window scrolls the grid box and not the page behind it (Issue #136)`, async () => {
      const g = await geometry(height);
      assert.ok(g.wrapScrolls, `the grid box owns the vertical scroll: ${JSON.stringify(g)}`);
      assert.ok(g.pageOverflow <= 1, `and the page behind it does not scroll too: ${JSON.stringify(g)}`);
      assert.ok(g.wrapHeight >= 120, `the box is still worth reading: ${JSON.stringify(g)}`);
    });
  }
  test('the grid box a trash Undo redraws scrolls from its first painted frame, so + New never drops out for a frame (Issue #2048)', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    try {
      await page.goto(`${base}/#/table/${wide.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.table-wrap.wv-grid-scroll .wv-grid tbody tr.entity-row');
      await page.evaluate(() => {
        window.__firstFrames = [];
        new MutationObserver((list) => {
          for (const m of list) for (const n of m.addedNodes) {
            if (!n.classList?.contains('table-wrap')) continue;
            requestAnimationFrame(() => window.__firstFrames.push({
              scrolls: n.classList.contains('wv-grid-scroll'),
              maxHeight: n.style.maxHeight,
            }));
          }
        }).observe(document.querySelector('#main'), { childList: true });
      });
      const boxes = page.locator('.wv-grid tbody .sel-box');
      await boxes.nth(1).check();
      await boxes.nth(2).check();
      await hold(page.locator('.sel-puck .sel-act.danger'));
      const toast = page.locator('.wv-toast', { hasText: 'Moved to trash' }).last();
      await toast.waitFor();
      await toast.locator('.wv-toast-action').click();
      await page.waitForFunction(() => window.__firstFrames.length > 0, null, { timeout: 10000 });
      const frames = await page.evaluate(() => window.__firstFrames);
      for (const f of frames) {
        assert.ok(f.scrolls, `the redrawn grid box was painted as a page-long table before it became the scroller: ${JSON.stringify(frames)}`);
        assert.ok(f.maxHeight, `and it had its height in that frame: ${JSON.stringify(frames)}`);
      }
    } finally {
      await page.close();
    }
  });
}
