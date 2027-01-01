import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { launch } from './lib/browser.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const seed = (w) => {
  w.createSpace({ name: 'Ledger' });
  w.createTable({ space: 'Ledger', name: 'Purchase' });
  w.addField('Purchase', { name: 'Notes', type: 'document' });
  const row = w.createEntity('Purchase', { Name: 'Dinner' });
  const file = w.attachFile(row.id, { name: 'a.png', mime: 'image/png', bytes: PNG });
  w.setDoc(row.id, `![receipt](/api/files/${file.id})`, 'Notes');
  return { row, file };
};

const other = new Weave();
const there = seed(other);
const s = await launch('picture pointer', () => ({ workspaces: { other } }));
if (s) {
  test('a picture written with the short address draws under /w/<name> on a phone and a desktop (Issue #2225)', async () => {
    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
      const page = await s.browser.newPage({ viewport });
      try {
        await page.goto(`${s.base}/w/other/e/${there.row.id}`);
        const picture = page.locator(`.vditor-ir img[src$="${there.file.id}"]`);
        await picture.waitFor({ timeout: 20000 });
        const drawn = await picture.evaluate((img) => img.decode().then(() => img.naturalWidth, () => 0));
        assert.equal(drawn, 1, `${viewport.width} px`);
      } finally { await page.close(); }
    }
  });
}
