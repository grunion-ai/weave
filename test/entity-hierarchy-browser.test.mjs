import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { seed } from '../scripts/seed.mjs';

let h;
const s = await launch('entity hierarchy', (weave) => {
  h = seed(weave);
  for (let i = 1; i <= 6; i++) {
    weave.createEntity(h.tasks, {
      name: `Migrate the regional billing ledger export pipeline, phase ${i}`,
      values: { Project: 'Apollo Launch' },
    });
  }
  weave.setDoc(h.t2.id, '# Metering plan\n\nUsage-based endpoints.\n', 'Description');
});

if (s) {
  const { base, browser } = s;
  const open = async (id, colorScheme = 'light') => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme });
    await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.wv-tiptap .ProseMirror > *', { state: 'attached', timeout: 20000 });
    return page;
  };

  test('a document H1 that repeats the record name is hidden: one visible title', async () => {
    const page = await open(h.t1.id);
    try {
      await page.waitForSelector('.wv-tiptap .ProseMirror > h1.wv-title-echo', { state: 'attached', timeout: 20000 });
      const r = await page.evaluate(() => {
        const name = document.querySelector('.entity-head .name-edit').value;
        const visibleH1 = [...document.querySelectorAll('.wv-tiptap .ProseMirror > h1')]
          .filter((e) => e.offsetParent !== null).map((e) => e.textContent);
        const title = getComputedStyle(document.querySelector('.entity-head .name-edit')).fontSize;
        const h2 = document.querySelector('.wv-tiptap .ProseMirror > h2');
        return {
          name, visibleH1, title,
          h2: h2 && getComputedStyle(h2).fontSize,
          value: window.__weaveEditors.values().next().value.getValue(),
        };
      });
      assert.equal(r.name, 'Design onboarding wizard');
      assert.deepEqual(r.visibleH1, [], 'the echoing H1 is not on screen');
      assert.equal(r.title, '20px', 'the page title is the 20 px record title (Feature #384)');
      assert.equal(r.h2, '18px', 'a document heading sits below the page title');
      assert.match(r.value, /^# Design onboarding wizard/, 'the markdown keeps the heading');
    } finally { await page.close(); }
  });

  test('a first H1 that says something else stays visible at 20px', async () => {
    const page = await open(h.t2.id);
    try {
      await page.waitForFunction(() => document.querySelector('.wv-tiptap .ProseMirror > h1')?.offsetParent != null, null, { timeout: 20000 });
      const r = await page.evaluate(() => {
        const h1 = document.querySelector('.wv-tiptap .ProseMirror > h1');
        return { echo: h1.classList.contains('wv-title-echo'), size: getComputedStyle(h1).fontSize };
      });
      assert.equal(r.echo, false);
      assert.equal(r.size, '20px');
    } finally { await page.close(); }
  });

  {
    const scheme = 'light';
    test(`a long rollup wraps inside its cell and the page never scrolls sideways (${scheme})`, async () => {
      const page = await open(h.apollo.id, scheme);
      try {
        const r = await page.evaluate(() => {
          const doc = document.documentElement;
          const row = [...document.querySelectorAll('.entity-fields .fieldrow')]
            .find((x) => x.dataset.field === 'Task List');
          const value = row.querySelector('.k-computed').getBoundingClientRect();
          return {
            scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth,
            valueRight: value.right, rowRight: row.getBoundingClientRect().right, valueHeight: value.height,
          };
        });
        assert.ok(r.scrollWidth <= r.clientWidth, `page scrollWidth ${r.scrollWidth} > clientWidth ${r.clientWidth}`);
        assert.ok(r.valueRight <= r.rowRight + 1, 'the rollup stays inside its row');
        assert.ok(r.valueHeight > 30, 'the joined names wrap onto more than one line');
      } finally { await page.close(); }
    });
  }

  test('every block caret sits on one x', async () => {
    const page = await open(h.t1.id);
    try {
      const xs = await page.evaluate(() =>
        [...document.querySelectorAll('.entity-body .doc-caret')].filter((c) => c.getClientRects().length).map((c) => Math.round(c.getBoundingClientRect().left)));
      assert.ok(xs.length >= 2, `Fields and Spec carets, the empty Description folded to its Add row (Feature #396), got ${xs.length}`);
      assert.equal(new Set(xs).size, 1, `carets at ${xs.join(', ')}`);
    } finally { await page.close(); }
  });

  test('a mention reads as its record name, and its tint ends at the label', async () => {
    const apollo = await open(h.apollo.id);
    try {
      await apollo.waitForSelector('.wv-tiptap .wv-ref-chip .k-label', { timeout: 20000 });
      const bare = await apollo.evaluate(() => {
        const a = document.querySelector('.wv-tiptap .wv-ref-chip a.mention');
        return { label: a.querySelector('.k-label').textContent, title: a.title };
      });
      assert.equal(bare.label, 'Design onboarding wizard', '[[Task#1]] shows the name, not the ref');
      assert.equal(bare.title, 'Design onboarding wizard', 'the tooltip is the row name, as in a relation cell');
    } finally { await apollo.close(); }

    const task = await open(h.t1.id);
    try {
      await task.waitForSelector('.wv-tiptap .wv-ref-chip .k-label', { timeout: 20000 });
      const r = await task.evaluate(() => {
        const chip = document.querySelector('.wv-tiptap .wv-ref-chip a.mention');
        const label = chip.querySelector('.k-label');
        return {
          text: label.textContent,
          chip: chip.getBoundingClientRect().width,
          label: label.getBoundingClientRect().width,
          natural: (() => { const rg = document.createRange(); rg.selectNodeContents(label); return rg.getBoundingClientRect().width; })(),
          chipTint: getComputedStyle(chip).backgroundImage + getComputedStyle(chip).boxShadow,
        };
      });
      assert.equal(r.text, 'Hermes Docs');
      assert.ok(r.label <= r.chip, `the label (${r.label}px) sits inside the ${r.chip}px link`);
      assert.ok(Math.abs(r.label - r.natural) <= 1, `the label is its own width, not the literal's (Issue #679): ${JSON.stringify(r)}`);
      assert.equal(r.chipTint, 'nonenone', 'the link itself carries no tint or ring');
    } finally { await task.close(); }
  });
}
