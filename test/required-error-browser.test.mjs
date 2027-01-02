import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let tasks, held;
const s = await launch('required error', (weave) => {
  weave.createSpace({ name: 'Work' });
  tasks = weave.createTable({ space: 'Work', name: 'Task' });
  weave.addField(tasks, { name: 'Owner', type: 'text', config: { required: true } });
  held = weave.createEntity(tasks, { name: 'Print the tickets', values: { Owner: 'Tess Okoro' } });
});

if (s) {
  const { base, browser } = s;
  const owner = async () => (await (await fetch(`${base}/api/entities/${held.id}`)).json()).fields.Owner;
  const empty = async (page) => {
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
  };
  const under = (note, at) => note.top >= at.bottom - 1 && note.top - at.bottom <= 12;

  test('an edit that empties a required field shows the error at the table cell', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
    const cell = page.locator(`.wv-grid tr[data-eid="${held.id}"] td[data-field="Owner"]`);
    await cell.dblclick();
    await empty(page);
    const note = page.locator('.field-error-note');
    await note.waitFor();
    assert.equal(await note.textContent(), 'Owner is required', 'the message names the field');
    assert.equal(await note.getAttribute('role'), 'alert');
    assert.equal(await cell.evaluate((n) => n.classList.contains('is-missing')), true, 'the cell is marked');
    assert.equal(under(await note.boundingBox().then((b) => ({ top: b.y })), await cell.boundingBox().then((b) => ({ bottom: b.y + b.height }))), true, 'the message sits at the cell');
    assert.equal(await page.locator('.wv-toast').count(), 0, 'no toast');
    assert.equal(await cell.evaluate((n) => n.contains(document.activeElement) || n === document.activeElement), true, 'focus stays on the field');
    assert.equal(await owner(), 'Tess Okoro', 'the stored value stands');
    await page.close();
  });

  test('an edit that empties a required field shows the error at the record field row', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${base}/#/entity/${held.id}`, { waitUntil: 'networkidle' });
    const row = page.locator('.entity-fields .fieldrow', { has: page.locator('.fieldrow-label', { hasText: /^Owner/ }) });
    await row.locator('.text-dressed, input').first().click();
    await empty(page);
    const note = page.locator('.field-error-note');
    await note.waitFor();
    assert.equal(await note.textContent(), 'Owner is required');
    assert.equal(await row.evaluate((n) => n.classList.contains('is-missing')), true, 'the row is marked');
    assert.equal(await page.locator('.wv-toast').count(), 0, 'no toast');
    assert.equal(await owner(), 'Tess Okoro');
    await page.close();
  });
}
