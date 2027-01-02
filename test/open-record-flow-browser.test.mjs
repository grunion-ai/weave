import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually, styleOf, phoneBrowser, phonePage } from './lib/browser.mjs';
import { hold } from './lib/hold.mjs';

const STATES = [
  { name: 'Open', category: 'not-started', default: true },
  { name: 'In Progress', category: 'in-progress' },
  { name: 'Review', category: 'in-progress' },
  { name: 'Done', category: 'done' },
];

const s = await launch('open record flow', (weave) => { weave.createSpace({ name: 'Work' }); });

if (s) {
  const { base, browser, weave } = s;
  const OPEN = { State: ['Open', 'In Progress'] };
  let built = 0;
  const make = (count, { state = () => 'Open', view = {} } = {}) => {
    const table = weave.createTable({ space: 'Work', name: `Queue ${++built}` });
    weave.updateTable(table.id, { noun: 'task' });
    weave.addField(table, { name: 'State', type: 'workflow', config: { states: STATES, nextStateButton: true } });
    weave.addField(table, { name: 'Kind', type: 'select', config: { options: ['Bug', 'Idea', 'Chore'] } });
    weave.addField(table, { name: 'Rank', type: 'number' });
    weave.addField(table, { name: 'Tags', type: 'multiselect', config: { options: ['Desk', 'Phone'] } });
    weave.addRelation(table.id, { name: 'Parent', targetDb: table.id, cardinality: 'many-to-one', inverseName: 'Subtasks' });
    const ids = Array.from({ length: count }, (_, i) => weave.createEntity(table, {
      name: `Task ${i + 1}`, values: { State: state(i + 1), Kind: i % 2 ? 'Bug' : 'Idea', Rank: i + 1 },
    }).id);
    const shown = weave.tableView(`Work/Queue ${built}/Open work`, {
      fields: ['Name', 'State', 'Kind'], filters: OPEN, sort: [{ field: 'Rank', dir: 'asc' }], ...view,
    });
    return { table: table.id, ids, hash: `#/table/${table.id}/view/${shown.id}` };
  };

  const open = async (hash, { width = 1467, phone = false } = {}) => {
    const page = phone ? await phonePage(await phoneBrowser()) : await browser.newPage({ viewport: { width, height: 786 } });
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    await page.addInitScript(() => {
      if (!localStorage.getItem('wv-dock-width')) localStorage.setItem('wv-dock-width', '608');
      window.__said = [];
      window.__docked = [];
      window.__grids = 0;
      new MutationObserver((recs) => {
        for (const n of recs.flatMap((r) => [...r.addedNodes])) {
          if (n.nodeType !== 1) continue;
          if (n.classList.contains('wv-toast')) window.__said.push(n.querySelector('.wv-toast-msg').textContent.trim());
          if (n.classList.contains('dock-entity')) window.__docked.push(document.querySelector('#dock').dataset.eid);
          if (n.matches('#main > .table-wrap')) window.__grids++;
        }
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto(`${base}/${hash}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#main :is(tr.entity-row, .tile[data-eid], .entity-values)', { state: 'attached' });
    return page;
  };
  const row = (id) => `#main tr[data-eid="${id}"]`;
  const docked = (page, id) => page.waitForSelector(`#dock[data-eid="${id}"] .name-edit`);
  const dockRow = async (page, id) => { await page.click(`${row(id)} .open-link`); await docked(page, id); };
  const place = (page) => page.evaluate(() => {
    const n = document.querySelector('#dock .dock-step');
    if (!n?.getClientRects().length) return null;
    const [prev, next] = n.querySelectorAll('button');
    return `${prev.disabled ? '' : '‹ '}${n.querySelector('.dock-step-count').textContent}${next.disabled ? '' : ' ›'}`;
  });
  const said = (page) => page.evaluate(() => window.__said);
  const drawn = (page) => page.evaluate(() => window.__docked);
  const cursor = (page) => page.evaluate(() => [document.activeElement?.closest('#main tr')?.dataset.eid ?? null, document.activeElement?.dataset.field ?? null]);
  const rows = (page) => page.$$eval('#main tr.entity-row', (trs) => trs.map((r) => `${r.dataset.eid}${r.classList.contains('row-left') ? ' left' : ''}`));
  const pick = async (page, scope, field, name) => {
    await page.click(`${scope} [data-field="${field}"] .chip-trigger`);
    await page.locator('.picker-pop .picker-row', { hasText: name }).first().click();
  };
  const undo = (page) => page.click('#wv-toasts .wv-toast-action');
  const says = async (page, ...want) => assert.deepEqual(await eventually(() => said(page), want), want);
  const tapOn = async (page, selector) => {
    const b = await page.locator(selector).boundingBox();
    await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  };
  const stateOf = (id) => weave.readEntity(id).fields.State;
  const done = async (page) => { assert.deepEqual(page.errors, []); await page.close(); };

  test('with a record docked, up and down open the row the cursor lands on, and left and right do not (Feature #412)', async () => {
    const { ids, hash } = make(6);
    const page = await open(hash);
    const before = await page.evaluate(() => history.length);
    await dockRow(page, ids[0]);
    await page.keyboard.press('ArrowDown');
    await docked(page, ids[1]);
    assert.deepEqual(await cursor(page), [ids[1], 'Name'], 'the arrow starts from the number that was clicked, and focus stays in the grid');
    for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft']) await page.keyboard.press(key);
    await page.keyboard.press('ArrowDown');
    await docked(page, ids[2]);
    assert.deepEqual(await cursor(page), [ids[2], 'State']);
    await page.keyboard.press('ArrowUp');
    await docked(page, ids[1]);
    assert.deepEqual(await drawn(page), [ids[0], ids[1], ids[2], ids[1]], 'a sideways move draws nothing');
    assert.equal(await page.evaluate(() => history.length), before, 'steps replace the address, so Back leaves in one press');
    assert.ok((await page.evaluate(() => location.hash)).endsWith(`?e=${ids[1]}`), 'the address names the open record');
    await done(page);
  });

  test('a held arrow loads only the row it stops on (Feature #412)', async () => {
    const { ids, hash } = make(8);
    const page = await open(hash);
    await dockRow(page, ids[0]);
    const asked = [];
    page.on('request', (r) => { const id = r.url().match(/\/api\/entities\/([^/?]+)$/)?.[1]; if (id) asked.push(id); });
    await page.focus(`${row(ids[0])} td[data-field="Name"]`);
    await page.evaluate(async () => {
      for (let i = 0; i < 6; i++) {
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 20));
      }
    });
    await docked(page, ids[6]);
    assert.deepEqual(await drawn(page), [ids[0], ids[6]]);
    assert.deepEqual([...new Set(asked)], [ids[6]]);
    await done(page);
  });

  test('an open cell keeps the arrow keys to itself (Feature #412)', async () => {
    const { ids, hash } = make(4);
    const page = await open(hash);
    await dockRow(page, ids[0]);
    await page.focus(`${row(ids[1])} td[data-field="Name"]`);
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction((id) => document.activeElement?.closest('tr')?.dataset.eid === id, ids[2]);
    await page.evaluate(() => new Promise((done) => setTimeout(done, 400)));
    assert.deepEqual(await drawn(page), [ids[0]], 'leaving an edit moves the cursor and not the record');
    await page.keyboard.press('ArrowDown');
    await docked(page, ids[3]);
    await done(page);
  });

  test('the dock says where the record stands in the view and steps through it, rows further down included (Feature #412)', async () => {
    const { ids, hash } = make(231, { state: (n) => (n === 2 ? 'Done' : 'Open') });
    const page = await open(hash);
    await dockRow(page, ids[0]);
    assert.equal(await place(page), '1 of 230 ›', 'the filtered-out task does not count, and there is nothing before the first');
    const names = await page.$$eval('#dock .dock-step button', (bs) => bs.map((b) => [b.title, b.getAttribute('aria-label'), b.getBoundingClientRect().height]));
    assert.deepEqual(names, [['Previous task (↑)', 'Previous task', 28], ['Next task (↓)', 'Next task', 28]]);
    assert.ok(await page.evaluate(() => document.querySelector('#dock .dock-step').getBoundingClientRect().right <= document.querySelector('#dock .pose-btn').getBoundingClientRect().left), 'it stands left of Expand');
    await page.click('#dock .dock-step [data-step="1"]');
    await docked(page, ids[2]);
    assert.equal(await place(page), '‹ 2 of 230 ›');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.step), '1', 'the button keeps the focus for the next press');
    await page.keyboard.press('ArrowUp');
    await docked(page, ids[0]);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.step), '1', 'the pressed button is off at the end, so its neighbour takes the focus');
    await page.focus(`${row(ids[0])} td[data-field="Name"]`);
    await page.keyboard.press('End');
    await docked(page, ids[230]);
    assert.equal(await place(page), '‹ 230 of 230', 'the last page loaded on the way');
    await page.click('#dock .dock-step [data-step="-1"]');
    await docked(page, ids[229]);
    assert.ok(await page.locator(`${row(ids[229])}.row-docked`).count(), 'the row is drawn and lit');
    await done(page);
  });

  test('the count follows the groups, and a shut group is stepped over (Feature #412)', async () => {
    const { ids, hash } = make(6, { view: { group: [{ field: 'Kind' }] } });
    const page = await open(hash);
    await dockRow(page, ids[1]);
    assert.equal(await place(page), '1 of 6 ›', 'Bug comes first');
    await page.keyboard.press('ArrowDown');
    await docked(page, ids[3]);
    await page.keyboard.press('ArrowDown');
    await docked(page, ids[5]);
    await page.keyboard.press('ArrowDown');
    await docked(page, ids[0]);
    assert.equal(await place(page), '‹ 4 of 6 ›', 'the next group starts');
    await page.locator('#main .group-fold').first().click();
    await page.waitForFunction(() => document.querySelectorAll('#main tr.entity-row').length === 3);
    assert.equal(await place(page), '4 of 6 ›', 'the shut group still counts, and nothing before it can be reached');
    await done(page);
  });

  test('a record in two groups and a deleted record do not change the total (Feature #412)', async () => {
    const tagged = make(3, { view: { group: [{ field: 'Tags' }] } });
    weave.updateEntity(tagged.ids[0], { Tags: ['Desk', 'Phone'] });
    weave.updateEntity(tagged.ids[1], { Tags: ['Desk'] });
    weave.updateEntity(tagged.ids[2], { Tags: ['Phone'] });
    let page = await open(tagged.hash);
    const [a, b, c] = tagged.ids;
    assert.deepEqual(await rows(page), [a, b, a, c]);
    await dockRow(page, b);
    assert.equal(await place(page), '‹ 2 of 3 ›');
    for (const [id, at] of [[a, '‹ 1 of 3 ›'], [c, '‹ 3 of 3']]) {
      await page.click('#dock .dock-step [data-step="1"]');
      await docked(page, id);
      assert.equal(await place(page), at, 'the second time round it goes on, not back');
    }
    await done(page);

    const kept = make(4, { view: { deleted: true } });
    weave.deleteEntity(kept.ids[1]);
    page = await open(kept.hash);
    assert.equal((await rows(page)).length, 4, 'the view draws the deleted record too');
    await dockRow(page, kept.ids[2]);
    assert.equal(await place(page), '‹ 2 of 3 ›');
    await done(page);
  });

  test('the steps are gone for a record that did not come from the grid, on the full page and on a phone (Feature #412)', async () => {
    const { ids, hash, table } = make(5, { state: (n) => (n === 5 ? 'Done' : 'Open') });
    weave.updateEntity(ids[1], { Parent: ids[0] });
    weave.updateEntity(ids[2], { Name: 'Paint the harbour wall', Parent: ids[0] });
    let page = await open(hash);
    await dockRow(page, ids[1]);
    assert.equal(await place(page), '‹ 2 of 4 ›');
    await page.click(`#dock a[href="#/entity/${ids[0]}"]`);
    await docked(page, ids[0]);
    assert.equal(await place(page), null, 'opened from a link in the panel');
    await page.click(`#dock .related-section tr[data-eid="${ids[2]}"] td:last-child`, { position: { x: 1, y: 1 } });
    await docked(page, ids[2]);
    assert.equal(await place(page), null, 'opened from a row of a table in the panel');
    await dockRow(page, ids[1]);
    await page.click(`#dock a[href="#/entity/${ids[0]}"]`);
    await docked(page, ids[0]);
    await page.click('#dock .dock-back');
    await docked(page, ids[1]);
    assert.equal(await place(page), '‹ 2 of 4 ›', 'back on the record the grid opened');
    await page.keyboard.press('ControlOrMeta+k');
    await page.fill('#cmdk-input', 'harbour');
    await page.locator('#cmdk-results .result', { hasText: 'Paint the harbour wall' }).first().click();
    await docked(page, ids[2]);
    assert.equal(await place(page), null, 'opened from search');
    await page.click(`#dock a[href="#/entity/${ids[0]}"]`);
    await docked(page, ids[0]);
    await page.click('#dock .dock-back');
    await docked(page, ids[2]);
    assert.equal(await place(page), null, 'still the record search opened');
    await dockRow(page, ids[2]);
    assert.equal(await place(page), '‹ 3 of 4 ›', 'its number in the grid opens it from the grid');
    await done(page);

    page = await open(`${hash}?e=${ids[4]}`);
    await docked(page, ids[4]);
    assert.equal(await place(page), null, 'filtered out of the view');
    await done(page);

    page = await open(`${hash}?e=${ids[2]}`);
    await docked(page, ids[2]);
    assert.equal(await place(page), '‹ 3 of 4 ›', 'a reload keeps the place');
    await done(page);

    page = await open(`#/entity/${ids[1]}`);
    assert.equal(await page.locator('.dock-step').count(), 0, 'the full page');
    await done(page);

    page = await open(`${hash}?e=${ids[1]}`, { width: 760 });
    await docked(page, ids[1]);
    await page.waitForSelector('#app.table-yield', { state: 'attached' });
    assert.equal(await eventually(() => place(page), null), null, 'a window too narrow to show the grid beside it');
    await page.setViewportSize({ width: 1467, height: 786 });
    assert.equal(await eventually(() => place(page), '‹ 2 of 4 ›'), '‹ 2 of 4 ›', 'and back once the grid shows');
    await done(page);

    page = await open(`#/table/${table}?e=${ids[1]}`, { phone: true });
    await docked(page, ids[1]);
    assert.equal(await place(page), null, 'a phone');
    await done(page);
  });

  test('in a narrow panel the steps give way before the path does, the count first (Feature #412)', async () => {
    const { ids, hash } = make(12);
    const page = await open(hash);
    await dockRow(page, ids[3]);
    const seen = [];
    for (let px = 640; px >= 400; px -= 20) {
      await page.evaluate((width) => { document.querySelector('#dock').style.flex = `0 0 ${width}px`; }, px);
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const now = await page.evaluate(() => {
        const shown = (n) => !!n?.getClientRects().length;
        const row = document.querySelector('#dock .crumb-row');
        const bar = row.getBoundingClientRect();
        return {
          steps: shown(row.querySelector('.dock-step-count')) ? 'count and arrows' : shown(row.querySelector('.dock-step')) ? 'arrows' : 'none',
          path: [...row.querySelectorAll('.crumb-path .crumb-item')].filter(shown).length, folded: shown(row.querySelector('.crumb-more')),
          inside: [...row.querySelectorAll('button')].filter(shown).every((b) => b.getBoundingClientRect().right <= bar.right - parseFloat(getComputedStyle(row).paddingRight) + 0.5),
        };
      });
      assert.deepEqual([now.path, now.folded, now.inside], [3, false, true], `space, table and number stay whole at ${px} px`);
      if (seen.at(-1) !== now.steps) seen.push(now.steps);
    }
    assert.deepEqual(seen, ['count and arrows', 'arrows', 'none']);
    await page.focus(`${row(ids[3])} td[data-field="Name"]`);
    await page.keyboard.press('ArrowDown');
    await docked(page, ids[4]);
    await done(page);
  });

  test('a half-typed name is saved before the panel moves on (Feature #412)', async () => {
    const { ids, hash } = make(3);
    const page = await open(hash);
    await dockRow(page, ids[0]);
    await page.click('#dock .name-edit');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Task one');
    await page.click('#dock .dock-step [data-step="1"]');
    await docked(page, ids[1]);
    assert.equal(await eventually(() => weave.readEntity(ids[0]).name, 'Task one'), 'Task one');
    assert.equal(await page.inputValue('#dock .name-edit'), 'Task 2');
    await done(page);
  });

  test('a task whose new state leaves the view stays in place, dimmed, says so once, and Undo puts it back (Feature #412)', async () => {
    const { ids, hash } = make(6);
    const page = await open(hash);
    await dockRow(page, ids[2]);
    await pick(page, '#dock', 'State', 'Review');
    await page.waitForSelector(`${row(ids[2])}.row-left`);
    await says(page, '#3 moved to Review and left this view');
    assert.deepEqual(await rows(page), ids.map((id, i) => (i === 2 ? `${id} left` : id)), 'the row keeps its place');
    assert.equal(await styleOf(page.locator(`${row(ids[2])} td[data-field="Name"] > *`), 'opacity', '0.5'), '0.5');
    assert.match(await page.textContent(`${row(ids[2])} td[data-field="State"]`), /Review/, 'and shows its new value');
    assert.equal(await place(page), '‹ – of 5 ›', 'it no longer counts');
    await undo(page);
    await page.waitForSelector(`${row(ids[2])}:not(.row-left)`);
    assert.equal(stateOf(ids[2]), 'Open');
    assert.equal(await eventually(() => place(page), '‹ 3 of 6 ›'), '‹ 3 of 6 ›');
    assert.match(await page.textContent('#dock .fieldrow[data-field="State"]'), /Open/, 'the panel shows the old value again');
    assert.equal((await said(page)).length, 1, 'Undo adds no second notice');
    await done(page);
  });

  test('Undo on the notice leaves a state somebody else set since (Feature #412)', async () => {
    const { ids, hash } = make(4);
    const page = await open(hash);
    await dockRow(page, ids[1]);
    await pick(page, '#dock', 'State', 'Review');
    await says(page, '#2 moved to Review and left this view');
    weave.setState(ids[1], 'State', 'Done');
    await undo(page);
    await says(page, '#2 moved to Review and left this view', 'Changed since, so nothing was undone');
    assert.equal(stateOf(ids[1]), 'Done');
    await done(page);
  });

  test('rows trashed above a dimmed row leave its place right, so opening another record drops only the dimmed one (Feature #412)', async () => {
    const { ids, hash } = make(6);
    const page = await open(hash);
    await dockRow(page, ids[4]);
    await pick(page, '#dock', 'State', 'Review');
    await page.waitForSelector(`${row(ids[4])}.row-left`);
    let free;
    const held = new Promise((go) => { free = go; });
    await page.route('**/api/entities/*', async (route) => { if (route.request().method() === 'DELETE') await held; await route.continue(); });
    await page.click('#wv-toasts .wv-toast-close');
    await page.waitForFunction(() => !document.querySelector('#wv-toasts .wv-toast'));
    for (const id of ids.slice(0, 2)) await page.locator(`${row(id)} .sel-box`).check();
    await hold(page.locator('.sel-puck .sel-act.danger'));
    assert.deepEqual(await eventually(() => rows(page), [ids[2], ids[3], `${ids[4]} left`, ids[5]]), [ids[2], ids[3], `${ids[4]} left`, ids[5]]);
    await dockRow(page, ids[3]);
    assert.deepEqual(await eventually(() => rows(page), [ids[2], ids[3], ids[5]]), [ids[2], ids[3], ids[5]]);
    free();
    await done(page);
  });

  test('the dimmed row goes when another record opens, and the cursor stays on the row it opened (Feature #412)', async () => {
    const { ids, hash } = make(6);
    const page = await open(hash);
    await dockRow(page, ids[2]);
    await page.keyboard.press('ArrowDown');
    await docked(page, ids[3]);
    await pick(page, row(ids[3]), 'State', 'Done');
    await says(page, '#4 moved to Done and left this view');
    await page.focus(`${row(ids[3])} td[data-field="Name"]`);
    await page.keyboard.press('ArrowDown');
    await docked(page, ids[4]);
    await page.waitForSelector(row(ids[3]), { state: 'detached' });
    assert.deepEqual(await rows(page), [ids[0], ids[1], ids[2], ids[4], ids[5]]);
    assert.deepEqual(await cursor(page), [ids[4], 'Name']);
    assert.equal(await place(page), '‹ 4 of 5 ›');
    await page.keyboard.press('ArrowUp');
    await docked(page, ids[2]);
    await done(page);
  });

  test('the dimmed row takes a change back to the view, and a second change away says nothing new (Feature #412)', async () => {
    const { ids, hash } = make(4);
    const page = await open(hash);
    await dockRow(page, ids[1]);
    await pick(page, '#dock', 'State', 'Review');
    await says(page, '#2 moved to Review and left this view');
    await pick(page, '#dock', 'State', 'Done');
    await page.waitForFunction((sel) => /Done/.test(document.querySelector(sel)?.textContent), `${row(ids[1])}.row-left td[data-field="State"]`);
    assert.deepEqual(await said(page), ['#2 moved to Review and left this view']);
    await pick(page, '#dock', 'State', 'In Progress');
    await page.waitForSelector(`${row(ids[1])}:not(.row-left)`);
    assert.equal(await eventually(() => place(page), '‹ 2 of 4 ›'), '‹ 2 of 4 ›');
    await done(page);
  });

  test('a field that is not a state and a search that stops matching each say the record left (Feature #412)', async () => {
    const { ids, hash } = make(4, { view: { filters: { Kind: ['Bug', 'Idea'] } } });
    weave.tableView(`Work/Queue ${built}/Open work`, { filters: { Kind: ['Bug'] }, fields: ['Name', 'State'] });
    let page = await open(hash);
    await dockRow(page, ids[1]);
    await pick(page, '#dock', 'Kind', 'Idea');
    await page.waitForSelector(`${row(ids[1])}.row-left`);
    await says(page, '#2 left this view');
    await undo(page);
    await page.waitForSelector(`${row(ids[1])}:not(.row-left)`);
    assert.equal(weave.readEntity(ids[1]).fields.Kind, 'Bug', 'the old value is back, though the column is not drawn');
    await done(page);

    const named = make(3, { view: { filters: {}, search: 'Task' } });
    page = await open(named.hash);
    await dockRow(page, named.ids[0]);
    await page.click('#dock .name-edit');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Something else');
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${row(named.ids[0])}.row-left`);
    await says(page, '#1 left this view');
    weave.updateEntity(named.ids[2], { Rank: 99 });
    await undo(page);
    await page.waitForSelector(`${row(named.ids[0])}:not(.row-left)`);
    assert.equal(weave.readEntity(named.ids[0]).name, 'Task 1');
    assert.equal(await eventually(() => page.inputValue('#dock .name-edit'), 'Task 1'), 'Task 1', 'the panel shows the old name');
    await done(page);
  });

  test('a grouped view keeps the row in its group, and the next page still loads whole after a row left (Feature #412)', async () => {
    const grouped = make(6, { view: { group: [{ field: 'Kind' }] } });
    let page = await open(grouped.hash);
    await dockRow(page, grouped.ids[3]);
    await pick(page, '#dock', 'State', 'Review');
    await says(page, '#4 moved to Review and left this view');
    const [a, b, c, d, e, f] = grouped.ids;
    assert.deepEqual(await rows(page), [b, `${d} left`, f, a, c, e]);
    assert.equal(await place(page), '‹ – of 5 ›');
    assert.equal(await page.evaluate((cell) => {
      const td = document.querySelector(cell), clipboardData = new DataTransfer();
      td.focus();
      td.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }));
      return clipboardData.getData('text/plain');
    }, `${row(d)} td[data-field="Name"]`), 'Task 4', 'its cells still copy');
    await page.click('#dock .dock-step [data-step="1"]');
    await docked(page, f);
    assert.deepEqual(await rows(page), [b, f, a, c, e]);
    assert.equal(await place(page), '‹ 2 of 5 ›');
    await done(page);

    const long = make(205);
    page = await open(long.hash);
    await dockRow(page, long.ids[1]);
    await pick(page, '#dock', 'State', 'Review');
    await says(page, '#2 moved to Review and left this view');
    await page.focus(`${row(long.ids[0])} td[data-field="Name"]`);
    await page.keyboard.press('End');
    await docked(page, long.ids[204]);
    assert.equal(await place(page), '‹ 204 of 204');
    for (let i = 203; i >= 198; i--) {
      await page.keyboard.press('ArrowUp');
      await page.waitForFunction((id) => document.activeElement?.closest('tr')?.dataset.eid === id, long.ids[i]);
    }
    await done(page);
  });

  test('dimmed rows outlive edits to other rows, also in a view sorted by the last change (Feature #412)', async () => {
    const { ids, hash } = make(6, { view: { sort: [{ field: 'Modified At', dir: 'desc' }] } });
    const page = await open(hash);
    const [, , a, , b, c] = await rows(page);
    const number = (id) => `#${ids.indexOf(id) + 1}`;
    await dockRow(page, a);
    await pick(page, '#dock', 'State', 'Review');
    await says(page, `${number(a)} moved to Review and left this view`);
    await pick(page, row(c), 'Kind', 'Chore');
    await page.waitForFunction((id) => document.querySelector('#main tr.entity-row')?.dataset.eid === id, c);
    assert.equal((await rows(page))[2], `${a} left`, 'the edited row rose to the top and the dimmed one kept its place');
    assert.equal(await place(page), '‹ – of 5 ›');
    await pick(page, row(b), 'State', 'Done');
    await says(page, `${number(a)} moved to Review and left this view`, `${number(b)} moved to Done and left this view`);
    assert.deepEqual((await rows(page)).filter((r) => r.endsWith(' left')), [`${a} left`, `${b} left`]);
    assert.equal(await place(page), '‹ – of 4 ›');
    await page.click('#dock .dock-step [data-step="1"]');
    await page.waitForFunction(() => !document.querySelector('#main tr.row-left'));
    assert.equal((await rows(page)).length, 4, 'opening another record lets them go');
    await done(page);
  });

  test('two quick changes on a slow line both keep their rows, grouped or longer than one page (Feature #412)', async () => {
    for (const [count, view, redraws] of [[6, { group: [{ field: 'Kind' }] }, 1], [206, {}, 2]]) {
      const { ids, hash } = make(count, { view });
      const page = await open(hash);
      await dockRow(page, ids[1]);
      const before = await page.evaluate(() => window.__grids);
      let busy = 0;
      await page.route('**/query', async (route) => {
        busy += 1;
        await new Promise((go) => setTimeout(go, 500));
        await route.fulfill({ response: await route.fetch() });
        busy -= 1;
      });
      await pick(page, '#dock', 'State', 'Review');
      await pick(page, row(ids[3]), 'State', 'Done');
      await says(page, '#2 moved to Review and left this view', '#4 moved to Done and left this view');
      await page.waitForFunction((n) => window.__grids >= n, before + redraws);
      assert.equal(await eventually(() => busy, 0), 0);
      assert.deepEqual((await rows(page)).filter((r) => r.endsWith(' left')).sort(), [`${ids[1]} left`, `${ids[3]} left`].sort());
      assert.equal(await place(page), `‹ – of ${count - 2} ›`.replace('‹ – of 4', view.group ? '– of 4' : '‹ – of 4'));
      await done(page);
    }
  });

  test('the box that ticks every row leaves the dimmed one out, and a view it was the last of says it is empty (Feature #412)', async () => {
    const many = make(4);
    let page = await open(many.hash);
    await pick(page, row(many.ids[1]), 'State', 'Review');
    await says(page, '#2 moved to Review and left this view');
    await page.locator('#main thead .sel-box').check({ force: true });
    assert.equal(await page.textContent('#main .sel-puck .sel-count'), '3 tasks');
    assert.equal(await page.locator(`${row(many.ids[1])} .sel-box`).isChecked(), false);
    await done(page);

    const last = make(3, { state: (n) => (n === 2 ? 'Open' : 'Done') });
    page = await open(last.hash);
    await dockRow(page, last.ids[1]);
    await pick(page, '#dock', 'State', 'Review');
    await says(page, '#2 moved to Review and left this view');
    assert.equal(await page.locator('.view-filter-empty').count(), 0, 'the dimmed row still stands');
    await page.evaluate((id) => window.openEntity(id), last.ids[0]);
    await docked(page, last.ids[0]);
    assert.match(await page.textContent('#main .view-filter-empty'), /No tasks match this view's filters/);
    assert.deepEqual(await rows(page), []);
    await done(page);
  });

  test('a row someone else moved first leaves with their notice alone (Feature #412)', async () => {
    const { ids, hash } = make(4, { view: { filters: { Kind: ['Bug'] } } });
    const page = await open(hash);
    weave.updateEntity(ids[1], { Kind: 'Idea' });
    await pick(page, row(ids[1]), 'Kind', 'Chore');
    await page.waitForSelector(row(ids[1]), { state: 'detached' });
    const heard = await eventually(async () => (await said(page)).length, 1);
    assert.equal(heard, 1);
    assert.match((await said(page))[0], /Kind to Idea first, so your Chore was not saved/);
    await done(page);
  });

  test('a change to several ticked rows and a change by someone else keep to the notices of today (Feature #412)', async () => {
    const { ids, hash } = make(5);
    const page = await open(hash);
    for (const id of ids.slice(0, 2)) await page.locator(`${row(id)} .sel-box`).check({ force: true });
    await page.click('#main .sel-puck-wrap button[aria-label^="Set a field"]');
    await page.locator('.picker-pop .picker-row', { hasText: 'State' }).first().click();
    await page.locator('.picker-pop .picker-row', { hasText: 'Review' }).first().click();
    await page.waitForFunction(() => document.querySelectorAll('#main tr.entity-row').length === 3);
    assert.equal(await page.locator('#main .row-left').count(), 0);
    const now = await said(page);
    assert.equal(now.length, 1);
    assert.doesNotMatch(now[0], /left this view/);

    weave.updateEntity(ids[3], { State: 'Done' });
    await dockRow(page, ids[2]);
    await pick(page, '#dock', 'State', 'In Progress');
    await page.waitForSelector(row(ids[3]), { state: 'detached' });
    assert.equal((await said(page)).length, 1, 'the row someone else closed goes without a word');
    await done(page);
  });

  test('a board says a card left, with Undo (Feature #412)', async () => {
    const { ids, hash } = make(4, { view: { layout: 'board', group: [{ field: 'State' }] } });
    const page = await open(hash);
    await page.click(`#main .tile[data-eid="${ids[1]}"] .tile-id`);
    await docked(page, ids[1]);
    assert.equal(await place(page), null, 'a board has no row order to count');
    await pick(page, '#dock', 'State', 'Review');
    await page.waitForSelector(`#main .tile[data-eid="${ids[1]}"]`, { state: 'detached' });
    await says(page, '#2 moved to Review and left this view');
    await undo(page);
    await page.waitForSelector(`#main .tile[data-eid="${ids[1]}"]`);
    assert.equal(stateOf(ids[1]), 'Open');
    await done(page);
  });

  test('on a phone the next-state button and a tapped chip each show the one new notice (Feature #412)', async () => {
    const { ids, hash } = make(4, { state: () => 'In Progress', view: { phoneRow: { lead: 'State', chips: ['Kind'] } } });
    let page = await open(`${hash}?e=${ids[1]}`, { phone: true });
    await docked(page, ids[1]);
    await page.locator('.next-state-fab', { hasText: 'Move to Review' }).click();
    await says(page, '#2 moved to Review and left this view');
    await page.locator('.next-state-fab', { hasText: 'Move to Done' }).waitFor();
    await undo(page);
    await page.locator('.next-state-fab', { hasText: 'Move to Review' }).waitFor();
    assert.equal(stateOf(ids[1]), 'In Progress');
    assert.equal((await said(page)).length, 1);
    await done(page);

    page = await open(hash, { phone: true });
    await tapOn(page, `${row(ids[2])} .phone-lead`);
    await page.locator('.picker-pop .picker-row', { hasText: 'Review' }).first().tap();
    await page.waitForSelector(`${row(ids[2])}.row-left`);
    await says(page, '#3 moved to Review and left this view');
    await done(page);

    page = await open(`${hash.replace(/\/view\/.*/, '')}?e=${ids[3]}`, { phone: true });
    await docked(page, ids[3]);
    await page.locator('.next-state-fab', { hasText: 'Move to Review' }).click();
    await says(page, 'Moved to Review');
    await done(page);

    page = await open(hash, { phone: true });
    await page.route('**/query', (route) => route.abort());
    await tapOn(page, `${row(ids[0])} .phone-lead`);
    await page.locator('.picker-pop .picker-row', { hasText: 'Review' }).first().tap();
    assert.equal(await eventually(async () => (await said(page))[0], '#1 moved to Review and left this view'), '#1 moved to Review and left this view', 'a list that cannot reload does not swallow the notice');
    assert.equal(stateOf(ids[0]), 'Review');
    await page.close();
  });
}
