import test from 'node:test';
import assert from 'node:assert/strict';
import { eventually } from './lib/browser.mjs';
import { recordPanel, ROW, VENDOR_ID } from './lib/record-panel.mjs';

const s = await recordPanel('record panel id value');

if (s) {
  const { panel, squeeze } = s;

  test('a long ID is cut with an ellipsis in monospace, with the full value on hover and a copy button (Feature #402)', async () => {
    const page = await panel();
    await squeeze(page, 370);
    const id = page.locator(`${ROW('Vendor ID')} .id-value > .text-dressed`);
    const look = await id.evaluate((n) => ({
      mono: /mono|Menlo|Consolas|Courier/i.test(getComputedStyle(n).fontFamily),
      overflow: getComputedStyle(n).textOverflow,
      wrap: getComputedStyle(n).whiteSpace,
      cut: n.scrollWidth > n.clientWidth,
      title: n.title,
    }));
    assert.deepEqual(look, { mono: true, overflow: 'ellipsis', wrap: 'nowrap', cut: true, title: VENDOR_ID });
    const height = await page.$eval(ROW('Vendor ID'), (n) => n.getBoundingClientRect().height);
    assert.ok(height <= 40, `the ID stays on one line, row is ${height}px`);
    await page.click(`${ROW('Vendor ID')} .id-copy`);
    assert.deepEqual(await eventually(() => page.evaluate(() => window.__copied), [VENDOR_ID]), [VENDOR_ID]);
    const short = await page.$(`${ROW('Note')} .id-value`);
    assert.equal(short, null, 'ordinary text is not dressed as an ID');
    await page.close();
  });
}
