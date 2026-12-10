import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually, styleOf } from './lib/browser.mjs';

let instances, bare, written, filling, standard, allFields;

const s = await launch('record panel empty states', (weave) => {
  weave.createSpace({ name: 'Stack' });
  const projects = weave.createTable({ space: 'Stack', name: 'Project' });
  weave.createEntity(projects, { name: 'Harness' });
  instances = weave.createTable({ space: 'Stack', name: 'Instance' });
  weave.addField(instances, { name: 'Kind', type: 'select', config: { options: ['Workspace', 'Account'] } });
  weave.addField(instances, { name: 'Vendor ID', type: 'text' });
  weave.addField(instances, { name: 'Note', type: 'text' });
  weave.addRelation(instances.id, { name: 'Project', targetDb: projects.id, cardinality: 'many-to-one' });
  weave.addField(instances, { name: 'Role', type: 'select', config: { options: ['Owner', 'Member'] } });
  weave.addField(instances, { name: 'Confirmed', type: 'checkbox' });
  bare = weave.createEntity(instances, { name: 'Railway undersight workspace', values: { Kind: 'Workspace', 'Vendor ID': '1a14974a-554' } });
  filling = weave.createEntity(instances, { name: 'Railway scratch', values: { Kind: 'Workspace', 'Vendor ID': 'f00' } });
  written = weave.createEntity(instances, { name: 'Railway grunion', values: { Kind: 'Account' }, doc: 'Billing lives on the grunion account.' });
  standard = weave.tableView('Instance/Standard', { fields: ['Name', 'Kind', 'Vendor ID', 'Note', 'Project', 'Role', 'Confirmed', 'Description'] });
  allFields = weave.tableView('Instance/All fields', { from: 'Standard', showEmptyFields: true });
});

