import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let deals, contacts, acme, jane;
const s = await launch('crumb icons', (weave) => {
  weave.createSpace({ name: 'Sales', icon: 'lucide:briefcase' });
  deals = weave.createTable({ space: 'Sales', name: 'Deals', icon: 'lucide:rocket' });
  contacts = weave.createTable({ space: 'Sales', name: 'Contacts' });
  weave.addRelation(deals, { name: 'Contact', targetDb: contacts.id, cardinality: 'many-to-one', inverseName: 'Deals' });
  jane = weave.createEntity(contacts, { name: 'Jane Rivera' });
  acme = weave.createEntity(deals, { name: 'Acme Working Capital', Contact: jane.id });
});

if (s) {
  const { base, browser } = s;
  const crumbs = (page, scope) => page.$$eval(`${scope} .view-header .crumb-path .crumb-item`, (items) => items.map((c) => ({
    kind: [...c.classList].find((k) => k.startsWith('crumb-k-'))?.slice(8),
    current: c.classList.contains('crumb-cur'),
    icon: !!c.querySelector('.crumb-ic svg, .crumb-ws-mark img, .crumb-ws-mark .crumb-ws-letter'),
    svg: !!c.querySelector('.crumb-ic svg'),
    pid: c.querySelector('.crumb-pid')?.textContent ?? null,
    name: c.querySelector('.crumb-nm')?.textContent ?? '',
  })));
  const everyIcon = (list, where) => {
    for (const c of list) {
      assert.ok(c.icon, `${where}: the ${c.kind} crumb "${c.name}" wears an icon`);
      if (c.kind !== 'ws') assert.ok(c.svg, `${where}: the ${c.kind} crumb "${c.name}" icon is an svg`);
    }
  };

  test('the table page: workspace, space and table crumbs each wear their icon', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${base}/#/table/${deals.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.wv-grid tbody tr.entity-row');
    const c = await crumbs(page, '#main');
    assert.deepEqual(c.map((x) => x.kind), ['ws', 'space', 'table']);
    assert.deepEqual(c.map((x) => x.name).slice(1), ['Sales', 'Deals']);
    everyIcon(c, 'table page');
    assert.ok(c[2].current, 'the table is the current crumb');
    assert.equal(await page.locator('#main .view-header .crumb-path .crumb-copy').count(), 1, 'copy-link is a button on the current crumb');
    assert.equal(await page.locator('#main .view-header .crumb-path:has-text("⧉")').count(), 0, 'no inline ⧉ glyph');
    await page.close();
  });

  test('the dock: row 1 reads space › table › #id, the table icon drawn once, with Copy permalink after the #id (Feature #405)', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${base}/#/table/${deals.id}?e=${acme.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#dock:not([hidden]) .name-edit');
    const c = await crumbs(page, '#dock');
    assert.deepEqual(c.map((x) => [x.kind, x.name, x.current]), [['space', 'Sales', false], ['table', 'Deals', false], ['record', `#${acme.publicId}`, true]]);
    assert.deepEqual(c.map((x) => x.svg), [false, true, false], 'only the table crumb wears an icon');
    assert.equal(await page.locator('#dock .head-bar .record-kind').count(), 0, 'row 2 no longer repeats the icon and #id');
    const copy = page.locator('#dock .crumb-path .crumb-copy');
    assert.equal(await copy.getAttribute('title'), 'Copy permalink');
    assert.equal(await copy.locator('svg').count(), 1, 'the copy button is an icon');
    await page.click(`#dock a[href="#/entity/${jane.id}"]`);
    await page.waitForFunction(() => document.querySelector('#dock .name-edit')?.value === 'Jane Rivera');
    const hop = await crumbs(page, '#dock');
    assert.deepEqual(hop.map((x) => [x.kind, x.name]).filter(([k]) => k !== 'space'), [['row', 'Acme Working Capital'], ['table', 'Contacts'], ['record', `#${jane.publicId}`]]);
    await page.close();
  });

  const glyphs = (page, scope) => page.$$eval(`${scope} .view-header .crumb-path .crumb-item`, (items) => items.map((c) => {
    const ic = c.querySelector('.crumb-ic');
    return [...(ic?.classList ?? [])].find((k) => k.startsWith('mi-'))?.slice(3) ?? null;
  }));

  const inkOf = (page, sel) => page.locator(sel).first().evaluate((host) => {
    const svg = [...host.querySelectorAll('svg')].find((n) => n.getClientRects().length);
    const box = svg.getBoundingClientRect();
    const vb = svg.viewBox.baseVal;
    const bb = svg.getBBox();
    const stroke = Number(getComputedStyle(svg.querySelector('[stroke-width]') ?? svg).strokeWidth.replace('px', '')) || 0;
    return { ink: ((bb.width + stroke) / vb.width) * box.width, box: box.width, cls: svg.getAttribute('class') };
  });

  test('the full page: row 1 draws the table glyph once, on the table crumb, and row 2 leads with it (Issues #746, #1878)', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${base}/#/entity/${acme.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#main .name-edit');
    const g = await glyphs(page, '#main');
    assert.equal(g.length, 3, 'ws, space, table');
    assert.ok(g[2], 'the table crumb wears the table icon');
    assert.equal(await page.locator('#main .head-bar .record-kind svg').count(), 1, 'row 2 leads with the table icon');
    await page.close();
  });

  for (const theme of ['light', 'dark']) {
    test(`the workspace mark reads as big as the glyphs beside it in ${theme} (Issue #746)`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.goto(`${base}/#/entity/${acme.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#main .name-edit');
      await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
      await page.evaluate(() => {
        document.querySelector('#rail-weave').classList.add('active');
        refreshWsMarks();
      });
      await page.waitForSelector('#main .view-header .crumb-ws-mark svg', { state: 'attached' });
      const mark = await inkOf(page, '#main .view-header .crumb-ws-mark');
      const glyph = await inkOf(page, '#main .view-header .crumb-item.crumb-k-table .crumb-ic');
      assert.ok(mark.ink >= glyph.ink * 0.85, `the mark's ink (${mark.ink.toFixed(1)}px) is not far thinner than a crumb glyph's (${glyph.ink.toFixed(1)}px)`);
      assert.ok(mark.ink <= glyph.ink * 1.35, `the mark's ink (${mark.ink.toFixed(1)}px) does not tower over a crumb glyph's (${glyph.ink.toFixed(1)}px)`);
      const shown = await page.locator('#main .view-header .crumb-ws-mark svg').evaluateAll((svgs) => svgs
        .filter((n) => n.getClientRects().length)
        .map((n) => n.getAttribute('class')));
      assert.deepEqual(shown, [`mark-${theme}`], `only the ${theme} mark is painted`);
      await page.close();
    });
  }

  test('the full page: workspace › space › table, every crumb with its icon, and no crumb for the record (Issue #1878)', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${base}/#/entity/${acme.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#main .name-edit');
    const c = await crumbs(page, '#main');
    assert.deepEqual(c.map((x) => x.kind), ['ws', 'space', 'table']);
    assert.deepEqual(c.map((x) => x.name).slice(1), ['Sales', 'Deals']);
    assert.ok(c.every((x) => !x.current && x.pid == null), 'no crumb is current and none carries the #id');
    everyIcon(c, 'full page');
    await page.close();
  });
}
