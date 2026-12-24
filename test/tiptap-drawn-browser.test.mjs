import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

const HTML_FRAME_SANDBOX = 'allow-scripts allow-popups';
const SVG = 'svg[id^="wv-mmd"]';
const VIEWER = '<iframe class="wv-file" src="/api/files/0123abcd" title="a.pdf"></iframe>';
const DIAGRAM = '```mermaid\ngraph TD\n  A[Start] --> B[Finish]\n```';
const TABLE = '<table><tr><td>Cell one</td><td><b>Cell two</b></td></tr></table>';
const FOLD = '<details><summary>More</summary><p>Folded words</p></details>';

const BLOCKS = {
  viewer: { md: VIEWER, drawn: 'iframe.wv-file', find: 'a.pdf', put: 'b.pdf' },
  diagram: { md: DIAGRAM, drawn: SVG, find: 'Finish', put: 'Done' },
  html: { md: TABLE, drawn: 'td b', find: 'Cell two', put: 'Cell 2' },
  fold: { md: FOLD, drawn: 'details > summary', find: 'Folded', put: 'Hidden' },
};

const HOSTILE = [
  '<div><img class="hostile" src="/missing.png" onerror="window.__fired = 1"><script>window.__fired = 2</script></div>',
  '<div class="styled" id="main" name="dock" style="position:fixed;inset:0">Cover<style>body { display: none }</style></div>',
  '<p class="linked"><a class="js" href="javascript:window.__fired=3">script link</a> <a class="ent" href="java&#10;script:window.__fired=4">entity link</a></p>',
  '<div class="heads"><base href="https://evil.invalid/"><link rel="stylesheet" href="https://evil.invalid/x.css"><meta http-equiv="refresh" content="0;url=https://evil.invalid/">heads</div>',
  '<div class="plugged"><object data="javascript:window.__fired=5"></object><embed src="https://evil.invalid/x">plugged</div>',
  '<div class="folded"><details open ontoggle="window.__fired = 6"><summary>toggled</summary></details></div>',
  '<div class="vector"><svg onload="window.__fired = 7"><a xlink:href="javascript:window.__fired=8"><text>vector</text></a></svg></div>',
  '<iframe class="same" src="/leak.html"></iframe>',
  '<iframe class="foreign" src="https://frame.invalid/" allow="camera *" sandbox="allow-scripts allow-same-origin"></iframe>',
  '<iframe class="doc" srcdoc="<script>parent.__fired = 9</script>"></iframe>',
  '<iframe class="wv-file" src="/api/files/0123abcd?x=/../../leak.html" title="not a bare file"></iframe>',
  VIEWER,
].join('\n\n');

