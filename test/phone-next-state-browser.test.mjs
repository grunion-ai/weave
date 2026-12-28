import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually, phoneBrowser, phonePage } from './lib/browser.mjs';

const s = await launch('phone next-state action', (weave) => {
  weave.createSpace({ name: 'Development' });
  const issues = weave.createTable({ space: 'Development', name: 'Issue' });
  const states = [
    { name: 'Open', category: 'not-started', default: true },
    { name: 'In Progress', category: 'in-progress' },
    { name: 'Fixed', category: 'done' },
    { name: 'Dropped', category: 'canceled' }];
  weave.addField(issues, { name: 'Status', type: 'workflow', config: { nextStateButton: true, states } });
  const light = weave.createEntity(issues, { name: 'Light one', values: { Status: 'Open' } });
  const dark = weave.createEntity(issues, { name: 'Dark one', values: { Status: 'Open' } });
  const done = weave.createEntity(issues, { name: 'Done one', values: { Status: 'Fixed' } });
  const dropped = weave.createEntity(issues, { name: 'Dropped one', values: { Status: 'Dropped' } });
  const desk = weave.createEntity(issues, { name: 'Desktop one', values: { Status: 'Open' } });
  const read = weave.createEntity(issues, { name: 'Read only one', values: { Status: 'Open' } });
  const notes = weave.createTable({ space: 'Development', name: 'Note' });
  const note = weave.createEntity(notes, { name: 'A note' });
  const quiet = weave.createTable({ space: 'Development', name: 'Quiet' });
  weave.addField(quiet, { name: 'Status', type: 'workflow', config: { states } });
  const still = weave.createEntity(quiet, { name: 'Switch off', values: { Status: 'Open' } });
  const workflows = weave.getTable('System/Workflows');
  const flow = weave.createEntity(workflows, { name: 'Half set up' });
  const at = (t, e) => `#/table/${t.id}?e=${e.id}`;
  return {
    rows: { light: [light.id, at(issues, light)], dark: [dark.id, at(issues, dark)] },
    done: at(issues, done), dropped: at(issues, dropped), note: at(notes, note), off: at(quiet, still),
    desk: [desk.id, at(issues, desk)], read: [read.id, at(issues, read)], quietId: quiet.id, offId: still.id, flow: at(workflows, flow),
  };
});

