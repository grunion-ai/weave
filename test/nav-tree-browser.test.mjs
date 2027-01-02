import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { skeletonDelay } from './lib/feedback.mjs';

const OPEN_KEY = 'weave-open-spaces';
const OLD_KEY = 'weave-folded-spaces';

let deals, runs;
const s = await launch('nav tree', (weave) => {
  weave.createSpace({ name: 'Sales', icon: 'lucide:briefcase' });
  weave.createSpace({ name: 'Ops', icon: 'lucide:settings' });
  weave.createSpace({ name: 'Archive' });
  deals = weave.createTable({ space: 'Sales', name: 'Deals' });
  weave.createTable({ space: 'Sales', name: 'Leads' });
  runs = weave.createTable({ space: 'Ops', name: 'Jobs' });
  weave.createEntity(deals, { name: 'Acme' });
  weave.createEntity(runs, { name: 'Nightly' });
});

if (s) {
  const { base, browser } = s;
  const open = async (hash = '#/', { size = [1280, 800], theme = 'light', init = null, before = null } = {}) => {
    const page = await browser.newPage({ viewport: { width: size[0], height: size[1] }, ...(size[0] < 720 ? { hasTouch: true, isMobile: true } : {}) });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.stack ?? String(err)));
    await page.addInitScript((t) => { try { localStorage.setItem('weave-theme', t); } catch {} }, theme);
    if (init) await page.addInitScript(init);
    if (before) await before(page);
    await page.goto(`${base}/${hash}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#sidebar .nav-system', { state: 'attached' });
    return { page, errors };
  };
  const spaceRow = (page, name) => page.locator(`#nav button.nav-space:has(.nav-space-name:text-is("${name}"))`);
  const expanded = (page) => page.$$eval('#nav button.nav-space', (bs) => Object.fromEntries(bs.map((b) => [b.querySelector('.nav-space-name').textContent, b.getAttribute('aria-expanded')])));
  const tables = (page) => page.$$eval('#nav a.nav-db', (as) => as.map((a) => a.textContent.trim()));
  const focused = (page) => page.evaluate(() => document.activeElement?.closest('#sidebar') ? document.activeElement.textContent.trim() : null);
  const system = (page) => page.locator('#sidebar .nav-system button.nav-space');

  test('every space and System start closed on the home page, and the foot row is gone', async () => {
    const { page, errors } = await open();
    try {
      assert.deepEqual(await expanded(page), { Sales: 'false', Ops: 'false', Archive: 'false' });
      assert.deepEqual(await tables(page), [], 'no table row is listed while its space is closed');
      assert.equal(await system(page).getAttribute('aria-expanded'), 'false', 'System is one closed row');
      assert.equal(await page.locator('#sidebar .nav-system a.nav-db').count(), 0);
      assert.equal(await page.locator('#sidebar .nav-system').getAttribute('role'), 'group');
      assert.equal(await page.locator('#sidebar .nav-system').getAttribute('aria-label'), 'System');
      assert.equal(await page.locator('#sidebar .nav-foot').count(), 0, 'the New space and Templates row is gone');
      assert.equal(await page.locator('#sidebar .nav-caret').count(), 0, 'the arrow sits inside the row');
      assert.equal(await page.locator('#nav').getAttribute('aria-label'), 'Spaces and tables');
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });

  test('only the space you are in starts open, whatever the old remembered state was', async () => {
    const { page } = await open(`#/table/${deals.id}`, { init: `localStorage.setItem(${JSON.stringify(OLD_KEY)}, '[]');` });
    try {
      await page.waitForSelector('#nav a.nav-db');
      assert.deepEqual(await expanded(page), { Sales: 'true', Ops: 'false', Archive: 'false' });
      assert.deepEqual(await tables(page), ['Deals', 'Leads']);
      assert.equal((await page.locator('#nav a.nav-db[aria-current="page"]').textContent()).trim(), 'Deals');
      assert.equal(await page.evaluate((k) => localStorage.getItem(k), OLD_KEY), null, 'the old list of closed spaces is dropped');
    } finally { await page.close(); }
  });

  test('a press opens another space, the browser remembers it, and a closed current space stays closed', async () => {
    const { page } = await open(`#/table/${deals.id}`);
    try {
      await spaceRow(page, 'Ops').click();
      assert.deepEqual(await expanded(page), { Sales: 'true', Ops: 'true', Archive: 'false' });
      assert.equal(await focused(page), 'Ops', 'focus stays on the row that was pressed');
      await spaceRow(page, 'Archive').click();
      assert.equal(await page.locator('#nav .nav-hint').textContent(), 'No tables yet');
      await spaceRow(page, 'Archive').click();
      await spaceRow(page, 'Sales').click();
      assert.deepEqual(await expanded(page), { Sales: 'false', Ops: 'true', Archive: 'false' });
      assert.equal(await spaceRow(page, 'Sales').evaluate((b) => getComputedStyle(b.querySelector('.nav-space-name')).fontWeight), '600', 'the closed space that holds the open table reads bold');
      await page.locator('#nav a.nav-db', { hasText: 'Jobs' }).click();
      await page.waitForFunction(() => document.querySelector('#nav a.nav-db[aria-current="page"]')?.textContent.trim() === 'Jobs');
      assert.equal((await expanded(page)).Sales, 'false', 'Sales stays closed after moving on');
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('#nav a.nav-db');
      assert.deepEqual(await expanded(page), { Sales: 'false', Ops: 'true', Archive: 'false' }, 'the open and closed spaces come back after a reload');
    } finally { await page.close(); }
  });

  for (const theme of ['light', 'dark']) {
    test(`a space is a 32 px row with its arrow on the left and normal letters, tables indent one step (${theme})`, async () => {
      const { page } = await open(`#/table/${deals.id}`, { theme });
      try {
        await page.waitForSelector('#nav a.nav-db');
        const m = await page.evaluate(() => {
          const row = document.querySelector('#nav .nav-space-row');
          const hit = row.querySelector('button.nav-space');
          const kids = [...hit.children].map((c) => c.getBoundingClientRect().left);
          const db = document.querySelector('#nav a.nav-db[aria-current="page"]');
          const cs = getComputedStyle(db);
          return {
            rowH: row.getBoundingClientRect().height, dbH: db.getBoundingClientRect().height,
            upper: getComputedStyle(hit).textTransform, spaceFont: getComputedStyle(hit).fontSize, dbFont: cs.fontSize,
            order: kids.every((x, i) => i === 0 || x > kids[i - 1]), first: hit.firstElementChild.classList.contains('nav-chev'),
            indent: db.querySelector('.nav-icon').getBoundingClientRect().left - hit.querySelector('.nav-icon').getBoundingClientRect().left,
            edge: [cs.borderLeftWidth, cs.borderRightWidth, cs.boxShadow], bg: cs.backgroundColor, weight: cs.fontWeight,
            radius: parseFloat(cs.borderTopLeftRadius),
            icons: [hit.querySelector('.nav-icon'), db.querySelector('.nav-icon'), hit.querySelector('.nav-chev')].map((n) => n.getBoundingClientRect().width),
            acts: [row.querySelector('.nav-add-table'), row.querySelector('.nav-space-menu .dots-btn'), db.querySelector('.nav-db-menu .dots-btn'), document.querySelector('#nav .nav-new')].map((n) => n.getBoundingClientRect().height),
            pad: [getComputedStyle(hit).paddingLeft, getComputedStyle(hit).paddingRight],
          };
        });
        assert.equal(m.rowH, 32);
        assert.equal(m.dbH, 32);
        assert.equal(m.upper, 'none');
        assert.equal(m.spaceFont, m.dbFont, 'a space is set in the same letters as a table');
        assert.ok(m.first && m.order, 'arrow, then icon, then name');
        assert.equal(m.indent, 20, 'a table sits one step in from its space');
        assert.deepEqual(m.edge, ['0px', '0px', 'none'], 'the selected row has no accent edge');
        assert.notEqual(m.bg, 'rgba(0, 0, 0, 0)', 'the selected row is filled');
        assert.equal(m.weight, '600');
        assert.ok(m.radius > 0);
        assert.deepEqual(m.icons, [16, 16, 16], 'space icon, table icon and arrow are 16 px');
        assert.deepEqual(m.acts, [24, 24, 24, 24], 'the row plus, both row menus and the Spaces plus are 24 px');
        assert.deepEqual(m.pad, ['0px', '0px'], 'the row button carries no padding of its own');
      } finally { await page.close(); }
    });
  }

  test('the rows hold still when you go to a table in another space', async () => {
    const { page } = await open(`#/table/${deals.id}`);
    try {
      await spaceRow(page, 'Ops').click();
      const jobs = page.locator('#nav a.nav-db', { hasText: 'Jobs' });
      const before = (await jobs.boundingBox()).y;
      await jobs.click();
      await page.waitForSelector('#nav a.nav-db[aria-current="page"]:has-text("Jobs")');
      assert.equal((await jobs.boundingBox()).y, before, 'the row you pressed is still under the pointer');
      assert.equal((await expanded(page)).Sales, 'true', 'the space you came from stays open');
      assert.deepEqual(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), OPEN_KEY).then((ids) => ids.length), 1, 'and only the space you opened is remembered');
      await page.reload({ waitUntil: 'networkidle' });
      assert.deepEqual(await expanded(page), { Sales: 'false', Ops: 'true', Archive: 'false' }, 'a new visit starts with the space you are in');
    } finally { await page.close(); }
  });

  test('two tabs keep what the other one opened', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const [one, two] = [await context.newPage(), await context.newPage()];
      for (const page of [one, two]) { await page.goto(`${base}/#/`, { waitUntil: 'networkidle' }); await page.waitForSelector('#nav button.nav-space'); }
      await spaceRow(one, 'Sales').click();
      await spaceRow(two, 'Ops').click();
      await one.reload({ waitUntil: 'networkidle' });
      assert.deepEqual(await expanded(one), { Sales: 'true', Ops: 'true', Archive: 'false' });
    } finally { await context.close(); }
  });

  test('on a wide touch screen a row is as tall as its buttons and a long name stops before them', async () => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 1024 }, hasTouch: true, isMobile: true });
    try {
      const page = await context.newPage();
      await page.goto(`${base}/#/table/${deals.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#nav a.nav-db');
      const rows = await page.$$eval('#nav .nav-space-row, #nav .nav-db', (ns) => ns.map((n) => n.getBoundingClientRect().height));
      assert.ok(rows.every((h) => h >= 44), `every row takes a finger: ${rows}`);
      const over = await page.$$eval('#nav .nav-space-row', (ns) => ns.map((n) => { const name = n.querySelector('.nav-space-name'); name.textContent = 'A space with a name that is much longer than the sidebar is wide'; const first = [...n.querySelectorAll('.nav-acts button')].find((b) => b.getClientRects().length); return name.getBoundingClientRect().right - first.getBoundingClientRect().left; }));
      assert.ok(over.every((by) => by <= 0), `no name runs under a button: ${over}`);
      await page.locator('#nav button.nav-space').nth(1).tap();
      const tapped = await page.$eval('#nav .nav-group:nth-of-type(3) .nav-space-row, #nav .nav-space-row:focus-within', (n) => { const name = n.querySelector('.nav-space-name'); name.textContent = 'A space with a name that is much longer than the sidebar is wide'; const first = [...n.querySelectorAll('.nav-acts button')].find((b) => b.getClientRects().length); return { focused: n.matches(':focus-within'), by: name.getBoundingClientRect().right - first.getBoundingClientRect().left }; });
      assert.ok(tapped.focused && tapped.by <= 0, `nor after a tap on the row: ${JSON.stringify(tapped)}`);
    } finally { await context.close(); }
  });

  test('arrow keys, Home, End, Enter and Space work the tree, and focus returns to the row that closed', async () => {
    const { page } = await open();
    try {
      await spaceRow(page, 'Sales').focus();
      await page.keyboard.press('ArrowDown');
      assert.equal(await focused(page), 'Ops');
      await page.keyboard.press('ArrowUp');
      assert.equal(await focused(page), 'Sales');
      await page.keyboard.press('ArrowRight');
      assert.equal((await expanded(page)).Sales, 'true', 'Right opens a closed space');
      assert.equal(await focused(page), 'Sales');
      await page.keyboard.press('ArrowRight');
      assert.equal(await focused(page), 'Deals', 'Right on an open space moves to its first table');
      await page.keyboard.press('ArrowDown');
      assert.equal(await focused(page), 'Leads');
      await page.keyboard.press('ArrowLeft');
      assert.equal(await focused(page), 'Sales', 'Left on a table moves to its space');
      await page.keyboard.press('ArrowLeft');
      assert.equal((await expanded(page)).Sales, 'false', 'Left closes an open space');
      assert.equal(await focused(page), 'Sales', 'focus stays on the row that closed');
      await page.keyboard.press('End');
      assert.equal(await focused(page), 'System');
      await page.keyboard.press('Home');
      assert.equal(await focused(page), 'Sales');
      await page.keyboard.press('Enter');
      assert.equal((await expanded(page)).Sales, 'true');
      await page.keyboard.press('Space');
      assert.equal((await expanded(page)).Sales, 'false');
      assert.equal(await focused(page), 'Sales');
    } finally { await page.close(); }
  });

  test('one plus beside Spaces holds New space and Templates', async () => {
    const { page } = await open();
    try {
      const plus = page.locator('#nav .nav-sec button.nav-new');
      assert.equal(await page.locator('#nav .nav-sec .nav-sec-title').textContent(), 'Spaces');
      assert.equal(await page.locator('#sidebar :is(h1, h2, h3, h4, h5, h6)').count(), 0, 'the nav adds no heading to the page outline');
      assert.equal(await plus.getAttribute('aria-label'), 'New space or template');
      assert.equal(await plus.getAttribute('aria-haspopup'), 'menu');
      await plus.click();
      const items = page.locator('.wv-menu [role="menuitem"]');
      assert.deepEqual((await items.allTextContents()).map((t) => t.trim()), ['New space', 'Templates'], 'New group arrives with groups');
      assert.equal(await items.locator('.wv-menu-icon').count(), 2, 'each row leads with its icon');
      await items.filter({ hasText: 'New space' }).click();
      const input = page.locator('#nav input.nav-inline-add');
      assert.equal(await input.getAttribute('placeholder'), 'New space name');
      await input.fill('Finance');
      await input.press('Enter');
      await spaceRow(page, 'Finance').waitFor();
      assert.equal((await expanded(page)).Finance, 'true', 'the new space opens');
      await plus.click();
      await page.locator('.wv-menu [role="menuitem"]', { hasText: 'Templates' }).click();
      await page.waitForFunction(() => location.hash === '#/templates');
    } finally { await page.close(); }
  });

  test('System opens on a press and stays open after a reload', async () => {
    const { page } = await open();
    try {
      await system(page).click();
      assert.equal(await system(page).getAttribute('aria-expanded'), 'true');
      const rows = await page.locator('#sidebar .nav-system a.nav-db').allTextContents();
      for (const name of ['Workflows', 'Activity', 'Trash']) assert.ok(rows.map((r) => r.trim()).includes(name), `${name} is listed: ${rows}`);
      assert.equal(await focused(page), 'System');
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('#sidebar .nav-system a.nav-db');
      assert.equal(await system(page).getAttribute('aria-expanded'), 'true');
    } finally { await page.close(); }
  });

  test('the space page and New table sit in the space menu', async () => {
    const { page } = await open();
    try {
      await spaceRow(page, 'Sales').hover();
      await page.locator('#nav .nav-group:has(.nav-space-name:text-is("Sales")) .nav-space-menu .dots-btn').click();
      const labels = (await page.locator('.wv-menu [role="menuitem"]').allTextContents()).map((t) => t.trim());
      assert.ok(labels.includes('New table') && labels.includes('Open space page'), `the menu lists both: ${labels}`);
      await page.locator('.wv-menu [role="menuitem"]', { hasText: 'Open space page' }).click();
      await page.waitForFunction(() => location.hash.startsWith('#/space/'));
    } finally { await page.close(); }
  });

  for (const theme of ['light', 'dark']) {
    test(`on a phone every row is a full touch target and the row plus gives way to the menu (${theme})`, async () => {
      const { page } = await open(`#/table/${deals.id}`, { size: [390, 844], theme });
      try {
        await page.click('#main .nav-menu');
        await page.waitForFunction(() => document.querySelector('#app').classList.contains('nav-held'));
        const m = await page.evaluate(() => {
          const h = (sel) => [...document.querySelectorAll(sel)].map((n) => Math.round(n.getBoundingClientRect().height));
          const shown = (sel) => [...document.querySelectorAll(sel)].filter((n) => n.getClientRects().length && getComputedStyle(n).opacity !== '0').length;
          const tops = [...document.querySelectorAll('#nav .nav-group')].map((g) => g.getBoundingClientRect());
          return { gaps: tops.slice(1).map((r, i) => Math.round(r.top - tops[i].bottom)), spaces: h('#nav .nav-space-row'), dbs: h('#nav a.nav-db'), sys: h('#sidebar .nav-system .nav-space-row'), plus: h('#nav .nav-new'), add: shown('#nav .nav-add-table'), dots: shown('#nav .nav-space-menu .dots-btn'), rows: document.querySelectorAll('#nav .nav-space-row').length, wide: document.documentElement.scrollWidth > innerWidth };
        });
        for (const v of [...m.spaces, ...m.dbs, ...m.sys, ...m.plus]) assert.ok(v >= 44, `rows are at least 44 px tall: ${JSON.stringify(m)}`);
        assert.ok(m.gaps.every((g) => g === 0), `rows follow each other with no gap: ${JSON.stringify(m.gaps)}`);
        assert.equal(m.add, 0, 'the plus on a space row is not shown on a phone');
        assert.ok(m.rows >= 3 && m.dots === m.rows, `every space shows its menu: ${JSON.stringify(m)}`);
        assert.equal(m.wide, false);
      } finally { await page.close(); }
    });
  }

  test('a workspace with no spaces says so and offers New space and a template', async () => {
    const { page } = await open('#/', {
      before: (p) => p.route(/\/schema(\?.*)?$/, async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, json: (await res.json()).filter((sp) => sp.system) });
      }),
    });
    try {
      const blank = page.locator('#nav .nav-blank');
      assert.equal(await blank.locator('.nav-blank-title').textContent(), 'No spaces yet');
      assert.deepEqual((await blank.locator('button, a').allTextContents()).map((t) => t.trim()), ['New space', 'Start from a template']);
      assert.equal(await page.locator('#nav .nav-sec button.nav-new').count(), 1);
      await blank.locator('button', { hasText: 'New space' }).click();
      assert.equal(await page.locator('#nav input.nav-inline-add').count(), 1);
      assert.equal(await page.locator('#nav .nav-blank').count(), 0, 'the name field takes the place of the empty note');
    } finally { await page.close(); }
  });

  test('a nav whose spaces arrive inside the skeleton delay never says it is busy (Issue #2233)', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.addInitScript(() => {
        window.__navBusy = [];
        new MutationObserver(() => {
          const nav = document.querySelector('#nav');
          if (nav?.getAttribute('aria-busy') === 'true' && window.__navBusy.length === 0) window.__navBusy.push(performance.now());
        }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy'] });
      });
      await page.goto(`${base}/#/`);
      await page.waitForSelector('#nav button.nav-space');
      const early = (await page.evaluate(() => window.__navBusy)).filter((ms) => ms < skeletonDelay());
      assert.deepEqual(early, []);
    } finally { await page.close(); }
  });

  test('the nav says it is loading until spaces arrive', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.route(/\/schema(\?.*)?$/, async (route) => { await gate; await route.continue(); });
      await page.goto(`${base}/#/`);
      await page.waitForSelector('#nav[aria-busy="true"]');
      assert.equal(await page.locator('#nav .nav-hush').textContent(), 'Loading spaces and tables');
      assert.equal(await page.locator('#nav .nav-bone').count(), 10);
      assert.equal(await page.locator('#sidebar .nav-system').count(), 0);
      release();
      await page.waitForSelector('#nav button.nav-space');
      assert.equal(await page.locator('#nav').getAttribute('aria-busy'), null);
      assert.equal(await page.locator('#nav .nav-bone').count(), 0);
    } finally { release(); await page.close(); }
  });

  test('a space keeps the state you set when the browser cannot save it, and says so inside the nav', async () => {
    const { page, errors } = await open('#/', {
      init: `const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === ${JSON.stringify(OPEN_KEY)}) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); };`,
    });
    try {
      await spaceRow(page, 'Ops').click();
      await page.waitForTimeout(400);
      assert.equal((await expanded(page)).Ops, 'true', 'the row does not flip back');
      const note = page.locator('#nav .nav-unsaved');
      assert.equal(await note.getAttribute('role'), 'status');
      assert.equal(await note.textContent(), 'This browser cannot remember open spaces.');
      assert.equal(await page.locator('.toast, .wv-toast').count(), 0, 'no notice floats over the page');
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
  test('Rename in the space menu renames the space in place', async () => {
    const { page } = await open();
    try {
      await spaceRow(page, 'Archive').hover();
      await page.locator('#nav .nav-group:has(.nav-space-name:text-is("Archive")) .nav-space-menu .dots-btn').click();
      const rows = page.locator('.wv-menu [role="menuitem"]');
      for (const label of ['New table', 'Open space page', 'Rename']) assert.equal(await rows.filter({ hasText: label }).locator('.wv-menu-icon').count(), 1, `${label} leads with its icon`);
      await rows.filter({ hasText: 'Rename' }).click();
      const input = page.locator('#nav input.nav-inline-add');
      assert.equal(await input.inputValue(), 'Archive');
      assert.equal(await input.getAttribute('placeholder'), 'Space name');
      await input.fill('Vault');
      await input.press('Enter');
      await spaceRow(page, 'Vault').waitFor();
      assert.equal(await spaceRow(page, 'Archive').count(), 0);
    } finally { await page.close(); }
  });

  test('the new space field is in view when the nav is longer than the window, and a visited space is not remembered as opened', async () => {
    const { page } = await open(`#/table/${deals.id}`, { size: [1280, 330] });
    try {
      await page.waitForSelector('#nav a.nav-db');
      await spaceRow(page, 'Ops').click();
      assert.equal(await page.evaluate((k) => localStorage.getItem(k), OPEN_KEY).then((v) => JSON.parse(v).length), 1, 'only the space the person opened is saved, not the one the page opened');
      assert.ok(await page.evaluate(() => { const n = document.querySelector('#nav'); return n.scrollHeight > n.clientHeight; }), 'the nav overflows');
      await page.locator('#nav .nav-new').click();
      await page.locator('.wv-menu [role="menuitem"]', { hasText: 'New space' }).click();
      const input = page.locator('#nav input.nav-inline-add');
      await input.waitFor();
      await page.waitForFunction(() => document.activeElement?.matches('#nav input.nav-inline-add'));
      const seen = await page.evaluate(() => {
        const box = document.querySelector('#nav').getBoundingClientRect();
        const r = document.querySelector('#nav input.nav-inline-add').getBoundingClientRect();
        return { ok: r.top >= box.top - 1 && r.bottom <= box.bottom + 1, field: [r.top, r.bottom], nav: [box.top, box.bottom] };
      });
      assert.ok(seen.ok, `the field sits inside the visible part of the nav: ${JSON.stringify(seen)}`);
      await page.keyboard.press('Escape');
    } finally { await page.close(); }
  });

  test('a rename is kept when focus leaves the field', async () => {
    const { page } = await open();
    try {
      await spaceRow(page, 'Ops').hover();
      await page.locator('#nav .nav-group:has(.nav-space-name:text-is("Ops")) .nav-space-menu .dots-btn').click();
      await page.locator('.wv-menu [role="menuitem"]', { hasText: 'Rename' }).click();
      await page.locator('#nav input.nav-inline-add').fill('Operations');
      await page.locator('#search-btn').focus();
      await spaceRow(page, 'Operations').waitFor();
    } finally { await page.close(); }
  });

  test('Escape, or a redraw while someone types, drops a rename instead of saving the half-typed name', async () => {
    const { page } = await open();
    const writes = [];
    page.on('request', (r) => { if (r.method() !== 'GET') writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
    const rename = async (typed) => {
      await spaceRow(page, 'Sales').hover();
      await page.locator('#nav .nav-group:has(.nav-space-name:text-is("Sales")) .nav-space-menu .dots-btn').click();
      await page.locator('.wv-menu [role="menuitem"]', { hasText: 'Rename' }).click();
      const input = page.locator('#nav input.nav-inline-add');
      await page.waitForFunction(() => document.activeElement?.matches('#nav input.nav-inline-add'));
      await input.fill(typed);
      return input;
    };
    try {
      const input = await rename('Sal');
      await input.press('Escape');
      await spaceRow(page, 'Sales').waitFor();
      await rename('Sale');
      await page.evaluate(() => renderNav());
      await spaceRow(page, 'Sales').waitFor();
      await page.waitForLoadState('networkidle');
      assert.deepEqual(writes.filter((w) => w.includes('/spaces')), [], 'nothing is saved');
      assert.equal(await spaceRow(page, 'Sales').count(), 1);
    } finally { await page.close(); }
  });

}
