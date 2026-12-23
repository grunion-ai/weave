import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from './lib/browser.mjs';
import { NEXT, fakeGitHub, releaseTarball } from './lib/releases.mjs';
import { tempDir } from './lib/temp.mjs';
import { Weave } from '../src/engine.js';
import { startSupervisor } from '../src/supervisor.js';

const browser = chromium ? await chromium.launch() : null;
if (!browser) test('a real install from the page', { skip: 'no browser here' }, () => {});
else {
  test.after(() => browser.close());

  test('two pages press Update on a real self-updating server: it installs once, both come back on the new version with every change kept (Feature #408)', { timeout: 240_000 }, async () => {
    const dataPath = join(tempDir('weave-install-'), 'weave.db');
    const w = new Weave({ path: dataPath });
    w.createSpace({ name: 'Work' });
    const tasks = w.createTable({ space: 'Work', name: 'Tasks' });
    const ids = ['one', 'two'].map((Name) => w.createEntity(tasks.id, { Name }).id);
    w.store.close();
    const gh = fakeGitHub({ tarball: () => releaseTarball(NEXT) });
    const env = { ...process.env, WEAVE_UPDATE_CHECK: 'off', WEAVE_KEYSTORE: join(tempDir('weave-install-keys-'), 'keystore.json') };
    const sup = await startSupervisor({ port: 0, host: '127.0.0.1', dataPath, env, fetch: gh.fetch, interval: 0, watchMs: 0, log: { log() {}, warn() {}, error() {} } });
    const base = `http://127.0.0.1:${sup.port}`;
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await context.route('**/api/health', async (route) => {
        const res = await route.fetch();
        const { updates, ...h } = await res.json();
        await route.fulfill({ response: res, json: { ...h, latestRelease: NEXT, releaseBehind: h.version !== NEXT } });
      });
      const button = '#sidebar .nav-identity .update-btn';
      const reads = (page, want) => page.waitForFunction(([q, t]) => (document.querySelector(q)?.textContent ?? null) === t, [button, want], { timeout: 120_000 });
      const pages = [];
      for (const id of ids) {
        const page = await context.newPage();
        await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'load' });
        await reads(page, 'Update');
        await page.click(`tr[data-eid="${id}"] td.name-cell .text-dressed`);
        await page.locator(`tr[data-eid="${id}"] td.name-cell .inline-edit`).fill(`kept ${id}`);
        pages.push(page);
      }
      await Promise.all(pages.map((page) => page.locator(button).click()));
      await Promise.all(pages.map((page) => page.waitForFunction((v) => typeof state !== 'undefined' && state.health?.version === v, NEXT, { timeout: 120_000 })));
      const names = await pages[0].evaluate((list) => Promise.all(list.map((id) => api('GET', `/entities/${id}`).then((e) => e.name))), ids);
      assert.deepEqual(names, ids.map((id) => `kept ${id}`));
      assert.equal(gh.calls.filter((u) => u.includes('/tar.gz/')).length, 1, 'one download for two presses');
      await context.close();
    } finally {
      await sup.close();
    }
  });
}
