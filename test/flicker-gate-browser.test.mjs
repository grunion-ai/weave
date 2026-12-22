import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launch, journeyCells } from './lib/browser.mjs';
import { CELLS, seed, walk } from './lib/journeys.mjs';
import { journeyOf, walked } from './lib/states.mjs';
import { installProbe, readProbe, resetProbe, regressed, fingerprint, GATED } from './lib/flicker.mjs';

const fixed = JSON.parse(readFileSync(new URL('./flicker-fixed.json', import.meta.url), 'utf8'));
const probe = { install: installProbe, read: readProbe, reset: resetProbe };

const s = await launch('flicker ratchet', seed);

if (s) {
  const { base, browser } = s;
  const ctx = { ...s, base };
  const matrix = journeyCells(browser, CELLS);

  test('the phone cell walks the iPhone profile in WebKit (Issue #732)', async () => {
    assert.equal((await matrix.phone.browser()).browserType().name(), 'webkit');
    assert.equal(CELLS.phone.device, 'iPhone 15');
    assert.ok(matrix.phone.options.hasTouch && matrix.phone.options.isMobile);
  });

  test('switch-workspace fails by name when the rail waits for /api/workspaces before it paints (Issue #1849)', async () => {
    const j = walked('flicker').find((p) => p.state.name === 'switch-workspace')?.state;
    assert.ok(j, 'the gate walks the workspace switch');
    const cold = {
      install: (page) => page.addInitScript(() => {
        const get = Storage.prototype.getItem;
        Storage.prototype.getItem = function (k) { return k === 'weave-ws-rail' ? null : get.call(this, k); };
      }),
      reset: () => {},
      read: () => [],
    };
    await assert.rejects(walk(await matrix.desktop.browser(), j, ctx, { probe: cold, ...matrix.desktop.options }), /Issue #1283/);
  });

  for (const { state, cell } of walked('flicker')) {
    const j = journeyOf(state, cell);
    test(`${j.name} (${cell}): the journey finishes and no fixed flicker is back`, async (t) => {
      const { events } = await walk(await matrix[cell].browser(), j, ctx, { probe, ...matrix[cell].options });
      const seen = events.map((e) => ({ ...e, cell }));
      const gated = seen.filter((e) => GATED.includes(e.kind));
      if (gated.length) t.diagnostic(`seen: ${[...new Set(gated.map((e) => fingerprint(j.name, e)))].join(' ; ')}`);
      assert.deepEqual(regressed({ [j.name]: seen }, fixed), [], 'a fixed flicker came back');
    });
  }
}
