import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, styleOf, eventually } from './lib/browser.mjs';

let bare;
let mixed;
let gone;
let placed;
let feature;
let featureTable;
let notes;
let tasks;
let task;

const s = await launch('ledger files on the entity page', (weave) => {
  weave.createSpace({ name: 'Development' });
  const issues = weave.createTable({ space: 'Development', name: 'Issue' });
  bare = weave.createEntity(issues, { name: 'Grid drops a row' });
  weave.attachFile(bare.id, { name: 'before-light.png', mime: 'image/png', bytes: Buffer.from('a') });
  gone = weave.attachFile(bare.id, { name: 'after-dark.png', mime: 'image/png', bytes: Buffer.from('b') });
  delete weave.state.fileBlobs[gone.id];

  const decks = weave.createTable({ space: 'Development', name: 'Deck' });
  weave.addField(decks, { name: 'Slides', type: 'attachments' });
  mixed = weave.createEntity(decks, { name: 'Q3 review' });
  weave.attachToField(mixed.id, 'Slides', { name: 'in-field.html', mime: 'text/html', bytes: Buffer.from('<h1>a</h1>') });
  weave.attachFile(mixed.id, { name: 'ledger-only.html', mime: 'text/html', bytes: Buffer.from('<h1>b</h1>') });

  notes = weave.createTable({ space: 'Development', name: 'Note' });
  weave.addField(notes, { name: 'Owner', type: 'text' });
  placed = weave.createEntity(notes, { name: 'Standup', values: { Owner: 'Kara' } });
  weave.attachFile(placed.id, { name: 'agenda.txt', mime: 'text/plain', bytes: Buffer.from('a') });

  featureTable = weave.createTable({ space: 'Development', name: 'Feature' });
  weave.addField(featureTable, { name: 'Files', type: 'text' });
  feature = weave.createEntity(featureTable, { name: 'View pane' });
  weave.attachFile(feature.id, { name: 'weave-view-pane-mockup.html', mime: 'text/html', bytes: Buffer.from('<h1>m</h1>') });
  weave.attachFile(feature.id, { name: 'notes.txt', mime: 'text/plain', bytes: Buffer.from('n') });

  tasks = weave.createTable({ space: 'Development', name: 'Task' });
  weave.addField(tasks, { name: 'Owner', type: 'text' });
  weave.addField(tasks, { name: 'Brief', type: 'document' });
  weave.updateTable(tasks, { bodyOrder: ['Brief', '@files', '@values'] });
  task = weave.createEntity(tasks, { name: 'Write the brief', values: { Owner: 'bo' } });
  weave.attachFile(task.id, { name: 'brief.pdf', mime: 'application/pdf', bytes: Buffer.from('p') });
});

