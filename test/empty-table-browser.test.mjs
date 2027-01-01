import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually, phoneBrowser, phonePage, styleOf } from './lib/browser.mjs';
import { hold } from './lib/hold.mjs';

let inspections, described, deals, filling, phoneFill, last, tasks, filtered, grouped, slow, ada, grace, lin;
const s = await launch('an empty table', (w) => {
  w.updateWorkspace({ name: 'yard' });
  w.createSpace({ name: 'Yard' });
  const table = (name) => {
    const t = w.createTable({ space: 'Yard', name });
    w.addField(t.id, { name: 'Stage', type: 'select', config: { options: ['Open', 'Closed'] } });
    return t;
  };
  inspections = table('Inspection');
  described = table('Survey');
  w.updateTable(described.id, { description: 'One **hull survey** per boat, with the [surveyor](https://example.com).' });
  deals = table('Pipeline');
  w.updateTable(deals.id, { noun: 'deal' });
  filling = table('Mooring');
  phoneFill = table('Berth');
  last = table('Permit');
  w.createEntity(last.id, { name: 'Dredging' });
  tasks = table('Task');
  w.createEntity(tasks.id, { name: 'Sand the hull', values: { Stage: 'Open' } });
  filtered = w.tableView(`${tasks.id}/Closed`, { from: 'Standard', filters: { Stage: ['Closed'] } });
  grouped = w.tableView(`${inspections.id}/By stage`, { from: 'Standard', group: ['Stage'] });
  slow = table('Invoice');
  ada = w.createAccount({ name: 'Ada', role: 'editor' }).account;
  grace = w.createAccount({ name: 'Grace', role: 'observer' }).account;
  lin = w.createAccount({ name: 'Lin', role: 'editor' }).account;
  w.setSpaceMember('Yard', lin.id, { role: 'observer' });
});

