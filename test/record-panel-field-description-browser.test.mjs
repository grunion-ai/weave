import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually } from './lib/browser.mjs';

const ROW = (name) => `#dock .entity-values .fieldrow[data-field="${name}"]`;
const NOTES = {
  'Sign-in': 'The Identity row you sign in as.',
  Confirmed: 'Someone checked this row against the vendor console.',
  'Sign-in method': 'How you get in: SSO, password or magic link.',
  Role: 'Your permission level in this workspace.',
};

let instance, entity;
const s = await launch('record panel field description', (w) => {
  w.createSpace({ name: 'Stack' });
  instance = w.createTable({ space: 'Stack', name: 'Instance' });
  w.addField(instance, { name: 'Status', type: 'select', config: { options: ['Active', 'Retired'] } });
  w.addField(instance, { name: 'Confirmed', type: 'checkbox', config: { description: NOTES.Confirmed } });
  w.addField(instance, { name: 'Sign-in method', type: 'text', config: { description: NOTES['Sign-in method'] } });
  const identity = w.createTable({ space: 'Stack', name: 'Identity' });
  w.createEntity(identity, { name: 'kyle-undersight' });
  const signIn = w.addRelation(instance, { name: 'Sign-in', targetDb: identity, cardinality: 'many-to-one', inverseName: 'Instances' });
  w.updateField(instance.id, (signIn.field ?? signIn).id, { config: { description: NOTES['Sign-in'] } });
  w.addField(instance, { name: 'Role', type: 'text', config: { description: NOTES.Role } });
  entity = w.createEntity(instance, { name: 'Railway undersight workspace', values: { Status: 'Active', 'Sign-in method': 'Google SSO', 'Sign-in': 'kyle-undersight', Role: 'Admin' } });
});

