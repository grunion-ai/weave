import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually, phoneBrowser, phonePage } from './lib/browser.mjs';

const s = await launch('phone next-state with two state fields', (weave) => {
  weave.createSpace({ name: 'Development' });
  const changes = weave.createTable({ space: 'Development', name: 'Change' });
  weave.addField(changes, { name: 'Status', type: 'workflow', config: { nextStateButton: true, states: [
    { name: 'Open', category: 'not-started', default: true },
    { name: 'In Progress', category: 'in-progress' },
    { name: 'Fixed', category: 'done' }] } });
  weave.addField(changes, { name: 'Review', type: 'workflow', config: { nextStateButton: true, states: [
    { name: 'Pending', category: 'not-started' },
    { name: 'Approved', category: 'in-progress' },
    { name: 'Shipped', category: 'done' }] } });
  const at = (e) => [e.id, `#/table/${changes.id}?e=${e.id}`];
  const rows = {};
  for (const engine of ['chromium', 'webkit']) {
    for (const theme of ['light', 'dark']) rows[`${engine} ${theme}`] = at(weave.createEntity(changes, { name: `Both move, ${engine} ${theme}`, values: { Status: 'Open', Review: 'Pending' } }));
    rows[`${engine} last`] = at(weave.createEntity(changes, { name: `Status done, review empty, ${engine}`, values: { Status: 'Fixed', Review: null } }));
  }
  rows.desktop = at(weave.createEntity(changes, { name: 'Both move on a desktop', values: { Status: 'Open', Review: 'Pending' } }));
  for (let i = 0; i < 4; i++) weave.createEntity(changes, { name: `Change ${i}`, values: { Status: 'Open', Review: 'Pending' } });
  return { table: `#/table/${changes.id}`, rows };
});

const buttons = (page) => page.evaluate(() => [...document.querySelectorAll('.next-state-fab')]
  .filter((b) => b.getClientRects().length && getComputedStyle(b).display !== 'none')
  .map((b) => { const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { text: b.textContent.trim(), height: r.height, width: r.width, top: r.top, onTop: !!hit?.closest('.next-state-fab') }; }));
const fields = (page, id) => page.evaluate(async (id) => { const f = (await (await fetch(`/api/entities/${id}`)).json()).fields; return { Status: f.Status ?? null, Review: f.Review ?? null }; }, id);

