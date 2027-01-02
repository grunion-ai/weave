import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, phoneBrowser, phonePage, eventually } from './lib/browser.mjs';

const NAME = 'Slide builder: prune and pick issues across every open pull request';
const DOC = Array.from({ length: 60 }, (_, i) => `## Part ${i + 1}\n\nA paragraph long enough to push the page well past one screen.`).join('\n\n');
const s = await launch('phone record pinned row', (weave) => {
  const space = weave.createSpace({ name: 'Backlog' });
  const tasks = weave.createTable({ space: 'Backlog', name: 'Tasks' });
  const row = weave.createEntity(tasks, { name: NAME });
  weave.setDoc(row.id, DOC);
  const wide = weave.createTable({ space: 'Backlog', name: 'Career applications' });
  const far = weave.createEntity(wide, { name: NAME });
  return { table: tasks.id, space: space.id, id: row.id, full: `#/entity/${row.id}`, peek: `#/table/${tasks.id}?e=${row.id}`, long: `#/entity/${far.id}` };
});

const read = (page) => page.evaluate(() => {
  const shown = (n) => !!n?.getClientRects().length;
  const box = (n) => (shown(n) ? n.getBoundingClientRect().toJSON() : null);
  const main = document.querySelector('#main');
  const bar = main.querySelector('.view-header > .record-bar');
  const title = bar.querySelector('.record-where-title');
  const q = (sel) => bar.querySelector(sel);
  return {
    main: main.getBoundingClientRect().toJSON(),
    bar: box(bar),
    line: getComputedStyle(bar).borderBottomColor,
    ground: getComputedStyle(bar).backgroundColor,
    surface: getComputedStyle(main).backgroundColor,
    order: ['.nav-menu', '.record-back', '.record-copy', '.table-share-btn', '.dots-btn'].map((sel) => box(q(sel))),
    back: q('.record-back')?.innerText.trim(),
    where: q('.record-copy')?.getAttribute('aria-label'),
    pid: q('.record-copy > .record-pid')?.innerText.trim(),
    titleIn: title?.closest('button, a')?.className ?? null,
    hit: q('.record-back') ? (({ width, height }) => ({ width: parseFloat(width), height: parseFloat(height) }))(getComputedStyle(q('.record-back'), '::after')) : null,
    rowToken: getComputedStyle(bar).getPropertyValue('--wv-record-row-h').trim(),
    title: { text: title?.textContent, opacity: title ? getComputedStyle(title).opacity : null, cut: title ? title.scrollWidth > title.clientWidth : null, box: box(title) },
    gone: ['.view-header > .crumb-row', '.view-header .page-close', '.view-header .crumb-copy', '.view-header .record-kind'].filter((sel) => shown(main.querySelector(sel))),
    heading: box(main.querySelector('textarea.name-edit')),
    doc: box(main.querySelector('.doc-section-head')),
    viewH: getComputedStyle(document.documentElement).getPropertyValue('--wv-view-h').trim(),
    sticky: getComputedStyle(main.querySelector('.view-header')).position,
  };
});
const scrollMain = async (page, y) => {
  await page.evaluate((t) => document.querySelector('#main').scrollTo({ top: t, behavior: 'instant' }), y);
  await page.waitForTimeout(400);
};

