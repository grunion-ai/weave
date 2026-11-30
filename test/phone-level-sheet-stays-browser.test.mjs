import test from 'node:test';
import assert from 'node:assert/strict';
import { engineOf, launch, phoneProfile, settled, atRest, PHONE } from './lib/browser.mjs';

const IPHONE = phoneProfile()?.page ?? null;

const s = await launch('phone level sheet stays', (weave) => {
  weave.createSpace({ name: 'Plans' });
  const todo = weave.createTable({ space: 'Plans', name: 'To-do' });
  for (const name of ['Severity', 'Area', 'Stage', 'Kind', 'Owner']) weave.addField(todo.id, { name, type: 'select', config: { options: ['A', 'B'] } });
  for (let i = 0; i < 4; i++) weave.createEntity(todo.id, { name: `Task ${i}`, values: { Severity: i % 2 ? 'A' : 'B' } });
  weave.tableView(`${todo.id}/Standard`, { layout: 'board', group: [], sort: [] });
  return { list: `#/table/${todo.id}`, id: todo.id };
});

if (s) {
  const { base, browser, list, id } = s;
  const engines = [];
  const webkit = await engineOf('webkit');
  if (webkit && IPHONE) engines.push([`webkit ${PHONE}`, webkit, IPHONE]);
  engines.push(['chromium 390x844 touch', browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]);

  const reset = (page) => page.evaluate(async (tid) => {
    const t = (await (await fetch('/api/schema')).json()).flatMap((sp) => sp.tables).find((x) => x.id === tid);
    const v = (t.views ?? []).find((x) => x.name === 'Standard');
    await fetch(`/api/tables/${tid}/views/${v.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group: [], sort: [] }) });
  }, id).catch(() => {});
  const levelsSaved = (page, kind, n) => page.waitForFunction(async ([tid, k, want]) => {
    const t = (await (await fetch('/api/schema')).json()).flatMap((sp) => sp.tables).find((x) => x.id === tid);
    return ((t.views ?? []).find((v) => v.name === 'Standard')?.[k] ?? []).length === want;
  }, [id, kind, n], { timeout: 10000 });

  for (const [engine, b, profile] of engines) {
    for (const [kind, n] of [['sort', 3], ['group', 3]]) {
      test(`on a phone the ${kind} sheet stays open while ${n} levels are picked (${engine}, Issue #1929)`, async () => {
        const page = await b.newPage(profile);
        let taps = 0;
        const tap = async (q) => { taps += 1; await page.click(q); };
        try {
          await page.goto(`${base}/${list}`, { waitUntil: 'networkidle' });
          await page.waitForSelector('#main .wv-board');
          await tap('#main .table-tools-btn');
          await settled(page.locator('#main .crumb-actions'));
          await tap(`#main .crumb-actions .table-${kind}-btn`);
          await page.waitForSelector(`.table-${kind}-popover .${kind}-add`);
          await atRest(page.locator(`.table-${kind}-popover`));
          const sheet = await page.evaluateHandle((k) => document.querySelector(`.table-${k}-popover`), kind);
          for (let i = 1; i <= n; i++) {
            await tap(`.table-${kind}-popover .${kind}-add`);
            await page.waitForSelector('.picker-pop .picker-row');
            assert.ok(await sheet.evaluate((p) => p.isConnected), `the ${kind} sheet stays open under the field picker (level ${i})`);
            await tap('.picker-pop .picker-row >> nth=0');
            await levelsSaved(page, kind, i);
            await page.waitForFunction(([k, want]) => document.querySelectorAll(`.table-${k}-popover .${k}-level`).length === want, [kind, i], { timeout: 10000 });
            assert.equal(await page.locator(`.table-${kind}-popover`).count(), 1, `the ${kind} sheet is still open after level ${i}`);
          }
          assert.ok(taps <= 2 + 2 * n, `${taps} taps for ${n} ${kind} levels`);
        } finally {
          await reset(page);
          await page.close();
        }
      });
    }
  }

  test('a Display switch hint sits on its own line in the phone Views sheet (Issue #1929)', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    try {
      await page.goto(`${base}/${list}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#main .wv-board');
      await page.evaluate(() => {
        const host = document.createElement('div');
        host.className = 'chip-pop table-control-popover table-view-popover';
        host.innerHTML = '<label class="wv-toggle vp-switch"><span class="vp-switch-text">Σ Rollups<small>Totals for every group</small></span></label>';
        document.body.append(host);
      });
      assert.equal(await page.locator('.table-view-popover .vp-switch-text small').evaluate((n) => getComputedStyle(n).display), 'block');
    } finally { await page.close(); }
  });
}
