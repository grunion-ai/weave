import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually, phoneBrowser, phonePage } from './lib/browser.mjs';
import { exerciseSurface, quiet, pointer, centre, aimAt } from './lib/reorder-surfaces.mjs';

let deals, leads, quotes, jobs;
const s = await launch('nav favorites', (weave) => {
  weave.createSpace({ name: 'Sales', icon: 'lucide:briefcase' });
  weave.createSpace({ name: 'Ops' });
  deals = weave.createTable({ space: 'Sales', name: 'Deals' });
  leads = weave.createTable({ space: 'Sales', name: 'Leads' });
  quotes = weave.createTable({ space: 'Sales', name: 'Quotes' });
  jobs = weave.createTable({ space: 'Ops', name: 'Jobs' });
  weave.createEntity(deals, { name: 'Acme' });
}, { nav: 'open' });

if (s) {
  const { base, browser, weave } = s;
  const saved = () => weave.favorites().map((t) => t.name);
  const open = async (hash = '#/', { size = [1280, 800], theme = 'light', before = null } = {}) => {
    const page = await browser.newPage({ viewport: { width: size[0], height: size[1] } });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.stack ?? String(err)));
    await page.addInitScript((t) => { try { localStorage.setItem('weave-theme', t); } catch {} }, theme);
    if (before) await before(page);
    await page.goto(`${base}/${hash}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#nav .nav-favs', { state: 'attached' });
    return { page, errors };
  };
  const favs = (page) => page.$$eval('#nav .nav-favs a.nav-db:not(.wv-reorder-lift)', (as) => as.map((a) => {
    const name = a.querySelector('.nav-db-name').textContent.trim();
    return a.classList.contains('wv-reorder-slot') ? `[${name}]` : name;
  }));
  const favRow = (page, name) => page.locator(`#nav .nav-favs a.nav-db:not(.wv-reorder-lift):has(.nav-db-name:text-is("${name}"))`);
  const treeRow = (page, name) => page.locator(`#nav .nav-tables a.nav-db:has(.nav-db-name:text-is("${name}"))`);
  const star = (page, name) => treeRow(page, name).locator('button.nav-star');
  const said = (page, text) => page.locator('.wv-toast .wv-toast-msg', { hasText: text }).first().waitFor();

  test('with no favorites the top of the nav names the section and says how to fill it', async () => {
    weave.setFavorites([]);
    const { page, errors } = await open();
    try {
      const top = await page.evaluate(() => [...document.querySelector('#nav').children].slice(0, 2).map((n) => n.className.split(' ')[0]));
      assert.deepEqual(top, ['nav-favs', 'nav-sec'], 'Favorites sit above Spaces');
      assert.equal(await page.locator('#nav .nav-favs .nav-sec-title').textContent(), 'Favorites');
      assert.equal(await page.locator('#nav .nav-favs .nav-hint').textContent(), 'Press the star beside a table to keep it here.');
      assert.deepEqual(await favs(page), []);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });

  test('a star on a row adds the table on top, says so with an undo, and the server keeps it for the next browser', async () => {
    weave.setFavorites([]);
    const { page } = await open();
    try {
      await treeRow(page, 'Deals').hover();
      assert.equal(await star(page, 'Deals').getAttribute('aria-label'), 'Add Deals to favorites');
      assert.equal(await star(page, 'Deals').getAttribute('aria-pressed'), 'false');
      await star(page, 'Deals').click();
      await favRow(page, 'Deals').waitFor();
      assert.equal(await star(page, 'Deals').getAttribute('aria-pressed'), 'true');
      assert.equal(await star(page, 'Deals').getAttribute('aria-label'), 'Remove Deals from favorites');
      await said(page, 'Deals is in your favorites.');
      assert.deepEqual(await eventually(saved, ['Deals']), ['Deals']);
      assert.equal(await page.evaluate(() => Object.keys(localStorage).some((k) => /fav/i.test(k))), false, 'nothing about favorites is kept in the browser');
      assert.equal(await page.locator('#nav .nav-favs .nav-hint').count(), 0);
      assert.equal(await treeRow(page, 'Deals').count(), 1, 'the table still shows in its space');

      const next = await open();
      try { assert.deepEqual(await favs(next.page), ['Deals'], 'a fresh browser reads the same list'); } finally { await next.page.close(); }

      await star(page, 'Leads').click();
      await favRow(page, 'Leads').waitFor();
      assert.deepEqual(await favs(page), ['Deals', 'Leads'], 'a new favorite joins at the end');
      await page.locator('.wv-toast', { hasText: 'Leads is in your favorites.' }).locator('.wv-toast-action', { hasText: 'Undo' }).click();
      await page.waitForFunction(() => document.querySelectorAll('#nav .nav-favs a.nav-db').length === 1);
      assert.deepEqual(await eventually(saved, ['Deals']), ['Deals'], 'Undo puts the list back');

      await favRow(page, 'Deals').hover();
      await favRow(page, 'Deals').locator('button.nav-star').click();
      await page.waitForFunction(() => document.querySelectorAll('#nav .nav-favs a.nav-db').length === 0);
      await said(page, 'Deals left your favorites.');
      assert.deepEqual(await eventually(saved, []), []);
    } finally { await page.close(); }
  });

  for (const theme of ['light', 'dark']) {
    test(`a favorite is a 32 px row with a 24 px star, and it is marked current only while its space is closed (${theme})`, async () => {
      weave.setFavorites([deals.id, jobs.id]);
      const { page } = await open(`#/table/${deals.id}`, { theme });
      try {
        await favRow(page, 'Deals').waitFor();
        await treeRow(page, 'Deals').waitFor();
        const m = await page.evaluate(() => {
          const row = document.querySelector('#nav .nav-favs a.nav-db');
          const st = row.querySelector('button.nav-star');
          const off = document.querySelector('#nav .nav-tables a.nav-db button.nav-star[aria-pressed="false"] svg');
          const cs = getComputedStyle(row);
          return {
            h: row.getBoundingClientRect().height, icon: row.querySelector('.nav-icon').getBoundingClientRect().width,
            star: [st.getBoundingClientRect().width, st.getBoundingClientRect().height],
            on: getComputedStyle(st.querySelector('svg')).fill, off: getComputedStyle(off).fill, group: [row.parentElement.getAttribute('role'), document.getElementById(row.parentElement.getAttribute('aria-labelledby'))?.textContent],
            edge: [cs.borderLeftWidth, cs.boxShadow],
            current: [...document.querySelectorAll('#nav a.nav-db[aria-current="page"]')].map((a) => (a.closest('.nav-favs') ? 'favorite' : 'tree')),
            shortcuts: row.getAttribute('aria-keyshortcuts'),
          };
        });
        assert.equal(m.h, 32);
        assert.equal(m.icon, 16);
        assert.deepEqual(m.star, [24, 24]);
        assert.deepEqual([m.on, m.off], ['none', 'none'], 'the star is the same outline on and off, as the mockup draws it; its name and pressed state say which');
        assert.deepEqual(m.group, ['group', 'Favorites'], 'the rows are announced as the Favorites group');
        assert.deepEqual(m.edge, ['0px', 'none'], 'no accent edge');
        assert.deepEqual(m.current, ['tree'], 'with its space open, the tree row is the current one');
        assert.equal(m.shortcuts, 'Alt+ArrowUp Alt+ArrowDown');
        await page.locator('#nav button.nav-space:has(.nav-space-name:text-is("Sales"))').click();
        assert.equal(await favRow(page, 'Deals').getAttribute('aria-current'), 'page', 'with its space closed, the favorite is');
        assert.equal(await favRow(page, 'Deals').evaluate((n) => getComputedStyle(n).fontWeight), '600');
      } finally { await page.close(); }
    });
  }

  const surface = (touch) => ({
    name: `favorites${touch ? ' by touch' : ''}`,
    axis: 'y',
    open: async (page) => {
      weave.setFavorites([deals.id, leads.id, jobs.id]);
      await page.goto(`${base}/#/`, { waitUntil: 'networkidle' });
      await favRow(page, 'Jobs').waitFor();
      await quiet(page);
    },
    handle: (page, key) => favRow(page, key),
    target: (page, key) => favRow(page, key),
    keys: favs,
    saved,
    start: ['Deals', 'Leads', 'Jobs'],
    move: { from: 'Jobs', onto: 'Deals', side: 'before' },
    midway: ['[Jobs]', 'Deals', 'Leads'],
    after: ['Jobs', 'Deals', 'Leads'],
    cancel: { from: 'Jobs', onto: 'Leads', side: 'after' },
  });

  test('favorites sort by dragging with a mouse', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try { await exerciseSurface(page, surface(false)); } finally { await page.close(); }
  });

  test('favorites sort by a long press and drag on a phone', async () => {
    const handset = await phoneBrowser();
    weave.setFavorites([deals.id, leads.id, jobs.id]);
    const page = await phonePage(handset);
    try {
      await page.goto(`${base}/#/table/${deals.id}`, { waitUntil: 'networkidle' });
      await page.click('#main .nav-menu');
      await page.waitForFunction(() => document.querySelector('#app').classList.contains('nav-held'));
      await favRow(page, 'Jobs').waitFor();
      await quiet(page);
      const hand = pointer(page, { touch: true });
      await hand.press(await centre(favRow(page, 'Jobs')));
      assert.equal(await page.locator('.wv-reorder-lift').count(), 0, 'a touch does not lift before the long press');
      await hand.hold();
      await hand.to(await aimAt(favRow(page, 'Deals'), 'before', 'y'));
      await quiet(page);
      assert.deepEqual(await favs(page), ['[Jobs]', 'Deals', 'Leads'], 'the placeholder sits in the landing slot');
      await hand.release();
      assert.deepEqual(await eventually(saved, ['Jobs', 'Deals', 'Leads']), ['Jobs', 'Deals', 'Leads']);
      assert.deepEqual(await eventually(() => favs(page), ['Jobs', 'Deals', 'Leads']), ['Jobs', 'Deals', 'Leads']);
    } finally { await page.close(); }
  });

  test('Alt with the up and down arrows moves a favorite, keeps focus on it and saves the order', async () => {
    weave.setFavorites([deals.id, leads.id, jobs.id]);
    const { page } = await open();
    try {
      await favRow(page, 'Deals').focus();
      await page.keyboard.press('Alt+ArrowDown');
      assert.deepEqual(await eventually(() => favs(page), ['Leads', 'Deals', 'Jobs']), ['Leads', 'Deals', 'Jobs']);
      assert.equal(await page.evaluate(() => document.activeElement?.querySelector('.nav-db-name')?.textContent), 'Deals', 'focus follows the row');
      assert.equal(await page.locator('#sidebar .nav-live').textContent(), 'Deals moved to place 2 of 3.');
      await page.keyboard.press('Alt+ArrowDown');
      await page.keyboard.press('Alt+ArrowDown');
      assert.deepEqual(await eventually(() => favs(page), ['Leads', 'Jobs', 'Deals']), ['Leads', 'Jobs', 'Deals'], 'the last place is the end');
      await page.keyboard.press('Alt+ArrowUp');
      assert.deepEqual(await eventually(saved, ['Leads', 'Deals', 'Jobs']), ['Leads', 'Deals', 'Jobs']);
      await page.keyboard.press('ArrowDown');
      assert.equal(await page.evaluate(() => document.activeElement?.querySelector('.nav-db-name')?.textContent), 'Jobs', 'plain arrows still walk the rows');
    } finally { await page.close(); }
  });

  test('on a phone the star gives way to the table menu, which adds and removes the favorite', async () => {
    const handset = await phoneBrowser();
    weave.setFavorites([]);
    const page = await phonePage(handset);
    try {
      await page.goto(`${base}/#/table/${deals.id}`, { waitUntil: 'networkidle' });
      await page.click('#main .nav-menu');
      await page.waitForFunction(() => document.querySelector('#app').classList.contains('nav-held'));
      assert.equal(await page.locator('#nav button.nav-star:visible').count(), 0, 'no star on a phone row');
      await treeRow(page, 'Leads').locator('.nav-db-menu .dots-btn').tap();
      const row = page.locator('.wv-menu [role="menuitem"]', { hasText: 'Add to favorites' });
      await row.tap();
      assert.deepEqual(await eventually(saved, ['Leads']), ['Leads']);
      if (!(await page.evaluate(() => document.querySelector('#app').classList.contains('nav-held')))) {
        await page.click('#main .nav-menu');
        await page.waitForFunction(() => document.querySelector('#app').classList.contains('nav-held'));
      }
      await favRow(page, 'Leads').waitFor();
      assert.ok((await favRow(page, 'Leads').boundingBox()).height >= 44, 'a favorite is a full touch target');
      await favRow(page, 'Leads').locator('.nav-db-menu .dots-btn').tap();
      await page.locator('.wv-menu [role="menuitem"]', { hasText: 'Remove from favorites' }).tap();
      assert.deepEqual(await eventually(saved, []), []);
    } finally { await page.close(); }
  });

  test('the table menu holds the favorite row with its icon', async () => {
    weave.setFavorites([]);
    const { page } = await open();
    try {
      await treeRow(page, 'Quotes').hover();
      await treeRow(page, 'Quotes').locator('.nav-db-menu .dots-btn').click();
      const row = page.locator('.wv-menu [role="menuitem"]', { hasText: 'Add to favorites' });
      assert.equal(await row.locator('.wv-menu-icon').count(), 1);
      await row.click();
      await favRow(page, 'Quotes').waitFor();
    } finally { await page.close(); }
  });

  test('a favorite that cannot be saved goes back, says why, and Try again saves it', async () => {
    weave.setFavorites([]);
    let fail = true;
    const { page } = await open('#/', {
      before: (p) => p.route(/\/api\/favorites$/, (route) => (fail && route.request().method() === 'PUT' ? route.fulfill({ status: 500, json: { error: 'Internal error', code: 'internal' } }) : route.continue())),
    });
    try {
      await treeRow(page, 'Deals').hover();
      await star(page, 'Deals').click();
      await page.locator('.wv-toast.err').waitFor();
      await said(page, 'Deals was not added to your favorites. The change could not be saved.');
      assert.deepEqual(await favs(page), []);
      assert.equal(await star(page, 'Deals').getAttribute('aria-pressed'), 'false', 'the star is off again');
      assert.deepEqual(saved(), []);
      fail = false;
      await page.locator('.wv-toast .wv-toast-action', { hasText: 'Try again' }).click();
      await favRow(page, 'Deals').waitFor();
      assert.deepEqual(await eventually(saved, ['Deals']), ['Deals']);
    } finally { await page.close(); }
  });

  test('when the list cannot be read the section says so, and the rest of the nav still works', async () => {
    const { page } = await open('#/', {
      before: (p) => p.route(/\/api\/favorites$/, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 500, json: { error: 'Internal error', code: 'internal' } }) : route.continue())),
    });
    try {
      const note = page.locator('#nav .nav-favs .nav-hint');
      assert.equal(await note.textContent(), 'Favorites did not load.');
      assert.equal(await note.getAttribute('role'), 'status');
      assert.equal(await page.locator('#nav button.nav-star').count(), 0, 'no star is offered while the list is unknown');
      assert.equal(await treeRow(page, 'Deals').count(), 1);
    } finally { await page.close(); }
  });

  test('a trashed table leaves the favorites and comes back with a restore; a renamed one shows its new name', async () => {
    weave.setFavorites([leads.id, quotes.id]);
    weave.deleteTable(quotes.id);
    const { page } = await open();
    try {
      assert.deepEqual(await favs(page), ['Leads']);
      weave.restoreTable(quotes.id);
      weave.updateTable(leads.id, { name: 'Prospects' });
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('#nav .nav-favs a.nav-db');
      assert.deepEqual(await favs(page), ['Prospects', 'Quotes']);
    } finally { weave.updateTable(leads.id, { name: 'Leads' }); await page.close(); }
  });
  test('two quick presses keep both favorites, and focus stays in reach after each press', async () => {
    weave.setFavorites([]);
    let hold;
    const gate = new Promise((r) => { hold = r; });
    let first = true;
    const { page } = await open('#/', {
      before: (p) => p.route(/\/api\/favorites$/, async (route) => {
        if (route.request().method() === 'PUT' && first) { first = false; await gate; }
        await route.continue();
      }),
    });
    try {
      await treeRow(page, 'Deals').hover();
      await star(page, 'Deals').click();
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Remove Deals from favorites', 'focus stays on the star that was pressed');
      await treeRow(page, 'Leads').hover();
      await star(page, 'Leads').click();
      hold();
      assert.deepEqual(await eventually(saved, ['Deals', 'Leads']), ['Deals', 'Leads']);
      await page.waitForLoadState('networkidle');
      assert.deepEqual(await favs(page), ['Deals', 'Leads'], 'the first reply does not paint over the second press');
      await favRow(page, 'Deals').hover();
      await favRow(page, 'Deals').locator('button.nav-star').click();
      await page.waitForFunction(() => document.querySelectorAll('#nav .nav-favs a.nav-db').length === 1);
      assert.equal(await page.evaluate(() => document.activeElement?.closest('.nav-favs a.nav-db')?.querySelector('.nav-db-name')?.textContent ?? null), 'Leads', 'after a favorite leaves from the top list, focus moves to its neighbour');
    } finally { hold(); await page.close(); }
  });

  test('a move that cannot be saved goes back, by keyboard and by drag, and says so', async () => {
    weave.setFavorites([deals.id, leads.id, jobs.id]);
    const { page } = await open('#/', {
      before: (p) => p.route(/\/api\/favorites$/, (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 500, json: { error: 'Internal error', code: 'internal' } }) : route.continue())),
    });
    try {
      await favRow(page, 'Deals').focus();
      await page.keyboard.press('Alt+ArrowDown');
      await said(page, 'Deals was not moved. The change could not be saved.');
      assert.deepEqual(await favs(page), ['Deals', 'Leads', 'Jobs']);
      assert.equal(await page.evaluate(() => document.activeElement?.querySelector('.nav-db-name')?.textContent), 'Deals', 'focus stays on the row');
      assert.equal(await page.locator('#sidebar .nav-live').textContent(), 'Deals is back at place 1 of 3.');
      const hand = pointer(page);
      await hand.press(await centre(favRow(page, 'Jobs')));
      await hand.nudge();
      await hand.to(await aimAt(favRow(page, 'Deals'), 'before', 'y'));
      await quiet(page);
      await hand.release();
      await said(page, 'Your favorites were not reordered. The change could not be saved.');
      assert.deepEqual(await eventually(() => favs(page), ['Deals', 'Leads', 'Jobs']), ['Deals', 'Leads', 'Jobs']);
      assert.deepEqual(saved(), ['Deals', 'Leads', 'Jobs']);
    } finally { await page.close(); }
  });

  test('a star changes the list the server holds now, so a table trashed or starred elsewhere since the page loaded neither blocks it nor is lost', async () => {
    weave.setFavorites([leads.id]);
    const { page } = await open();
    try {
      await favRow(page, 'Leads').waitFor();
      weave.deleteTable(leads.id);
      weave.setFavorites([quotes.id]);
      await treeRow(page, 'Deals').hover();
      await star(page, 'Deals').click();
      await said(page, 'Deals is in your favorites.');
      assert.deepEqual(saved(), ['Quotes', 'Deals']);
      assert.deepEqual(await eventually(() => favs(page), ['Quotes', 'Deals']), ['Quotes', 'Deals']);
    } finally { weave.restoreTable(leads.id); await page.close(); }
  });

  test('a refusal that no retry can change says why and offers no Try again', async () => {
    weave.setFavorites([]);
    const { page } = await open('#/', {
      before: (p) => p.route(/\/api\/favorites$/, (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 400, json: { error: 'A person keeps at most 100 favorites', code: 'invalid' } }) : route.continue())),
    });
    try {
      await treeRow(page, 'Deals').hover();
      await star(page, 'Deals').click();
      await said(page, 'Deals was not added to your favorites. A person keeps at most 100 favorites');
      assert.equal(await page.locator('.wv-toast .wv-toast-action', { hasText: 'Try again' }).count(), 0);
      assert.deepEqual(await favs(page), []);
    } finally { await page.close(); }
  });

  test('a double click on a star adds the table once, and opens neither a table nor the rename field', async () => {
    weave.setFavorites([]);
    const { page } = await open();
    try {
      await treeRow(page, 'Jobs').hover();
      await star(page, 'Jobs').dblclick();
      assert.deepEqual(await eventually(saved, ['Jobs']), ['Jobs']);
      assert.equal(await page.evaluate(() => location.hash), '#/', 'the second click does not open the row that moved under the pointer');
      assert.equal(await page.locator('#nav input.nav-inline-add, #nav input.wv-edit').count(), 0);
    } finally { await page.close(); }
  });

}
