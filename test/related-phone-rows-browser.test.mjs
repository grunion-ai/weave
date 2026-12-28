import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, phoneBrowser, phonePage } from './lib/browser.mjs';

let task, taskDb, reportDb, first;

const s = await launch('linked records as phone rows', (weave) => {
  weave.createSpace({ name: 'Backlog' });
  taskDb = weave.createTable({ space: 'Backlog', name: 'Task' });
  reportDb = weave.createTable({ space: 'Backlog', name: 'Report' });
  weave.addField(reportDb, {
    name: 'Status', type: 'workflow',
    config: { states: [{ name: 'Waiting', category: 'not-started', default: true }, { name: 'Done', category: 'done' }] },
  });
  weave.addField(reportDb, { name: 'Kind', type: 'select', config: { options: ['Build', 'Review'] } });
  weave.addField(reportDb, { name: 'Result', type: 'text' });
  weave.addField(reportDb, { name: 'Question', type: 'text' });
  weave.addRelation(taskDb, { name: 'Reports', targetDb: 'Report', cardinality: 'one-to-many', inverseName: 'Task' });
  first = weave.createEntity('Report', { name: 'Phone record page picks: the seven pull requests built in parallel and what each one waits on' });
  weave.setState(first.id, 'Status', 'Done');
  weave.updateEntity(first.id, { Kind: 'Build', Result: 'Seven draft pull requests are open and every one of them is green on its own gates', Question: 'Which one merges first?' });
  const second = weave.createEntity('Report', { name: 'Short one' });
  weave.updateEntity(second.id, { Question: 'Only a question here' });
  task = weave.createEntity('Task', { name: 'Phone record page' });
  weave.link(task.id, 'Reports', [first.id, second.id]);
});

