import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually } from './lib/browser.mjs';
import { SURFACE, BAR, draftBench } from './lib/doc-draft.mjs';

const bench = await draftBench(launch);

if (bench) {
  const { browser, weave, table, typeRefused, held } = bench;

  test('a refused save comes back after a reload and lands once it is restored (Issue #1685)', async () => {
    const id = weave.createEntity(table, { name: 'Reload' }).id;
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await typeRefused(page, id, 'DRAFTSURVIVES');
      assert.equal((await held(page)).length, 1, 'the draft is written down while the save is pending');
      await page.reload({ waitUntil: 'networkidle' });
      const bar = page.locator(BAR);
      await bar.waitFor();
      assert.match(await bar.textContent(), /Draft from/, 'the bar names when the draft was written');
      await bar.getByRole('button', { name: 'Discard draft' }).waitFor();
      assert.doesNotMatch(await page.locator(SURFACE).textContent(), /DRAFTSURVIVES/, 'the reloaded editor starts from the served text');
      await bar.getByRole('button', { name: 'Restore draft' }).click();
      assert.match(await page.locator(SURFACE).textContent(), /DRAFTSURVIVES/, 'restoring puts the draft back in the editor');
      assert.equal(await eventually(() => (weave.getDoc(id) ?? '').includes('DRAFTSURVIVES'), true), true, 'the restored draft saves');
      await bar.waitFor({ state: 'detached' });
      assert.equal(await eventually(async () => (await held(page)).length, 0), 0, 'a saved draft leaves the store');
    } finally {
      await page.close();
    }
  });
}
