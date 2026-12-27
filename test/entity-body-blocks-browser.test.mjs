import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, styleOf } from './lib/browser.mjs';

let people;

const s = await launch('entity body blocks', (weave) => {
  weave.createSpace({ name: 'Showcase' });
  people = weave.createTable({ space: 'Showcase', name: 'Person' });
});
if (s) {
  const { base, browser, weave } = s;
  let n = 0;
  const build = () => {
    const db = weave.createTable({ space: 'Showcase', name: `Part ${++n}` });
    weave.addField(db, { name: 'Vendor', type: 'text' });
    weave.addField(db, { name: 'Batch', type: 'text' });
    weave.addField(db, { name: 'Brief', type: 'document' });
    weave.addField(db, { name: 'Files', type: 'attachments' });
    weave.addRelation(db, { name: 'Peers', targetDb: people, cardinality: 'many-to-many', inverseName: `Owns ${n}` });
    const id = weave.createEntity(db, { name: 'Sensor board', values: { Vendor: 'Nordic', Peers: [weave.createEntity(people, { name: 'Ada' }).id] } }).id;
    return { db, id };
  };

  const open = async (id, width = 1400) => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.entity-values .fieldrow');
    await page.waitForSelector('[data-block="Peers"]');
    return page;
  };
  const blocks = (page) => page.$$eval('.entity-body > [data-block]', (ns) => ns.map((x) => x.dataset.block));
  const press = async (page, handle) => {
    await handle.evaluate((n) => n.scrollIntoView({ block: 'center' }));
    await handle.hover();
    const b = await handle.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 2, b.y + b.height / 2 + 6, { steps: 2 });
  };
  const aim = async (page, target, forward) => {
    const r = await target.boundingBox();
    await page.mouse.move(r.x + 30, forward ? r.y + r.height - 2 : r.y + 2, { steps: 6 });
  };
  const dragBlock = async (page, from, onto) => {
    const order = await blocks(page);
    await press(page, page.locator(`[data-block="${from}"] .opt-grip`).first());
    await aim(page, page.locator(`[data-block="${onto}"]`), order.indexOf(onto) > order.indexOf(from));
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.wv-reorder-slot, .wv-reorder-lift'));
  };

  test('every block on the page carries a reposition anchor', async () => {
    const { id } = build();
    const page = await open(id);
    assert.deepEqual(await blocks(page), ['@values', 'Description', 'Brief', 'Files', 'Peers'],
      'the field block comes first by default, then the documents');
    const anchored = await page.$$eval('[data-block]', (ns) =>
      ns.filter((x) => x.querySelector('.opt-grip.wv-reorder-handle')).map((x) => x.dataset.block));
    assert.deepEqual(anchored, ['@values', 'Description', 'Brief', 'Files', 'Peers'],
      'a document and a related table are as movable as the field block');
    await page.close();
  });

  const lined = () => {
    const { db } = build();
    const mate = weave.createEntity(people, { name: 'Ada' });
    const id = weave.createEntity(db, { name: 'Sensor board', values: { Vendor: 'Nordic' }, doc: 'A short description.' }).id;
    weave.link(id, 'Peers', [mate.id]);
    return { db, id };
  };
  const starts = (page) => page.evaluate(() => {
    const dock = document.querySelector('#dock');
    const pane = dock.hidden ? document.querySelector('#main') : dock;
    const from = pane.getBoundingClientRect();
    const seen = (n) => n.getClientRects().length > 0;
    const textX = (n) => {
      const walk = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        if (!walk.currentNode.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(walk.currentNode);
        const r = range.getBoundingClientRect();
        if (r.width > 1) return Math.round(r.x - from.x);
      }
      return null;
    };
    const title = pane.querySelector('.name-edit');
    const cs = getComputedStyle(title);
    const edge = Math.round(title.getBoundingClientRect().x - from.x + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth));
    const read = (sel) => [...pane.querySelectorAll(sel)].filter(seen).map(textX).filter((x) => x != null);
    const middle = (sel) => { const r = pane.querySelector(sel).getBoundingClientRect(); return r.y + r.height / 2; };
    const values = pane.querySelector('.entity-values').getBoundingClientRect();
    return {
      edge,
      sections: read('.block-name, .doc-section-name, .related-name'),
      fields: [...pane.querySelectorAll('.entity-values .fieldrow-name')].filter((n) => seen(n) && n.getBoundingClientRect().x < values.x + 60).map(textX),
      text: read('.doc-section:not(.doc-section-empty) p'),
      add: read('.doc-add'),
      files: read('.attach-block .fieldrow-name'),
      number: read('.related-section :is(th.pid-head, td.pid-cell)'),
      made: read('.related-section .add-entity-btn:first-child'),
      grips: [...pane.querySelectorAll('.opt-grip')].filter(seen).map((n) => { const r = n.getBoundingClientRect(); return [Math.round(r.x - from.x), Math.round(r.right - from.x)]; }),
      line: Math.abs(middle('.attach-block .fieldrow-name') - middle('.attach-block .attach-chips button')),
      over: pane.scrollWidth - pane.clientWidth,
    };
  });
  const underTitle = (at, where) => {
    for (const part of ['sections', 'fields', 'text', 'files', 'number', 'made']) {
      assert.ok(at[part].length, `${where}: ${part} are on the page`);
      assert.deepEqual([...new Set(at[part].map((x) => Math.abs(x - at.edge) <= 1))], [true], `${where}: ${part} start at ${at[part]}, the title at ${at.edge}`);
    }
    assert.ok(at.add.every((x) => x >= at.edge), `${where}: an empty document's button is not left of the title (${at.add})`);
    assert.ok(at.line <= 1, `${where}: Files and + file share one line (${at.line}px apart)`);
    assert.ok(at.over <= 0, `${where}: nothing runs past the pane`);
  };

  test('every part of a record starts under its title, docked, narrow, on its own page and read only (Feature #411)', async () => {
    const { db, id } = lined();
    const cases = [
      ['docked', { hash: `#/table/${db.id}?e=${id}` }],
      ['docked at 400px', { hash: `#/table/${db.id}?e=${id}`, dock: 400 }],
      ['full page', { hash: `#/entity/${id}` }],
      ['read only', { hash: `#/entity/${id}`, readOnly: true }],
      ['touch tablet', { hash: `#/entity/${id}`, touch: true }],
    ];
    for (const [where, { hash, dock, readOnly, touch }] of cases) {
      const context = await browser.newContext(touch ? { viewport: { width: 820, height: 1100 }, hasTouch: true, isMobile: true } : { viewport: { width: 1400, height: 900 } });
      try {
        if (dock) await context.addInitScript((px) => { try { localStorage.setItem('wv-dock-width', String(px)); } catch {} }, dock);
        if (readOnly) await context.route(/\/api\/entities\/[0-9a-f-]+$/, async (route) => {
          const res = await route.fetch();
          await route.fulfill({ json: { ...await res.json(), readOnly: true } });
        });
        const page = await context.newPage();
        await page.goto(`${base}/${hash}`, { waitUntil: 'networkidle' });
        await page.waitForSelector('[data-block="Peers"] .related-head');
        await page.waitForSelector('.doc-section p');
        const at = await starts(page);
        underTitle(at, where);
        if (!touch) assert.ok(at.grips.every(([left]) => left >= 0), `${where}: every grip is inside the pane (${JSON.stringify(at.grips)})`);
      } finally { await context.close(); }
    }
  });

  test('a grip shows on hover in the space left of the text (Feature #411)', async () => {
    const { db, id } = lined();
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    try {
      await page.goto(`${base}/#/table/${db.id}?e=${id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#dock [data-block="Peers"] .related-head');
      for (const [row, text] of [['.entity-values .fieldrow', '.fieldrow-name'], ['.attach-block', '.fieldrow-name'], ['.doc-section-head', '.doc-section-name'], ['.related-head', '.related-name']]) {
        const line = page.locator(`#dock ${row}`).first();
        await line.locator(text).hover();
        const grip = line.locator('.opt-grip');
        assert.equal(await styleOf(grip, 'opacity', '1'), '1', `${row} lights its grip`);
        const [g, t] = [await grip.boundingBox(), await line.locator(text).boundingBox()];
        assert.ok(g.x + g.width <= t.x, `${row}: the grip ends at ${g.x + g.width}, the text starts at ${t.x}`);
        assert.ok(await grip.evaluate((n) => { const r = n.getBoundingClientRect(); return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.opt-grip'); }), `${row}: the grip can be held`);
      }
    } finally { await page.close(); }
  });

  test('a phone keeps its own edges: nothing left of the page padding, Files and + file on one line (Feature #411)', async () => {
    const { id } = lined();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      const page = await context.newPage();
      await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('[data-block="Peers"] .related-head');
      const at = await starts(page);
      for (const part of ['sections', 'fields', 'text', 'files', 'number', 'made']) assert.ok(at[part].every((x) => x >= 16), `${part} start at ${at[part]}`);
      assert.ok(at.line <= 1, `Files and + file share one line (${at.line}px apart)`);
      assert.ok(at.over <= 0, 'nothing runs past the page');
    } finally { await context.close(); }
  });

  test('the field block moves below a document and stays there', async () => {
    const { db, id } = build();
    const page = await open(id);
    await dragBlock(page, '@values', 'Brief');
    await page.waitForFunction(() => document.querySelector('[data-block]').dataset.block !== '@values',
      null, { timeout: 4000 });
    assert.deepEqual(await blocks(page), ['Description', 'Brief', '@values', 'Files', 'Peers'],
      'dragging forward lands the block just after the one it was dropped on');
    assert.deepEqual(weave.bodyBlocks(db), ['Description', 'Brief', '@values', 'Files', 'Peers'],
      'the table remembers, so the next reader sees the same page');
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('[data-block="Peers"]');
    assert.deepEqual(await blocks(page), ['Description', 'Brief', '@values', 'Files', 'Peers']);
    await page.close();
  });

  test('a related table moves above the field block', async () => {
    const { db, id } = build();
    const page = await open(id);
    await dragBlock(page, 'Peers', '@values');
    await page.waitForFunction(() => document.querySelector('[data-block]').dataset.block === 'Peers',
      null, { timeout: 4000 });
    assert.deepEqual(await blocks(page), ['Peers', '@values', 'Description', 'Brief', 'Files']);
    assert.deepEqual(weave.bodyBlocks(db), ['Peers', '@values', 'Description', 'Brief', 'Files']);
    await page.close();
  });

  test('a section drags past folded empty links, which keep their place in the saved order (Feature #412)', async () => {
    const { db, id } = build();
    for (const name of ['Crews', 'Owners']) weave.addRelation(db, { name, targetDb: people, cardinality: 'many-to-many', inverseName: `${name} ${n}` });
    weave.updateTable(db, { bodyOrder: ['@values', 'Description', 'Files', 'Crews', 'Brief', 'Owners', 'Peers'] });
    const page = await open(id);
    const shown = () => page.$$eval('.entity-body > *', (ns) => ns.filter((x) => x.getClientRects().length).map((x) => x.dataset.block ?? x.textContent.trim()));
    assert.deepEqual(await shown(), ['@values', 'Description', 'Files', '2 empty links', 'Brief', 'Peers'], 'the row stands where the first empty link would');
    await dragBlock(page, 'Peers', 'Brief');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-block]')].map((x) => x.dataset.block).indexOf('Peers') === 4, null, { timeout: 4000 });
    assert.deepEqual(weave.bodyBlocks(db), ['@values', 'Description', 'Files', 'Crews', 'Peers', 'Brief', 'Owners'], 'the folded links are saved where they were');
    assert.deepEqual(await shown(), ['@values', 'Description', 'Files', '2 empty links', 'Peers', 'Brief']);
    await page.close();
  });

  test('holding a block opens a placeholder between the blocks, the same one the rows use (Feature #282)', async () => {
    const page = await open(build().id);
    const before = await page.$eval('[data-block="Brief"]', (n) => getComputedStyle(n).backgroundColor);
    await press(page, page.locator('[data-block="@values"] .opt-grip').first());
    await aim(page, page.locator('[data-block="Brief"]'), true);
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
    const cue = await page.evaluate(() => {
      const body = document.querySelector('.entity-body');
      const onto = body.querySelector(':scope > [data-block="Brief"]');
      const slot = body.querySelector(':scope > .wv-reorder-slot');
      return {
        slots: body.querySelectorAll(':scope > .wv-reorder-slot').length,
        which: slot?.dataset.block ?? null,
        afterBrief: !!slot && !!(onto.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING),
        fill: getComputedStyle(onto).backgroundColor, shadow: getComputedStyle(onto).boxShadow,
      };
    });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.wv-reorder-slot, .wv-reorder-lift'));
    assert.equal(cue.slots, 1, 'one placeholder among the blocks');
    assert.equal(cue.which, '@values', 'the Fields block waits in it, dimmed');
    assert.ok(cue.afterBrief, 'below the midpoint the placeholder opens beneath the block');
    assert.equal(cue.fill, before, 'the block under the pointer is not tinted');
    assert.equal(cue.shadow, 'none', 'and wears no line: the placeholder is the whole cue');
    assert.deepEqual(await blocks(page), ['@values', 'Description', 'Brief', 'Files', 'Peers'], 'Escape puts the block back');
    await page.close();
  });

  test('the page lists its blocks in the order the core returns for the same table (Issue #1690)', async () => {
    const { db, id } = build();
    weave.updateTable(db, { bodyOrder: ['Brief', '@values', 'Peers'] });
    weave.attachFile(id, { name: 'loose.txt', mime: 'text/plain', bytes: Buffer.from('loose') });
    const page = await open(id);
    await page.waitForSelector('[data-block="@files"]');
    const drawn = await blocks(page);
    const planned = await page.evaluate(({ given, keys }) => weaveEntityView.blockOrder(given, keys),
      { given: weave.bodyBlocks(db), keys: [...drawn].sort() });
    assert.deepEqual(drawn, planned);
    assert.deepEqual(drawn, ['Brief', '@values', '@files', 'Peers', 'Description', 'Files']);
    await page.close();
  });

  test('the field block folds on a caret, like a document, and stays folded', async () => {
    const { id } = build();
    const page = await open(id);
    const head = '[data-block="@values"] .block-head';
    assert.ok(await page.$(`${head} .doc-caret`), 'the field block head carries the document caret');
    const order = await page.$$eval(`${head} > *`, (ns) => ns.map((n) => n.className.split(' ')[0]));
    assert.deepEqual(order.slice(0, 3), ['opt-grip', 'doc-caret', 'block-name'], 'grip, caret, name — the order a document head uses');
    assert.ok(await page.$(`${head} .opt-grip .wv-icon`), 'and the grip draws the row grip icon — an empty span is not a handle (Issue #210: no ⠿ text glyph)');
    await page.click(`${head} .doc-caret`);
    await page.waitForFunction(() => document.querySelector('.entity-values').classList.contains('hidden'), null, { timeout: 4000 });
    assert.ok(await page.$eval(`${head} .doc-caret`, (n) => n.classList.contains('closed')), 'the caret turns to say it is closed');
    assert.equal(await page.$$eval('[data-block]', (ns) => ns.map((n) => n.dataset.block)).then((b) => b[0]), '@values',
      'folding did not move the block');
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.entity-values', { state: 'attached' });
    assert.ok(await page.locator('.entity-values').first().evaluate((n) => n.classList.contains('hidden')), 'a reload opens the page folded, as it was left');
    await page.click(`${head} .doc-caret`);
    await page.waitForFunction(() => !document.querySelector('.entity-values').classList.contains('hidden'), null, { timeout: 4000 });
    assert.ok(await page.$eval(`${head} .doc-caret`, (n) => !n.classList.contains('closed')), 'and a second click opens it again');
    await page.close();
  });

  test('a field drag and a block drag do not reach into each other', async () => {
    const { db, id } = build();
    const page = await open(id);
    const before = await blocks(page);
    await press(page, page.locator('.entity-values [data-field="Vendor"] .opt-grip'));
    await aim(page, page.locator('[data-block="Brief"]'), true);
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.wv-reorder-slot, .wv-reorder-lift'));
    await page.waitForLoadState('networkidle');
    assert.deepEqual(await blocks(page), before, 'a field cannot become a block');
    assert.equal(weave.getTable(db).bodyOrder, undefined, 'and it writes nothing');
    const order = await page.$$eval('.entity-values [data-field]', (ns) => ns.map((x) => x.dataset.field));
    assert.deepEqual(order, ['Vendor', 'Batch'], 'the field stayed where it was');
    await page.close();
  });
}