if (s) {
  const { base, browser, weave, rows, done, dropped, note, off, desk, read, quietId, offId, flow } = s;
  const open = async (hash, { width, theme = 'light' } = {}) => {
    const page = width ? await browser.newPage({ viewport: { width, height: 844 } }) : await phonePage(await phoneBrowser());
    await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
    await page.goto(`${base}/${hash}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
    return page;
  };
  const fab = (page) => page.evaluate(() => {
    const b = document.querySelector('.next-state-fab');
    if (!b || !b.getClientRects().length || getComputedStyle(b).display === 'none') return null;
    const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { text: b.textContent.trim(), left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height, onTop: !!hit?.closest('.next-state-fab'), vh: innerHeight, theme: document.documentElement.dataset.bsTheme, fill: getComputedStyle(b).backgroundColor };
  });
  const status = (page, id) => page.evaluate(async (id) => (await (await fetch(`/api/entities/${id}`)).json()).fields.Status, id);

  {
    const theme = 'light';
    test(`on a phone the row page floats a button that moves the row to its next state (${theme}, Feature #273)`, async () => {
      const [id, hash] = rows[theme];
      const page = await open(hash, { theme });
      try {
        let b = await fab(page);
        assert.ok(b, 'the next-state button shows');
        assert.equal(b.theme, theme);
        assert.equal(b.text, 'Move to In Progress');
        assert.ok(b.height >= 44 && b.width >= 300, `it is a wide ${b.width}x${b.height} button`);
        assert.ok(b.vh - b.bottom >= 8 && b.vh - b.bottom <= 40, `pinned near the bottom (${b.vh - b.bottom}px up)`);
        assert.ok(b.onTop, 'nothing covers it');
        await page.click('.next-state-fab');
        assert.equal(await eventually(() => status(page, id), 'In Progress'), 'In Progress', 'the row moves on');
        await page.waitForFunction(() => document.querySelector('.next-state-fab')?.textContent.trim() === 'Move to Fixed');
        b = await fab(page);
        assert.equal(b.text, 'Move to Fixed', 'and the button offers the state after that');
      } finally { await page.close(); }
    });
  }

  test('on a phone a done or canceled row, a table with no workflow and a state field whose switch is off show no next-state button (Feature #273, Feature #413)', async () => {
    for (const hash of [done, dropped, note, off]) {
      const page = await open(hash);
      try { assert.equal(await fab(page), null, hash); } finally { await page.close(); }
    }
  });

  test('on a phone a workflow has no next-state button, because weave works out its State (Issue #2050)', async () => {
    const page = await open(flow);
    try { assert.equal(await fab(page), null); } finally { await page.close(); }
  });

  test('on a phone every control of a short row scrolls clear of the next-state button (Issue #1960)', async () => {
    const page = await open(rows.dark[1]);
    try {
      await page.waitForSelector('#dock .doc-add');
      const got = await page.evaluate(() => {
        const dock = document.querySelector('#dock');
        dock.scrollTop = dock.scrollHeight;
        const top = document.querySelector('.next-state-fab').getBoundingClientRect().top;
        const pick = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"]';
        const under = [...dock.querySelectorAll(pick)]
          .filter((e) => !e.closest('.next-state-fab') && e.getClientRects().length && getComputedStyle(e).visibility === 'visible')
          .filter((e) => e.getBoundingClientRect().bottom > top + 2)
          .map((e) => (e.getAttribute('aria-label') || e.textContent).trim());
        return { under, last: document.querySelector('.doc-add').getBoundingClientRect().bottom, top };
      });
      assert.deepEqual(got.under, [], `controls still under the button with the dock scrolled to its end: ${got.under.join(', ')}`);
      assert.ok(got.last <= got.top, `Add description ends at ${got.last}, above the button at ${got.top}`);
    } finally { await page.close(); }
  });

  const header = (page, scope) => page.evaluate((scope) => {
    const bar = document.querySelector(`${scope} .record-bar`);
    const box = bar.querySelector('.record-states');
    if (!box?.getClientRects().length) return null;
    const mid = (n) => { const r = n.getBoundingClientRect(); return r.top + r.height / 2; };
    const btn = box.querySelector('.next-state-btn');
    return {
      chip: box.querySelector('.k-state').textContent.trim(), ...(!btn ? { button: null } : { button: btn.textContent.trim(), height: btn.getBoundingClientRect().height,
      gap: Math.round(btn.getBoundingClientRect().left - box.querySelector('.k-state').getBoundingClientRect().right),
      leftOfActions: box.getBoundingClientRect().right <= bar.querySelector('.crumb-actions').getBoundingClientRect().left,
      sameRow: Math.abs(mid(btn) - mid(bar.querySelector('.crumb-actions'))) < 2 }),
    };
  }, scope);

  test('on a desktop the panel and the full page show the state chip and the button at the left of the header\'s second row (Feature #413)', async () => {
    const [id, hash] = desk;
    for (const [scope, at, theme] of [['#dock', hash, 'light'], ['#main', `#/entity/${id}`, 'dark']]) {
      weave.setState(id, 'Status', 'Open');
      const page = await browser.newPage({ viewport: { width: 1280, height: 844 } });
      try {
        await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
        await page.goto(`${base}/${at}`, { waitUntil: 'networkidle' });
        await page.waitForSelector(`${scope} .record-states .next-state-btn`);
        assert.equal(await fab(page), null, 'the floating button is for phones');
        assert.deepEqual(await header(page, scope), { chip: 'Open', button: 'Move to In Progress', height: 28, gap: 8, leftOfActions: true, sameRow: true }, scope);
        await page.focus(`${scope} .next-state-btn`);
        await page.keyboard.press('Enter');
        assert.equal(await eventually(() => status(page, id), 'In Progress'), 'In Progress');
        await page.waitForFunction((sc) => document.querySelector(`${sc} .next-state-btn`)?.textContent.trim() === 'Move to Fixed', scope);
        await page.waitForFunction((sc) => document.activeElement === document.querySelector(`${sc} .next-state-btn`), scope);
        assert.equal((await header(page, scope)).chip, 'In Progress');
        await page.locator('.wv-toast button', { hasText: 'Undo' }).click();
        assert.equal(await eventually(() => status(page, id), 'Open'), 'Open', 'Undo puts the state back');
        await page.waitForFunction((sc) => document.querySelector(`${sc} .next-state-btn`)?.textContent.trim() === 'Move to In Progress', scope);
        await page.click(`${scope} .record-states .k-state`);
        await page.locator('.picker-pop .picker-row', { hasText: 'Fixed' }).click();
        assert.equal(await eventually(() => status(page, id), 'Fixed'), 'Fixed', 'the chip opens the state list');
        await page.waitForFunction((sc) => !document.querySelector(`${sc} .next-state-btn`), scope);
        assert.deepEqual(await header(page, scope), { chip: 'Fixed', button: null }, 'the chip stays when there is no next state');
      } finally { await page.close(); }
    }
  });

  test('on a desktop a done or canceled row keeps its chip without a button, and the header stays bare with the switch off (Feature #413)', async () => {
    for (const [hash, want] of [[done, { chip: 'Fixed', button: null }], [dropped, { chip: 'Dropped', button: null }], [off, null], [note, null]]) {
      const page = await open(hash, { width: 1280 });
      try { assert.deepEqual(await header(page, '#dock'), want, hash); assert.equal(await fab(page), null, hash); } finally { await page.close(); }
    }
  });

  test('the switch sits in the state field\'s settings, off, and turning it on stores the setting and shows the button (Feature #413)', async () => {
    const page = await open(off, { width: 1280 });
    const stored = () => Object.values(weave.getTable(quietId).fields).find((f) => f.name === 'Status').config.nextStateButton;
    try {
      const openDialog = async () => {
        await page.locator('#dock .fieldrow[data-field="Status"] .fieldrow-label').click();
        await page.waitForSelector('#tray .next-state-switch');
      };
      await openDialog();
      const sw = page.locator('#tray .next-state-switch');
      assert.equal(await sw.textContent(), 'Next-state buttonShows a button that moves a record to its next state.');
      const input = sw.locator('input[role="switch"]');
      assert.equal(await input.isChecked(), false);
      await page.locator('#tray button', { hasText: 'Save changes' }).click();
      await page.waitForSelector('#tray', { state: 'detached' });
      assert.equal(stored(), undefined, 'saving without touching the switch stores nothing');
      await openDialog();
      await input.focus();
      await page.keyboard.press('Space');
      assert.equal(await input.isChecked(), true);
      await page.locator('#tray button', { hasText: 'Save changes' }).click();
      assert.equal(await eventually(stored, true), true);
      await page.waitForSelector('#dock .record-states .next-state-btn');
      assert.equal(await page.locator('#dock .next-state-btn').textContent(), 'Move to In Progress', 'the open panel shows the button at once');
      await page.goto(`${base}/#/entity/${offId}`, { waitUntil: 'networkidle' });
      await page.locator('#main .fieldrow[data-field="Status"] .fieldrow-label').click();
      await page.waitForSelector('#tray .next-state-switch');
      await page.locator('#tray .next-state-switch').click();
      await page.locator('#tray button', { hasText: 'Save changes' }).click();
      assert.equal(await eventually(stored, false), false, 'turned off by hand is stored');
      await page.waitForFunction(() => document.querySelector('#main .name-edit') && !document.querySelector('.record-states'));
    } finally {
      await page.close();
      weave.updateField(quietId, 'Status', { config: { nextStateButton: null } });
    }
  });

  test('someone who can only read sees no next-state button, on a desktop or a phone (Feature #413)', async () => {
    const grace = weave.createAccount({ name: 'Grace', role: 'observer' }).account;
    for (const width of [1280, 390]) {
      const ctx = await browser.newContext({ viewport: { width, height: 844 } });
      await ctx.addCookies([{ name: `wv_session_${weave.state.meta.id}`, value: weave.createSession(grace.id).token, url: base }]);
      const page = await ctx.newPage();
      await page.goto(`${base}/${read[1]}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
      assert.equal(await page.locator('.next-state-btn, .next-state-fab').count(), 0, `read only at ${width}`);
      await ctx.close();
    }
  });
}
