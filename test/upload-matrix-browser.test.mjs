import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { matrixWorld, matrixCases, file, KB, MB, LIMIT, MSG, TILE, RETRY, CHOOSE, ERROR_ID } from './lib/upload-matrix.mjs';

const LONG = `${'board-pack-'.repeat(18)}final.pdf`;
const UNICODE = 'Résumé 日本語 📄 v2.pdf';
const SPACED = 'quarterly  report   final copy.pdf';
const red = (text, action) => ({ kind: 'err', text, action });
const amber = (text, action = null) => ({ kind: 'warn', text, action });

const SCENARIOS = [
  { id: 'picker-10k', entry: 'picker', files: [file('notes.txt', 10 * KB, 'text/plain')],
    expect: () => ({ landed: ['notes.txt'], failed: [], toast: null }) },
  { id: 'picker-empty', entry: 'picker', files: [file('empty.txt', 0, 'text/plain')],
    expect: (n) => ({ landed: ['empty.txt'], failed: [], toast: amber(MSG.empty(n['empty.txt'])) }) },
  { id: 'drop-1m', entry: 'drop', files: [file('contract.pdf', MB)],
    expect: () => ({ landed: ['contract.pdf'], failed: [], toast: null }) },
  { id: 'doc-10k', entry: 'doc', files: [file('read.txt', 10 * KB, 'text/plain')],
    expect: () => ({ landed: ['read.txt'], failed: [], toast: null }) },
  { id: 'picker-over-by-one', entry: 'picker', files: [file('report.pdf', LIMIT + 1)],
    expect: (n) => ({ landed: [], failed: [{ name: 'report.pdf', tile: TILE.over, retry: false }], toast: red(MSG.over(n['report.pdf'], '10.1 MB'), CHOOSE) }) },
  { id: 'drop-25m', entry: 'drop', files: [file('export.zip', 25 * MB, 'application/zip')],
    expect: (n) => ({ landed: [], failed: [{ name: 'export.zip', tile: TILE.over, retry: false }], toast: red(MSG.over(n['export.zip'], '25 MB'), CHOOSE) }) },
  { id: 'doc-25m', entry: 'doc', files: [file('scan.pdf', 25 * MB)],
    expect: (n) => ({ landed: [], failed: [{ name: 'scan.pdf', tile: TILE.over, retry: false }], toast: red(MSG.over(n['scan.pdf'], '25 MB'), CHOOSE) }) },
  { id: 'picker-413', entry: 'picker', files: [file('big.pdf', 2 * MB)], faults: { 'big.pdf': '413' },
    expect: (n) => ({ landed: [], failed: [{ name: 'big.pdf', tile: TILE.over, retry: false }], toast: red(MSG.over(n['big.pdf'], '2 MB'), CHOOSE) }) },
  { id: 'picker-500-retry', entry: 'picker', files: [file('five-hundred.pdf', 10 * KB)], faults: { 'five-hundred.pdf': '500' }, retry: true,
    expect: (n) => ({ landed: [], failed: [{ name: 'five-hundred.pdf', tile: TILE.server, retry: true, mono: ERROR_ID }], toast: red(MSG.server(n['five-hundred.pdf']), RETRY), mono: ERROR_ID, waiting: false, tries: { 'five-hundred.pdf': 1 } }) },
  { id: 'picker-500-html-retry', entry: 'picker', files: [file('edge.pdf', 10 * KB)], faults: { 'edge.pdf': '500html' }, retry: true,
    expect: (n) => ({ landed: [], failed: [{ name: 'edge.pdf', tile: TILE.serverNoId, retry: true }], toast: red(MSG.serverNoId(n['edge.pdf']), RETRY), waiting: false, tries: { 'edge.pdf': 1 } }) },
  { id: 'picker-batch-500-html', entry: 'picker', files: [file('first.pdf', 10 * KB), file('second.pdf', 10 * KB)], faults: { 'second.pdf': '500html' },
    expect: () => ({ landed: ['first.pdf'], failed: [{ name: 'second.pdf', tile: TILE.serverNoId, retry: true }], toast: amber(MSG.oneFailed(1, 2, 'second.pdf', 'server error'), RETRY) }) },
  { id: 'drop-502-html', entry: 'drop', files: [file('gateway.pdf', MB)], faults: { 'gateway.pdf': '502html' },
    expect: (n) => ({ landed: [], failed: [{ name: 'gateway.pdf', tile: TILE.restarting, retry: true }], toast: red(MSG.restarting(n['gateway.pdf']), RETRY), waiting: true, tries: { 'gateway.pdf': 4 } }) },
  { id: 'picker-502-then-lands', entry: 'picker', files: [file('restart.pdf', 10 * KB)], faults: { 'restart.pdf': '502twice' },
    expect: () => ({ landed: ['restart.pdf'], failed: [], toast: null, waiting: true, tries: { 'restart.pdf': 3 } }) },
  { id: 'picker-503-every-try', entry: 'picker', files: [file('down.pdf', 10 * KB)], faults: { 'down.pdf': '503' }, retry: true,
    expect: (n) => ({ landed: [], failed: [{ name: 'down.pdf', tile: TILE.restarting, retry: true }], toast: red(MSG.restarting(n['down.pdf']), RETRY), waiting: true, tries: { 'down.pdf': 4 } }) },
  { id: 'picker-507-storage-full', entry: 'picker', files: [file('full.pdf', 10 * KB)], faults: { 'full.pdf': '507' },
    expect: (n) => ({ landed: [], failed: [{ name: 'full.pdf', tile: TILE.storage, retry: false }], toast: red(MSG.storage(n['full.pdf']), null), waiting: false, tries: { 'full.pdf': 1 } }) },
  { id: 'doc-504', entry: 'doc', files: [file('slow.pdf', 10 * KB)], faults: { 'slow.pdf': '504' },
    expect: (n) => ({ landed: [], failed: [{ name: 'slow.pdf', tile: TILE.timeout, retry: true }], toast: red(MSG.timeout(n['slow.pdf']), RETRY), waiting: false, tries: { 'slow.pdf': 1 } }) },
  { id: 'picker-504-stored', entry: 'picker', files: [file('stored.pdf', 10 * KB)], faults: { 'stored.pdf': '504stored' },
    expect: () => ({ landed: ['stored.pdf'], failed: [], toast: null }) },
  { id: 'picker-500-html-stored', entry: 'picker', files: [file('edge-stored.pdf', 10 * KB)], faults: { 'edge-stored.pdf': '500htmlStored' },
    expect: () => ({ landed: ['edge-stored.pdf'], failed: [], toast: null, tries: { 'edge-stored.pdf': 1 } }) },
  { id: 'doc-500-html-stored', entry: 'doc', files: [file('edge-doc.pdf', 10 * KB)], faults: { 'edge-doc.pdf': '500htmlStored' },
    expect: () => ({ landed: ['edge-doc.pdf'], failed: [], toast: null, tries: { 'edge-doc.pdf': 1 } }) },
  { id: 'picker-500-id-stored', entry: 'picker', files: [file('bug-stored.pdf', 10 * KB)], faults: { 'bug-stored.pdf': '500stored' },
    expect: () => ({ landed: ['bug-stored.pdf'], failed: [], toast: null, tries: { 'bug-stored.pdf': 1 } }) },
  { id: 'drop-502-stored', entry: 'drop', files: [file('gateway-stored.pdf', 10 * KB)], faults: { 'gateway-stored.pdf': '502stored' },
    expect: () => ({ landed: ['gateway-stored.pdf'], failed: [], toast: null, waiting: true, tries: { 'gateway-stored.pdf': 1 } }) },
  { id: 'picker-offline-retry', entry: 'picker', files: [file('offline.pdf', 10 * KB)], faults: { 'offline.pdf': 'offline' }, retry: true,
    expect: (n) => ({ landed: [], failed: [{ name: 'offline.pdf', tile: TILE.offline, retry: true }], toast: red(MSG.offline(n['offline.pdf']), RETRY) }) },
  { id: 'picker-reset-stored', entry: 'picker', files: [file('reset-stored.pdf', 10 * KB)], faults: { 'reset-stored.pdf': 'resetStored' },
    expect: () => ({ landed: ['reset-stored.pdf'], failed: [], toast: null, tries: { 'reset-stored.pdf': 1 } }) },
  { id: 'picker-resent-stored', entry: 'picker', files: [file('resent.pdf', 10 * KB)], faults: { 'resent.pdf': 'resentStored' },
    expect: () => ({ landed: ['resent.pdf'], failed: [], toast: null, tries: { 'resent.pdf': 1 } }) },
  { id: 'doc-reset-stored', entry: 'doc', files: [file('reset-doc.pdf', 10 * KB)], faults: { 'reset-doc.pdf': 'resetStored' },
    expect: () => ({ landed: ['reset-doc.pdf'], failed: [], toast: null, tries: { 'reset-doc.pdf': 1 } }) },
  { id: 'picker-batch-middle-fails', entry: 'picker', files: [file('a.pdf', 10 * KB), file('b.pdf', 10 * KB), file('c.pdf', 10 * KB)], faults: { 'b.pdf': '500' },
    expect: () => ({ landed: ['a.pdf', 'c.pdf'], failed: [{ name: 'b.pdf', tile: TILE.server, retry: true, mono: ERROR_ID }], toast: amber(MSG.oneFailed(2, 3, 'b.pdf', `error ${ERROR_ID}`), RETRY), mono: ERROR_ID }) },
  { id: 'drop-batch-middle-fails', entry: 'drop', files: [file('one.pdf', 100 * KB), file('two.pdf', 100 * KB), file('three.pdf', 100 * KB)], faults: { 'two.pdf': '502html' },
    expect: () => ({ landed: ['one.pdf', 'three.pdf'], failed: [{ name: 'two.pdf', tile: TILE.restarting, retry: true }], toast: amber(MSG.restartingInBatch(2, 3, 'two.pdf'), RETRY), waiting: true, tries: { 'two.pdf': 4 } }) },
  { id: 'drop-mixed-batch', entry: 'drop', files: [file('fine.pdf', 10 * KB), file('huge.zip', 11 * MB, 'application/zip'), file('broken.pdf', 10 * KB)], faults: { 'broken.pdf': '500' },
    expect: () => ({ landed: ['fine.pdf'], failed: [{ name: 'huge.zip', tile: TILE.over, retry: false }, { name: 'broken.pdf', tile: TILE.server, retry: true }], toast: amber(MSG.someFailed(1, 3, 2), RETRY) }) },
  { id: 'drop-two-over-limit', entry: 'drop', files: [file('small.pdf', 10 * KB), file('big-1.zip', 11 * MB, 'application/zip'), file('big-2.zip', 12 * MB, 'application/zip')],
    expect: () => ({ landed: ['small.pdf'], failed: [{ name: 'big-1.zip', tile: TILE.over, retry: false }, { name: 'big-2.zip', tile: TILE.over, retry: false }], toast: amber(MSG.skipped(1, 3, 2), CHOOSE) }) },
  { id: 'picker-batch-lands', entry: 'picker', files: [file('x.pdf', 10 * KB), file('y.pdf', 10 * KB), file('z.pdf', 10 * KB)],
    expect: () => ({ landed: ['x.pdf', 'y.pdf', 'z.pdf'], failed: [], toast: { kind: 'success', text: MSG.many(3), action: null } }) },
  { id: 'doc-batch-middle-fails', entry: 'doc', files: [file('p.txt', 10 * KB, 'text/plain'), file('q.txt', 10 * KB, 'text/plain'), file('r.txt', 10 * KB, 'text/plain')], faults: { 'q.txt': '500' },
    expect: () => ({ landed: ['p.txt', 'r.txt'], failed: [{ name: 'q.txt', tile: TILE.server, retry: true, mono: ERROR_ID }], toast: amber(MSG.oneFailed(2, 3, 'q.txt', `error ${ERROR_ID}`), RETRY), mono: ERROR_ID }) },
  { id: 'doc-413', entry: 'doc', files: [file('refused.pdf', MB)], faults: { 'refused.pdf': '413' },
    expect: (n) => ({ landed: [], failed: [{ name: 'refused.pdf', tile: TILE.over, retry: false }], toast: red(MSG.over(n['refused.pdf'], '1 MB'), CHOOSE) }) },
  { id: 'picker-long-name', entry: 'picker', files: [file(LONG, 10 * KB)],
    expect: () => ({ landed: [LONG], failed: [], toast: null }) },
  { id: 'picker-long-name-500', entry: 'picker', files: [file(LONG, 10 * KB)], faults: { [LONG]: '500' },
    expect: (n) => ({ landed: [], failed: [{ name: LONG, tile: TILE.server, retry: true }], toast: red(MSG.server(n[LONG]), RETRY) }) },
  { id: 'drop-unicode', entry: 'drop', files: [file(UNICODE, 10 * KB)],
    expect: () => ({ landed: [UNICODE], failed: [], toast: null }) },
  { id: 'doc-spaced-name', entry: 'doc', files: [file(SPACED, 10 * KB)],
    expect: () => ({ landed: [SPACED], failed: [], toast: null }) },
];

