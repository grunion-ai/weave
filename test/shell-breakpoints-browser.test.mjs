import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, styleOf } from './lib/browser.mjs';
import { DESKTOP_MIN, DOCK_TUCK_MAX, PHONE_MAX, TRAY_SHOWN_MIN, WIDTH } from './lib/viewports.mjs';

let tasks, row, errands;
const rows = [];
const s = await launch('shell breakpoints', (weave) => {
  weave.createSpace({ name: 'Backlog', icon: 'lucide:list-checks' });
  tasks = weave.createTable({ space: 'Backlog', name: 'Tasks', icon: 'lucide:square-check' });
  row = weave.createEntity(tasks, { name: 'AMEX CC Migration' });
  errands = weave.createTable({ space: 'Backlog', name: 'Errands' });
  weave.addField(errands, { name: 'State', type: 'select', config: { options: ['In Progress', 'Done'] } });
  for (const name of ['Drop off the parcel at the depot before the van is due back, then collect the spare keys from the front desk', 'Collect the keys', 'Book the van']) rows.push(weave.createEntity(errands, { name, values: { State: 'In Progress' } }));
  weave.tableView(`${errands.id}/Standard`, { fields: ['Name', 'State'], widths: { Name: 320 } });
});

if (s) {
  const { base, browser } = s;
  const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const shell = (page) => page.evaluate(() => {
    const seen = (e) => !!e && e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden';
    const menu = document.querySelector('#main .view-header .nav-menu');
    return {
      tray: seen(document.querySelector('#sidebar')),
      collapsed: document.querySelector('#app').classList.contains('nav-collapsed'),
      trayButton: seen(menu),
      trayButtonWidth: menu ? Math.round(menu.getBoundingClientRect().width) : 0,
      workspaceCrumb: seen(document.querySelector('#main .view-header .crumb-k-ws')),
      crumbHeight: Math.round([...document.querySelectorAll('#main .view-header :is(.record-back, .crumb-path > .crumb-slot:last-child > .crumb-item)')].find(seen).getBoundingClientRect().height),
      rowHeight: Math.round(document.querySelector('#main .view-header .crumb-row').getBoundingClientRect().height),
      pref: localStorage.getItem('weave-nav-collapsed'),
    };
  });
  const open = async (width) => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(`${base}/#/entity/${row.id}`, { waitUntil: 'networkidle' });
    await page.locator('#main .view-header :is(.record-back, .crumb-path > .crumb-slot:last-child > .crumb-item)').filter({ visible: true }).first().waitFor();
    await settle(page);
    return page;
  };
  const resize = async (page, width) => { await page.setViewportSize({ width, height: 900 }); await settle(page); };

  test('phone format applies below 720 px and desktop format from 720 px up (Feature #379)', async () => {
    const page = await open(PHONE_MAX);
    try {
      const phone = await shell(page);
      assert.equal(phone.tray, false, 'no nav tray in phone format');
      assert.equal(phone.workspaceCrumb, false, 'phone format drops the workspace crumb');
      assert.equal(phone.crumbHeight, 36, 'crumbs are 36px chips in phone format');
      assert.equal(phone.trayButtonWidth, 44, 'the navigation button is a 44px target');
      assert.equal(await page.evaluate(() => matchMedia('(max-width: 719px)').matches), true);
      await page.addStyleTag({ content: '#main .view-header .nav-menu.held { min-width: 44px !important; }' });
      await page.evaluate(() => {
        const menu = document.querySelector('#main .view-header .nav-menu');
        menu.classList.add('held');
        addEventListener('resize', () => setTimeout(() => menu.classList.remove('held'), 300), { once: true });
      });
      await resize(page, DESKTOP_MIN);
      await page.waitForFunction(() => {
        const menu = document.querySelector('#main .view-header .nav-menu');
        return !!menu && menu.getBoundingClientRect().width < 44 && menu.getAnimations().every((a) => a.playState !== 'running');
      }, null, { timeout: 5000 }).catch(() => {});
      const desk = await shell(page);
      assert.equal(desk.workspaceCrumb, true, 'desktop format shows the workspace crumb');
      assert.ok(desk.crumbHeight < 36, `desktop crumbs are text, not chips: ${desk.crumbHeight}px`);
      assert.ok(desk.trayButtonWidth < 44, `the tray button is desktop sized: ${desk.trayButtonWidth}px`);
    } finally { await page.close(); }
  });

  test('each of two side-by-side windows on a 14-inch laptop gets desktop format with the tray hidden (Feature #379)', async () => {
    const page = await open(WIDTH.halfLaptop);
    try {
      const half = await shell(page);
      assert.equal(half.workspaceCrumb, true, 'a half-screen window shows the desktop crumbs');
      assert.ok(half.crumbHeight < 36, `desktop crumbs are text, not chips: ${half.crumbHeight}px`);
      assert.ok(half.trayButtonWidth < 44, `the tray button is desktop sized: ${half.trayButtonWidth}px`);
      assert.equal(half.tray, false, 'the tray hides on its own');
      assert.equal(half.collapsed, true, 'through the collapsed state');
      assert.ok(!half.pref, 'and leaves the saved preference alone');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the page does not scroll sideways');
      await page.click('#main .view-header .nav-menu');
      await settle(page);
      assert.equal((await shell(page)).tray, true, 'the tray button shows the tray beside the page');
    } finally { await page.close(); }
  });

  test('the nav tray hides on its own below 1200 px, keeps its toggle, and returns at 1200 px (Feature #377)', async () => {
    const page = await open(1400);
    try {
      const wide = await shell(page);
      assert.equal(wide.tray, true, 'the tray shows on a wide window');
      assert.equal(wide.trayButton, false, 'and the header carries no tray button');
      await resize(page, 1199);
      const tight = await shell(page);
      assert.equal(tight.tray, false, 'the tray hides below 1200px');
      assert.equal(tight.collapsed, true, 'through the same collapsed state the toggle uses');
      assert.equal(tight.trayButton, true, 'and the header shows the tray button');
      assert.ok(!tight.pref, `hiding on its own does not rewrite the saved preference: ${tight.pref}`);
      await page.click('#main .view-header .nav-menu');
      await settle(page);
      const shown = await shell(page);
      assert.equal(shown.tray, true, 'the tray button still shows the tray');
      assert.ok(shown.rowHeight <= tight.rowHeight + 1, `and the header stays on one row: ${shown.rowHeight} vs ${tight.rowHeight}`);
      assert.ok(!shown.pref, 'a choice made in a tight window stays out of the saved preference');
      await resize(page, 1100);
      await resize(page, 1200);
      assert.equal((await shell(page)).tray, true, 'the tray returns at 1200px');
    } finally { await page.close(); }
  });

  test('a tray the user hid stays hidden at every desktop width (Feature #377)', async () => {
    const page = await open(1400);
    try {
      await page.click('#nav-collapse');
      await settle(page);
      assert.equal((await shell(page)).pref, '1');
      await resize(page, 1100);
      await resize(page, 1400);
      const back = await shell(page);
      assert.equal(back.tray, false, 'the saved preference wins on a wide window');
      assert.equal(back.pref, '1');
    } finally { await page.close(); }
  });

  const HAND = '#main .view-header .nav-menu';
  const openTable = async (width, { at = '', pref = null, ready = '#main tr.entity-row' } = {}) => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.addInitScript((saved) => {
      if (saved !== null && localStorage.getItem('weave-nav-collapsed') === null) localStorage.setItem('weave-nav-collapsed', saved);
      window.trayLog = [];
      document.addEventListener('DOMContentLoaded', () => {
        const app = document.querySelector('#app');
        let was = window.trayStartsHidden = app.classList.contains('nav-collapsed');
        new MutationObserver(() => {
          const now = app.classList.contains('nav-collapsed');
          if (now === was) return;
          was = now;
          window.trayLog.push(now ? 'hidden' : 'shown');
        }).observe(app, { attributes: true, attributeFilter: ['class'] });
      });
    }, pref);
    await page.goto(`${base}/#/table/${errands.id}${at}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(ready);
    await settle(page);
    return page;
  };
  const dockRow = async (page, i) => {
    await page.click(`#main tr[data-eid="${rows[i].id}"] a.open-link`);
    await page.waitForSelector(`#dock[data-eid="${rows[i].id}"]:not([hidden]) .view-header`);
    await settle(page);
  };
  const undock = async (page) => {
    await page.click('#dock .dock-close');
    await page.waitForSelector('#dock', { state: 'hidden' });
    await settle(page);
  };
  const tray = (page) => page.evaluate(() => !document.querySelector('#app').classList.contains('nav-collapsed') && document.querySelector('#sidebar').getBoundingClientRect().width > 0);
  const docked = (page, i) => page.waitForSelector(`#dock[data-eid="${rows[i].id}"]:not([hidden]) .view-header`);
  const pref = (page) => page.evaluate(() => localStorage.getItem('weave-nav-collapsed'));
  const flips = (page) => page.evaluate(() => window.trayLog.splice(0));

  for (const width of [TRAY_SHOWN_MIN, 1280, DOCK_TUCK_MAX]) {
    test(`at ${width} px a docked record tucks the tray away, and closing it brings the tray back (Feature #414)`, async () => {
      const page = await openTable(width);
      try {
        assert.equal(await tray(page), true, 'the tray shows while no record is open');
        await dockRow(page, 0);
        assert.equal(await tray(page), false, 'the tray makes room for the record');
        assert.equal(await page.locator('#app.nav-collapsed').count(), 1, 'through the same collapsed state the toggle uses');
        assert.equal(await styleOf(page.locator(HAND), 'width', '28px'), '28px', 'so the tray button slides in at the head of the row');
        assert.ok(!await pref(page), 'and the saved preference is left alone');
        assert.equal(await page.evaluate(() => document.querySelector('#main').getBoundingClientRect().x), 8, 'the table starts at the window edge');
        const state = await page.evaluate((id) => {
          const chip = document.querySelector(`tr[data-eid="${id}"] td[data-field="State"] .chip-trigger, tr[data-eid="${id}"] td[data-field="State"] .k`).getBoundingClientRect();
          return { width: Math.round(chip.width), inView: Math.round(Math.min(chip.right, document.querySelector('#main .table-wrap').getBoundingClientRect().right) - chip.left) };
        }, rows[0].id);
        assert.ok(state.width > 0 && state.inView === state.width, `the State chip is in view whole: ${JSON.stringify(state)}`);
        await undock(page);
        assert.equal(await tray(page), true, 'the tray is back');
        assert.ok(!await pref(page), 'and still nothing is saved');
      } finally { await page.close(); }
    });
  }

  test(`at ${DOCK_TUCK_MAX + 1} px a docked record leaves the tray where it is (Feature #414)`, async () => {
    const page = await openTable(DOCK_TUCK_MAX + 1);
    try {
      await dockRow(page, 0);
      assert.equal(await tray(page), true);
      assert.deepEqual(await flips(page), []);
    } finally { await page.close(); }
  });

  test('a tray the user hid is hidden again once the record closes, even after they opened it beside the record (Feature #414)', async () => {
    const page = await openTable(1280, { pref: '1' });
    try {
      assert.equal(await tray(page), false);
      await dockRow(page, 0);
      assert.equal(await tray(page), false);
      await page.click(HAND);
      await settle(page);
      assert.equal(await tray(page), true, 'the tray button shows it beside the record');
      assert.equal(await pref(page), '1', 'as a choice for this record, not the saved one');
      await undock(page);
      assert.equal(await tray(page), false, 'the tray goes back to hidden');
      assert.equal(await pref(page), '1');
    } finally { await page.close(); }
  });

  test('a tray opened by hand beside a record stays for the next record and through a redraw, and a later record tucks it again (Feature #414)', async () => {
    const page = await openTable(1280);
    try {
      await dockRow(page, 0);
      await page.click(HAND);
      await settle(page);
      await flips(page);
      await dockRow(page, 1);
      assert.equal(await tray(page), true, 'the next record keeps it open');
      await page.evaluate(() => route());
      await page.waitForSelector(`#dock[data-eid="${rows[1].id}"]:not([hidden]) .view-header`);
      await settle(page);
      assert.equal(await tray(page), true, 'so does the page drawing itself again');
      assert.deepEqual(await flips(page), [], 'and it never left the screen in between');
      await undock(page);
      assert.equal(await tray(page), true);
      assert.ok(!await pref(page), 'nothing is saved');
      await dockRow(page, 2);
      assert.equal(await tray(page), false, 'a record opened after that tucks it away again');
    } finally { await page.close(); }
  });

  test('hiding the tray by hand beside a record tucks it for that record only (Feature #414)', async () => {
    const page = await openTable(1280);
    try {
      await dockRow(page, 0);
      await page.click(HAND);
      await settle(page);
      await page.click('#nav-collapse');
      await settle(page);
      assert.equal(await tray(page), false);
      await dockRow(page, 1);
      assert.equal(await tray(page), false);
      await undock(page);
      assert.equal(await tray(page), true, 'the tray comes back with the table');
      assert.ok(!await pref(page));
    } finally { await page.close(); }
  });

  test('stepping between records, a redraw and Back never show the tray for a moment (Feature #414)', async () => {
    const page = await openTable(1280);
    try {
      await dockRow(page, 0);
      assert.deepEqual(await flips(page), ['hidden'], 'one change when the first record opens');
      await dockRow(page, 1);
      await dockRow(page, 2);
      await page.evaluate(() => route());
      await page.waitForSelector(`#dock[data-eid="${rows[2].id}"]:not([hidden]) .view-header`);
      await page.evaluate((hash) => { location.hash = hash; }, `#/table/${errands.id}?e=${rows[0].id}`);
      await page.waitForSelector(`#dock[data-eid="${rows[0].id}"]:not([hidden]) .view-header`);
      await page.goBack();
      await page.waitForSelector(`#dock[data-eid="${rows[2].id}"]:not([hidden]) .view-header`);
      await settle(page);
      assert.deepEqual(await flips(page), []);
      await undock(page);
      assert.equal(await tray(page), true);
    } finally { await page.close(); }
  });

  test('resizing across 1440 px with a record docked settles as opening at that width does (Feature #414)', async () => {
    const page = await openTable(1500);
    try {
      await dockRow(page, 0);
      assert.equal(await tray(page), true, 'a wide window has room for all three');
      await resize(page, DOCK_TUCK_MAX);
      assert.equal(await tray(page), false, 'narrowing tucks it');
      await resize(page, DOCK_TUCK_MAX + 1);
      assert.equal(await tray(page), true, 'widening brings it back');
      await resize(page, 1300);
      await page.click(HAND);
      await settle(page);
      await resize(page, 1500);
      await resize(page, 1300);
      assert.equal(await tray(page), true, 'a tray opened by hand stays open while the record does, whatever the window does');
      await undock(page);
      await resize(page, 1500);
      assert.equal(await tray(page), true);
      assert.ok(!await pref(page));
    } finally { await page.close(); }
  });

  test('below 1200 px a docked record changes nothing about the tray (Feature #414)', async () => {
    const page = await openTable(1180);
    try {
      assert.equal(await tray(page), false, 'the tray hides there on its own');
      await page.click(HAND);
      await settle(page);
      await flips(page);
      await dockRow(page, 0);
      await undock(page);
      assert.deepEqual(await flips(page), [], 'a tray shown by hand stays through opening and closing a record');
      await resize(page, 1250);
      await resize(page, 1180);
      await dockRow(page, 0);
      await flips(page);
      await resize(page, 1250);
      assert.equal(await tray(page), false, 'past 1200 px the record keeps it tucked');
      assert.deepEqual(await flips(page), [], 'without showing it for a moment');
      await undock(page);
      assert.equal(await tray(page), true);
      assert.ok(!await pref(page));
    } finally { await page.close(); }
  });

  test('an address with a docked record opens with the tray already tucked, and a record that is gone brings it back (Feature #414)', async () => {
    const page = await openTable(1280, { at: `?e=${rows[0].id}` });
    try {
      await page.waitForSelector(`#dock[data-eid="${rows[0].id}"]:not([hidden]) .view-header`);
      await settle(page);
      assert.equal(await page.evaluate(() => window.trayStartsHidden), true, 'tucked before the table or the record is drawn');
      assert.deepEqual(await flips(page), [], 'and it never shows on the way');
      await undock(page);
      assert.equal(await tray(page), true);
    } finally { await page.close(); }
    const gone = await openTable(1280, { at: '?e=00000000-0000-4000-8000-000000000000' });
    try {
      await gone.waitForFunction(() => !location.hash.includes('?e='));
      await settle(gone);
      assert.equal(await tray(gone), true);
      assert.ok(!await pref(gone));
    } finally { await gone.close(); }
  });

  test('the left edge peeks the tucked tray, and pinning it there counts as opening it by hand (Feature #414)', async () => {
    const page = await openTable(1280);
    try {
      await dockRow(page, 0);
      await page.mouse.move(700, 500);
      await page.mouse.move(4, 500);
      await page.waitForSelector('#app.nav-peek');
      assert.equal(await page.locator('#sidebar').isVisible(), true, 'the tray peeks over the table');
      assert.equal(await tray(page), false, 'and is still tucked');
      const blank = await page.locator('#nav').boundingBox();
      await page.mouse.click(blank.x + blank.width / 2, blank.y + blank.height - 8);
      await page.waitForSelector('#app:not(.nav-collapsed)');
      await dockRow(page, 1);
      assert.equal(await tray(page), true);
      assert.ok(!await pref(page));
    } finally { await page.close(); }
  });

  const press = async (page, { x, y }, nth = 1) => {
    await page.mouse.move(x, y);
    await page.mouse.down({ clickCount: nth });
    await page.mouse.up({ clickCount: nth });
  };
  const under = (page, { x, y }, sel) => page.evaluate(([px, py, q]) => {
    const n = document.elementFromPoint(px, py)?.closest(q);
    return n ? { is: n.className, eid: n.closest('[data-eid]')?.dataset.eid ?? null } : null;
  }, [x, y, sel]);
  const middle = async (page, sel) => {
    const b = await page.locator(sel).boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };

  test('the table sliding under a still pointer opens no name preview, so Escape closes the record (Feature #414)', async () => {
    const page = await openTable(1280);
    try {
      const at = await middle(page, `tr[data-eid="${rows[0].id}"] a.open-link`);
      await page.clock.install();
      await page.evaluate(() => document.addEventListener('mouseover', (e) => { window.overField = e.target.closest?.('td')?.dataset.field ?? null; }, true));
      const previews = async () => { await page.clock.runFor(1000); return page.locator('.cell-pop').count(); };
      await press(page, at);
      await docked(page, 0);
      assert.match((await under(page, at, 'td'))?.is ?? '', /name-cell.*clipped|clipped.*name-cell/, 'the name now sits under the pointer, cut short');
      await page.waitForFunction(() => window.overField === 'Name');
      assert.equal(await previews(), 0, 'a pointer that did not move opens no preview');
      await page.mouse.move(at.x + 4, at.y + 2);
      assert.equal(await previews(), 0, 'nor does a hand that only trembles');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#dock', { state: 'hidden' });
      await press(page, await middle(page, `tr[data-eid="${rows[0].id}"] a.open-link`));
      await docked(page, 0);
      await page.waitForFunction(() => window.overField === 'Name');
      await page.mouse.move(at.x - 30, at.y);
      assert.equal(await previews(), 1, 'a pointer moved along the name opens it, without leaving the cell first');
    } finally { await page.close(); }
  });

  test('the second press of a double-click never lands on what slid under the pointer (Feature #414)', async () => {
    const page = await openTable(1280);
    try {
      const at = await middle(page, `tr[data-eid="${rows[0].id}"] a.open-link`);
      await press(page, at, 1);
      await docked(page, 0);
      await press(page, at, 2);
      await settle(page);
      assert.match((await under(page, at, 'td'))?.is ?? '', /name-cell/, 'the name sits where the number was');
      assert.equal(await page.locator('#main .inline-edit:focus').count(), 0, 'no cell opened for typing');
      const cell = await middle(page, `tr[data-eid="${rows[1].id}"] td.name-cell`);
      await press(page, cell, 1);
      await press(page, cell, 2);
      assert.equal(await page.locator(`tr[data-eid="${rows[1].id}"] .inline-edit:focus`).count(), 1, 'a double-click started afterwards still edits the cell it is on');
    } finally { await page.close(); }

    s.weave.tableView(`${errands.id}/Standard`, { layout: 'board' });
    const board = await openTable(1280, { ready: '.wv-board .tile[data-eid]' });
    try {
      const tile = board.locator('.wv-board .tile[data-eid]').first();
      const eid = await tile.getAttribute('data-eid');
      const b = await tile.boundingBox();
      const at = { x: b.x + b.width - 8, y: b.y + b.height / 2 };
      await press(board, at, 1);
      await board.waitForSelector('#dock:not([hidden]) .view-header');
      assert.equal(await tray(board), false, 'a board tucks the tray too');
      const next = await under(board, at, '.tile');
      assert.ok(next && next.eid !== eid, `another card sits where the pressed one was: ${JSON.stringify(next)}`);
      await press(board, at, 2);
      await settle(board);
      assert.equal(await board.locator('#dock').getAttribute('data-eid'), eid, 'and the record that was pressed stays open');
    } finally {
      await board.close();
      s.weave.tableView(`${errands.id}/Standard`, { layout: null });
    }
  });

  test('a double-click on Show sidebar never lands on the workspace rail that comes back under it (Feature #414)', async () => {
    const page = await openTable(1280);
    try {
      await dockRow(page, 0);
      const b = await page.locator(HAND).boundingBox();
      await page.evaluate(() => { window.railPresses = 0; document.querySelector('#ws-rail').addEventListener('click', (e) => { window.railPresses++; e.preventDefault(); }); });
      const at = { x: b.x + 3, y: b.y + 3 };
      await press(page, at, 1);
      await settle(page);
      assert.equal(await tray(page), true, 'one press shows the sidebar');
      assert.ok(await under(page, at, '#ws-rail'), 'the rail lies where the button was');
      await press(page, at, 2);
      assert.equal(await page.evaluate(() => window.railPresses), 0, 'the second press went nowhere');
      await page.mouse.move(700, 500);
      await press(page, await middle(page, '#ws-rail #rail-weave'), 1);
      assert.equal(await page.evaluate(() => window.railPresses), 1, 'a press made afterwards still works');
    } finally { await page.close(); }
  });

  test('a double tap on a large touch screen opens the record and nothing under it (Feature #414)', async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, hasTouch: true, isMobile: true });
    try {
      await page.goto(`${base}/#/table/${errands.id}`, { waitUntil: 'networkidle' });
      const at = await middle(page, `tr[data-eid="${rows[0].id}"] a.open-link`);
      await page.touchscreen.tap(at.x, at.y);
      await page.touchscreen.tap(at.x, at.y);
      await docked(page, 0);
      await settle(page);
      assert.equal(await tray(page), false, 'the tray made room');
      assert.match((await under(page, at, 'td'))?.is ?? '', /name-cell/, 'the name sits where the number was');
      assert.equal(await page.locator('#main :is(input, textarea):focus').count(), 0, 'the second tap opened no cell for typing');
    } finally { await page.close(); }
  });

  test('a table in the tray still renames on a double-click, with a record open beside it and after it closed one (Feature #414)', async () => {
    const page = await openTable(1280);
    const link = `#nav .nav-db[data-db="${errands.id}"]`;
    const renames = async (how) => {
      await page.waitForFunction(() => document.activeElement?.matches('#nav .nav-inline-add'), null, { timeout: 5000 }).catch(() => assert.fail(`${how}: the name did not open for editing`));
      await page.keyboard.press('Escape');
      await page.waitForSelector(link);
    };
    try {
      await dockRow(page, 0);
      await page.click(HAND);
      await settle(page);
      const row = await middle(page, link);
      await press(page, row, 1);
      await page.waitForSelector('#dock', { state: 'hidden' });
      await press(page, row, 2);
      await renames('with a record open beside it');
      await dockRow(page, 0);
      await page.mouse.move(700, 500);
      await page.mouse.move(4, 500);
      await page.waitForSelector('#app.nav-peek');
      const at = await middle(page, link);
      await press(page, at, 1);
      await page.waitForSelector('#dock', { state: 'hidden' });
      await press(page, at, 1);
      await press(page, at, 2);
      await renames('after the press that closed the record');
    } finally { await page.close(); }
  });

  test('a reload keeps the tray a person opened beside the record, for that record only (Feature #414)', async () => {
    const page = await openTable(1280);
    try {
      await dockRow(page, 0);
      await page.click(HAND);
      await settle(page);
      await page.reload({ waitUntil: 'networkidle' });
      await docked(page, 0);
      await settle(page);
      assert.equal(await tray(page), true, 'the tray is where they put it');
      assert.deepEqual([await page.evaluate(() => window.trayStartsHidden), await flips(page)], [false, []], 'and it never left on the way');
      await undock(page);
      await dockRow(page, 1);
      await page.reload({ waitUntil: 'networkidle' });
      await docked(page, 1);
      await settle(page);
      assert.equal(await tray(page), false, 'closing the record ended that');
      assert.ok(!await pref(page));
    } finally { await page.close(); }
  });

  test('page draws that overlap neither lose the choice made by hand nor show the tray for a moment (Feature #414)', async () => {
    const page = await openTable(1280);
    try {
      await page.route('**/api/**', async (route) => { await new Promise((done) => setTimeout(done, 120)); await route.continue().catch(() => {}); });
      const redraw = async () => {
        for (const wait of [0, 60, 180, 300]) {
          await page.evaluate((ms) => new Promise((done) => { route(); setTimeout(() => done(route()), ms); }), wait);
          await page.waitForLoadState('networkidle');
          await docked(page, 0);
          await settle(page);
        }
      };
      await dockRow(page, 0);
      await flips(page);
      await redraw();
      assert.deepEqual([await tray(page), await flips(page)], [false, []], 'tucked stays tucked');
      await page.click(HAND);
      await settle(page);
      await flips(page);
      await redraw();
      assert.deepEqual([await tray(page), await flips(page)], [true, []], 'and shown by hand stays shown');
    } finally { await page.close(); }
  });

  test('Escape closes a peek first and the record next (Feature #414)', async () => {
    const page = await openTable(1280);
    try {
      await dockRow(page, 0);
      await page.mouse.move(700, 500);
      await page.mouse.move(4, 500);
      await page.waitForSelector('#app.nav-peek');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#app:not(.nav-peek)');
      assert.equal(await page.locator('#dock').isVisible(), true, 'the record is still open');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#dock', { state: 'hidden' });
    } finally { await page.close(); }
  });

  test('focus that was in the tray moves to the button that brings it back (Feature #414)', async () => {
    const page = await openTable(1280);
    try {
      const onButton = () => page.evaluate((sel) => document.activeElement === document.querySelector(sel), HAND);
      const fromSearch = async (words, i) => {
        await page.focus('#search-btn');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#cmdk-input');
        await page.keyboard.type(words);
        await page.waitForSelector('#cmdk-results [aria-selected="true"]:has-text("' + words + '")');
        await page.keyboard.press('Enter');
        await docked(page, i);
        await settle(page);
      };
      await fromSearch('Collect the keys', 1);
      assert.equal(await onButton(), true, 'after a pick from search');
      await page.keyboard.press('Enter');
      await settle(page);
      assert.equal(await tray(page), true, 'one key brings the tray back');
      await undock(page);
      await page.focus('#nav-collapse');
      await page.keyboard.press('Enter');
      await settle(page);
      assert.equal(await onButton(), true, 'and after hiding the tray by key');
    } finally { await page.close(); }
  });

  test('the resume address opens a docked record with the tray already tucked (Feature #414)', async () => {
    const page = await openTable(1280, { at: `?e=${rows[0].id}` });
    try {
      await docked(page, 0);
      await page.goto(`${base}/?again=1#/resume`, { waitUntil: 'networkidle' });
      await docked(page, 0);
      await settle(page);
      assert.deepEqual([await page.evaluate(() => window.trayStartsHidden), await flips(page)], [true, []]);
    } finally { await page.close(); }
  });

  test('a comparison opened beside a board tucks the tray like a record, and going from one to the other never shows it (Feature #414)', async () => {
    s.weave.tableView(`${errands.id}/Standard`, { layout: 'board' });
    const page = await openTable(1280, { ready: '.wv-board .tile[data-eid]' });
    try {
      await page.evaluate((id) => openEntity(id), rows[0].id);
      await page.waitForSelector(`#dock[data-eid="${rows[0].id}"]:not([hidden]) .view-header`);
      await settle(page);
      assert.deepEqual(await flips(page), ['hidden']);
      await page.evaluate((ids) => openCompare(allTables().find((t) => t.id === state.route.dbId), ids), [rows[1].id, rows[2].id]);
      await page.waitForSelector('#dock .dock-compare');
      await settle(page);
      assert.equal(await tray(page), false);
      assert.deepEqual(await flips(page), [], 'the tray stays away while the two records load');
      await page.click('.compare-close');
      await page.waitForSelector('#dock', { state: 'hidden' });
      await settle(page);
      assert.equal(await tray(page), true, 'and comes back when the comparison closes');
    } finally {
      await page.close();
      s.weave.tableView(`${errands.id}/Standard`, { layout: null });
    }
  });
}
