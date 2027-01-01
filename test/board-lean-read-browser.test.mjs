import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually } from './lib/browser.mjs';

let list, ids;
const s = await launch('board lean read', (weave) => {
  weave.createSpace({ name: 'Sales' });
  list = weave.createTable({ space: 'Sales', name: 'Deal' });
  weave.addField(list.id, { name: 'Stage', type: 'select', config: { options: [{ name: 'Lead' }, { name: 'Won', hue: 'green' }] } });
  weave.addField(list.id, { name: 'Amount', type: 'number' });
  weave.addField(list.id, { name: 'Unpicked', type: 'text' });
});

if (s) {
  const { base, browser, weave } = s;
  const seed = () => {
    for (const e of weave.listEntities(list.id)) weave.deleteEntity(e.id, { hard: true });
    const mk = (name, Stage, Amount) => weave.createEntity(list.id, { name, values: { Stage, Amount } }).id;
    ids = { acme: mk('Acme renewal', 'Lead', 4200), globex: mk('Globex pilot', 'Lead', 900) };
    weave.tableView(`${list.id}/Standard`, {
      layout: 'board', groups: null, picture: 'off', group: ['Stage'],
      fields: ['Name', 'Stage', 'Amount'], order: null, filters: {}, sort: [],
    });
  };
  const tile = (id) => `.wv-board .tile[data-eid="${id}"]`;
  const drag = async (page, fromSel, toSel) => {
    const from = await page.locator(fromSel).boundingBox();
    const to = await page.locator(toSel).boundingBox();
    const x0 = from.x + from.width / 2, y0 = from.y + Math.min(14, from.height / 2);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move(x0 + 6, y0 + 6, { steps: 3 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await page.mouse.move(to.x + to.width / 2 + 1, to.y + to.height / 2 + 1, { steps: 2 });
    await page.mouse.up();
  };

  test('the board reads the lean shape and a dragged card still saves with its revision (Issue #1992)', async () => {
    seed();
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    const reads = [];
    page.on('response', async (res) => {
      if (res.request().method() === 'POST' && res.url().endsWith(`/tables/${list.id}/query`)) reads.push({ ask: res.request().postDataJSON(), body: await res.json().catch(() => null) });
    });
    const patches = [];
    page.on('request', (req) => { if (req.method() === 'PATCH' && req.url().includes(`/entities/${ids.acme}`)) patches.push(req.headers()['if-match'] ?? null); });
    try {
      const before = weave.query(list.id, { fields: ['Name'] }).items.find((i) => i.id === ids.acme).revision;
      await page.goto(`${base}/#/table/${list.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector(tile(ids.acme));
      const board = (r) => r.ask?.shape === 'board' && r.body?.items?.length;
      assert.equal(await eventually(() => reads.some(board), true), true, 'the board asked for the board shape');
      const read = reads.find(board);
      const row = read.body.items.find((i) => i.id === ids.acme);
      for (const k of ['db', 'dbId', 'url']) assert.equal(k in row, false, `${k} is not sent per card`);
      assert.equal(row.revision, before, 'the card arrives with its revision');
      await page.waitForFunction((id) => /Acme renewal/.test(document.querySelector(`.wv-board .tile[data-eid="${id}"]`)?.innerText ?? ''), ids.acme);
      await drag(page, tile(ids.acme), '.board-group[data-key="Won"] .board-empty');
      assert.equal(await eventually(() => weave.readEntity(ids.acme).fields.Stage, 'Won'), 'Won', 'the drag saved the new Stage');
      await page.waitForFunction((id) => !!document.querySelector(`.board-group[data-key="Won"] .tile[data-eid="${id}"]`), ids.acme);
      assert.equal(patches[0], `"${before}"`, 'the save checked the revision the lean read carried');
      const card = () => page.locator(tile(ids.acme)).evaluate((n) => ({ won: /\bWon\b/.test(n.innerText), amount: [...n.querySelectorAll('input')].some((i) => i.value === '4200') }));
      assert.deepEqual(await eventually(card, { won: true, amount: true }), { won: true, amount: true }, 'the moved card draws its new Stage and its Amount');
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });
}
