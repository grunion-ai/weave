import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { launch } from './lib/browser.mjs';
import { withServer } from './lib/fixtures.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const seed = (w, guarded = false) => {
  w.createSpace({ name: 'Ledger' });
  w.createTable({ space: 'Ledger', name: 'Purchase' });
  w.addField('Purchase', { name: 'Notes', type: 'document' });
  const row = w.createEntity('Purchase', { Name: 'Dinner' });
  const file = w.attachFile(row.id, { name: 'a.png', mime: 'image/png', bytes: PNG });
  w.setDoc(row.id, `![receipt](/api/files/${file.id})`, 'Notes');
  if (!guarded) return { row, file };
  const token = w.createAccount({ name: 'owner', role: 'architect' }).token;
  w.setRequireAuth(true);
  return { row, file, token };
};

test('a short file address asked for by a page under /w/<name> answers from that workspace, with its own sign-in (Issue #2225)', async () => {
  const main = new Weave();
  const own = seed(main);
  const open = new Weave();
  const there = seed(open);
  const locked = new Weave();
  const kept = seed(locked, true);
  await withServer(main, { workspaces: { open, locked } }, async ({ base }) => {
    const get = (file, { from, token } = {}) => fetch(`${base}/api/files/${file.id}`, { headers: { ...(from ? { Referer: from } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
    const page = (name) => `${base}/w/${name}/e/x`;
    const good = await get(there.file, { from: page('open') });
    assert.equal(good.status, 200);
    assert.deepEqual(Buffer.from(await good.arrayBuffer()), PNG);
    assert.equal((await get(there.file)).status, 404, 'no page named, no guess');
    assert.equal((await get(there.file, { from: 'http://elsewhere.example/w/open/e/x' })).status, 404, 'a page on another host picks nothing');
    assert.equal((await get(there.file, { from: page('missing') })).status, 404);
    assert.equal((await get(own.file, { from: page('open') })).status, 200, 'a file of the default workspace keeps its answer');
    assert.equal((await get(kept.file, { from: page('locked') })).status, 401, 'the workspace that holds the file keeps its wall');
    assert.equal((await get(kept.file, { from: page('locked'), token: kept.token })).status, 200);
    assert.equal((await get(kept.file, { from: page('open') })).status, 404);
  });
});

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
