import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, journeyCells } from './lib/browser.mjs';
import { CELLS } from './lib/journeys.mjs';

const s = await launch('journey cells');

if (s) {
  test('a refused handset fails the phone cell by name and leaves the desktop cell on its own browser (Issue #1935)', async () => {
    const before = process.env.WEAVE_TEST_ENGINE_FAIL;
    process.env.WEAVE_TEST_ENGINE_FAIL = CELLS.phone.engine;
    try {
      const cells = journeyCells(s.browser, CELLS);
      assert.equal(await cells.desktop.browser(), s.browser);
      assert.deepEqual(cells.desktop.options, CELLS.desktop);
      await assert.rejects(cells.phone.browser(), new RegExp(`${CELLS.phone.engine} launch refused`));
      assert.equal(cells.phone.options.engine, CELLS.phone.engine, 'the phone cell still declares the handset engine, so walk() refuses any other');
    } finally {
      if (before === undefined) delete process.env.WEAVE_TEST_ENGINE_FAIL;
      else process.env.WEAVE_TEST_ENGINE_FAIL = before;
    }
  });
}
