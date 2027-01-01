import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, engineOf, eventually } from './lib/browser.mjs';

const words = 'A tag under each tool shows the day it comes back, so the next person knows when to ask. ';
const long = (n) => `<!doctype html><html><head><style>body{margin:0;padding:16px;font:16px/1.5 system-ui}p{margin:0 0 12px}</style></head><body>${Array.from({ length: n }, (_, i) => `<p>${i}. ${words.repeat((i % 7) + 1)}</p>`).join('')}<button type="button" onclick="document.getElementById('more').hidden=!document.getElementById('more').hidden">More</button><div id="more" style="height:180px" hidden>Extra</div></body></html>`;

let id;
const s = await launch('page height still', (w) => {
  w.createSpace({ name: 'Demo' });
  const table = w.createTable({ space: 'Demo', name: 'Task' }).id;
  w.addField(table, { name: 'Introduction', type: 'attachments', config: { multiple: false, displayInline: true } });
  w.updateTable(table, { bodyOrder: ['Introduction', '@values'] });
  id = w.createEntity(table, { name: 'Long page' }).id;
  w.attachToField(id, 'Introduction', { name: 'long.html', mime: 'text/html', bytes: Buffer.from(long(260)) });
});

if (s) {
  const webkit = await engineOf('webkit');
  for (const width of [1180, 1240, 1280, 1366, 1440]) test(`a long page in Safari's engine keeps one height at ${width} px`, async () => {
    const page = await webkit.newPage({ viewport: { width, height: 900 } });
    try {
      await page.addInitScript(() => {
        if (window !== top) return;
        window.heights = [];
        addEventListener('message', (e) => { if (e.data?.weave === 'frame-height') heights.push(e.data.height); });
      });
      await page.goto(`${s.base}/e/${id}`);
      const frame = page.locator('.attachment-intro iframe');
      await frame.waitFor();
      await frame.contentFrame().locator('#more').waitFor({ state: 'attached' });
      const count = () => page.evaluate(() => heights.length);
      const still = async () => { const was = await count(); await page.waitForTimeout(700); return (await count()) === was; };
      assert.ok(await eventually(still, true), `the page never settled, ending ${(await page.evaluate(() => heights)).slice(-4).join(', ')}`);
      const height = async () => Math.round((await frame.boundingBox()).height);
      const content = () => frame.contentFrame().locator('html').evaluate((n) => Math.ceil(n.getBoundingClientRect().height));
      const short = await height();
      assert.equal(short, await content(), 'the frame ends where the page ends');
      await frame.contentFrame().getByRole('button', { name: 'More' }).evaluate((b) => b.click());
      assert.ok(await eventually(async () => (await height()) > short + 150, true), 'a section that opens still grows the frame');
      assert.ok(await eventually(async () => (await height()) === (await content()), true));
    } finally { await page.close(); }
  });
}
