import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, engineOf, phoneProfile } from './lib/browser.mjs';
import { CELLS, ENDING_KINDS, GATE_CELLS, endingPrint, probe, proseSeed, sweepEndings } from './lib/cutoff.mjs';
import { DENSITIES } from './lib/states.mjs';

const s = await launch('line endings', proseSeed);

if (s) {
  const handset = await engineOf(CELLS.phone.engine);
  const matrix = {
    desktop: { browser: s.browser, page: { viewport: CELLS.desktop.viewport } },
    phone: handset && { browser: handset, page: { ...phoneProfile().page, viewport: CELLS.phone.viewport } },
  };

  const LINE = 'font: 14px/20px sans-serif; width: 300px; margin: 0;';
  const fixture = (html) => async (page) => {
    await page.setContent(`<!doctype html><body style="margin: 20px">${html}</body>`);
    return page.evaluate(probe, { root: null, endings: true });
  };
  const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
  const cases = [
    ['a max-height that stops inside a line is a sliced line', `<div style="${LINE} max-height: 50px; overflow: hidden"><p style="margin: 0">${words(40)}</p></div>`, ['sliced-line']],
    ['a line clamp ends on a whole line', `<p style="${LINE} display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden" title="${words(40)}">${words(40)}</p>`, []],
    ['a line clamp whose dropped line falls inside its own padding ends on a whole line', `<p style="${LINE} display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; padding-block: 12px" title="${words(40)}">${words(40)}</p>`, []],
    ['a line clamp over paragraphs ends on a whole line', `<div style="${LINE} display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden" title="${words(10)} ${words(40)}"><p style="margin: 6px 0">${words(10)}</p><p style="margin: 6px 0">${words(40)}</p></div>`, []],
    ['a single word on the last line of prose is a lone word', `<p style="${LINE} text-wrap: wrap">Every line of this paragraph runs on until it reaches a width where one word lands alone<br>on a line of its own and a short tail word</p><p style="font: 14px/20px monospace; width: 192px; margin: 0">aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk llll mmmm nnnn oooo pppp qqqq</p>`, ['lone-word']],
    ['a last word too long to share a line is not rag', `<p style="font: 14px/20px monospace; width: 192px; margin: 0">aaaa bbbb cccc dddd eeee ${'z'.repeat(22)}</p>`, []],
    ['a lone word inside a button is not prose', `<button style="font: 14px/20px monospace; width: 96px">aaa bbb ccc ddd eee fff ggg hhh iii jjj kkk lll</button>`, []],
  ];
  for (const [name, html, want] of cases) {
    test(`the probe: ${name}`, async () => {
      const page = await s.browser.newPage({ viewport: CELLS.desktop.viewport });
      try {
        const got = (await fixture(html)(page)).map((f) => f.kind);
        assert.deepEqual([...new Set(got)].sort(), [...want].sort());
      } finally { await page.close(); }
    });
  }

  test('every kind the probe reports is a kind the gate names', () => {
    assert.deepEqual(ENDING_KINDS, ['sliced-line', 'lone-word']);
  });

  const longName = () => s.weave.query(s.prose.table, { limit: 1 }).items[0];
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
          const value = [...n.querySelectorAll('.text-dressed, .list-name')].find((e) => e.getClientRects().length && e.textContent.startsWith('Housing'));
          const rows = value.classList.contains('list-name');
          const style = getComputedStyle(value);
          return {
            client: card.clientWidth, scroll: card.scrollWidth, value: value.clientWidth, rows,
            over: rows ? value.scrollHeight - value.clientHeight : value.scrollWidth - value.clientWidth,
            wide: value.scrollWidth - value.clientWidth,
            cut: rows ? (Number(style.webkitLineClamp) > 0 ? 'ellipsis' : 'none') : style.textOverflow,
          };
        });
        if (cell === 'desktop') assert.equal(fit.scroll, fit.client, `the card scrolls sideways: ${JSON.stringify(fit)}`);
        else assert.ok(fit.rows && fit.scroll <= fit.client + 1 && fit.wide <= 1, `the phone rows fit the card and the name stays inside its row: ${JSON.stringify(fit)}`);
        assert.ok(fit.over > 0 && fit.cut === 'ellipsis', `a long value ends in an ellipsis: ${JSON.stringify(fit)}`);
      } finally { await page.close(); }
    });
  }

  for (const cell of GATE_CELLS) {
    for (const density of DENSITIES) {
      test(`${cell} at ${density}: no sliced line and no lone word in prose (Issue #1306)`, async (t) => {
        const m = matrix[cell];
        if (!m) return t.skip(`${CELLS[cell].engine} cannot launch here`);
        const { findings, failed } = await sweepEndings(m.browser, cell, s, { page: m.page, densities: [density] });
        assert.deepEqual(failed, [], 'a journey or overlay could not finish: its selectors rotted');
        for (const f of findings) t.diagnostic(`${endingPrint(f)} at ${f.where}: ${JSON.stringify(f.text)} ${f.px}px`);
        assert.deepEqual([...new Set(findings.map(endingPrint))], [], 'give the text its role from DESIGN.md: a whole-line clamp or a pretty wrap');
      });
    }
  }
}
