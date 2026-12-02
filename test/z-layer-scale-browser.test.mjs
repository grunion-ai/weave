import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { WIDTH } from './lib/viewports.mjs';
import { LADDER } from './z-layer-scale.test.mjs';

let table;
const s = await launch('the stacking ladder', (weave) => {
  weave.createSpace({ name: 'Stack' });
  table = weave.createTable({ space: 'Stack', name: 'Rows' });
  weave.addField(table, { name: 'A', type: 'text' });
  for (let i = 0; i < 12; i++) weave.createEntity(table, { name: `Row ${i}`, values: { A: `value ${i}` } });
});

if (s) {
  const { base, browser } = s;

  const open = async (theme) => {
    const page = await browser.newPage({ viewport: { width: WIDTH.narrowestDesktop, height: 700 } });
    await page.goto(`${base}/#/table/${table.id}`, { waitUntil: 'load' });
    await page.waitForSelector('.wv-grid tbody tr.entity-row');
    await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
    await page.waitForTimeout(60);
    return page;
  };

  for (const theme of ['light', 'dark']) {
    test(`the ladder resolves in the browser and climbs, ${theme} (Issue #1864)`, async () => {
      const page = await open(theme);
      const read = await page.evaluate((names) => {
        const root = getComputedStyle(document.documentElement);
        return Object.fromEntries(names.map((n) => [n, root.getPropertyValue(`--wv-z-${n}`).trim()]));
      }, Object.keys(LADDER));
      await page.close();
      for (const [layer, value] of Object.entries(LADDER)) {
        assert.equal(read[layer], String(value), `--wv-z-${layer} resolves to ${value}`);
      }
    });

    test(`the grid's sticky head still paints over its cells, ${theme} (Issue #1864)`, async () => {
      const page = await open(theme);
      const z = await page.evaluate(() => {
        const n = (el) => { const v = getComputedStyle(el).zIndex; return v === 'auto' ? 0 : Number(v); };
        return {
          head: n(document.querySelector('.wv-grid thead th')),
          cell: n(document.querySelector('.wv-grid tbody td')),
          viewHeader: n(document.querySelector('#main > .view-header')),
          rail: n(document.querySelector('#ws-rail')),
        };
      });
      await page.close();
      assert.ok(z.head > z.cell, `the sticky header beats the body cells (${z.head} vs ${z.cell})`);
      assert.ok(z.viewHeader > z.head, `the view header beats the grid header (${z.viewHeader} vs ${z.head})`);
      assert.ok(z.rail > z.viewHeader, `the rail beats the view header (${z.rail} vs ${z.viewHeader})`);
      assert.equal(z.rail, LADDER.rail, 'and the rail is the rail layer');
    });

    test(`the named shadows resolve to their elevation step, ${theme} (Issue #1864)`, async () => {
      const page = await open(theme);
      const ink = await page.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        const v = (n) => root.getPropertyValue(n).trim();
        return {
          step1: v('--wv-shadow-1'), panel: v('--wv-panel-shadow'),
          step2: v('--wv-shadow-2'), pop: v('--wv-pop-shadow'),
          step3: v('--wv-shadow-3'), lift: v('--wv-lift-shadow'),
        };
      });
      await page.close();
      for (const [step, alias] of [['step1', 'panel'], ['step2', 'pop'], ['step3', 'lift']]) {
        assert.ok(/\dpx/.test(ink[step]), `--wv-shadow-* carries a drop shadow in ${theme}, got "${ink[step]}"`);
        assert.equal(ink[alias], ink[step], `the named shadow is its step in ${theme}`);
      }
    });
  }
}
