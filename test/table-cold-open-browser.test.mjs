import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let tasks, rows = [];
const s = await launch('a cold table open', (weave) => {
  weave.createSpace({ name: 'Work' });
  tasks = weave.createTable({ space: 'Work', name: 'Task' });
  weave.addField(tasks, { name: 'Note', type: 'text' });
  for (const name of ['Alpha', 'Beta', 'Gamma']) {
    rows.push(weave.createEntity(tasks, { name, values: { Note: 'one' } }).id);
  }
});

const watch = (page) => page.evaluate(() => {
  const built = new WeakSet();
  for (const wrap of document.querySelectorAll('#main .table-wrap')) built.add(wrap);
  window.__draws = 0;
  new MutationObserver(() => {
    for (const wrap of document.querySelectorAll('#main .table-wrap')) {
      if (!built.has(wrap)) { built.add(wrap); window.__draws += 1; }
    }
  }).observe(document.querySelector('#main'), { childList: true, subtree: true });
});

if (s) {
  const { base, browser, weave } = s;

  const openCold = async (page, note) => {
    await page.goto(`${base}/#/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#main .table-wrap', { state: 'detached' });
    await watch(page);
    const fresh = page.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith(`/tables/${tasks.id}/query`));
    await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(`#main .table-wrap tr[data-eid="${rows[0]}"]`);
    await fresh;
    await page.waitForFunction(({ eid, text }) => document.querySelector(`#main tr[data-eid="${eid}"] td[data-field="Note"]`)?.innerText === text, { eid: rows[0], text: note });
    await page.waitForTimeout(500);
    return page.evaluate(() => window.__draws);
  };

  const warm = async (page) => {
    await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(`#main .table-wrap tr[data-eid="${rows[0]}"]`);
  };

  test('a cold open whose cached page lost only its stamps draws the grid once (Issue #1702)', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    try {
      await warm(page);
      weave.updateEntity(rows[0], { Note: 'two' });
      weave.updateEntity(rows[0], { Note: 'one' });
      assert.equal(await openCold(page, 'one'), 1, 'the fresh page redrew a grid the reader could not tell from the cached one');
      assert.equal(await page.locator(`tr[data-eid="${rows[0]}"] td[data-field="Note"]`).innerText(), 'one');
    } finally { await page.close(); }
  });

  test('a cold open whose cached page lost a drawn cell draws the fresh page over it (Issue #1702)', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    try {
      await warm(page);
      await page.route(`**/tables/${tasks.id}/query`, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.continue();
      });
      weave.updateEntity(rows[0], { Note: 'three' });
      assert.equal(await openCold(page, 'three'), 2, 'the reader was left looking at the cached cell');
      assert.equal(await page.locator(`tr[data-eid="${rows[0]}"] td[data-field="Note"]`).innerText(), 'three');
    } finally { await page.close(); }
  });

  test('a cold open starts from a drawn home page even when the home reads are slow, so it paints cached then fresh (Issue #1810)', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    try {
      await warm(page);
      let free;
      const held = new Promise((r) => { free = r; });
      await page.route(/\/api\/workspace$/, async (route) => { setTimeout(free, 500); await held; await route.continue(); });
      await page.route(`**/tables/${tasks.id}/query`, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.continue();
      });
      weave.updateEntity(rows[0], { Note: 'four' });
      assert.equal(await openCold(page, 'four'), 2, 'the reader was left looking at the cached cell');
      assert.equal(await page.locator(`tr[data-eid="${rows[0]}"] td[data-field="Note"]`).innerText(), 'four');
    } finally { await page.close(); }
  });
}
