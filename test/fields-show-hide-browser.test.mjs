import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { openPane } from './lib/view-pane.mjs';

let tasks, spacesT;
const s = await launch('Fields Show all, Hide all and hidden column totals (Issue #1928)', (weave) => {
  weave.createSpace({ name: 'Ops' });
  tasks = weave.createTable({ space: 'Ops', name: 'Tasks' });
  weave.addField(tasks, { name: 'Owner', type: 'text' });
  weave.addField(tasks, { name: 'Due', type: 'date' });
  for (const [n, d] of [['a', '2026-09-01'], ['b', '2026-09-03'], ['c', null]]) weave.createEntity('Tasks', { name: n, values: { Owner: 'k', Due: d } });
  weave.updateTable(tasks.id, { hideRollups: false });
  spacesT = Object.values(weave.state.tables).find((t) => t.system === 'spaces');
});

if (s) {
  const { base, browser, weave } = s;
  const view = () => weave.tableView(`${tasks.id}/Standard`);
  const reset = () => weave.tableView(`${tasks.id}/Standard`, { fields: ['Name', 'Owner', 'Due'], rollups: true });
  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
    return page;
  };
  const fieldsValue = (page) => page.locator('#view-pane .vp-acc[data-section="fields"] .vp-value').textContent();
  const until = async (check, what) => {
    for (const t0 = Date.now(); !check();) {
      if (Date.now() - t0 > 5000) throw new Error(what);
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  test('after Show all the Fields count reads against the same total it shows (Issue #1928)', async () => {
    reset();
    const page = await open();
    try {
      await openPane(page, 'fields');
      await page.click('#view-pane .btn:text-is("Show all")');
      await until(() => view().fields.length > 3, 'Show all never saved');
      await page.waitForFunction((n) => document.querySelector('#view-pane .vp-acc[data-section="fields"] .vp-value')?.textContent.startsWith(`${n} of`), view().fields.length);
      const [shown, total] = (await fieldsValue(page)).split(' of ').map(Number);
      assert.equal(shown, view().fields.length, 'the count is the columns on screen');
      assert.ok(shown <= total, `the numerator never passes the total: ${shown} of ${total}`);
      assert.equal(shown, total, 'Show all shows every field the list offers');
    } finally { reset(); await page.close(); }
  });

  test('Hide all keeps the name field on the view (Issue #1928)', async () => {
    reset();
    const page = await open();
    try {
      await openPane(page, 'fields');
      await page.click('#view-pane .btn:text-is("Hide all")');
      await until(() => !view().fields.includes('Owner'), 'Hide all never saved');
      assert.deepEqual(view().fields, ['Name'], 'only the name field stays');
    } finally { reset(); await page.close(); }
  });

  test('a hidden column still lists its stored totals in Per column, so they can be removed (Issue #1928)', async () => {
    reset();
    const rollups = () => Object.values(weave.getTable(spacesT.id).fields).filter((f) => f.type === 'rollup' && f.config.via && f.config.targetField === 'Due').map((f) => f.config.aggregate);
    weave.addField(spacesT.id, { name: 'Tasks · Due · min', type: 'rollup', config: { via: 'Ops/Tasks', targetField: 'Due', aggregate: 'min' } });
    weave.tableView(`${tasks.id}/Standard`, { hide: ['Due'] });
    const page = await open();
    try {
      await openPane(page, 'display');
      const due = page.locator('#view-pane .vp-agg[data-col="Due"]');
      await due.waitFor();
      assert.ok(await page.locator('#view-pane .vp-aggs .vp-agg-hidden').count(), 'hidden columns sit under their own subhead');
      assert.deepEqual(await page.locator('#view-pane .vp-aggs > *').evaluateAll((els) => els.map((e) => e.dataset.col ?? e.textContent)), ['Name', 'Owner', 'Hidden', 'Due']);
      assert.equal(await due.locator('.foot-row[data-agg="min"] input').isChecked(), true);
      await due.locator('.foot-row[data-agg="min"]').click();
      await until(() => !rollups().includes('min'), `Due min stayed stored: ${rollups()}`);
    } finally { reset(); await page.close(); }
  });
}