const world = matrixWorld(SCENARIOS);
const s = await launch('upload matrix (core)', world.seed, world.options);
for (const c of matrixCases(s, world, SCENARIOS)) test(...c);

const html = (status) => ({ status, contentType: 'text/html', body: `<html><body><h1>${status}</h1></body></html>` });
const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

if (s) test('a record save or read that meets a restart, a full disk or a bug says which (Issues #1413, #1416, #1417, #1418)', async () => {
  const context = await s.browser.newContext();
  const page = await context.newPage();
  try {
    const id = world.rows['picker-10k'].id;
    await page.goto(`${s.base}/#/entity/${id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.attach-box');
    const before = JSON.stringify(s.weave.getEntity(id).values);
    let next = null;
    await page.route(`**/api/entities/${id}`, (route) => (next ? route.fulfill(next) : route.continue()));
    const said = async (method, answer) => {
      next = answer;
      const message = await page.evaluate(([verb, row]) => { warmGets.clear(); return api(verb, `/entities/${row}`, verb === 'GET' ? undefined : { Name: 'renamed' }).then(() => 'saved', (e) => e.message); }, [method, id]);
      next = null;
      return message;
    };
    assert.equal(await said('PATCH', html(502)), 'The weave server is restarting, so nothing was saved. Try again in a minute.');
    assert.equal(await said('GET', html(503)), 'The weave server is restarting. Try again in a minute.');
    assert.equal(await said('PATCH', html(504)), 'The weave server took too long to answer. Refresh the page to see whether your change saved, and make it again if not.');
    assert.equal(await said('GET', html(504)), 'The weave server took too long to answer. Try again in a minute.');
    assert.equal(await said('GET', json(500, { error: 'Internal error (request 9f8e7d6c)', code: 'internal', id: '9f8e7d6c' })), 'The weave server hit a bug. Include error 9f8e7d6c when you report it to whoever runs your weave.');
    assert.equal(await said('GET', html(500)), 'The server returned an error. Try again in a minute.');
    assert.equal(await said('PATCH', html(500)), 'The server returned an error. Refresh the page to see whether your change saved, and make it again if not.');
    assert.equal(await said('PATCH', json(507, { error: 'The weave server is out of storage, so nothing was saved. Ask whoever runs your weave to add storage.', code: 'storage-full' })), 'The weave server is out of storage, so nothing was saved. Ask whoever runs your weave to add storage.');
    assert.equal(await said('PATCH', json(500, { error: 'Internal error (request 9f8e7d6c)', code: 'internal', id: '9f8e7d6c' })), 'The weave server hit a bug, so nothing was saved. Include error 9f8e7d6c when you report it to whoever runs your weave.');
    assert.equal(JSON.stringify(s.weave.getEntity(id).values), before, 'no failed save reached the row');
  } finally {
    await context.close().catch(() => {});
  }
});

if (s) test('an older file of the same name and size is never taken for a lost upload (Issue #2033)', async () => {
  const row = s.weave.createEntity(s.weave.getEntity(world.rows['doc-10k'].id).dbId, { name: 'twin' });
  s.weave.setDoc(row.id, 'upload target paragraph\n', 'Description');
  const older = s.weave.attachFile(row.id, { name: 'twin.txt', mime: 'text/plain', bytes: Buffer.alloc(KB) });
  const context = await s.browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto(`${s.base}/#/entity/${row.id}`, { waitUntil: 'networkidle' });
    const input = page.locator('.doc-editor .vditor-toolbar [data-type="upload"] input[type="file"]');
    await input.waitFor({ state: 'attached', timeout: 20_000 });
    let reads = 0;
    await page.route(`**/api/entities/${row.id}`, (route) => (route.request().method() === 'GET' && ++reads === 1 ? route.fulfill(html(500)) : route.continue()));
    await page.route('**/api/uploads', (route) => (route.request().method() === 'PUT' ? route.fulfill(html(500)) : route.continue()));
    await input.setInputFiles({ name: 'twin.txt', mimeType: 'text/plain', buffer: Buffer.alloc(KB) });
    await page.waitForFunction(() => document.querySelector('[data-upload-job].is-failed') || window.__weaveEditors.values().next().value.getValue().includes('/api/files/'), null, { timeout: 20_000 });
    assert.ok(reads >= 1, 'the read that lists the files already there was refused');
    assert.equal(await page.locator('.attach-item.is-failed .attach-fail-why').textContent(), TILE.serverNoId);
    const md = await page.evaluate(() => window.__weaveEditors.values().next().value.getValue());
    assert.ok(!md.includes(older.id), 'the document links the older file as if it were the new one');
  } finally {
    await context.close().catch(() => {});
  }
});

async function lostRow(name) {
  const row = s.weave.createEntity(s.weave.getEntity(world.rows['picker-10k'].id).dbId, { name });
  s.weave.setDoc(row.id, 'upload target paragraph\n', 'Description');
  const context = await s.browser.newContext();
  const page = await context.newPage();
  await page.goto(`${s.base}/#/entity/${row.id}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.attach-box');
  const net = { cut: true, reads: 0, sent: 0 };
  const lose = async (whenGone) => {
    await page.route(`**/api/entities/${row.id}`, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      net.reads += 1;
      return net.cut && net.sent ? whenGone(route) : route.continue();
    });
    await page.route('**/api/uploads', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      net.sent += 1;
      if (!net.cut) return route.continue();
      await route.fetch();
      if (net.offline) await context.setOffline(true);
      return route.abort('connectionreset');
    });
  };
  const pick = (...names) => page.setInputFiles('.attach-box input[type=file]', names.map((n) => ({ name: n, mimeType: 'text/plain', buffer: Buffer.alloc(KB) })));
  const settled = () => page.waitForFunction(() => !document.querySelector('[data-upload-key][aria-busy="true"]') && !document.querySelector('[data-upload-job]'), null, { timeout: 30_000 });
  const stored = () => s.weave.getEntity(row.id).files.map((f) => f.name);
  const failed = page.locator('.attach-item.is-failed');
  return { row, context, page, net, lose, pick, settled, stored, failed, retry: () => failed.first().getByRole('button', { name: 'Retry' }).click() };
}

const GONE = {
  'answers nothing': { gone: () => {}, offline: false, within: 8000 },
  'is off, and the browser says so': { gone: (route) => route.continue(), offline: true, within: 2000 },
};
for (const [how, { gone, offline, within }] of Object.entries(GONE)) {
  if (s) test(`a file stored before the network ${how} shows No connection soon, and Retry finds it (Issue #2035)`, async () => {
    const t = await lostRow(`gone ${how}`);
    try {
      t.net.offline = offline;
      await t.lose(gone);
      const at = Date.now();
      await t.pick('gone.txt');
      await t.failed.waitFor({ timeout: 20_000 });
      const took = Date.now() - at;
      assert.equal(await t.failed.locator('.attach-fail-why').textContent(), TILE.offline);
      assert.ok(took < within, `the tile took ${took} ms, over ${within} ms`);
      assert.deepEqual(t.stored(), ['gone.txt'], 'the server had stored it');
      if (offline) {
        await t.retry();
        await t.page.waitForFunction(() => !document.querySelector('[data-upload-key][aria-busy="true"]'));
        assert.equal(await t.failed.count(), 1, 'a Retry with no network fails again');
      }
      t.net.cut = false;
      await t.context.setOffline(false);
      await t.retry();
      await t.settled();
      assert.deepEqual(t.stored(), ['gone.txt'], 'one copy');
      assert.equal(t.net.sent, 1, 'the file was not sent again');
    } finally { await t.context.close().catch(() => {}); }
  });
}

if (s) test('Retry sends a file that was lost, though a twin of it landed in the same batch (Issue #2035)', async () => {
  const t = await lostRow('twins');
  try {
    let puts = 0;
    await t.page.route('**/api/uploads', (route) => (route.request().method() === 'PUT' && ++puts === 1 ? route.abort('connectionreset') : route.continue()));
    await t.pick('twin.txt', 'twin.txt');
    await t.failed.waitFor({ timeout: 20_000 });
    await t.page.waitForFunction(() => !document.querySelector('[data-upload-key][aria-busy="true"]'));
    assert.deepEqual(t.stored(), ['twin.txt']);
    await t.retry();
    await t.settled();
    assert.deepEqual(t.stored(), ['twin.txt', 'twin.txt'], 'the second twin is its own file');
    assert.equal(puts, 3);
  } finally { await t.context.close().catch(() => {}); }
});

const EDITOR_SURFACE = { vditor: '.doc-editor .vditor-toolbar [data-type="upload"] input[type="file"]', crepe: '.wv-crepe .ProseMirror', tiptap: '.wv-tiptap .ProseMirror' };
for (const kind of Object.keys(EDITOR_SURFACE)) {
  if (s) test(`a ${kind} document upload that finishes after the page moves to another record shows no failure and links the files (Issue #2104)`, async () => {
    const dbId = s.weave.getEntity(world.rows['doc-10k'].id).dbId;
    const row = s.weave.createEntity(dbId, { name: `left mid-upload ${kind}` });
    s.weave.setDoc(row.id, 'upload target paragraph\n', 'Description');
    const other = s.weave.createEntity(dbId, { name: `went here ${kind}` });
    const context = await s.browser.newContext();
    const page = await context.newPage();
    try {
      await page.addInitScript((k) => {
        localStorage.setItem('weave.editor', k);
        window.__toasts = [];
        new MutationObserver((list) => {
          for (const r of list) for (const n of r.addedNodes) {
            if (n instanceof Element && n.matches('.wv-toast')) window.__toasts.push({ cls: n.className, text: n.textContent });
          }
        }).observe(document.documentElement, { childList: true, subtree: true });
      }, kind);
      await page.goto(`${s.base}/#/entity/${row.id}`, { waitUntil: 'networkidle' });
      await page.locator(EDITOR_SURFACE[kind]).first().waitFor({ state: 'attached', timeout: 20_000 });
      let puts = 0;
      let open;
      const gate = new Promise((r) => { open = r; });
      await page.route('**/api/uploads', async (route) => {
        if (route.request().method() !== 'PUT') return route.continue();
        puts += 1;
        await gate;
        return route.continue();
      });
      const files = ['left-1.txt', 'left-2.txt'].map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(`${name}\n`) }));
      if (kind === 'vditor') await page.setInputFiles(EDITOR_SURFACE.vditor, files);
      else await page.evaluate(({ sel, list }) => {
        const data = new DataTransfer();
        for (const f of list) data.items.add(new File([f.text], f.name, { type: 'text/plain' }));
        document.querySelector(sel).dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
      }, { sel: EDITOR_SURFACE[kind], list: files.map((f) => ({ name: f.name, text: f.buffer.toString() })) });
      await page.waitForFunction(() => document.querySelector('[data-upload-job]'), null, { timeout: 10_000 });
      const until = async (ok, what) => { for (const end = Date.now() + 20_000; !ok(); await new Promise((r) => setTimeout(r, 100))) if (Date.now() > end) throw new Error(typeof what === 'function' ? what() : what); };
      await until(() => puts === 1, 'the first file never went out');
      await page.evaluate(() => { window.__first = [...window.__weaveEditors][0]; });
      await page.evaluate((id) => { location.hash = `#/entity/${id}`; }, other.id);
      await page.waitForFunction(() => !window.__weaveEditors.has(window.__first), null, { timeout: 10_000 });
      open();
      const linked = () => {
        const doc = s.weave.getDoc(row.id, 'Description');
        const stored = s.weave.getEntity(row.id).files;
        return stored.length === 2 && stored.every((f) => doc.includes(`/api/files/${f.id}`));
      };
      await until(linked, () => `the document never linked both files: ${JSON.stringify({ doc: s.weave.getDoc(row.id, 'Description'), stored: s.weave.getEntity(row.id).files.map((f) => f.name), puts })}`);
      await page.waitForTimeout(500);
      const toasts = await page.evaluate(() => window.__toasts);
      assert.deepEqual(toasts.filter((t) => /\b(err|warn)\b/.test(t.cls) || /not saved|Retry/.test(t.text)), [], 'no failure toast');
      assert.equal(puts, 2, 'each file went out once');
      assert.match(s.weave.getDoc(row.id, 'Description'), /^upload target paragraph/, 'the text already there stays');
    } finally {
      await context.close().catch(() => {});
    }
  });
}

