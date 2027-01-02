import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { launch } from './lib/browser.mjs';
import { paddedPdf, sha256 } from './lib/synthetic-files.mjs';
import { OURS, THEIRS } from './lib/picture-world.mjs';

const KB = 1000;
const MB = 1000 * KB;
const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 900 } };
const seed = (w) => {
  w.createSpace({ name: 'Ledger' });
  w.createTable({ space: 'Ledger', name: 'Purchase' });
  w.addField('Purchase', { name: 'Notes', type: 'document' });
  return w.createEntity('Purchase', { Name: 'Private dinner' });
};
const other = new Weave();
const copy = new Weave();
const rows = {};
const s = await launch('upload page', (w) => {
  rows[''] = [w, seed(w)];
  rows['/w/other'] = [other, seed(other)];
  return { workspaces: { other, copy } };
});

const ask = async (prefix, args) => {
  const res = await fetch(`${s.base}${prefix}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_attach_file', arguments: { entity: rows[prefix][1].id, ...args } } }) });
  const { result } = await res.json();
  assert.ok(!result.isError, result.content[0].text);
  return JSON.parse(result.content[0].text.replace(/^<weave_data [^>\n]*>\n|\n<\/weave_data>$/g, ''));
};
const jpeg = async (page, atLeast) => Buffer.from(await page.evaluate(async (want) => {
  for (let side = Math.ceil(Math.sqrt(want)); ; side = Math.ceil(side * 1.2)) {
    const canvas = Object.assign(document.createElement('canvas'), { width: side, height: side });
    const ctx = canvas.getContext('2d');
    const pixels = ctx.createImageData(side, side);
    for (let i = 0; i < pixels.data.length; i += 65536) crypto.getRandomValues(pixels.data.subarray(i, i + 65536));
    for (let i = 3; i < pixels.data.length; i += 4) pixels.data[i] = 255;
    ctx.putImageData(pixels, 0, 0);
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
    if (blob.size < want) continue;
    const reader = new FileReader();
    return new Promise((done) => { reader.onload = () => done(reader.result.split(',')[1]); reader.readAsDataURL(blob); });
  }
}, atLeast), 'base64');
const choose = (page, name, mimeType, buffer) => page.locator('#file').setInputFiles({ name, mimeType, buffer });
const says = (page, text) => page.locator('#msg', { hasText: text }).waitFor({ timeout: 20000 });

if (s) {
  for (const prefix of ['', '/w/other']) {
    for (const [label, bytes] of [['300 KB', 300 * KB], ['5 MB', 5 * MB]]) {
      test(`a ${label} photo sent from a phone draws in the document at ${prefix || 'the root'} on a phone and a desktop (Issue #2224)`, async () => {
        const [w, row] = rows[prefix];
        const link = await ask(prefix, { name: 'receipt.jpg', mime: 'image/jpeg', document: 'Notes' });
        const page = await s.browser.newPage({ viewport: SIZES.phone });
        const faults = [];
        page.on('pageerror', (e) => faults.push(e.message));
        page.on('console', (m) => { if (m.type() === 'error') faults.push(m.text()); });
        try {
          await page.goto(link.uploadPage);
          await page.locator('#choose').waitFor();
          const photo = await jpeg(page, bytes);
          await choose(page, 'IMG_0042.jpg', 'image/jpeg', photo);
          await page.locator('#image').waitFor();
          await page.locator('#send').click();
          await page.locator('h1', { hasText: 'File saved' }).waitFor({ timeout: 30000 });
          assert.deepEqual(faults, []);
          const file = w.getEntity(row.id).files.at(-1);
          assert.equal(sha256(w.readFile(file.id).bytes), sha256(photo));
          for (const viewport of Object.values(SIZES)) {
            await page.setViewportSize(viewport);
            await page.goto(`${s.base}${prefix}/e/${row.id}`);
            const picture = page.locator(`.vditor-ir img[src$="${file.id}"]`);
            await picture.waitFor({ timeout: 20000 });
            await picture.scrollIntoViewIfNeeded();
            await page.waitForFunction((id) => document.querySelector(`.vditor-ir img[src$="${id}"]`)?.naturalWidth > 0, file.id);
            const box = await picture.boundingBox();
            assert.ok(box.width > 40 && box.width <= viewport.width, `${box.width} px wide on ${viewport.width}`);
          }
        } finally { await page.close(); }
      });
    }
  }

  test('a dropped connection keeps the link and the file, and the second try saves it once', async () => {
    const [w, row] = rows[''];
    const before = w.getEntity(row.id).files.length;
    const link = await ask('', { name: 'contract.pdf', mime: 'application/pdf' });
    const page = await s.browser.newPage({ viewport: SIZES.phone });
    try {
      await page.goto(link.uploadPage);
      await page.locator('#choose').waitFor();
      await choose(page, 'big.pdf', 'application/pdf', Buffer.alloc(10 * 1024 * 1024 + 1, 1));
      await says(page, 'up to 10 MB, so nothing was sent');
      const pdf = paddedPdf(2 * MB);
      await choose(page, 'scan.pdf', 'application/pdf', pdf);
      await page.route('**/api/uploads', (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
      await page.locator('#send').click();
      await says(page, 'will not be saved twice');
      await page.unroute('**/api/uploads');
      await page.locator('#send').click();
      await page.locator('h1', { hasText: 'File saved' }).waitFor({ timeout: 20000 });
      const files = w.getEntity(row.id).files;
      assert.equal(files.length, before + 1);
      assert.equal(files.at(-1).name, 'contract.pdf');
      assert.equal(sha256(w.readFile(files.at(-1).id).bytes), sha256(pdf));
      await page.reload();
      await page.locator('h1', { hasText: 'already used' }).waitFor();
      await page.goto('about:blank');
      await page.goto(`${s.base}/upload#wvu_nothing`);
      await page.locator('h1', { hasText: 'no longer works' }).waitFor();
    } finally { await page.close(); }
  });

  test('an answer lost after the server stored the file reads as saved, not as a failure', async () => {
    const [w, row] = rows[''];
    const before = w.getEntity(row.id).files.length;
    const link = await ask('', { name: 'note.pdf', mime: 'application/pdf' });
    const page = await s.browser.newPage({ viewport: SIZES.desktop });
    try {
      await page.goto(link.uploadPage);
      await page.locator('#choose').waitFor();
      await choose(page, 'note.pdf', 'application/pdf', paddedPdf(20 * KB));
      await page.route('**/api/uploads', async (route) => {
        if (route.request().method() !== 'PUT') return route.continue();
        await route.fetch();
        return route.abort();
      });
      await page.locator('#send').click();
      await page.locator('h1', { hasText: 'File saved' }).waitFor({ timeout: 20000 });
      assert.equal(w.getEntity(row.id).files.length, before + 1);
    } finally { await page.close(); }
  });

  test('an answer lost with the network still down is called unknown, and resolves itself to saved', async () => {
    const [w, row] = rows[''];
    const before = w.getEntity(row.id).files.length;
    const link = await ask('', { name: 'note.pdf', mime: 'application/pdf' });
    const page = await s.browser.newPage({ viewport: SIZES.phone });
    try {
      await page.goto(link.uploadPage);
      await page.locator('#choose').waitFor();
      await choose(page, 'note.pdf', 'application/pdf', paddedPdf(20 * KB));
      await page.route('**/api/uploads', async (route) => {
        if (route.request().method() === 'PUT') await route.fetch();
        return route.abort();
      });
      await page.locator('#send').click();
      await says(page, 'may already be saved');
      assert.equal(w.getEntity(row.id).files.length, before + 1);
      assert.doesNotMatch(await page.locator('main').innerText(), /not saved/);
      assert.equal(await page.locator('#send').isVisible(), false);
      await page.unroute('**/api/uploads');
      await page.locator('h1', { hasText: 'File saved' }).waitFor({ timeout: 20000 });
      assert.equal(w.getEntity(row.id).files.length, before + 1);
    } finally { await page.close(); }
  });

  test('a repeat of a send the server already stored reads as saved', async () => {
    const [w, row] = rows[''];
    const before = w.getEntity(row.id).files.length;
    const link = await ask('', { name: 'note.pdf', mime: 'application/pdf' });
    const page = await s.browser.newPage({ viewport: SIZES.phone });
    try {
      await page.goto(link.uploadPage);
      await page.locator('#choose').waitFor();
      await choose(page, 'note.pdf', 'application/pdf', paddedPdf(20 * KB));
      const expiresAt = new Date(Date.now() + 60000).toISOString();
      await page.route('**/api/uploads', async (route) => {
        if (route.request().method() === 'GET') return route.fulfill({ json: { state: 'ready', name: 'note.pdf', picture: false, maxBytes: 1e7, expiresAt } });
        await route.fetch();
        return route.abort();
      });
      await page.locator('#send').click();
      await says(page, 'will not be saved twice');
      await page.unroute('**/api/uploads');
      await page.locator('#send').click();
      await page.locator('h1', { hasText: 'File saved' }).waitFor({ timeout: 20000 });
      assert.equal(w.getEntity(row.id).files.length, before + 1);
    } finally { await page.close(); }
  });

  test('a link that dies before the answer comes back never claims the file was lost', async () => {
    const link = await ask('', { name: 'note.pdf', mime: 'application/pdf' });
    const page = await s.browser.newPage({ viewport: SIZES.phone });
    try {
      await page.goto(link.uploadPage);
      await page.locator('#choose').waitFor();
      await choose(page, 'note.pdf', 'application/pdf', paddedPdf(20 * KB));
      await page.route('**/api/uploads', (route) => (route.request().method() === 'PUT' ? route.abort() : route.fulfill({ status: 401, json: { error: 'gone', code: 'unauthorized' } })));
      await page.locator('#send').click();
      await page.locator('h1', { hasText: 'cannot tell' }).waitFor({ timeout: 20000 });
    } finally { await page.close(); }
  });

  test('a second tab whose file never landed hears the link was used, not that its file was saved', async () => {
    const link = await ask('', { name: 'note.pdf', mime: 'application/pdf' });
    const tabs = await Promise.all([1, 2].map(() => s.browser.newPage({ viewport: SIZES.phone })));
    try {
      for (const [n, tab] of tabs.entries()) {
        await tab.goto(link.uploadPage);
        await tab.locator('#choose').waitFor();
        await choose(tab, `tab-${n}.pdf`, 'application/pdf', paddedPdf(20 * KB));
      }
      await tabs[0].locator('#send').click();
      await tabs[0].locator('h1', { hasText: 'File saved' }).waitFor({ timeout: 20000 });
      await tabs[1].route('**/api/uploads', (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
      await tabs[1].locator('#send').click();
      await tabs[1].locator('h1', { hasText: 'already used' }).waitFor({ timeout: 20000 });
    } finally { await Promise.all(tabs.map((t) => t.close())); }
  });

  test('a placed picture draws in a copy, after a rename, and on a share page for a signed-out visitor (Issue #2225)', async () => {
    const row = other.createEntity('Purchase', { Name: 'Lunch' });
    rows['/w/other'] = [other, row];
    const { id } = await ask('/w/other', { name: 'lunch.png', mime: 'image/png', document: 'Notes', contentBase64: OURS.toString('base64') });
    const state = other.exportJSON();
    state.fileBlobs[id] = THEIRS.toString('base64');
    const landed = await fetch(`${s.base}/w/copy/api/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
    assert.equal(landed.status, 200);
    const renamed = await fetch(`${s.base}/w/other/api/workspace`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'moved' }) });
    assert.equal(renamed.status, 200);
    const { url } = await renamed.json();
    const draws = async (path, side) => {
      for (const viewport of Object.values(SIZES)) {
        const context = await s.browser.newContext({ viewport });
        try {
          const page = await context.newPage();
          await page.goto(s.base + path);
          await page.waitForFunction((file) => [...document.querySelectorAll('img')].some((i) => i.src.includes(file) && i.naturalWidth), id, { timeout: 20000 });
          assert.equal(await page.locator(`img[src*="${id}"]`).first().evaluate((i) => i.naturalWidth), side, `${path} at ${viewport.width}`);
        } finally { await context.close(); }
      }
    };
    await draws(`${url}e/${row.id}`, 40);
    await draws(`/w/copy/e/${row.id}`, 60);
    other.createAccount({ name: 'owner', role: 'architect' });
    other.setRequireAuth(true);
    assert.equal((await fetch(`${s.base}${url}api/files/${id}`)).status, 401);
    await draws(`${url}s/${other.mintShare({ scope: { kind: 'entity', id: row.id }, mode: 'read' }).token}`, 40);
  });
}
