import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually } from './lib/browser.mjs';

let id, table;
const s = await launch('duplicate files', (w) => {
  w.createSpace({ name: 'Shelf' });
  table = w.createTable({ space: 'Shelf', name: 'Task' }).id;
  w.addField(table, { name: 'Introduction', type: 'attachments', config: { multiple: false, displayInline: true } });
  w.addField(table, { name: 'Empty file', type: 'attachments', config: { multiple: false } });
  id = w.createEntity(table, { name: 'Lending shelf' }).id;
  w.attachToField(id, 'Introduction', { name: 'page.html', mime: 'text/html', bytes: Buffer.from('<p>Page text</p>') });
});

if (s) test('Duplicate in the record menu makes a copy that shows the same page', async () => {
  const page = await s.browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`${s.base}/e/${id}`);
    await page.locator('.attachment-intro iframe').waitFor();
    await page.locator('#main .view-header [aria-haspopup="menu"]').last().click();
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    await page.getByRole('button', { name: 'Open' }).click();
    assert.equal(await eventually(async () => page.url().includes(id), false), false);
    const text = () => page.locator('.attachment-intro iframe').contentFrame().locator('p').innerText().catch(() => '');
    assert.equal(await eventually(text, 'Page text'), 'Page text');
    assert.equal(s.weave.query(table, {}).total, 2);
  } finally { await page.close(); }
});