if (s) {
  const { base, browser, weave, table, rows } = s;
  const phone = await phoneBrowser();
  const engines = [['chromium 390x844', () => browser.newPage({ viewport: { width: 390, height: 844 } })]];
  if (phone) engines.push(['webkit iPhone 15', () => phonePage(phone)]);
  const open = async (make, hash, theme = 'light') => {
    const page = await make();
    await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
    await page.goto(`${base}/${hash}`, { waitUntil: 'networkidle' });
    return page;
  };

  for (const [engine, make] of engines) {
    {
      const theme = 'light';
      test(`on a phone a row with two state fields stacks one named next-step button per field, each moving only its own field (${engine}, ${theme}, Issue #742)`, async () => {
        const [id, hash] = rows[`${engine.split(' ')[0]} ${theme}`];
        const page = await open(make, hash, theme);
        try {
          await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
          assert.equal(await page.evaluate(() => document.documentElement.dataset.bsTheme), theme);
          const seen = await buttons(page);
          assert.deepEqual(seen.map((b) => b.text), ['Move Status to In Progress', 'Move Review to Approved']);
          assert.ok(seen.every((b) => b.height >= 44 && b.onTop), `each is an uncovered 44px button: ${JSON.stringify(seen)}`);
          assert.ok(seen[0].top < seen[1].top, 'stacked');
          await page.click('.next-state-fab:has-text("Move Review to Approved")');
          assert.deepEqual(await eventually(() => fields(page, id), { Status: 'Open', Review: 'Approved' }), { Status: 'Open', Review: 'Approved' }, 'only Review moves');
          const toast = page.locator('.wv-toast', { hasText: 'Review' });
          await toast.waitFor();
          await toast.locator('button', { hasText: 'Undo' }).click();
          assert.deepEqual(await eventually(() => fields(page, id), { Status: 'Open', Review: 'Pending' }), { Status: 'Open', Review: 'Pending' }, 'Undo restores only Review');
          await page.click('.next-state-fab:has-text("Move Status to In Progress")');
          assert.deepEqual(await eventually(() => fields(page, id), { Status: 'In Progress', Review: 'Pending' }), { Status: 'In Progress', Review: 'Pending' }, 'only Status moves');
        } finally { await page.close(); }
      });
    }

    test(`on a phone a field at its last state offers no button, and an empty one moves to its first state (${engine}, Issue #742)`, async () => {
      const [id, hash] = rows[`${engine.split(' ')[0]} last`];
      const page = await open(make, hash);
      try {
        await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
        assert.deepEqual((await buttons(page)).map((b) => b.text), ['Move Review to Pending']);
        await page.click('.next-state-fab');
        assert.deepEqual(await eventually(() => fields(page, id), { Status: 'Fixed', Review: 'Pending' }), { Status: 'Fixed', Review: 'Pending' });
      } finally { await page.close(); }
    });

  }

  test('on a desktop the header of the row pane holds one chip and one named button per field, and no floating button (Feature #413)', async () => {
    const [id, hash] = rows['desktop'];
    const page = await open(() => browser.newPage({ viewport: { width: 1280, height: 844 } }), hash);
    try {
      await page.waitForSelector('#dock:not([hidden]) .record-bar .next-state-btn');
      assert.deepEqual(await buttons(page), []);
      const read = () => page.evaluate(() => [...document.querySelectorAll('#dock .record-bar .record-state')].map((n) => [n.querySelector('.k-state').textContent.trim(), n.querySelector('.next-state-btn').textContent.trim()]));
      assert.deepEqual(await read(), [['Open', 'Move Status to In Progress'], ['Pending', 'Move Review to Approved']]);
      const fits = await page.evaluate(() => {
        const bar = document.querySelector('#dock .record-bar').getBoundingClientRect();
        return [...document.querySelectorAll('#dock .record-bar :is(.record-state, .crumb-actions)')].every((n) => { const r = n.getBoundingClientRect(); return r.left >= bar.left - 1 && r.right <= bar.right + 1; });
      });
      assert.ok(fits, 'both fields and the header actions stay inside the pane');
      const spill = () => page.evaluate(() => {
        const box = (n) => n.getBoundingClientRect();
        const bar = document.querySelector('#dock .record-bar');
        const items = [...bar.querySelectorAll('.record-state > *'), ...bar.querySelectorAll('.crumb-actions > *')].filter((n) => n.getClientRects().length);
        const hits = items.flatMap((a, i) => items.slice(i + 1).filter((b) => box(a).left < box(b).right - 1 && box(b).left < box(a).right - 1 && box(a).top < box(b).bottom - 1 && box(b).top < box(a).bottom - 1).map((b) => `${a.textContent} over ${b.textContent}`));
        const loose = [...bar.querySelectorAll('.next-state-label')].filter((n) => {
          const btn = box(n.closest('button'));
          return box(n).left < btn.left - 1 || box(n).right > btn.right + 1 || (n.scrollWidth > n.clientWidth && getComputedStyle(n).overflowX !== 'hidden');
        }).map((n) => n.textContent);
        return { hits, loose, past: items.filter((n) => box(n).right > box(bar).right + 1).map((n) => n.textContent) };
      });
      assert.deepEqual(await spill(), { hits: [], loose: [], past: [] });
      weave.updateField('Change', 'Review', { config: { states: [
        { id: 'pending', name: 'Waiting on the customer', category: 'not-started' }, { id: 'approved', name: 'Approved by the customer in writing', category: 'in-progress' }, { id: 'shipped', name: 'Shipped', category: 'done' }] } });
      await page.evaluate(() => localStorage.setItem('wv-dock-width', '400'));
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('#dock:not([hidden]) .record-bar .next-state-btn');
      assert.ok(await page.evaluate(() => document.querySelector('#dock').getBoundingClientRect().width) < 440, 'the narrowest panel');
      assert.deepEqual(await spill(), { hits: [], loose: [], past: [] }, 'long state names wrap or shorten, and never run over the chip or the icons');
      weave.updateField('Change', 'Review', { config: { states: [
        { id: 'pending', name: 'Pending', category: 'not-started' }, { id: 'approved', name: 'Approved', category: 'in-progress' }, { id: 'shipped', name: 'Shipped', category: 'done' }] } });
      await page.evaluate(() => localStorage.removeItem('wv-dock-width'));
      await page.reload({ waitUntil: 'networkidle' });
      await page.locator('#dock .next-state-btn', { hasText: 'Move Review to Approved' }).click();
      assert.deepEqual(await eventually(() => fields(page, id), { Status: 'Open', Review: 'Approved' }), { Status: 'Open', Review: 'Approved' });
      assert.deepEqual(await eventually(read, [['Open', 'Move Status to In Progress'], ['Approved', 'Move Review to Shipped']]), [['Open', 'Move Status to In Progress'], ['Approved', 'Move Review to Shipped']]);
    } finally { await page.close(); }
  });
}
