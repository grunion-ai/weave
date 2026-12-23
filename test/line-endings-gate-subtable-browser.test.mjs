import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { CELLS, GATE_CELLS } from './lib/cutoff.mjs';
import { endingsBench } from './lib/line-endings-gate.mjs';

const bench = await endingsBench(launch);

if (bench) {
  const { s, matrix } = bench;

  const open = async (cell, url) => {
    const m = matrix[cell];
    const page = await m.browser.newPage(m.page);
    await page.goto(`${s.base}/${url}`, { waitUntil: 'networkidle' });
    return page;
  };
  for (const cell of GATE_CELLS) {
    test(`${cell}: the related subtable fits its card and ends a long value in an ellipsis (Issue #1260)`, async (t) => {
      if (!matrix[cell]) return t.skip(`${CELLS[cell].engine} cannot launch here`);
      const page = await open(cell, cell === 'phone' ? `#/table/${s.sink.table}?e=${s.sink.row}` : `#/entity/${s.sink.row}`);
      try {
        const section = page.locator('.related-section[data-field] >> visible=true').first();
        await section.waitFor();
        const fit = await section.evaluate((n) => {
          const card = n.querySelector('.card');
          const value = [...n.querySelectorAll('.text-dressed')].find((e) => e.textContent.startsWith('Housing'));
          return { client: card.clientWidth, scroll: card.scrollWidth, over: value.scrollWidth - value.clientWidth, value: value.clientWidth, cut: getComputedStyle(value).textOverflow };
        });
        if (cell === 'desktop') assert.equal(fit.scroll, fit.client, `the card scrolls sideways: ${JSON.stringify(fit)}`);
        else assert.ok(fit.scroll < fit.client * 2, `the card stays near its width: ${JSON.stringify(fit)}`);
        assert.ok(fit.over > 0 && fit.cut === 'ellipsis', `a long value ends in an ellipsis: ${JSON.stringify(fit)}`);
      } finally { await page.close(); }
    });
  }
}