if (s) {
  const { base, browser } = s;
  const panel = async (theme = 'light') => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript((t) => { localStorage.setItem('weave-theme', t); localStorage.setItem('wv-dock-width', '400'); }, theme);
    await page.goto(`${base}/#/table/${instance.id}?e=${entity.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(ROW('Sign-in method'));
    return page;
  };
  const squeeze = (page, px) => page.evaluate((w) => {
    document.querySelector('#dock .entity-fields').style.width = `${w}px`;
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, px);
  const boxes = (page, name) => page.$eval(ROW(name), (row) => {
    const rect = (n) => { const b = n.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; };
    const note = row.querySelector('.fieldrow-note');
    return { label: rect(row.querySelector('.fieldrow-label')), value: rect(row.children[2]), note: note.hidden ? null : rect(note) };
  });

  test('in a stacked row the description opens under the field label and above the value, one field at a time (Feature #407)', async () => {
    const page = await panel();
    try {
      await squeeze(page, 248);
      const writes = [];
      page.on('request', (r) => { if (r.method() !== 'GET' && /\/views\b|\/tables\//.test(r.url())) writes.push(`${r.method()} ${r.url()}`); });
      const icon = page.locator(`${ROW('Sign-in method')} .desc-info`);
      assert.equal((await boxes(page, 'Sign-in method')).note, null, 'the description starts hidden');
      await icon.click();
      const open = await boxes(page, 'Sign-in method');
      assert.ok(open.note, 'the description shows');
      assert.ok(open.label.bottom <= open.note.top + 1, `the note (${open.note.top}) sits under the label (${open.label.bottom})`);
      assert.ok(open.note.bottom <= open.value.top + 1, `the note (${open.note.bottom}) sits above the value (${open.value.top})`);
      const type = await page.$eval(`${ROW('Sign-in method')} .fieldrow-note`, (n) => { const c = getComputedStyle(n); return { size: c.fontSize, wrap: c.textWrap || c.textWrapStyle }; });
      assert.equal(type.size, '12px', 'the note reads at the stacked label size');
      assert.match(type.wrap, /pretty/);
      assert.equal(await page.locator(`${ROW('Role')} .fieldrow-note`).isVisible(), false, 'the other descriptions stay hidden');
      assert.equal(await page.locator(`${ROW('Confirmed')} .fieldrow-note`).isVisible(), false);
      await page.locator(`${ROW('Role')} .desc-info`).click();
      const role = await boxes(page, 'Role');
      assert.ok(role.label.bottom <= role.note.top + 1 && role.note.bottom <= role.value.top + 1, 'Role opens between its label and value too');
      await icon.click();
      assert.equal((await boxes(page, 'Sign-in method')).note, null, 'a second click hides it');
      assert.ok((await boxes(page, 'Role')).note, 'and leaves Role open');
      const closed = await boxes(page, 'Sign-in method');
      assert.ok(closed.label.bottom <= closed.value.top + 1, 'the value moves back up under the label');
      assert.equal(await icon.evaluate((n) => { const b = n.getBoundingClientRect(); return `${b.width}x${b.height}`; }), '24x24', 'the info button keeps its size');
      assert.deepEqual(writes, [], 'showing a description writes nothing to the table or its views');
      const stored = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('wv.desc.') && !k.endsWith('.table')));
      assert.deepEqual(stored, [], 'field descriptions are not remembered in the browser');
    } finally { await page.close(); }
  });

  test('a linked record row opens its description under the label and above the record card, across the row (Feature #407)', async () => {
    const page = await panel();
    try {
      await squeeze(page, 248);
      await page.locator(`${ROW('Sign-in')} .desc-info`).click();
      const row = await page.$eval(ROW('Sign-in'), (r) => {
        const rect = (n) => n.getBoundingClientRect();
        const label = rect(r.querySelector('.fieldrow-label')), note = rect(r.querySelector('.fieldrow-note')), card = rect(r.querySelector('.wv-rel-preview-box'));
        return { under: label.bottom <= note.top + 1, above: note.bottom <= card.top + 1, aligned: Math.abs(note.left - label.left) <= 8, width: note.width, card: card.width };
      });
      assert.deepEqual({ under: row.under, above: row.above, aligned: row.aligned }, { under: true, above: true, aligned: true }, JSON.stringify(row));
      assert.ok(row.width >= row.card - 1, `the note (${row.width}px) spans the card's width (${row.card}px)`);
    } finally { await page.close(); }
  });

  test('descriptions start hidden after a reload and never reach the view config (Feature #407)', async () => {
    const page = await panel();
    try {
      await squeeze(page, 248);
      await page.locator(`${ROW('Sign-in method')} .desc-info`).click();
      await page.locator(`${ROW('Confirmed')} .desc-info`).click();
      assert.equal(await page.locator(`${ROW('Sign-in method')} .fieldrow-note`).isVisible(), true);
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector(ROW('Sign-in method'));
      for (const name of Object.keys(NOTES)) {
        assert.equal(await page.locator(`${ROW(name)} .fieldrow-note`).isVisible(), false, `${name} is hidden after the reload`);
        assert.equal(await page.locator(`${ROW(name)} .desc-info`).getAttribute('aria-expanded'), 'false');
      }
      const views = await page.evaluate(async () => (await fetch('api/views')).text());
      assert.doesNotMatch(views, /desc(ription)?(Open|Shown|Visible|State)|showDesc|openDesc/i, 'no description state in the table or its views');
    } finally { await page.close(); }
  });

  test('a side-by-side row keeps its description after the value (Feature #407)', async () => {
    const page = await panel();
    try {
      await squeeze(page, 360);
      await page.locator(`${ROW('Sign-in method')} .desc-info`).click();
      const open = await boxes(page, 'Sign-in method');
      assert.ok(open.note.top >= open.value.bottom - 1, `the note (${open.note.top}) follows the value (${open.value.bottom})`);
      assert.ok(open.note.top >= open.label.bottom - 1);
    } finally { await page.close(); }
  });

  for (const theme of ['light', 'dark']) {
    test(`the stacked description reads in the secondary text colour (${theme}, Feature #407)`, async () => {
      const page = await panel(theme);
      try {
        await squeeze(page, 248);
        await page.locator(`${ROW('Role')} .desc-info`).click();
        await page.mouse.move(2, 2);
        const paint = await eventually(() => page.$eval(ROW('Role'), (row) => ({
          note: getComputedStyle(row.querySelector('.fieldrow-note')).color,
          label: getComputedStyle(row.querySelector('.fieldrow-name')).color,
        })).then((c) => c.note === c.label), true);
        assert.equal(paint, true, 'the note takes the label colour');
      } finally { await page.close(); }
    });
  }
}
