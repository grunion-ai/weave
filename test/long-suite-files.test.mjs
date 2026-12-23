import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { GATE_CELLS } from './lib/cutoff.mjs';
import { DENSITIES } from './lib/states.mjs';
import { ROOT } from './lib/source.mjs';
import { join } from 'node:path';

const named = (pattern) => readdirSync(join(ROOT, 'test')).filter((f) => pattern.test(f)).sort();

test('every gate cell at every density has its own line endings sweep file, and no file sweeps a cell the gate does not name (Net Tasks #413)', () => {
  const want = GATE_CELLS.flatMap((cell) => DENSITIES.map((density) => `line-endings-gate-sweep-${cell}-${density}-browser.test.mjs`)).sort();
  assert.deepEqual(named(/^line-endings-gate-sweep-.*\.test\.mjs$/), want);
});

test('the two longest suites stay split into one file per case or small group (Net Tasks #413)', () => {
  assert.deepEqual(named(/^line-endings-gate-(?!sweep-).*\.test\.mjs$/), ['line-endings-gate-probe-browser.test.mjs', 'line-endings-gate-subtable-browser.test.mjs']);
  assert.deepEqual(named(/^doc-draft-persistence-.*\.test\.mjs$/),
    ['doc-draft-persistence-ceiling-browser.test.mjs', 'doc-draft-persistence-discard-browser.test.mjs', 'doc-draft-persistence-reload-browser.test.mjs']);
  assert.deepEqual(named(/^(line-endings-gate|doc-draft-persistence)-browser\.test\.mjs$/), []);
});
