import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, styleOf, eventually, phonePage } from './lib/browser.mjs';

let bare;
let mixed;
let gone;
let placed;
let feature;
let featureTable;
let notes;
let tasks;
let task;
let dropRow;
let removing;
let gallery;
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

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
  dropRow = weave.createEntity(tasks, { name: 'Take a dropped file', values: { Owner: 'bo' } });
  weave.setDoc(dropRow.id, 'A short description.\n', 'Description');
  weave.attachFile(dropRow.id, { name: 'first.txt', mime: 'text/plain', bytes: Buffer.from('f') });

  removing = [];
  for (const name of ['Board deck', 'Board pack']) {
    const row = weave.createEntity(decks, { name });
    weave.attachToField(row.id, 'Slides', { name: 'dropme.txt', mime: 'text/plain', bytes: Buffer.from('d') });
    weave.attachToField(row.id, 'Slides', { name: 'second.txt', mime: 'text/plain', bytes: Buffer.from('s') });
    removing.push(row);
  }

  gallery = weave.createEntity(issues, { name: 'Slide builder pictures' });
  for (const name of ['first-picture-with-a-very-long-file-name.png', 'second.png', 'third.png']) weave.attachFile(gallery.id, { name, mime: 'image/png', bytes: PIXEL });
  weave.attachFile(gallery.id, { name: 'bundle.zip', mime: 'application/zip', bytes: Buffer.from('PK') });
  const lostPicture = weave.attachFile(gallery.id, { name: 'lost.png', mime: 'image/png', bytes: PIXEL });
  delete weave.state.fileBlobs[lostPicture.id];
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

  const slidesOf = (row) => {
    const e = weave.readEntity(row.id);
    const byId = new Map((e.files ?? []).map((f) => [f.id, f.name]));
    return (e.raw?.Slides ?? []).map((fid) => byId.get(fid));
  };
  const removeIn = async (page, root, name) => {
    await page.locator(`${root} .attach-box .attach-item`).filter({ hasText: name }).locator('button[title="Remove from this field"]').click();
  };
  const fieldChips = (page, root) => page.$$eval(`${root} .attach-box .attach-item`, (ns) => ns.map((n) => n.textContent.trim()));
  const cardItems = (page, root) => page.$$eval(`${root} .entity-files-card .attach-item`, (ns) => ns.map((n) => n.textContent.trim()).sort());

  for (const [where, row] of [['the full page', 0], ['the docked panel', 1]]) {
    test(`a file removed from a field leaves the field and joins the Files card without a reload, on ${where} (Issue #2111)`, async () => {
      const target = removing[row];
      let page;
      let root;
      if (where === 'the full page') {
        page = await open(`/entity/${target.id}`, null, '.attach-box .attach-item');
        root = '#main';
      } else {
        page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
        await page.goto(`${base}/#/table/${target.dbId}`, { waitUntil: 'networkidle' });
        await page.click(`tr[data-eid="${target.id}"] .open-link`);
        await page.waitForSelector('#dock:not([hidden]) .attach-box .attach-item');
        root = '#dock';
      }
      await removeIn(page, root, 'dropme.txt');
      await eventually(() => slidesOf(target), ['second.txt']);
      assert.deepEqual(slidesOf(target), ['second.txt'], 'the server did not take the removal');
      assert.deepEqual(await eventually(() => fieldChips(page, root), ['second.txt']), ['second.txt'], 'the removed file is still drawn in the field');
      assert.deepEqual(await eventually(() => cardItems(page, root), ['dropme.txt']), ['dropme.txt'], 'the Files card does not list the removed file');
      const focused = await page.evaluate(() => document.activeElement?.closest('.attach-item')?.textContent.trim() ?? document.activeElement?.textContent.trim());
      assert.equal(focused, 'second.txt', 'focus did not move to the next file');
      await removeIn(page, root, 'second.txt');
      assert.deepEqual(await eventually(() => slidesOf(target), []), [], 'the second removal wrote a stale list back');
      assert.deepEqual(await eventually(() => cardItems(page, root), ['dropme.txt', 'second.txt']), ['dropme.txt', 'second.txt'], 'the Files card did not take the second file');
      const plus = await page.evaluate(() => document.activeElement?.textContent.trim());
      assert.equal(plus, '+ file', 'focus did not land on + file once the field emptied');
      await page.close();
    });
  }

  async function openPhone(hash, theme, ready) {
    const page = await phonePage(browser, { viewport: { width: 393, height: 760 } });
    await page.goto(`${base}/#${hash}`, { waitUntil: 'networkidle' });
    if (theme) await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
    await page.waitForSelector(ready);
    return page;
  }
  const strip = '.entity-files-card > .attach-strip';
  const swipe = (page, dx) => page.evaluate((dx) => {
    const body = document.querySelector('.wv-file-panel .wv-file-body');
    const fire = (type, x, down) => {
      const e = new Event(type, { bubbles: true });
      const touch = { clientX: x, clientY: 300 };
      Object.defineProperty(e, 'touches', { value: down ? [touch] : [] });
      Object.defineProperty(e, 'changedTouches', { value: [touch] });
      body.dispatchEvent(e);
    };
    fire('touchstart', 200, true);
    fire('touchend', 200 + dx, false);
  }, dx);
  const viewerSays = (page) => page.evaluate(() => ({
    name: document.querySelector('.wv-file-panel .wv-file-name')?.textContent ?? null,
    count: document.querySelector('.wv-file-panel .wv-file-count')?.textContent ?? null,
    countShown: !!document.querySelector('.wv-file-panel .wv-file-count')?.getClientRects().length,
  }));
  const viewerBar = (page) => page.evaluate(() => {
    const head = document.querySelector('.wv-file-panel .wv-file-head');
    const box = (n) => n.getBoundingClientRect();
    const name = box(head.querySelector('.wv-file-name'));
    const count = box(head.querySelector('.wv-file-count'));
    return {
      nameWidth: Math.round(name.width), sameEdge: Math.abs(name.left - count.left) < 1, under: count.top >= name.bottom - 1,
      small: [...head.querySelectorAll('.wv-act-icon')].filter((n) => box(n).width < 44 || box(n).height < 44).length,
      spills: head.scrollWidth > head.clientWidth,
    };
  });

  for (const theme of ['light', 'dark']) {
    test(`on a phone the Files card draws one sideways row of thumbnails (${theme}, Feature #425)`, async () => {
      const page = await openPhone(`/entity/${gallery.id}`, theme, strip);
      const got = await page.evaluate((strip) => {
        const row = document.querySelector(strip);
        const tiles = [...row.children];
        const box = (n) => { const r = n.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) }; };
        const face = (t) => t.querySelector('.attach-thumb-face');
        const name = (t) => t.querySelector('.attach-thumb-name');
        const text = (t) => t.querySelector('.attach-thumb-text');
        const rowStyle = getComputedStyle(row);
        const faceStyle = getComputedStyle(face(tiles[0]));
        const nameStyle = getComputedStyle(text(tiles[0]));
        return {
          chips: document.querySelector('.entity-files-card > .attach-chips').getClientRects().length,
          row: box(row), pane: box(row.closest('#main, #dock')), scrolls: row.scrollWidth > row.clientWidth, overflowX: rowStyle.overflowX, snap: rowStyle.scrollSnapType,
          wraps: rowStyle.flexWrap,
          tops: [...new Set(tiles.map((t) => Math.round(t.getBoundingClientRect().top)))].length,
          faces: tiles.map((t) => ({ ...box(face(t)), tag: face(t).tagName, icon: !!face(t).querySelector('svg, .wv-icon') })),
          tiles: tiles.map((t) => ({ ...box(t), tag: t.tagName, missing: t.classList.contains('is-missing'), text: name(t).textContent, href: t.getAttribute('href') })),
          first: box(tiles[0]).left, label: box(document.querySelector('.entity-files-card .block-name')).left,
          fit: faceStyle.objectFit, radius: faceStyle.borderTopLeftRadius, border: faceStyle.borderTopWidth, lazy: face(tiles[0]).getAttribute('loading'),
          oneLine: nameStyle.whiteSpace, cut: nameStyle.textOverflow, clipped: text(tiles[0]).scrollWidth > text(tiles[0]).clientWidth,
          lostMark: (() => { const m = tiles[4].querySelector('.attach-thumb-gone'); const r = m.getBoundingClientRect(); const t = tiles[4].getBoundingClientRect(); return m.textContent === '(missing)' && r.width > 0 && r.right <= t.right + 1; })(),
          nameColor: getComputedStyle(name(tiles[0])).color, ground: getComputedStyle(document.querySelector('#main')).backgroundColor,
          control: getComputedStyle(document.documentElement).getPropertyValue('--wv-radius-control').trim(),
        };
      }, strip);
      assert.equal(got.chips, 0, 'the file name chips still draw beside the thumbnails');
      assert.equal(got.tiles.length, 5, 'every loose file has a tile');
      assert.equal(got.tops, 1, 'the tiles do not sit on one row');
      assert.equal(got.wraps, 'nowrap');
      assert.ok(got.scrolls && got.overflowX === 'auto', 'the row does not scroll sideways');
      assert.match(got.snap, /^x\b/, 'the row does not snap');
      assert.equal(got.row.left, got.pane.left, 'the row stops short of the left edge of the page');
      assert.equal(got.row.right, got.pane.right, 'the row stops short of the right edge of the page');
      assert.ok(got.first > got.row.left, 'the first thumbnail sits on the page edge');
      assert.equal(got.first, got.label, 'the first thumbnail does not line up with the card text');
      for (const f of got.faces) assert.deepEqual([f.width, f.height], [112, 84], 'a tile face is not 112 by 84');
      for (const t of got.tiles) assert.ok(t.height >= 44, 'a tile is under the 44 px tap floor');
      assert.deepEqual(got.faces.map((f) => f.tag), ['IMG', 'IMG', 'IMG', 'SPAN', 'SPAN'], 'pictures draw as images and other files as a tile');
      assert.ok(got.faces[3].icon && got.faces[4].icon, 'a file that is not a picture shows no file icon');
      assert.equal(got.fit, 'cover');
      assert.equal(got.radius, got.control, 'the thumbnail does not use the control radius');
      assert.equal(got.border, '1px');
      assert.equal(got.lazy, 'lazy');
      assert.equal(got.oneLine, 'nowrap');
      assert.equal(got.cut, 'ellipsis');
      assert.ok(got.clipped, 'the long file name is not cut');
      assert.equal(got.tiles[3].text, 'bundle.zip');
      assert.ok(got.tiles[3].href?.includes('/api/files/'), 'a file with no viewer is not downloadable');
      assert.ok(got.tiles[4].missing && got.tiles[4].href === null, 'a lost file still offers a link');
      assert.match(got.tiles[4].text, /missing/i, 'the lost file does not say it is gone');
      assert.ok(got.lostMark, 'the missing mark of a lost file is cut off');
      assert.notEqual(got.nameColor, got.ground, 'the file name has the colour of the page');
      await page.close();
    });
  }

  test('a tap on a thumbnail opens the viewer, which counts the pictures and takes a sideways swipe (Feature #425)', async () => {
    const page = await openPhone(`/entity/${gallery.id}`, null, strip);
    await page.locator(`${strip} > .attach-thumb`).nth(1).click();
    await page.waitForSelector('.wv-file-panel');
    assert.deepEqual(await viewerSays(page), { name: 'second.png', count: '2 of 3', countShown: true });
    const buttons = await page.$$eval('.wv-file-panel .wv-file-head .wv-act-icon', (ns) => ns.map((n) => n.getAttribute('aria-label')));
    for (const label of ['Previous', 'Next', 'Full screen', 'Open in a browser tab', 'Close (Esc)']) assert.ok(buttons.includes(label), `the viewer lost its ${label} button`);
    const bar = await viewerBar(page);
    assert.ok(bar.nameWidth >= 56, `the count squeezed the file name to ${bar.nameWidth} px`);
    assert.ok(bar.sameEdge && bar.under, 'the count does not sit under the file name');
    assert.equal(bar.small, 0, 'a viewer button is under the 44 px tap floor');
    assert.equal(bar.spills, false, 'the viewer bar is wider than the screen');
    await swipe(page, -120);
    assert.deepEqual(await viewerSays(page), { name: 'third.png', count: '3 of 3', countShown: true }, 'a swipe to the left did not show the next picture');
    await swipe(page, -120);
    assert.equal((await viewerSays(page)).name, 'third.png', 'a swipe past the last picture left it');
    await swipe(page, 120);
    assert.equal((await viewerSays(page)).count, '2 of 3', 'a swipe to the right did not show the previous picture');
    await swipe(page, 20);
    assert.equal((await viewerSays(page)).count, '2 of 3', 'a short drag moved to another picture');
    await page.close();
  });

  test('folding the Files card on a phone hides the thumbnails (Feature #425)', async () => {
    const page = await openPhone(`/entity/${gallery.id}`, null, strip);
    await page.locator('.entity-files-card .block-head .doc-caret').click();
    assert.equal(await page.$eval(strip, (n) => n.getClientRects().length), 0, 'the folded card still shows its thumbnails');
    await page.locator('.entity-files-card .block-head .doc-caret').click();
    assert.equal(await page.$eval(strip, (n) => n.getClientRects().length), 1, 'the open card shows no thumbnails');
    await page.close();
  });

  test('on a desktop the Files card keeps its file name chips and the viewer shows no count and takes no swipe (Feature #425)', async () => {
    const page = await open(`/entity/${gallery.id}`, null, '.entity-files-card .attach-item');
    assert.equal(await page.$eval(strip, (n) => n.getClientRects().length), 0, 'the thumbnail row draws on a desktop');
    assert.equal((await itemsOn(page)).length, 5, 'the chips are gone on a desktop');
    await page.locator('.entity-files-card .attach-item a', { hasText: 'second.png' }).click();
    await page.waitForSelector('.wv-file-panel');
    assert.deepEqual(await viewerSays(page), { name: 'second.png', count: '2 of 3', countShown: false });
    await swipe(page, -120);
    assert.equal((await viewerSays(page)).name, 'second.png', 'a sideways swipe moved to another file outside the phone format');
    await page.close();
  });

  const dragFile = (page, sel, types) => page.evaluate(({ sel, types }) => {
    const node = document.querySelector(sel);
    if (!node) throw new Error(`no node for ${sel}`);
    const dt = new DataTransfer();
    dt.items.add(new File(['words'], 'dropped.txt', { type: 'text/plain' }));
    return types.map((type) => {
      const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt });
      node.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
  }, { sel, types });
  const droppedNames = () => (weave.readEntity(dropRow.id).files ?? []).map((f) => f.name).sort();
  const settles = async (read, { timeout = 10000 } = {}) => {
    const end = Date.now() + timeout;
    let got = read();
    while (!got && Date.now() < end) { await new Promise((r) => setTimeout(r, 50)); got = read(); }
    return got;
  };

  test('a file dropped on the Files card attaches to the record and shows in the card (Issue #2112)', async () => {
    const page = await open(`/entity/${dropRow.id}`, null, '.entity-files-card');
    try {
      const before = droppedNames().length;
      assert.deepEqual(await dragFile(page, '.entity-files-card', ['dragenter', 'dragover', 'drop']), [true, true, true], 'the Files card takes the file drag');
      const after = await settles(() => (droppedNames().length > before ? droppedNames() : null));
      assert.ok(after?.includes('dropped.txt'), `the record holds ${JSON.stringify(droppedNames())} after the drop`);
      await page.waitForFunction(() => [...document.querySelectorAll('.entity-files-card .attach-item')].some((n) => n.textContent.includes('dropped.txt')));
      assert.match(await page.locator('.entity-files-card .block-name').textContent(), /Files · 2/, 'the card count stayed behind');
    } finally { await page.close(); }
  });

  test('the Files card carries a + file button that picks a file for the record (Issue #2112)', async () => {
    const page = await open(`/entity/${task.id}`, null, '.entity-files-card');
    try {
      assert.equal(await page.locator('.entity-files-card .attach-chips > button', { hasText: '+ file' }).count(), 1, 'the Files card has no + file button');
      assert.equal(await page.locator('.entity-files-card input[type=file]').count(), 1, 'the + file button has no file input');
    } finally { await page.close(); }
  });

  for (const [what, sel] of [['the fields block', '.entity-fields'], ['the record body', '.entity-body'], ['the description', '[data-doc-field="Description"]']]) {
    test(`a file dropped on ${what} is swallowed and attaches nothing (Issue #2112)`, async () => {
      const page = await open(`/entity/${dropRow.id}`, null, '.entity-files-card');
      try {
        const before = droppedNames();
        assert.deepEqual(await dragFile(page, sel, ['dragover', 'drop']), [true, true], `${what} let the browser open the file`);
        await new Promise((r) => setTimeout(r, 500));
        assert.deepEqual(droppedNames(), before, `${what} attached the dropped file`);
      } finally { await page.close(); }
    });
  }
}
