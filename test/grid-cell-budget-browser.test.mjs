import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

const ROWS = 300;
const STAR_QUERIES = 0;
const NODES_PER_ROW = 110;
const LISTENERS_PER_ROW = 56;

let items, owners;
const s = await launch('the grid cell budget', (weave) => {
  weave.createSpace({ name: 'Weight' });
  owners = weave.createTable({ space: 'Weight', name: 'Owner' });
  items = weave.createTable({ space: 'Weight', name: 'Item' });
  weave.addField(items, { name: 'Summary', type: 'text' });
  weave.addField(items, { name: 'Note', type: 'text' });
  weave.addField(items, { name: 'Amount', type: 'number', config: { format: 'currency', currency: 'USD' } });
  weave.addField(items, { name: 'Stage', type: 'select', config: { options: ['new', 'open', 'done'] } });
  weave.addField(items, { name: 'Tags', type: 'multiselect', config: { options: ['red', 'blue', 'green'] } });
  weave.addField(items, { name: 'Due', type: 'date' });
  weave.addField(items, { name: 'Site', type: 'url' });
  weave.addField(items, { name: 'Contact', type: 'email' });
  weave.addField(items, { name: 'Fit', type: 'rating', config: { max: 5, icon: 'lucide:star' } });
  weave.addField(items, { name: 'Done', type: 'checkbox' });
  weave.addRelation(items, { name: 'Owner', targetDb: owners, cardinality: 'many-to-one', inverseName: 'Items' });
  const who = weave.createEntity(owners, { name: 'ada' });
  for (let i = 0; i < ROWS; i++) {
    weave.createEntity(items, {
      name: `item ${String(i).padStart(4, '0')}`,
      values: {
        Summary: `row ${i} summary`,
        Note: `note ${i}`,
        Amount: i * 10,
        Stage: ['new', 'open', 'done'][i % 3],
        Tags: [['red'], ['blue', 'green'], []][i % 3],
        Due: '2026-01-01',
        Site: 'https://example.com/a',
        Contact: 'a@example.com',
        Fit: (i % 5) + 1,
        Done: i % 2 === 0,
        Owner: who.id,
      },
    });
  }
});

if (s) {
  const { base, browser } = s;

  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    await page.addInitScript(() => {
      window.__budget = { star: 0, all: 0, elementListeners: 0 };
      const qsa = Element.prototype.querySelectorAll;
      Element.prototype.querySelectorAll = function (sel) {
        window.__budget.all += 1;
        if (String(sel).trim() === '*') window.__budget.star += 1;
        return qsa.call(this, sel);
      };
      const add = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (...args) {
        if (this instanceof Element) window.__budget.elementListeners += 1;
        return add.apply(this, args);
      };
    });
    await page.goto(`${base}/#/table/${items.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.wv-grid tbody tr.entity-row');
    await page.waitForFunction(() => !document.querySelector('.wv-grid tbody tr.entity-row-pending'), null, { timeout: 10000 });
    return page;
  };

  const measure = (page) => page.evaluate(() => {
    const read = { ...window.__budget };
    const rows = [...document.querySelectorAll('.wv-grid tbody tr.entity-row')];
    const nodes = rows.reduce((n, tr) => n + 1 + tr.getElementsByTagName('*').length, 0);
    const cells = [...rows[0].querySelectorAll(':scope > td[data-field]')].map((td) => [td.dataset.field, td.getElementsByTagName('*').length]);
    return { ...read, drawn: rows.length, nodes, cells, columns: document.querySelectorAll('.wv-grid thead th').length };
  });

  test('drawing a grid row walks no cell descendant list, and holds its node and listener budget (Issue #1694)', async (t) => {
    const page = await open();
    try {
      const m = await measure(page);
      const per = (n) => Number((n / m.drawn).toFixed(2));
      t.diagnostic(`drawn ${m.drawn} of ${ROWS} rows, ${m.columns} columns; nodes/row ${per(m.nodes)}; element listeners/row ${per(m.elementListeners)}; querySelectorAll ${m.all} calls, '*' ${m.star} (${per(m.star)}/row); cells ${JSON.stringify(m.cells)}`);
      assert.ok(m.drawn > 20, `the window drew rows to measure (${m.drawn})`);
      assert.equal(m.star, STAR_QUERIES,
        `a row draw must not list every descendant of every cell: ${m.star} querySelectorAll('*') calls for ${m.drawn} rows (${per(m.star)} a row)`);
      assert.ok(per(m.nodes) <= NODES_PER_ROW, `nodes a row ${per(m.nodes)} over the ${NODES_PER_ROW} budget`);
      assert.ok(per(m.elementListeners) <= LISTENERS_PER_ROW, `element listeners a row ${per(m.elementListeners)} over the ${LISTENERS_PER_ROW} budget`);
    } finally { await page.close(); }
  });

  test('a grid cell still names every input it holds and keeps its controls off the tab ring (Issue #1694)', async () => {
    const page = await open();
    try {
      const a11y = await page.evaluate(() => {
        const row = document.querySelector('.wv-grid tbody tr.entity-row');
        const inputs = [...row.querySelectorAll(':scope > td[data-field] :is(input, select, textarea)')];
        return {
          inputs: inputs.length,
          unlabelled: inputs.filter((n) => !n.getAttribute('aria-label') && !n.getAttribute('aria-labelledby')).map((n) => n.closest('td').dataset.field),
          stops: [...row.querySelectorAll('td :is(input, button, select, textarea, a, [tabindex])')].filter((n) => n.tabIndex !== -1).map((n) => `${n.closest('td').className}/${n.tagName}`),
          cellsNotStops: [...row.querySelectorAll(':scope > td[data-field]:not(.cell-nostop, .phone-only)')].filter((td) => td.tabIndex !== 0).length,
        };
      });
      assert.ok(a11y.inputs > 0, 'the row has editors to name');
      assert.deepEqual(a11y.unlabelled, [], 'every input in a cell is named');
      assert.deepEqual(a11y.stops, [], 'no control inside a cell of the row is a tab stop');
      assert.equal(a11y.cellsNotStops, 0, 'every field cell is itself the tab stop');
    } finally { await page.close(); }
  });
}
