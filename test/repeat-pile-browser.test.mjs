import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, phonePage } from './lib/browser.mjs';
import { STATES } from './lib/repeats.mjs';

const ZONE = 'America/New_York';
const NOW = new Date('2026-12-24T18:00:00Z');
const FILLER = 230;

const s = await launch('repeat piles', (w) => {
  w.now = () => NOW;
  w.createSpace({ name: 'Home' });
  const made = {};
  const table = (name, { extra = 0, on = true, from = '2026-12-18' } = {}) => {
    const t = w.createTable({ space: 'Home', name });
    w.updateTable(name, { noun: 'task' });
    w.addField(name, { name: 'Due Date', type: 'date' });
    w.addField(name, { name: 'State', type: 'workflow', config: { states: STATES } });
    w.addField(name, { name: 'Area', type: 'select', config: { options: [{ name: 'Home' }, { name: 'Work' }] } });
    const add = (n, due, Area = 'Home') => w.createEntity(name, { name: n, values: { 'Due Date': due, Area } }).id;
    for (let i = 0; i < extra; i++) add(`Filler ${i}`, '2027-02-01', 'Work');
    add('Book the dentist', '2026-12-26');
    const water = add('Water the plants', from);
    const post = add('Post the parcel', '2026-12-10', 'Work');
    const ids = { id: t.id, water, post };
    if (on) {
      w.updateTable(name, { repeats: { zone: ZONE } });
      ids.series = w.setRepeat({ record: water, rule: 'FREQ=DAILY' }).id;
      w.runRepeats();
      w.runRepeats();
    }
    w.tableView(`${name}/Standard`, { sort: [{ field: 'Due Date', dir: 'desc' }] });
    w.tableView(`${name}/Grouped`, { from: 'Standard', group: 'Area' });
    w.tableView(`${name}/Board`, { from: 'Standard', layout: 'board', group: 'Area', groups: 'side' });
    w.tableView(`${name}/Loose board`, { from: 'Standard', layout: 'board' });
    ids.board = w.getTable(name).tableViews.find((v) => v.name === 'Board').id;
    ids.loose = w.getTable(name).tableViews.find((v) => v.name === 'Loose board').id;
    ids.grouped = w.getTable(name).tableViews.find((v) => v.name === 'Grouped').id;
    made[name] = ids;
  };
  table('Mouse');
  table('Keys');
  table('Phone');
  table('Groups');
  table('Long', { extra: FILLER });
  table('Plain', { on: false });
  table('Display');
  table('Cards');
  table('Stale');
  table('Pick');
  table('Huge', { from: '2026-04-20' });
  return { w, made };
});

