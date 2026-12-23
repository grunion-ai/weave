import test from 'node:test';
import assert from 'node:assert/strict';
import { eventually } from './lib/browser.mjs';
import { recordPanel, ROW, LONG_NAME } from './lib/record-panel.mjs';

const s = await recordPanel('record panel label column');

if (s) {
  const { base, browser, entity, panel, squeeze } = s;
  const tracks = (page, name) => page.$eval(ROW(name), (n) => getComputedStyle(n).gridTemplateColumns.split(' ').map(parseFloat));
  const tip = (page, name) => page.$eval(`${ROW(name)} > .fieldrow-label`, (n) => {
    const after = getComputedStyle(n, '::after');
    return { content: after.content, shown: after.display !== 'none' && after.opacity === '1' };
  });

  test('the value gets the larger share of a narrow record panel (Feature #400)', async () => {
    const page = await panel();
    await squeeze(page, 370);
    const [, label, value] = await tracks(page, 'Kind');
    assert.ok(label <= 0.4 * (label + value + 16 + 20) + 1, `label track ${label}px is at most 40% of the row`);
    assert.ok(value > label, `value track ${value}px is wider than the label track ${label}px`);
    const chip = await page.$eval(`${ROW('Kind')} .k`, (n) => n.scrollWidth - n.clientWidth);
    assert.ok(chip <= 1, 'the Workspace chip is not clipped');
    await page.close();
  });
  test('a wide record page keeps its 150px label column (Feature #400)', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${base}/#/entity/${entity.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.entity-values .fieldrow');
    const [, label] = await page.$eval('.entity-values .fieldrow[data-field="Kind"]', (n) => getComputedStyle(n).gridTemplateColumns.split(' ').map(parseFloat));
    assert.equal(Math.round(label), 150);
    await page.close();
  });
  test('a field name that no longer fits ends in an ellipsis, with the full name on hover and on focus (Feature #400)', async () => {
    const page = await panel();
    await squeeze(page, 370);
    const name = page.locator(`${ROW(LONG_NAME)} .fieldrow-name`);
    assert.equal(await name.evaluate((n) => getComputedStyle(n).textOverflow), 'ellipsis');
    assert.ok(await name.evaluate((n) => n.scrollWidth > n.clientWidth), 'the long name is cut');
    const label = page.locator(`${ROW(LONG_NAME)} > .fieldrow-label`);
    await page.waitForFunction((sel) => document.querySelector(sel)?.classList.contains('is-cut'), `${ROW(LONG_NAME)} > .fieldrow-label`);
    assert.equal((await tip(page, LONG_NAME)).shown, false, 'no tooltip at rest');
    await label.hover();
    assert.deepEqual(await eventually(() => tip(page, LONG_NAME), { content: `"${LONG_NAME}"`, shown: true }), { content: `"${LONG_NAME}"`, shown: true }, 'hover shows the full name');
    await page.mouse.move(2, 2);
    await label.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('fieldrow-label')), true, 'the label takes keyboard focus');
    assert.deepEqual(await eventually(() => tip(page, LONG_NAME), { content: `"${LONG_NAME}"`, shown: true }), { content: `"${LONG_NAME}"`, shown: true }, 'keyboard focus shows the full name');
    const kind = await page.$eval(`${ROW('Kind')} > .fieldrow-label`, (n) => ({ cut: n.classList.contains('is-cut'), focusable: n.hasAttribute('tabindex'), role: n.getAttribute('role') }));
    assert.deepEqual(kind, { cut: false, focusable: false, role: null }, 'a name that fits carries no tooltip and no tab stop, and a label never claims a button role');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.tray-form', { timeout: 5000 });
    await page.close();
  });
  test('below 360px the field name sits above a full-width value; at 360px they share a line (Feature #401)', async () => {
    const page = await panel();
    const stackedAt = (px) => squeeze(page, px).then(() => page.$eval(ROW('Sign-in method'), (row) => {
      const label = row.querySelector('.fieldrow-label').getBoundingClientRect();
      const value = row.children[2].getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return { above: label.bottom <= value.top + 1, wide: value.left - box.left <= 2, font: getComputedStyle(row.querySelector('.fieldrow-label')).fontSize };
    }));
    for (const px of [248, 336, 359]) assert.deepEqual(await stackedAt(px), { above: true, wide: true, font: '12px' }, `stacked at ${px}px`);
    await squeeze(page, 360);
    const inline = await page.$eval(ROW('Sign-in method'), (row) => {
      const label = row.querySelector('.fieldrow-label').getBoundingClientRect();
      const value = row.children[2].getBoundingClientRect();
      return label.right <= value.left && Math.abs(label.top + label.height / 2 - (value.top + value.height / 2)) < 4;
    });
    assert.equal(inline, true, 'label and value share one line at 360px');
    const name = await page.$eval(`${ROW('Sign-in method')} .fieldrow-name`, (n) => n.scrollWidth <= n.clientWidth);
    assert.equal(name, true, '"Sign-in method" fits whole at the breakpoint');
    await page.close();
  });
}
