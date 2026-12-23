import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, settled } from './lib/browser.mjs';

const SPACE = 'Quarterly planning and every partner integration review space';
const TABLE = 'Credential locations and rotation log for every single vendor we use';

const s = await launch('nav one-line labels', (weave) => {
  weave.markOnboarded();
  weave.createSpace({ name: SPACE, icon: 'lucide:layers' });
  weave.createSpace({ name: 'Ops', icon: 'lucide:settings' });
  weave.createTable({ space: SPACE, name: TABLE });
  weave.createTable({ space: 'Ops', name: 'Runs' });
});

if (s) {
  {
    const theme = 'light';
    for (const width of [1470, 390]) {
      test(`${theme} ${width}: long space and table names stay on one clipped line in the left nav (Issue #2043)`, async () => {
        const page = await s.browser.newPage({ viewport: { width, height: 844 } });
        try {
          await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
          await page.goto(s.base);
          const link = page.locator('button.nav-space').filter({ hasText: 'Quarterly' });
          await link.waitFor({ state: 'attached' });
          await page.evaluate(() => { let b; while ((b = document.querySelector('#nav button.nav-space[aria-expanded="false"]'))) b.click(); });
          if (width < 600) await page.evaluate(() => document.querySelector('#app').classList.add('nav-peek'));
          await settled(link);
          const read = await page.evaluate(({ space, table }) => {
            const line = (n) => {
              const r = n.getBoundingClientRect();
              const lh = parseFloat(getComputedStyle(n).lineHeight) || parseFloat(getComputedStyle(n).fontSize) * 1.5;
              return { height: r.height, lh, clipped: n.scrollWidth > n.clientWidth, ellipsis: getComputedStyle(n).textOverflow, title: n.getAttribute('title'), text: n.textContent.trim() };
            };
            const nav = document.getElementById('nav');
            const spaceName = [...nav.querySelectorAll('button.nav-space .nav-space-name')].find((n) => n.textContent.trim() === space);
            const shortSpace = [...nav.querySelectorAll('button.nav-space .nav-space-name')].find((n) => n.textContent.trim() === 'Ops');
            const tableName = [...nav.querySelectorAll('.nav-db .nav-db-name')].find((n) => n.textContent.trim() === table);
            const longRow = spaceName?.closest('.nav-space-row');
            const shortRow = shortSpace?.closest('.nav-space-row');
            const caret = longRow?.querySelector('.nav-chev')?.getBoundingClientRect();
            return {
              space: spaceName && line(spaceName),
              table: tableName && line(tableName),
              rows: longRow && shortRow && { long: longRow.getBoundingClientRect().height, short: shortRow.getBoundingClientRect().height },
              caretInside: !!caret && caret.right <= nav.getBoundingClientRect().right + 0.5,
            };
          }, { space: SPACE, table: TABLE });
          assert.ok(read.space, `the space name sits in its own .nav-space-name label: ${JSON.stringify(read)}`);
          assert.ok(read.table, `the table name sits in .nav-db-name: ${JSON.stringify(read)}`);
          for (const [kind, label, full] of [['space', read.space, SPACE], ['table', read.table, TABLE]]) {
            assert.ok(label.height <= label.lh * 1.5, `${kind} name renders on one line: ${JSON.stringify(label)}`);
            assert.ok(label.clipped, `${kind} name is clipped, not wrapped: ${JSON.stringify(label)}`);
            assert.equal(label.ellipsis, 'ellipsis', `${kind} name ends in an ellipsis`);
            assert.equal(label.title, full, `${kind} name carries the full name as its title`);
          }
          assert.ok(Math.abs(read.rows.long - read.rows.short) <= 1, `a long space row is as tall as a short one: ${JSON.stringify(read.rows)}`);
          assert.ok(read.caretInside, 'the space caret stays inside the nav');
        } finally { await page.close(); }
      });
    }
  }
}
