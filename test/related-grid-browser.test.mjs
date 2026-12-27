import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { decodePng } from './lib/png.mjs';

let release, issueDb, releaseDb, fixed;

const s = await launch('embedded relation grid', (weave) => {
  weave.createSpace({ name: 'Dev' });
  issueDb = weave.createTable({ space: 'Dev', name: 'Issue' });
  releaseDb = weave.createTable({ space: 'Dev', name: 'Release' });
  weave.addField(issueDb, {
    name: 'Status', type: 'workflow',
    config: { states: [{ name: 'Open', category: 'not-started', default: true }, { name: 'Fixed', category: 'done' }] },
  });
  weave.addField(issueDb, { name: 'Severity', type: 'select', config: { options: ['Low', 'High'] } });
  weave.addField(issueDb, { name: 'Notes', type: 'text' });
  weave.addRelation(releaseDb, { name: 'Fixes', targetDb: 'Issue', cardinality: 'one-to-many', inverseName: 'Fixed in' });
  fixed = weave.createEntity('Issue', { name: 'Chips leak their object' });
  weave.setState(fixed.id, 'Status', 'Fixed');
  weave.updateEntity(fixed.id, { Severity: 'High', Notes: 'seen on :4400' });
  const other = weave.createEntity('Issue', { name: 'Second one' });
  release = weave.createEntity('Release', { name: 'v0.4.6' });
  weave.link(release.id, 'Fixes', [fixed.id, other.id]);
  weave.updateTable(issueDb.id, { hiddenFields: ['Chip', 'Card', 'Notes'] });
});

