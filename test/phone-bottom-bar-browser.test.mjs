import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, phoneBrowser, phonePage, phoneProfile } from './lib/browser.mjs';

const s = await launch('phone bottom bar', (weave) => {
  weave.createSpace({ name: 'Development' });
  const issues = weave.createTable({ space: 'Development', name: 'Issue' });
  for (let i = 0; i < 40; i++) weave.createEntity(issues, { name: `Issue ${i} with a name long enough to wrap on a phone` });
  const row = weave.createEntity(issues, { name: 'Docked one' });
  const tasks = weave.createTable({ space: 'Development', name: 'Task' });
  weave.addField(tasks.id, {
    name: 'State',
    type: 'workflow',
    config: {
      nextStateButton: true,
      states: [
        { id: 'open', name: 'Open', category: 'not-started', default: true },
        { id: 'in-progress', name: 'In Progress', category: 'in-progress' },
        { id: 'done', name: 'Done', category: 'done' },
      ],
    },
  });
  const task = weave.createEntity(tasks.id, { name: 'Ship the bottom bar', doc: 'First line.\n' });
  return {
    tableId: issues.id,
    table: `#/table/${issues.id}`,
    docked: `#/table/${issues.id}?e=${row.id}`,
    record: `#/entity/${task.id}`,
  };
});

