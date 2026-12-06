import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { introPage } from './lib/states.mjs';

let intro;
const s = await launch('introduction flicker', (w) => {
  w.createSpace({ name: 'Work' });
  intro = introPage(w);
});

const FIELDS = '#dock .entity-body > .entity-fields';
const watch = (page, id) => page.evaluate(([fields, id]) => {
  const seen = { tops: [], frames: 0 };
  const built = new WeakSet();
  new MutationObserver(() => {
    for (const f of document.querySelectorAll('#dock iframe.fits-content')) {
      if (!built.has(f)) { built.add(f); seen.frames++; }
    }
  }).observe(document.querySelector('#dock'), { childList: true, subtree: true });
  const tick = () => {
    const node = document.querySelector('#dock').dataset.eid === id ? document.querySelector(fields) : null;
    if (node && getComputedStyle(node).visibility === 'visible') {
      const top = Math.round(node.getBoundingClientRect().top - document.querySelector('#dock').getBoundingClientRect().top + document.querySelector('#dock').scrollTop);
      if (seen.tops.at(-1) !== top) seen.tops.push(top);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__intro = seen;
}, [FIELDS, id]);

async function open(page, id) {
  await page.click(`tr[data-eid="${id}"] .open-link`);
  await page.waitForSelector(`#dock[data-eid="${id}"] .fieldrow[data-field="Owner"]`);
}

if (s) {
  const { base, browser, server } = s;
  test('the dock builds the introduction once and its Fields section never moves after the introduction loads (Issue #1552)', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    try {
      await page.goto(`${base}/#/table/${intro.table}?e=${intro.other}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#dock:not([hidden]) .fieldrow[data-field="Owner"]');
      for (const pass of ['first open', 'reopen']) {
        await watch(page, intro.row);
        await open(page, intro.row);
        await page.frameLocator('#dock .attachment-intro iframe').locator('p').last().waitFor();
        await page.waitForTimeout(400);
        const seen = await page.evaluate(() => window.__intro);
        assert.equal(seen.frames, 1, `${pass}: the introduction frame was built ${seen.frames} times`);
        assert.equal(seen.tops.length, 1, `${pass}: the Fields section showed at ${seen.tops.join(' then ')} px`);
        const frame = await page.locator('#dock .attachment-intro iframe').boundingBox();
        assert.ok(seen.tops[0] > frame.height, `${pass}: the Fields section sits below the ${Math.round(frame.height)} px introduction`);
        await open(page, intro.other);
      }
    } finally {
      await page.close();
    }
  });

  test('the Fields section stays hidden while the introduction page is still arriving, so a half-parsed page never reveals it early (Issue #1887)', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const [serve] = server.listeners('request');
    let release;
    const arrived = new Promise((resolve) => { release = resolve; });
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      if (/\?view$/.test(req.url)) {
        delete req.headers['accept-encoding'];
        const end = res.end.bind(res);
        res.end = (chunk, ...rest) => {
          const bytes = Buffer.from(chunk);
          const cut = bytes.indexOf('<p ');
          res.write(bytes.subarray(0, cut));
          arrived.then(() => end(bytes.subarray(cut), ...rest));
          return res;
        };
      }
      serve(req, res);
    });
    try {
      await page.goto(`${base}/#/table/${intro.table}?e=${intro.other}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#dock:not([hidden]) .fieldrow[data-field="Owner"]');
      await watch(page, intro.row);
      await page.click(`tr[data-eid="${intro.row}"] .open-link`);
      await page.waitForSelector(`#dock[data-eid="${intro.row}"] .fieldrow[data-field="Owner"]`, { state: 'attached' });
      await page.frameLocator('#dock .attachment-intro iframe').locator('h1').waitFor({ state: 'attached' });
      await page.evaluate(() => new Promise((resolve) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 100)));
      assert.deepEqual((await page.evaluate(() => window.__intro)).tops, [], 'the Fields section showed while the introduction was half parsed');
      release();
      await page.frameLocator('#dock .attachment-intro iframe').locator('p').last().waitFor();
      await page.waitForSelector('#dock .attachment-intro iframe:not(.fit-pending)');
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const seen = await page.evaluate(() => window.__intro);
      assert.equal(seen.frames, 1, `the introduction frame was built ${seen.frames} times`);
      assert.equal(seen.tops.length, 1, `the Fields section showed at ${seen.tops.join(' then ')} px`);
      const frame = await page.locator('#dock .attachment-intro iframe').boundingBox();
      assert.ok(seen.tops[0] > frame.height, `the Fields section sits below the ${Math.round(frame.height)} px introduction`);
    } finally {
      release();
      server.removeAllListeners('request');
      server.on('request', serve);
      await page.close();
    }
  });
}
