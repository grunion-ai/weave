import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

const NUMBERS = { Amount: {}, Price: { format: 'currency', currency: 'USD', decimals: 2 }, Share: { format: 'percent', decimals: 2 } };
const AGGS = ['sum', 'max', 'range'];
let ledger;
const s = await launch('a total in a narrow column', (weave) => {
  weave.createSpace({ name: 'Books' });
  ledger = weave.createTable({ space: 'Books', name: 'Ledger' });
  for (const [name, config] of Object.entries(NUMBERS)) weave.addField(ledger, { name, type: 'number', config });
  weave.addField(ledger, { name: 'Kind', type: 'select', config: { options: ['a', 'b'] } });
  for (const [n, v, k] of [['one', 1100000000000, 'a'], ['two', 38829.5, 'b']]) {
    weave.createEntity('Ledger', { name: n, values: { Amount: v, Price: v, Share: v, Kind: k } });
  }
  const spaces = Object.values(weave.state.tables).find((t) => t.system === 'spaces');
  for (const col of Object.keys(NUMBERS)) {
    for (const aggregate of AGGS) {
      weave.addField(spaces.id, { name: `Ledger · ${col} · ${aggregate}`, type: 'rollup', config: { via: 'Books/Ledger', targetField: col, aggregate } });
    }
  }
  weave.updateTable(ledger.id, { hideRollups: false });
});

if (s) {
  const { base, browser, weave } = s;
  const open = async ({ width, viewport = 1400, theme = 'light', group = [] }) => {
    const v = weave.tableView(ledger.id).views[0];
    weave.tableView(`${ledger.id}/${v.id}`, { widths: Object.fromEntries(Object.keys(NUMBERS).map((c) => [c, width])), rollups: true, group });
    const page = await browser.newPage({ viewport: { width: viewport, height: 900 }, colorScheme: theme });
    await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
    await page.goto(`${base}/#/table/${ledger.id}`, { waitUntil: 'load' });
    await page.waitForSelector(group.length ? 'tr.group-sum .foot-stat' : 'thead tr.wv-foot td.foot-cell.has-stats');
    return page;
  };
  const read = (page, cells) => page.locator(cells).evaluateAll((tds) => tds.map((td) => {
    const box = td.getBoundingClientRect();
    return {
      col: td.dataset.col,
      tip: td.title,
      stats: [...td.querySelectorAll('.foot-stat')].map((stat) => {
        const label = stat.querySelector('.foot-agg').getBoundingClientRect();
        const val = stat.querySelector('.foot-val');
        const v = val.getBoundingClientRect();
        return {
          text: val.textContent, tip: stat.title,
          shown: v.top < (stat.closest('.group-totals') ?? td).getBoundingClientRect().bottom,
          inside: label.left >= box.left && v.left >= label.right && v.right <= box.right + 0.5,
          cut: val.scrollWidth > val.clientWidth,
          marked: getComputedStyle(val).textOverflow === 'ellipsis' && getComputedStyle(val).overflowX === 'hidden',
        };
      }),
    };
  }));
  const numeric = Object.keys(NUMBERS).map((c) => `thead tr.wv-foot td.foot-cell[data-col="${c}"]`).join(', ');

  for (const theme of ['light', 'dark']) {
    for (const width of [88, 120]) {
      test(`at ${width} px in ${theme} a total keeps its label and first digits, ends in an ellipsis and tells the whole value on hover (Issue #2212)`, async () => {
        const page = await open({ width, theme });
        try {
          const cells = await read(page, numeric);
          assert.equal(cells.length, 3);
          for (const { col, stats } of cells) {
            assert.equal(stats.length, AGGS.length, col);
            stats.forEach((x, i) => {
              const what = `${col} ${AGGS[i]}: ${JSON.stringify(x)}`;
              assert.ok(x.inside, `label and value sit inside the cell, ${what}`);
              assert.ok(x.cut && x.marked, `the cut is marked, ${what}`);
              assert.equal(x.tip, `Ledger · ${col} · ${AGGS[i]}: ${x.text}`);
            });
          }
          assert.match(cells[0].stats[0].text, /^1,?100,?000,?038,?829\.50?$/);
          assert.match(cells[1].stats[0].text, /^\$1,100,000,038,829\.50$/);
          assert.match(cells[2].stats[0].text, /%$/);
        } finally { await page.close(); }
      });
    }
  }

  test('a total that fits is whole, and a narrow cell still opens its picker by mouse and key (Issue #2212)', async () => {
    const wide = await open({ width: 240 });
    try {
      for (const { stats } of await read(wide, numeric)) for (const x of stats) assert.ok(x.inside && !x.cut, JSON.stringify(x));
    } finally { await wide.close(); }
    const page = await open({ width: 88 });
    try {
      const cell = page.locator('thead tr.wv-foot td.foot-cell[data-col="Amount"]');
      await cell.locator('.foot-val').first().click();
      await page.waitForSelector('.chip-pop .foot-row');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.chip-pop', { state: 'detached' });
      await cell.focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('.chip-pop .foot-row');
      assert.match(await cell.ariaSnapshot(), /1,?100,?000,?038,?829\.5/, 'the accessible name carries the whole value');
    } finally { await page.close(); }
  });

  for (const width of [88, 200, 260]) test(`grouped totals at ${width} px show whole or with the cut marked, and tell every value on hover (Issue #2212)`, async () => {
    const page = await open({ width, group: ['Kind'] });
    try {
      const cells = (await read(page, 'tr.group-sum td.group-sum-cell')).filter((c) => c.stats.length);
      assert.ok(cells.length >= 3);
      for (const { col, tip, stats } of cells) {
        assert.equal(tip, stats.map((x, i) => `${col} · ${AGGS[i]}: ${x.text}`).join('\n'));
        assert.ok(stats[0].shown, `${col} shows its first total`);
        for (const x of stats.filter((x) => x.shown)) assert.ok(x.inside && x.marked, `${col}: ${JSON.stringify(x)}`);
      }
    } finally { await page.close(); }
  });
}
