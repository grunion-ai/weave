import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, headerAction, toggleActivity } from './lib/browser.mjs';
import { WIDTH, showTray } from './lib/viewports.mjs';
import { closePane, openPane, paneOnLoad } from './lib/view-pane.mjs';
let issues, row;
const s = await launch('side panes hold their floors beside a docked entity (Issue #1286)', (weave) => {
  weave.createSpace({ name: 'Development' });
  issues = weave.createTable({ space: 'Development', name: 'Issue' });
  weave.addField(issues, { name: 'Severity', type: 'select', config: { options: ['Low', 'Medium'] } });
  weave.addField(issues, { name: 'Area', type: 'text' });
  row = weave.createEntity(issues, { name: 'Error: signed-out workspace link opens a blank page with no sign-in prompt', values: { Severity: 'Medium', Area: 'Layout' } });
  for (let i = 0; i < 12; i++) weave.createEntity(issues, { name: `Issue ${i} with a long enough name to fill the table`, values: { Severity: 'Low', Area: 'Layout' } });
});
if (s) {
  const FLOORS = { '#main': 320, '#share-pane': 340, '#dock': 360, '#side': 300, '#view-pane': 320 };
  const layout = (page) => page.evaluate((floors) => {
    const shown = (e) => e && !e.hidden && getComputedStyle(e).display !== 'none';
    const panes = Object.entries(floors).filter(([sel]) => shown(document.querySelector(sel))).map(([sel, floor]) => {
      const b = document.querySelector(sel).getBoundingClientRect();
      return { sel, floor, left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) };
    });
    const name = document.querySelector('#dock textarea.name-edit');
    const cs = getComputedStyle(name);
    const lines = Math.round((name.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight));
    const app = document.querySelector('#app');
    const eye = document.querySelector('#dock .eye-btn').getBoundingClientRect();
    const onEye = document.elementFromPoint(eye.left + eye.width / 2, eye.top + eye.height / 2);
    return { panes, over: app.classList.contains('pane-over'), toolbarOnTop: !!onEye?.closest('#dock'), lines, words: name.value.trim().split(/\s+/).length, overflow: app.scrollWidth - app.clientWidth, page: document.documentElement.scrollWidth - innerWidth };
  }, FLOORS);
  const holds = async (page, label) => {
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const got = await layout(page);
    const where = `${label}: ${got.panes.map((p) => `${p.sel} ${p.left}+${p.width}`).join(', ')}`;
    assert.ok(got.panes.some((p) => p.sel === '#dock'), `${where}: the entity pane is showing`);
    for (const p of got.panes) assert.ok(p.width >= p.floor, `${where}: ${p.sel} is ${p.width}px, under its ${p.floor}px floor`);
    assert.ok(got.overflow <= 0 && got.page <= 0, `${where}: the pane row runs ${got.overflow}px past the window`);
    for (const p of got.panes) assert.ok(p.right <= page.viewportSize().width, `${where}: ${p.sel} ends past the window`);
    assert.ok(got.toolbarOnTop || (got.over && got.panes.some((p) => p.sel === '#main')), `${where}: only a pane floating to spare the table may cover the entity pane's toolbar`);
    assert.ok(got.lines < got.words, `${where}: the record title stands on ${got.lines} lines for ${got.words} words`);
  };
  for (const width of [1280, 1580]) {
    for (const stored of [null, 900]) {
      test(`${width}px${stored ? `, entity pane pinned to ${stored}px` : ''}: table, entity, View, Activity and Share panes never squeeze a pane under its floor (Issue #1286)`, async () => {
        const page = await s.browser.newPage({ viewport: { width, height: 900 } });
        if (stored) await page.addInitScript((v) => { try { localStorage.setItem('wv-dock-width', String(v)); } catch {} }, stored);
        try {
          await page.goto(`${s.base}/#/table/${issues.id}?e=${row.id}`, { waitUntil: 'networkidle' });
          await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
          await holds(page, 'table and entity pane');
          await openPane(page, 'filters');
          await holds(page, 'table, entity and View pane');
          await closePane(page);
          await toggleActivity(page, '#dock');
          await page.waitForSelector('#side:not([hidden]) aside.wv-activity');
          await holds(page, 'with Activity open');
          if (await page.locator('#main .table-view-btn').isVisible()) {
            await openPane(page, 'filters');
            await holds(page, 'with Activity and View open');
            await closePane(page);
          }
          await toggleActivity(page, '#dock');
          await page.waitForSelector('#side', { state: 'hidden' });
          await holds(page, 'Activity closed again');
          await headerAction(page, '#main', '.table-share-btn', 'Share (Beta)');
          await page.waitForSelector('#share-pane:not([hidden])');
          await holds(page, 'with Share open');
          await page.click('#share-pane [aria-label="Close share panel"]');
          await page.waitForSelector('#share-pane', { state: 'hidden' });
          await page.click('#dock .dock-close');
          await page.waitForSelector('#dock', { state: 'hidden' });
          const main = await page.$eval('#main', (e) => ({ shown: getComputedStyle(e).display !== 'none', width: e.getBoundingClientRect().width }));
          assert.ok(main.shown && main.width > 320, `closing the entity pane hands the table its width back (${main.width}px)`);
        } finally { await page.close(); }
      });
    }
  }
  for (const width of [1280, 1467]) {
    test(`${width}px: View and Share open over the record, and the grid keeps its width (Feature #411)`, async () => {
      const page = await s.browser.newPage({ viewport: { width, height: 900 } });
      const at = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
        const box = (sel) => { const n = document.querySelector(sel); const b = n.getBoundingClientRect(); return n.hidden || !b.width ? null : { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) }; };
        done({ grid: box('#main'), record: box('#dock'), view: box('#view-pane'), share: box('#share-pane') });
      }))));
      try {
        await page.goto(`${s.base}/#/table/${issues.id}?e=${row.id}`, { waitUntil: 'networkidle' });
        await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
        const before = await at();
        const covers = (got, pane, name) => {
          assert.deepEqual(got.grid, before.grid, `${name} leaves the grid where it was`);
          assert.deepEqual(got.record, before.record, `${name} leaves the record its width too`);
          assert.ok(pane.left >= got.grid.right && pane.left < got.record.right, `${name} (${pane.left} to ${pane.right}) covers the record, never the grid`);
        };
        const frames = (sel) => page.evaluate((button) => new Promise((done) => {
          const seen = [];
          const read = () => { seen.push(Math.round(document.querySelector('#main').getBoundingClientRect().width)); if (seen.length < 8) requestAnimationFrame(read); else done(seen); };
          document.querySelector(button).click();
          requestAnimationFrame(read);
        }), sel);
        assert.deepEqual([...new Set(await frames('#main .table-view-btn'))], [before.grid.width], 'the grid does not flash narrow while View opens');
        await closePane(page);
        assert.deepEqual([...new Set(await frames('#main .table-share-btn'))], [before.grid.width], 'nor while Share opens');
        await page.click('#share-pane [aria-label="Close share panel"]');
        await openPane(page, 'filters');
        let got = await at();
        covers(got, got.view, 'View');
        await closePane(page);
        assert.deepEqual(await at(), before, 'closing View changes nothing');
        await headerAction(page, '#main', '.table-share-btn', 'Share (Beta)');
        await page.waitForSelector('#share-pane:not([hidden])');
        got = await at();
        covers(got, got.share, 'Share');
      } finally { await page.close(); }
    });
  }
  test('a record opened while View is up is never opened under it (Feature #411)', async () => {
    for (const width of [768, 1024, 1467]) {
      const page = await s.browser.newPage({ viewport: { width, height: 900 } });
      try {
        await paneOnLoad(page);
        await page.goto(`${s.base}/#/table/${issues.id}`, { waitUntil: 'networkidle' });
        await page.waitForSelector('#view-pane:not([hidden])');
        await page.locator(`tr[data-eid="${row.id}"] .open-link`).click({ position: { x: 4, y: 4 } });
        await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
        await holds(page, `${width}px, View then the record`);
        assert.ok((await layout(page)).toolbarOnTop, `${width}px: the record that was just opened is clear of the pane`);
      } finally { await page.close(); }
    }
  });
  test('1190px with the sidebar shown: View over a record folds nothing, and the grid keeps its width (Feature #411)', async () => {
    const page = await s.browser.newPage({ viewport: { width: 1190, height: 900 } });
    try {
      await page.goto(`${s.base}/#/table/${issues.id}?e=${row.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
      await showTray(page);
      const at = () => page.evaluate(() => new Promise((done) => setTimeout(() => done({ grid: Math.round(document.querySelector('#main').getBoundingClientRect().width), folded: document.querySelector('#app').classList.contains('nav-collapsed') }), 250)));
      const before = await at();
      assert.equal(before.folded, false, 'the sidebar is on screen');
      await openPane(page, 'filters');
      assert.deepEqual(await at(), before);
    } finally { await page.close(); }
  });
  test('Escape in a floating View closes View, not the record under it (Feature #411)', async () => {
    const page = await s.browser.newPage({ viewport: { width: 1467, height: 900 } });
    try {
      await page.goto(`${s.base}/#/table/${issues.id}?e=${row.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
      await openPane(page, 'filters');
      await page.waitForFunction(() => document.querySelector('#app').classList.contains('pane-over'));
      await page.focus('#view-pane .vp-acc');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#view-pane', { state: 'hidden' });
      assert.equal(await page.locator('#dock').isVisible(), true, 'the record is still open');
    } finally { await page.close(); }
  });
  test('2200px: with room for all three, View stands beside the record and the grid stays over its floor (Feature #411)', async () => {
    const page = await s.browser.newPage({ viewport: { width: 2200, height: 900 } });
    try {
      await page.goto(`${s.base}/#/table/${issues.id}?e=${row.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
      await openPane(page, 'filters');
      await holds(page, 'table, entity and View pane');
      const got = await layout(page);
      assert.equal(got.over, false, 'the pane takes its place in the row');
      assert.ok(got.panes.find((p) => p.sel === '#main').width >= 480, 'the grid is still over its floor');
    } finally { await page.close(); }
  });
  test('1280px, View, a record, then Activity: the row still overflows with the table aside, so the View pane floats and the entity pane stays uncovered (Issue #1286)', async () => {
    const page = await s.browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      await page.goto(`${s.base}/#/table/${issues.id}`, { waitUntil: 'networkidle' });
      await openPane(page, 'filters');
      await page.locator(`tr[data-eid="${row.id}"] .open-link`).click({ position: { x: 4, y: 4 } });
      await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
      await holds(page, 'table, entity and View pane');
      await toggleActivity(page, '#dock');
      await page.waitForSelector('#side:not([hidden]) aside.wv-activity');
      await holds(page, 'with Activity and View open');
      assert.ok((await layout(page)).toolbarOnTop, 'the View pane covers Activity, not the record');
      await closePane(page);
      await toggleActivity(page, '#dock');
      await page.waitForSelector('#side', { state: 'hidden' });
      await holds(page, 'every side pane closed');
      assert.ok(await page.locator('#main .table-view-btn').isVisible(), 'closing the side panes hands the table back');
    } finally { await page.close(); }
  });
  test('narrowest desktop with the tray shown, table and entity alone: the record takes the available width (Issue #1513, Feature #377)', async () => {
    const page = await s.browser.newPage({ viewport: { width: WIDTH.narrowestDesktop, height: 900 } });
    try {
      await page.goto(`${s.base}/#/table/${issues.id}?e=${row.id}`, { waitUntil: 'networkidle' });
      await showTray(page);
      await page.waitForFunction(() => document.querySelector('#app').classList.contains('table-yield'));
      await holds(page, 'record without the cramped table');
      assert.equal(await page.locator('#main').isVisible(), false);
    } finally { await page.close(); }
  });
}
