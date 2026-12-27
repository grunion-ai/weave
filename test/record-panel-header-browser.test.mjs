import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, engineOf } from './lib/browser.mjs';

const NAME = 'Railway lighthouse workspace';
let instance, row;
const s = await launch('record panel header', (weave) => {
  weave.createSpace({ name: 'Stack', icon: 'lucide:briefcase' });
  instance = weave.createTable({ space: 'Stack', name: 'Instance', icon: 'lucide:table' });
  row = weave.createEntity(instance, { name: NAME });
});

if (s) {
  const { base, browser } = s;
  const webkit = await engineOf('webkit').catch(() => null);
  const engines = [['chromium', browser], ...(webkit ? [['webkit', webkit]] : [])];
  const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const PANES = [['a wide desktop', 1440, '400'], ['a 400 px panel', 900, '400'], ['a 390 px phone panel', 390, null], ['a 272 px panel', 272, null]];

  const openDock = async (engine, width, dock, { theme = 'light', before = null } = {}) => {
    const touch = width < 720;
    const page = await engine.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch });
    if (dock) await page.addInitScript((w) => localStorage.setItem('wv-dock-width', w), dock);
    if (before) await page.addInitScript(before);
    await page.goto(`${base}/#/table/${instance.id}?e=${row.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#dock:not([hidden]) textarea.name-edit');
    await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
    await settle(page);
    return page;
  };

  const identity = (page) => page.evaluate(() => {
    const header = document.querySelector('#dock .view-header');
    const path = header.querySelector('.crumb-row .crumb-path');
    const seen = (n) => n.getClientRects().length > 0;
    const items = [...path.querySelectorAll(':scope > .crumb-slot:not([hidden]) .crumb-item')].filter(seen);
    const paint = (value) => {
      const probe = document.createElement('span');
      probe.style.color = value;
      header.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    const primary = paint('var(--tblr-primary)');
    const secondary = paint('var(--tblr-secondary)');
    const table = path.querySelector('.crumb-k-table');
    const top = (n) => n.getBoundingClientRect().top;
    const mid = (n) => { const r = n.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
    const record = path.querySelector('.crumb-k-record');
    const copy = path.querySelector('.crumb-copy');
    return {
      kinds: items.map((n) => [...n.classList].find((k) => k.startsWith('crumb-k-'))?.slice(8)),
      texts: items.map((n) => n.innerText.trim()),
      icons: [...path.querySelectorAll('.crumb-item svg')].filter(seen).map((n) => n.closest('.crumb-item').className.match(/crumb-k-\w+/)?.[0]),
      tableTag: table?.tagName, tableHref: table?.getAttribute('href'),
      tableColor: table && getComputedStyle(table).color, primary, secondary,
      looks: items.map((n) => { const cs = getComputedStyle(n); return { color: cs.color, fill: cs.backgroundColor, shadow: cs.boxShadow, weight: Number(cs.fontWeight) }; }),
      folded: [...path.querySelectorAll('.crumb-more')].filter(seen).length,
      sepGaps: [...path.querySelectorAll(':scope > .crumb-slot:not([hidden]) > .crumb-sep')].filter(seen).map((sep) => {
        const next = sep.parentElement.querySelector('.crumb-item');
        const first = next.querySelector('.crumb-ic, svg') ?? next.querySelector('.crumb-nm, .crumb-pid') ?? next;
        return { after: first.getBoundingClientRect().left - sep.getBoundingClientRect().right };
      }),
      sameLine: !!record && !!table && Math.abs(mid(record) - mid(table)) <= 1,
      recordFirstRow: !!record && top(record) < header.querySelector('textarea.name-edit').getBoundingClientRect().top,
      copyAfterRecord: !!copy && !!record && !!(record.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING) && copy.getBoundingClientRect().left >= record.getBoundingClientRect().right - 0.5,
      copyTitle: copy?.getAttribute('title'),
      kindBadges: [...header.querySelectorAll('.record-kind, .record-pid')].filter(seen).length,
      text: header.innerText,
    };
  });
  const once = (text, pid) => text.match(new RegExp(`#${pid}(?!\\d)`, 'g'))?.length ?? 0;

  for (const theme of ['light', 'dark']) {
    for (const [where, width, dock] of PANES) {
      test(`the panel's top row reads Stack › Instance › #1 with one icon on ${where} in ${theme} (Feature #405)`, async () => {
        const page = await openDock(browser, width, dock, { theme });
        try {
          const m = await identity(page);
          assert.deepEqual(m.kinds, ['space', 'table', 'record'], `the whole path shows at ${width}px: ${JSON.stringify(m)}`);
          assert.deepEqual(m.texts, ['Stack', 'Instance', `#${row.publicId}`]);
          assert.equal(m.folded, 0, 'no crumb folds into the "…" button');
          assert.deepEqual(m.icons, ['crumb-k-table'], 'the table icon shows once, on the table crumb');
          assert.equal(m.tableTag, 'A', 'the table name is a link');
          assert.equal(m.tableHref, `#/table/${instance.id}`);
          assert.equal(m.tableColor, m.primary, 'the table link is blue');
          if (width < 720) {
            const [space, , record] = m.looks;
            assert.equal(space.color, m.secondary, 'the space crumb is muted text, as the mockup draws it');
            assert.equal(record.color, m.secondary, 'the record number is muted text, as the mockup draws it');
            assert.ok(record.weight < 600, `the record number is not bold (${record.weight})`);
            assert.equal(m.sepGaps.length, 2, `two separators sit between the three crumbs: ${JSON.stringify(m.sepGaps)}`);
            const afters = m.sepGaps.map((g) => g.after);
            assert.ok(Math.max(...afters) - Math.min(...afters) <= 0.5, `every crumb sits the same distance after its separator: ${JSON.stringify(m.sepGaps)}`);
            for (const [i, look] of m.looks.entries()) {
              assert.ok(/^(rgba\(0, 0, 0, 0\)|transparent)$/.test(look.fill), `${m.texts[i]} is plain text, not a filled pill: ${look.fill}`);
              assert.equal(look.shadow, 'none', `${m.texts[i]} carries no chip shadow`);
            }
          }
          assert.ok(m.sameLine, 'the record number shares the table crumb line');
          assert.ok(m.recordFirstRow, 'the record number sits in the top row, above the title');
          assert.ok(m.copyAfterRecord, 'Copy permalink follows the record number');
          assert.equal(m.copyTitle, 'Copy permalink');
          assert.equal(m.kindBadges, 0, 'no second row repeats the table icon and number');
          assert.equal(once(m.text, row.publicId), 1, `the header names the number once: ${JSON.stringify(m.text)}`);
        } finally { await page.close(); }
      });
    }
  }

  test('Copy permalink on the identity line copies the record permalink (Feature #405)', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await ctx.newPage();
    try {
      await page.addInitScript(() => localStorage.setItem('wv-dock-width', '400'));
      await page.goto(`${base}/#/table/${instance.id}?e=${row.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#dock:not([hidden]) .crumb-k-record');
      await page.click('#dock .crumb-path .crumb-copy');
      await page.waitForFunction(() => [...document.querySelectorAll('.toast, .wv-toast, [role="status"]')].some((n) => /Permalink copied/.test(n.textContent)));
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `${base}/e/${row.id}`);
    } finally { await ctx.close(); }
  });

  const title = (page) => page.evaluate(() => {
    const t = document.querySelector('#dock textarea.name-edit');
    const cs = getComputedStyle(t);
    const line = parseFloat(cs.lineHeight);
    return {
      wrap: cs.textWrapStyle || cs.textWrap, overflow: cs.textOverflow,
      sh: t.scrollHeight, ch: t.clientHeight, sw: t.scrollWidth, cw: t.clientWidth,
      lines: Math.round((t.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / line),
    };
  });
  const whole = (m, at) => {
    assert.match(m.wrap, /balance/, `${at}: the title balances its lines`);
    assert.notEqual(m.overflow, 'ellipsis', `${at}: the title never ends in an ellipsis`);
    assert.ok(m.sh <= m.ch + 1, `${at}: no title line is hidden: ${JSON.stringify(m)}`);
    assert.ok(m.sw <= m.cw + 1, `${at}: no title runs past its box: ${JSON.stringify(m)}`);
  };

  for (const [name, engine] of engines) {
    for (const [where, width, dock] of PANES) {
      test(`the title wraps whole with balance on ${where} (${name}, Feature #406)`, async () => {
        const page = await openDock(engine, width, dock);
        try {
          const m = await title(page);
          whole(m, `${name} ${where}`);
          if (width === 272) assert.ok(m.lines >= 2, `the 272 px title takes the lines it needs: ${JSON.stringify(m)}`);
        } finally { await page.close(); }
      });
    }

    test(`a title sized by the fallback refits when the panel narrows (${name}, Feature #406)`, async () => {
      const page = await openDock(engine, 900, '400', {
        before: () => {
          const supports = CSS.supports.bind(CSS);
          CSS.supports = (...a) => (String(a[0]).includes('field-sizing') ? false : supports(...a));
          document.addEventListener('DOMContentLoaded', () => {
            const st = document.createElement('style');
            st.textContent = 'textarea.name-edit { field-sizing: fixed !important; }';
            document.head.append(st);
          });
        },
      });
      try {
        whole(await title(page), `${name} at 400 px`);
        await page.setViewportSize({ width: 272, height: 900 });
        await page.waitForFunction(() => { const t = document.querySelector('#dock textarea.name-edit'); return t.scrollHeight <= t.clientHeight + 1; }, null, { timeout: 5000 }).catch(() => {});
        const m = await title(page);
        whole(m, `${name} narrowed to 272 px`);
        assert.ok(m.lines >= 2, `the narrowed title adds a line: ${JSON.stringify(m)}`);
      } finally { await page.close(); }
    });
  }
}
