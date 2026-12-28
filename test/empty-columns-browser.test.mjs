import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually, phoneBrowser, phonePage } from './lib/browser.mjs';
import { openPane } from './lib/view-pane.mjs';

const s = await launch('empty columns fold in the default view', (w) => {
  w.createSpace({ name: 'Backlog' });
  const people = w.createTable({ space: 'Backlog', name: 'Person' });
  const states = [{ name: 'Open', category: 'not-started' }, { name: 'Done', category: 'done' }];
  const seed = (name, rows, make = () => ({})) => {
    const t = w.createTable({ space: 'Backlog', name });
    w.addField(t, { name: 'Room', type: 'text' });
    w.addField(t, { name: 'State', type: 'workflow', config: { states } });
    w.addField(t, { name: 'Flag', type: 'checkbox' });
    w.addField(t, { name: 'Live', type: 'toggle', config: { on: 'Live', off: 'Paused' } });
    w.addField(t, { name: 'Due', type: 'date' });
    w.addField(t, { name: 'Phone', type: 'text' });
    w.addField(t, { name: 'Size', type: 'number' });
    w.addRelation(t, { name: 'Owner', targetDb: people, cardinality: 'many-to-one', inverseName: `${name}s` });
    const made = Array.from({ length: rows }, (_, i) => w.createEntity(t, { name: `${name} ${i + 1}`, values: { Size: i, ...make(i) } }));
    return { id: t.id, rows: made.map((r) => r.id) };
  };
  const paged = seed('Task', 230, (i) => (i === 229 ? { Due: '2026-12-23' } : {}));
  w.addField(paged.id, { name: 'Spare', type: 'text' });
  w.tableView('Task/Standard', { hide: ['Spare'] });
  w.tableView('Task/Plain', { from: 'Standard' });
  const short = seed('Chore', 9);
  const board = seed('Card', 12);
  w.tableView('Card/Standard', { layout: 'board', group: 'State' });
  const held = seed('Plan', 12);
  w.addField(held.id, { name: 'Kind', type: 'select', config: { options: ['A', 'B'] } });
  w.addField(held.id, { name: 'Cost', type: 'number' });
  w.addField(held.id, { name: 'Notes', type: 'text' });
  w.addField(held.id, { name: 'Extra', type: 'text' });
  const spaces = w.listTables().find((t) => t.system === 'spaces');
  w.addField(spaces.id, { name: 'Plan · Cost · sum', type: 'rollup', config: { via: held.id, aggregate: 'sum', targetField: 'Cost' } });
  w.tableView('Plan/Standard', { sort: [{ field: 'Phone', dir: 'asc' }], group: 'Kind', rollups: true });
  const edit = seed('Job', 12, () => ({ Due: '2026-12-23' }));
  const order = seed('Trip', 12, () => ({ Due: '2026-12-23' }));
  const back = seed('Visit', 12, () => ({ Due: '2026-12-23' }));
  const tour = seed('Tour', 12, () => ({ Due: '2026-12-23' }));
  const walk = seed('Walk', 12, () => ({ Due: '2026-12-23' }));
  const linked = seed('Stay', 3);
  const rooms = w.createTable({ space: 'Backlog', name: 'Lodge' });
  w.addRelation(rooms, { name: 'Stays', targetDb: linked.id, cardinality: 'many-to-many', inverseName: 'Lodges' });
  return { paged, short, board, held, edit, order, back, tour, walk, linked };
});