if (s) {
  const { base, browser, weave } = s;
  const open = async (hash, { colorScheme = 'light' } = {}) => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, colorScheme });
    await page.goto(`${base}/#/${hash}`, { waitUntil: 'load' });
    return page;
  };
  const grid = (page) => page.waitForSelector('.related-section .wv-grid thead', { state: 'attached' });
  const heads = (page) => page.$$eval('.related-section thead th', (ths) => ths.map((t) => t.textContent.trim()).filter(Boolean));
  const leaks = (page) => page.evaluate(() => (document.body.innerText.match(/\[object Object\]/g) ?? []).length
    + [...document.querySelectorAll('input, textarea')].filter((i) => /\[object Object\]/.test(i.value)).length);

  test('a related Board preserves its entity context, density, links and local collapse', async () => {
    weave.tableView(`${issueDb.id}/Standard`, { layout: 'board', picture: 'off', group: ['Status'], density: 'compact' });
    {
      const colorScheme = 'light';
      const page = await open(`entity/${release.id}`, { colorScheme });
      try {
        await page.waitForSelector('.related-section .wv-board .tile');
        assert.equal(await page.locator('.related-section .board-wrap').getAttribute('data-density'), 'compact');
        assert.equal(await page.locator('.related-section .tile').count(), 2);
        assert.equal(await page.locator('.related-section .board-actions .add-entity-btn').count(), 2);
        const group = page.locator('.related-section .board-group[data-key="Fixed"]');
        await group.locator('.list-fold').click();
        assert.equal(await group.locator('.board-cards').isVisible(), false);
        assert.equal(weave.tableView(`${issueDb.id}/Standard`).collapsed, undefined);
        await group.locator('.list-fold').click();
        await group.locator('.tile-field[data-field="Status"] .chip-trigger').click();
        assert.equal(await page.locator('#dock').isVisible(), false, 'editing a related field keeps the parent entity open');
        await page.keyboard.press('Escape');
        await page.locator(`.related-section .tile[data-eid="${fixed.id}"] .unlink-btn`).click();
        await page.waitForFunction(() => document.querySelectorAll('.related-section .tile').length === 1);
        assert.equal(await page.evaluate(() => location.hash), `#/entity/${release.id}`);
        weave.link(release.id, 'Fixes', [fixed.id]);
      } finally { await page.close(); }
    }
    weave.tableView(`${issueDb.id}/Standard`, { layout: 'table', group: null, density: null });
  });

  test('the embedded grid hides what the target table hides — Chip, Card and Notes stay out; Name, Status, Severity show', async () => {
    const page = await open(`entity/${release.id}`);
    await grid(page);
    assert.deepEqual(await heads(page), ['#', 'Name', 'Status', 'Severity'],
      'the target table\'s visible columns, in its order; hidden fields and the inverse relation stay out');
    assert.equal(await leaks(page), 0, 'no cell reads [object Object]');
    await page.close();
  });

  test('the number column of a linked table fits its numbers, its two buttons share one line, and a name keeps its title (Feature #411)', async () => {
    const page = await open(`entity/${release.id}`);
    try {
      await grid(page);
      const at = await page.evaluate(() => {
        const box = (n) => n.getBoundingClientRect();
        const cell = document.querySelector('.related-section tbody td.pid-cell');
        const cs = getComputedStyle(cell);
        const [made, linked] = [...document.querySelectorAll('.related-section .add-entity-row .add-entity-btn')].map(box);
        const row = box(document.querySelector('.related-section .add-entity-row td'));
        return {
          spare: box(cell).width - box(cell.querySelector('.open-link')).width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
          tops: linked.top - made.top, gap: linked.left - made.right, inside: linked.right <= row.right,
          title: document.querySelector('.related-section tbody .text-dressed')?.title,
        };
      });
      assert.ok(at.spare < 8, `the column is as wide as its number, with ${at.spare}px to spare`);
      assert.equal(at.tops, 0, 'New and Link existing sit on one line');
      assert.ok(at.gap >= 0 && at.inside, 'side by side, inside the row');
      assert.equal(at.title, 'Chips leak their object', 'no preview opens here, so the browser title stays');
      for (const nudge of [0, 0.25, 0.5, 0.75]) {
        const spots = await page.evaluate((px) => {
          document.querySelector('.entity-grid').style.paddingTop = `${px}px`;
          const cell = document.querySelector('.related-section tbody td.pid-cell');
          const box = (n) => { const r = n.getBoundingClientRect(); return [Math.round(r.x + 6), Math.round(r.bottom)]; };
          return [box(cell), box(cell.nextElementSibling)];
        }, nudge);
        const png = decodePng(await page.screenshot());
        const line = ([x, y]) => [-2, -1, 0, 1].some((d) => png.at(x, y + d)[0] < 250);
        assert.deepEqual(spots.map(line), [true, true], `the line under a row runs below its number too, ${nudge}px down`);
      }
    } finally { await page.close(); }
  });

  for (const colorScheme of ['light', 'dark']) {
    test(`unhiding Chip on the Issue table surfaces it in the embedded grid as a rendered chip (${colorScheme})`, async () => {
      weave.updateTable(issueDb.id, { hiddenFields: ['Card', 'Notes'] });
      try {
        const page = await open(`entity/${release.id}`, { colorScheme });
        await grid(page);
        assert.equal(await page.$eval('html', (h) => h.dataset.bsTheme), colorScheme, 'the page resolved the theme under test');
        assert.deepEqual(await heads(page), ['#', 'Name', 'Status', 'Severity', 'Chip'], 'the toggle carries into the embedded grid');
        const chip = await page.$eval('.related-section tbody tr:first-child td:nth-child(5)', (td) => {
          const k = td.querySelector('.k.k-rel');
          return {
            text: td.textContent.trim(),
            hasChip: !!k,
            href: k?.querySelector('a')?.getAttribute('href') ?? null,
            visible: k ? getComputedStyle(k).borderTopColor !== 'rgba(0, 0, 0, 0)' : false,
            state: k?.querySelector('.wv-chip-mark')?.textContent ?? null,
          };
        });
        assert.equal(chip.hasChip, true, 'the view value renders as the chip it describes');
        assert.equal(chip.href, `#/entity/${fixed.id}`, 'and the chip links to its row');
        assert.match(chip.text, /Chips leak their object/);
        assert.equal(chip.visible, true, `the chip outline paints in ${colorScheme}`);
        assert.equal(chip.state, 'Fixed', 'the chip carries the state segment the config asks for');
        assert.equal(await leaks(page), 0);
        await page.close();
      } finally {
        weave.updateTable(issueDb.id, { hiddenFields: ['Chip', 'Card', 'Notes'] });
      }
    });
  }

  test('no table surface paints [object Object]: every table view, one entity per table, the Activity table', async () => {
    const page = await open(`table/${issueDb.id}`);
    await page.waitForSelector('.wv-grid tbody tr');
    const dbs = [issueDb.id, releaseDb.id];
    for (const id of dbs) {
      await page.goto(`${base}/#/table/${id}`, { waitUntil: 'load' });
      await page.waitForSelector('.wv-grid tbody tr');
      assert.equal(await leaks(page), 0, `table view ${id} is clean`);
    }
    for (const id of [fixed.id, release.id]) {
      await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'load' });
      await page.waitForSelector('.entity-grid');
      await page.waitForTimeout(200);
      assert.equal(await leaks(page), 0, `entity page ${id} is clean`);
    }
    await page.goto(`${base}/#/activity`, { waitUntil: 'load' });
    await page.waitForTimeout(300);
    assert.equal(await leaks(page), 0, 'the Activity table is clean');
    await page.close();
  });

  test('the generic cell fallback refuses to stringify an object: an unrendered marker names the type instead', async () => {
    const page = await open(`entity/${release.id}`);
    await page.waitForSelector('.entity-grid');
    const out = await page.evaluate(() => {
      const f = { name: 'Mystery', type: 'mystery' };
      const item = { id: 'x', fields: { Mystery: { a: 1 } }, raw: { Mystery: { a: 1 } } };
      const node = globalThis.editorFor(f, item, null, () => {}, { compact: true });
      const box = document.createElement('div'); box.append(node); document.body.append(box);
      const r = { tag: node.tagName, text: node.textContent, value: node.value ?? null, cls: node.className,
        visible: getComputedStyle(node).display !== 'none' };
      box.remove();
      return r;
    });
    assert.notEqual(out.tag, 'INPUT', 'no text box holding String(obj)');
    assert.equal(out.value, null);
    assert.doesNotMatch(out.text, /\[object Object\]/);
    assert.match(out.text, /unrendered mystery/, 'the marker names the type so the gap is visible');
    assert.match(out.cls, /wv-unrendered/);
    assert.equal(out.visible, true);
    await page.close();
  });
}