if (s) {
  const { base, browser, weave } = s;
  const cookie = (account) => ({ name: `wv_session_${weave.state.meta.id}`, value: weave.createSession(account.id).token, url: base });
  const open = async (path, { account = ada, page = null } = {}) => {
    page ??= await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.context().addCookies([cookie(account)]);
    await page.goto(`${base}/#/table/${path}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#main .table-wrap', { state: 'attached' });
    return page;
  };
  const block = (page) => page.evaluate(() => {
    const n = document.querySelector('#main > .empty-state');
    return n && { title: n.querySelector('h2').textContent, line: n.querySelector('p').textContent, buttons: [...n.querySelectorAll('button')].map((b) => b.textContent) };
  });
  const count = (t) => weave.listEntities(t.id).length;

  test('an empty table names what is missing in its own noun, under its column headers (Feature #435)', async () => {
    const page = await open(inspections.id);
    assert.deepEqual(await block(page), {
      title: 'No inspections yet', line: 'Each inspection gets its own row and page.', buttons: ['New inspection'],
    });
    assert.ok(await page.locator('#main .wv-grid thead th[data-col="Name"]').isVisible(), 'the column headers stay');
    assert.equal(await page.locator('#main .add-entity-row').count(), 0, 'one way to add a record under the headers, not two');
    await page.close();
  });

  test('a view grouped by a field shows the block and no empty groups (Feature #435)', async () => {
    const page = await open(`${inspections.id}/view/${grouped.id}`);
    assert.equal((await block(page)).title, 'No inspections yet');
    assert.equal(await page.locator('#main .wv-grid tbody tr:visible').count(), 0);
    await page.close();
  });

  test('the line comes from the description of the table, and the noun from its record name (Feature #435)', async () => {
    let page = await open(described.id);
    assert.equal((await block(page)).line, 'One hull survey per boat, with the surveyor.');
    await page.close();
    page = await open(deals.id);
    assert.deepEqual(await block(page), { title: 'No deals yet', line: 'Each deal gets its own row and page.', buttons: ['New deal'] });
    await page.close();
  });

  test('its button adds a row as the header button does, and the block leaves (Feature #435)', async () => {
    const page = await open(filling.id);
    await page.click('#main > .empty-state .btn-primary');
    await page.waitForSelector('#main .wv-grid tbody tr.entity-row');
    assert.equal(await eventually(() => count(filling), 1), 1);
    assert.equal(await block(page), null);
    assert.equal(await page.locator('#main .add-entity-row').count(), 1, 'the add row is back');
    await page.close();
  });

  test('a phone shows the block with 44 px buttons, and the button opens the new record sheet (Feature #435)', async () => {
    const page = await phonePage(await phoneBrowser());
    await open(phoneFill.id, { page });
    assert.equal((await block(page)).title, 'No berths yet');
    const button = page.locator('#main > .empty-state .btn-primary');
    await styleOf(button, 'height', '44px');
    await button.tap();
    assert.equal(await page.textContent('#tray-title'), 'New berth');
    assert.equal(count(phoneFill), 0, 'nothing is written before a name');
    await page.fill('.new-row-name', 'North pier');
    await page.tap('.tray-actions button[type="submit"]');
    assert.equal(await eventually(() => count(phoneFill), 1), 1);
    await page.waitForFunction(() => !document.querySelector('#main > .empty-state'));
    await page.close();
  });

  test('a filter or a search that hides every record is not an empty table (Feature #435)', async () => {
    const page = await open(`${tasks.id}/view/${filtered.id}`);
    await page.waitForSelector('#main .view-filter-empty');
    assert.equal(await block(page), null);
    await page.click('#main .view-header .new-record-btn');
    await page.waitForSelector('#main .wv-grid tbody tr.entity-row');
    await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
    await page.fill('#main .table-search-input', 'gelcoat');
    await page.waitForSelector('#main .table-search-empty');
    assert.equal(await block(page), null);
    await page.close();
  });

  test('a search in a table with no records still says the table is empty (Feature #435)', async () => {
    const page = await open(inspections.id);
    const answered = page.waitForResponse((r) => /\/query$/.test(r.url()) && /gelcoat/.test(r.request().postData() ?? ''));
    await page.fill('#main .table-search-input', 'gelcoat');
    await answered;
    await page.waitForFunction(() => !document.querySelector('#main > .table-wrap')?.hasAttribute('aria-busy'));
    assert.equal((await block(page)).title, 'No inspections yet');
    assert.equal(await page.locator('#main .table-search-empty').count(), 0);
    await page.close();
  });

  test('moving the last record to the trash brings the block back (Feature #435)', async () => {
    const page = await open(last.id);
    assert.equal(await block(page), null);
    await page.locator('#main .wv-grid tbody .sel-box').first().check();
    await hold(page.locator('.sel-puck .sel-act.danger'));
    await page.waitForSelector('#main > .empty-state');
    assert.equal((await block(page)).title, 'No permits yet');
    await page.close();
  });

  for (const [who, trash, stale] of [
    ['this person', (page, id) => page.evaluate((e) => api('DELETE', `/entities/${e}`), id), []],
    ['somebody else', (_, id) => weave.deleteEntity(id), ['first']],
  ]) test(`the last record, trashed by ${who} while another table is open, does not come back on each visit (Feature #435)`, async () => {
    const table = weave.createTable({ space: 'Yard', name: `Slipway ${who}` });
    const hoist = weave.createEntity(table.id, { name: 'Old hoist' });
    const page = await open(table.id);
    const visit = async (id) => {
      await page.goto(`${base}/#/table/${id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector(id === table.id ? '#main > .empty-state' : '#main .wv-grid tbody tr.entity-row');
    };
    await visit(tasks.id);
    await trash(page, hoist.id);
    await page.evaluate(() => {
      new MutationObserver(() => { if (document.querySelector('#main .wv-grid')?.textContent.includes('Old hoist')) globalThis.sawTrashed = true; })
        .observe(document.body, { childList: true, subtree: true });
    });
    const seen = [];
    for (const name of ['first', 'second', 'third']) {
      await page.evaluate(() => { globalThis.sawTrashed = false; });
      await visit(table.id);
      if (await page.evaluate(() => globalThis.sawTrashed)) seen.push(name);
      await visit(tasks.id);
    }
    assert.deepEqual(seen.filter((name) => !stale.includes(name)), [], 'visits that painted the trashed record');
    await page.close();
  });

  test('the block waits for the answer from the server (Feature #435)', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route('**/query', async (route) => { await held; await route.continue(); });
    await page.context().addCookies([cookie(ada)]);
    await page.goto(`${base}/#/table/${slow.id}`);
    await page.waitForSelector('#main .new-record-btn');
    assert.equal(await block(page), null, 'nothing is claimed while the rows load');
    release();
    await page.waitForSelector('#main > .empty-state');
    await page.close();
  });

  test('a table that gained a record since the last visit never says it is empty (Feature #435)', async () => {
    const page = await open(slow.id);
    await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route(`**/tables/${slow.id}/query`, async (route) => { await held; await route.continue(); });
    weave.createEntity(slow.id, { name: 'March' });
    await page.goto(`${base}/#/table/${slow.id}`);
    await page.waitForFunction(() => document.querySelector('#main .view-title')?.value === 'Invoice' || /Invoice/.test(document.querySelector('#main .view-header')?.textContent ?? ''));
    assert.equal(await block(page), null);
    release();
    await page.waitForSelector('#main .wv-grid tbody tr.entity-row');
    assert.equal(await block(page), null);
    await page.close();
  });

  test('a person who may not add records sees the block with no button (Feature #435)', async () => {
    for (const account of [grace, lin]) {
      const page = await open(inspections.id, { account });
      assert.deepEqual(await block(page), { title: 'No inspections yet', line: 'Each inspection gets its own row and page.', buttons: [] }, account.name);
      await page.close();
    }
  });
}
