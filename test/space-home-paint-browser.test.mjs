import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launch } from './lib/browser.mjs';

const svg = readFileSync(new URL('../brand/kit/svg/poster-contour-banner.svg', import.meta.url));
const DELAY = 400;
let ids;
const s = await launch('space home paint', (w) => {
  w.markOnboarded();
  const space = w.createSpace({ name: 'Agent' });
  w.createTable({ space: space.id, name: 'Routine' });
  w.addField('System/Spaces', { name: 'Header', type: 'attachments', config: { multiple: false, preview: 'cover' } });
  const row = w.query('System/Spaces', {}).items.find((r) => r.sysId === space.id);
  w.attachToField(row.id, 'Header', { name: 'banner.svg', mime: 'image/svg+xml', bytes: svg });
  ids = { space: space.id };
});

if (s) {
  const { base, browser } = s;
  const slowApi = async (page) => {
    const log = [];
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      log.push({ path, at: 'start' });
      await new Promise((done) => setTimeout(done, DELAY));
      log.push({ path, at: 'end' });
      await route.continue();
    });
    return log;
  };
  const step = (log, at, match) => log.findIndex((e) => e.at === at && match(e.path));

  for (const [from, cold] of [['#/', false], ['#/settings', true]]) {
    test(`a nav-space click paints the space home in one slow round trip, not one per read, with space-home-view.js ${cold ? 'cold' : 'warm'} (Issue #1414)`, async () => {
      const page = await browser.newPage({ viewport: { width: 1470, height: 793 } });
      try {
        await page.goto(`${base}/${from}`, { waitUntil: 'networkidle' });
        assert.equal(await page.evaluate(() => typeof mountSpaceHome), cold ? 'undefined' : 'function');
        await page.$$eval('.space-home', (els) => els.forEach((n) => n.setAttribute('data-old', '')));
        const log = await slowApi(page);
        await page.locator(`#nav .nav-group[data-space="${ids.space}"] .nav-space-row`).hover();
        await page.locator(`#nav .nav-group[data-space="${ids.space}"] .nav-space-menu .dots-btn`).click();
        await page.locator('.wv-menu [role="menuitem"]', { hasText: 'Open space page' }).click();
        await page.waitForSelector('.space-home:not([data-old])');
        const seen = log.map((e) => `${e.at} ${e.path}`).join(', ');
        const home = (p) => p.endsWith(`/spaces/${ids.space}/home`);
        const cover = (p) => /\/tables\/[^/]+\/query$/.test(p);
        const starts = [step(log, 'start', home), step(log, 'start', cover)];
        const ends = [step(log, 'end', home), step(log, 'end', cover)];
        assert.ok(starts[0] >= 0, `the home read went out: ${seen}`);
        assert.ok(starts[1] >= 0, `the cover read went out: ${seen}`);
        assert.ok(ends.every((i) => i >= 0), `both reads answered before the home painted: ${seen}`);
        assert.ok(Math.max(...starts) < Math.min(...ends), `the cover and home reads run side by side, each sent before either answers: ${seen}`);
        await page.locator('.registry-cover').waitFor();
        assert.ok(await page.evaluate(() => {
          const cover = document.querySelector('main .registry-cover');
          const home = document.querySelector('main .space-home');
          return !!(cover.compareDocumentPosition(home) & Node.DOCUMENT_POSITION_FOLLOWING);
        }), 'the cover still sits above the home');
      } finally { await page.close(); }
    });
  }
}
