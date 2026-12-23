import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually } from './lib/browser.mjs';

let tasks;
const s = await launch('required fields', (weave) => {
  weave.createSpace({ name: 'Work' });
  tasks = weave.createTable({ space: 'Work', name: 'Task' });
  weave.addField(tasks, { name: 'Owner', type: 'text' });
  weave.updateField(tasks, 'Description', { config: { required: true } });
  weave.createEntity(tasks, { name: 'Seeded', doc: 'Already described.' });
});

if (s) {
  const { base, browser, weave } = s;
  const rows = () => weave.listEntities(tasks.id);
  const open = async () => {
    const page = await browser.newPage();
    await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.wv-grid .add-entity-btn');
    return page;
  };

  test('a required field wears a mark in the grid header, and New asks for it before the record exists', async () => {
    const page = await open();
    assert.equal(await page.locator('th.col-head[data-col="Description"] .field-required').count(), 1, 'the header marks it');
    assert.equal(await page.locator('th.col-head[data-col="Owner"] .field-required').count(), 0);
    assert.equal(await page.locator('th.col-head[data-col="Description"] .field-required').getAttribute('title'), 'Required', 'the mark names itself and adds no description');
    await page.click('.wv-grid .add-entity-btn');
    const ask = page.locator('#tray .required-ask[data-field="Description"] textarea');
    await ask.waitFor();
    const create = page.locator('#tray .tray-actions button[type="submit"]');
    assert.equal(await create.isDisabled(), true);
    await page.fill('#tray .new-row-name', 'Write the brief');
    assert.equal(await create.isDisabled(), false, 'a name is enough to press Create');
    await create.click();
    const error = page.locator('#tray .required-ask[data-field="Description"] .field-error');
    await error.waitFor();
    assert.equal(await error.textContent(), 'Description is required', 'the message names the field at the field');
    assert.equal(await error.getAttribute('role'), 'alert');
    assert.equal(await ask.evaluate((n) => n === document.activeElement), true, 'focus moves to the first missing field');
    assert.equal(await page.locator('.wv-toast').count(), 0, 'no toast covers the form');
    assert.equal(await page.locator('#tray').count(), 1, 'the tray stays open');
    assert.equal(rows().length, 1, 'nothing is created');
    await ask.fill('Two paragraphs on what to build and why.');
    assert.equal(await error.count(), 0, 'typing clears the message');
    await create.click();
    assert.equal(await eventually(() => rows().length, 2), 2);
    const made = rows().find((e) => weave.entityName(e) === 'Write the brief');
    assert.equal(weave.getDoc(made.id), 'Two paragraphs on what to build and why.');
    await page.close();
  });

  test('the field dialog marks a field required and clears it again', async () => {
    const page = await open();
    const flip = async () => {
      await page.click('th.col-head[data-col="Owner"]', { position: { x: 16, y: 12 } });
      const box = page.locator('#tray label.form-check', { hasText: 'Required' }).locator('input');
      await box.waitFor();
      assert.equal((await page.locator('#tray label.form-check', { hasText: 'Required' }).textContent()).trim(), 'Required', 'the row holds the label alone, with no help text');
      assert.equal(await page.locator('#tray .required-hint').count(), 0);
      await box.click();
      await page.click('#tray .tray-actions button[type="submit"]');
      await page.waitForSelector('#tray', { state: 'detached' });
    };
    await flip();
    assert.equal(await eventually(() => weave.getField(tasks.id, 'Owner').config.required, true), true);
    await page.waitForSelector('th.col-head[data-col="Owner"] .field-required');
    await flip();
    assert.equal(await eventually(() => weave.getField(tasks.id, 'Owner').config.required, undefined), undefined);
    await page.close();
  });

  test('Settings switches enforcement off for this browser, and New goes back to an empty row', async () => {
    const page = await open();
    await page.goto(`${base}/#/settings`, { waitUntil: 'networkidle' });
    const toggle = page.locator('#main .settings-required .wv-toggle-input');
    await toggle.waitFor();
    assert.equal(await toggle.isChecked(), true, 'held by default');
    await page.locator('#main .settings-required .wv-toggle-track').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('weave-required')), 'off');
    await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.wv-grid .add-entity-btn');
    const before = rows().length;
    await page.click('.wv-grid .add-entity-btn');
    assert.equal(await eventually(() => rows().length, before + 1), before + 1, 'the row is created at once, description empty');
    assert.equal(await page.locator('#tray').count(), 0);
    await page.waitForFunction(() => !!document.activeElement?.closest?.('.wv-grid td[data-field="Name"]'), null, { timeout: 5000 });
    assert.equal(await page.locator('th.col-head[data-col="Description"] .field-required').count(), 1, 'the mark stays');
    await page.goto(`${base}/#/settings`, { waitUntil: 'networkidle' });
    await page.locator('#main .settings-required .wv-toggle-track').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('weave-required')), null, 'switching back on clears the preference');
    await page.close();
  });
}