if (s) {
  const { base, browser, table, space, id, full, peek, long } = s;
  const phone = await phoneBrowser();
  const sized = (o = {}) => browser.newPage({ viewport: { width: 393, height: 760 }, isMobile: true, hasTouch: true, ...o });
  const engines = [['chromium 393x760', sized]];
  if (phone) engines.push(['webkit iPhone 15', () => phonePage(phone)]);
  const open = async (make, hash = full, ready = '#main textarea.name-edit') => {
    const page = await make();
    await page.addInitScript(() => {
      window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied.push(t); } } });
    });
    await page.goto(`${base}/${hash}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(ready);
    await page.waitForTimeout(400);
    return page;
  };

  for (const [engine, make] of engines) {
    test(`the record page on a phone pins one 60 px row: navigation, back to the table, the #id, Share and the menu (${engine}, Feature #424)`, async () => {
      const page = await open(make);
      try {
        const top = await read(page);
        assert.ok(top.bar, 'the row is drawn');
        assert.equal(Math.round(top.bar.height), 60, 'the row is 60 px tall');
        assert.ok(Math.abs(top.bar.top - top.main.top) < 1, 'the row starts at the top of the page');
        assert.ok(Math.abs(top.bar.width - top.main.width) < 1, 'the row spans the page');
        assert.ok(top.order.every(Boolean), `every control is drawn: ${JSON.stringify(top.order)}`);
        for (let i = 1; i < top.order.length; i++) assert.ok(top.order[i].left >= top.order[i - 1].right - 0.5, `control ${i} follows control ${i - 1}: ${JSON.stringify(top.order)}`);
        for (const b of top.order) assert.ok(b.top >= top.bar.top && b.bottom <= top.bar.bottom + 0.5, `a control stays inside the row: ${JSON.stringify(b)}`);
        for (const i of [0, 2, 3, 4]) assert.ok(top.order[i].height >= 44 && top.order[i].width >= 44, `control ${i} is a 44 px target: ${JSON.stringify(top.order[i])}`);
        assert.ok(top.hit.height >= 44 && top.hit.width >= 44, `the back chip takes a 44 px touch: ${JSON.stringify(top.hit)}`);
        assert.equal(top.titleIn, null, 'the title in the row is no button or link');
        assert.equal(await page.getAttribute('#main .record-where-title', 'aria-hidden'), 'true', 'a screen reader hears the name once, from the heading');
        assert.equal(top.rowToken, '60px', 'the row height is one token, read by the style and the script');
        assert.equal(top.back, 'Tasks');
        assert.equal(top.pid, '#1');
        assert.equal(top.where, 'Copy link to record 1');
        assert.deepEqual(top.gone, [], 'the crumb row, Close, Copy permalink and the second #id leave the header');
        assert.equal(top.title.opacity, '0', 'the title is not in the row while the heading shows');
        assert.equal(top.viewH, '60px', 'sections pin under the row, not under the old header');
        assert.ok(top.heading.top >= top.bar.bottom - 0.5, 'the heading sits under the row');

        await scrollMain(page, 760);
        const far = await read(page);
        assert.equal(Math.round(far.bar.height), 60);
        assert.ok(Math.abs(far.bar.top - far.main.top) < 1, `the row stays pinned: ${JSON.stringify(far.bar)}`);
        assert.ok(!far.heading || far.heading.bottom <= far.bar.bottom + 0.5, 'the heading scrolled away');
        await eventually(async () => (await read(page)).title.opacity, '1');
        assert.equal(far.title.text, NAME);
        assert.ok(far.title.cut, 'a long title is cut with an ellipsis');
        assert.ok(far.title.box.right <= far.order[3].left + 0.5, 'the title stops before Share');
        assert.ok(far.title.box.height < 30, 'the title keeps to one line');
        assert.equal(far.ground, far.surface, 'the row has the solid surface ground');
        assert.notEqual(far.line, top.line, 'a hairline shows once the page has scrolled');
        assert.ok(Math.abs(far.doc.top - far.bar.bottom) < 1.5, `the section bar pins right under the row: ${JSON.stringify({ doc: far.doc.top, bar: far.bar.bottom })}`);

        await scrollMain(page, 0);
        await eventually(async () => (await read(page)).title.opacity, '0');
        assert.equal((await read(page)).line, top.line, 'the hairline goes when the page is back at the top');
      } finally { await page.close(); }
    });
  }

  test('a tap on the #id copies the permalink and says so (Feature #424)', async () => {
    const page = await open(sized);
    try {
      await page.click('#main .record-bar .record-copy');
      await page.waitForFunction(() => window.__copied.length === 1);
      assert.deepEqual(await page.evaluate(() => window.__copied), [`${base}/e/${id}`]);
      await page.waitForFunction(() => [...document.querySelectorAll('.wv-toast')].some((n) => n.textContent.includes('Permalink copied')));
    } finally { await page.close(); }
  });

  test('a tap on the title in the row copies nothing (Feature #424)', async () => {
    const page = await open(sized);
    try {
      await scrollMain(page, 760);
      await eventually(() => page.evaluate(() => getComputedStyle(document.querySelector('#main .record-where-title')).opacity), '1');
      await page.click('#main .record-bar .record-where-title');
      await page.waitForTimeout(300);
      assert.deepEqual(await page.evaluate(() => window.__copied), []);
    } finally { await page.close(); }
  });

  test('the back chip closes the record to its table, as Close does (Feature #424)', async () => {
    const page = await open(sized);
    try {
      await page.click('#main .record-bar .record-back');
      await page.waitForSelector('#main .wv-grid tbody tr[data-eid]');
      assert.equal(await page.evaluate(() => location.hash), `#/table/${table}`);
      assert.equal(await page.evaluate(() => !!document.querySelector('#dock:not([hidden]) textarea.name-edit')), false, 'no record stays open');
    } finally { await page.close(); }
  });

  test('the record menu reaches the space and holds Close (Feature #424, Feature #377)', async () => {
    const page = await open(sized);
    try {
      await page.click('#main .record-bar .dots-btn');
      await page.waitForSelector('.wv-menu-item, [role="menuitem"]');
      const rows = await page.evaluate(() => [...document.querySelectorAll('[role="menuitem"]')].map((n) => ({ text: n.innerText.replace(/\s+/g, ' ').trim(), href: n.getAttribute('href') })));
      assert.equal(rows[0].text, 'Backlog', `the space leads the menu: ${JSON.stringify(rows)}`);
      assert.equal(await page.locator('#main .nav-menu').count(), 1, 'one navigation button, moved into the row');
      assert.equal(rows[0].href, `#/space/${space}`);
      assert.ok(rows.some((r) => r.text === 'Close'), `Close is on the menu: ${JSON.stringify(rows)}`);
      await page.locator('.chip-pop.wv-menu .wv-menu-label', { hasText: /^Close$/ }).click();
      await page.waitForSelector('#main .wv-grid tbody tr[data-eid]');
      assert.equal(await page.evaluate(() => location.hash), `#/table/${table}`);
    } finally { await page.close(); }
  });

  test('a record with a cover banner keeps the full header on a phone (Feature #424)', async () => {
    const page = await open(sized);
    try {
      await page.evaluate(() => {
        const cover = document.createElement('div');
        cover.className = 'entity-cover';
        cover.style.height = '120px';
        document.querySelector('#main > .view-header').prepend(cover);
      });
      await page.waitForTimeout(300);
      const m = await read(page);
      assert.deepEqual(m.gone.sort(), ['.view-header .crumb-copy', '.view-header .page-close', '.view-header .record-kind', '.view-header > .crumb-row'], 'the crumb row and its buttons are back');
      assert.equal(m.order[1], null, 'the back chip is not drawn');
      assert.equal(m.order[2], null, 'the #id button is not drawn');
      assert.equal(await page.locator('#main .view-header > .crumb-row > .nav-menu').isVisible(), true, 'the navigation button is back in the crumb row and shows');
    } finally { await page.close(); }
  });

  test('a long table name cuts on one line and a five-digit record number still shows whole (Feature #424)', async () => {
    const page = await open(sized, long);
    try {
      await page.evaluate(() => { document.querySelector('#main .record-copy > .record-pid').textContent = '#12345'; });
      await page.waitForTimeout(200);
      const m = await page.evaluate(() => {
        const bar = document.querySelector('#main .view-header > .record-bar');
        const box = (sel) => bar.querySelector(sel).getBoundingClientRect().toJSON();
        const name = bar.querySelector('.record-back > .crumb-nm');
        const pid = bar.querySelector('.record-copy > .record-pid');
        return {
          bar: bar.getBoundingClientRect().toJSON(), chip: box('.record-back'), copy: box('.record-copy'), pid: pid.getBoundingClientRect().toJSON(), share: box('.table-share-btn'), nav: box('.nav-menu'),
          nameCut: name.scrollWidth > name.clientWidth, nameLines: Math.round(name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight)),
          scroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      assert.equal(Math.round(m.chip.height), 36, `the chip keeps its 36 px pill: ${JSON.stringify(m.chip)}`);
      assert.equal(m.nameLines, 1, 'the table name keeps to one line');
      assert.ok(m.nameCut, 'and cuts with an ellipsis');
      assert.ok(m.chip.width >= 44 && m.chip.left >= m.nav.right - 0.5, `the chip gives way without leaving the row: ${JSON.stringify(m.chip)}`);
      assert.ok(m.pid.left >= m.copy.left - 0.5 && m.pid.right <= m.copy.right + 0.5, `the record number shows whole inside its button: ${JSON.stringify({ pid: m.pid, copy: m.copy })}`);
      assert.ok(m.copy.left >= m.chip.right - 0.5 && m.copy.right <= m.share.left + 0.5, `the number sits between the chip and Share: ${JSON.stringify({ chip: m.chip, copy: m.copy, share: m.share })}`);
      assert.equal(Math.round(m.bar.height), 60);
      assert.equal(m.scroll, 0, 'the page does not scroll sideways');
    } finally { await page.close(); }
  });

  test('the title in the row follows a rename (Feature #424)', async () => {
    const page = await open(sized);
    try {
      await page.fill('#main textarea.name-edit', 'Renamed here');
      assert.equal(await page.evaluate(() => document.querySelector('#main .record-where-title').textContent), 'Renamed here');
    } finally { await page.close(); }
  });

  test('the row does not fade its title for a reader who asked for less motion (Feature #424)', async () => {
    const page = await open(() => sized({ reducedMotion: 'reduce' }));
    try {
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#main .record-where-title')).transitionDuration), '0s');
    } finally { await page.close(); }
  });

  test('a record docked full screen on a phone keeps its own header (Feature #424)', async () => {
    const page = await open(sized, peek, '#dock:not([hidden]) textarea.name-edit');
    try {
      const m = await page.evaluate(() => ({
        slim: document.querySelectorAll('#dock :is(.record-lead, .record-where, .record-copy)').length,
        crumbs: !!document.querySelector('#dock .view-header > .crumb-row')?.getClientRects().length,
        sticky: getComputedStyle(document.querySelector('#dock .view-header > .crumb-row')).position,
      }));
      assert.deepEqual(m, { slim: 0, crumbs: true, sticky: 'sticky' });
    } finally { await page.close(); }
  });

  test('from 720 px the record page keeps its three-row header (Feature #424)', async () => {
    for (const width of [720, 1280]) {
      const page = await open(() => browser.newPage({ viewport: { width, height: 800 } }));
      try {
        const m = await read(page);
        assert.equal(m.sticky, 'sticky', `${width}: the whole header pins`);
        assert.equal(m.order[1], null, `${width}: no back chip`);
        assert.equal(m.order[2], null, `${width}: no #id button`);
        assert.deepEqual(m.gone.sort(), ['.view-header .crumb-copy', '.view-header .page-close', '.view-header .record-kind', '.view-header > .crumb-row'], `${width}: the crumb row, Close, Copy permalink and the #id all show`);
        const head = await page.evaluate(() => Math.round(document.querySelector('#main > .view-header').getBoundingClientRect().height));
        assert.equal(m.viewH, `${head}px`, `${width}: sections pin under the whole header`);
        await scrollMain(page, 760);
        const far = await read(page);
        assert.ok(far.heading && far.heading.top >= far.main.top, `${width}: the heading stays pinned`);
      } finally { await page.close(); }
    }
  });
}
