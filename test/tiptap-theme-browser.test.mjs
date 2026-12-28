import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { BUTTON_SIZES } from '../public/button-sizes.js';

let tableRef;
const s = await launch('tiptap editor theme', (weave) => {
  weave.createSpace({ name: 'Scratch' });
  tableRef = weave.createTable({ space: 'Scratch', name: 'Note' });
});

if (s) {
  const { base, browser, weave } = s;
  const SURFACE = '.wv-tiptap .ProseMirror[contenteditable="true"]';

  for (const theme of ['light', 'dark']) {
    test(`the Tiptap editor paints with weave's own tokens (${theme})`, async () => {
      const e = weave.createEntity(tableRef, { name: `Theme ${theme}` });
      weave.setDoc(e.id, 'Plain words.\n\n> A quote.', 'Description');
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      try {
        await page.addInitScript(() => localStorage.setItem('weave.editor', 'tiptap'));
        await page.goto(`${base}/#/entity/${e.id}`, { waitUntil: 'networkidle' });
        await page.waitForSelector(SURFACE, { timeout: 30000 });
        await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
        const paint = await page.evaluate(() => {
          const probe = (v) => {
            const d = document.createElement('div');
            d.style.color = `var(${v})`;
            document.body.append(d);
            const c = getComputedStyle(d).color;
            d.remove();
            return c;
          };
          const p = document.querySelector('.wv-tiptap .ProseMirror p');
          const box = document.querySelector('.wv-tiptap');
          return {
            text: getComputedStyle(p).color,
            body: probe('--tblr-body-color'),
            background: getComputedStyle(box).backgroundColor,
            font: getComputedStyle(p).fontFamily,
            bodyFont: getComputedStyle(document.body).fontFamily,
          };
        });
        assert.equal(paint.text, paint.body, 'document text uses the theme body colour');
        assert.ok(['rgba(0, 0, 0, 0)', 'transparent'].includes(paint.background), `the editor lets the panel show through, got ${paint.background}`);
        assert.equal(paint.font, paint.bodyFont, 'document text uses weave\'s font');
      } finally { await page.close(); }
    });
    test(`the focused Tiptap document draws no focus ring around the whole editor (${theme}, Issue #2019)`, async () => {
      const e = weave.createEntity(tableRef, { name: `Focus ${theme}` });
      weave.setDoc(e.id, 'Plain words.', 'Description');
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await page.addInitScript(() => localStorage.setItem('weave.editor', 'tiptap'));
        await page.goto(`${base}/#/entity/${e.id}`, { waitUntil: 'networkidle' });
        await page.waitForSelector(SURFACE, { timeout: 30000 });
        await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
        await page.locator(`${SURFACE} p`).first().click();
        const ring = await page.locator(SURFACE).evaluate((n) => ({ focused: n.matches(':focus-visible'), style: getComputedStyle(n).outlineStyle, width: getComputedStyle(n).outlineWidth }));
        assert.ok(ring.focused, 'the document has keyboard focus');
        assert.equal(ring.style, 'none', `no outline around the document, got ${ring.style} ${ring.width}`);
      } finally { await page.close(); }
    });
  }
  test('a code block paints its keyword, string and number with the theme syntax tokens, a lighter set in dark (Issue #2067)', async () => {
    const e = weave.createEntity(tableRef, { name: 'Syntax' });
    weave.setDoc(e.id, "```js\nconst word = 'hi' + 42;\n```", 'Description');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.addInitScript(() => localStorage.setItem('weave.editor', 'tiptap'));
      await page.goto(`${base}/#/entity/${e.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector(`${SURFACE} pre .hljs-number`, { timeout: 30000 });
      const read = (theme) => page.evaluate((t) => {
        document.documentElement.setAttribute('data-bs-theme', t);
        const probe = (v) => {
          const d = document.createElement('div');
          d.style.color = `var(${v})`;
          document.body.append(d);
          const c = getComputedStyle(d).color;
          d.remove();
          return c;
        };
        const paint = (cls) => getComputedStyle(document.querySelector(`.wv-tiptap pre .${cls}`)).color;
        return {
          keyword: [paint('hljs-keyword'), probe('--wv-code-keyword')],
          string: [paint('hljs-string'), probe('--wv-code-string')],
          number: [paint('hljs-number'), probe('--wv-code-number')],
          body: probe('--tblr-body-color'),
        };
      }, theme);
      const light = await read('light');
      const dark = await read('dark');
      for (const kind of ['keyword', 'string', 'number']) {
        assert.equal(dark[kind][0], dark[kind][1], `dark ${kind} paints its token, got ${dark[kind][0]}`);
        assert.equal(light[kind][0], light[kind][1], `light ${kind} paints its token, got ${light[kind][0]}`);
        assert.notEqual(dark[kind][0], dark.body, `dark ${kind} is coloured, not body text`);
        assert.notEqual(dark[kind][0], light[kind][0], `the ${kind} colour changes with the theme`);
      }
    } finally { await page.close(); }
  });
  test('the drag handle takes a height from the Buttons table and lines up with the first line of each block type (Issue #2068)', async () => {
    const e = weave.createEntity(tableRef, { name: 'Grip' });
    weave.setDoc(e.id, '## A heading\n\nA paragraph of words.\n\n- a list item\n\n> A quote.', 'Description');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.addInitScript(() => localStorage.setItem('weave.editor', 'tiptap'));
      await page.goto(`${base}/#/entity/${e.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector(SURFACE, { timeout: 30000 });
      const heights = BUTTON_SIZES.map((r) => r.height);
      for (const block of ['h2', 'p', 'ul', 'blockquote']) {
        const target = page.locator(`${SURFACE} > ${block}`).first();
        await target.hover({ position: { x: 40, y: 4 } });
        await page.waitForFunction(() => {
          const g = document.querySelector('.wv-tiptap .wv-drag');
          return g && getComputedStyle(g.parentElement).visibility !== 'hidden' && g.getBoundingClientRect().height > 0;
        });
        const box = await page.evaluate((sel) => {
          const g = document.querySelector('.wv-tiptap .wv-drag');
          const walker = document.createTreeWalker(document.querySelector(sel), NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.data.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) });
          const text = walker.nextNode();
          const range = document.createRange();
          range.setStart(text, 0);
          range.setEnd(text, 1);
          const line = range.getClientRects()[0];
          const r = g.getBoundingClientRect();
          const pad = parseFloat(getComputedStyle(document.querySelector(sel)).paddingTop);
          return { height: parseFloat(getComputedStyle(g).height), width: parseFloat(getComputedStyle(g).width), mid: r.top + r.height / 2, line: line.top + line.height / 2 - pad };
        }, `${SURFACE} > ${block}`);
        assert.ok(heights.includes(box.height), `${block}: the handle is ${box.height}px tall, a Buttons table height is one of ${heights.join(', ')}`);
        assert.equal(box.width % 4, 0, `${block}: the handle is ${box.width}px wide, on the 4px grid`);
        assert.ok(Math.abs(box.mid - box.line) <= 3, `${block}: the handle centre ${box.mid.toFixed(1)} sits within 3px of the first line centre, less the block's top padding, ${box.line.toFixed(1)}`);
      }
    } finally { await page.close(); }
  });
  for (const theme of ['light', 'dark']) {
    test(`the selected slash menu row wears the picker's fill and no edge (${theme}, Issue #2045)`, async () => {
      const e = weave.createEntity(tableRef, { name: `Slash ${theme}` });
      weave.setDoc(e.id, 'Plain words.', 'Description');
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      try {
        await page.addInitScript(() => localStorage.setItem('weave.editor', 'tiptap'));
        await page.goto(`${base}/#/entity/${e.id}`, { waitUntil: 'networkidle' });
        await page.waitForSelector(SURFACE, { timeout: 30000 });
        await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
        await page.click(`${SURFACE} p`);
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        await page.keyboard.type('/');
        await page.waitForSelector('.wv-slash-row.on');
        const paint = await page.evaluate(() => {
          const probe = document.createElement('div');
          probe.className = 'picker-row active';
          document.body.append(probe);
          const picker = getComputedStyle(probe).backgroundColor;
          probe.remove();
          const row = getComputedStyle(document.querySelector('.wv-slash-row.on'));
          return { picker, fill: row.backgroundColor, shadow: row.boxShadow };
        });
        assert.equal(paint.shadow, 'none', 'the selected row draws no edge');
        assert.equal(paint.fill, paint.picker, 'the selected row wears the fill a picker row wears');
        assert.ok(!['rgba(0, 0, 0, 0)', 'transparent'].includes(paint.fill), 'and that fill can be seen');
      } finally { await page.close(); }
    });
  }
  for (const theme of ['light', 'dark']) {
    test(`an active bubble toolbar button wears the picker's fill (${theme}, Issue #2069)`, async () => {
      const e = weave.createEntity(tableRef, { name: `Bubble ${theme}` });
      weave.setDoc(e.id, 'Make this **bold** now.', 'Description');
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      try {
        await page.addInitScript(() => localStorage.setItem('weave.editor', 'tiptap'));
        await page.goto(`${base}/#/entity/${e.id}`, { waitUntil: 'networkidle' });
        await page.waitForSelector(SURFACE, { timeout: 30000 });
        await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
        await page.click(`${SURFACE} p`);
        await page.evaluate(() => {
          const tt = [...window.__weaveEditors][0].tiptap;
          let at = 0;
          tt.state.doc.descendants((n, pos) => { if (n.isText && n.text === 'bold') at = pos; });
          tt.chain().focus().setTextSelection({ from: at, to: at + 4 }).run();
        });
        await page.waitForSelector('.wv-bubble-btn.on', { state: 'visible', timeout: 5000 });
        const paint = await page.evaluate(() => {
          const probe = document.createElement('div');
          probe.className = 'picker-row active';
          document.body.append(probe);
          const picker = getComputedStyle(probe).backgroundColor;
          probe.remove();
          const on = document.querySelector('.wv-bubble-btn.on');
          on.style.transition = 'none';
          return { picker, fill: getComputedStyle(on).backgroundColor };
        });
        assert.equal(paint.fill, paint.picker, 'the active button wears the fill a picker row wears');
        assert.ok(!['rgba(0, 0, 0, 0)', 'transparent'].includes(paint.fill), 'and that fill can be seen');
      } finally { await page.close(); }
    });
  }
}
