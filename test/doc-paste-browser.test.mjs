import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, addDocument } from './lib/browser.mjs';

for (const engine of ['chromium', 'webkit']) {
  let table;
  const s = await launch(`a pasted list line joins the bullet under the caret in ${engine}`, (weave) => {
    weave.createSpace({ name: 'Work' });
    table = weave.createTable({ space: 'Work', name: 'Note' });
  }, { engine, editor: 'vditor' });

  if (s) {
    const { browser, base, weave } = s;
    let n = 0;

    const open = async (doc) => {
      const id = weave.createEntity(table, { name: `Row ${++n}`, doc }).id;
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'networkidle' });
      if (!doc) await addDocument(page);
      const surface = page.locator('.doc-section[data-doc-field="Description"] .vditor-ir [contenteditable="true"]');
      await surface.waitFor();
      return { id, page, surface };
    };

    const saved = async (page, surface, id, want) => {
      await surface.evaluate((node) => node.blur());
      await page.evaluate(() => window.__weaveFlushDocSaves());
      for (let i = 0; i < 60 && (weave.getDoc(id, 'Description') ?? '') !== want; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      return weave.getDoc(id, 'Description') ?? '';
    };

    const savedWhen = async (page, surface, id, ok) => {
      await surface.evaluate((node) => node.blur());
      await page.evaluate(() => window.__weaveFlushDocSaves());
      for (let i = 0; i < 60 && !ok(weave.getDoc(id, 'Description') ?? ''); i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      return weave.getDoc(id, 'Description') ?? '';
    };

    const item = (page, text) => page.locator('.doc-section[data-doc-field="Description"] .vditor-reset li', { hasText: text }).first();

    const paste = (surface, text, html) => surface.evaluate((node, [text, html]) => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      data.setData('text/html', html);
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [text, html]);

    test(`${engine}: one copied list line pasted into a bullet joins that bullet (Issue #1873)`, async () => {
      const { id, page, surface } = await open('- alpha bravo\n- charlie\n');
      try {
        await item(page, 'charlie').click();
        await page.keyboard.press('End');
        await paste(surface, 'bravo', '<meta charset="utf-8"><ul style="color: rgb(0, 0, 0);"><li>bravo</li></ul>');
        const want = '- alpha bravo\n- charliebravo\n';
        assert.equal(await saved(page, surface, id, want), want);
      } finally { await page.close(); }
    });

    test(`${engine}: the list markup Safari copies for a whole rendered line joins the bullet (Issue #1873)`, async () => {
      const { id, page, surface } = await open('- alpha bravo\n- charlie\n');
      try {
        await item(page, 'charlie').click();
        await page.keyboard.press('End');
        await paste(surface, 'delta echo', '<body dir="ltr"><ul style="caret-color: rgb(0, 0, 0); color: rgb(0, 0, 0); font-family: -webkit-standard; text-align: start;"><li>delta echo</li></ul></body>');
        const want = '- alpha bravo\n- charliedelta echo\n';
        assert.equal(await saved(page, surface, id, want), want);
      } finally { await page.close(); }
    });

    test(`${engine}: undo after an inline list-line paste takes the pasted text back out (Issue #1873)`, async () => {
      const { id, page, surface } = await open('- alpha bravo\n- charlie\n');
      try {
        await item(page, 'charlie').click();
        await page.keyboard.press('End');
        await paste(surface, 'bravo', '<ul><li>bravo</li></ul>');
        await item(page, 'charliebravo').waitFor();
        await page.waitForTimeout(1200);
        await page.keyboard.press('ControlOrMeta+z');
        const want = '- alpha bravo\n- charlie\n';
        assert.equal(await saved(page, surface, id, want), want);
      } finally { await page.close(); }
    });

    test(`${engine}: a whole bullet copied inside the editor and pasted at the end of another bullet joins it (Issue #1873)`, async () => {
      const { id, page, surface } = await open('- alpha bravo\n- charlie\n');
      try {
        await page.context().grantPermissions?.(['clipboard-read', 'clipboard-write']).catch(() => {});
        await item(page, 'alpha bravo').click();
        await page.evaluate(() => {
          const li = [...document.querySelectorAll('.doc-section[data-doc-field="Description"] .vditor-reset li')].find((n) => n.textContent.includes('alpha bravo'));
          const r = document.createRange();
          r.selectNodeContents(li);
          getSelection().removeAllRanges();
          getSelection().addRange(r);
        });
        await page.keyboard.press('ControlOrMeta+c');
        await page.evaluate(() => {
          const li = [...document.querySelectorAll('.doc-section[data-doc-field="Description"] .vditor-reset li')].find((n) => n.textContent === 'charlie');
          const r = document.createRange();
          r.selectNodeContents(li);
          r.collapse(false);
          getSelection().removeAllRanges();
          getSelection().addRange(r);
        });
        await page.keyboard.press('ControlOrMeta+v');
        const want = '- alpha bravo\n- charliealpha bravo\n';
        assert.equal(await saved(page, surface, id, want), want);
      } finally { await page.close(); }
    });

    if (engine === 'chromium') test(`${engine}: a whole bullet copied from a rendered list outside the editor and pasted at the end of a bullet joins it (Issue #1873)`, async () => {
      const { id, page, surface } = await open('- alpha bravo\n- charlie\n');
      try {
        await page.context().grantPermissions?.(['clipboard-read', 'clipboard-write']).catch(() => {});
        await page.evaluate(() => {
          const list = document.createElement('ul');
          list.id = 'copy-source';
          list.innerHTML = '<li>delta echo</li><li>foxtrot</li>';
          document.body.prepend(list);
          const r = document.createRange();
          r.selectNodeContents(list.firstElementChild);
          getSelection().removeAllRanges();
          getSelection().addRange(r);
        });
        await page.keyboard.press('ControlOrMeta+c');
        await page.evaluate(() => {
          document.getElementById('copy-source').remove();
          const li = [...document.querySelectorAll('.doc-section[data-doc-field="Description"] .vditor-reset li')].find((n) => n.textContent === 'charlie');
          li.closest('[contenteditable="true"]').focus();
          const r = document.createRange();
          r.selectNodeContents(li);
          r.collapse(false);
          getSelection().removeAllRanges();
          getSelection().addRange(r);
        });
        await page.keyboard.press('ControlOrMeta+v');
        const want = '- alpha bravo\n- charliedelta echo\n';
        assert.equal(await saved(page, surface, id, want), want);
      } finally { await page.close(); }
    });

    test(`${engine}: two copied list lines pasted into a bullet stay two new bullets (Issue #1873)`, async () => {
      const { id, page, surface } = await open('- alpha bravo\n- charlie\n');
      try {
        await item(page, 'charlie').click();
        await page.keyboard.press('End');
        await paste(surface, 'delta\necho', '<ul><li>delta</li><li>echo</li></ul>');
        const got = await saved(page, surface, id, '');
        assert.match(got, /^[-*] delta$/m);
        assert.match(got, /^[-*] echo$/m);
      } finally { await page.close(); }
    });

    test(`${engine}: one copied list line pasted outside a list keeps the editor's own paste (Issue #1873)`, async () => {
      const { id, page, surface } = await open('plain line\n');
      try {
        await page.locator('.doc-section[data-doc-field="Description"] .vditor-reset p', { hasText: 'plain line' }).click();
        await page.keyboard.press('End');
        await paste(surface, 'bravo', '<ul><li>bravo</li></ul>');
        const got = await saved(page, surface, id, '');
        assert.match(got, /^[-*] bravo$/m);
      } finally { await page.close(); }
    });

    const DOCS_HTML = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1a2b3c4d-7fff-1234-5678-9abcdef01234">'
      + '<h2 dir="ltr" style="line-height:1.38;margin-top:18pt;margin-bottom:6pt;"><span style="font-size:16pt;font-family:Arial,sans-serif;color:#000000;font-weight:400;">Plan</span></h2>'
      + '<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;font-weight:700;">Bold lead</span><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;font-weight:400;"> and a </span><a href="https://example.com" style="text-decoration:none;"><span style="font-size:11pt;font-family:Arial,sans-serif;color:#1155cc;font-weight:400;text-decoration:underline;">link</span></a></p>'
      + '<ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:disc;font-weight:400;" aria-level="1"><p dir="ltr" role="presentation"><span style="font-weight:400;">one</span></p></li><li dir="ltr" style="list-style-type:disc;font-weight:400;" aria-level="1"><p dir="ltr" role="presentation"><span style="font-weight:400;">two</span></p></li></ul>'
      + '<br><div dir="ltr" style="margin-left:0pt;" align="left"><table style="border:none;border-collapse:collapse;"><colgroup><col width="100"><col width="100"></colgroup><tbody>'
      + '<tr style="height:0pt"><td><p dir="ltr"><span style="font-weight:400;">a</span></p></td><td><p dir="ltr"><span style="font-weight:400;">b</span></p></td></tr>'
      + '<tr style="height:0pt"><td><p dir="ltr"><span style="font-weight:400;">1</span></p></td><td><p dir="ltr"><span style="font-weight:400;">2</span></p></td></tr>'
      + '</tbody></table></div></b>';

    test(`${engine}: a Google Docs paste saves no stray ** lines and keeps its bold (Issue #2017)`, async () => {
      const { id, page, surface } = await open('');
      try {
        await surface.click();
        await paste(surface, 'Plan\nBold lead and a link\none\ntwo\na\tb\n1\t2', DOCS_HTML);
        const got = await savedWhen(page, surface, id, (md) => md.includes('two'));
        assert.doesNotMatch(got, /^\s*\*\*\s*$/m);
        assert.match(got, /^## Plan$/m);
        assert.equal(got.trimStart().startsWith('## Plan'), true, got);
        assert.match(got, /\*\*Bold lead\*\* and a \[link\]\(https:\/\/example\.com\)/);
        assert.doesNotMatch(got, /\*\*Plan/);
        assert.match(got, /^[-*] one$/m);
        assert.match(got, /^\| *1 *\| *2 *\|$/m);
      } finally { await page.close(); }
    });

    if (engine === 'chromium') test(`${engine}: a Google Docs copy pasted with the keyboard saves no stray ** lines (Issue #2017)`, async () => {
      const { id, page, surface } = await open('');
      try {
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await surface.click();
        await page.evaluate((html) => navigator.clipboard.write([new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob(['Plan'], { type: 'text/plain' }),
        })]), DOCS_HTML);
        await page.keyboard.press('ControlOrMeta+v');
        const got = await savedWhen(page, surface, id, (md) => md.includes('two'));
        assert.doesNotMatch(got, /^\s*\*\*\s*$/m);
        assert.equal(got.trimStart().startsWith('## Plan'), true, got);
        assert.match(got, /\*\*Bold lead\*\*/);
      } finally { await page.close(); }
    });

    test(`${engine}: undo after a Google Docs paste takes the whole paste back out (Issue #2017)`, async () => {
      const { id, page, surface } = await open('keep\n');
      try {
        await page.locator('.doc-section[data-doc-field="Description"] .vditor-reset p', { hasText: 'keep' }).click();
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(1200);
        await paste(surface, 'Plan', DOCS_HTML);
        await page.locator('.doc-section[data-doc-field="Description"] .vditor-reset li', { hasText: 'two' }).waitFor();
        await page.waitForTimeout(1200);
        await page.keyboard.press('ControlOrMeta+z');
        const got = await savedWhen(page, surface, id, (md) => !md.includes('Plan'));
        assert.equal(got.includes('Plan'), false, got);
        assert.match(got, /^keep$/m);
      } finally { await page.close(); }
    });

    test(`${engine}: bold that is not a Docs wrapper still pastes as bold (Issue #2017)`, async () => {
      const { id, page, surface } = await open('');
      try {
        await surface.click();
        await paste(surface, 'loud quiet', '<p><b>loud</b> quiet</p>');
        const got = await savedWhen(page, surface, id, (md) => md.includes('quiet'));
        assert.match(got, /\*\*loud\*\* quiet/);
      } finally { await page.close(); }
    });

    const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==';
    const surfaces = {
      vditor: '.doc-section[data-doc-field="Description"] .vditor-ir [contenteditable="true"]',
      crepe: '.wv-crepe .ProseMirror[contenteditable="true"]',
      tiptap: '.wv-tiptap .ProseMirror[contenteditable="true"]',
    };
    if (engine === 'chromium') for (const [kind, sel] of Object.entries(surfaces)) {
      test(`${engine}: a png dropped into ${kind} attaches to the record once and lands as one image (Issue #2000)`, async () => {
        const id = weave.createEntity(table, { name: `Drop into ${kind}` }).id;
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        try {
          await page.addInitScript((k) => localStorage.setItem('weave.editor', k), kind);
          await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'networkidle' });
          await addDocument(page);
          await page.waitForSelector(sel, { timeout: 30000 });
          await page.click(sel);
          await page.evaluate(({ sel, png }) => {
            const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
            const data = new DataTransfer();
            data.items.add(new File([bytes], 'dot.png', { type: 'image/png' }));
            document.querySelector(sel).dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
          }, { sel, png: PNG_B64 });
          let doc = '';
          for (let i = 0; i < 60 && !/\/api\/files\//.test(doc); i++) {
            await page.evaluate(() => window.__weaveFlushDocSaves());
            doc = weave.getDoc(id, 'Description') ?? '';
            await page.waitForTimeout(100);
          }
          await page.waitForTimeout(500);
          await page.evaluate(() => window.__weaveFlushDocSaves());
          doc = weave.getDoc(id, 'Description') ?? '';
          assert.equal(weave.readEntity(id).files?.length ?? 0, 1, 'the png attaches to the record exactly once');
          assert.equal((doc.match(/!\[[^\]]*\]\([^)]*\/api\/files\/[\w-]+\)/g) ?? []).length, 1, `the png lands as one image: ${doc}`);
        } finally { await page.close(); }
      });
    }
  }
}