if (s) {
  const { base, browser, tableId, table, docked, record } = s;
  const open = async (hash, { width, theme = 'light' } = {}) => {
    const page = width ? await browser.newPage({ viewport: { width, height: 844 } }) : await phonePage(await phoneBrowser());
    await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
    await page.goto(`${base}/${hash}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.bug-fab', { state: 'attached' });
    return page;
  };
  const bar = (page) => page.evaluate(() => {
    const rect = (n) => { if (!n) return null; const r = n.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    const fab = document.querySelector('.bug-fab');
    const inset = parseFloat(getComputedStyle(fab).borderTopWidth) || 0;
    const shown = (n) => !!n && getComputedStyle(n).display !== 'none' && n.getBoundingClientRect().height > 0;
    return {
      theme: document.documentElement.dataset.bsTheme,
      bar: shown(document.querySelector('.phone-bar')),
      search: rect(document.querySelector('.phone-bar .phone-search')),
      searchFill: getComputedStyle(document.querySelector('.phone-bar .phone-search') ?? document.body).backgroundColor,
      newShown: shown(document.querySelector('.phone-bar .phone-new')),
      newBtn: rect(document.querySelector('.phone-bar .phone-new')),
      nextShown: shown(document.querySelector('.phone-bar .next-state-fab')),
      nextBtn: rect(document.querySelector('.phone-bar .next-state-fab')),
      fab: shown(fab) ? rect(fab) : null, fabInset: inset,
      vw: innerWidth, vh: innerHeight,
    };
  });
  const rowCount = (page) => page.evaluate(async (id) => (await (await fetch(`/api/tables/${id}/query`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()).items.length, tableId);

  for (const theme of ['light', 'dark']) {
    test(`on a phone a glass search capsule and a blue New circle float at the bottom of a table (${theme}, Feature #268)`, async () => {
      const page = await open(table, { theme });
      try {
        const b = await bar(page);
        assert.equal(b.theme, theme);
        assert.ok(b.bar, 'the bar shows');
        assert.ok(b.search.height >= 44, `the search capsule is ${b.search.height}px tall`);
        assert.ok(b.vh - b.search.bottom >= 8 && b.vh - b.search.bottom <= 40, `it floats near the bottom edge (${b.vh - b.search.bottom}px up)`);
        assert.ok(b.newShown, 'a table page shows the New button');
        assert.ok(b.newBtn.width >= 44 && Math.abs(b.newBtn.width - b.newBtn.height) < 1, `New is a ${b.newBtn.width}px circle`);
        assert.ok(b.newBtn.left >= b.search.right, 'New sits right of the capsule');
        assert.equal(b.fab, null, 'no floating bug button sits over the rows or the bar (Issue #983)');
        await page.evaluate(() => { const m = document.querySelector('#main'); m.scrollTop = m.scrollHeight; });
        await page.waitForTimeout(150);
        const last = await page.$eval('#main', (m) => {
          const rows = [...m.querySelectorAll('tbody tr.entity-row')];
          return rows.at(-1).getBoundingClientRect().bottom;
        });
        assert.ok(last <= b.search.top, `the last row ends at ${last}px, above the bar at ${b.search.top}px`);
      } finally { await page.close(); }
    });

    test(`on a phone the search capsule opens the command palette (${theme}, Feature #268)`, async () => {
      const page = await open(table, { theme });
      try {
        await page.click('.phone-bar .phone-search');
        await page.waitForSelector('#cmdk-back #cmdk-input');
        await page.keyboard.press('Escape');
        await page.waitForSelector('#cmdk-back', { state: 'detached' });
      } finally { await page.close(); }
    });
  }

  test('on a phone New opens the create tray and adds nothing until Create (Feature #268, Issue #739, Issue #1471)', async () => {
    const page = await open(table);
    try {
      const before = await rowCount(page);
      await page.click('.phone-bar .phone-new');
      await page.waitForSelector('#tray .new-row-name');
      await page.waitForTimeout(300);
      assert.equal(await rowCount(page), before, 'the tap writes no row');
    } finally { await page.close(); }
  });

  test('on a phone the bar has no New button off a table and hides under a row page (Feature #268)', async () => {
    const page = await open('');
    try {
      const b = await bar(page);
      assert.ok(b.bar, 'the home page shows the bar');
      assert.equal(b.newShown, false, 'without a New button');
    } finally { await page.close(); }
    const row = await open(docked);
    try {
      await row.waitForSelector('#dock:not([hidden]) textarea.name-edit');
      assert.equal((await bar(row)).bar, false, 'a row page covers the bar');
    } finally { await row.close(); }
  });

  test('on a phone a record page keeps the search capsule and holds its next state in the same bar (Issue #1400)', async () => {
    const page = await open(record);
    try {
      await page.waitForSelector('.phone-bar .next-state-fab');
      const b = await bar(page);
      assert.ok(b.bar, 'a record page keeps the bottom bar');
      assert.ok(b.search.height >= 44, `the search capsule is ${b.search.height}px tall`);
      assert.ok(b.vh - b.search.bottom >= 8 && b.vh - b.search.bottom <= 40, `it floats near the bottom edge (${b.vh - b.search.bottom}px up)`);
      assert.equal(b.newShown, false, 'a record page shows no New button');
      assert.ok(b.nextShown, 'the next state rides the bar');
      assert.equal(await page.locator('.phone-bar .next-state-fab').textContent(), 'Move to In Progress');
      assert.ok(b.nextBtn.left >= b.search.right, 'the next state sits right of the capsule');
      assert.ok(Math.abs(b.nextBtn.bottom - b.search.bottom) <= 1, `both ride one bottom edge (${b.nextBtn.bottom} and ${b.search.bottom})`);
      assert.equal(await page.locator('#main .next-state-fab').count(), 0, 'nothing floats over the page below the bar');
    } finally { await page.close(); }
  });

  test('on a phone a dialog over a table leaves the bottom search in place (Issue #1400)', async () => {
    const page = await open(table);
    try {
      await page.waitForSelector('.phone-bar .phone-search');
      await page.keyboard.press('?');
      await page.waitForSelector('#modal .key-sheet');
      const b = await bar(page);
      assert.ok(b.bar, 'the dialog leaves the bar up');
      assert.ok(b.search.height >= 44, `the search capsule is ${b.search.height}px tall`);
    } finally { await page.close(); }
  });

  test('on a phone the record bar steps aside for the writing bar (Issue #1400)', async () => {
    const page = await open(record);
    try {
      await page.waitForSelector('.vditor-ir [contenteditable="true"]');
      await page.tap('.vditor-ir .vditor-reset > p');
      await page.waitForSelector('.doc-editor .vditor-toolbar.wv-bar-dock.wv-show');
      assert.equal((await bar(page)).bar, false, 'the bar hides while the keyboard is up');
    } finally { await page.close(); }
  });

  const scrolledIntoView = (page) => page.evaluate(() => {
    const main = document.querySelector('#main');
    main.scrollTop = 0;
    const rows = [...main.querySelectorAll('tbody tr.entity-row')];
    const row = rows.find((r) => r.getBoundingClientRect().top > innerHeight);
    const target = [row, ...row.querySelectorAll('td')].find((n) => n.getBoundingClientRect().height > 0);
    target.scrollIntoView({ block: 'nearest' });
    const r = target.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { onTop: target.contains(hit), hit: hit ? `${hit.tagName}.${[...hit.classList].join('.')}` : null, inBar: !!hit?.closest('.phone-bar'), top: r.top, bottom: r.bottom, vh: innerHeight };
  });
  const phones = [
    ['Chrome at 393 by 659', () => browser.newPage({ ...phoneProfile().page, viewport: { width: 393, height: 659 } })],
    ['Safari on the iPhone profile', async () => phonePage(await phoneBrowser())],
  ];
  for (const [label, newPage] of phones) {
    test(`on a phone a row scrolled into view stops above the bottom search bar, not under it (${label}, Issue #1949)`, async () => {
      const page = await newPage();
      try {
        await page.goto(`${base}/${table}`, { waitUntil: 'networkidle' });
        await page.waitForSelector('.phone-bar .phone-search');
        const seen = await scrolledIntoView(page);
        assert.ok(seen.onTop, `the row itself answers at its centre, not ${seen.hit} (row ${seen.top} to ${seen.bottom} of ${seen.vh})`);
        assert.equal(seen.inBar, false, 'the search bar does not cover it');
      } finally { await page.close(); }
    });
  }

  test('on a phone the dock keeps its own scroll padding and the bar stays hidden under it (Issue #1949)', async () => {
    const page = await open(docked);
    try {
      await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
      assert.equal((await bar(page)).bar, false, 'a row page covers the bar');
      assert.equal(await page.$eval('#dock', (d) => getComputedStyle(d).scrollPaddingBottom), 'auto');
    } finally { await page.close(); }
  });

  test('on a desktop the page pane carries no bottom scroll padding (Issue #1949)', async () => {
    const page = await open(table, { width: 1280 });
    try {
      assert.equal(await page.$eval('#main', (m) => getComputedStyle(m).scrollPaddingBottom), 'auto');
    } finally { await page.close(); }
  });

  test('on a desktop there is no bottom bar and the bug button keeps its corner (Feature #268)', async () => {
    const page = await open(table, { width: 1280 });
    try {
      const b = await bar(page);
      assert.equal(b.bar, false);
      assert.equal(Math.round(b.fab.width), 28, "the md button step (Feature #387)");
      assert.equal(Math.round(b.vh - b.fab.bottom), 18, 'the 8px pane margin, its 8px bar and 2px of air (Issue #1314)');
    } finally { await page.close(); }
  });
}
