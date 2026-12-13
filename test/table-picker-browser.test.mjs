import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let issue;
const s = await launch('table picker shape', (weave) => {
  weave.createSpace({ name: 'Development' });
  weave.createSpace({ name: 'People' });
  issue = weave.createTable({ space: 'Development', name: 'Issue' });
  weave.createTable({ space: 'People', name: 'Person' });
  weave.createEntity(issue, { name: 'First' });
});

if (s) {
  const { base, browser } = s;
  const popShape = (page) => page.evaluate(() => {
    const pop = document.querySelector('.chip-pop.picker-pop');
    return {
      placeholder: pop.querySelector('.picker-search').placeholder,
      rows: [...pop.querySelectorAll('.picker-row')].map((r) => ({
        label: r.querySelector('.picker-label')?.textContent ?? null,
        hint: r.querySelector('.picker-hint')?.textContent ?? null,
      })).sort((a, b) => a.label.localeCompare(b.label)),
    };
  });

  for (const theme of ['light', 'dark']) {
    test(`New field's Table and Move to open the same picker with the same option shape, ${theme} (Issue #1957)`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
      try {
        await page.goto(`${base}/#/table/${issue.id}`, { waitUntil: 'networkidle' });
        await page.waitForSelector('.wv-grid tbody tr.entity-row');
        await page.locator('.wv-grid tbody .sel-box').first().check();
        await page.locator('.sel-puck .sel-act[aria-label="More"]').click();
        await page.locator('.picker-pop .picker-row', { hasText: 'Move to table' }).click();
        await page.waitForSelector('.chip-pop.picker-pop .picker-search[placeholder="Search table…"]');
        const move = await popShape(page);
        await page.evaluate(() => document.querySelector('.chip-pop')?.remove());
        await page.evaluate(() => fieldTray(() => {}));
        await page.locator('.dlg-sec', { hasText: 'Table' }).locator('.picker-face').click();
        await page.waitForSelector('.chip-pop.picker-pop');
        const field = await popShape(page);

        assert.equal(field.placeholder, move.placeholder, 'one search placeholder');
        assert.deepEqual(move.rows, [{ label: 'Person', hint: 'People' }]);
        assert.deepEqual(field.rows, [{ label: 'Issue', hint: 'Development' }, { label: 'Person', hint: 'People' }]);
      } finally { await page.close(); }
    });
  }
}