const states = (table) => {
  const { id, series } = s.made[table];
  return s.w.listEntities(id).filter((e) => e.series?.id === series)
    .map((e) => [e.series.on, s.w.readEntity(e.id).fields.State]).sort((a, b) => a[0].localeCompare(b[0]));
};
const openOnes = (table) => states(table).filter(([, st]) => st === 'Open').map(([on]) => on);
const open = async (table, { phone = false, view = null, theme = 'light' } = {}) => {
  const page = phone ? await phonePage(s.browser, { timezoneId: ZONE }) : await s.browser.newPage({ viewport: { width: 1360, height: 860 }, timezoneId: ZONE });
  page.failures = [];
  page.on('pageerror', (e) => page.failures.push(e.message));
  await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
  await page.goto(`${s.base}/#/table/${s.made[table].id}${view ? `/view/${s.made[table][view]}` : ''}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#main :is(tr.entity-row, .tile)');
  return page;
};
const more = (page) => page.locator('#main .pile-more:visible').first();
const skip = (page) => page.locator('#main .pile-skip:visible').first();
const names = (page, phone = false) => page.locator('#main tr.entity-row').evaluateAll((rows, ph) => rows.map((r) => (ph ? r.querySelector('.list-name').textContent : r.querySelector('.name-cell').textContent.replace(/(\d+ more|Skip older|Fold)+$/, '')).trim()), phone);
const water = async (page, phone) => (await names(page, phone)).filter((n) => n.startsWith('Water')).length;
const rowsAre = (page, n) => page.waitForFunction((want) => [...document.querySelectorAll('#main tr.entity-row')].filter((r) => /Water the plants/.test(r.textContent)).length === want, n);

if (s) {
  test('a table with repeats off asks for no folding and draws no pile', async () => {
    const page = await s.browser.newPage({ viewport: { width: 1360, height: 860 } });
    const asked = [];
    page.on('request', (r) => { if (/\/query$/.test(r.url())) asked.push(r.postData()); if (/repeat/.test(r.url())) asked.push(r.url()); });
    await page.goto(`${s.base}/#/table/${s.made.Plain.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#main tr.entity-row');
    assert.ok(asked.length && asked.every((x) => !/piles|repeat/i.test(x)), asked.join('\n'));
    assert.equal(await page.locator('.pile-box').count(), 0);
    await page.close();
  });

  test('open a pile, tick the newest, skip the older ones, undo, and fold, by mouse', async () => {
    const page = await open('Mouse');
    assert.equal(await water(page), 1);
    assert.equal(await more(page).textContent(), '6 more');
    await more(page).click();
    await rowsAre(page, 7);
    assert.equal(await more(page).getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#main tr.pile-under').count(), 6);
    await more(page).click();
    await rowsAre(page, 1);
    assert.equal(await page.locator('#main .pile-skip').count(), 0, 'a folded pile offers no skip');

    const top = page.locator('#main tr.entity-row', { hasText: 'Water the plants' }).first();
    await top.locator('td[data-field="State"] .chip-trigger').click();
    await page.locator('.picker-pop .picker-row', { hasText: 'Done' }).first().click();
    await page.waitForFunction(() => [...document.querySelectorAll('#main .pile-more')].some((b) => b.textContent === '5 more'));
    assert.deepEqual(states('Mouse').at(-1), ['2026-12-24', 'Done']);
    assert.equal(await water(page), 2, 'the finished one is an ordinary line beside the pile');

    await more(page).click();
    await rowsAre(page, 7);
    await skip(page).click();
    await page.locator('.wv-toast', { hasText: 'Skipped 5 tasks' }).waitFor();
    assert.deepEqual(openOnes('Mouse'), ['2026-12-23']);
    assert.equal(states('Mouse').filter(([, st]) => st === 'Canceled').length, 5);
    await page.locator('.wv-toast .wv-toast-action', { hasText: 'Undo' }).last().click();
    await page.waitForFunction(() => [...document.querySelectorAll('#main .pile-more')].some((b) => b.textContent === '5 more'));
    assert.equal(openOnes('Mouse').length, 6);
    assert.deepEqual(page.failures, []);
    await page.close();
  });

  test('a pile opens, skips and folds with the keyboard, and focus stays on its button', async () => {
    const page = await open('Keys');
    await more(page).focus();
    await page.keyboard.press('Enter');
    await rowsAre(page, 7);
    await page.waitForFunction(() => document.activeElement?.classList.contains('pile-more') && document.activeElement.textContent === 'Fold');
    await page.keyboard.press('Space');
    await rowsAre(page, 1);
    await page.waitForFunction(() => document.activeElement?.classList.contains('pile-more') && document.activeElement.textContent === '6 more');
    await page.keyboard.press('Enter');
    await rowsAre(page, 7);
    await skip(page).focus();
    await page.keyboard.press('Enter');
    await page.locator('.wv-toast', { hasText: 'Skipped 6 tasks' }).waitFor();
    assert.deepEqual(openOnes('Keys'), ['2026-12-24']);
    assert.equal(await page.locator('#main .pile-box').count(), 0);
    await page.close();
  });

  test('on a phone the same button opens the pile without opening the record, on a 44 px target', async () => {
    const page = await open('Phone', { phone: true });
    assert.equal(await water(page, true), 1);
    const box = await more(page).boundingBox();
    assert.ok(box.height >= 44 && box.width >= 44, JSON.stringify(box));
    await more(page).tap();
    await rowsAre(page, 7);
    assert.equal(await page.locator('#dock:not([hidden])').count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await skip(page).tap();
    await page.locator('.wv-toast', { hasText: 'Skipped 6 tasks' }).waitFor();
    assert.deepEqual(openOnes('Phone'), ['2026-12-24']);
    await page.locator('.wv-toast .wv-toast-action', { hasText: 'Undo' }).last().tap();
    await page.waitForFunction(() => [...document.querySelectorAll('#main .pile-more')].some((b) => b.getClientRects().length && b.textContent === '6 more'));
    assert.equal(openOnes('Phone').length, 7);
    await page.locator('#main tr.entity-row', { hasText: 'Water the plants' }).first().locator('.list-name').click({ force: true });
    await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
    assert.deepEqual(page.failures, []);
    await page.close();
  });

  test('a grouped table folds inside its groups and still counts every task', async () => {
    const page = await open('Groups', { view: 'grouped' });
    assert.equal(await water(page), 1);
    assert.match(await page.locator('#main tr.group-head[data-key="Home"] .group-count').textContent(), /^8 tasks/);
    await more(page).click();
    await rowsAre(page, 7);
    await skip(page).click();
    await page.locator('.wv-toast', { hasText: 'Skipped 6 tasks' }).waitFor();
    await rowsAre(page, 7);
    assert.equal(await page.locator('#main .pile-box').count(), 0);
    assert.deepEqual(openOnes('Groups'), ['2026-12-24']);
    await page.close();
  });

  test('a pile past the first page opens and stays whole while the table pages', async () => {
    const page = await open('Long');
    const grid = page.locator('#main .table-wrap');
    const reach = async () => {
      for (let i = 0; i < 40 && !(await page.locator('#main .pile-more').count()); i++) {
        await grid.evaluate((n) => { const box = n.classList.contains('wv-grid-scroll') ? n : n.closest('#main'); box.scrollTop = box.scrollHeight; });
        await page.waitForTimeout(100);
      }
    };
    await reach();
    assert.equal(await more(page).textContent(), '6 more');
    await more(page).click();
    await page.waitForFunction(() => document.querySelectorAll('#main tr.pile-under').length === 6);
    assert.deepEqual(page.failures, []);
    await page.close();
  });

  test('opening a pile far down keeps the place, the pages already read and the focus', async () => {
    const page = await open('Long');
    const at = () => page.locator('#main .table-wrap').evaluate((n) => (n.classList.contains('wv-grid-scroll') ? n : n.closest('#main')).scrollTop);
    for (let i = 0; i < 40 && !(await page.locator('#main .pile-more').count()); i++) {
      await page.locator('#main .table-wrap').evaluate((n) => { const box = n.classList.contains('wv-grid-scroll') ? n : n.closest('#main'); box.scrollTop = box.scrollHeight; });
      await page.waitForTimeout(100);
    }
    await more(page).scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const before = await at();
    await more(page).click();
    await page.waitForFunction(() => document.querySelectorAll('#main tr.pile-under').length > 0);
    assert.ok(Math.abs((await at()) - before) < 60, `scrolled from ${before} to ${await at()}`);
    await page.waitForFunction(() => document.activeElement?.textContent === 'Fold');
    await page.close();
  });

  test('skip leaves alone a date that was finished or trashed since the pile was drawn', async () => {
    const page = await open('Stale');
    await more(page).click();
    await rowsAre(page, 7);
    const rows = s.w.listEntities(s.made.Stale.id).filter((e) => e.series);
    const on = (day) => rows.find((e) => e.series.on === day).id;
    s.w.setState(on('2026-12-20'), 'State', 'Done');
    s.w.deleteEntity(on('2026-12-21'));
    await skip(page).click();
    await page.locator('.wv-toast', { hasText: 'Skipped 4 tasks' }).waitFor();
    assert.equal(s.w.readEntity(on('2026-12-20')).fields.State, 'Done');
    assert.equal(s.w.readEntity(on('2026-12-21')).fields.State, 'Open');
    assert.deepEqual(openOnes('Stale'), ['2026-12-24']);
    await page.close();
  });

  test('undo puts back a pile larger than the undo log holds', async () => {
    const page = await open('Huge');
    const n = openOnes('Huge').length;
    assert.ok(n > 230, `${n} open`);
    await more(page).click();
    await page.waitForFunction(() => document.querySelectorAll('#main tr.pile-under').length > 0);
    await page.locator('#main .table-wrap').evaluate((x) => { const box = x.classList.contains('wv-grid-scroll') ? x : x.closest('#main'); box.scrollTop = 0; });
    await skip(page).click();
    await page.locator('.wv-toast', { hasText: `Skipped ${n - 1} tasks` }).waitFor({ timeout: 60000 });
    assert.equal(openOnes('Huge').length, 1);
    await page.locator('.wv-toast .wv-toast-action', { hasText: 'Undo' }).last().click();
    await page.locator('.wv-toast', { hasText: 'Restored' }).waitFor({ timeout: 60000 });
    assert.equal(openOnes('Huge').length, n);
    await page.close();
  });

  test('select all leaves out the folded dates, and folding drops them from the selection', async () => {
    const page = await open('Pick', { view: 'grouped' });
    const chosen = () => page.locator('.sel-puck .sel-count').textContent();
    await page.locator('#main thead .sel-box').click();
    assert.match(await chosen(), /^3 /);
    await page.locator('#main thead .sel-box').click();
    await more(page).click();
    await rowsAre(page, 7);
    await page.locator('#main thead .sel-box').click();
    assert.match(await chosen(), /^9 /);
    await more(page).click();
    await rowsAre(page, 1);
    assert.match(await chosen(), /^3 /);
    await page.close();
  });

  test('a view that starts with a system column still shows its piles', async () => {
    s.w.tableView('Pick/Dates first', { from: 'blank', fields: ['Created At', 'Name', 'State'] });
    const id = s.w.getTable('Pick').tableViews.find((v) => v.name === 'Dates first').id;
    s.made.Pick.dates = id;
    const page = await open('Pick', { view: 'dates' });
    assert.equal(await page.locator('#main .pile-more:visible').count(), 1);
    await page.close();
  });

  test('the View pane puts the oldest on top or shows every date, and the view keeps it', async () => {
    const page = await open('Display');
    await page.locator('#main .table-view-btn').click();
    await page.locator('#view-pane .vp-acc[data-section="display"]').click();
    const seg = (label) => page.locator('#view-pane .vp-piles .seg-opt', { hasText: label });
    await seg('Every date').click();
    await rowsAre(page, 7);
    assert.equal(s.w.getTable('Display').tableViews[0].piles, 'off');
    await seg('Oldest on top').click();
    await rowsAre(page, 1);
    assert.match(await page.locator('#main tr.entity-row', { hasText: 'Water the plants' }).locator('td[data-field="Due Date"] input').inputValue(), /Dec 18/);
    await more(page).click();
    await rowsAre(page, 7);
    await skip(page).click();
    await page.locator('.wv-toast', { hasText: 'Skipped 6 tasks' }).waitFor();
    assert.deepEqual(openOnes('Display'), ['2026-12-24'], 'the newest is the one kept, whichever end is on top');
    await page.close();
  });

  test('a board shows one card per pile in its column, and the column still counts every task', async () => {
    for (const [view, phone] of [['board', false], ['loose', false], ['board', true]]) {
      const page = await open('Cards', { view, phone });
      const cards = page.locator('#main .tile', { hasText: 'Water the plants' });
      assert.equal(await cards.count(), 1, view);
      assert.equal(await more(page).textContent(), '6 more');
      assert.match(await page.locator('#main .board-footer').textContent(), /^9 of 9 tasks/, 'the footer counts tasks, not cards');
      if (view === 'board') assert.equal((await page.locator('#main .board-group[data-key="Home"] .list-count').first().textContent()).trim(), '8');
      if (phone) { const box = await more(page).boundingBox(); assert.ok(box.height >= 44, JSON.stringify(box)); }
      await (phone ? more(page).tap() : more(page).click());
      await page.waitForFunction(() => document.querySelectorAll('#main .tile.pile-under').length === 6);
      assert.equal(await page.locator('#dock:not([hidden])').count(), 0, 'the button does not open the card');
      await (phone ? more(page).tap() : more(page).click());
      await page.waitForFunction(() => document.querySelectorAll('#main .tile.pile-under').length === 0);
      assert.deepEqual(page.failures, []);
      await page.close();
    }
    const page = await open('Cards', { view: 'board' });
    await more(page).click();
    await skip(page).click();
    await page.locator('.wv-toast', { hasText: 'Skipped 6 tasks' }).waitFor();
    assert.deepEqual(openOnes('Cards'), ['2026-12-24']);
    await page.locator('.wv-toast .wv-toast-action', { hasText: 'Undo' }).last().click();
    await page.waitForFunction(() => document.querySelector('#main .pile-more')?.textContent === '6 more');
    assert.equal(openOnes('Cards').length, 7);
    await page.close();
  });

  for (const theme of ['light', 'dark']) {
    test(`the pile button reads against its row in ${theme}`, async () => {
      const p = await open('Phone', { theme, phone: true });
      const [ink, paper] = await more(p).evaluate((n) => { const pill = n.querySelector('span'); return [getComputedStyle(pill).color, getComputedStyle(pill).backgroundColor]; });
      assert.notEqual(ink, paper);
      if (process.env.WEAVE_SHOTS) await p.screenshot({ path: `${process.env.WEAVE_SHOTS}/pile-phone-${theme}.png` });
      await p.close();
    });
  }
}
