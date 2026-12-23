import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launch, journeyCells } from './lib/browser.mjs';
import { CELLS, JOURNEYS, cellsOf, seed, walk } from './lib/journeys.mjs';
import { clickKey } from './lib/clicks.mjs';
import { fastest, median } from './lib/feedback.mjs';
import { installProbe, readRenders, resetProbe } from './lib/flicker.mjs';
import { RUNS, budgetOf, judgeRenders } from './lib/renders.mjs';

const budget = JSON.parse(readFileSync(new URL('./render-budget.json', import.meta.url), 'utf8'));
const probe = { install: installProbe, reset: resetProbe, read: readRenders };

const s = await launch('render budget', seed);

if (s) {
  const matrix = journeyCells(s.browser, CELLS);

  for (const j of JOURNEYS) {
    for (const cell of cellsOf(j)) {
      const key = clickKey(j.name, cell);
      test(`${key}: the journey renders in no more frames than its budget (Issue #1042)`, async (t) => {
        const browser = await matrix[cell].browser();
        const counts = [];
        for (let i = 0; i < RUNS; i++) counts.push((await walk(browser, j, s, { ...matrix[cell].options, probe })).events);
        const n = fastest(counts);
        const held = budgetOf(budget, key);
        t.diagnostic(`renders ${key} fastest ${n} median ${median(counts)} runs ${counts.join(',')} budget ${held?.n ?? 'none'} engine ${browser.browserType().name()} on ${process.platform}`);
        assert.equal(judgeRenders(key, n, budget), null, judgeRenders(key, n, budget) ?? '');
      });
    }
  }
}
