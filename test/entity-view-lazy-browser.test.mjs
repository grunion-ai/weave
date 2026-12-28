import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { HTML, ROUTED, fnBody, read } from './lib/source.mjs';

const FILE = '/entity-view.js';
const IS_FILE = /\/entity-view\.js(\?|$)/;
let notes, row;
const s = await launch('entity view lazy', (weave) => {
  weave.createSpace({ name: 'Scratch' });
  notes = weave.createTable({ space: 'Scratch', name: 'Note' });
  row = weave.createEntity(notes, { name: 'Plan' });
});

test('the record page lives in entity-view.js, and app.js keeps only its loader (Issue #1683)', () => {
  const app = read('public/app.js');
  const view = read(`public${FILE}`);
  for (const fn of ['renderEntityView', 'foldCaret', 'docSectionCollapse']) {
    assert.match(view, new RegExp(`function ${fn}\\(`), `${fn} is in entity-view.js`);
    assert.doesNotMatch(app, new RegExp(`function ${fn}\\(`), `app.js no longer carries ${fn}`);
  }
  assert.doesNotMatch(fnBody('renderEntityView', view), /disclosure\(/, 'every fold on the record page goes through foldCaret');
  assert.match(app, /lazyScript\('\/entity-view\.js'\)/, 'app.js fetches the record page on first open');
  assert.match(HTML, /<template id="lazy-assets">[^]*?<script src="\/entity-view\.js"><\/script>[^]*?<\/template>/, 'the server stamps its version');
  assert.ok(ROUTED.includes(`public${FILE}`), 'source readers see the moved code');
});

if (s) {
  const { base, browser } = s;

  test('a cold table paints its grid without the record page file (Issue #1683)', async () => {
    const page = await browser.newPage();
    try {
      let asked = false;
      await page.route(IS_FILE, () => { asked = true; });
      await page.goto(`${base}/#/table/${notes.id}`);
      await page.waitForSelector('.wv-grid tbody tr.entity-row');
      assert.equal(await page.evaluate(() => typeof renderEntityView), 'undefined', `the grid paints without the record page (requested: ${asked})`);
    } finally { await page.close(); }
  });

  test('a record page draws once its file arrives, fetched once (Issue #1683)', async () => {
    const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    try {
      let release;
      const held = new Promise((r) => { release = r; });
      const fetched = [];
      await page.route(IS_FILE, async (r) => { fetched.push(FILE); await held; await r.continue(); });
      await page.goto(`${base}/#/entity/${row.id}`);
      await page.waitForFunction(() => typeof lazyScript === 'function');
      assert.equal(await page.locator('#main .entity-grid').count(), 0, 'no record page before its file');
      release();
      await page.locator('#main .entity-grid').first().waitFor();
      await page.goto(`${base}/#/table/${notes.id}`);
      await page.waitForSelector('.wv-grid tbody tr.entity-row');
      await page.goto(`${base}/#/entity/${row.id}`);
      await page.locator('#main .entity-grid').first().waitFor();
      assert.deepEqual(fetched, [FILE]);
    } finally { await page.close(); }
  });
}