if (s) test('a stored upload answered 502 whose first look-up is also refused ends with one file and one PUT (Issue #2106)', async () => {
  const t = await lostRow('refused look-up');
  try {
    let refused = 0;
    await t.page.route(`**/api/entities/${t.row.id}`, (route) => {
      if (route.request().method() !== 'GET' || !t.net.sent || refused) return route.continue();
      refused += 1;
      return route.fulfill(html(502));
    });
    await t.page.route('**/api/uploads', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      t.net.sent += 1;
      if (t.net.sent > 1) return route.continue();
      await route.fetch();
      return route.fulfill(html(502));
    });
    await t.pick('dup.txt');
    await t.settled();
    assert.equal(refused, 1, 'the first look-up was refused');
    assert.equal(t.net.sent, 1, 'the file went out once');
    assert.deepEqual(t.stored(), ['dup.txt']);
    assert.equal(await t.failed.count(), 0);
  } finally {
    await t.context.close().catch(() => {});
  }
});

const HUNG_ANSWER = {
  'answered 504': { status: 504, tile: TILE.timeout },
  'answered 502 while the server restarts': { status: 502, tile: TILE.restarting },
};
for (const [how, { status, tile }] of Object.entries(HUNG_ANSWER)) {
  if (s) test(`an upload ${how} whose record read hangs fails within the look-up bound, and the next file is sent (Issue #2105)`, async () => {
    const t = await lostRow(`hung read ${status}`);
    try {
      await t.page.evaluate(() => { globalThis.WEAVE_UPLOAD_RETRY_MS = [50]; });
      await t.page.route(`**/api/entities/${t.row.id}`, (route) => {
        if (route.request().method() !== 'GET' || t.net.sent !== 1) return route.continue();
        t.net.reads += 1;
      });
      await t.page.route('**/api/uploads', async (route) => {
        if (route.request().method() !== 'PUT') return route.continue();
        t.net.sent += 1;
        if (t.net.sent > 2 || (t.net.sent === 2 && status === 504)) return route.continue();
        return route.fulfill(html(status));
      });
      const startedMs = Date.now();
      await t.pick('hung-1.txt', 'hung-2.txt');
      await t.failed.waitFor({ timeout: 25_000 });
      const elapsedMs = Date.now() - startedMs;
      assert.ok(t.net.reads >= 1, 'a record read was left hanging');
      assert.equal(await t.failed.locator('.attach-fail-why').textContent(), tile);
      await t.page.waitForFunction(() => !document.querySelector('[data-upload-job]:not(.is-failed)'), null, { timeout: 20_000 });
      assert.ok(t.stored().includes('hung-2.txt'), `the second file was never stored: ${JSON.stringify({ stored: t.stored(), sent: t.net.sent, elapsedMs })}`);
      assert.equal(await t.failed.getByRole('button', { name: 'Retry' }).count(), 1, 'the failed tile offers Retry');
    } finally { await t.context.close().catch(() => {}); }
  });
}

if (s) test('an upload whose grant request hangs times out with Retry, and the next file is sent (Issue #2105)', async () => {
  const t = await lostRow('hung grant');
  try {
    await t.page.clock.install();
    let grants = 0;
    let firstGrant;
    const granted = new Promise((r) => { firstGrant = r; });
    await t.page.route('**/api/uploads', (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      grants += 1;
      if (grants > 1) return route.continue();
      firstGrant();
    });
    await t.pick('grant-1.txt', 'grant-2.txt');
    await granted;
    for (let k = 0; k < 6 && !(await t.failed.count()); k++) {
      await t.page.clock.fastForward('01:00');
      await t.page.waitForTimeout(200);
    }
    await t.failed.waitFor({ timeout: 5000 });
    assert.equal(await t.failed.locator('.attach-fail-why').textContent(), TILE.timeout);
    await t.page.waitForFunction(() => !document.querySelector('[data-upload-job]:not(.is-failed)'), null, { timeout: 20_000 });
    assert.deepEqual(t.stored(), ['grant-2.txt'], 'the second file was sent');
    assert.equal(await t.failed.getByRole('button', { name: 'Retry' }).count(), 1, 'the failed tile offers Retry');
  } finally { await t.context.close().catch(() => {}); }
});
