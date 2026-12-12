import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { hold } from './lib/hold.mjs';

let bugs;
const s = await launch('trash undo', (weave) => {
  weave.createSpace({ name: 'Dev' });
  bugs = weave.createTable({ space: 'Dev', name: 'Bug' });
  for (const name of ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo']) weave.createEntity(bugs, { name });
});
if (s) {
  const { base, browser, weave } = s;

  async function grid(theme) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    await page.goto(`${base}/#/table/${bugs.id}`, { waitUntil: 'networkidle' });
    await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
    await page.waitForSelector('.wv-grid tbody tr.entity-row');
    return page;
  }
  const rowIds = (page) => page.locator('.wv-grid tbody tr.entity-row').evaluateAll((rs) => rs.map((r) => r.dataset.eid));
  const live = (id) => !weave.state.entities[id].deletedAt;
  afterEach(() => {
    for (const e of Object.values(weave.state.entities)) if (e.dbId === bugs.id && e.deletedAt) weave.restoreEntity(e.id);
  });
  const waitRows = (page, n) => page.waitForFunction(
    (k) => document.querySelectorAll('.wv-grid tbody tr.entity-row').length === k, n, { timeout: 5000 });

  async function trashTwo(page) {
    const before = await rowIds(page);
    const boxes = page.locator('.wv-grid tbody .sel-box');
    await boxes.nth(1).check();
    await boxes.nth(2).check();
    await hold(page.locator('.sel-puck .sel-act.danger'));
    await waitRows(page, before.length - 2);
    return { before, gone: before.slice(1, 3) };
  }

  {
    const theme = 'light';
    test(`the bar's trash toast carries Undo, and Undo brings back every row it took (${theme})`, async () => {
      const page = await grid(theme);
      try {
        const { before, gone } = await trashTwo(page);
        assert.ok(gone.every((id) => !live(id)), 'both rows went to the trash');
        const toast = page.locator('.wv-toast', { hasText: 'Moved to trash' }).last();
        await toast.waitFor();
        const undo = toast.locator('.wv-toast-action');
        assert.equal(await undo.count(), 1, 'the toast carries an action');
        assert.equal((await undo.textContent()).trim(), 'Undo');
        assert.ok(await undo.isVisible(), `the Undo button is visible in ${theme}`);

        await page.waitForFunction(() => document.activeElement !== document.body, null, { timeout: 2000 }).catch(() => {});
        const focus = await page.evaluate(() => {
          const at = document.activeElement;
          return { body: at === document.body, eid: at?.closest?.('tr.entity-row')?.dataset.eid ?? null };
        });
        assert.equal(focus.body, false, 'focus did not fall to <body>');
        assert.equal(focus.eid, before[3], 'focus sits on the row after the trashed ones');

        await undo.click();
        await waitRows(page, before.length);
        assert.ok(gone.every(live), 'both rows are out of the trash');
        assert.deepEqual((await rowIds(page)).sort(), [...before].sort(), 'the grid redrew with the rows back');
      } finally { await page.close(); }
    });
  }

  test('the redraw after a trash hands focus straight back to the row, never leaving it on <body> for a frame', async () => {
    const page = await grid('light');
    try {
      await page.evaluate(() => {
        window.__bodyDrops = 0;
        document.addEventListener('focusout', (e) => {
          if (!e.target.closest?.('tr.entity-row')) return;
          setTimeout(() => { if (document.activeElement === document.body) window.__bodyDrops += 1; }, 0);
        }, true);
      });
      const redrawn = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/tables/${bugs.id}/query`));
      const { before } = await trashTwo(page);
      await redrawn;
      await page.waitForFunction((eid) => document.activeElement?.closest?.('tr.entity-row')?.dataset.eid === eid, before[3]);
      assert.equal(await page.evaluate(() => window.__bodyDrops), 0, 'focus did not fall to <body>');
      await page.locator('.wv-toast', { hasText: 'Moved to trash' }).last().locator('.wv-toast-action').click();
      await waitRows(page, before.length);
    } finally { await page.close(); }
  });

  test('Undo after somebody else\'s write brings the rows back and leaves that write alone', async () => {
    const page = await grid('light');
    try {
      const { before, gone } = await trashTwo(page);
      const toast = page.locator('.wv-toast', { hasText: 'Moved to trash' }).last();
      await toast.waitFor();
      weave.updateEntity(before[0], { name: 'Written meanwhile' });
      await toast.locator('.wv-toast-action').click();
      await waitRows(page, before.length);
      assert.ok(gone.every(live), 'both rows are out of the trash');
      assert.equal(weave.entityName(weave.state.entities[before[0]]), 'Written meanwhile', 'the later write stands');
    } finally { await page.close(); }
  });

  test('⌘Z on a resting cell steps the whole trash gesture back', async () => {
    const page = await grid('light');
    try {
      const { before, gone } = await trashTwo(page);
      assert.ok(gone.every((id) => !live(id)));
      await page.locator(`.wv-grid tr[data-eid="${before[3]}"] > td[data-field]`).first().focus();
      await page.keyboard.press('Meta+z');
      await waitRows(page, before.length);
      assert.ok(gone.every(live), 'one ⌘Z brought back both rows the gesture took');
    } finally { await page.close(); }
  });

  test('⌘Z inside an open cell editor is the text box\'s own undo and never calls /api/undo', async () => {
    const page = await grid('light');
    try {
      const calls = [];
      page.on('request', (r) => { if (/\/api\/undo$/.test(new URL(r.url()).pathname)) calls.push(r.method()); });
      const rows = await rowIds(page);
      await page.locator(`.wv-grid tr[data-eid="${rows[0]}"] td.name-cell`).click();
      const input = page.locator(`.wv-grid tr[data-eid="${rows[0]}"] td.name-cell :is(input, textarea)`);
      await input.waitFor();
      await page.keyboard.type('xyz');
      await page.keyboard.press('Meta+z');
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(300);
      assert.deepEqual(calls, [], 'no undo request left the page');
      assert.equal(await page.locator('.wv-grid tbody tr.entity-row').count(), rows.length, 'no row moved');
    } finally { await page.close(); }
  });
}
