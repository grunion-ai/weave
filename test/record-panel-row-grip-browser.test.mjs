import test from 'node:test';
import assert from 'node:assert/strict';
import { styleOf, eventually } from './lib/browser.mjs';
import { recordPanel, ROW } from './lib/record-panel.mjs';

const s = await recordPanel('record panel row grip');

if (s) {
  const { panel } = s;

  test('the drag grip shows only on the hovered or keyboard-focused row (Feature #403)', async () => {
    const page = await panel();
    const lit = () => page.$$eval('#dock .entity-values .fieldrow:not(.fieldrow-system) .opt-grip', (ns) => ns.map((n) => getComputedStyle(n).opacity));
    await page.mouse.move(2, 2);
    assert.deepEqual(await eventually(lit, ['0', '0', '0', '0', '0', '0', '0']), ['0', '0', '0', '0', '0', '0', '0'], 'no grip at rest');
    await page.hover(ROW('Environment'));
    assert.equal(await styleOf(page.locator(`${ROW('Environment')} .opt-grip`), 'opacity', '1'), '1');
    assert.equal((await lit()).filter((o) => o === '1').length, 1, 'only the hovered row lights its grip');
    await page.mouse.move(2, 2);
    await page.focus(`${ROW('Note')} .text-dressed`);
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    assert.equal(await styleOf(page.locator(`${ROW('Note')} .opt-grip`), 'opacity', '1'), '1', 'keyboard focus lights the row grip');
    assert.equal((await lit()).filter((o) => o === '1').length, 1, 'and only that one');
    await page.close();
  });
}
