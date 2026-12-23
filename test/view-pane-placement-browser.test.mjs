import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, toggleActivity } from './lib/browser.mjs';
import { openPane } from './lib/view-pane.mjs';
let jobs, row;
const s = await launch('view pane sits rightmost with gutter-width gaps', (weave) => {
  weave.createSpace({ name: 'Ops' });
  jobs = weave.createTable({ space: 'Ops', name: 'Job' });
  weave.addField(jobs, { name: 'Cost', type: 'number' });
  row = weave.createEntity(jobs, { name: 'A', values: { Cost: 1 } });
  weave.createEntity(jobs, { name: 'B', values: { Cost: 2 } });
});
if (s) {
  const { base, browser } = s;
  const GAP = 16;
  const box = (page, sel) => page.$eval(sel, (e) => { const b = e.getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right) }; });
  const open = async (hash, width = 1600) => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(`${base}/${hash}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.wv-grid tbody tr.entity-row');
    await openPane(page, 'filters');
    return page;
  };
  test('alone with the main panel the pane keeps the gutter gap (Feature #340)', async () => {
    const page = await open(`#/table/${jobs.id}`);
    try {
      const [main, pane] = await Promise.all([box(page, '#main'), box(page, '#view-pane')]);
      assert.equal(pane.left - main.right, GAP);
      assert.equal(await page.evaluate(() => innerWidth - document.querySelector('#view-pane').getBoundingClientRect().right), 8);
    } finally { await page.close(); }
  });
  test('with an entity docked and room for all three, the view pane stays right of the compact split (Feature #340)', async () => {
    const page = await open(`#/table/${jobs.id}?e=${row.id}`, 2000);
    try {
      await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
      const [main, dock, pane] = await Promise.all([box(page, '#main'), box(page, '#dock'), box(page, '#view-pane')]);
      assert.ok(pane.left >= dock.right, `pane ${pane.left} starts after the entity pane ends ${dock.right}`);
      assert.equal(dock.left - main.right, 8);
      assert.equal(pane.left - dock.right, GAP);
    } finally { await page.close(); }
  });
  test('with the context pane open too, and room for all four, the view pane is still last (Feature #340)', async () => {
    const page = await open(`#/table/${jobs.id}?e=${row.id}`, 2400);
    try {
      await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
      await toggleActivity(page, '#dock');
      await page.waitForSelector('#side:not([hidden]) aside.wv-activity');
      const [dock, side, pane] = await Promise.all([box(page, '#dock'), box(page, '#side'), box(page, '#view-pane')]);
      assert.equal(side.left - dock.right, 8);
      assert.ok(pane.left >= side.right, `pane ${pane.left} starts after the context pane ends ${side.right}`);
      assert.equal(pane.left - side.right, GAP);
    } finally { await page.close(); }
  });
  const openShare = async (hash, width = 1600) => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(`${base}/${hash}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.wv-grid tbody tr.entity-row');
    await page.click('#main .table-share-btn');
    await page.waitForSelector('#share-pane:not([hidden]) .share-add');
    return page;
  };
  test('alone with the main panel the share pane keeps the view pane gap (Issue #1223)', async () => {
    const page = await openShare(`#/table/${jobs.id}`);
    try {
      const [main, pane] = await Promise.all([box(page, '#main'), box(page, '#share-pane')]);
      assert.equal(pane.left - main.right, GAP);
      assert.equal(await page.evaluate(() => innerWidth - document.querySelector('#share-pane').getBoundingClientRect().right), 8);
    } finally { await page.close(); }
  });
  test('with an entity docked and room for all three, the share pane reads the same gap on both sides (Issue #1223)', async () => {
    const page = await openShare(`#/table/${jobs.id}?e=${row.id}`, 2000);
    try {
      await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
      const [main, pane, dock] = await Promise.all([box(page, '#main'), box(page, '#share-pane'), box(page, '#dock')]);
      assert.equal(pane.left - main.right, GAP);
      assert.equal(dock.left - pane.right, GAP);
      await page.click('#share-pane [aria-label="Close share panel"]');
      await page.waitForSelector('#share-pane', { state: 'hidden' });
      const [main2, dock2] = await Promise.all([box(page, '#main'), box(page, '#dock')]);
      assert.equal(dock2.left - main2.right, 8);
    } finally { await page.close(); }
  });
}
