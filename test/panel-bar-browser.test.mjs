import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launch } from './lib/browser.mjs';

const para = (word, n) => Array.from({ length: n }, (_, i) => `${word} paragraph ${i + 1} with enough words to read as prose.`).join('\n\n');
const banner = readFileSync(new URL('../brand/kit/svg/poster-contour-banner.svg', import.meta.url));

let notes, long, covered;
const s = await launch('one bar on a record panel', (weave) => {
  weave.createSpace({ name: 'Work' });
  notes = weave.createTable({ space: 'Work', name: 'Notes' });
  weave.addField(notes, { name: 'Brief', type: 'document' });
  weave.addField(notes, { name: 'Header', type: 'attachments', config: { multiple: false, preview: 'cover' } });
  long = weave.createEntity(notes, { name: 'A long read with a name that wraps onto a second line of a narrow panel' });
  weave.setDoc(long.id, para('Description', 80));
  weave.setDoc(long.id, para('Brief', 80), 'Brief');
  covered = weave.createEntity(notes, { name: 'With a banner' });
  weave.setDoc(covered.id, para('Description', 80));
  weave.attachToField(covered.id, 'Header', { name: 'banner.svg', mime: 'image/svg+xml', bytes: banner });
});

if (s) {
  const { base, browser } = s;
  const desk = { viewport: { width: 1467, height: 786 } };
  const phone = { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true };
  const open = async (context, id = long.id, theme = 'light') => {
    const page = await (await browser.newContext(context)).newPage();
    await page.goto(`${base}/#/table/${notes.id}?e=${id}`, { waitUntil: 'networkidle' });
    await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
    await page.waitForSelector('#dock .doc-section-head');
    await page.waitForFunction(() => document.querySelector('#dock').scrollHeight > 3000);
    return page;
  };
  const scroll = async (page, y) => {
    await page.evaluate((top) => document.querySelector('#dock').scrollTo({ top, behavior: 'instant' }), y);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  const read = (page) => page.evaluate(() => {
    const dock = document.querySelector('#dock');
    const d = dock.getBoundingClientRect();
    const at = (sel) => { const n = dock.querySelector(sel); const r = n?.getBoundingClientRect(); return r && { top: r.top - d.top, bottom: r.bottom - d.top, height: r.height }; };
    const box = dock.querySelector('.dock-entity > .view-header');
    const back = getComputedStyle(box, '::before');
    const heads = [...dock.querySelectorAll('.doc-section-head')].map((n) => { const r = n.getBoundingClientRect(); return { top: r.top - d.top, bottom: r.bottom - d.top }; });
    const hit = (sel) => { const n = dock.querySelector(sel); const r = n.getBoundingClientRect(); return n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); };
    return {
      bar: at('.crumb-row'), record: at('.crumb-cur'), close: at('.dock-close'), closeHit: hit('.dock-close'), tools: at('.record-bar'), title: at('.name-edit'), body: at('.entity-split'), heads,
      scrollHeight: dock.scrollHeight, width: dock.clientWidth, panel: getComputedStyle(dock).backgroundColor,
      back: { on: back.content !== 'none', height: parseFloat(back.height), width: parseFloat(back.width), color: back.backgroundColor, shadow: back.boxShadow },
    };
  });
  const near = (a, b, why, by = 1.5) => assert.ok(Math.abs(a - b) <= by, `${why}: ${a} vs ${b}`);

  for (const [where, context, most] of [['desktop', desk, 52], ['phone', phone, 72]]) {
    test(`${where}: only the top row stays on a record panel, and the title and tools scroll away whole (Feature #423)`, async () => {
      const page = await open(context);
      try {
        const rest = await read(page);
        assert.ok(rest.title.top > rest.bar.top && rest.tools.top > 0, 'at rest the whole header shows');
        assert.equal(rest.back.on, false, 'and nothing sits behind the bar yet');
        await scroll(page, 900);
        const far = await read(page);
        near(far.record.top, far.close.top + (far.close.height - far.record.height) / 2, 'the number and Close share the row', 3);
        assert.ok(far.record.top >= 0 && far.closeHit, `the number and Close stay in reach: ${JSON.stringify(far)}`);
        assert.ok(far.title.bottom < 0 && far.tools.bottom < 0, `the title and the tools are gone, not cut: ${JSON.stringify(far)}`);
        const [head] = far.heads;
        assert.ok(head.top <= most, `the bar keeps ${head.top}px at most ${most}px`);
        near(head.top, far.bar.bottom, 'the section name rests against the bar');
        await scroll(page, 1500);
        near((await read(page)).heads[0].top, head.top, 'and holds while its text goes by');
        await scroll(page, 0);
        const again = await read(page);
        assert.deepEqual([again.bar.top, again.title.top, again.body.top], [rest.bar.top, rest.title.top, rest.body.top], 'back at the top the header is whole again');
      } finally { await page.context().close(); }
    });

    for (const theme of ['light', 'dark']) {
      test(`${where}, ${theme}: one solid backing runs the full width behind the bar and the section name (Feature #423)`, async () => {
        const page = await open(context, long.id, theme);
        try {
          const rest = await read(page);
          await scroll(page, 900);
          const far = await read(page);
          assert.equal(far.back.on, true);
          assert.equal(far.back.color, far.panel, 'solid, in the colour of the panel');
          assert.ok(!/rgba\(.*, 0(\.\d+)?\)/.test(far.back.color), 'and opaque');
          assert.match(far.back.shadow, /inset.*,.*rgba?\(/, 'with a hairline and a soft shadow');
          near(far.back.width, far.width, 'as wide as the panel');
          near(far.back.height, far.heads[0].bottom, 'it ends under the section name');
          near(far.scrollHeight, rest.scrollHeight, 'it takes no room of its own');
          const turn = await page.evaluate(() => { const dock = document.querySelector('#dock'); const sec = dock.querySelectorAll('.doc-section')[1]; return sec.getBoundingClientRect().top - dock.getBoundingClientRect().top + dock.scrollTop; });
          await scroll(page, turn - far.bar.bottom - 16);
          const leaving = await read(page);
          assert.ok(leaving.back.height < far.back.height - 4 && leaving.back.height >= leaving.bar.bottom - 1, `between two sections it shrinks with the one that leaves: ${JSON.stringify(leaving)}`);
        } finally { await page.context().close(); }
      });
    }
  }

  test('the backing waits until the text reaches the bar (Feature #423)', async () => {
    const page = await open(desk);
    try {
      await scroll(page, 6);
      const near0 = await read(page);
      assert.equal(near0.back.on, false, `at 6px the bar still moves with the page: ${JSON.stringify(near0.bar)}`);
      await scroll(page, 40);
      assert.equal((await read(page)).back.on, true, 'and at 40px the text is under it');
    } finally { await page.context().close(); }
  });

  test('a pane too short for the bar lets it go (Feature #423)', async () => {
    const page = await open({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
    try {
      await page.evaluate(async () => {
        const real = window.visualViewport;
        Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => new Proxy(real, { get: (t, k) => (k === 'height' ? 100 : k === 'offsetTop' ? 0 : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) }) });
        real.dispatchEvent(new Event('resize'));
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      await scroll(page, 900);
      const far = await read(page);
      assert.ok(far.bar.bottom < 0, `the row scrolls away: ${JSON.stringify(far.bar)}`);
      assert.equal(far.heads[0].top, 0, 'and the section name takes the top, whole');
    } finally { await page.context().close(); }
  });

  test('a record with a banner still scrolls its whole header away (Feature #423)', async () => {
    const page = await open(desk, covered.id);
    try {
      await page.waitForFunction(() => document.querySelector('#dock .entity-cover img')?.naturalWidth > 0);
      await scroll(page, 900);
      const far = await read(page);
      assert.ok(far.bar.bottom < 0, `the row goes with the banner: ${JSON.stringify(far.bar)}`);
      assert.equal(far.back.on, false);
      near(far.heads[0].top, 0, 'and the section name holds at the top of the panel');
    } finally { await page.context().close(); }
  });

  test('the full record page keeps its whole header (Feature #423)', async () => {
    const page = await (await browser.newContext(desk)).newPage();
    try {
      await page.goto(`${base}/#/entity/${long.id}`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => document.querySelector('#main').scrollHeight > 3000);
      await page.evaluate(() => document.querySelector('#main').scrollTo({ top: 900, behavior: 'instant' }));
      const at = await page.evaluate(() => { const m = document.querySelector('#main').getBoundingClientRect(); return document.querySelector('#main .name-edit').getBoundingClientRect().top - m.top; });
      assert.ok(at > 0, `the title is still up: ${at}`);
    } finally { await page.context().close(); }
  });
}
