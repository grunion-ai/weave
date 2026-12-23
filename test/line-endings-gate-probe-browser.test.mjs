import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { CELLS, ENDING_KINDS, probe } from './lib/cutoff.mjs';
import { endingsBench } from './lib/line-endings-gate.mjs';

const bench = await endingsBench(launch, ['desktop']);

if (bench) {
  const { s } = bench;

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
}
