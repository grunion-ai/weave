import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, engineOf, phoneProfile } from './browser.mjs';
import { CELLS, GATE_CELLS, endingPrint, proseSeed, sweepEndings } from './cutoff.mjs';

export async function endingsBench(cells = GATE_CELLS) {
  const s = await launch('line endings', proseSeed);
  if (!s) return null;
  const handset = cells.includes('phone') ? await engineOf(CELLS.phone.engine) : null;
  const matrix = {
    desktop: { browser: s.browser, page: { viewport: CELLS.desktop.viewport } },
    phone: handset && { browser: handset, page: { ...phoneProfile().page, viewport: CELLS.phone.viewport } },
  };
  return { s, matrix };
}

export function sweepCase({ s, matrix }, cell, density) {
  test(`${cell} at ${density}: no sliced line and no lone word in prose (Issue #1306)`, async (t) => {
    const m = matrix[cell];
    if (!m) return t.skip(`${CELLS[cell].engine} cannot launch here`);
    const { findings, failed } = await sweepEndings(m.browser, cell, s, { page: m.page, densities: [density] });
    assert.deepEqual(failed, [], 'a journey or overlay could not finish: its selectors rotted');
    for (const f of findings) t.diagnostic(`${endingPrint(f)} at ${f.where}: ${JSON.stringify(f.text)} ${f.px}px`);
    assert.deepEqual([...new Set(findings.map(endingPrint))], [], 'give the text its role from DESIGN.md: a whole-line clamp or a pretty wrap');
  });
}
