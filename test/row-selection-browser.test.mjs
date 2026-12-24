import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { sortBy } from './lib/view-pane.mjs';

let tasks, people, ids = [], ann;
const s = await launch('row selection', (weave) => {
  weave.createSpace({ name: 'Product' });
  people = weave.createTable({ space: 'Product', name: 'Person' });
  tasks = weave.createTable({ space: 'Product', name: 'Task' });
  weave.addField(tasks, { name: 'Estimate', type: 'number' });
  weave.addField(tasks, { name: 'Status', type: 'workflow', config: { states: [
    { name: 'Open', category: 'not-started', default: true }, { name: 'Done', category: 'done' }] } });
  weave.addRelation(tasks, { name: 'Owner', targetDb: people, cardinality: 'many-to-one', inverseName: 'Tasks' });
  ann = weave.createEntity(people, { name: 'Ann' });
  weave.createEntity(people, { name: 'Bob' });
  for (const [name, est] of [['Echo', 5], ['Delta', 4], ['Charlie', 3], ['Bravo', 2], ['Alpha', 1]]) {
    ids.push(weave.createEntity(tasks, { name, values: { Estimate: est } }).id);
  }
});
const signed = await launch('row selection, signed in', (weave) => {
  weave.createSpace({ name: 'Product' });
  const table = weave.createTable({ space: 'Product', name: 'Task' });
  weave.addField(table, { name: 'State', type: 'workflow', config: { states: [
    { name: 'Open', category: 'not-started', default: true }, { name: 'Done', category: 'done' }] } });
  weave.createEntity(table, { name: 'Only row' });
  return { table, editor: weave.createAccount({ name: 'writer', role: 'editor' }), observer: weave.createAccount({ name: 'reader', role: 'observer' }) };
});
if (signed) {
  test('a person who can read the table but not edit it gets no Set state button (Feature #411)', async () => {
    const { base, browser, weave, table } = signed;
    for (const [role, first] of [['editor', 'Set state'], ['observer', 'Set a field…'], ['visitor', 'Set a field…']]) {
      const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
      try {
        if (role !== 'visitor') await context.addCookies([{ name: `wv_session_${weave.state.meta.id}`, value: weave.createSession(signed[role].account.id).token, url: base }]);
        const page = await context.newPage();
        await page.goto(`${base}/#/table/${table.id}`, { waitUntil: 'networkidle' });
        await page.locator('.wv-grid tbody .sel-box').first().check();
        assert.equal(await page.locator('.sel-puck .sel-act').first().getAttribute('aria-label'), first, role);
      } finally { await context.close(); }
    }
  });
}
if (s) {
  const { base, browser } = s;

  async function grid() {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.wv-grid tbody tr.entity-row');
    return page;
  }

  const boxes = (page) => page.locator('.wv-grid tbody .sel-box');

  test('the checkbox sits left of the # link, in both the head and the row', async () => {
    const page = await grid();
    try {
      const geo = await page.evaluate(() => {
        const row = document.querySelector('.wv-grid tbody tr.entity-row');
        const head = document.querySelector('.wv-grid thead tr');
        const r = (n) => n.getBoundingClientRect();
        return {
          rowSel: r(row.querySelector('.sel-cell')).left,
          rowPid: r(row.querySelector('.pid-cell')).left,
          headSel: r(head.querySelector('.sel-head')).left,
          headPid: r(head.querySelector('.pid-head')).left,
          linkVisible: !!row.querySelector('.pid-cell .open-link')?.offsetParent,
        };
      });
      assert.ok(geo.rowSel < geo.rowPid, 'the row checkbox is left of #');
      assert.ok(geo.headSel < geo.headPid, 'the header checkbox is left of #');
      assert.ok(geo.linkVisible, 'the # link is still on the page');
    } finally { await page.close(); }
  });

  test('the whole number cell opens the record at every density, and the checkbox cell stays its own (Feature #411)', async () => {
    try {
      for (const density of ['compact', 'comfortable', 'spacious']) {
        s.weave.tableView(`${tasks.id}/Standard`, { density });
        const page = await grid();
        try {
          const at = await page.evaluate(() => {
            const row = document.querySelectorAll('.wv-grid tbody tr.entity-row')[1];
            const link = row.querySelector('a.open-link');
            const spots = (n) => {
              const b = n.getBoundingClientRect();
              return [[b.left + 1, b.top + 1], [b.right - 3, b.top + 1], [b.left + 1, b.bottom - 2], [b.right - 3, b.bottom - 2], [b.left + b.width / 2, b.top + b.height / 2]];
            };
            const hit = ([x, y]) => document.elementFromPoint(x, y) === link;
            const cell = spots(row.querySelector('td.pid-cell'));
            return { density: document.querySelector('.wv-grid').dataset.density, cell: cell.map(hit), box: spots(row.querySelector('td.sel-cell')).filter(hit).length, corner: cell[2] };
          });
          assert.equal(at.density, density);
          assert.deepEqual(at.cell, [true, true, true, true, true], `${density}: four corners and the middle are the link`);
          assert.equal(at.box, 0, `${density}: no part of the checkbox cell is`);
          await page.mouse.click(at.corner[0] + 1, at.corner[1] - 1);
          await page.waitForSelector('#dock:not([hidden]) .name-edit');
        } finally { await page.close(); }
      }
    } finally { s.weave.tableView(`${tasks.id}/Standard`, { density: null }); }
  });

  test('the column is invisible at rest and shows itself on hover', async () => {
    const page = await grid();
    try {
      const opacity = () => page.evaluate(() =>
        getComputedStyle(document.querySelector('.wv-grid tbody .sel-box')).opacity);
      assert.equal(await opacity(), '0', 'nothing is drawn until you aim at it');
      await page.locator('.wv-grid tbody tr.entity-row').first().hover();
      await page.waitForFunction(() =>
        getComputedStyle(document.querySelector('.wv-grid tbody .sel-box')).opacity === '1',
        null, { timeout: 2000 });
      assert.equal(await opacity(), '1', 'hovering the row reveals its box');
    } finally { await page.close(); }
  });

  test('once a row is chosen every box is visible, so the column can be worked', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(2).check();
      await page.mouse.move(5, 5);
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.wv-grid tbody .sel-box')]
          .every((b) => getComputedStyle(b).opacity === '1'),
        null, { timeout: 2000 }).catch(() => {});
      const all = await page.evaluate(() =>
        [...document.querySelectorAll('.wv-grid tbody .sel-box')]
          .every((b) => getComputedStyle(b).opacity === '1'));
      assert.ok(all, 'a live selection lights the whole column');
    } finally { await page.close(); }
  });

  test('checking a row opens no editor, and clicking a cell changes no selection', async () => {
    const page = await grid();
    try {
      await boxes(page).first().check();
      assert.equal(await page.locator('.wv-grid tbody td .cell-editing, .wv-grid input:focus:not(.sel-box)').count(), 0,
        'the checkbox is not a cell click');
      await page.locator('.wv-grid tbody tr.entity-row').nth(3).locator('td.name-cell').click();
      assert.equal(await page.locator('.wv-grid tbody .sel-box:checked').count(), 1,
        'editing a different row did not select it');
    } finally { await page.close(); }
  });

  test('the header box goes indeterminate on a partial selection and clears everything on a second click', async () => {
    const page = await grid();
    try {
      const head = page.locator('.wv-grid thead .sel-box');
      await boxes(page).nth(1).check();
      assert.ok(await head.evaluate((b) => b.indeterminate), 'some rows chosen reads as a dash');
      await head.click();
      assert.equal(await page.locator('.wv-grid tbody .sel-box:checked').count(), 5);
      assert.ok(await head.evaluate((b) => b.checked && !b.indeterminate));
      await head.click();
      assert.equal(await page.locator('.wv-grid tbody .sel-box:checked').count(), 0);
    } finally { await page.close(); }
  });

  test('shift-clicking a box takes the whole span between it and the last one', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(1).check();
      await boxes(page).nth(3).click({ modifiers: ['Shift'] });
      await page.waitForFunction(() =>
        document.querySelectorAll('.wv-grid tbody .sel-box:checked').length === 3, null, { timeout: 4000 }).catch(() => {});
      assert.equal(await page.locator('.wv-grid tbody .sel-box:checked').count(), 3,
        'rows 2 through 4 inclusive');
    } finally { await page.close(); }
  });

  test('shift-click after a redraw still spans from the last box, not just the one clicked (Issue #1703)', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(0).check();
      await page.evaluate(() => {
        document.querySelector('#main .wv-grid').dataset.beforeRedraw = '1';
        document.querySelector('#main .table-wrap').wvRefresh();
      });
      await page.waitForFunction(() => {
        const g = document.querySelector('#main .wv-grid');
        return g && !g.dataset.beforeRedraw && g.querySelectorAll('tbody .sel-box:checked').length === 1;
      });
      await boxes(page).nth(3).click({ modifiers: ['Shift'] });
      await page.waitForFunction(() =>
        document.querySelectorAll('.wv-grid tbody .sel-box:checked').length === 4, null, { timeout: 4000 }).catch(() => {});
      assert.equal(await page.locator('.wv-grid tbody .sel-box:checked').count(), 4,
        'rows 1 through 4 inclusive, with the anchor surviving the redraw');
    } finally { await page.close(); }
  });

  test('a sort re-orders the grid and the same rows stay chosen', async () => {
    const page = await grid();
    try {
      const chosen = () => page.evaluate(() =>
        [...document.querySelectorAll('.wv-grid tbody .sel-box:checked')]
          .map((b) => b.closest('tr').dataset.eid).sort());
      await boxes(page).nth(0).check();
      await boxes(page).nth(1).check();
      const before = await chosen();
      const first = await page.locator('.wv-grid thead .col-head').first().getAttribute('data-col');
      await sortBy(page, first);
      await page.waitForFunction((f) => document.querySelector('#main .table-sort-btn')?.getAttribute('aria-label')?.startsWith(`Sort: ${f},`), first);
      await page.waitForLoadState('networkidle');
      await sortBy(page, first, 'Z to A');
      await page.waitForFunction((f) => document.querySelector('#main .table-sort-btn')?.getAttribute('aria-label') === `Sort: ${f}, Z to A`, first);
      await page.waitForSelector('.wv-grid tbody .sel-box');
      assert.deepEqual(await chosen(), before, 'the same entity ids survive the sort');
    } finally { await page.close(); }
  });

  test('Escape clears the selection', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(0).check();
      await boxes(page).nth(2).check();
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.wv-grid tbody .sel-box:checked').count(), 0);
    } finally { await page.close(); }
  });

  test('Escape aimed at a dialog closes the dialog and leaves the selection alone', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(1).check();
      await page.click('.add-field-btn');
      await page.waitForSelector('#tray-back');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#tray-back'), null, { timeout: 2000 });
      assert.equal(await page.locator('.wv-grid tbody .sel-box:checked').count(), 1,
        'the tray took the Escape; the row stays chosen');
    } finally { await page.close(); }
  });

  test('there is no bar until a row is chosen, and none left once it is cleared', async () => {
    const page = await grid();
    try {
      assert.equal(await page.locator('.sel-puck').count(), 0, 'an idle grid carries no bar');
      await boxes(page).nth(0).check();
      await page.waitForSelector('.sel-puck');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.sel-puck'), null, { timeout: 2000 });
      assert.equal(await page.locator('.sel-puck').count(), 0);
    } finally { await page.close(); }
  });

  test('the count says what the bar holds, and follows the selection', async () => {
    const page = await grid();
    try {
      const says = (text) => page.waitForFunction((t) =>
        document.querySelector('.sel-count')?.textContent.trim() === t, text, { timeout: 4000 });
      await boxes(page).nth(0).check();
      await says('1 record');
      await boxes(page).nth(2).click({ modifiers: ['Shift'] });
      await says('3 records');
    } finally { await page.close(); }
  });

  test('the bar carries only built commands — no dead icons', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(0).check();
      const labels = await page.locator('.sel-puck .sel-act').evaluateAll(
        (bs) => bs.map((b) => b.getAttribute('aria-label')));
      assert.deepEqual(labels, ['Set status', 'Set a field…', 'Link to…', 'Duplicate', 'More', 'Move to trash'],
        'slice 3: the full designed set is built');
      assert.equal(await page.locator('.sel-puck .sel-sep').count(), 1);
      assert.equal(await page.locator('.sel-puck .sel-act.danger').count(), 1);
    } finally { await page.close(); }
  });

  test('the grid grows a floor while the bar is up, so it never covers the last row', async () => {
    const page = await grid();
    try {
      const lastRowBottom = () => page.evaluate(() => {
        const rows = [...document.querySelectorAll('.wv-grid tbody tr.entity-row')];
        return rows.at(-1).getBoundingClientRect().bottom;
      });
      await boxes(page).nth(0).check();
      await page.waitForSelector('.sel-puck');
      const gap = await page.evaluate((bottom) => {
        const puck = document.querySelector('.sel-puck').getBoundingClientRect();
        return puck.top - bottom;
      }, await lastRowBottom());
      assert.ok(gap > 0, `the bar clears the last row (overlap of ${-gap}px)`);
    } finally { await page.close(); }
  });

  test('Duplicate copies the chosen rows and leaves the selection empty', async () => {
    const page = await grid();
    try {
      const count = () => page.locator('.wv-grid tbody tr.entity-row').count();
      const before = await count();
      await boxes(page).nth(0).check();
      await page.locator('.sel-puck .sel-act[aria-label="Duplicate"]').click();
      await page.waitForFunction((n) =>
        document.querySelectorAll('.wv-grid tbody tr.entity-row').length === n + 1,
        before, { timeout: 4000 });
      assert.equal(await count(), before + 1);
      assert.equal(await page.locator('.sel-puck').count(), 0, 'the bar goes with the selection');
    } finally { await page.close(); }
  });

  const act = (page, label) => page.locator(`.sel-puck .sel-act[aria-label="${label}"]`);
  const holdRepaint = (page, ms = 600) => page.route('**/tables/*/query', async (route) => {
    await new Promise((r) => setTimeout(r, ms));
    await route.continue();
  });
  const pickRow = (page, text) => page.locator('.picker-pop .picker-row', { hasText: text }).first().click();

  test('Set a field… walks field → value and writes one state across the selection', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(0).check();
      await boxes(page).nth(1).check();
      await act(page, 'Set a field…').click();
      await page.waitForSelector('.picker-pop .picker-search:focus');
      const fields = await page.locator('.picker-pop .picker-row .picker-label').allTextContents();
      assert.deepEqual(fields, ['Name', 'Estimate', 'Status'], 'Owner is a relation: Link to…\'s, not here');
      await pickRow(page, 'Status');
      await page.waitForSelector('.picker-pop .picker-search:focus');
      await holdRepaint(page);
      await pickRow(page, 'Done');
      await page.waitForFunction(() => !document.querySelector('.sel-puck')
        && [...document.querySelectorAll('.wv-grid tbody tr.entity-row td[data-field="Status"] button')]
          .filter((b) => /Done/.test(b.textContent)).length === 2, null, { timeout: 8000 }).catch(() => {});
      const states = await page.locator('.wv-grid tbody tr.entity-row td[data-field="Status"] button').allTextContents();
      assert.equal(states.filter((t) => /Done/.test(t)).length, 2, 'both chosen rows are Done, the rest untouched');
      assert.equal(await page.locator('.sel-puck').count(), 0, 'the bar goes with the selection');
    } finally { await page.close(); }
  });

  const statusOf = (id) => s.weave.readEntity(id).fields.Status;
  const barLabels = (page) => page.locator('.sel-puck .sel-act').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')));

  test('Set status opens the state picker above the bar, writes every ticked row once, and one Undo puts them back (Feature #411)', async () => {
    const made = ['Golf', 'Hotel', 'India'].map((name) => s.weave.createEntity(tasks, { name }).id);
    const page = await grid();
    try {
      for (const id of made) await page.locator(`tr[data-eid="${id}"] .sel-box`).check();
      const named = page.locator('.sel-puck .sel-act').first();
      assert.equal((await named.textContent()).trim(), 'Set status', 'the first button says what it does');
      await page.locator('.sel-puck').evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
      await named.click();
      await page.waitForSelector('.picker-pop .picker-search:focus');
      await page.locator('.picker-pop').evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
      const at = await page.evaluate(() => ({
        pop: document.querySelector('.picker-pop').getBoundingClientRect().bottom,
        bar: document.querySelector('.sel-puck').getBoundingClientRect().top,
        groups: [...document.querySelectorAll('.picker-divider-label')].map((n) => n.textContent),
      }));
      assert.ok(at.pop <= at.bar, `the picker stands above the bar (${at.pop} over ${at.bar})`);
      assert.equal(at.groups.length, 2, 'it is the picker a state cell opens, with its category lines');
      await page.keyboard.type('do');
      await page.waitForFunction(() => document.querySelectorAll('.picker-pop .picker-row').length === 1);
      assert.equal(await page.evaluate(() => document.querySelector('.picker-pop').getBoundingClientRect().bottom), at.pop, 'a shorter list stays on the bar');
      const writes = [];
      page.on('request', (r) => { if (r.method() !== 'GET' && !r.url().endsWith('/query')) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
      await pickRow(page, 'Done');
      await page.waitForFunction(() => !document.querySelector('.sel-puck'));
      assert.deepEqual(made.map(statusOf), ['Done', 'Done', 'Done']);
      assert.deepEqual(writes, ['POST /api/bulk'], 'one write for three rows');
      const toast = page.locator('.wv-toast', { hasText: '3 records moved to Done' });
      await toast.locator('.wv-toast-action', { hasText: 'Undo' }).click();
      await page.waitForFunction((ids) => ids.every((id) => /Open/.test(document.querySelector(`tr[data-eid="${id}"] td[data-field="Status"]`)?.textContent ?? '')), made);
      assert.deepEqual(made.map(statusOf), ['Open', 'Open', 'Open'], 'one press puts all three back');
    } finally {
      await page.close();
      for (const id of made) s.weave.deleteEntity(id);
    }
  });

  test('Undo is offered only while it can bring every row back: up to the 200 steps weave keeps (Feature #411)', async () => {
    for (const [count, offered] of [[200, 1], [201, 0]]) {
      const page = await grid();
      try {
        await page.route('**/api/bulk', async (route) => {
          const res = await route.fetch();
          await route.fulfill({ json: { ...await res.json(), changed: Array.from({ length: count }, (_, i) => `row-${i}`) } });
        });
        await boxes(page).first().check();
        await act(page, 'Set status').click();
        await pickRow(page, 'Open');
        await page.locator('.wv-toast', { hasText: 'moved to Open' }).waitFor();
        assert.equal(await page.locator('.wv-toast-action', { hasText: 'Undo' }).count(), offered, `${count} changed rows`);
      } finally { await page.close(); }
    }
  });

  test('Undo pressed before the table has caught up is not painted over by the late refresh (Feature #411)', async () => {
    const id = s.weave.createEntity(tasks, { name: 'Kilo' }).id;
    const page = await grid();
    try {
      await page.locator(`tr[data-eid="${id}"] .sel-box`).check();
      await act(page, 'Set status').click();
      let reads = 0;
      await page.route('**/tables/*/query', async (route) => {
        if (reads++) return route.continue();
        const response = await route.fetch();
        await new Promise((r) => setTimeout(r, 1200));
        return route.fulfill({ response });
      });
      await pickRow(page, 'Done');
      await page.locator('.wv-toast-action', { hasText: 'Undo' }).click();
      await page.locator('.wv-toast', { hasText: 'Restored' }).waitFor({ timeout: 8000 });
      await page.waitForTimeout(1600);
      assert.equal(statusOf(id), 'Open');
      assert.match(await page.locator(`tr[data-eid="${id}"] td[data-field="Status"]`).textContent(), /Open/, 'the row reads what the server holds');
    } finally {
      await page.close();
      s.weave.deleteEntity(id);
    }
  });

  test('the open record shows the state its row was just set to, and follows both ways back (Feature #411)', async () => {
    const id = s.weave.createEntity(tasks, { name: 'Juliet' }).id;
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const reads = (state) => page.waitForFunction((t) => document.querySelector('#dock .fieldrow[data-field="Status"] .k-state')?.textContent.includes(t), state, { timeout: 8000 });
    const set = async () => {
      await page.locator(`tr[data-eid="${id}"] .sel-box`).check();
      await act(page, 'Set status').click();
      await pickRow(page, 'Done');
      await reads('Done');
    };
    try {
      await page.goto(`${base}/#/table/${tasks.id}?e=${id}`, { waitUntil: 'networkidle' });
      await reads('Open');
      await set();
      await page.locator('.wv-toast-action', { hasText: 'Undo' }).click();
      await reads('Open');
      await set();
      await page.keyboard.press('ControlOrMeta+z');
      await reads('Open');
      assert.equal(statusOf(id), 'Open');
    } finally {
      await page.close();
      s.weave.deleteEntity(id);
    }
  });

  test('a state field too long for the button is whole in its title, and the bar still fits a phone (Feature #411)', async () => {
    const name = 'Approval status of the quarterly vendor review';
    const long = s.weave.createTable({ space: 'Product', name: 'Vendor review' });
    s.weave.addField(long, { name, type: 'workflow', config: { states: [{ name: 'New', category: 'not-started', default: true }, { name: 'Over', category: 'done' }] } });
    s.weave.createEntity(long, { name: 'First' });
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    try {
      await page.goto(`${base}/#/table/${long.id}`, { waitUntil: 'networkidle' });
      await boxes(page).first().check();
      const named = page.locator('.sel-named');
      assert.equal(await named.getAttribute('title'), `Set approval status of the quarterly vendor review`);
      await page.setViewportSize({ width: 390, height: 844 });
      const at = await page.locator('.sel-puck').evaluate((n) => { const r = n.getBoundingClientRect(); return [r.left, r.right, r.height].map(Math.round); });
      assert.ok(at[0] >= 4 && at[1] <= 386 && at[2] <= 54, `clear of both edges, one line tall (${at})`);
      await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
    } finally {
      await page.close();
      s.weave.deleteTable(long.id);
    }
  });

  test('a table with no state field has no such button, and with two the first one shown names it (Feature #411)', async () => {
    const states = { config: { states: [{ name: 'New', category: 'not-started', default: true }, { name: 'Over', category: 'done' }] } };
    const two = s.weave.createTable({ space: 'Product', name: 'Build' });
    s.weave.addField(two, { name: 'Stage', type: 'workflow', ...states });
    s.weave.addField(two, { name: 'QA State', type: 'workflow', ...states });
    s.weave.createEntity(two, { name: 'First' });
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    const first = async (id) => {
      await page.goto(`${base}/#/table/${id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.wv-grid tbody tr.entity-row');
      await boxes(page).first().check();
      await page.waitForSelector('.sel-puck');
      return (await barLabels(page))[0];
    };
    try {
      assert.equal(await first(people.id), 'Set a field…', 'people have no state');
      s.weave.tableView(`${two.id}/Standard`, { fields: ['Name', 'QA State', 'Stage'] });
      assert.equal(await first(two.id), 'Set QA State', 'the view shows QA State first');
      s.weave.tableView(`${two.id}/Standard`, { fields: ['Name'] });
      await page.reload({ waitUntil: 'networkidle' });
      assert.equal(await first(two.id), 'Set stage', 'a view that shows neither falls back to the table');
    } finally {
      await page.close();
      s.weave.deleteTable(two.id);
    }
  });

  test('the bar keeps to one row on a phone, Set status included (Feature #411)', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(0).check();
      await boxes(page).nth(1).check();
      for (const width of [390, 360]) {
        await page.setViewportSize({ width, height: 844 });
        const at = await page.locator('.sel-puck').evaluate((n) => {
          const kids = [...n.querySelectorAll('.sel-count, .sel-act')].map((k) => k.getBoundingClientRect());
          const b = n.getBoundingClientRect();
          return { left: b.left, right: b.right, height: b.height, rows: new Set(kids.map((k) => Math.round(k.top + k.height / 2))).size, last: kids.at(-1).right, first: kids[0].left };
        });
        assert.ok(at.left >= 0 && at.right <= width, `${width}px: the bar is inside the window (${at.left} to ${at.right})`);
        assert.ok(at.first >= at.left && at.last <= at.right, `${width}px: every button is inside the bar (${at.last} of ${at.right})`);
        assert.equal(at.rows, 1, `${width}px: on one line`);
        assert.ok(at.height <= 54, `${width}px: one line tall (${at.height})`);
      }
    } finally { await page.close(); }
  });

  test('Set a field… on a number takes a typed value and applies it on Return', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(2).check();
      await act(page, 'Set a field…').click();
      await pickRow(page, 'Estimate');
      const input = page.locator('.value-pop input');
      await input.waitFor();
      assert.ok(await input.evaluate((n) => n === document.activeElement), 'the cursor is already in the box');
      await input.fill('42');
      await holdRepaint(page);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => !document.querySelector('.sel-puck'), null, { timeout: 4000 });
      await page.waitForFunction(() => [...document.querySelectorAll(
        '.wv-grid tbody tr.entity-row td[data-field="Estimate"] input')]
        .filter((n) => n.value === '42').length === 1, null, { timeout: 8000 }).catch(() => {});
      const cells = await page.locator('.wv-grid tbody tr.entity-row td[data-field="Estimate"] input').evaluateAll((ns) => ns.map((n) => n.value));
      assert.equal(cells.filter((t) => t === '42').length, 1, `the one chosen row reads 42: ${cells}`);
    } finally { await page.close(); }
  });

  test('Link to… walks relation → target and connects every chosen row', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(3).check();
      await boxes(page).nth(4).check();
      await act(page, 'Link to…').click();
      await page.waitForSelector('.picker-pop .picker-search:focus');
      await pickRow(page, 'Owner');
      await page.waitForSelector('#cmdk-input:focus');
      await page.keyboard.type('an');
      await page.waitForFunction(() => document.querySelector('#cmdk-results')?.dataset.query === 'an');
      assert.deepEqual(await page.$$eval('#cmdk-results .result .cmdk-name', (ns) => ns.map((n) => n.textContent)), ['Ann'],
        'the target search is scoped to Person rows');
      await page.locator('#cmdk-results .result', { hasText: 'Ann' }).click();
      await page.waitForSelector('#cmdk-back', { state: 'detached' });
      await page.waitForFunction(() => !document.querySelector('.sel-puck')
        && [...document.querySelectorAll('.wv-grid tbody tr.entity-row td[data-field="Owner"]')]
          .filter((td) => /Ann/.test(td.textContent)).length === 2, null, { timeout: 8000 }).catch(() => {});
      const owners = await page.locator('.wv-grid tbody tr.entity-row td[data-field="Owner"]').allTextContents();
      assert.equal(owners.filter((t) => /Ann/.test(t)).length, 2, `both chosen rows own Ann: ${owners}`);
    } finally { await page.close(); }
  });

  test('Escape closes a puck picker and leaves the selection alone', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(0).check();
      await act(page, 'Set a field…').click();
      await page.waitForSelector('.picker-pop .picker-search:focus');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.picker-pop'), null, { timeout: 2000 });
      assert.equal(await page.locator('.wv-grid tbody .sel-box:checked').count(), 1, 'the picker took the Escape');
      await act(page, 'Set a field…').click();
      await pickRow(page, 'Estimate');
      await page.locator('.value-pop input').waitFor();
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.value-pop'), null, { timeout: 2000 });
      assert.equal(await page.locator('.wv-grid tbody .sel-box:checked').count(), 1, 'so did the value box');
    } finally { await page.close(); }
  });

  test('⋯ opens the overflow: Move to table…, Roll up…, Copy links', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(0).check();
      await act(page, 'More').click();
      await page.waitForSelector('.picker-pop .picker-search:focus');
      const rows = (await page.locator('.picker-pop .picker-row .picker-label').allTextContents()).map((t) => t.trim());
      assert.deepEqual(rows, ['Move to table…', 'Roll up into a new record…', 'Copy links']);
    } finally { await page.close(); }
  });

  test('Copy links puts one permalink per chosen row on the clipboard', async () => {
    const page = await grid();
    try {
      await page.evaluate(() => {
        window.__copied = null;
        navigator.clipboard.writeText = async (t) => { window.__copied = t; };
      });
      await boxes(page).nth(0).check();
      await boxes(page).nth(1).check();
      await act(page, 'More').click();
      await pickRow(page, 'Copy links');
      await page.waitForFunction(() => window.__copied != null, null, { timeout: 4000 });
      const lines = (await page.evaluate(() => window.__copied)).split('\n');
      assert.equal(lines.length, 2);
      assert.ok(lines.every((l) => /^http:\/\/127\.0\.0\.1:\d+\/e\/[0-9a-f-]{36}$/.test(l)), `permalinks: ${lines.join(' ')}`);
      assert.equal(await page.locator('.sel-puck').count(), 1, 'copying does not spend the selection');
    } finally { await page.close(); }
  });

  test('Roll up… creates one parent in the relation\'s table and links the selection to it, in the tray (Issue #1472)', async () => {
    const page = await grid();
    try {
      await boxes(page).nth(0).check();
      await boxes(page).nth(1).check();
      await act(page, 'More').click();
      await pickRow(page, 'Roll up');
      await page.waitForSelector('.picker-pop .picker-search:focus');
      await pickRow(page, 'Owner');
      const input = page.locator('#tray input[name="name"]');
      await input.waitFor();
      assert.equal(await page.locator('.value-pop').count(), 0, 'the new parent is named in the tray, never in a popover');
      assert.equal(await page.locator('#modal-back').count(), 0, 'and never in a centered modal');
      assert.match(await page.textContent('#tray-title'), /^New /, 'the tray names the row it will create');
      assert.equal((await page.textContent('#tray .tray-actions button[type="submit"]')).trim(), 'Create & link');
      assert.equal(await page.locator('.wv-grid tbody tr.entity-row td[data-field="Owner"]').evaluateAll((tds) => tds.filter((td) => /Carol/.test(td.textContent)).length), 0,
        'nothing is written until Create & link');
      await input.fill('Carol');
      await holdRepaint(page);
      await page.click('#tray .tray-actions button[type="submit"]');
      await page.waitForFunction(() => !document.querySelector('.sel-puck')
        && [...document.querySelectorAll('.wv-grid tbody tr.entity-row td[data-field="Owner"]')]
          .filter((td) => /Carol/.test(td.textContent)).length === 2, null, { timeout: 8000 }).catch(() => {});
      const owners = await page.locator('.wv-grid tbody tr.entity-row td[data-field="Owner"]').allTextContents();
      assert.equal(owners.filter((t) => /Carol/.test(t)).length, 2, `both chosen rows own Carol: ${owners}`);
    } finally { await page.close(); }
  });

  test('Move to table… re-homes the rows and they leave this grid', async () => {
    const page = await grid();
    try {
      const count = () => page.locator('.wv-grid tbody tr.entity-row').count();
      const before = await count();
      await boxes(page).nth(0).check();
      await act(page, 'More').click();
      await pickRow(page, 'Move to table');
      await page.waitForSelector('.picker-pop .picker-search:focus');
      const tables = await page.locator('.picker-pop .picker-row .picker-label').allTextContents();
      assert.ok(tables.includes('Person') && !tables.includes('Task'), `other tables only: ${tables}`);
      await pickRow(page, 'Person');
      await page.waitForFunction((n) =>
        document.querySelectorAll('.wv-grid tbody tr.entity-row').length === n - 1, before, { timeout: 4000 });
      assert.equal(await count(), before - 1);
    } finally { await page.close(); }
  });

  test('the bar sits at the bottom centre of the viewport even when the table runs off it', async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 200 } });
    try {
      await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => document.querySelectorAll('.wv-grid tbody tr.entity-row').length === 5);
      await boxes(page).nth(0).check();
      await page.waitForSelector('.sel-puck');
      await page.locator('.sel-puck').evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
      const geo = await page.evaluate(() => {
        const p = document.querySelector('.sel-puck').getBoundingClientRect();
        const last = [...document.querySelectorAll('.wv-grid tbody tr.entity-row')].at(-1).getBoundingClientRect();
        return { bottom: p.bottom, cx: (p.left + p.right) / 2, w: innerWidth, h: innerHeight, lastBottom: last.bottom };
      });
      assert.ok(geo.lastBottom > geo.h, 'the table runs past the viewport');
      assert.ok(geo.h - geo.bottom >= 8 && geo.h - geo.bottom <= 24, `the bar hugs the viewport bottom (${geo.h - geo.bottom}px)`);
      assert.ok(Math.abs(geo.cx - geo.w / 2) < 2, `the bar is centred on the viewport (${geo.cx} vs ${geo.w / 2})`);
    } finally { await page.close(); }
  });

  test('the "+ New" line carries no checkbox', async () => {
    const page = await grid();
    try {
      assert.equal(await page.locator('.wv-grid tbody tr.add-entity-row .sel-box').count(), 0);
      const spans = await page.evaluate(() => {
        const add = document.querySelector('.wv-grid tbody tr.add-entity-row td');
        return { colspan: Number(add.getAttribute('colspan')),
                 heads: document.querySelectorAll('.wv-grid thead th').length };
      });
      assert.equal(spans.colspan, spans.heads, 'the add row spans every column');
    } finally { await page.close(); }
  });
}
