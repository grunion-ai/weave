import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let db;
const s = await launch('the row pitch probe', (weave) => {
  weave.createSpace({ name: 'Pitch' });
  db = weave.createTable({ space: 'Pitch', name: 'Line' });
  weave.addField(db, { name: 'Note', type: 'text' });
  for (let i = 0; i < 30; i++) weave.createEntity(db, { name: `line ${i}`, values: { Note: `note ${i}` } });
});

if (s) {
  const { base, browser } = s;
  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const warnings = [];
    page.on('console', (m) => { if (m.type() === 'warning' && m.text().includes('row painted')) warnings.push(m.text()); });
    await page.goto(`${base}/#/table/${db.id}`, { waitUntil: 'load' });
    await page.waitForSelector('.wv-grid tbody tr.entity-row');
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    return { page, warnings };
  };
  const reprobe = (page) => page.evaluate(() => document.querySelector('#main > .table-wrap').wvSetDensity('comfortable'));

  test('a grid at its token pitch loads with no row pitch warning', async () => {
    const { page, warnings } = await open();
    try {
      await reprobe(page);
      assert.deepEqual(warnings, []);
    } finally { await page.close(); }
  });

  test('a first row that paints no box is skipped, and the probe reads the next drawn row', async () => {
    const { page, warnings } = await open();
    try {
      await page.evaluate(() => { document.querySelector('.wv-grid tbody tr.entity-row').style.display = 'none'; });
      await reprobe(page);
      assert.deepEqual(warnings, [], 'a row that is not drawn is not a collapsed row');
      await page.evaluate(() => {
        const rows = document.querySelectorAll('.wv-grid tbody tr.entity-row');
        rows[1].style.height = '60px';
      });
      await reprobe(page);
      assert.equal(warnings.length, 1, `the drawn row off its token still warns: ${JSON.stringify(warnings)}`);
      assert.match(warnings[0], /painted 60px, not its 44px token/);
    } finally { await page.close(); }
  });

  test('a grid that is hidden as a whole logs no row pitch warning', async () => {
    const { page, warnings } = await open();
    try {
      await page.evaluate(() => { document.querySelector('#main > .table-wrap').style.display = 'none'; });
      await reprobe(page);
      assert.deepEqual(warnings, []);
    } finally { await page.close(); }
  });
}
