import test from 'node:test';
import assert from 'node:assert/strict';
import { styleOf } from './lib/browser.mjs';
import { recordPanel, ROW } from './lib/record-panel.mjs';

const s = await recordPanel('record panel hover chip');

if (s) {
  const { panel } = s;

  for (const theme of ['light', 'dark']) {
    test(`a chip on a hovered row keeps a surface fill and a 1px ring (${theme}, Feature #404)`, async () => {
      const page = await panel({ theme });
      await page.hover(ROW('Kind'));
      const read = await page.$eval(ROW('Kind'), (row) => {
        const chip = row.querySelector('.k');
        const surface = getComputedStyle(document.querySelector('#dock')).getPropertyValue('--tblr-bg-surface').trim();
        return {
          wash: getComputedStyle(row).backgroundColor,
          washToken: getComputedStyle(row).getPropertyValue('--wv-pill-hover').trim(),
          chip: getComputedStyle(chip).backgroundColor,
          ring: getComputedStyle(chip).boxShadow,
          surface,
        };
      });
      assert.notEqual(read.wash, 'rgba(0, 0, 0, 0)', 'the row is washed on hover');
      assert.notEqual(read.chip, read.wash, 'the chip fill differs from the row wash');
      assert.match(read.chip, /^rgb\(/, `the chip fill is opaque, got ${read.chip}`);
      assert.match(read.ring, /0px 0px 0px 1px/, `the chip wears a 1px ring, got ${read.ring}`);
      await page.mouse.move(2, 2);
      assert.equal(await styleOf(page.locator(`${ROW('Kind')} .k`), 'boxShadow', 'none'), 'none', 'the ring goes away with the hover');
      await page.close();
    });
  }
}