if (s) {
  const { base, browser } = s;
  const open = async (id, viewport = { width: 1400, height: 900 }) => {
    const page = await browser.newPage({ viewport });
    await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#main .entity-values .fieldrow');
    return page;
  };
  const docked = async (viewId, id) => {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    await page.goto(`${base}/#/table/${instances.id}/view/${viewId}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.wv-grid tbody tr.entity-row');
    await page.click(`tr[data-eid="${id}"] .open-link`);
    await page.waitForSelector('#dock:not([hidden]) .entity-values .fieldrow');
    return page;
  };
  const rowShown = (page, scope, name) => page.evaluate(([sc, n]) => {
    const row = document.querySelector(`${sc} .entity-values .fieldrow[data-field="${n}"]`);
    return !!row && row.getClientRects().length > 0;
  }, [scope, name]);
  const expand = async (page, scope = '#main') => {
    await page.click(`${scope} .entity-values .fieldrow-fold`);
    await page.waitForFunction((sc) => document.querySelector(`${sc} .entity-values .fieldrow-fold`)?.getAttribute('aria-expanded') === 'true', scope);
  };

  test('empty fields fold behind one row at the end of Fields, which expands them in place (Feature #394)', async () => {
    const page = await open(bare.id);
    const fold = await page.$eval('#main .entity-values .fieldrow-fold', (n) => ({
      text: n.textContent.trim(), last: n === n.parentElement.lastElementChild, expanded: n.getAttribute('aria-expanded'), chevron: !!n.querySelector('svg, .doc-caret, .wv-icon'),
    }));
    assert.equal(fold.text, '3 empty fields', 'Note, Project and Role are empty; an unticked checkbox is a value');
    assert.equal(fold.last, true, 'the fold row closes the section');
    assert.equal(fold.expanded, 'false');
    assert.ok(fold.chevron, 'the row carries a chevron');
    for (const n of ['Note', 'Project', 'Role']) assert.equal(await rowShown(page, '#main', n), false, `${n} is folded`);
    for (const n of ['Kind', 'Vendor ID', 'Confirmed']) assert.equal(await rowShown(page, '#main', n), true, `${n} holds a value and stays`);
    await expand(page);
    for (const n of ['Note', 'Project', 'Role']) assert.equal(await rowShown(page, '#main', n), true, `${n} opens in place`);
    const order = await page.$$eval('#main .entity-values > .fieldrow', (rows) => rows.map((r) => r.dataset.field));
    assert.deepEqual(order, ['Kind', 'Vendor ID', 'Note', 'Project', 'Role', 'Confirmed'], 'expanded rows keep their field order');
    await page.close();
  });

  test('filling an empty field takes it out of the fold count (Feature #394)', async () => {
    const page = await open(filling.id);
    await expand(page);
    await page.fill('#main .fieldrow[data-field="Note"] input', 'Shared with Josh');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#main .entity-values .fieldrow-fold')?.textContent.trim() === '2 empty fields');
    await page.close();
  });

  test('the view setting turns folding off and on, and each view keeps its own (Feature #394)', async () => {
    let page = await docked(standard.id, written.id);
    assert.ok(!!(await page.$('#dock .entity-values .fieldrow-fold:not(.hidden)')), 'Standard folds empty fields');
    await page.close();
    page = await docked(allFields.id, written.id);
    assert.equal(!!(await page.$('#dock .entity-values .fieldrow-fold:not(.hidden)')), false, 'All fields shows every field');
    assert.equal(await rowShown(page, '#dock', 'Role'), true);
    await page.click('#dock .eye-btn');
    const row = page.locator('.chip-pop .eye-row', { hasText: 'Fold empty fields' });
    assert.equal(await row.locator('input').isChecked(), false);
    await row.click();
    await page.waitForSelector('#dock .entity-values .fieldrow-fold:not(.hidden)', { timeout: 5000 });
    const read = (id) => page.evaluate(async ([t, v]) => (await fetch(`api/tables/${t}/views/${v}`).then((r) => r.json())).showEmptyFields ?? null, [instances.id, id]);
    assert.equal(await eventually(() => read(allFields.id), null), null, 'All fields now folds');
    assert.equal(await read(standard.id), null);
    await row.click();
    await page.waitForFunction(() => !document.querySelector('#dock .entity-values .fieldrow-fold:not(.hidden)'), null, { timeout: 5000 });
    assert.equal(await eventually(() => read(allFields.id), true), true, 'and back to every field');
    await page.close();
  });

  test('every empty field shows one muted marker that names the action (Feature #393)', async () => {
    const page = await open(bare.id);
    await expand(page);
    const marks = await page.$$eval('#main .entity-values .wv-empty-add', (ns) => ns.map((n) => ({
      field: n.closest('.fieldrow').dataset.field,
      text: (n.value || n.placeholder || n.textContent).trim(),
      color: getComputedStyle(n.matches('input') ? n : n, n.matches('input') ? '::placeholder' : null).color,
    })));
    assert.deepEqual(marks.map((m) => [m.field, m.text]), [['Note', 'Add note'], ['Project', 'Add project'], ['Role', 'Add role']]);
    assert.equal(new Set(marks.map((m) => m.color)).size, 1, `one colour for every marker: ${marks.map((m) => m.color)}`);
    const body = await page.$eval('#main .fieldrow[data-field="Vendor ID"] .text-dressed', (n) => getComputedStyle(n).color);
    assert.notEqual(marks[0].color, body, 'the marker is muted against a value');
    const values = await page.$eval('#main .entity-values', (n) => n.textContent);
    assert.ok(!values.includes('+ link'), 'no "+ link" on an empty relation');
    assert.ok(!values.includes('—'), 'no dash chip on an empty select');
    await page.close();
  });

  test('clicking a marker opens the editor that field type opens today (Feature #393)', async () => {
    const page = await open(bare.id);
    await expand(page);
    await page.click('#main .fieldrow[data-field="Role"] .wv-empty-add');
    await page.waitForSelector('.chip-pop', { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.click('#main .fieldrow[data-field="Project"] .wv-empty-add');
    await page.waitForSelector('#cmdk-input', { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.click('#main .fieldrow[data-field="Note"] .wv-empty-add');
    assert.equal(await page.evaluate(() => document.activeElement?.closest('.fieldrow')?.dataset.field), 'Note');
    await page.close();
  });

  test('the grid keeps its own empty look (Feature #393)', async () => {
    const page = await docked(standard.id, bare.id);
    assert.equal(await page.$$eval('.wv-grid .wv-empty-add', (ns) => ns.length), 0);
    await page.close();
  });

  test('section headers read Fields and Description in sentence case at medium weight, chevron on the right, no count (Feature #395)', async () => {
    const page = await open(written.id);
    await page.waitForSelector('#main .doc-section-head .doc-section-name');
    const heads = await page.evaluate(() => [
      document.querySelector('#main [data-block="@values"] .block-head'),
      document.querySelector('#main .doc-section[data-doc-field="Description"] .doc-section-head'),
    ].map((head) => {
      const name = head.querySelector('.block-name, .doc-section-name');
      const caret = head.querySelector('.doc-caret');
      const cs = getComputedStyle(name);
      return {
        text: name.textContent, seen: name.innerText, weight: cs.fontWeight, transform: cs.textTransform,
        caretRight: caret.getBoundingClientRect().left > name.getBoundingClientRect().right,
        caretLast: [...head.children].filter((c) => c.getClientRects().length).every((c) => c === caret || c.getBoundingClientRect().left < caret.getBoundingClientRect().left),
      };
    }));
    for (const [i, want] of ['Fields', 'Description'].entries()) {
      const h = heads[i];
      assert.equal(h.seen, want, `${want} reads in sentence case`);
      assert.equal(h.transform, 'none');
      assert.equal(h.weight, '500');
      assert.ok(!/\d/.test(h.text), 'no count');
      assert.ok(h.caretRight && h.caretLast, `${want}: the chevron sits at the right end`);
    }
    await page.close();
  });

  test('the fold row starts its chevron on the field label edge, as the mockup draws it, and runs under every column on a wide page (Feature #394)', async () => {
    for (const width of [1400, 1900]) {
      const page = await open(bare.id, { width, height: 900 });
      await page.waitForSelector('#main .entity-values > .fieldrow-fold:not(.hidden)');
      const m = await page.evaluate(() => {
        const textLeft = (n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().left; };
        const values = document.querySelector('#main .entity-values').getBoundingClientRect();
        const fold = document.querySelector('#main .entity-values > .fieldrow-fold');
        const label = document.querySelector('#main .entity-values > .fieldrow:not(.hidden) .fieldrow-name') ?? document.querySelector('#main .entity-values > .fieldrow:not(.hidden) .fieldrow-label');
        const rows = [...document.querySelectorAll('#main .entity-values > .fieldrow:not(.hidden)')].map((n) => n.getBoundingClientRect().bottom);
        return { words: fold.querySelector('.fieldrow-fold-chev').getBoundingClientRect().left, label: textLeft(label), top: fold.getBoundingClientRect().top, width: fold.getBoundingClientRect().width, values: values.width, lowest: Math.max(...rows) };
      });
      assert.ok(Math.abs(m.words - m.label) <= 1, `at ${width}px the fold chevron starts on the label edge, ${m.words} vs ${m.label}`);
      assert.ok(m.width >= m.values - 1, `at ${width}px the fold row spans the field columns, ${m.width} of ${m.values}`);
      assert.ok(m.top >= m.lowest - 1, `at ${width}px the fold row sits under every column`);
      await page.close();
    }
  });

  test('on a phone the last row left showing above the fold row draws no divider, folded or open (Feature #394)', async () => {
    const page = await open(bare.id, { width: 390, height: 844 });
    const lastDivider = () => page.evaluate(() => {
      const rows = [...document.querySelectorAll('#main .entity-values > .fieldrow')].filter((n) => n.getClientRects().length);
      return { field: rows.at(-1).dataset.field, shadows: rows.map((n) => getComputedStyle(n).boxShadow) };
    });
    const folded = await lastDivider();
    assert.equal(folded.shadows.at(-1), 'none', `${folded.field} closes the folded list with no divider`);
    assert.ok(folded.shadows.slice(0, -1).every((b) => /inset/.test(b)), 'the rows above it keep their hairlines');
    await expand(page);
    const opened = await lastDivider();
    assert.equal(opened.shadows.at(-1), 'none', `${opened.field} closes the open list with no divider`);
    assert.ok(opened.shadows.slice(0, -1).every((b) => /inset/.test(b)), 'every other open row keeps its hairline');
    await page.close();
  });

  test('a section header shows its grip only while the header itself is hovered, like a row (Feature #395)', async () => {
    const page = await open(written.id);
    const grip = page.locator('#main [data-block="@values"] .block-head > .opt-grip');
    await page.hover('#main .fieldrow[data-field="Kind"] .fieldrow-label');
    assert.equal(await styleOf(grip, 'opacity', '0'), '0', 'a hovered row leaves the header grip at rest');
    await page.hover('#main [data-block="@values"] .block-head .block-name');
    assert.equal(await styleOf(grip, 'opacity', '1'), '1', 'the hovered header shows its grip');
    await page.close();
  });

  test('an empty description is one quiet Add description row that opens the editor (Feature #396)', async () => {
    const page = await open(bare.id);
    const add = await page.waitForSelector('#main .doc-section[data-doc-field="Description"] .doc-add');
    assert.equal((await add.textContent()).trim(), 'Add description');
    assert.ok(!!(await add.$('svg')), 'with a plus icon');
    const head = await page.$eval('#main .doc-section[data-doc-field="Description"] .doc-section-head', (n) => n.getClientRects().length);
    assert.equal(head, 0, 'heading and copy icon fold away');
    const tall = await page.$eval('#main .doc-section[data-doc-field="Description"]', (n) => n.getBoundingClientRect().height);
    assert.ok(tall <= 40, `one row (${tall}px)`);
    await add.click();
    await page.waitForFunction(() => {
      const sec = document.querySelector('#main .doc-section[data-doc-field="Description"]');
      return sec.querySelector('.doc-section-head').getClientRects().length > 0 && !sec.querySelector('.doc-add')?.getClientRects().length
        && [...sec.querySelectorAll('[placeholder], [data-placeholder]')].some((n) => /press \/ for blocks/.test(n.getAttribute('placeholder') ?? n.getAttribute('data-placeholder')));
    }, null, { timeout: 10000 });
    assert.ok(await page.evaluate(() => !!document.activeElement?.closest('.doc-section[data-doc-field="Description"]')), 'the editor takes focus');
    await page.close();
  });

  test('a record with a description keeps the full block (Feature #396)', async () => {
    const page = await open(written.id);
    await page.waitForSelector('#main .doc-section[data-doc-field="Description"] .doc-section-head .doc-section-name');
    assert.equal(await page.$eval('#main .doc-section[data-doc-field="Description"]', (n) => n.querySelector('.doc-add')?.getClientRects().length ?? 0), 0, 'no Add description row');
    await page.close();
  });
}
