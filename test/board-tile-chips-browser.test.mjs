import test from 'node:test';
import assert from 'node:assert/strict';
import { atRest, launch, painted, phoneProfile } from './lib/browser.mjs';
import { seed as demo } from '../scripts/seed.mjs';

const s = await launch('board tile relation chips keep their names readable', (w) => {
  const { tasks } = demo(w);
  const board = w.tableView(`${tasks.id}/Board`, { layout: 'board', group: ['State'] });
  return { tasks: tasks.id, board: board.id };
});

async function labels(page, scope) {
  const chips = page.locator(`${scope} .k-rel.has-segs`);
  await atRest(chips.first());
  return chips.evaluateAll((ks) => ks.map((k) => {
    const label = k.querySelector('.k-label');
    const box = label.getBoundingClientRect();
    const cs = getComputedStyle(label);
    const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
    const field = k.closest('dd').getBoundingClientRect();
    return {
      name: label.textContent,
      width: box.width,
      lines: box.height / line,
      hidden: label.scrollHeight - label.clientHeight,
      inside: box.left >= field.left - 0.5 && box.right <= field.right + 0.5,
    };
  }));
}

function readable(got, where) {
  assert.ok(got.length, `${where}: no relation chip rendered`);
  for (const g of got) {
    assert.ok(g.width >= 40, `${where}: "${g.name}" is ${g.width.toFixed(1)}px wide, one letter per line`);
    assert.ok(g.lines <= 2.05, `${where}: "${g.name}" runs ${g.lines.toFixed(1)} lines`);
    assert.ok(g.hidden <= 1, `${where}: "${g.name}" hides ${g.hidden}px below`);
    assert.ok(g.inside, `${where}: "${g.name}" spills out of its field`);
  }
}

if (s) {
  const boardUrl = `${s.base}/#/table/${s.tasks}/view/${s.board}`;

  test('desktop: a board tile relation chip with a state segment keeps its name on at most two lines (Issue #2018)', async () => {
    const page = await s.browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.goto(boardUrl);
      await painted(page, '.wv-board .tile .k-rel');
      readable(await labels(page, '.wv-board .tile-field dd'), '1440 board');
    } finally { await page.close(); }
  });

  test('phone: a board tile relation chip keeps its name on at most two lines (Issue #2018)', async () => {
    const page = await s.browser.newPage({ ...phoneProfile().page, viewport: { width: 390, height: 844 } });
    try {
      await page.goto(boardUrl);
      await painted(page, '.wv-board .tile .k-rel');
      readable(await labels(page, '.wv-board .tile-field dd'), '390 board');
    } finally { await page.close(); }
  });
}
