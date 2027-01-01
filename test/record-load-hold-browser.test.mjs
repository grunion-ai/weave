import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

const PARA = 'The cut list was measured again on the boat and twelve planks are full length, so two can be scarfed from shorter stock if the scarf lands forward of the mast step. ';
const DOCS = {
  long: ['What was asked', '- [x] Measure the hull\n- [ ] Call two mills', ...Array.from({ length: 12 }, (_, i) => `## Part ${i + 1}\n\n${PARA.repeat(3)}`)].join('\n\n'),
  short: 'Two mills can cut it.',
  empty: '',
};
const rows = {};

const s = await launch('record page holds still while it loads', (weave) => {
  weave.createSpace({ name: 'Yard' });
  const task = weave.createTable({ space: 'Yard', name: 'Task' });
  const part = weave.createTable({ space: 'Yard', name: 'Part' });
  weave.addField(task, { name: 'Photos', type: 'attachments' });
  weave.addRelation(task, { name: 'Parts', targetDb: part, cardinality: 'one-to-many' });
  for (const [name, doc] of Object.entries(DOCS)) {
    const parts = [1, 2].map((n) => weave.createEntity(part, { name: `${name} plank ${n}` }).id);
    rows[name] = weave.createEntity(task, { name, values: { Parts: parts } });
    if (doc) weave.setDoc(rows[name].id, doc);
  }
});

if (s) {
  const { base, browser } = s;
  const EDITOR = /\/vendor\/(vditor|tiptap|crepe)[@/]|\/doc-editor\.js/;
  const watch = (kind) => {
    localStorage.setItem('weave.editor', kind);
    window.__shift = 0;
    window.__frames = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__shift += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
    const frame = () => {
      const body = document.querySelector('#main .entity-body');
      const hold = body?.querySelector('.doc-hold');
      if (body) window.__frames.push({
        hold: hold ? { height: hold.offsetHeight, grey: getComputedStyle(hold).visibility === 'visible', lines: [...hold.querySelectorAll('i')].filter((n) => n.offsetWidth && n.offsetTop + n.offsetHeight <= hold.offsetHeight).length } : null,
        text: body.querySelector('.doc-editor')?.offsetHeight,
        below: [...body.querySelectorAll('.related-block, .attach-block')].filter((n) => n.offsetHeight > 4 && n.checkVisibility({ visibilityProperty: true })).map((n) => Math.round(n.getBoundingClientRect().top)),
        ready: !!body.querySelector('.vditor-reset > *, .ProseMirror > *, .doc-source')?.checkVisibility({ visibilityProperty: true }),
      });
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  const open = async (name, { kind = 'vditor', wait = 500, fail = false, ...options } = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', ...options });
    const page = await ctx.newPage();
    await page.addInitScript(watch, kind);
    await page.route(EDITOR, async (route) => {
      if (fail) return route.abort();
      await new Promise((r) => setTimeout(r, wait));
      await route.continue().catch(() => {});
    });
    await page.goto(`${base}/#/entity/${rows[name].id}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__frames.at(-1)?.below.length >= 2 && !window.__frames.at(-1).hold);
    const seen = await page.evaluate(() => ({ shift: window.__shift, frames: window.__frames }));
    await ctx.close();
    return seen;
  };
  const textMoves = (frames) => [...new Set(frames.filter((f) => f.ready).map((f) => f.text))];
  const still = ({ shift, frames }, where) => {
    const tops = [...new Set(frames.filter((f) => f.below.length >= 2).map((f) => f.below[0]))];
    assert.equal(tops.length, 1, `${where}: what follows the document was drawn at ${tops.join(', then ')}`);
    assert.ok(shift < 0.02, `${where}: the page shifted ${shift.toFixed(4)}`);
  };

  for (const kind of ['vditor', 'crepe', 'tiptap']) {
    for (const name of ['long', 'short']) {
      test(`${kind}: grey lines hold the space of a ${name} document and nothing below it moves (Feature #434)`, async () => {
        const seen = await open(name, { kind });
        const held = seen.frames.filter((f) => f.hold);
        assert.ok(held.some((f) => f.hold.grey), 'grey lines show while the editor loads');
        assert.ok(held.every((f) => !f.ready), 'and leave in the frame the text shows');
        assert.ok(name === 'long' ? held[0].hold.height > 900 : held[0].hold.lines === 1, `held ${JSON.stringify(held[0].hold)}`);
        assert.equal(textMoves(seen.frames).length, 1, `the text is laid out once: ${textMoves(seen.frames)} px`);
        still(seen, `${kind} ${name}`);
      });
    }
  }

  test('an empty document shows no placeholder and does not delay what follows it (Feature #434)', async () => {
    const seen = await open('empty');
    assert.ok(seen.frames.every((f) => !f.hold), 'no placeholder in any frame');
    assert.ok(seen.frames.some((f) => f.below.length >= 2 && !f.ready), 'the files and links were there before the editor');
    still(seen, 'empty');
  });

  test('a document that lands at once never turns grey (Feature #434)', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.addInitScript(watch, 'vditor');
    await page.goto(`${base}/#/entity/${rows.short.id}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__frames.at(-1)?.ready);
    await page.evaluate((id) => { window.__frames.length = 0; location.hash = `#/entity/${id}`; }, rows.long.id);
    await page.waitForFunction(() => document.querySelector('#main textarea.name-edit')?.value === 'long' && window.__frames.at(-1)?.ready);
    const frames = await page.evaluate(() => window.__frames);
    assert.ok(frames.every((f) => !f.hold?.grey), 'a warm editor beats the 150 ms the other placeholders wait');
    await ctx.close();
  });

  test('an editor that fails to load gives way to the source, with nothing left hidden (Feature #434)', async () => {
    const seen = await open('long', { fail: true });
    assert.ok(seen.frames.at(-1).ready, 'the source box is there');
    still(seen, 'failed editor');
  });

  test('the placeholder never moves, with or without prefers-reduced-motion (Feature #434)', async () => {
    for (const reducedMotion of ['reduce', 'no-preference']) {
      const ctx = await browser.newContext({ reducedMotion, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      let release;
      const gate = new Promise((r) => { release = r; });
      await page.route(EDITOR, async (route) => { await gate; await route.continue().catch(() => {}); });
      await page.goto(`${base}/#/entity/${rows.long.id}`);
      const hold = page.locator('#main .doc-hold');
      await hold.waitFor({ state: 'visible' });
      const spans = await hold.evaluate((n) => n.getAnimations({ subtree: true }).map((a) => a.effect.getComputedTiming().activeDuration));
      assert.ok(spans.every((ms) => ms === 0), `${reducedMotion}: ${spans}`);
      assert.equal(await hold.getAttribute('aria-hidden'), 'true');
      release();
      await hold.waitFor({ state: 'detached' });
      await ctx.close();
    }
  });
}
