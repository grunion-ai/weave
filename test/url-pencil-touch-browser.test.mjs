import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let vendors, acme;
const s = await launch('url pencil', (weave) => {
  weave.createSpace({ name: 'Ops' });
  vendors = weave.createTable({ space: 'Ops', name: 'Vendor' });
  weave.addField('Vendor', { name: 'Website', type: 'url' });
  acme = weave.createEntity('Vendor', { Name: 'Acme', Website: 'https://acme.test/docs' });
  weave.updateTable(vendors.id, { hiddenFields: [] });
});

if (s) {
  const { base, browser } = s;
  const fieldRow = (page) => page.locator('.fieldrow', { has: page.locator('.fieldrow-label', { hasText: /^Website/ }) });
  const opacity = (pen) => pen.evaluate((n) => getComputedStyle(n).opacity);
  const opens = async (page, act) => {
    const [tab] = await Promise.all([page.context().waitForEvent('page'), act()]);
    await tab.close();
  };
  const editing = (scope) => scope.locator('input').evaluate((n) => n === document.activeElement && n.value);

  test('on a touch screen the pencil shows at rest, one tap on the link opens it and the pencil edits', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.goto(`${base}/#/entity/${acme.id}`, { waitUntil: 'networkidle' });
    const row = fieldRow(page);
    const pen = row.locator('.url-edit');
    await pen.waitFor();
    assert.equal(await opacity(pen), '1', 'the pencil needs no hover and no focus');
    await opens(page, () => row.locator('a.url-link').tap());
    assert.equal(await row.locator('input').count(), 0, 'one tap on the link starts no edit');
    await pen.tap();
    assert.equal(await editing(row), 'https://acme.test/docs');
    await page.close();
  });

  test('with a mouse one click on the link opens it and the pencil edits, in the table and on the record', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${base}/#/table/${vendors.id}`, { waitUntil: 'networkidle' });
    const cell = page.locator(`.wv-grid tr[data-eid="${acme.id}"] td[data-field="Website"]`);
    await opens(page, () => cell.locator('a.url-link').click());
    assert.equal(await cell.locator('input').count(), 0, 'one click on the link starts no edit');
    await cell.locator('.url-dressed').hover();
    await page.waitForFunction((n) => getComputedStyle(n).opacity === '1', await cell.locator('.url-edit').elementHandle());
    await cell.locator('.url-edit').click();
    assert.equal(await editing(cell), 'https://acme.test/docs');
    await page.goto(`${base}/#/entity/${acme.id}`, { waitUntil: 'networkidle' });
    const row = fieldRow(page);
    await opens(page, () => row.locator('a.url-link').click());
    await row.locator('.url-dressed').hover();
    await row.locator('.url-edit').click();
    assert.equal(await editing(row), 'https://acme.test/docs');
    await page.close();
  });
}