if (s) {
  const { base, browser, weave } = s;
  const phone = async ({ theme = 'light' } = {}) => {
    const page = await phonePage(await phoneBrowser());
    await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
    await page.goto(`${base}/#/entity/${task.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.related-section tbody tr.entity-row');
    return page;
  };
  const rows = (page) => page.evaluate(() => {
    const shown = (n) => !!n && n.getClientRects().length > 0;
    const card = document.querySelector('.related-section .card');
    return {
      cardFits: card.scrollWidth <= card.clientWidth + 1,
      headShown: shown(document.querySelector('.related-section thead')),
      adds: [...document.querySelectorAll('.related-section .add-entity-btn')].map((b) => Math.round(b.getBoundingClientRect().height)),
      rows: [...document.querySelectorAll('.related-section tbody tr.entity-row')].map((tr) => {
        const name = tr.querySelector('.list-name');
        const text = tr.querySelector('.phone-text');
        const box = tr.getBoundingClientRect();
        return {
          width: Math.round(box.width),
          height: Math.round(box.height),
          right: Math.round(box.right),
          number: tr.querySelector('.open-link').textContent.trim(),
          arrowShown: shown(tr.querySelector('.open-arrow')),
          nameShown: shown(name),
          nameHeight: Math.round(name?.getBoundingClientRect().height ?? 0),
          chips: [...tr.querySelectorAll('.phone-chips > *')].filter(shown).map((k) => k.textContent.trim()),
          text: shown(text) ? text.textContent : null,
          textCut: shown(text) && text.scrollWidth > text.clientWidth,
          cellsShown: [...tr.querySelectorAll(':scope > td:not(.pid-cell, .unlink-cell)')].filter(shown).length,
          unlink: (() => { const b = tr.querySelector('.unlink-btn').getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height), Math.round(b.right)]; })(),
        };
      }),
    };
  });

  test('a linked table on a phone draws each record as a list row', async () => {
    {
      const theme = 'light';
      const page = await phone({ theme });
      try {
        const got = await rows(page);
        const vw = page.viewportSize().width;
        assert.equal(got.cardFits, true, `${theme}: the card does not scroll sideways`);
        assert.equal(got.headShown, false, `${theme}: no column header`);
        assert.equal(got.rows.length, 2);
        const [a, b] = got.rows;
        assert.match(a.number, /^#\d+/);
        assert.equal(a.arrowShown, false, 'the arrow belongs to the desktop grid');
        assert.equal(a.nameShown, true);
        assert.ok(a.nameHeight > 20 && a.nameHeight <= 40, `a long name takes two lines, got ${a.nameHeight}px`);
        assert.ok(b.nameHeight <= 20, `a short name takes one line, got ${b.nameHeight}px`);
        assert.deepEqual(a.chips, ['Done', 'Build'], 'state first, then the select fields in the shown order');
        assert.match(a.text, /^Seven draft pull requests/, 'the first text field with a value');
        assert.equal(a.textCut, true, 'a long text ends in an ellipsis');
        assert.deepEqual(b.chips, ['Waiting']);
        assert.equal(b.text, 'Only a question here', 'an empty text field gives way to the next one');
        for (const r of got.rows) {
          assert.equal(r.cellsShown, 0, 'the desktop cells are hidden');
          assert.ok(r.right <= vw, `the row ends inside the ${vw}px screen, got ${r.right}`);
          assert.ok(r.height >= 44, `a row is a 44px target, got ${r.height}px`);
          assert.ok(r.unlink[0] >= 44 && r.unlink[1] >= 44, `the unlink x is a 44px target, got ${r.unlink[0]} by ${r.unlink[1]}`);
          assert.ok(r.unlink[2] <= vw, 'the unlink x sits inside the screen, at the right end of the row');
        }
        assert.equal(got.adds.length, 2);
        for (const h of got.adds) assert.ok(h >= 44, `an add button is a 44px target, got ${h}px`);
      } finally { await page.close(); }
    }
  });

  test('the phone row follows the fields the eye button shows', async () => {
    weave.updateField(taskDb.id, 'Reports', { config: { subtable: { fields: ['Question', 'Kind'] } } });
    const page = await phone();
    try {
      const [a] = (await rows(page)).rows;
      assert.deepEqual(a.chips, ['Build'], 'a hidden state leaves the row');
      assert.equal(a.text, 'Which one merges first?');
    } finally {
      await page.close();
      weave.updateField(taskDb.id, 'Reports', { config: { subtable: { fields: null } } });
    }
  });

  test('a tap on a phone row opens the record', async () => {
    const page = await phone();
    try {
      await page.locator(`.related-section tr.entity-row[data-eid="${first.id}"] .phone-chips`).tap();
      await page.waitForFunction((name) => [...document.querySelectorAll('.name-edit, .entity-title')].some((n) => (n.value ?? n.textContent ?? '').includes(name)), 'Phone record page picks');
    } finally { await page.close(); }
  });

  test('the x on a phone row unlinks behind an Undo notice that puts the link back', async () => {
    const page = await phone();
    const count = () => page.locator('.related-section tbody tr.entity-row').count();
    try {
      await page.locator(`.related-section tr.entity-row[data-eid="${first.id}"] .unlink-btn`).tap();
      await page.waitForFunction(() => document.querySelectorAll('.related-section tbody tr.entity-row').length === 1);
      assert.equal(await page.evaluate(() => location.hash), `#/entity/${task.id}`, 'the x does not open the record');
      const undo = page.locator('#wv-toasts .wv-toast-action', { hasText: 'Undo' }).first();
      await undo.waitFor();
      await undo.tap();
      await page.waitForFunction(() => document.querySelectorAll('.related-section tbody tr.entity-row').length === 2);
      assert.equal(await count(), 2);
    } finally { await page.close(); }
  });

  test('a desktop linked table keeps its grid', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      await page.goto(`${base}/#/entity/${task.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.related-section tbody tr.entity-row');
      const got = await rows(page);
      assert.equal(got.headShown, true);
      for (const r of got.rows) {
        assert.equal(r.nameShown, false);
        assert.equal(r.arrowShown, true);
        assert.deepEqual(r.chips, []);
        assert.equal(r.text, null);
        assert.ok(r.cellsShown >= 4, 'every shown field has its cell');
        assert.match(r.number, /^#\d+ ↗$/);
      }
    } finally { await page.close(); }
  });
}