for (const engine of ['chromium', 'webkit']) {
  let tableRef;
  const s = await launch(`tiptap drawn blocks (${engine})`, (weave) => {
    weave.createSpace({ name: 'Scratch' });
    tableRef = weave.createTable({ space: 'Scratch', name: 'Note' });
  }, { engine });
  if (!s) continue;
  const { base, browser, weave } = s;
  const ROOT = '.wv-tiptap .ProseMirror[contenteditable="true"]';

  async function open(doc, { viewport = { width: 1280, height: 900 }, colorScheme = 'light', editor = 'tiptap' } = {}) {
    const e = weave.createEntity(tableRef, { name: 'Drawn' });
    weave.setDoc(e.id, doc, 'Description');
    const page = await browser.newPage({ viewport, colorScheme });
    await page.addInitScript((kind) => localStorage.setItem('weave.editor', kind), editor);
    await page.route('**/leak.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><script>try { parent.__leaked = true; } catch {}</script>' }));
    await page.route('**/api/files/0123abcd', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><p>file</p>' }));
    const writes = [];
    const fetched = [];
    page.on('request', (r) => {
      if (r.method() === 'PUT' && r.url().endsWith('/doc')) writes.push(r.postDataJSON().doc);
      fetched.push(new URL(r.url()).pathname);
    });
    await page.goto(`${base}/#/entity/${e.id}`, { waitUntil: 'networkidle' });
    if (editor === 'tiptap') await page.waitForSelector(ROOT, { timeout: 30000 });
    return { page, writes, fetched, stored: () => weave.readEntity(e.id).docs.Description };
  }
  const flush = (page) => page.evaluate(async () => { document.activeElement.blur(); await window.__weaveFlushDocSaves(); });
  const view = (page, sel = '') => page.locator(`.wv-tiptap .wv-drawn-view ${sel}`.trim());

  for (const [name, { md, drawn, find, put }] of Object.entries(BLOCKS)) {
    test(`${engine}: a ${name} block draws, and opening, clicking away and editing nearby leave its source alone (Issue #1881)`, async () => {
      const doc = `Before it.\n\n${md}\n\nAfter it.\n`;
      const { page, writes, stored } = await open(doc);
      try {
        await view(page, drawn).first().waitFor({ timeout: 20000 });
        assert.equal(await page.locator('.wv-tiptap .wv-drawn-src').isVisible(), false, 'the source is out of sight');
        await page.locator(`${ROOT} > p`, { hasText: 'Before it.' }).click();
        await flush(page);
        assert.deepEqual(writes, [], 'opening and clicking away save nothing');
        assert.equal(stored(), doc);
        await page.locator(`${ROOT} > p`, { hasText: 'After it.' }).click();
        await page.keyboard.press('End');
        await page.keyboard.type(' Edited.');
        await flush(page);
        assert.equal(stored(), doc.replace('After it.', 'After it. Edited.'));
        assert.equal(await view(page, drawn).first().isVisible(), true, 'the drawing survives the edit');
      } finally { await page.close(); }
    });

    test(`${engine}: the source of a ${name} block opens from its button, edits in place and draws again (Issue #1881)`, async () => {
      const doc = `Before it.\n\n${md}\n\nAfter it.\n`;
      const { page, stored } = await open(doc);
      try {
        await view(page, drawn).first().waitFor({ timeout: 20000 });
        await page.locator('.wv-tiptap .wv-drawn').hover();
        await page.getByRole('button', { name: 'Edit source' }).click();
        await page.locator('.wv-tiptap .wv-drawn-src').waitFor({ state: 'visible' });
        await page.evaluate(([from, to]) => {
          const tt = [...window.__weaveEditors][0].tiptap;
          let at = 0;
          tt.state.doc.descendants((n, pos) => { if (n.isText && n.text.includes(from)) at = pos + n.text.indexOf(from); });
          tt.commands.setTextSelection({ from: at, to: at + from.length });
          return to;
        }, [find, put]);
        await page.keyboard.type(put);
        await page.locator(`${ROOT} > p`, { hasText: 'After it.' }).click();
        await view(page, drawn).first().waitFor({ timeout: 20000 });
        assert.equal(await page.locator('.wv-tiptap .wv-drawn-src').isVisible(), false, 'leaving the block hides its source');
        await flush(page);
        assert.equal(stored(), doc.replace(find, put));
      } finally { await page.close(); }
    });
  }

  test(`${engine}: the button closes the source it opened, and a block with nothing to draw keeps its source in sight (Issue #1881)`, async () => {
    const { page, writes } = await open(`Before it.\n\n${TABLE}\n\n<!-- a note -->\n\n</details>\n\nAfter it.\n`);
    try {
      await view(page, 'td b').waitFor({ timeout: 20000 });
      assert.deepEqual(await page.locator('.wv-tiptap .wv-drawn-src:visible').allTextContents(), ['<!-- a note -->', '</details>']);
      await page.locator('.wv-tiptap .wv-drawn').first().hover();
      const button = page.locator('.wv-tiptap .wv-drawn').first().getByRole('button');
      await button.click();
      await page.locator('.wv-tiptap .doc-code-raw[aria-pressed="true"]').waitFor();
      await button.click();
      await view(page, 'td b').waitFor();
      assert.equal(await page.locator('.wv-tiptap .doc-code-raw[aria-pressed="true"]').count(), 0);
      await flush(page);
      assert.deepEqual(writes, []);
    } finally { await page.close(); }
  });

  test(`${engine}: a link in a drawn block opens in its own tab and never moves the page (Issue #1881)`, async () => {
    const { page } = await open('```mermaid\ngraph TD\n  A[Go] --> B\n  click A href "https://frame.invalid/diagram"\n```\n\n<p>See <a class="out" href="https://frame.invalid/html">outside</a> or <a class="in" href="#/activity">inside</a></p>\n');
    try {
      await page.evaluate(() => { window.opened = []; window.open = (...a) => { window.opened.push(a); return null; }; });
      const at = page.url();
      await view(page, `${SVG} a`).first().click();
      await view(page, 'a.out').click();
      await view(page, 'a.in').click();
      assert.deepEqual(await page.evaluate(() => window.opened), [['https://frame.invalid/diagram', '_blank', 'noopener'], ['https://frame.invalid/html', '_blank', 'noopener']]);
      assert.equal(page.url(), at);
    } finally { await page.close(); }
  });

  test(`${engine}: a press on a drawing that opens the document leaves it drawn, and typing then lands nowhere in its source (Issue #1881)`, async () => {
    const { page, writes } = await open(`${FOLD}\n`);
    try {
      await view(page, 'summary').click();
      await view(page, 'details[open]').waitFor();
      await page.keyboard.type('stray');
      assert.equal(await page.locator('.wv-tiptap .wv-drawn-src').isVisible(), false);
      await flush(page);
      assert.deepEqual(writes, []);
    } finally { await page.close(); }
  });

  test(`${engine}: Show as link on a file viewer swaps it for a plain link (Issue #1881)`, async () => {
    const { page, stored } = await open(`Before it.\n\n${VIEWER}\n\nAfter it.\n`);
    try {
      await view(page, 'iframe.wv-file').hover();
      await page.getByRole('button', { name: 'Show as link' }).click();
      await page.locator(`${ROOT} a`, { hasText: 'a.pdf' }).waitFor();
      await flush(page);
      assert.equal(stored(), 'Before it.\n\n[a.pdf](/api/files/0123abcd)\n\nAfter it.\n');
    } finally { await page.close(); }
  });

  test(`${engine}: a hostile block stays inert, and every frame but a bare file viewer runs sandboxed (Issue #1881)`, async () => {
    const { page, writes, stored } = await open(HOSTILE);
    try {
      await view(page, '.linked').waitFor({ timeout: 20000 });
      await page.waitForFunction(() => document.querySelector('.wv-drawn-view img.hostile')?.complete);
      await view(page, 'a.js').click();
      await view(page, 'a.ent').click();
      await page.waitForTimeout(400);
      const seen = await page.evaluate(() => {
        const nodes = [...document.querySelectorAll('.wv-drawn-view *')];
        return {
          fired: window.__fired, leaked: window.__leaked, base: document.baseURI, body: getComputedStyle(document.body).display,
          handlers: nodes.flatMap((n) => [...n.attributes].filter((a) => /^on|^srcdoc$|^formaction$/i.test(a.name) || /^\s*javascript:/i.test(a.value)).map((a) => `${n.tagName}.${a.name}`)),
          named: nodes.filter((n) => n.id || n.getAttribute('name')).length,
          banned: nodes.map((n) => n.localName).filter((t) => ['script', 'style', 'link', 'meta', 'base', 'object', 'embed', 'template'].includes(t)),
          frames: Object.fromEntries([...document.querySelectorAll('.wv-drawn-view iframe')].map((f) => [f.title || f.className, [f.getAttribute('sandbox'), f.getAttribute('allow')]])),
          cover: document.querySelector('.wv-drawn-view .styled').getBoundingClientRect().height < innerHeight / 2,
        };
      });
      assert.equal(seen.fired, undefined, 'no handler or script ran');
      assert.equal(seen.leaked, undefined, 'the framed page never reached the editor window');
      assert.equal(seen.base, page.url(), 'the document base is the page');
      assert.notEqual(seen.body, 'none', 'no stylesheet reached the page');
      assert.deepEqual(seen.handlers, []);
      assert.equal(seen.named, 0, 'no id or name can shadow the app');
      assert.deepEqual(seen.banned, []);
      assert.equal(seen.cover, true, 'a fixed block stays inside its own frame');
      assert.deepEqual(seen.frames, {
        same: [HTML_FRAME_SANDBOX, null], foreign: [HTML_FRAME_SANDBOX, null], doc: [HTML_FRAME_SANDBOX, null],
        'not a bare file': [HTML_FRAME_SANDBOX, null], 'a.pdf': [null, null],
      });
      await flush(page);
      assert.deepEqual(writes, []);
      assert.equal(stored(), HOSTILE);
    } finally { await page.close(); }
  });

  test(`${engine}: a renderer is fetched only by a document that needs it (Issue #1881)`, async () => {
    const heavy = (fetched) => fetched.filter((p) => /mermaid|lute|katex/.test(p));
    const plain = await open('Just words, a `span` and\n\n```js\nlet a = 1;\n```\n');
    try { assert.deepEqual(heavy(plain.fetched), []); } finally { await plain.page.close(); }
    const file = await open(`${VIEWER}\n`);
    try {
      await view(file.page, 'iframe.wv-file').waitFor();
      assert.deepEqual(heavy(file.fetched), [], 'a file viewer needs no renderer');
    } finally { await file.page.close(); }
    const drawn = await open(`${DIAGRAM}\n`);
    try {
      await view(drawn.page, SVG).waitFor({ timeout: 20000 });
      assert.deepEqual(heavy(drawn.fetched), ['/vendor/mermaid.min.js']);
    } finally { await drawn.page.close(); }
  });

  test(`${engine}: a diagram that does not parse shows its source, raises no page error and leaves nothing behind (Issue #1881)`, async () => {
    const { page } = await open('```mermaid\ngraph TD\n  A --\n```\n\nAfter it.\n');
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.locator('.wv-tiptap .wv-undrawn .wv-drawn-src').waitFor({ state: 'visible', timeout: 20000 });
      assert.deepEqual(errors, []);
      assert.equal(await page.evaluate(() => document.querySelectorAll('body > [id^="d"] svg, body > svg[id^="wv-mmd"]').length), 0);
    } finally { await page.close(); }
  });

  test(`${engine}: a read-only document draws its blocks and offers no source button (Issue #1881)`, async () => {
    const { page } = await open('hello\n');
    try {
      await page.evaluate((md) => {
        const host = document.querySelector('.doc-editor');
        const box = document.createElement('div');
        box.className = 'doc-editor frozen';
        host.after(box);
        mountTiptapEditor(box, { value: md, onInput() {}, readOnly: true });
      }, `${TABLE}\n`);
      await page.locator('.frozen .wv-drawn-view td b').waitFor({ timeout: 20000 });
      assert.equal(await page.locator('.frozen').getByRole('button', { name: 'Edit source' }).count(), 0);
    } finally { await page.close(); }
  });

  for (const theme of ['light', 'dark']) {
    test(`${engine}: drawn blocks wear the ${theme} theme and fit a phone (Issue #1881)`, async () => {
      const wide = `<table><tr>${Array.from({ length: 30 }, (_, i) => `<td>Column ${i}</td>`).join('')}</tr></table>`;
      const { page } = await open(`${DIAGRAM}\n\n${wide}\n\n${VIEWER}\n`, { viewport: { width: 390, height: 844 }, colorScheme: theme });
      try {
        await view(page, SVG).waitFor({ timeout: 20000 });
        await view(page, 'td').first().waitFor({ timeout: 20000 });
        const look = await page.evaluate(() => {
          const light = (css) => { const [r, g, b] = css.match(/[\d.]+/g).map(Number); return (r + g + b) / 3 > 127; };
          const label = document.querySelector('.wv-drawn-view svg[id^="wv-mmd"] .nodeLabel p, .wv-drawn-view svg[id^="wv-mmd"] .nodeLabel, .wv-drawn-view svg[id^="wv-mmd"] text');
          return {
            shape: light(getComputedStyle(document.querySelector('.wv-drawn-view svg[id^="wv-mmd"] .node rect')).fill),
            label: light(getComputedStyle(label).color),
            cell: light(getComputedStyle(document.querySelector('.wv-drawn-view td')).color),
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            wide: [...document.querySelectorAll('.wv-drawn')].filter((n) => n.getBoundingClientRect().right > innerWidth + 1).length,
          };
        });
        assert.deepEqual(look, { shape: theme === 'light', label: theme === 'dark', cell: theme === 'dark', overflow: 0, wide: 0 });
      } finally { await page.close(); }
    });
  }

  test(`${engine}: a diagram redraws when the theme changes (Issue #1881)`, async () => {
    const { page } = await open(`${DIAGRAM}\n`);
    try {
      await view(page, SVG).waitFor({ timeout: 20000 });
      const fill = () => page.evaluate(() => getComputedStyle(document.querySelector('.wv-drawn-view svg[id^="wv-mmd"] .node rect')).fill);
      const before = await fill();
      await page.evaluate(() => { document.documentElement.dataset.bsTheme = 'dark'; retheme(); });
      await page.waitForFunction((was) => { const n = document.querySelector('.wv-drawn-view svg[id^="wv-mmd"] .node rect'); return n && getComputedStyle(n).fill !== was; }, before, { timeout: 10000 });
    } finally { await page.close(); }
  });
}
