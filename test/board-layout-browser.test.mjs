import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { launch, eventually, atRest, toggleActivity } from './lib/browser.mjs';
import { openPane } from './lib/view-pane.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let x = 0xffffffff; for (const b of buf) x = CRC[(x ^ b) & 0xff] ^ (x >>> 8); return (x ^ 0xffffffff) >>> 0; };
const pngChunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, sum]); };
const pngOf = (w, h) => {
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h, 160);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', head), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
};

let list, ids, pics;
const s = await launch('board layout', (weave) => {
  weave.createSpace({ name: 'Buyer' });
  list = weave.createTable({ space: 'Buyer', name: 'Shopping List' });
  weave.updateTable(list.id, { noun: 'item' });
  weave.addField(list.id, { name: 'State', type: 'select', config: { options: [{ name: 'Research' }, { name: 'Ready to Buy', hue: 'green' }, { name: 'Bought', hue: 'blue' }] } });
  weave.addField(list.id, { name: 'Best Price', type: 'number', config: { format: 'currency', currency: 'USD' } });
  weave.addField(list.id, { name: 'Photo', type: 'attachments', config: { multiple: false, preview: 'cover', size: 'medium' } });
  weave.addField(list.id, { name: 'Unpicked', type: 'text' });
});

if (s) {
  const { base, browser, weave } = s;
  const seed = (view = {}) => {
    for (const e of weave.listEntities(list.id)) weave.deleteEntity(e.id, { hard: true });
    const mk = (name, State, price) => weave.createEntity(list.id, { name, values: { State, 'Best Price': price } }).id;
    ids = {
      desk: mk('Standing desk', 'Ready to Buy', 449),
      chair: mk('Chair', 'Ready to Buy', 939),
      mat: mk('Walking mat', 'Ready to Buy', 1045),
      pants: mk('Black pants', 'Research', 210),
      shoes: mk('Dress shoes', 'Research', 126),
    };
    pics = {
      desk: weave.attachToField(ids.desk, 'Photo', { name: 'desk.png', mime: 'image/png', bytes: PNG }),
      chair: weave.attachToField(ids.chair, 'Photo', { name: 'chair.png', mime: 'image/png', bytes: PNG }),
    };
    for (const v of weave.tableView(list).views) if (v.name !== 'Standard') weave.tableView(`${list.id}/${v.id}`, { delete: true });
    weave.tableView(`${list.id}/Standard`, {
      layout: 'board', groups: null, picture: null, fit: null, frame: null, flow: null, group: ['State'], completedBy: null, density: 'comfortable',
      fields: ['Name', 'State', 'Best Price', 'Photo'], collapsed: null, order: null, filters: {}, sort: [], ...view,
    });
  };
  const open = async ({ theme = 'light', width = 1280, height = 900 } = {}) => {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.errors = errors;
    await page.goto(`${base}/#/table/${list.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.wv-board .tile');
    return page;
  };
  const view = () => weave.tableView(`${list.id}/Standard`);
  const valueOf = (id, f) => weave.readEntity(id).fields[f];
  const pid = (id) => weave.readEntity(id).publicId;
  const tilesIn = (page, key) => page.$$eval(`.board-group[data-key="${key}"] .tile`, (ts) => ts.map((t) => t.dataset.eid));
  const tile = (id) => `.wv-board .tile[data-eid="${id}"]`;
  const drag = async (page, fromSel, toSel, { dx = 0, dy = 0, at = 'center' } = {}) => {
    const from = await page.locator(fromSel).boundingBox();
    const to = await page.locator(toSel).boundingBox();
    const x0 = from.x + from.width / 2, y0 = from.y + Math.min(14, from.height / 2);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move(x0 + 6, y0 + 6, { steps: 3 });
    const tx = at === 'right' ? to.x + to.width - 4 : to.x + to.width / 2;
    await page.mouse.move(tx + dx, to.y + to.height / 2 + dy, { steps: 12 });
    await page.mouse.move(tx + dx + 1, to.y + to.height / 2 + dy + 1, { steps: 2 });
    await page.mouse.up();
  };

  test('groups collapse to a narrow rail and restore after reload', async () => {
    seed({ picture: 'off' });
    const page = await open();
    try {
      const group = page.locator('.board-group[data-key="Research"]');
      const fold = group.locator('.list-fold');
      await fold.click();
      assert.equal(await fold.getAttribute('aria-expanded'), 'false');
      assert.ok((await group.boundingBox()).width < 80);
      assert.equal(await group.locator('.board-cards').isVisible(), false);
      await eventually(() => view().collapsed?.includes('Research'), true);
      await page.reload();
      await page.waitForSelector('.board-group.shut');
      await page.locator('.board-group[data-key="Research"] .list-fold').click();
      assert.equal(await group.locator('.tile').count(), 2);
      await eventually(() => view().collapsed?.includes('Research'), false);
    } finally { await page.close(); }
  });

  test('card density changes spacing and selection never covers the ID or title in either theme', async () => {
    for (const theme of ['light', 'dark']) {
      const heights = [];
      for (const density of ['compact', 'comfortable', 'spacious']) {
        seed({ picture: 'off', density });
        const page = await open({ theme });
        try {
          const card = page.locator(tile(ids.desk));
          await card.hover();
          heights.push((await card.boundingBox()).height);
          const pick = await card.locator('.tile-pick').boundingBox();
          for (const selector of ['.tile-id', '.tile-title']) {
            const text = await card.locator(selector).boundingBox();
            assert.ok(pick.x >= text.x + text.width || pick.x + pick.width <= text.x || pick.y >= text.y + text.height || pick.y + pick.height <= text.y);
          }
          assert.equal(await page.locator('.board-wrap').evaluate((n) => getComputedStyle(n).borderTopWidth), '0px');
          if (density === 'comfortable') {
            await openPane(page, 'display');
            await page.locator('#view-pane .vp-density .seg-opt', { hasText: 'Compact' }).click();
            assert.equal(await page.locator('.board-wrap').getAttribute('data-density'), 'compact');
            assert.ok((await card.boundingBox()).height < heights[1]);
            await eventually(() => view().density, 'compact');
          }
        } finally { await page.close(); }
      }
      assert.ok(heights[0] < heights[1] && heights[1] < heights[2], `${theme}: density heights ${heights}`);
    }
  });

  test('side by side draws one card per row, a column per State option, and the cover picture', async () => {
    seed();
    for (const theme of ['light', 'dark']) {
      const page = await open({ theme });
      try {
        assert.equal(await page.locator('.wv-board').getAttribute('data-groups'), 'side', 'side by side is the default');
        assert.equal(await page.locator('.wv-board .tile').count(), 5, 'one card per row');
        assert.deepEqual(await page.$$eval('.wv-board > .board-group', (gs) => gs.map((g) => g.dataset.key)), ['Research', 'Ready to Buy', 'Bought']);
        assert.equal(await page.locator('.board-group[data-key="Bought"] .tile').count(), 0);
        assert.equal(await page.locator('.board-group[data-key="Bought"] .board-empty').count(), 1, 'an empty column still shows, as a drop target');
        assert.match(await page.locator(`${tile(ids.desk)} .tile-cover img`).getAttribute('src'), new RegExp(`/api/files/${pics.desk.id}(\\?preview)?$`), 'the card loads the cover, through its small preview when it has one');
        assert.equal(await page.locator(`${tile(ids.mat)} .tile-cover.is-empty`).count(), 1, 'a row with no picture keeps the card shape');
        assert.equal(await page.locator(`${tile(ids.desk)} .tile-title`).getAttribute('draggable'), 'false', 'the title link never starts a native link drag');
        assert.equal(await page.locator(`${tile(ids.desk)} .tile-field[data-field="Photo"]`).count(), 0, 'the cover field is the picture, not a card field');
        const col = await page.locator('.board-group[data-key="Research"]').evaluate((n) => n.getBoundingClientRect().width);
        assert.equal(Math.round(col), 232, 'a medium picture gives 232 px columns');
        const ink = await page.locator('.tile-title').first().evaluate((n) => getComputedStyle(n).color);
        const card = await page.locator('.tile').first().evaluate((n) => getComputedStyle(n).backgroundColor);
        assert.notEqual(ink, card, `${theme}: titles read against the card`);
        assert.deepEqual(page.errors, []);
      } finally { await page.close(); }
    }
  });

  test('a long title wraps to its line budget inside the card and nothing is sliced (Issues #1123, #1835)', async () => {
    seed();
    const long = weave.createEntity(list.id, { name: 'Standing desk: a title that runs well past the card so the tile has to wrap it somewhere sensible', values: { State: 'Research' } }).id;
    const page = await open();
    try {
      const title = page.locator(`${tile(long)} .tile-title`);
      await atRest(title);
      const box = (n) => ({ height: n.getBoundingClientRect().height, over: n.scrollWidth - n.clientWidth, lines: n.getClientRects().length });
      const got = await title.evaluate(box);
      const short = await page.locator(`${tile(ids.pants)} .tile-title`).evaluate(box);
      assert.ok(got.height > short.height, `the long title takes more lines than a short one: ${JSON.stringify({ got, short })}`);
      assert.ok(got.over <= 1, `no title text runs past the card: ${got.over}px hidden`);
      assert.equal(await title.evaluate((n) => getComputedStyle(n).webkitLineClamp), '2', 'the title ends on the second whole line at Comfortable (Feature #354)');
      assert.equal(await title.evaluate((n) => n.textContent), weave.readEntity(long).name, 'the whole name stays on the card for the record page');
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });

  test('picture off draws no cover; stacked sizes cards from the picture size', async () => {
    seed({ picture: 'off' });
    let page = await open();
    try {
      assert.equal(await page.locator('.wv-board .tile-cover').count(), 0);
    } finally { await page.close(); }
    seed({ groups: 'stacked', picture: 'small', group: null });
    page = await open();
    try {
      assert.equal(await page.locator('.wv-board').getAttribute('data-groups'), 'stacked');
      const w = await page.locator('.wv-board .tile').first().evaluate((n) => n.getBoundingClientRect().width);
      assert.ok(w >= 132 && w < 188, `a small card is at least 132 px and under the medium size: ${w}`);
    } finally { await page.close(); }
  });

  test('a drop keeps its board connected until the lifted card settles', async () => {
    seed({ picture: 'off' });
    const page = await open();
    try {
      await page.evaluate(() => {
        window.boardSettlingCuts = [];
        new MutationObserver((changes) => {
          for (const change of changes) for (const node of change.removedNodes) {
            if (node.nodeType === 1 && node.matches('.board-wrap') && node.querySelector('.wv-reorder-lift')) window.boardSettlingCuts.push(true);
          }
        }).observe(document.querySelector('#main'), { childList: true });
      });
      await drag(page, tile(ids.pants), '.board-group[data-key="Bought"] .board-empty');
      await page.waitForFunction((id) => !!document.querySelector(`.board-group[data-key="Bought"] .tile[data-eid="${id}"]:not(.wv-reorder-slot)`), ids.pants);
      assert.deepEqual(await page.evaluate(() => window.boardSettlingCuts), []);
      assert.equal(await eventually(() => valueOf(ids.pants, 'State'), 'Bought'), 'Bought');
    } finally { await page.close(); }
  });

  test('dragging a card into another column writes State, and Undo puts it back', async () => {
    seed();
    const page = await open();
    try {
      await drag(page, tile(ids.pants), '.board-group[data-key="Bought"] .board-empty');
      assert.equal(await eventually(() => valueOf(ids.pants, 'State'), 'Bought'), 'Bought', 'the card lands in the empty column, not the one beside it');
      await page.waitForFunction((id) => !!document.querySelector(`.board-group[data-key="Bought"] .tile[data-eid="${id}"]`), ids.pants);
      const note = page.locator('.wv-toast', { hasText: `#${pid(ids.pants)} moved to Bought` });
      await note.waitFor();
      await note.locator('.wv-toast-action').click();
      assert.equal(await eventually(() => valueOf(ids.pants, 'State'), 'Research'), 'Research');
      await page.waitForFunction((id) => !!document.querySelector(`.board-group[data-key="Research"] .tile[data-eid="${id}"]`), ids.pants);
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });

  test('a failed group move restores the saved card position', async () => {
    seed({ picture: 'off' });
    const page = await open();
    try {
      await page.route(`**/api/entities/${ids.pants}`, (route) => route.request().method() === 'PATCH'
        ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Move refused' }) }) : route.continue());
      await drag(page, tile(ids.pants), '.board-group[data-key="Bought"] .board-empty');
      await page.locator('.wv-toast', { hasText: 'Move refused' }).waitFor();
      await page.locator(`.board-group[data-key="Research"] ${tile(ids.pants).replace('.wv-board ', '')}`).waitFor();
      assert.equal(valueOf(ids.pants, 'State'), 'Research');
    } finally { await page.close(); }
  });

  test('with no groups and Manual order a drag saves the order in reading order', async () => {
    seed({ groups: 'stacked', group: null });
    const page = await open();
    try {
      const before = await tilesIn(page, '');
      assert.deepEqual(before, [ids.desk, ids.chair, ids.mat, ids.pants, ids.shoes]);
      await drag(page, tile(ids.desk), tile(ids.mat), { at: 'right' });
      const want = [ids.chair, ids.mat, ids.desk, ids.pants, ids.shoes].map(pid);
      await eventually(() => JSON.stringify(view().order ?? []), JSON.stringify(want));
      await page.waitForFunction((n) => document.querySelectorAll('.wv-board .tile').length === n, 5);
      assert.deepEqual(await tilesIn(page, ''), [ids.chair, ids.mat, ids.desk, ids.pants, ids.shoes]);
    } finally { await page.close(); }
  });

  test('a sort turns hand order off and the footer says to choose Manual; another column still takes the card', async () => {
    seed({ sort: [{ field: 'Best Price', dir: 'asc' }] });
    const page = await open();
    try {
      assert.match(await page.locator('.board-footer').textContent(), /choose Manual/);
      assert.deepEqual(await tilesIn(page, 'Ready to Buy'), [ids.desk, ids.chair, ids.mat], 'cheapest first');
      await drag(page, tile(ids.mat), tile(ids.desk), { dy: -10 });
      await page.waitForFunction((want) => [...document.querySelectorAll('.board-group[data-key="Ready to Buy"] .tile')].map((t) => t.dataset.eid).join() === want, [ids.desk, ids.chair, ids.mat].join());
      assert.equal(view().order, undefined, 'no hand order is saved while sorted');
      await drag(page, tile(ids.mat), '.board-group[data-key="Bought"] .board-empty');
      assert.equal(await eventually(() => valueOf(ids.mat, 'State'), 'Bought'), 'Bought');
    } finally { await page.close(); }
  });

  test('a card click opens the record in the pane beside the board; another card swaps it; Activity opens the side pane; Esc closes', async () => {
    seed();
    const page = await open();
    try {
      await page.click(`${tile(ids.desk)} .tile-title`);
      await page.waitForSelector('#dock:not([hidden]) .name-edit');
      assert.equal(await page.inputValue('#dock .name-edit'), 'Standing desk');
      assert.equal(await page.evaluate(() => location.hash), `#/table/${list.id}?e=${ids.desk}`);
      assert.equal(await page.locator(`${tile(ids.desk)}.row-docked`).count(), 1, 'the open card is outlined');
      const board = await page.locator('#main').boundingBox();
      const dock = await page.locator('#dock').boundingBox();
      assert.ok(dock.x >= board.x + board.width - 1, 'the pane sits to the right of the board');
      await page.click(`${tile(ids.chair)} .tile-body`, { position: { x: 4, y: 4 } });
      await page.waitForFunction(() => document.querySelector('#dock .name-edit')?.value === 'Chair');
      assert.equal(await page.locator('.wv-board .tile.row-docked').count(), 1);
      assert.equal(await page.locator(`${tile(ids.chair)}.row-docked`).count(), 1, 'the outline moves with the record');
      for (const [id, part, name] of [[ids.pants, '.tile-cover', 'Black pants'], [ids.shoes, '.tile-field[data-field="Best Price"] dt', 'Dress shoes'], [ids.mat, '.tile-body', 'Walking mat']]) {
        await page.click(`${tile(id)} ${part}`, { position: { x: 4, y: 4 } });
        await page.waitForFunction((n) => document.querySelector('#dock .name-edit')?.value === n, name);
      }
      await page.click(`${tile(ids.chair)} .tile-field[data-field="State"] .chip-trigger`);
      assert.equal(await page.locator('.picker-pop').count(), 1, 'a field value opens its own editor');
      assert.equal(await page.locator('#dock .name-edit').inputValue(), 'Walking mat', 'and leaves the pane on the record it held (Issue #1832)');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.picker-pop', { state: 'detached' });
      await toggleActivity(page, '#dock');
      await page.waitForSelector('#side:not([hidden]) aside.wv-activity');
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press('Escape');
      await page.waitForSelector('#side', { state: 'hidden' });
      await page.keyboard.press('Escape');
      await page.waitForSelector('#dock', { state: 'hidden' });
      assert.equal(await page.locator('.wv-board .tile.row-docked').count(), 0);
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });

  test('on a phone the card opens the full-screen sheet', async () => {
    seed();
    const page = await open({ width: 375, height: 812 });
    try {
      await page.click(`${tile(ids.desk)} .tile-title`);
      await page.waitForSelector('#dock:not([hidden]) .name-edit');
      const r = await page.locator('#dock').boundingBox();
      assert.ok(r.x <= 1 && r.width >= 374, `the pane covers the screen: ${JSON.stringify(r)}`);
    } finally { await page.close(); }
  });

  test('a card field edits like a table cell: the State picker moves the card; Best Price saves and repaints', async () => {
    seed();
    const page = await open();
    try {
      await page.click(`${tile(ids.shoes)} .tile-field[data-field="State"] .chip-trigger`);
      await page.locator('.picker-pop .picker-row', { hasText: 'Ready to Buy' }).first().click();
      assert.equal(await eventually(() => valueOf(ids.shoes, 'State'), 'Ready to Buy'), 'Ready to Buy');
      await page.waitForFunction((id) => !!document.querySelector(`.board-group[data-key="Ready to Buy"] .tile[data-eid="${id}"]`), ids.shoes);
      assert.ok(await page.locator('#dock').isHidden(), 'a click on a field value edits it and opens no record (Issue #1832)');
      await page.click(`${tile(ids.desk)} .tile-field[data-field="Best Price"] .num-dressed`);
      const price = page.locator(`${tile(ids.desk)} .tile-field[data-field="Best Price"] input.inline-edit`);
      await price.fill('399');
      await price.press('Enter');
      assert.equal(await eventually(() => weave.readEntity(ids.desk).raw['Best Price'], 399), 399);
      await page.waitForFunction((id) => /399/.test(document.querySelector(`.wv-board .tile[data-eid="${id}"] .tile-field[data-field="Best Price"]`)?.textContent + (document.querySelector(`.wv-board .tile[data-eid="${id}"] .tile-field[data-field="Best Price"] input`)?.value ?? '')), ids.desk);
    } finally { await page.close(); }
  });

  test('at 375 px stacked gives two columns, side by side scrolls inside the board, and the page never scrolls sideways', async () => {
    seed({ groups: 'stacked' });
    let page = await open({ width: 375, height: 812 });
    try {
      const xs = await page.$$eval('.board-group[data-key="Ready to Buy"] .tile', (ts) => [...new Set(ts.map((t) => Math.round(t.getBoundingClientRect().left)))]);
      assert.equal(xs.length, 2, `two columns of cards: ${xs}`);
      assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth), 375);
    } finally { await page.close(); }
    seed();
    page = await open({ width: 375, height: 812 });
    try {
      const board = await page.locator('.wv-board').evaluate((n) => ({ sw: n.scrollWidth, cw: n.clientWidth, ox: getComputedStyle(n).overflowX }));
      assert.ok(board.sw > board.cw && /auto|scroll/.test(board.ox), `the board scrolls sideways: ${JSON.stringify(board)}`);
      assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth), 375);
    } finally { await page.close(); }
  });

  test('the View pane\'s Display offers Board with the Columns and Gallery presets', async () => {
    const sort = [{ field: 'Best Price', dir: 'desc' }];
    seed({ layout: 'table', sort });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      await page.goto(`${base}/#/table/${list.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.wv-grid tbody tr.entity-row');
      await openPane(page, 'display');
      await page.click('#view-pane .view-layout .seg-opt:text-is("Board")');
      await page.waitForSelector('.wv-board .tile');
      assert.equal(view().layout, 'board');
      await openPane(page, 'display');
      await page.click('.board-preset:text-is("Gallery")');
      await eventually(() => view().groups, 'stacked');
      assert.equal(view().picture, 'medium', 'Gallery shows the cover at its own size');
      assert.deepEqual(view().sort, sort, 'Gallery leaves Sort as stored');
      await openPane(page, 'display');
      await page.click('.board-preset:text-is("Columns")');
      await eventually(() => view().groups, 'side');
      assert.equal(view().picture, 'off');
      assert.deepEqual(view().sort, sort, 'Columns leaves Sort as stored');
      await openPane(page, 'display');
      await page.click('.board-picture .seg-opt:text-is("Large")');
      await eventually(() => view().picture, 'large');
      await page.waitForFunction(() => document.querySelector('.wv-board')?.dataset.picture === 'large');
    } finally { await page.close(); }
  });

  const shaped = (view) => {
    seed({ groups: 'stacked', picture: 'medium', group: null, ...view });
    weave.attachToField(ids.desk, 'Photo', { name: 'wide.png', mime: 'image/png', bytes: pngOf(800, 200) });
    weave.attachToField(ids.chair, 'Photo', { name: 'tall.png', mime: 'image/png', bytes: pngOf(300, 900) });
    weave.attachToField(ids.pants, 'Photo', { name: 'tiny.png', mime: 'image/png', bytes: pngOf(24, 24) });
  };
  const loaded = (page) => page.waitForFunction(() => [...document.querySelectorAll('.wv-board .tile-cover img')].every((i) => i.complete && i.naturalWidth));
  const coverRatio = (page, id) => page.locator(`${tile(id)} .tile-cover`).evaluate((n) => { const r = n.getBoundingClientRect(); return Math.round((r.height / r.width) * 100) / 100; });
  const imgWidth = (page, id) => page.locator(`${tile(id)} .tile-cover img`).evaluate((n) => Math.round(n.getBoundingClientRect().width));

  test('each fit mode shapes the cover: Crop and Fit keep the card shape, Original follows the picture, Capped holds it between 2:3 and 2:1 (Issue #1280)', async () => {
    const expect = {
      crop: { desk: 0.75, chair: 0.75, fit: 'cover' },
      fit: { desk: 0.75, chair: 0.75, fit: 'scale-down' },
      original: { desk: 0.25, chair: 3, fit: 'fill' },
      capped: { desk: 0.5, chair: 1.5, fit: 'cover' },
    };
    for (const [mode, want] of Object.entries(expect)) {
      shaped({ fit: mode });
      const page = await open();
      try {
        await loaded(page);
        assert.equal(await page.locator('.wv-board').getAttribute('data-fit'), mode);
        assert.equal(await coverRatio(page, ids.desk), want.desk, `${mode}: the 4:1 picture's cover`);
        assert.equal(await coverRatio(page, ids.chair), want.chair, `${mode}: the 1:3 picture's cover`);
        if (mode === 'original' || mode === 'capped') assert.equal(await imgWidth(page, ids.pants), 24, `${mode}: a 24 px picture keeps its own size`);
        if (mode !== 'original') assert.equal(await page.locator(`${tile(ids.desk)} .tile-cover img`).evaluate((n) => getComputedStyle(n).objectFit), want.fit);
        if (mode === 'crop' || mode === 'fit') assert.equal(await page.locator(`${tile(ids.chair)} .tile-cover img`).evaluate((n) => Math.round(n.getBoundingClientRect().height) - Math.round(n.parentElement.getBoundingClientRect().height)), 0, `${mode}: a tall picture's box stays inside the card shape`);
        assert.equal(await page.locator(`${tile(ids.mat)} .tile-cover.is-empty`).count(), 1, `${mode}: a row with no picture keeps its placeholder`);
        assert.deepEqual(page.errors, []);
      } finally { await page.close(); }
    }
    shaped({ fit: 'crop', frame: '1:1' });
    const page = await open();
    try {
      await loaded(page);
      assert.equal(await coverRatio(page, ids.desk), 1, 'frame 1:1 makes square covers');
    } finally { await page.close(); }
  });

  test('uneven cards pack into masonry by default and line up in rows on request (Issue #1280)', async () => {
    const firstRowGap = (page) => page.$$eval('.wv-board .board-cards > .tile', (ts) => {
      const boxes = ts.map((t) => t.getBoundingClientRect());
      const top = Math.min(...boxes.map((b) => b.top));
      const first = boxes.filter((b) => Math.abs(b.top - top) < 2);
      const rest = boxes.filter((b) => Math.abs(b.top - top) >= 2);
      return { rest: rest.length, under: Math.min(...rest.map((b) => b.top)) - Math.max(...first.map((b) => b.bottom)) };
    });
    shaped({ fit: 'original' });
    let page = await open({ width: 640 });
    try {
      await loaded(page);
      await atRest(page.locator('.wv-board'));
      const got = await firstRowGap(page);
      assert.ok(got.rest > 0, 'the cards wrap to a second row');
      assert.ok(got.under < 0, `masonry starts a card under a short one before the tall one ends: ${JSON.stringify(got)}`);
    } finally { await page.close(); }
    shaped({ fit: 'original', flow: 'rows' });
    page = await open({ width: 640 });
    try {
      await loaded(page);
      const got = await firstRowGap(page);
      assert.ok(got.under >= 0, `rows start the second row below the tallest card: ${JSON.stringify(got)}`);
    } finally { await page.close(); }
  });

  test('the Display pane offers Fit, Card shape for Crop and Fit, and Uneven cards for Original and Capped (Issue #1280)', async () => {
    shaped({});
    const page = await open();
    try {
      await openPane(page, 'display');
      await page.waitForSelector('#view-pane .board-fit');
      assert.equal(await page.locator('.board-frame').count(), 1, 'Crop offers a card shape');
      assert.equal(await page.locator('.board-flow').count(), 0);
      await page.click('.board-fit .seg-opt:text-is("Original")');
      await eventually(() => view().fit, 'original');
      await page.waitForFunction(() => document.querySelector('.wv-board')?.dataset.fit === 'original');
      await openPane(page, 'display');
      await page.waitForSelector('#view-pane .board-flow');
      assert.equal(await page.locator('.board-frame').count(), 0, 'Original has no fixed card shape');
      await page.click('.board-flow .seg-opt:text-is("Rows")');
      await eventually(() => view().flow, 'rows');
      await openPane(page, 'display');
      await page.click('.board-fit .seg-opt:text-is("Crop")');
      await eventually(() => view().fit, 'crop');
      await openPane(page, 'display');
      await page.click('.board-frame .seg-opt:text-is("16:9")');
      await eventually(() => view().frame, '16:9');
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });

  test('the Columns preset writes the board knobs it owns and leaves Group alone (Issue #1834)', async () => {
    seed({ groups: 'stacked', picture: 'medium', group: null });
    const page = await open();
    try {
      await openPane(page, 'display');
      await page.click('.board-preset:text-is("Columns")');
      await eventually(() => view().groups, 'side');
      assert.equal(view().picture, 'off');
      assert.deepEqual(view().group ?? [], [], 'the board a person ungrouped stays ungrouped');
      await page.waitForSelector('.wv-board .tile');
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });
  for (const theme of ['light', 'dark']) {
    for (const width of [1280, 375]) {
      test(`the Columns preset keeps the view's stored Sort and the cards stay sorted (Issue #1908, ${theme}, ${width} px)`, async () => {
        const sort = [{ field: 'Best Price', dir: 'desc' }];
        seed({ groups: 'stacked', picture: 'medium', sort });
        const sorted = [ids.mat, ids.chair, ids.desk];
        const page = await open({ theme, width });
        try {
          assert.equal(await page.getAttribute('html', 'data-bs-theme'), theme);
          assert.deepEqual(await tilesIn(page, 'Ready to Buy'), sorted, 'priciest first before the pick');
          if (width < 600) {
            await page.click('.table-tools-btn');
            await page.click('.table-view-btn');
            await page.waitForSelector('.table-view-popover .board-preset');
          } else await openPane(page, 'display');
          const columns = page.locator('.board-preset:text-is("Columns")');
          assert.doesNotMatch(await columns.getAttribute('title'), /Manual/, 'the button no longer promises Manual order');
          await columns.click();
          await eventually(() => view().groups, 'side');
          assert.equal(view().picture, 'off');
          assert.deepEqual(view().sort, sort, 'Sort stays as stored');
          assert.match(JSON.stringify(view().group), /State/, 'the column field stays State');
          await page.waitForFunction(() => document.querySelector('.wv-board')?.dataset.groups === 'side' && document.querySelector('.wv-board')?.dataset.picture === 'off');
          assert.deepEqual(await tilesIn(page, 'Ready to Buy'), sorted, 'the cards are still priciest first');
          assert.match(await page.locator('.board-footer').textContent(), /Sorted by Best Price/);
          assert.deepEqual(page.errors, []);
        } finally { await page.close(); }
      });
    }
  }
  test('the Display pane offers Fit and its shape rows only while the board shows a picture (Issue #1834)', async () => {
    shaped({ picture: 'off', fit: 'capped' });
    const page = await open();
    try {
      await openPane(page, 'display');
      await page.waitForSelector('#view-pane .board-picture');
      assert.equal(await page.locator('.wv-board .tile-cover').count(), 0, 'no picture on the cards for a fit to shape');
      assert.equal(await page.locator('#view-pane .board-fit').count(), 0, 'so Fit stays out of the pane');
      assert.equal(await page.locator('#view-pane .board-frame, #view-pane .board-flow').count(), 0, 'and so do Card shape and Uneven cards');
      await page.click('.board-picture .seg-opt:text-is("Medium")');
      await eventually(() => view().picture, 'medium');
      await page.waitForSelector('#view-pane .board-fit');
      assert.equal(await page.locator('#view-pane .board-flow').count(), 1, 'a picture brings Fit back with the Uneven cards row Capped asks for');
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });
  test('hiding a field from the View pane keeps the board a board, in both themes (Issue #1213)', async () => {
    {
      const theme = 'light';
      for (const field of ['Photo', 'Best Price']) {
        seed({ picture: 'medium' });
        const page = await open({ theme });
        try {
          await openPane(page, 'fields');
          await page.locator(`#view-pane .table-field-row[data-field="${field}"] input`).click();
          await eventually(() => view().fields?.includes(field), false);
          await page.waitForFunction(() => !document.querySelector('.grid-loader:not([hidden])'));
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          assert.equal(await page.locator('#main .wv-board').count(), 1, `${field} hidden: the board is still drawn`);
          assert.equal(await page.locator('#main table.wv-grid').count(), 0, `${field} hidden: no table took its place`);
          assert.equal(await page.locator('#main .wv-board .tile').count(), 5);
          await page.reload({ waitUntil: 'networkidle' });
          await page.waitForSelector('.wv-board .tile');
          assert.equal(await page.locator('#main table.wv-grid').count(), 0, `${field} hidden: still a board after reload`);
          assert.deepEqual(page.errors, []);
        } finally { await page.close(); }
      }
    }
  });
  test('Hide empty groups drops the column with no cards and saves on the view (Feature #345)', async () => {
    seed();
    const page = await open();
    try {
      assert.equal(await page.locator('.board-group[data-key="Bought"]').count(), 1);
      const pane = await openPane(page, 'group');
      await pane.locator('[data-hide-empty]').click();
      assert.equal(await pane.locator('[data-hide-empty] input').isChecked(), true);
      await eventually(() => view().hideEmpty, true);
      await page.waitForFunction(() => !document.querySelector('.board-group[data-key="Bought"]'));
      assert.equal(await page.locator('.board-group[data-key="Research"] .tile').count(), 2);
      assert.equal(await page.locator('.board-group[data-key="Ready to Buy"] .tile').count(), 3);
      await pane.locator('[data-hide-empty]').click();
      await eventually(() => view().hideEmpty, undefined);
      await page.waitForSelector('.board-group[data-key="Bought"] .board-empty');
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });

  test('Compact draws a card as the name and three field chips, at most half the Comfortable height (Issue #1930)', async () => {
    const dense = weave.createTable({ space: 'Buyer', name: 'Dense' });
    weave.addField(dense.id, { name: 'State', type: 'select', config: { options: [{ name: 'Research' }, { name: 'Ready to Buy', hue: 'green' }] } });
    const notes = Array.from({ length: 13 }, (_, i) => `Note ${i + 1}`);
    for (const name of [...notes, 'Unpicked']) weave.addField(dense.id, { name, type: 'text' });
    weave.createEntity(dense.id, { name: 'Desk', values: { State: 'Research', ...Object.fromEntries(notes.map((n) => [n, 'short'])) } });
    const denseView = (density) => weave.tableView(`${dense.id}/Standard`, {
      layout: 'board', groups: 'stacked', picture: 'off', group: ['State'], density,
      fields: ['Name', 'State', ...notes], collapsed: null, order: null, filters: {}, sort: [],
    });
    const openDense = async (density) => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      page.on('pageerror', (e) => (page.errors ??= []).push(e.message));
      await page.goto(`${base}/#/table/${dense.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector(`.board-wrap[data-density="${density}"] .tile`);
      return page;
    };
    const drawn = {};
    for (const density of ['comfortable', 'compact']) {
      denseView(density);
      const page = await openDense(density);
      try {
        const card = page.locator('.wv-board .tile').first();
        drawn[density] = { height: (await card.boundingBox()).height, rows: await card.locator('.tile-field').count() };
        assert.deepEqual(page.errors ?? [], [], `${density}: no page error`);
      } finally { await page.close(); }
    }
    assert.equal(drawn.comfortable.rows, 14, `Comfortable keeps every card field, got ${drawn.comfortable.rows}`);
    assert.ok(drawn.compact.rows <= 3, `Compact draws at most three card fields, got ${drawn.compact.rows}`);
    assert.ok(drawn.compact.height <= drawn.comfortable.height / 2,
      `Compact card ${drawn.compact.height}px is at most half the Comfortable card ${drawn.comfortable.height}px`);

    denseView('comfortable');
    const page = await openDense('comfortable');
    try {
      await openPane(page, 'display');
      const card = page.locator('.wv-board .tile').first();
      const pick = async (label) => {
        await page.locator('#view-pane .vp-density .seg-opt', { hasText: label }).click();
        await page.waitForSelector(`.board-wrap[data-density="${label.toLowerCase()}"] .tile`);
        return eventually(() => card.locator('.tile-field').count(), label === 'Compact' ? 3 : 14);
      };
      assert.equal(await pick('Compact'), 3, 'the switch to Compact redraws the card with three fields');
      assert.ok((await card.boundingBox()).height <= drawn.comfortable.height / 2, 'the redrawn Compact card is at most half the Comfortable height');
      assert.equal(await pick('Comfortable'), 14, 'the switch back to Comfortable puts every field back');
      assert.equal(await pick('Compact'), 3, 'a second switch to Compact caps the fields again');
      assert.deepEqual(page.errors ?? [], [], 'no page error on a density round trip');
    } finally { await page.close(); }
  });
}
