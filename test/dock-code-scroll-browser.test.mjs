import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

const line = `const token = "${'a1B2c3D4'.repeat(48)}";`.slice(0, 400);
const doc = [`Notes above the code from https://example.com/${'segment'.repeat(40)}.`, '', '```js', line, '```', '', 'Notes below the code.'].join('\n');

let table, row;
const s = await launch('dock code scroll', (weave) => {
  weave.createSpace({ name: 'Eng' });
  table = weave.createTable({ space: 'Eng', name: 'Snippets' });
  row = weave.createEntity(table, { name: 'Long line', doc });
});

if (s) {
  const { base, browser } = s;
  const poses = [
    ['with the activity pane open', '&side=activity', '#dock .wv-act-diff .src.code'],
    ['with the activity pane closed', '', '#dock .entity-body pre code.hljs'],
  ];
  const measure = (page, sel) => page.evaluate((q) => {
    const d = document.querySelector('#dock');
    const code = [...document.querySelectorAll(q)].find((c) => c.checkVisibility());
    const chain = [];
    let scroller = null;
    for (let n = code; n && n !== d; n = n.parentElement) {
      const cs = getComputedStyle(n);
      chain.push(`${n.tagName.toLowerCase()}.${[...n.classList].join('.')} ${n.scrollWidth}/${n.clientWidth} ${cs.overflowX}`);
      if (!scroller && n.scrollWidth > n.clientWidth + 1 && ['auto', 'scroll'].includes(cs.overflowX)) scroller = n;
    }
    return { dock: { client: d.clientWidth, scroll: d.scrollWidth }, scroller: scroller && { client: scroller.clientWidth, scroll: scroller.scrollWidth }, chain };
  }, sel);

  for (const [label, side, sel] of poses) {
    test(`a long code line scrolls inside its block, never the dock, ${label} (Issue #1315)`, async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 620 } });
      try {
        await page.goto(`${base}/#/table/${table.id}?e=${row.id}${side}`, { waitUntil: 'networkidle' });
        await page.waitForFunction((q) => [...document.querySelectorAll(q)].some((c) => c.checkVisibility()), sel);
        const m = await measure(page, sel);
        assert.ok(m.dock.scroll <= m.dock.client + 1, `#dock scrollWidth ${m.dock.scroll} vs clientWidth ${m.dock.client}\n${m.chain.join('\n')}`);
        assert.ok(m.scroller, `the code block scrolls itself\n${m.chain.join('\n')}`);
      } finally { await page.close(); }
    });
  }
}
