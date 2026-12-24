import test from 'node:test';
import assert from 'node:assert/strict';
import { atRest, engineOf, launch, painted } from './lib/browser.mjs';

let sprints;
const s = await launch('date pop arrows', (weave) => {
  weave.createSpace({ name: 'Product' });
  sprints = weave.createTable({ space: 'Product', name: 'Sprint' });
  weave.addField(sprints, { name: 'Due', type: 'date', config: { format: 'iso' } });
  weave.addField(sprints, { name: 'Window', type: 'daterange', config: { format: 'iso' } });
});

if (s) {
  const { base, browser, weave } = s;
  const fresh = () => weave.createEntity(sprints, { name: 'Arrow case', values: { Due: '2026-09-15', Window: { start: '2026-09-01', end: '2026-09-12' } } }).id;
  const open = async (id, field, colorScheme = 'light') => {
    const page = await browser.newPage({ colorScheme, viewport: { width: 1200, height: 900 } });
    await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'networkidle' });
    await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), colorScheme);
    await painted(page, '.entity-fields .fieldrow .date-pick-btn');
    await page.locator('.entity-fields .fieldrow', { hasText: field }).first().locator('.date-pick-btn').click();
    await painted(page, '.date-pop .date-pop-head');
    return page;
  };
  const head = (page) => page.evaluate(() => {
    const h = document.querySelector('.date-pop .date-pop-head');
    return {
      titles: [...h.querySelectorAll('.date-pop-title')].map((b) => b.textContent.trim()),
      arrows: [...h.querySelectorAll('.date-pop-arrow')].map((b) => ({ text: b.textContent.trim(), label: b.getAttribute('aria-label') })),
    };
  });

  {
    const colorScheme = 'light';
    test(`the day view steps months with ‹ and ›, and › from September 2026 shows October 2026 (Issue #801, ${colorScheme})`, async () => {
      const page = await open(fresh(), 'Due', colorScheme);
      try {
        assert.equal((await page.locator('.date-pop .picker-title').textContent()).trim(), 'Due', 'the date picker names its field');
        const before = await head(page);
        assert.deepEqual(before.titles, ['September', '2026'], 'the month and year dropdowns stay');
        assert.deepEqual(before.arrows, [{ text: '‹', label: 'Previous month' }, { text: '›', label: 'Next month' }]);
        await page.locator('.date-pop .date-pop-arrow[aria-label="Next month"]').click();
        assert.deepEqual((await head(page)).titles, ['October', '2026']);
        await page.locator('.date-pop .date-pop-arrow[aria-label="Previous month"]').click();
        assert.deepEqual((await head(page)).titles, ['September', '2026']);
        assert.deepEqual(await page.locator('.date-pop .date-pop-foot .date-pop-link').allTextContents(), ['Clear', 'Today']);
        assert.equal(await page.locator('.date-pop .date-smart').count(), 1, 'the smart input stays');

        await page.locator('.date-pop .date-pop-title', { hasText: 'September' }).click();
        assert.deepEqual((await head(page)).arrows.map((a) => a.text), ['‹', '›'], 'the month view steps years with the same glyphs');
        await page.locator('.date-pop .date-pop-arrow').last().click();
        assert.deepEqual((await head(page)).titles, ['2027']);

        await page.locator('.date-pop .date-pop-title', { hasText: '2027' }).click();
        assert.deepEqual((await head(page)).titles, ['September', '2027'], 'the year title returns to the days');
        await page.locator('.date-pop .date-pop-title', { hasText: '2027' }).click();
        assert.deepEqual((await head(page)).arrows.map((a) => a.text), ['‹', '›'], 'the year view steps decades with the same glyphs');
      } finally { await page.close(); }
    });
  }

  test('the range picker keeps Today and Clear and names its field (Issue #801)', async () => {
    const page = await open(fresh(), 'Window');
    try {
      assert.equal((await page.locator('.date-pop.range .picker-title').textContent()).trim(), 'Window');
      assert.deepEqual((await head(page)).arrows.map((a) => a.text), ['‹', '›']);
      assert.deepEqual(await page.locator('.date-pop.range .date-pop-foot .date-pop-link').allTextContents(), ['Clear', 'Today']);
    } finally { await page.close(); }
  });

  for (const theme of ['light', 'dark']) {
    test(`a Due popover that just fits below its date stays inside a 700 px tall window after a step from a five-row month to a six-row month (${theme}, Issue #2062)`, async (t) => {
      const page = await browser.newPage({ colorScheme: theme, viewport: { width: 1200, height: 700 } });
      try {
        await page.goto(`${base}/#/entity/${fresh()}`, { waitUntil: 'networkidle' });
        await page.evaluate((th) => document.documentElement.setAttribute('data-bs-theme', th), theme);
        const pick = page.locator('.entity-fields .fieldrow', { hasText: 'Due' }).first().locator('.date-pick-btn');
        await pick.waitFor();
        await pick.click();
        await painted(page, '.date-pop .date-pop-head');
        const fiveRowHeight = await page.evaluate(() => document.querySelector('.date-pop').offsetHeight);
        await page.keyboard.press('Escape');
        await pick.evaluate((btn, h) => {
          const r = btn.getBoundingClientRect();
          btn.style.position = 'relative';
          btn.style.top = `${innerHeight - 10 - h - 6 - r.bottom}px`;
        }, fiveRowHeight);
        await pick.click();
        await painted(page, '.date-pop .date-pop-head');
        const box = () => page.evaluate(() => {
          const r = document.querySelector('.date-pop').getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, vh: innerHeight, weeks: document.querySelectorAll('.date-pop .date-day').length / 7, theme: document.documentElement.dataset.bsTheme };
        });
        const before = await box();
        assert.equal(before.theme, theme);
        assert.equal(before.weeks, 5, 'September 2026 draws five week rows');
        assert.ok(before.bottom <= before.vh - 8 && before.bottom >= before.vh - 14, `the five-row popover [${before.top}, ${before.bottom}] opens below its date and ends about 10 px above the ${before.vh} px window bottom`);
        await page.locator('.date-pop .date-pop-arrow[aria-label="Previous month"]').click();
        await page.locator('.date-pop .date-pop-title', { hasText: 'August' }).waitFor();
        await atRest(page.locator('.date-pop'));
        const after = await box();
        t.diagnostic(`five rows [${before.top}, ${before.bottom}], six rows [${after.top}, ${after.bottom}] of ${after.vh}`);
        assert.equal(after.weeks, 6, 'August 2026 draws six week rows');
        assert.ok(after.top >= 8 && after.bottom <= after.vh - 8, `after the step the popover [${after.top}, ${after.bottom}] stays inside the ${after.vh} px window with 8 px to spare`);
      } finally { await page.close(); }
    });
  }

  for (const engine of ['chromium', 'webkit']) {
    for (const [field, theme] of [['Due', 'light'], ['Window', 'dark']]) {
      test(`on a 320 px phone the ${field} popover fits the screen and every day number and footer link keeps its whole text (${engine}, ${theme}, Issue #1853)`, async () => {
        const b = engine === 'webkit' ? await engineOf('webkit') : browser;
        if (!b) return;
        const page = await b.newPage({ viewport: { width: 320, height: 568 }, isMobile: engine === 'chromium', hasTouch: true, colorScheme: theme });
        try {
          page.setDefaultTimeout(8000);
          await page.goto(`${base}/#/table/${sprints.id}?e=${fresh()}`, { waitUntil: 'networkidle' });
          await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
          const pick = page.locator(`#dock .fieldrow[data-field="${field}"] .date-pick-btn`);
          await pick.waitFor();
          await pick.tap();
          await painted(page, '.date-pop .date-pop-head', { timeout: 8000 });
          const m = await page.evaluate(() => {
            const pop = document.querySelector('.date-pop').getBoundingClientRect();
            const out = [...document.querySelectorAll('.date-pop .date-day, .date-pop .date-pop-link')].filter((n) => {
              const r = n.getBoundingClientRect();
              return r.left < pop.left - 0.5 || r.right > pop.right + 0.5 || n.scrollWidth > n.clientWidth + 0.5;
            }).map((n) => n.textContent.trim());
            return { left: pop.left, right: pop.right, vw: document.documentElement.clientWidth, out, theme: document.documentElement.dataset.bsTheme };
          });
          assert.equal(m.theme, theme);
          assert.ok(m.left >= 0 && m.right <= m.vw, `the popover [${m.left}, ${m.right}] sits inside the ${m.vw} px screen`);
          assert.deepEqual(m.out, [], 'no day number or footer link spills out of its box or the popover');
        } finally { await page.close(); }
      });
    }
  }

  const sideways = async (engine, field, theme) => {
    const b = engine === 'webkit' ? await engineOf('webkit') : browser;
    if (!b) return null;
    const page = await b.newPage({ viewport: { width: 844, height: 390 }, isMobile: engine === 'chromium', hasTouch: true, colorScheme: theme });
    page.setDefaultTimeout(8000);
    await page.goto(`${base}/#/table/${sprints.id}?e=${fresh()}`, { waitUntil: 'networkidle' });
    await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
    const pick = page.locator(`#dock .fieldrow[data-field="${field}"] .date-pick-btn`);
    await pick.waitFor();
    await pick.tap();
    await painted(page, '.date-pop .date-pop-head', { timeout: 8000 });
    await atRest(page.locator('.date-pop'));
    return page;
  };
  const fit = (page) => page.evaluate(() => {
    const pop = document.querySelector('.date-pop');
    const box = pop.getBoundingClientRect();
    const light = (css) => { const [r, g, b] = css.match(/[\d.]+/g).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
    const days = [...pop.querySelectorAll('.date-day')];
    pop.scrollTop = pop.scrollHeight;
    const inner = pop.getBoundingClientRect();
    const cut = [...days, ...pop.querySelectorAll('.date-pop-link')].filter((n) => {
      const r = n.getBoundingClientRect();
      return r.bottom > Math.min(inner.bottom, innerHeight) + 0.5;
    }).map((n) => n.textContent.trim());
    const clipLeft = inner.left + pop.clientLeft;
    const clipRight = clipLeft + pop.clientWidth;
    const rings = [days[0], days[6], days[days.length - 7], days[days.length - 1]].map((n) => {
      n.focus();
      const cs = getComputedStyle(n);
      const ring = cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth) + Math.max(0, parseFloat(cs.outlineOffset));
      const r = n.getBoundingClientRect();
      return { ring, left: r.left - ring - clipLeft, right: clipRight - r.right - ring, bottom: Math.min(inner.bottom - pop.clientTop, innerHeight) - r.bottom - ring };
    });
    return { top: box.top, bottom: box.bottom, vh: innerHeight, weeks: days.length / 7, cut, rings, surface: light(getComputedStyle(pop).backgroundColor), ink: light(getComputedStyle(days[0]).color) };
  });

  for (const engine of ['chromium', 'webkit']) {
    for (const [field, theme] of [['Due', 'dark'], ['Window', 'light']]) {
      test(`on a phone held sideways the ${field} popover fits the 390 px tall screen and scrolls to its last day row and footer (${engine}, ${theme}, Issue #1855)`, async (t) => {
        const page = await sideways(engine, field, theme);
        if (!page) return;
        try {
          await page.keyboard.press('Tab');
          const m = await fit(page);
          t.diagnostic(`popover [${m.top}, ${m.bottom}] of ${m.vh}; edge day cells ${JSON.stringify(m.rings)}`);
          assert.ok(theme === 'dark' ? m.surface < m.ink : m.surface > m.ink, `the ${theme} theme paints the popover: surface ${m.surface.toFixed(2)}, day number ${m.ink.toFixed(2)}`);
          assert.ok(m.top >= 0 && m.bottom <= m.vh, `the popover [${m.top}, ${m.bottom}] sits inside the ${m.vh} px tall screen`);
          assert.deepEqual(m.cut, [], 'scrolled to its end, the popover shows every day number and footer link whole');
          assert.ok(m.rings.every((r) => Math.min(r.left, r.right, r.bottom) + r.ring >= 4 && Math.min(r.left, r.right, r.bottom) >= 0), `every edge day cell keeps room for its focus ring inside the scroll box: ${JSON.stringify(m.rings)}`);
        } finally { await page.close(); }
      });

      test(`stepping from a five-row month to a six-row month keeps the ${field} popover inside a phone held sideways (${engine}, ${theme}, Issue #1855)`, async (t) => {
        const page = await sideways(engine, field, theme);
        if (!page) return;
        try {
          const before = await page.evaluate(() => {
            const box = document.querySelector('.date-pop').getBoundingClientRect();
            return { top: box.top, bottom: box.bottom, weeks: document.querySelectorAll('.date-pop .date-day').length / 7 };
          });
          assert.equal(before.weeks, 5, 'September 2026 draws five week rows');
          await page.locator('.date-pop .date-pop-arrow[aria-label="Previous month"]').tap();
          await page.locator('.date-pop .date-pop-title', { hasText: 'August' }).waitFor();
          await atRest(page.locator('.date-pop'));
          const m = await fit(page);
          t.diagnostic(`five rows [${before.top}, ${before.bottom}], six rows [${m.top}, ${m.bottom}] of ${m.vh}`);
          assert.equal(m.weeks, 6, 'August 2026 draws six week rows');
          assert.ok(m.top >= 0 && m.bottom <= m.vh, `after the step the popover [${m.top}, ${m.bottom}] sits inside the ${m.vh} px tall screen; it opened at [${before.top}, ${before.bottom}]`);
          assert.deepEqual(m.cut, [], 'scrolled to its end, the six-row month shows every day number and footer link whole');
        } finally { await page.close(); }
      });
    }
  }
}
