import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually } from './lib/browser.mjs';
import { paneOnLoad, tableDrawn } from './lib/view-pane.mjs';

let feeds, active, prices;
const s = await launch('switch glide', (weave) => {
  weave.markOnboarded();
  weave.createSpace({ name: 'Ops' });
  feeds = weave.createTable({ space: 'Ops', name: 'Feed' });
  active = weave.addField(feeds, { name: 'Active', type: 'toggle', config: { on: 'Live', off: 'Paused' } });
  prices = weave.createEntity(feeds, { name: 'Prices' });
});

if (s) {
  const { base, browser, weave } = s;
  const CELL = 'tr.entity-row td[data-field="Active"] .wv-toggle';
  const ROLLUPS = '#view-pane .vp-switch[data-rollups]';
  const DELETED = '#view-pane .vp-switch[data-deleted]';

  const open = async (section, options = {}) => {
    weave.updateEntity(prices.id, { Active: false });
    weave.tableView(`${feeds.id}/Standard`, { rollups: false, deleted: false });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, ...options });
    await paneOnLoad(page, section);
    await page.goto(`${base}/#/table/${feeds.id}`, { waitUntil: 'networkidle' });
    await tableDrawn(page);
    await page.waitForSelector(CELL);
    return page;
  };
  const flipThen = (page, sel, redraw) => page.evaluate(([q, how]) => {
    const read = (wrap) => {
      const knob = wrap.querySelector('.wv-toggle-knob');
      const track = wrap.querySelector('.wv-toggle-track');
      const [run] = knob.getAnimations();
      const length = run?.effect.getTiming().duration ?? 0;
      const left = () => knob.getBoundingClientRect().left - track.getBoundingClientRect().left;
      const seek = (ms) => { if (run) { run.pause(); run.currentTime = ms; } return left(); };
      const start = seek(0);
      const at = seek(length / 10);
      run?.play();
      return { runs: knob.getAnimations().length, fills: track.getAnimations().some((a) => !(a instanceof CSSTransition)), at, length, on: wrap.classList.contains('on'), start };
    };
    const first = document.querySelector(q);
    first.click();
    const flipped = read(first);
    switchFlip.at = performance.now() + 60000;
    if (how === 'pane') { const pane = document.querySelector('#view-pane'); viewPane.db.view.rollups = true; renderViewPane(pane, viewPane.db, { force: true }); }
    if (how === 'cell') {
      const td = first.closest('td');
      const drawn = document.querySelector('#main').wvDraw;
      const item = structuredClone(drawn.items[0]);
      item.fields.Active = true;
      td.replaceChildren(editorFor(drawn.db.fields.find((f) => f.name === 'Active'), item, drawn.db, () => {}));
    }
    const next = document.querySelector(q);
    return { flipped, redrawn: read(next), fresh: next !== first };
  }, [sel, redraw]);

  const REST_OFF = 2, REST_ON = 14;
  const midway = (r, what) => {
    assert.equal(r.on, true, `${what}: on`);
    assert.equal(r.runs, 1, `${what}: the knob is sliding`);
    assert.ok(r.fills, `${what}: the fill fades with it`);
    assert.ok(Math.abs(r.start - REST_OFF) < 0.6, `${what}: the slide starts at the off end (${r.start})`);
    assert.ok(r.at > r.start && r.at < REST_ON, `${what}: and moves toward the on end (${r.start} then ${r.at})`);
  };

  test('a View panel switch keeps sliding when its own save redraws the panel', async () => {
    const page = await open('display');
    try {
      const r = await flipThen(page, ROLLUPS, 'pane');
      midway(r.flipped, 'on the press');
      assert.equal(r.fresh, true, 'the redraw built a new switch');
      midway(r.redrawn, 'after the redraw');
      await eventually(() => weave.tableView(`${feeds.id}/Standard`).rollups, true);
    } finally { await page.close(); }
  });

  test('a grid cell switch keeps sliding when the save redraws the cell', async () => {
    const page = await open('sort');
    try {
      const r = await flipThen(page, CELL, 'cell');
      midway(r.flipped, 'on the press');
      assert.equal(r.fresh, true);
      midway(r.redrawn, 'after the redraw');
      await eventually(() => weave.getEntity(prices.id).values[active.id] ?? false, true);
    } finally { await page.close(); }
  });

  test('a flip back mid-slide starts from where the knob is, not from the far end', async () => {
    const page = await open('filters');
    try {
      const at = await page.evaluate((q) => {
        const wrap = document.querySelector(q);
        const knob = wrap.querySelector('.wv-toggle-knob');
        const track = wrap.querySelector('.wv-toggle-track');
        const left = () => knob.getBoundingClientRect().left - track.getBoundingClientRect().left;
        const hold = (ms) => { for (const a of knob.getAnimations()) { a.pause(); a.currentTime = ms; } };
        wrap.click();
        hold(40);
        const before = left();
        wrap.click();
        const last = knob.getAnimations().at(-1);
        last.pause();
        last.currentTime = 0;
        return { before, after: left() };
      }, DELETED);
      assert.ok(at.before > REST_OFF && at.before < REST_ON, `caught mid-slide (${at.before})`);
      assert.ok(Math.abs(at.after - at.before) < 0.6, `no jump: ${at.before} then ${at.after}`);
    } finally { await page.close(); }
  });

  test('a switch drawn at rest does not slide, and reduced motion never does', async () => {
    const page = await open('display');
    try {
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('.wv-toggle-knob')].flatMap((k) => k.getAnimations()).length), 0, 'nothing slides on load');
    } finally { await page.close(); }
    const calm = await open('display', { reducedMotion: 'reduce' });
    try {
      const r = await flipThen(calm, ROLLUPS, 'pane');
      assert.equal(r.flipped.on, true);
      assert.equal(r.flipped.runs + r.redrawn.runs, 0, 'reduced motion flips at once');
      assert.ok(Math.abs(r.redrawn.at - REST_ON) < 0.6, 'and rests at its end');
    } finally { await calm.close(); }
  });

  for (const theme of ['light', 'dark']) {
    test(`${theme}: a field value and a panel setting draw the same switch (Issue #991)`, async () => {
      const page = await open('display', { reducedMotion: 'reduce' });
      try {
        await page.evaluate((t) => { document.documentElement.dataset.bsTheme = t; }, theme);
        const look = (sel) => page.locator(sel).first().evaluate((wrap) => ['.wv-toggle-track', '.wv-toggle-knob'].map((q) => {
          const cs = getComputedStyle(wrap.querySelector(q));
          return [cs.width, cs.height, cs.borderRadius, cs.backgroundColor, cs.transform];
        }));
        assert.deepEqual(await look(ROLLUPS), await look(CELL));
      } finally { await page.close(); }
    });
  }
}
