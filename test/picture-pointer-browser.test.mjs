import test from 'node:test';
import assert from 'node:assert/strict';
import { engineOf, eventually, launch } from './lib/browser.mjs';
import { pictured, swapped } from './lib/picture-world.mjs';

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 900 } };
const there = pictured();
const home = {};
const s = await launch('picture pointer', (w) => {
  Object.assign(home, pictured(w));
  return { workspaces: { other: there.w, evil: swapped(w, home.file) } };
});

if (s) {
  const other = process.env.WEAVE_BROWSER === 'webkit' ? 'chromium' : 'webkit';
  const engines = [[process.env.WEAVE_BROWSER || 'chromium', () => s.browser], [other, () => engineOf(other)]];
  const width = (page, selector, want) => eventually(() => page.evaluate((q) => document.querySelector(q)?.naturalWidth ?? 0, selector), want, { timeout: 30000 });
  const inNotes = (id) => `.doc-section[data-doc-field="Notes"] img[src*="${id}"]`;
  const stored = () => there.w.getDoc(there.row.id, 'Notes');
  const watch = (page) => {
    const asked = [];
    page.on('request', (r) => { const { pathname } = new URL(r.url()); if (pathname.startsWith('/api/files/')) asked.push(pathname); });
    return asked;
  };

  for (const [engine, open] of engines) {
    for (const editor of ['vditor', 'tiptap', 'crepe']) {
      test(`${engine}: ${editor} draws the picture under /w/<name> on a phone and a desktop, and an edit keeps the written address (Issue #2225)`, async () => {
        there.w.setDoc(there.row.id, there.text, 'Notes');
        for (const [size, viewport] of Object.entries(SIZES)) {
          const page = await (await open()).newPage({ viewport });
          const asked = watch(page);
          try {
            await page.addInitScript((kind) => localStorage.setItem('weave.editor', kind), editor);
            await page.goto(`${s.base}/w/other/e/${there.row.id}`);
            assert.equal(await width(page, inNotes(there.file.id), 40), 40, size);
            assert.deepEqual(asked, [], 'nothing asks the default workspace');
            if (size !== 'desktop') continue;
            await page.locator('.doc-section[data-doc-field="Notes"] p', { hasText: 'End' }).last().click();
            await page.keyboard.press('End');
            await page.keyboard.type('X');
            await page.evaluate(() => window.__weaveFlushDocSaves());
            await eventually(() => /EndX/.test(stored()), true);
            assert.ok(stored().includes(`](/api/files/${there.file.id}`), stored());
            assert.equal(stored(), there.text.replace('End', 'EndX'));
            await page.keyboard.press('Backspace');
            await page.evaluate(() => window.__weaveFlushDocSaves());
            await eventually(() => /EndX/.test(stored()), false);
            assert.equal(stored(), there.text, 'the text is the same byte for byte');
            assert.equal(await width(page, inNotes(there.file.id), 40), 40, 'still drawn after the edit');
            assert.deepEqual(asked, []);
          } finally { await page.close(); }
        }
      });
    }

    test(`${engine}: a copied workspace with swapped bytes never changes the picture of the first`, async () => {
      for (const order of [['/w/evil', ''], ['', '/w/evil']]) {
        const context = await (await open()).newContext({ viewport: SIZES.desktop });
        try {
          for (const prefix of order) {
            const page = await context.newPage();
            await page.goto(`${s.base}${prefix}/e/${home.row.id}`);
            assert.equal(await width(page, inNotes(home.file.id), prefix ? 60 : 40), prefix ? 60 : 40, `${order.join(' then ')} at ${prefix || 'the root'}`);
          }
        } finally { await context.close(); }
      }
    });

    test(`${engine}: the side panel, the export page and the workspace id draw it too, and Show as link keeps the written address`, async () => {
      const page = await (await open()).newPage({ viewport: SIZES.desktop });
      there.w.setDoc(there.row.id, there.text, 'Notes');
      const asked = watch(page);
      try {
        await page.goto(`${s.base}/w/other/#/table/${there.table.id}?e=${there.row.id}`);
        assert.equal(await width(page, `#dock ${inNotes(there.file.id)}`, 40), 40, 'the side panel');
        await page.goto(`${s.base}/w/other/e/${there.row.id}/entity.html`);
        assert.equal(await width(page, `img[src*="${there.file.id}"]`, 40), 40, 'the export page');
        await page.goto(`${s.base}/w/${there.w.state.meta.id}/e/${there.row.id}`);
        assert.equal(await width(page, inNotes(there.file.id), 40), 40, 'at the workspace id');
        await page.goto(`${s.base}/w/other/e/${there.row.id}`);
        await page.locator(inNotes(there.file.id)).first().hover();
        await page.locator('.wv-file-tools button').click();
        await eventually(() => stored().includes(`\n[receipt](/api/files/${there.file.id})`), true);
        assert.ok(stored().includes(`\n[receipt](/api/files/${there.file.id})`), `Show as link keeps the written address: ${stored()}`);
        assert.deepEqual(asked, []);
      } finally {
        there.w.setDoc(there.row.id, there.text, 'Notes');
        await page.close();
      }
    });

    test(`${engine}: Show as link changes the picture under the pointer when one file is written in two ways or twice`, async () => {
      const page = await (await open()).newPage({ viewport: SIZES.desktop });
      const short = `/api/files/${there.file.id}`;
      const full = `/w/other${short}`;
      const cases = [
        [[short, full], 0],
        [[full, short], 1],
        [[short, full], 1],
        [[short, short], 1],
        [[`${short} "a title"`, short], 1],
      ];
      try {
        for (const [written, pick] of cases) {
          const lines = (linked) => written.map((address, n) => `${n === linked ? '' : '!'}[p${n}](${address})`).join('\n\n') + '\n';
          there.w.setDoc(there.row.id, lines(-1), 'Notes');
          await page.goto('about:blank');
          await page.goto(`${s.base}/w/other/e/${there.row.id}`);
          const picture = page.locator(`.doc-section[data-doc-field="Notes"] .vditor-ir img[alt="p${pick}"]`);
          await picture.hover();
          await page.locator('.wv-file-tools button').click();
          await eventually(() => stored() !== lines(-1), true);
          assert.equal(stored().trim(), lines(pick).trim(), `${written.join(' and ')}, picture ${pick}`);
        }
      } finally {
        there.w.setDoc(there.row.id, there.text, 'Notes');
        await page.close();
      }
    });
  }
}
