import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { inkOn } from './lib/contrast.mjs';

const BLOCKS = {
  'inline math': { md: 'Area $x_1^2\\,dx$ here, for $939 and $5.', drawn: '.wv-math .katex', count: 1, find: 'x_1', put: 'y_2' },
  'block math': { md: '$$\n\\frac{a}{b}\n= c_1 \\\\\n- d\n\n$$', drawn: '.wv-math-block .katex-display', count: 1, find: 'c_1', put: 'c_9' },
  callout: { md: '> [!WARNING]\n> Mind the gap.\n>\n> - one', drawn: '.wv-callout.hue-amber .wv-callout-name', count: 1, find: 'WARNING', put: 'TIP', becomes: '.wv-callout.hue-green .wv-callout-name' },
  'titled callout': { md: '> [!note] Read me *first*\n> Body.', drawn: '.wv-callout.hue-blue .wv-callout-name', count: 1, find: 'note', put: 'CAUTION', becomes: '.wv-callout.hue-red .wv-callout-name' },
  footnote: { md: 'Text[^long] with[^2] notes[^gone].\n\n[^long]: The first note.\n\n[^2]: second', drawn: '.wv-note', count: 4, find: '[^2] notes', put: '[^long] notes', becomes: '.wv-note' },
  'inline HTML': { md: 'Press <kbd>K</kbd> and H<sub>2</sub>O, not <style> or <workspace>.', drawn: 'kbd.wv-tag, sub.wv-tag', count: 2, find: 'K', put: 'J' },
};

