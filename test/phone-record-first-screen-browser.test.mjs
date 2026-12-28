import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, phonePage } from './lib/browser.mjs';

let sparse, full;

const s = await launch('phone record first screen', (weave) => {
  weave.createSpace({ name: 'Backlog' });
  const tasks = weave.createTable({ space: 'Backlog', name: 'Task' });
  weave.addField(tasks, { name: 'Stage', type: 'select', config: { options: ['Open', 'Review'] } });
  weave.addField(tasks, { name: 'Owner', type: 'text' });
  weave.addField(tasks, { name: 'Note', type: 'text' });
  weave.addField(tasks, { name: 'Ref', type: 'text' });
  sparse = weave.createEntity(tasks, { name: 'Prune the open issues', values: { Stage: 'Review' }, doc: 'Close the solved ones with proof.' });
  full = weave.createEntity(tasks, { name: 'List what is left', values: { Stage: 'Open', Owner: 'Ada', Note: 'Best first', Ref: 'A-1' }, doc: 'Nothing to fold here.' });
});

if (s) {
  const { base, browser } = s;
  const open = async (id, viewport) => {
    const page = viewport ? await browser.newPage({ viewport }) : await phonePage(browser);
    await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#main .entity-values .fieldrow');
    return page;
  };
  const FOLD = '#main .entity-values > .fieldrow-fold';
  const heading = (page) => page.evaluate((sel) => {
    const box = (n) => { const r = n.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width }; };
    const head = document.querySelector('#main .entity-fields > .block-head');
    const fold = document.querySelector(sel);
    return {
      head: box(head), fold: box(fold), text: fold.textContent.trim(), short: getComputedStyle(fold, '::after').content,
      label: fold.querySelector('.fieldrow-fold-label').getClientRects().length, labelLeft: fold.querySelector('.fieldrow-fold-label').getBoundingClientRect().left,
      name: box(head.querySelector('.block-name')), caret: box(head.querySelector('.doc-caret')),
      chevron: box(fold.querySelector('.fieldrow-fold-chev')), expanded: fold.getAttribute('aria-expanded'),
      rows: [...document.querySelectorAll('#main .entity-values > .fieldrow')].filter((n) => n.getClientRects().length).map((n) => n.dataset.field),
    };
  }, FOLD);

  test('on a phone the empty fields fold sits in the Fields heading row, before the caret (Feature #427)', async () => {
    const page = await open(sparse.id);
    await page.waitForSelector(`${FOLD}:not(.hidden)`);
    const m = await heading(page);
    assert.equal(m.short, '"3 empty"', 'the heading row has room for the count alone');
    assert.equal(m.label, 0, 'the full label gives way to the short one');
    assert.ok(m.fold.top >= m.head.top - 1 && m.fold.bottom <= m.head.bottom + 1, `the fold sits inside the heading row, ${m.fold.top}-${m.fold.bottom} in ${m.head.top}-${m.head.bottom}`);
    assert.ok(m.fold.left >= m.name.right, 'the fold clears the Fields name');
    assert.ok(m.fold.right <= m.caret.left, `the fold ends before the caret, ${m.fold.right} vs ${m.caret.left}`);
    assert.ok(m.caret.left - m.fold.right <= 12, 'the fold is right-aligned against the caret');
    assert.ok(m.chevron.right >= m.fold.right - 1, 'the chevron follows the label');
    assert.ok(m.fold.height >= 44, `the fold is a 44 px tap target, ${m.fold.height}`);
    assert.equal(m.expanded, 'false');
    assert.deepEqual(m.rows, ['Stage'], 'only the filled field shows');
    await page.click(FOLD);
    await page.waitForFunction((sel) => document.querySelector(sel).getAttribute('aria-expanded') === 'true', FOLD);
    const opened = await heading(page);
    assert.deepEqual(opened.rows, ['Stage', 'Owner', 'Note', 'Ref'], 'the empty fields open under the filled one');
    assert.ok(opened.fold.bottom <= opened.head.bottom + 1, 'the fold stays in the heading row when open');
    await page.close();
  });

  test('on a phone the heading row shows no fold when no field is empty or when Fields is collapsed (Feature #427)', async () => {
    const none = await open(full.id);
    assert.equal(await none.locator(FOLD).isVisible(), false, 'no empty fields, no fold');
    await none.close();
    const page = await open(sparse.id);
    await page.waitForSelector(`${FOLD}:not(.hidden)`);
    await page.click('#main .entity-fields > .block-head .doc-caret');
    await page.waitForFunction(() => !document.querySelector('#main .entity-values').getClientRects().length);
    assert.equal(await page.locator(FOLD).isVisible(), false, 'the fold hides with the collapsed block');
    await page.click('#main .entity-fields > .block-head .doc-caret');
    await page.waitForSelector(`${FOLD}:not(.hidden)`, { state: 'visible' });
    await page.close();
  });

  test('on a phone field rows are 44 px and the gaps above the first line of the document are tight (Feature #427)', async () => {
    const page = await open(sparse.id);
    await page.waitForSelector('#main .doc-section .vditor-ir .vditor-reset > :first-child');
    const m = await page.evaluate(() => {
      const css = (sel, prop) => getComputedStyle(document.querySelector(sel))[prop];
      return {
        row: document.querySelector('#main .entity-values > .fieldrow:not(.hidden)').getBoundingClientRect().height,
        fields: css('#main .entity-body > .entity-fields', 'marginBottom'),
        first: css('#main .doc-section .vditor-ir .vditor-reset > :first-child', 'marginTop'),
        editor: css('#main .doc-section .vditor-ir .vditor-reset', 'paddingTop'),
      };
    });
    assert.equal(m.row, 44, 'a one-line field row is 44 px tall');
    assert.equal(m.fields, '8px', 'the gap under the Fields block');
    assert.equal(m.first, '4px', 'the first block of the document starts close to its heading');
    assert.equal(m.editor, '0px', 'the editor adds no top padding');
    await page.close();
  });

  test('in a narrow window with a mouse the fold stays inside the heading row (Feature #427)', async () => {
    const page = await open(sparse.id, { width: 393, height: 760 });
    await page.waitForSelector(`${FOLD}:not(.hidden)`);
    const m = await heading(page);
    assert.equal(m.short, '"3 empty"');
    assert.ok(m.fold.top >= m.head.top - 1 && m.fold.bottom <= m.head.bottom + 1, `the fold sits inside the heading row, ${m.fold.top}-${m.fold.bottom} in ${m.head.top}-${m.head.bottom}`);
    await page.close();
  });

  test('on a desktop the fold keeps its own row under the fields with its full label (Feature #427)', async () => {
    const page = await open(sparse.id, { width: 1280, height: 800 });
    await page.waitForSelector(`${FOLD}:not(.hidden)`);
    const m = await heading(page);
    const row = await page.evaluate(() => document.querySelector('#main .entity-values > .fieldrow:not(.hidden)').getBoundingClientRect().bottom);
    assert.equal(m.text, '3 empty fields');
    assert.ok(m.fold.top >= row - 1, 'the fold row sits under the field rows');
    assert.ok(m.chevron.right <= m.labelLeft, 'the chevron leads the label');
    assert.equal(m.short, 'none', 'the short label is for the phone');
    assert.equal(m.label, 1, 'the full label shows');
    await page.close();
  });
}
