import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, phonePage } from './lib/browser.mjs';
import { STATES } from './lib/repeats.mjs';

const PASSCODE = '73519462';
const prior = { pass: process.env.WEAVE_APPLET_PASSCODE, table: process.env.WEAVE_APPLET_TABLE };
Object.assign(process.env, { WEAVE_APPLET_PASSCODE: PASSCODE, WEAVE_APPLET_TABLE: 'Home/Tasks' });
test.after(() => {
  for (const [key, was] of [['WEAVE_APPLET_PASSCODE', prior.pass], ['WEAVE_APPLET_TABLE', prior.table]]) if (was === undefined) delete process.env[key]; else process.env[key] = was;
});

const seed = (others) => (w) => {
  w.now = () => new Date('2026-12-24T18:00:00Z');
  w.createSpace({ name: 'Home' });
  w.createTable({ space: 'Home', name: 'Tasks' });
  w.addField('Tasks', { name: 'Due Date', type: 'date' });
  w.addField('Tasks', { name: 'State', type: 'workflow', config: { states: STATES } });
  for (let i = 0; i < others; i++) w.createEntity('Tasks', { name: `Other ${i}` });
  w.createEntity('Tasks', { name: 'Book the dentist', values: { 'Due Date': '2026-12-26' } });
  const first = w.createEntity('Tasks', { name: 'Water the plants', values: { 'Due Date': '2026-12-18' } });
  w.updateTable('Tasks', { repeats: { zone: 'America/New_York' } });
  const series = w.setRepeat({ record: first.id, rule: 'FREQ=DAILY' }).id;
  w.runRepeats();
  return { w, series };
};
const s = await launch('repeat applet', seed(0));
const many = s && await launch('repeat applet, many tasks', seed(320));


if (s) {
  const unlock = async (base = s.base) => {
    const res = await fetch(`${base}/t/unlock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passcode: PASSCODE }) });
    return res.headers.get('set-cookie').split(';')[0];
  };

  test('the phone tasks page reads one line per repeat, and the older dates when asked', async () => {
    const cookie = await unlock();
    const read = async (query = '') => (await fetch(`${s.base}/t/data?scope=all${query}`, { headers: { cookie } })).json();
    const folded = await read();
    assert.equal(folded.items.length, 2);
    const top = folded.items.find((x) => x.name === 'Water the plants');
    assert.deepEqual(top.pile, { series: s.series, more: 6, open: false, under: false });
    const opened = (await read(`&open=${s.series}`)).items;
    assert.equal(opened.length, 8);
    const at = opened.findIndex((x) => x.id === top.id);
    assert.ok(opened.slice(at + 1, at + 7).every((x) => x.pile.under), 'the older dates sit together below the newest');
  });

  test('a pile stays on the page when more tasks than it reads came first', async () => {
    const cookie = await unlock(many.base);
    const { items } = await (await fetch(`${many.base}/t/data?scope=all`, { headers: { cookie } })).json();
    assert.equal(items.length, 300);
    assert.ok(items.some((x) => x.name === 'Water the plants' && x.pile?.more === 6));
  });

  test('the count shows on the line, opens the pile, and finishing the newest brings up the next', async () => {
    const page = await phonePage(s.browser);
    const failures = [];
    page.on('pageerror', (e) => failures.push(e.message));
    const [name, value] = (await unlock()).split('=');
    await page.context().addCookies([{ name, value, url: s.base }]);
    await page.goto(`${s.base}/t`, { waitUntil: 'networkidle' });
    const water = page.locator('.wv-row', { hasText: 'Water the plants' });
    await water.first().waitFor();
    assert.equal(await water.count(), 1);
    assert.equal((await page.locator('#tally').textContent()).trim(), '8 open', 'folded dates still count');
    await page.locator('.wv-pile', { hasText: '6 more' }).tap();
    await page.waitForFunction(() => [...document.querySelectorAll('.wv-row')].filter((r) => /Water the plants/.test(r.textContent)).length === 7);
    await page.locator('.wv-pile', { hasText: 'Fold' }).tap();
    await page.waitForFunction(() => document.querySelector('.wv-pile')?.textContent === '6 more');
    const glyph = water.first().locator('.wv-glyph');
    await glyph.tap();
    await page.waitForFunction(() => document.querySelector('.wv-row[data-cat="in-progress"]'));
    await water.first().locator('.wv-glyph').tap();
    await page.waitForFunction(() => document.querySelector('.wv-pile')?.textContent === '5 more');
    const done = s.w.listEntities(s.w.getTable('Tasks').id).filter((e) => s.w.readEntity(e.id).fields.State === 'Done');
    assert.deepEqual(done.map((e) => e.series.on), ['2026-12-24']);
    assert.deepEqual(failures, []);
    await page.close();
  });
}