if (s) {
  const { base, browser, weave } = s;
  async function open(hash, theme, ready, width = 1400) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(`${base}/#${hash}`, { waitUntil: 'networkidle' });
    if (theme) await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
    await page.waitForSelector(ready);
    return page;
  }
  const itemsOn = (page) => page.$$eval('.entity-files-card .attach-item', (ns) => ns.map((n) => ({
    text: n.textContent,
    missing: n.classList.contains('is-missing'),
    href: n.querySelector('a')?.getAttribute('href') ?? null,
  })));

  for (const theme of ['light', 'dark']) {
    test(`a row whose table has no attachments field still reaches its files (${theme})`, async () => {
      const page = await open(`/entity/${bare.id}`, theme, '.entity-files-card');
      const items = await itemsOn(page);
      assert.equal(items.length, 2, 'the Files card does not list the whole ledger');
      const kept = items.find((i) => i.text.includes('before-light.png'));
      const lost = items.find((i) => i.text.includes('after-dark.png'));
      assert.ok(kept?.href?.includes('/api/files/'), 'the live file is not downloadable from the page');
      assert.equal(kept.missing, false, 'a live file must not be marked missing');
      assert.equal(lost.missing, true, 'the lost file is not marked');
      assert.equal(lost.href, null, 'a lost file still offers a link that 404s');
      assert.match(lost.text, /missing/i, 'the lost file does not say it is gone');
      const dimmed = await page.$eval('.entity-files-card .attach-item.is-missing', (n) => {
        const rgb = getComputedStyle(n).color.match(/[\d.]+/g).map(Number);
        return rgb.length < 4 || rgb[3] > 0.5;
      });
      assert.ok(dimmed, 'the missing mark is invisible');
      await page.close();
    });
  }

  {
    const theme = 'light';
    test(`the Files card is drawn outside the side column (${theme})`, async () => {
      const page = await open(`/entity/${bare.id}`, theme, '.entity-files-card');
      const outside = await page.$eval('.entity-files-card', (n) => !n.closest('.entity-side'));
      assert.ok(outside, 'the Files card hides with the side column');
      const shown = await page.$eval('.entity-files-card', (n) => {
        const r = n.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      assert.ok(shown, 'the Files card has no box');
      await page.close();
    });
  }

  test('a file an attachments field already draws is not listed twice', async () => {
    const page = await open(`/entity/${mixed.id}`, null, '.entity-files-card');
    const items = await itemsOn(page);
    assert.deepEqual(items.map((i) => i.text.trim()), ['ledger-only.html'],
      'the Files card repeats what the field already shows');
    await page.close();
  });

  {
    const theme = 'light';
    test(`the Files card is a body block with a grip and a caret that remembers (${theme})`, async () => {
      const page = await open(`/entity/${bare.id}`, theme, '.entity-files-card');
      const card = page.locator('.entity-files-card');
      assert.equal(await card.getAttribute('data-block'), '@files', 'the card has no place among the body blocks');
      assert.equal(await card.locator('.opt-grip.wv-reorder-handle').count(), 1, 'the card has no drag grip');
      const caret = card.locator('.doc-caret');
      assert.equal(await caret.getAttribute('aria-expanded'), 'true');
      await caret.click();
      assert.equal(await styleOf(card.locator('.attach-chips'), 'display', 'none'), 'none', 'the caret does not fold the card');
      assert.equal(await caret.getAttribute('aria-expanded'), 'false', 'the caret does not say the card is closed');
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('.entity-files-card');
      assert.equal(await styleOf(page.locator('.entity-files-card .attach-chips'), 'display', 'none'), 'none', 'the fold is forgotten on reload');
      await page.close();
    });
  }

  test('the Files card takes the place the body order gives it', async () => {
    weave.updateTable(notes, { bodyOrder: ['@files', '@values'] });
    const page = await open(`/entity/${placed.id}`, null, '.entity-files-card');
    const order = await page.$$eval('.entity-body > [data-block]', (ns) => ns.map((n) => n.dataset.block));
    assert.deepEqual(order.slice(0, 2), ['@files', '@values'], 'the card ignores the body order');
    await page.close();
  });

  test('the Files card fits a phone screen', async () => {
    const page = await open(`/entity/${bare.id}`, null, '.entity-files-card', 390);
    const fit = await page.$eval('.entity-files-card', (card) => {
      const c = card.getBoundingClientRect();
      const b = card.querySelector('.block-head').getBoundingClientRect();
      return { inside: b.right <= c.right + 0.5 && b.left >= c.left - 0.5, scroll: document.scrollingElement.scrollWidth <= innerWidth };
    });
    assert.deepEqual(fit, { inside: true, scroll: true }, 'the card header spills off a phone screen');
    await page.close();
  });

  test('the Files card offers no button that changes the table schema', async () => {
    const page = await open(`/entity/${feature.id}`, null, '.entity-files-card');
    const fields = weave.getTable(featureTable).fields.length;
    assert.equal(await page.locator('.entity-files-card .entity-files-make').count(), 0, 'the Files card still offers Make a field');
    assert.equal(await page.locator('.entity-files-card .block-head button:not(.doc-caret):not(.opt-grip)').count(), 0, 'the Files card head carries an action button');
    assert.equal(await page.locator('.entity-files-card .attach-item').count(), 2, 'the Files card lost its file chips');
    assert.equal(weave.getTable(featureTable).fields.length, fields, 'opening the record changed the table');
    await page.close();
  });

  const openLate = async (table, row) => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`${base}/#/table/${table.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(`tr[data-eid="${row.id}"] .open-link`);
    const held = [];
    let holding = true;
    await page.route(/\/api\/entities\/[^/?]+$/, (route) => {
      if (holding && route.request().method() === 'GET') held.push(route); else route.continue();
    });
    await page.click(`tr[data-eid="${row.id}"] .open-link`);
    await page.waitForSelector('#dock:not([hidden]) .entity-body > [data-block]');
    const early = await page.locator('#dock .entity-files-card').count();
    holding = false;
    for (const r of held.splice(0)) await r.continue();
    await page.waitForSelector('#dock .entity-files-card');
    return { page, early };
  };
  const blocksIn = (page, root = '') => page.$$eval(`${root} .entity-body > [data-block]`, (ns) => ns.map((n) => n.dataset.block));

  test('a row opened from the grid places its Files card by the body order once the record arrives', async () => {
    const { page } = await openLate(tasks, task);
    const order = await eventually(async () => (await blocksIn(page, '#dock')).slice(0, 3), ['Brief', '@files', '@values']);
    assert.deepEqual(order, ['Brief', '@files', '@values'], 'a late Files card lands at the end instead of its place');
    await page.close();
  });

  for (const [bodyOrder, want] of [
    [['Description', 'Brief', '@values'], ['Description', 'Brief', '@values', '@files']],
    [['@values', 'Description', 'Brief'], ['@values', '@files', 'Description', 'Brief']],
    [['Description', '@values', 'Brief'], ['Description', '@values', '@files', 'Brief']],
    [['@values', 'Description', 'Brief', '@files'], ['@values', 'Description', 'Brief', '@files']],
    [['@files', 'Description', 'Brief', '@values'], ['@files', 'Description', 'Brief', '@values']],
  ]) {
    test(`the docked panel and the full page agree on the Files card for ${bodyOrder.join(', ')} (Issue #2029)`, async () => {
      weave.updateTable(tasks, { bodyOrder });
      const { page: docked, early } = await openLate(tasks, task);
      assert.equal(early, 0, 'the card has to arrive after the first paint');
      const full = await open(`/entity/${task.id}`, null, '.entity-files-card');
      assert.deepEqual(await blocksIn(full), want, 'the full page');
      assert.deepEqual(await eventually(() => blocksIn(docked, '#dock'), want), want, 'the docked panel');
      await docked.close();
      await full.close();
    });
  }
}
