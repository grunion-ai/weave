import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let tasks;
const s = await launch('workflow state rows', (weave) => {
  weave.createSpace({ name: 'Ops' });
  tasks = weave.createTable({ space: 'Ops', name: 'Task' });
  weave.createEntity(tasks, { name: 'Ship it' });
});

if (s) {
  const { base, browser } = s;
  const NAMES = ['Open', 'In Progress', 'Review', 'Done'];

  const openTray = async (type, theme, width = 756) => {
    const page = await browser.newPage({ viewport: { width, height: 1024 } });
    await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
    await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
    await page.click('.add-field-head .add-field-btn');
    await page.waitForSelector('#tray-back .type-tile');
    await page.click(`#tray-back .type-tile[title="${type}"]`);
    await page.waitForSelector('#tray-back .opt-list');
    return page;
  };
  const boxes = (page, sel) => page.locator(`#tray-back .opt-list ${sel}`).evaluateAll(
    (els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width) }; }));

  for (const theme of ['light', 'dark']) {
    test(`state rows carry no preview chip and line up in a narrow desktop window (${theme}, Issue #2021)`, async () => {
      const page = await openTray('workflow', theme);
      try {
        const names = page.locator('#tray-back .opt-list .opt-name');
        for (const [i, name] of NAMES.entries()) await names.nth(i).fill(name);
        assert.equal(await page.locator('#tray-back .opt-list .opt-preview').count(), 0, 'no preview chip in a state row');
        const nameBoxes = await boxes(page, '.opt-name');
        const catBoxes = await boxes(page, '.opt-cat');
        assert.equal(nameBoxes.length, 4);
        assert.equal(new Set(nameBoxes.map((b) => b.w)).size, 1, `every name box has one width: ${JSON.stringify(nameBoxes)}`);
        assert.equal(new Set(catBoxes.map((b) => b.x)).size, 1, `every category menu starts on one edge: ${JSON.stringify(catBoxes)}`);
        assert.equal(await page.locator('#tray-back .opt-list .opt-color').count(), 4, 'the colour swatch stays in each row');
      } finally { await page.close(); }
    });
  }

  test('typing a state name keeps focus and the caret', async () => {
    const page = await openTray('workflow', 'light', 1400);
    try {
      const input = page.locator('#tray-back .opt-list .opt-name').nth(0);
      await input.click();
      await input.evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
      const before = await input.inputValue();
      await page.keyboard.type(' by design');
      assert.equal(await input.inputValue(), `${before} by design`);
      const caret = await input.evaluate((el) => ({ focused: document.activeElement === el, caret: el.selectionStart, length: el.value.length }));
      assert.ok(caret.focused, 'the input keeps focus');
      assert.equal(caret.caret, caret.length);
    } finally { await page.close(); }
  });

  test('a select option row keeps its preview chip', async () => {
    const page = await openTray('select', 'light');
    try {
      await page.click('#tray-back .opt-add');
      assert.equal(await page.locator('#tray-back .opt-list .opt-row .opt-preview').count(), 1);
    } finally { await page.close(); }
  });
}