for (const engine of ['chromium', 'webkit']) {
  let tableRef;
  const s = await launch(`tiptap drawn text (${engine})`, (weave) => {
    weave.createSpace({ name: 'Scratch' });
    tableRef = weave.createTable({ space: 'Scratch', name: 'Note' });
  }, { engine });
  if (!s) continue;
  const { base, browser, weave } = s;
  const ROOT = '.wv-tiptap .ProseMirror[contenteditable="true"]';

  async function open(doc, { viewport = { width: 1280, height: 900 }, colorScheme = 'light' } = {}) {
    const e = weave.createEntity(tableRef, { name: 'Drawn' });
    weave.setDoc(e.id, doc, 'Description');
    const page = await browser.newPage({ viewport, colorScheme });
    await page.addInitScript(() => localStorage.setItem('weave.editor', 'tiptap'));
    const writes = [];
    const fetched = [];
    page.on('request', (r) => {
      if (r.method() === 'PUT' && r.url().endsWith('/doc')) writes.push(r.postDataJSON().doc);
      fetched.push(new URL(r.url()).pathname);
    });
    await page.goto(`${base}/#/entity/${e.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(ROOT, { timeout: 30000 });
    return { page, writes, fetched, stored: () => weave.readEntity(e.id).docs.Description };
  }
  const flush = (page) => page.evaluate(async () => { document.activeElement.blur(); await window.__weaveFlushDocSaves(); });
  const drawnCount = (page, sel, n) => page.waitForFunction(([q, want]) => [...document.querySelectorAll(`.wv-tiptap :is(${q})`)].filter((x) => x.getClientRects().length).length === want, [sel, n], { timeout: 20000 });

  for (const [name, { md, drawn, count, find, put, becomes }] of Object.entries(BLOCKS)) {
    const doc = `Before it.\n\n${md}\n\nAfter it.\n`;
    test(`${engine}: ${name} draws, and opening, clicking away and editing nearby leave its source alone (Issue #1881)`, async () => {
      const { page, writes, stored } = await open(doc);
      try {
        await drawnCount(page, drawn, count);
        await page.locator(`${ROOT} > p`, { hasText: 'Before it.' }).click();
        await flush(page);
        assert.deepEqual(writes, [], 'opening and clicking away save nothing');
        await page.locator(`${ROOT} > p`, { hasText: 'After it.' }).click();
        await page.keyboard.press('End');
        await page.keyboard.type(' Edited.');
        await flush(page);
        assert.equal(stored(), doc.replace('After it.', 'After it. Edited.'));
        await drawnCount(page, drawn, count);
      } finally { await page.close(); }
    });

    test(`${engine}: a click on drawn ${name} shows its source to edit, and leaving draws it again (Issue #1881)`, async () => {
      const { page, writes, stored } = await open(doc);
      try {
        await drawnCount(page, drawn, count);
        const at = name === 'footnote' ? 1 : 0;
        await page.locator(`.wv-tiptap :is(${drawn})`).nth(at).click();
        await drawnCount(page, drawn, count - 1);
        await page.evaluate(([from, to]) => {
          const tt = [...window.__weaveEditors][0].tiptap;
          let spot = 0;
          tt.state.doc.descendants((n, pos) => { if (!spot && n.isTextblock && n.textContent.includes(from)) spot = pos + 1 + n.textContent.indexOf(from); });
          tt.commands.setTextSelection({ from: spot, to: spot + to });
        }, [find, find.length]);
        await page.keyboard.type(put);
        await page.locator(`${ROOT} > p`, { hasText: 'After it.' }).click();
        await drawnCount(page, becomes ?? drawn, count);
        await flush(page);
        assert.equal(writes.at(-1), stored());
        assert.equal(stored(), doc.replace(find, put));
      } finally { await page.close(); }
    });
  }

  test(`${engine}: math wakes no renderer in a document that has none, and hostile TeX stays inert (Issue #1881)`, async () => {
    const plain = await open('It costs $939 or $1,200 today, `$x$`, and a $HOME path.\n');
    try { assert.deepEqual(plain.fetched.filter((p) => /katex/.test(p)), []); } finally { await plain.page.close(); }
    const { page } = await open('Try $\\href{javascript:window.__fired=1}{x_1}$ and $\\frac{a$ and $\\includegraphics{https://evil.invalid/x.png}$ end.\n');
    try {
      await drawnCount(page, '.wv-math', 3);
      const seen = await page.evaluate(() => ({ links: document.querySelectorAll('.wv-math a[href]').length, imgs: document.querySelectorAll('.wv-math img').length, fired: window.__fired }));
      assert.deepEqual(seen, { links: 0, imgs: 0, fired: undefined });
    } finally { await page.close(); }
  });

  test(`${engine}: a document that opens on drawn math shows the drawing until someone puts the caret there (Issue #1881)`, async () => {
    const { page } = await open('$x_1$ opens the note.\n');
    try { await drawnCount(page, '.wv-math', 1); } finally { await page.close(); }
  });

  test(`${engine}: a footnote mark carries the note and both ends share its number (Issue #1881)`, async () => {
    const { page } = await open('A[^b] B[^a] C[^b].\n\n[^a]: Note *a*.\n\n[^b]: Note b.\n');
    try {
      await drawnCount(page, '.wv-note', 5);
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.wv-note')].map((n) => [n.localName, n.textContent, n.title])),
        [['sup', '1', 'Note b.'], ['sup', '2', 'Note a.'], ['sup', '1', 'Note b.'], ['span', '2.', ''], ['span', '1.', '']]);
    } finally { await page.close(); }
  });

  for (const theme of ['light', 'dark']) {
    test(`${engine}: callouts, math and footnotes read in ${theme} and fit a phone (Issue #1881)`, async () => {
      const kinds = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'].map((k) => `> [!${k}]\n> Words in ${k}.`).join('\n\n');
      const wide = `$$\n${Array.from({ length: 30 }, (_, i) => `x_{${i}}`).join(' + ')}\n$$`;
      const { page } = await open(`${kinds}\n\n${wide}\n\nSee[^1] $a_1$.\n\n[^1]: A note.\n`, { viewport: { width: 390, height: 844 }, colorScheme: theme });
      try {
        await drawnCount(page, '.wv-math-block .katex-display', 1);
        const inks = await page.evaluate(`(() => { const inkOn = ${inkOn}; return [...document.querySelectorAll('.wv-callout-name, .wv-callout p, .wv-math .katex, .wv-note')].map((n) => [n.className || n.localName, inkOn(n).ratio]); })()`);
        assert.ok(inks.length >= 14, `${inks.length} inks read`);
        for (const [what, ratio] of inks) assert.ok(ratio >= 4.5, `${what} reads at ${ratio.toFixed(2)} in ${theme}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
        assert.equal(await page.evaluate(() => document.querySelector('.wv-math-block').getBoundingClientRect().right <= innerWidth), true);
      } finally { await page.close(); }
    });
  }
}
