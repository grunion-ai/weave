import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually, phoneBrowser, phonePage } from './lib/browser.mjs';
import { quiet, pointer, centre, aimAt } from './lib/reorder-surfaces.mjs';

let contacts;
const s = await launch('nav groups', (weave) => {
  for (const name of ['People', 'Money', 'Yard', 'Boats']) weave.createSpace({ name });
  contacts = weave.createTable({ space: 'People', name: 'Contacts' });
  weave.createTable({ space: 'Money', name: 'Purchases' });
  weave.createTable({ space: 'Yard', name: 'Jobs' });
  weave.createEntity(contacts, { name: 'Ada' });
});

if (s) {
  const { base, browser, weave } = s;
  const reset = () => {
    for (const g of weave.listSpaceGroups()) weave.deleteSpaceGroup(g.id);
    weave.createSpaceGroup({ name: 'Office' });
    weave.createSpaceGroup({ name: 'Yard work' });
    weave.updateSpace('People', { group: 'Office', position: 0 });
    weave.updateSpace('Money', { group: 'Office', position: 1 });
    weave.updateSpace('Yard', { group: 'Yard work', position: 2 });
    weave.updateSpace('Boats', { group: null, position: 3 });
  };
  const saved = () => [...weave.listSpaceGroups().map((g) => [g.name, g.spaces.map((id) => weave.getSpace(id).name)]), ['', weave.listSpaces().filter((sp) => !sp.system && !sp.groupId).map((sp) => sp.name)]];
  const START = [['Office', ['People', 'Money']], ['Yard work', ['Yard']], ['', ['Boats']]];
  const open = async (hash = `#/table/${contacts.id}`, { size = [1280, 800], theme = 'light', before = null, init = null } = {}) => {
    const page = await browser.newPage({ viewport: { width: size[0], height: size[1] } });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.stack ?? String(err)));
    await page.addInitScript((t) => { try { localStorage.setItem('weave-theme', t); } catch {} }, theme);
    if (init) await page.addInitScript(init);
    if (before) await before(page);
    await page.goto(`${base}/${hash}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#sidebar .nav-system', { state: 'attached' });
    return { page, errors };
  };
  const allOpen = () => `try { localStorage.setItem('weave-open-spaces', ${JSON.stringify(JSON.stringify([...weave.listSpaceGroups().map((g) => g.id), ...weave.listSpaces().map((sp) => sp.id)]))}); } catch {}`;
  const rowOf = (page, name) => page.locator(`#nav button.nav-space:has(.nav-space-name:text-is("${name}"))`);
  const block = (page, name) => page.locator(`#nav .nav-group:not(.wv-reorder-lift):has(> .nav-space-row .nav-space-name:text-is("${name}"))`);
  const tree = (page) => page.evaluate(() => {
    const names = (box) => [...box.querySelectorAll(':scope > .nav-group:not(.wv-reorder-lift) > .nav-space-row .nav-space-name')].map((n) => n.textContent);
    const folders = [...document.querySelectorAll('#nav > .nav-folder')].map((f) => [f.querySelector(':scope > .nav-space-row .nav-space-name').textContent, f.querySelector(':scope > .nav-space-row button').getAttribute('aria-expanded'), names(f)]);
    return [...folders, ['', null, names(document.querySelector('#nav'))]];
  });
  const said = (page, text) => page.locator('.wv-toast .wv-toast-msg', { hasText: text }).first().waitFor();
  const menuRows = (page) => page.locator('.wv-menu [role^="menuitem"]');
  const spaceMenu = async (page, name) => {
    await rowOf(page, name).hover();
    await block(page, name).locator('> .nav-space-row .nav-space-menu .dots-btn').click();
  };

  {
    test('groups hold their spaces above the loose ones, and only the group you are in starts open', async () => {
      reset();
      const { page, errors } = await open();
      try {
        assert.deepEqual(await tree(page), [['Office', 'true', ['People', 'Money']], ['Yard work', 'false', []], ['', null, ['Boats']]]);
        const m = await page.evaluate(() => {
          const row = document.querySelector('#nav .nav-folder > .nav-space-row');
          const hit = row.querySelector('button.nav-space');
          const name = hit.querySelector('.nav-space-name');
          const spaceIcon = document.querySelector('#nav .nav-group .nav-space-row .nav-icon');
          const cs = getComputedStyle(name);
          return {
            h: row.getBoundingClientRect().height, icon: hit.querySelectorAll('.nav-icon').length, first: hit.firstElementChild.classList.contains('nav-chev'),
            font: [cs.fontSize, cs.fontWeight], aligned: Math.round(name.getBoundingClientRect().left - spaceIcon.getBoundingClientRect().left),
            spaceLeft: Math.round(document.querySelector('#nav .nav-folder .nav-group .nav-chev').getBoundingClientRect().left - hit.querySelector('.nav-chev').getBoundingClientRect().left),
            dots: row.querySelector('.nav-space-menu .dots-btn').getBoundingClientRect().height,
          };
        });
        assert.equal(m.h, 32);
        assert.deepEqual([m.icon, m.first], [0, true], 'a group row is an arrow and a name, with no icon');
        assert.deepEqual(m.font, ['13px', '600']);
        assert.equal(m.aligned, 0, 'the group name starts where a space icon starts');
        assert.equal(m.spaceLeft, 0, 'a space in a group is not indented');
        assert.equal(m.dots, 24);
        assert.deepEqual(errors, []);
      } finally { await page.close(); }
    });
  }

  test('a press opens a group and the browser remembers it; the keys walk in and out of a group', async () => {
    reset();
    const { page } = await open();
    try {
      await rowOf(page, 'Yard work').click();
      assert.deepEqual((await tree(page))[1], ['Yard work', 'true', ['Yard']]);
      assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Yard work', 'focus stays on the group that was pressed');
      await page.keyboard.press('ArrowRight');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Yard');
      await page.keyboard.press('ArrowLeft');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Yard work', 'Left on a space goes to its group');
      await page.keyboard.press('ArrowLeft');
      assert.deepEqual((await tree(page))[1], ['Yard work', 'false', []]);
      await page.keyboard.press('Enter');
      await rowOf(page, 'Office').click();
      assert.equal((await tree(page))[0][1], 'false', 'the group you are in closes too');
      assert.equal(await rowOf(page, 'Office').evaluate((b) => b.closest('.nav-space-row').classList.contains('is-near')), true);
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('#nav .nav-folder');
      assert.deepEqual((await tree(page)).map((g) => g[1]), ['true', 'true', null], 'Yard work comes back open, and the group you are in opens on load');
    } finally { await page.close(); }
  });

  test('the plus holds New space, New group and Templates, and a new group starts empty with a way to fill it', async () => {
    reset();
    const { page } = await open();
    try {
      const plus = page.locator('#nav .nav-new');
      assert.equal(await plus.getAttribute('aria-label'), 'New space, group or template');
      await plus.click();
      assert.deepEqual((await menuRows(page).allTextContents()).map((t) => t.trim()), ['New space', 'New group', 'Templates']);
      assert.equal(await menuRows(page).locator('.wv-menu-icon').count(), 3);
      await menuRows(page).filter({ hasText: 'New group' }).click();
      const input = page.locator('#nav input.nav-inline-add');
      assert.equal(await input.getAttribute('placeholder'), 'New group name');
      await input.fill('Archive');
      await input.press('Enter');
      await rowOf(page, 'Archive').waitFor();
      assert.deepEqual((await tree(page))[2], ['Archive', 'true', []]);
      assert.equal(await page.locator('#nav .nav-folder:has(.nav-space-name:text-is("Archive")) .nav-hint').textContent(), 'Drag a space here, or use Move to group in its menu.');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Archive', 'focus lands on the new group');
      assert.deepEqual(weave.listSpaceGroups().map((g) => g.name), ['Office', 'Yard work', 'Archive']);
      await plus.click();
      await menuRows(page).filter({ hasText: 'New group' }).click();
      await page.locator('#nav input.nav-inline-add').fill('office');
      await page.locator('#nav input.nav-inline-add').press('Enter');
      await said(page, 'Weave already has a group called Office.');
    } finally { await page.close(); }
  });

  test('Move to group in the space menu moves a space, says so with an undo, and can start a new group', async () => {
    reset();
    const { page } = await open();
    try {
      await spaceMenu(page, 'Money');
      const row = menuRows(page).filter({ hasText: 'Move to group' });
      assert.equal(await row.getAttribute('aria-haspopup'), 'menu');
      assert.equal(await row.locator('.wv-menu-icon').count(), 1);
      await row.click();
      assert.deepEqual((await menuRows(page).allTextContents()).map((t) => t.trim()), ['Office', 'Yard work', 'No group', 'New group']);
      assert.deepEqual(await menuRows(page).evaluateAll((rs) => rs.map((r) => r.getAttribute('aria-checked'))), ['true', 'false', 'false', null], 'the group it is in is the checked one');
      await menuRows(page).filter({ hasText: 'Yard work' }).click();
      await said(page, 'Money is in Yard work now.');
      assert.deepEqual(await eventually(saved, [['Office', ['People']], ['Yard work', ['Money', 'Yard']], ['', ['Boats']]]), [['Office', ['People']], ['Yard work', ['Money', 'Yard']], ['', ['Boats']]]);
      assert.deepEqual((await tree(page))[1], ['Yard work', 'true', ['Money', 'Yard']], 'the group it joined opens');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Money', 'focus follows the space');
      await page.locator('.wv-toast', { hasText: 'Money is in Yard work now.' }).locator('.wv-toast-action', { hasText: 'Undo' }).click();
      assert.deepEqual(await eventually(saved, START), START, 'Undo puts it back where it was');

      await spaceMenu(page, 'Money');
      await menuRows(page).filter({ hasText: 'Move to group' }).click();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await said(page, 'Money is out of Office now.');
      assert.deepEqual(await eventually(() => saved().at(-1), ['', ['Money', 'Boats']]), ['', ['Money', 'Boats']], 'No group takes a space out by keyboard');
      await spaceMenu(page, 'Boats');
      await menuRows(page).filter({ hasText: 'Move to group' }).click();
      assert.deepEqual((await menuRows(page).allTextContents()).map((t) => t.trim()), ['Office', 'Yard work', 'New group'], 'a loose space is offered no No group row');
      await menuRows(page).filter({ hasText: 'New group' }).click();
      await page.locator('#nav input.nav-inline-add').fill('Fleet');
      await page.locator('#nav input.nav-inline-add').press('Enter');
      await said(page, 'Boats is in Fleet now.');
      assert.deepEqual(await eventually(() => saved().at(-2), ['Fleet', ['Boats']]), ['Fleet', ['Boats']]);
    } finally { await page.close(); }
  });

  test('a group is renamed in place, and Ungroup lets its spaces go without deleting one', async () => {
    reset();
    const { page } = await open();
    try {
      await rowOf(page, 'Office').hover();
      await page.locator('#nav .nav-folder:has(> .nav-space-row .nav-space-name:text-is("Office")) > .nav-space-row .dots-btn').click();
      assert.deepEqual((await menuRows(page).allTextContents()).map((t) => t.trim()), ['Rename', 'Ungroup']);
      await menuRows(page).filter({ hasText: 'Rename' }).click();
      const input = page.locator('#nav input.nav-inline-add');
      assert.equal(await input.inputValue(), 'Office');
      assert.equal(await input.getAttribute('placeholder'), 'Group name');
      await input.fill('Desk');
      await input.press('Enter');
      await rowOf(page, 'Desk').waitFor();
      assert.deepEqual(weave.listSpaceGroups().map((g) => g.name), ['Desk', 'Yard work']);
      await rowOf(page, 'Desk').hover();
      await page.locator('#nav .nav-folder:has(> .nav-space-row .nav-space-name:text-is("Desk")) > .nav-space-row .dots-btn').click();
      await menuRows(page).filter({ hasText: 'Ungroup' }).click();
      await said(page, 'Desk is no longer a group. Its spaces stay in the list.');
      assert.deepEqual(await eventually(saved, [['Yard work', ['Yard']], ['', ['People', 'Money', 'Boats']]]), [['Yard work', ['Yard']], ['', ['People', 'Money', 'Boats']]]);
      assert.deepEqual((await tree(page)).at(-1), ['', null, ['People', 'Money', 'Boats']]);
      assert.equal(weave.listTables(weave.getSpace('People').id).length, 1, 'the spaces and their tables are all there');
      await page.locator('.wv-toast', { hasText: 'Desk is no longer a group.' }).locator('.wv-toast-action', { hasText: 'Undo' }).click();
      assert.deepEqual(await eventually(saved, [['Desk', ['People', 'Money']], ['Yard work', ['Yard']], ['', ['Boats']]]), [['Desk', ['People', 'Money']], ['Yard work', ['Yard']], ['', ['Boats']]], 'Undo makes the group again, in its place, with its spaces');
    } finally { await page.close(); }
  });

  test('Escape drops a typed group name, for a new group and for a rename', async () => {
    reset();
    const { page } = await open();
    const typed = async (text) => {
      const input = page.locator('#nav input.nav-inline-add');
      await page.waitForFunction(() => document.activeElement?.matches('#nav input.nav-inline-add'));
      await input.fill(text);
      await input.press('Escape');
      await input.waitFor({ state: 'detached' });
      await page.waitForLoadState('networkidle');
    };
    try {
      await page.locator('#nav .nav-new').click();
      await menuRows(page).filter({ hasText: 'New group' }).click();
      await typed('Off');
      await rowOf(page, 'Office').hover();
      await page.locator('#nav .nav-folder:has(> .nav-space-row .nav-space-name:text-is("Office")) > .nav-space-row .dots-btn').click();
      await menuRows(page).filter({ hasText: 'Rename' }).click();
      await typed('Offi');
      await rowOf(page, 'Office').waitFor();
      assert.deepEqual(weave.listSpaceGroups().map((g) => g.name), ['Office', 'Yard work']);
    } finally { await page.close(); }
  });

  test('Ungroup on a group someone else removed says why, drops the row and offers no Try again', async () => {
    reset();
    const { page } = await open();
    try {
      await rowOf(page, 'Office').hover();
      await page.locator('#nav .nav-folder:has(> .nav-space-row .nav-space-name:text-is("Office")) > .nav-space-row .dots-btn').click();
      weave.deleteSpaceGroup('Office');
      await menuRows(page).filter({ hasText: 'Ungroup' }).click();
      await said(page, 'Office was not ungrouped.');
      assert.equal(await page.locator('.wv-toast .wv-toast-action', { hasText: 'Try again' }).count(), 0);
      await rowOf(page, 'Office').waitFor({ state: 'detached' });
    } finally { await page.close(); }
  });

  test('a drag moves a space into a group, between its spaces, and out again', async () => {
    reset();
    const { page } = await open(undefined, { init: allOpen() });
    try {
      await block(page, 'Boats').waitFor();
      await quiet(page);
      const hand = pointer(page);
      await hand.press(await centre(block(page, 'Boats').locator('> .nav-space-row')));
      await hand.nudge();
      await hand.to(await aimAt(block(page, 'Money'), 'before', 'y'));
      await quiet(page);
      assert.equal(await page.locator('.wv-reorder-slot').count(), 1, 'one placeholder opens in the group');
      await hand.release();
      const into = [['Office', ['People', 'Boats', 'Money']], ['Yard work', ['Yard']], ['', []]];
      assert.deepEqual(await eventually(saved, into), into);
      await said(page, 'Boats is in Office now.');
      assert.deepEqual(await eventually(() => tree(page).then((t) => t[0][2]), ['People', 'Boats', 'Money']), ['People', 'Boats', 'Money']);

      await quiet(page);
      await hand.press(await centre(block(page, 'People').locator('> .nav-space-row')));
      await hand.nudge();
      await hand.to(await aimAt(block(page, 'Yard'), 'after', 'y'));
      await quiet(page);
      await hand.release();
      const across = [['Office', ['Boats', 'Money']], ['Yard work', ['Yard', 'People']], ['', []]];
      assert.deepEqual(await eventually(saved, across), across);

      await quiet(page);
      await hand.press(await centre(block(page, 'Money').locator('> .nav-space-row')));
      await hand.nudge();
      const end = await page.locator('#nav .nav-loose-end').boundingBox();
      await hand.to({ x: end.x + 40, y: end.y + 12 });
      await quiet(page);
      await hand.release();
      const out = [['Office', ['Boats']], ['Yard work', ['Yard', 'People']], ['', ['Money']]];
      assert.deepEqual(await eventually(saved, out), out);
      await said(page, 'Money is out of Office now.');
    } finally { await page.close(); }
  });

  test('a move that cannot be saved goes back, says where the space is, and Try again moves it', async () => {
    reset();
    let fail = true;
    const { page } = await open(undefined, {
      before: (p) => p.route(/\/api\/spaces\/[^/]+$/, (route) => (fail && route.request().method() === 'PATCH' ? route.fulfill({ status: 500, json: { error: 'Internal error', code: 'internal' } }) : route.continue())),
    });
    try {
      await spaceMenu(page, 'Money');
      await menuRows(page).filter({ hasText: 'Move to group' }).click();
      await menuRows(page).filter({ hasText: 'Yard work' }).click();
      await said(page, 'Money was not moved. The change could not be saved, so it is back in Office.');
      assert.deepEqual(saved(), START);
      assert.deepEqual((await tree(page))[0], ['Office', 'true', ['People', 'Money']]);
      fail = false;
      await page.locator('.wv-toast .wv-toast-action', { hasText: 'Try again' }).click();
      await said(page, 'Money is in Yard work now.');
      assert.deepEqual(await eventually(() => saved()[1], ['Yard work', ['Money', 'Yard']]), ['Yard work', ['Money', 'Yard']]);
    } finally { await page.close(); }
  });

  test('groups are the same for everyone: a second browser reads what the first one changed', async () => {
    reset();
    const one = await open();
    const two = await open();
    try {
      assert.deepEqual((await tree(two.page)).map((g) => g[0]), ['Office', 'Yard work', '']);
      await spaceMenu(one.page, 'Money');
      await menuRows(one.page).filter({ hasText: 'Move to group' }).click();
      await menuRows(one.page).filter({ hasText: 'Yard work' }).click();
      await said(one.page, 'Money is in Yard work now.');
      await two.page.reload({ waitUntil: 'networkidle' });
      await two.page.waitForSelector('#nav .nav-folder');
      await rowOf(two.page, 'Yard work').click();
      assert.deepEqual((await tree(two.page))[1], ['Yard work', 'true', ['Money', 'Yard']]);
    } finally { await one.page.close(); await two.page.close(); }
  });

  test('on a phone a group is a full touch target and a space moves from its menu', async () => {
    reset();
    const page = await phonePage(await phoneBrowser());
    try {
      await page.goto(`${base}/#/table/${contacts.id}`, { waitUntil: 'networkidle' });
      await page.click('#main .nav-menu');
      await page.waitForFunction(() => document.querySelector('#app').classList.contains('nav-held'));
      const m = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('#nav .nav-folder > .nav-space-row')];
        return { h: rows.map((r) => Math.round(r.getBoundingClientRect().height)), font: getComputedStyle(rows[0].querySelector('.nav-space-name')).fontSize, wide: document.documentElement.scrollWidth > innerWidth };
      });
      assert.ok(m.h.length === 2 && m.h.every((h) => h >= 44), `group rows are at least 44 px: ${m.h}`);
      assert.equal(m.font, '14px');
      assert.equal(m.wide, false);
      await block(page, 'Money').locator('> .nav-space-row .nav-space-menu .dots-btn').tap();
      await menuRows(page).filter({ hasText: 'Move to group' }).tap();
      await menuRows(page).filter({ hasText: 'Yard work' }).tap();
      assert.deepEqual(await eventually(() => saved()[1], ['Yard work', ['Money', 'Yard']]), ['Yard work', ['Money', 'Yard']]);
    } finally { await page.close(); }
  });

  test('with no groups the spaces list as before, and the nav still loads when groups cannot be read', async () => {
    for (const g of weave.listSpaceGroups()) weave.deleteSpaceGroup(g.id);
    const { page } = await open();
    try {
      assert.deepEqual(await tree(page), [['', null, ['People', 'Money', 'Yard', 'Boats']]]);
      assert.equal(await page.locator('#nav .nav-loose-end').count(), 0);
    } finally { await page.close(); }
    reset();
    const broken = await open(undefined, { before: (p) => p.route(/\/api\/space-groups$/, (route) => route.fulfill({ status: 500, json: { error: 'Internal error', code: 'internal' } })) });
    try {
      assert.deepEqual(await tree(broken.page), [['', null, ['People', 'Money', 'Yard', 'Boats']]], 'the spaces are all reachable in one list');
      assert.deepEqual(broken.errors, []);
    } finally { await broken.page.close(); }
  });
  test('a drag lands a space in a closed group and in an empty one, and Undo takes it back', async () => {
    reset();
    weave.createSpaceGroup({ name: 'Archive' });
    const { page } = await open(`#/table/${contacts.id}`, { init: `try { localStorage.setItem('weave-open-spaces', ${JSON.stringify(JSON.stringify([weave.findSpaceGroup('Archive').id]))}); } catch {}` });
    try {
      await block(page, 'Boats').waitFor();
      await quiet(page);
      const hand = pointer(page);
      await hand.press(await centre(block(page, 'Boats').locator('> .nav-space-row')));
      await hand.nudge();
      await hand.to(await centre(rowOf(page, 'Yard work')));
      await quiet(page);
      await hand.release();
      await said(page, 'Boats is in Yard work now.');
      assert.deepEqual(await eventually(() => saved()[1][1].includes('Boats'), true), true, 'it joins the closed group');
      assert.equal((await tree(page))[1][1], 'true', 'which opens to show it');
      await page.locator('.wv-toast', { hasText: 'Boats is in Yard work now.' }).locator('.wv-toast-action', { hasText: 'Undo' }).click();
      assert.deepEqual(await eventually(() => saved().at(-1), ['', ['Boats']]), ['', ['Boats']], 'Undo after a drag puts it back');
      await said(page, 'Boats is out of Yard work now.');
      await page.waitForLoadState('networkidle');

      await block(page, 'Boats').waitFor();
      await quiet(page);
      await hand.press(await centre(block(page, 'Boats').locator('> .nav-space-row')));
      await hand.nudge();
      await hand.to(await centre(page.locator('#nav .nav-folder:has(> .nav-space-row .nav-space-name:text-is("Archive")) .nav-hint')));
      await quiet(page);
      await hand.release();
      assert.deepEqual(await eventually(() => saved()[2], ['Archive', ['Boats']]), ['Archive', ['Boats']], 'it joins the empty group');
    } finally { await page.close(); }
  });

  test('a new space lands in the group you are in, and ungroup with a trashed space inside still undoes whole', async () => {
    reset();
    const { page } = await open();
    try {
      await page.locator('#nav .nav-new').click();
      await menuRows(page).filter({ hasText: 'New space' }).click();
      await page.locator('#nav input.nav-inline-add').fill('Payroll');
      await page.locator('#nav input.nav-inline-add').press('Enter');
      await rowOf(page, 'Payroll').waitFor();
      assert.deepEqual(saved()[0], ['Office', ['People', 'Money', 'Payroll']]);
      weave.deleteSpace('Payroll');
      await page.reload({ waitUntil: 'networkidle' });
      await rowOf(page, 'Office').hover();
      await page.locator('#nav .nav-folder:has(> .nav-space-row .nav-space-name:text-is("Office")) > .nav-space-row .dots-btn').click();
      await menuRows(page).filter({ hasText: 'Ungroup' }).click();
      await said(page, 'Office is no longer a group. Its spaces stay in the list.');
      await page.locator('.wv-toast', { hasText: 'Office is no longer a group.' }).locator('.wv-toast-action', { hasText: 'Undo' }).click();
      assert.deepEqual(await eventually(() => saved()[0], ['Office', ['People', 'Money']]), ['Office', ['People', 'Money']]);
      weave.restoreSpace('Payroll');
      assert.deepEqual(saved()[0], ['Office', ['People', 'Money', 'Payroll']], 'the trashed space was put back in the group as well');
      weave.deleteSpace('Payroll', { hard: true });
    } finally { await page.close(); }
  });

}
