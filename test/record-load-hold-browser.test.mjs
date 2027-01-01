import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

const PARA = 'The cut list was measured again on the boat and twelve planks are full length, so two can be scarfed from shorter stock if the scarf lands forward of the mast step. ';
const DOCS = {
  long: ['What was asked', '- [x] Measure the hull\n- [ ] Call two mills', ...Array.from({ length: 12 }, (_, i) => `## Part ${i + 1}\n\n${PARA.repeat(3)}`)].join('\n\n'),
  short: 'Two mills can cut it.',
  empty: '',
};
for (const kind of ['vditor', 'crepe', 'tiptap']) DOCS[`broken ${kind}`] = DOCS.long;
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
    window.__reports = 0;
    addEventListener('securitypolicyviolation', (e) => { if (e.effectiveDirective === 'style-src-attr' && !e.sourceFile.includes('/vendor/') && document.querySelector('.doc-hold')) window.__reports++; });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__shift += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
    const frame = () => {
      const body = document.querySelector('#main .entity-body');
      const hold = body?.querySelector('.doc-hold');
      if (body) window.__frames.push({
        hold: hold ? { height: hold.offsetHeight, grey: getComputedStyle(hold).visibility === 'visible', painted: getComputedStyle(hold).maskImage.startsWith('url(') } : null,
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
    const seen = await page.evaluate(() => ({ shift: window.__shift, frames: window.__frames, reports: window.__reports }));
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
        assert.ok(name === 'long' ? held[0].hold.height > 900 : held[0].hold.height >= 32 && held[0].hold.height < 60, `held ${JSON.stringify(held[0].hold)}`);
        assert.ok(held.every((f) => f.hold.painted), 'the lines are painted on the placeholder');
        assert.equal(seen.reports, 0, 'the placeholder gives the content policy nothing to report');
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

  const LIMIT = 4000;
  const broken = async (kind, { route, init, name = 'long' } = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await page.addInitScript(watch, kind);
    if (init) await page.addInitScript(init);
    if (route) await page.route(...route);
    await page.goto(`${base}/#/entity/${rows[name].id}`, { waitUntil: 'commit' });
    await page.waitForFunction(() => window.__frames?.some((f) => f.hold), null, { polling: 'raf' });
    const from = Date.now();
    const shown = () => page.waitForFunction(() => window.__frames.at(-1).below.length >= 2, null, { timeout: LIMIT + 6000 }).then(() => Date.now() - from);
    return { page, shown, close: () => ctx.close() };
  };
  const stalled = () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    return { release, hold: async (route) => { await gate; await route.continue().catch(() => {}); } };
  };

  test('a Vditor engine that never arrives keeps nothing hidden past the limit (Feature #434)', async () => {
    const { page, shown, close } = await broken('vditor', { route: [/lute\.min\.js/, (route) => route.abort()] });
    try {
      await shown();
      assert.ok(await page.evaluate(() => window.__frames.at(-1).hold?.grey), 'grey lines stand for the text that is missing');
    } finally { await close(); }
  });

  test('a Vditor engine that stalls keeps nothing hidden past the limit, and its text still lands (Feature #434)', async () => {
    const lute = stalled();
    const { page, shown, close } = await broken('vditor', { route: [/lute\.min\.js/, lute.hold] });
    try {
      await shown();
      assert.ok(!(await page.evaluate(() => window.__frames.at(-1).ready)), 'the text is not there yet');
      lute.release();
      await page.waitForFunction(() => window.__frames.at(-1).ready);
      const tops = await page.evaluate(() => [...new Set(window.__frames.filter((f) => f.below.length >= 2).map((f) => f.below[0]))]);
      assert.ok(tops.length <= 2, `what follows moves once at most: ${tops}`);
    } finally { await close(); }
  });

  test('a theme stylesheet that stalls keeps finished text hidden no longer than the limit (Feature #434)', async () => {
    const theme = stalled();
    const { page, shown, close } = await broken('vditor', { route: [/content-theme/, theme.hold] });
    try {
      await shown();
      assert.ok(await page.evaluate(() => window.__frames.at(-1).ready && !window.__frames.at(-1).hold), 'the text shows with what follows it');
    } finally { theme.release(); await close(); }
  });

  const breakEditor = (name, change) => `{
    let kept;
    const change = ${change};
    Object.defineProperty(window, '${name}', { configurable: true, get: () => kept, set: (real) => { kept = change(real); } });
  }`;
  const BROKEN = {
    'a Vditor constructor that throws': ['vditor', breakEditor('Vditor', "(real) => Object.assign(function Vditor() { throw new Error('boom'); }, real)")],
    'a Tiptap constructor that throws': ['tiptap', breakEditor('WeaveTiptap', "(real) => ({ ...real, Editor: class { constructor() { throw new Error('boom'); } } })")],
    "a Crepe create() that rejects": ['crepe', breakEditor('WeaveCrepe', "(real) => ({ ...real, Crepe: class extends real.Crepe { constructor(...args) { super(...args); this.create = () => Promise.reject(new Error('boom')); } } })")],
  };
  for (const [what, [kind, init]] of Object.entries(BROKEN)) {
    test(`${what} gives way to an editable source box at once (Feature #434)`, async () => {
      const { page, shown, close } = await broken(kind, { init, name: `broken ${kind}` });
      try {
        const source = page.locator('#main .doc-source');
        await source.waitFor({ state: 'visible', timeout: LIMIT + 6000 });
        assert.ok(await shown() < LIMIT, 'before the limit');
        assert.equal(await page.locator('#main .doc-hold').count(), 0, 'the placeholder is gone');
        assert.equal(await source.inputValue(), DOCS.long);
        assert.equal(await page.locator('#main .doc-editor > *').count(), 0, 'nothing of the broken editor is left');
        assert.match(await page.locator('.wv-toast').first().innerText(), /The editor did not load/);
        const saved = page.waitForRequest((r) => r.method() !== 'GET' && (r.postData() ?? '').includes('Cut on Friday'));
        await source.fill(`${DOCS.long}\n\nCut on Friday`);
        await source.blur();
        await saved;
      } finally { await close(); }
    });
  }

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
