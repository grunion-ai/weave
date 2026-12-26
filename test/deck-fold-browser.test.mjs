import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let slide, other;
const s = await launch('slide preview fold', (weave) => {
  weave.createSpace({ name: 'Loft' });
  const slides = weave.createTable({ space: 'Loft', name: 'Slide' });
  weave.addField(slides, { name: 'Model', type: 'document' });
  slide = weave.createEntity(slides, { name: 'Title slide' });
  other = weave.createEntity(slides, { name: 'Closing slide' });
});

if (s) {
  const { base, browser } = s;
  const visit = async (page, id) => {
    await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'load' });
    await page.waitForSelector(`.deck-section:has(a.deck-model[href$="/e/${id}/deck.json"]) .doc-caret`);
  };
  const state = (page) => page.$eval('.deck-section', (sec) => {
    const caret = sec.querySelector('.doc-section-head .doc-caret');
    return {
      expanded: caret.getAttribute('aria-expanded'),
      closed: caret.classList.contains('closed'),
      title: caret.title,
      bodyHidden: sec.querySelector('.doc-section-body').classList.contains('hidden'),
    };
  });

  test('the slide preview folds from its head caret, per record, and the fold survives a reload', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await visit(page, slide.id);
    assert.deepEqual(await state(page),
      { expanded: 'true', closed: false, title: 'Collapse section', bodyHidden: false }, 'open by default');
    await page.click('.deck-section .doc-caret');
    assert.deepEqual(await state(page),
      { expanded: 'false', closed: true, title: 'Collapse section', bodyHidden: true }, 'folded: the frame hides and the caret says so');
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.deck-section .doc-caret');
    assert.deepEqual(await state(page),
      { expanded: 'false', closed: true, title: 'Collapse section', bodyHidden: true }, 'the fold survives a reload');
    await visit(page, other.id);
    assert.equal((await state(page)).bodyHidden, false, 'another slide keeps its own fold');
    await visit(page, slide.id);
    await page.click('.deck-section .doc-caret');
    assert.deepEqual(await state(page),
      { expanded: 'true', closed: false, title: 'Collapse section', bodyHidden: false }, 'a second click opens it again');
    await page.close();
  });

  test('visit waits for the slide it navigated to, not the folded section still on screen', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    let free;
    const held = new Promise((r) => { free = r; });
    try {
      await visit(page, slide.id);
      await page.click('.deck-section .doc-caret');
      assert.equal((await state(page)).bodyHidden, true, 'the first slide is folded');
      let asked;
      const requested = new Promise((r) => { asked = r; });
      await page.route(`**/entities/${other.id}**`, async (route) => {
        if (route.request().method() === 'GET') { asked(); await held; }
        await route.fallback();
      });
      const arrived = visit(page, other.id);
      await requested;
      const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const early = await Promise.race([arrived.then(() => true), frames().then(frames).then(() => false)]);
      assert.equal(early, false, 'visit returned while the second slide was still held, so its read would land on the folded first slide');
      free();
      await arrived;
      assert.equal((await state(page)).bodyHidden, false, 'the second slide reads open');
    } finally { free(); await page.close(); }
  });
}