if (s) {
  const { base, browser, weave } = s;
  const GRID = '#main > .table-wrap .wv-grid';
  const open = async (t, { view = null, hash = '', width = 1440 } = {}) => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.wrote = [];
    page.on('request', (r) => { if (r.method() === 'PATCH') page.wrote.push(new URL(r.url()).pathname); });
    await page.addInitScript(() => {
      window.drawnHeads = [];
      new MutationObserver(() => {
        const cols = [...document.querySelectorAll('#main > .table-wrap .wv-grid > thead > tr:first-child > th.col-head')].map((th) => th.dataset.col).join('|');
        if (cols && cols !== window.drawnHeads.at(-1)) window.drawnHeads.push(cols);
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto(`${base}/#/table/${t.id}${view ? `/view/${view}` : ''}${hash}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(`${GRID} tbody tr.entity-row`);
    return page;
  };
  const heads = (page) => page.evaluate((grid) => [...document.querySelectorAll(`${grid} > thead > tr:first-child > th`)].slice(2).map((th) => th.dataset.col ?? th.textContent.trim()), GRID);
  const FOLD = `${GRID} th.empty-head button`;
  const SYS = ['Created At', 'Modified At', 'Created By', 'Modified By'];
  const noSystem = (cols) => cols.filter((c) => !SYS.includes(c));

  test('the default view folds the columns that hold nothing behind one header before the plus, right at the first paint, and counts every page (Feature #413)', async () => {
    const page = await open(s.paged);
    try {
      assert.deepEqual(noSystem(await heads(page)), ['Name', 'State', 'Flag', 'Live', 'Due', 'Size', '4 empty', ''],
        'Due is held only by record 230, on the second page, and stays; a state, a checkbox and a switch never fold');
      assert.equal((await page.evaluate(() => window.drawnHeads)).length, 1, 'no column is drawn and then taken away');
      const cells = await page.evaluate((grid) => {
        const row = document.querySelector(`${grid} tbody tr.entity-row`);
        const fold = document.querySelector(`${grid} th.empty-head`).getBoundingClientRect();
        const plus = document.querySelector(`${grid} th.add-field-head`).getBoundingClientRect();
        const last = [...row.children].filter((td) => td.getClientRects().length).at(-1).getBoundingClientRect();
        return { foldRight: Math.round(fold.right), plusLeft: Math.round(plus.left), lineRight: Math.round(last.right) };
      }, GRID);
      assert.equal(cells.foldRight, cells.plusLeft, 'the header sits right before the plus');
      assert.equal(cells.lineRight, cells.foldRight, 'and the row lines run under it');
      const button = page.locator(FOLD);
      assert.equal(await button.getAttribute('aria-expanded'), 'false');
      assert.match(await button.getAttribute('aria-label'), /^4 empty columns: .*Room.*Phone.*Owner/);
    } finally { await page.close(); }
  });

  test('pressing the header brings the columns back in place, the choice stays in this browser, and nothing is written to the view (Feature #413)', async () => {
    const page = await open(s.paged);
    try {
      const before = JSON.stringify(weave.tableView('Task').views);
      await page.locator(FOLD).focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector(`${FOLD}[aria-expanded="true"]`);
      assert.deepEqual(noSystem(await heads(page)).filter((c) => c !== 'Description'), ['Name', 'Room', 'State', 'Flag', 'Live', 'Due', 'Phone', 'Size', 'Owner', 'Hide 4 empty', '']);
      assert.equal(await page.evaluate(() => document.activeElement?.closest('th')?.className), 'empty-head', 'focus stays on the button');
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector(FOLD);
      assert.equal(await page.locator(FOLD).textContent(), 'Hide 4 empty', 'the choice outlives a reload');
      await page.locator(FOLD).click();
      await page.waitForSelector(`${FOLD}[aria-expanded="false"]`);
      assert.ok(!(await heads(page)).includes('Room'));
      assert.deepEqual(page.wrote, []);
      assert.equal(JSON.stringify(weave.tableView('Task').views), before);
    } finally { await page.close(); }
  });

  test('another view, a short table, a board and a phone keep every column (Feature #413)', async () => {
    const plain = weave.tableView('Task/Plain').id;
    for (const [what, t, view] of [['a second view', s.paged, plain], ['a table of nine records', s.short, null]]) {
      const page = await open(t, { view });
      try {
        assert.equal(await page.locator(FOLD).count(), 0, what);
        assert.ok((await heads(page)).includes('Room'), what);
      } finally { await page.close(); }
    }
    const asks = (page) => {
      const asked = [];
      page.on('request', (r) => { if (r.url().endsWith('/query')) asked.push(JSON.parse(r.postData()).emptyFields); });
      return asked;
    };
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const asked = asks(page);
      await page.goto(`${base}/#/table/${s.board.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#main .board-wrap');
      assert.ok(asked.length && asked.every((names) => names === undefined), 'a board never asks which fields are empty');
      const drawn = await page.locator('#main .board-wrap').innerText();
      assert.ok(!/\d empty/.test(drawn), 'and says nothing about them');
    } finally { await page.close(); }
    const phones = await phoneBrowser();
    if (!phones) return;
    const phone = await phonePage(phones);
    try {
      const asked = asks(phone);
      await phone.goto(`${base}/#/table/${s.paged.id}`, { waitUntil: 'networkidle' });
      await phone.waitForSelector(`${GRID} tbody tr.entity-row`);
      assert.equal(await phone.locator('.empty-head, .empty-cell').count(), 0, 'the phone list draws no fold');
      assert.ok(asked.every((names) => names === undefined), 'and asks for none');
    } finally { await phone.close(); }
  });

  test('a sorted or grouped field and a field with a footer total never fold (Feature #413)', async () => {
    const page = await open(s.held);
    try {
      const got = await heads(page);
      for (const name of ['Phone', 'Kind', 'Cost']) assert.ok(got.includes(name), `${name} stays`);
      for (const name of ['Room', 'Notes', 'Extra']) assert.ok(!got.includes(name), `${name} folds`);
    } finally { await page.close(); }
  });

  test('a field added or switched on in this browser stays out of the fold, across a reload too (Feature #413)', async () => {
    const page = await open(s.paged);
    try {
      await openPane(page, 'fields');
      await page.locator('#view-pane .table-field-row[data-field="Spare"] input').click();
      await page.waitForSelector(`${GRID} th.col-head[data-col="Spare"]`);
      assert.equal(await page.locator(FOLD).textContent(), '4 empty');
      await page.locator(`${GRID} .add-field-btn`).click();
      await page.fill('#tray input[name="name"]', 'Fresh');
      await page.locator('#tray button', { hasText: 'Create' }).click();
      await page.waitForSelector(`${GRID} th.col-head[data-col="Fresh"]`);
      assert.equal(await page.locator(FOLD).textContent(), '4 empty');
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector(FOLD);
      const got = await heads(page);
      assert.ok(got.includes('Spare') && got.includes('Fresh'), got.join(', '));
    } finally {
      await page.close();
      weave.deleteField(s.paged.id, 'Fresh', { hard: true });
      weave.tableView('Task/Standard', { hide: ['Spare'] });
    }
  });

  test('a value written in the record panel brings its column back, and clearing it does not take the column away (Feature #413)', async () => {
    const page = await open(s.edit, { hash: `?e=${s.edit.rows[0]}` });
    try {
      await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
      assert.equal(await page.locator(FOLD).textContent(), '4 empty');
      const room = page.locator('#dock .fieldrow[data-field="Room"] input');
      if (!await room.isVisible()) await page.locator('#dock .fieldrow-fold').click();
      await room.fill('Attic');
      await room.press('Enter');
      await page.waitForSelector(`${GRID} th.col-head[data-col="Room"]`);
      assert.equal(await page.locator(FOLD).textContent(), '3 empty');
      await room.fill('');
      await room.press('Enter');
      assert.equal(await eventually(async () => weave.readEntity(s.edit.rows[0]).fields.Room ?? '', ''), '');
      await page.evaluate(() => refreshView());
      await page.waitForLoadState('networkidle');
      assert.ok((await heads(page)).includes('Room'), 'the column holds its place for the rest of the visit');
    } finally { await page.close(); }
  });

  test('a search in the box changes the records and never the fold, and a view that opens with a saved search folds the same columns (Feature #413)', async () => {
    const page = await open(s.paged);
    const full = await heads(page);
    try {
      assert.ok(full.includes('4 empty'));
      await page.fill('#main .table-search-input', 'Task 17');
      await page.waitForFunction((grid) => document.querySelectorAll(`${grid} tbody tr.entity-row`).length < 30, GRID);
      await page.waitForLoadState('networkidle');
      assert.deepEqual(await heads(page), full, 'eleven hits');
      await page.fill('#main .table-search-input', 'Task 177');
      await page.waitForFunction((grid) => document.querySelectorAll(`${grid} tbody tr.entity-row`).length === 1, GRID);
      await page.waitForLoadState('networkidle');
      assert.deepEqual(await heads(page), full, 'one hit');
      assert.equal(await eventually(() => weave.tableView('Task/Standard').search, 'Task 177'), 'Task 177', 'the box saves its text in the view');
      const cold = await open(s.paged);
      try {
        assert.deepEqual(await heads(cold), full, 'opened cold with that search saved');
        assert.equal((await cold.evaluate(() => window.drawnHeads)).length, 1, 'right at the first paint');
      } finally { await cold.close(); }
      await page.fill('#main .table-search-input', '');
      await page.waitForFunction((grid) => document.querySelectorAll(`${grid} tbody tr.entity-row`).length > 30, GRID);
      await page.waitForLoadState('networkidle');
      assert.deepEqual(await heads(page), full, 'and after the search is cleared');
    } finally {
      await page.close();
      weave.tableView('Task/Standard', { search: '' });
    }
  });

  test('a column filled while a search is on is back when the table opens again with that search (Feature #413)', async () => {
    const page = await open(s.walk);
    const away = async () => {
      await page.evaluate(() => { location.hash = '#/'; });
      await page.waitForSelector(GRID, { state: 'detached' });
      await page.evaluate((id) => { location.hash = `#/table/${id}`; }, s.walk.id);
      await page.waitForSelector(`${GRID} tbody tr.entity-row`);
      await page.waitForLoadState('networkidle');
    };
    const write = (name) => page.evaluate(([id, field]) => api('PATCH', `/entities/${id}`, { values: { [field]: 'Attic' } }), [s.walk.rows[4], name]);
    try {
      assert.equal(await page.locator(FOLD).textContent(), '4 empty');
      await page.fill('#main .table-search-input', 'Walk 12');
      await page.waitForFunction((grid) => document.querySelectorAll(`${grid} tbody tr.entity-row`).length === 1, GRID);
      assert.equal(await eventually(() => weave.tableView('Walk/Standard').search, 'Walk 12'), 'Walk 12');
      await write('Room');
      await away();
      assert.ok((await heads(page)).includes('Room'), (await heads(page)).join(', '));
      await write('Phone');
      await away();
      assert.ok((await heads(page)).includes('Phone'), (await heads(page)).join(', '));
    } finally {
      await page.close();
      weave.tableView('Walk/Standard', { search: '' });
    }
  });

  test('two tabs: a press does what the button in front of you says, and a column added in one stays out of the fold in the other (Feature #413)', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const tab = async () => { const p = await ctx.newPage(); await p.goto(`${base}/#/table/${s.paged.id}`, { waitUntil: 'networkidle' }); await p.waitForSelector(FOLD); return p; };
    try {
      const one = await tab(), two = await tab();
      await one.locator(FOLD).click();
      await one.waitForSelector(`${FOLD}[aria-expanded="true"]`);
      assert.equal(await two.locator(FOLD).textContent(), '4 empty');
      await two.locator(FOLD).click();
      await two.waitForSelector(`${FOLD}[aria-expanded="true"]`);
      await two.locator(FOLD).click();
      await two.waitForSelector(`${FOLD}[aria-expanded="false"]`);
      await openPane(one, 'fields');
      await one.locator('#view-pane .table-field-row[data-field="Spare"] input').click();
      await one.waitForSelector(`${GRID} th.col-head[data-col="Spare"]`);
      await two.reload({ waitUntil: 'networkidle' });
      await two.waitForSelector(FOLD);
      assert.ok((await heads(two)).includes('Spare'));
    } finally {
      await ctx.close();
      weave.tableView('Task/Standard', { hide: ['Spare'] });
    }
  });

  test('coming back from a record page where an empty field was just filled, the first paint already holds its column (Feature #413)', async () => {
    const page = await open(s.back);
    try {
      assert.equal(await page.locator(FOLD).textContent(), '4 empty');
      await page.evaluate((id) => { location.hash = `#/entity/${id}`; }, s.back.rows[0]);
      await page.waitForSelector('#main textarea.name-edit');
      const room = page.locator('#main .fieldrow[data-field="Room"] input');
      if (!await room.isVisible()) await page.locator('#main .fieldrow-fold').click();
      await room.fill('Attic');
      await room.press('Enter');
      assert.equal(await eventually(() => weave.readEntity(s.back.rows[0]).fields.Room, 'Attic'), 'Attic');
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => { window.drawnHeads = []; });
      await page.evaluate((id) => { location.hash = `#/table/${id}`; }, s.back.id);
      await page.waitForSelector(`${GRID} th.col-head[data-col="Room"]`);
      await page.waitForLoadState('networkidle');
      const drawn = await page.evaluate(() => window.drawnHeads);
      assert.equal(drawn.length, 1, drawn.join(' then '));
      assert.equal(await page.locator(FOLD).textContent(), '3 empty');
    } finally { await page.close(); }
  });

  test('a move past a frozen block that ends in folded columns leaves the view\'s freeze as it was (Feature #413)', async () => {
    weave.tableView('Tour/Standard', { fields: ['Name', 'Room', 'Phone', 'Size', 'Due', 'State'], frozen: 3 });
    const page = await open(s.tour);
    try {
      assert.deepEqual(noSystem(await heads(page)), ['Name', 'Size', 'Due', 'State', '2 empty', '']);
      await page.locator(`${GRID} th.col-head[data-col="Size"]`).focus();
      await page.keyboard.press('Alt+Shift+ArrowRight');
      const want = ['Name', 'Room', 'Phone', 'Due', 'Size', 'State'];
      assert.deepEqual(await eventually(() => weave.tableView('Tour/Standard').fields, want), want);
      assert.equal(weave.tableView('Tour/Standard').frozen, 3);
    } finally { await page.close(); }
  });

  test('moving and freezing with columns folded keeps the folded ones in their places in the view (Feature #413)', async () => {
    const page = await open(s.order, { width: 2200 });
    const press = async (col, key) => { await page.locator(`${GRID} th.col-head[data-col="${col}"]`).focus(); await page.keyboard.press(key); };
    const view = () => weave.tableView('Trip/Standard');
    try {
      const start = view().fields;
      await press('Size', 'Alt+Shift+ArrowLeft');
      const want = start.filter((n) => n !== 'Size');
      want.splice(want.indexOf('Live') + 1, 0, 'Size');
      assert.deepEqual(await eventually(() => view().fields, want), want, 'Size lands before Due and Room, Phone and Owner stay put');
      await press('Name', 'Alt+Shift+ArrowLeft');
      assert.equal(await eventually(() => view().frozen, 1), 1);
      const second = (await heads(page))[1];
      await press(second, 'Alt+Shift+ArrowLeft');
      const upTo = view().fields.indexOf(second) + 1;
      assert.equal(await eventually(() => view().frozen, upTo), upTo, 'the view freezes through the folded columns before it');
      const stuck = () => page.evaluate((grid) => [...document.querySelector(`${grid} tbody tr.entity-row`).children].filter((td) => td.dataset.field && getComputedStyle(td).position === 'sticky').map((td) => td.dataset.field), GRID);
      assert.deepEqual(await eventually(stuck, ['Name', second]), ['Name', second], 'two columns are frozen on screen');
      await page.locator(FOLD).click();
      await page.waitForSelector(`${FOLD}[aria-expanded="true"]`);
      assert.deepEqual(noSystem(await heads(page)).slice(0, -2), noSystem(want), 'the columns come back in the moved order');
      assert.equal((await stuck()).length, upTo);
    } finally { await page.close(); }
  });

  test('a new link waits in the Fields list, switched off, with a chip that goes for good once it is shown (Feature #413)', async () => {
    const page = await open(s.linked);
    try {
      assert.ok(!(await heads(page)).includes('Lodges'));
      await openPane(page, 'fields');
      const row = page.locator('#view-pane .table-field-row[data-field="Lodges"]');
      assert.equal(await row.locator('input').isChecked(), false);
      assert.equal(await row.locator('.new-link').textContent(), 'New link');
      assert.equal(await page.locator('#view-pane .new-link').count(), 1);
      assert.equal(await page.locator('#view-pane .vp-acc[data-section="fields"].changed').count(), 0, 'nobody changed this view, so its Fields header stays plain');
      await row.locator('input').click();
      await page.waitForSelector(`${GRID} th.col-head[data-col="Lodges"]`);
      assert.equal(await eventually(() => row.locator('.new-link').count(), 0), 0);
      await row.locator('input').click();
      await page.waitForSelector(`${GRID} th.col-head[data-col="Lodges"]`, { state: 'detached' });
      await page.waitForLoadState('networkidle');
      assert.equal(await row.locator('.new-link').count(), 0);
    } finally { await page.close(); }
  });
}
