import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { SURFACE, BAR, draftBench } from './lib/doc-draft.mjs';

const bench = await draftBench(launch);

if (bench) {
  const { browser, weave, table, typeRefused, held } = bench;

  test('discarding leaves the served text and makes no second offer (Issue #1685)', async () => {
    const id = weave.createEntity(table, { name: 'Discard' }).id;
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await typeRefused(page, id, 'GONEDRAFT');
      await page.reload({ waitUntil: 'networkidle' });
      const bar = page.locator(BAR);
      await bar.waitFor();
      await bar.getByRole('button', { name: 'Discard draft' }).click();
      await bar.waitFor({ state: 'detached' });
      assert.deepEqual(await held(page), [], 'the discarded draft is gone from the store');
      await page.reload({ waitUntil: 'networkidle' });
      await page.locator(SURFACE).waitFor();
      assert.equal(await page.locator(BAR).count(), 0, 'the reopened page makes no second offer');
      assert.match(await page.locator(SURFACE).textContent(), /someone else was here/, 'the served text is what is left');
      assert.equal(weave.getDoc(id), 'someone else was here', 'and the server kept it');
    } finally {
      await page.close();
    }
  });
}
