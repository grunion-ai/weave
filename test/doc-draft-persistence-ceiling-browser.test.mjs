import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually } from './lib/browser.mjs';
import { BAR, draftBench } from './lib/doc-draft.mjs';

const bench = await draftBench(launch);

if (bench) {
  const { browser, weave, table, open } = bench;

  test('a draft past the keepalive ceiling is offered in the next tab (Issue #1685)', async () => {
    const id = weave.createEntity(table, { name: 'Large' }).id;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const first = await context.newPage();
      const surface = await open(first, id);
      await first.evaluate(() => { localStorage.clear(); });
      weave.setDoc(id, 'someone else was here');
      await surface.click();
      await first.keyboard.insertText(`${'filler filler filler filler filler filler\n'.repeat(1600)}OVERTHECEILING`);
      await first.evaluate(() => window.__weaveFlushDocSaves());
      await first.locator('.save-glyph[data-state="failed"]').waitFor();
      const stored = await first.evaluate(() => {
        const k = Object.keys(localStorage).find((n) => n.startsWith('wv-doc-draft:'));
        return k ? JSON.parse(localStorage.getItem(k)).value : null;
      });
      assert.ok(stored && stored.length > 60000, `the pending payload is past the 60,000 byte keepalive ceiling, it is ${stored?.length}`);
      assert.match(stored, /OVERTHECEILING/, 'and the whole draft was written down');
      await first.close();
      const next = await context.newPage();
      await open(next, id);
      const bar = next.locator(BAR);
      await bar.waitFor();
      await bar.getByRole('button', { name: 'Restore draft' }).click();
      assert.equal(await eventually(() => (weave.getDoc(id) ?? '').includes('OVERTHECEILING'), true), true, 'the large draft saves once it is restored');
    } finally {
      await context.close();
    }
  });
}
