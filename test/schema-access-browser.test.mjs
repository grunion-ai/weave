import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let task, row, view, olive, sam;
const s = await launch('a link to a private table', (weave) => {
  for (const name of ['Sales', 'Ops']) weave.createSpace({ name });
  const ledger = weave.createTable({ space: 'Sales', name: 'Ledger' });
  task = weave.createTable({ space: 'Ops', name: 'Task' });
  const note = weave.createTable({ space: 'Ops', name: 'Note' });
  weave.addField(ledger.id, { name: 'Margin', type: 'number' });
  weave.addRelation(task.id, { name: 'Bills', targetDb: ledger.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  weave.addRelation(task.id, { name: 'About', targetDbs: [ledger.id, note.id], cardinality: 'many-to-many' });
  weave.addField(task.id, { name: 'Bill margin', type: 'lookup', config: { relationField: 'Bills', targetField: 'Margin' } });
  weave.addField(task.id, { name: 'Bill total', type: 'rollup', config: { relationField: 'Bills', targetField: 'Margin', aggregate: 'sum' } });
  weave.updateField(task.id, 'Bills', { config: { subtable: { fields: ['Margin'] } } });
  weave.tableView(`${task.id}/By bill`, { fields: ['Name', 'Bills'], group: ['Bills'] });
  view = weave.getTable(task.id).tableViews.find((v) => v.name === 'By bill').id;
  const bill = weave.createEntity(ledger.id, { Name: 'Acme first', Margin: 4 });
  const memo = weave.createEntity(note.id, { Name: 'Memo first' });
  row = weave.createEntity(task.id, { Name: 'Call', Bills: [bill.id], About: [bill.id, memo.id] });
  olive = weave.createAccount({ name: 'olive', role: 'editor' }).account;
  sam = weave.createAccount({ name: 'sam', role: 'editor' }).account;
  weave.updateSpace('Sales', { access: 'private' });
  weave.setSpaceMember('Sales', 'sam');
  weave.setRequireAuth(true);
});

if (s) {
  const { base, browser, weave } = s;
  const visit = async (account, path, selector, act = async () => {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await ctx.addCookies([{ name: `wv_session_${weave.state.meta.id}`, value: weave.createSession(account.id).token, url: base }]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    const faults = [];
    page.on('pageerror', (e) => faults.push(e.message));
    page.on('response', (r) => { if (r.status() >= 400) faults.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    await page.goto(`${base}/#${path}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(selector);
    await act(page);
    await page.waitForLoadState('networkidle');
    const text = await page.locator('body').innerText();
    await ctx.close();
    return { faults, text };
  };
  const grid = '#main .wv-grid tbody tr.entity-row';
  const table = () => `/table/${task.id}`;
  const settings = async (page) => {
    const head = page.locator('#main .wv-grid thead th.col-head[data-col="Bills"]');
    await head.hover();
    await head.locator('.field-menu').click();
    await page.getByText('Field settings…').click();
    await page.waitForSelector('#tray');
  };
  const link = async (page) => {
    await page.locator('#main .wv-grid tbody tr.entity-row').first().getByText('+ link').first().dispatchEvent('click');
  };
  const pages = {
    'the table': [table, grid, null, /Call/],
    'the settings of the link': [table, grid, settings, /Bills/],
    'the link button': [table, grid, link, /Call/],
    'a view grouped by the link': [() => `${table()}/view/${view}`, '#main tr.group-head', null, /Private|Acme first[\s\S]*Call/],
    'a record': [() => `/entity/${row.id}`, '#main :text("Bill total")', null, /Bill total/],
    'the relation map': [() => '/map', 'svg.relmap', null, /Task/],
  };
  for (const [label, [path, selector, act, shows]] of Object.entries(pages)) {
    test(`a link to a private table: ${label} opens for a viewer outside the space`, async () => {
      const { faults, text } = await visit(olive, path(), selector, act ?? undefined);
      assert.deepEqual(faults, []);
      assert.match(text, shows);
      assert.ok(!/Acme first|Ledger|Sales/.test(text));
    });
    test(`a link to a private table: ${label} opens for a member of the space`, async () => {
      const { faults, text } = await visit(sam, path(), selector, act ?? undefined);
      assert.deepEqual(faults, []);
      assert.match(text, shows);
      assert.match(text, /Ledger|Sales/, 'the private table, or its space in the sidebar');
    });
  }
}
