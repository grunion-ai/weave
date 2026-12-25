import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../src/server.js';
import { shareGate } from '../src/shares.js';
import { dispatchTool } from '../src/mcp.js';
import { add, make, tick, turnOn } from './lib/repeats.mjs';

await import('../public/list-core.js');
await import('../public/view-pane-core.js');
await import('../public/repeat-core.js');
const VP = globalThis.weaveViewPane;

const SORT = [{ field: 'Due Date', dir: 'desc' }];
function seeded() {
  const w = make();
  w.addField('Tasks', { name: 'Area', type: 'select', config: { options: [{ name: 'Home' }, { name: 'Work' }] } });
  turnOn(w);
  const water = w.setRepeat({ record: add(w, 'Water', '2026-12-18', { Area: 'Home' }).id, rule: 'FREQ=DAILY' });
  const report = w.setRepeat({ record: add(w, 'Report', '2026-12-20', { Area: 'Work' }).id, rule: 'FREQ=DAILY;INTERVAL=2' });
  for (const [n, day] of [['Call', '2026-12-21'], ['Book', '2026-12-23'], ['Read', null]]) add(w, n, day, { Area: 'Home' });
  tick(w, '2026-12-24T07:00:00Z');
  return { w, water, report };
}
const read = (w, opts = {}) => w.query('Tasks', { sort: SORT, piles: 'newest', ...opts });
const line = (it) => [it.name, it.raw['Due Date'] ?? null, it.pile?.count ?? null];

test('a read that does not ask gets every row, and nothing new in the answer', async () => {
  const { w } = seeded();
  const plain = w.query('Tasks', { sort: SORT });
  assert.equal(plain.total, 13);
  assert.equal(plain.items.length, 13);
  assert.equal('rowTotal' in plain, false);
  assert.ok(plain.items.every((it) => !('pile' in it)));
  assert.equal(dispatchTool(w, 'weave_query', { db: 'Tasks' }).total, 13);
  assert.ok(dispatchTool(w, 'weave_query', { db: 'Tasks' }).items.every((it) => !('pile' in it) && !('series' in it)));
  const asked = dispatchTool(w, 'weave_query', { db: 'Tasks', sort: ['-Due Date'], piles: 'newest' });
  assert.deepEqual([asked.total, asked.rowTotal, asked.items[0].pile.count], [5, 13, 7], 'an agent may ask');
  assert.deepEqual(w.query('Tasks', { sort: SORT, piles: 'off' }), plain);
  assert.deepEqual(w.query('Tasks', { sort: SORT, piles: null }), plain);
});

test('a folded read keeps the newest open row of each series where it sorts, and the counts add up', () => {
  const { w } = seeded();
  const got = read(w);
  assert.deepEqual(got.items.map(line), [['Water', '2026-12-24', 7], ['Report', '2026-12-24', 3], ['Book', '2026-12-23', null], ['Call', '2026-12-21', null], ['Read', null, null]]);
  assert.equal(got.total, 5);
  assert.equal(got.rowTotal, 13);
  assert.equal(got.items.reduce((n, it) => n + (it.pile?.count ?? 1), 0), got.rowTotal);
  const top = got.items[0].pile;
  assert.equal(top.more.length, 6);
  assert.deepEqual(top.more.map((id) => w.readEntity(id).raw['Due Date']), ['2026-12-23', '2026-12-22', '2026-12-21', '2026-12-20', '2026-12-19', '2026-12-18']);
});

test('the oldest can sit on top instead', () => {
  const { w } = seeded();
  assert.deepEqual(read(w, { piles: 'oldest' }).items.map(line), [['Book', '2026-12-23', null], ['Call', '2026-12-21', null], ['Report', '2026-12-20', 3], ['Water', '2026-12-18', 7], ['Read', null, null]]);
});

test('a pile folds across a page edge: every page size gives the same lines', () => {
  const { w, water } = seeded();
  for (const openPiles of [[], [water.id]]) {
    const whole = read(w, { openPiles });
    for (const limit of [1, 2, 3, 4]) {
      const pages = [];
      for (let offset = 0; offset != null;) {
        const page = read(w, { openPiles, limit, offset });
        assert.equal(page.total, whole.total);
        assert.equal(page.rowTotal, 13);
        pages.push(...page.items);
        offset = page.nextOffset ?? null;
      }
      assert.deepEqual(pages, whole.items, `limit ${limit}`);
    }
  }
});

test('an opened pile lists its older rows below it', () => {
  const { w, report } = seeded();
  const got = read(w, { openPiles: [report.id, 'nobody'] });
  assert.equal(got.total, 7);
  assert.deepEqual(got.items.slice(1, 4).map((it) => [it.name, it.raw['Due Date']]), [['Report', '2026-12-24'], ['Report', '2026-12-22'], ['Report', '2026-12-20']]);
  assert.equal(got.items[1].pile.open, true);
  assert.deepEqual(got.items[2].pile, { series: report.id, under: got.items[1].id });
});

test('finished rows never fold, and trashed rows never fold when a view shows them', () => {
  const { w } = seeded();
  const [top] = read(w).items;
  w.setState(top.id, 'State', 'Done');
  w.deleteEntity(top.pile.more[0]);
  const got = read(w, { includeDeleted: true });
  const water = got.items.filter((it) => it.name === 'Water');
  assert.deepEqual(water.map(line), [['Water', '2026-12-24', null], ['Water', '2026-12-23', null], ['Water', '2026-12-22', 5]]);
  assert.equal(got.liveTotal, 12, 'liveTotal still counts records');
});

test('a pile counts only the rows that match the filter and the search', () => {
  const { w } = seeded();
  const filtered = read(w, { where: [['Due Date', '>=', '2026-12-22']] });
  assert.deepEqual(filtered.items.map(line), [['Water', '2026-12-24', 3], ['Report', '2026-12-24', 2], ['Book', '2026-12-23', null]]);
  assert.equal(filtered.rowTotal, 6);
  const found = read(w, { search: 'Report' });
  assert.deepEqual(found.items.map(line), [['Report', '2026-12-24', 3]]);
});

function group(w, view) {
  const t = w.describeSchema().flatMap((s) => s.tables).find((x) => x.name === 'Tasks');
  const v = t.views.find((x) => x.name === view);
  const q = read(w, { groupBy: v.id, shape: 'board', limit: -1, sort: SORT });
  const levels = VP.levelsFor(v.group, t.fields, { items: q.items });
  return { q, m: VP.model(VP.rowsFor(q.items, levels), { levels, piles: 'newest' }), levels };
}

test('a grouped read folds inside each group, the same piles as the page reads', () => {
  const { w, water } = seeded();
  w.tableView('Tasks/By area', { from: 'blank', group: 'Area' });
  const { q, m } = group(w, 'By area');
  assert.equal(q.items.length, 13, 'a grouped read carries every row, for its counts');
  const slots = m.slots.filter((s) => s.kind === 'row');
  assert.deepEqual(slots.map((s) => [s.node.label, s.row.item.name, s.pile?.count ?? null]), [['Home', 'Water', 7], ['Home', 'Book', null], ['Home', 'Call', null], ['Home', 'Read', null], ['Work', 'Report', 3]]);
  assert.deepEqual(q.groups.map((g) => [g.path[0].value, g.count, g.lines]), [['Home', 10, 4], ['Work', 3, 1]]);
  const paged = new Map(read(w).items.filter((it) => it.pile).map((it) => [it.id, it.pile]));
  assert.deepEqual(new Map(slots.filter((s) => s.pile).map((s) => [s.row.id, s.pile])), paged);
  const levels = VP.levelsFor([{ field: 'Area' }], [{ name: 'Area', type: 'select', options: ['Home', 'Work'] }]);
  const open = VP.model(VP.rowsFor(q.items, levels), { levels, piles: 'newest', openPiles: [water.id] }).slots.filter((s) => s.kind === 'row');
  assert.equal(open.length, 11);
  assert.deepEqual(open.slice(1, 3).map((s) => s.pile.under), [open[0].row.id, open[0].row.id]);
  assert.equal(new Set(open.map((s) => s.key)).size, open.length, 'each line has its own key');
});

test('a board read keeps every row, grouped or not, and marks the ones that can fold', () => {
  const { w } = seeded();
  const got = read(w, { shape: 'board', limit: -1 });
  assert.equal(got.items.length, 13);
  assert.equal(got.total, 13);
  assert.equal(got.items.filter((it) => it.series?.open).length, 10);
  assert.ok(got.items.every((it) => !it.pile));
});

test('a series split over two groups makes a pile in each', () => {
  const { w } = seeded();
  const [top] = read(w).items;
  for (const id of top.pile.more.slice(0, 3)) w.updateEntity(id, { Area: 'Work' });
  w.tableView('Tasks/By area', { from: 'blank', group: 'Area' });
  const slots = group(w, 'By area').m.slots.filter((s) => s.kind === 'row' && s.row.item.name === 'Water');
  assert.deepEqual(slots.map((s) => [s.node.label, s.pile?.count ?? null]), [['Home', 4], ['Work', 3]]);
});

test('a stopped pattern, and a table turned off, leave ordinary rows', () => {
  const { w, water } = seeded();
  w.stopRepeat(water.id);
  assert.equal(read(w).total, 11);
  w.updateTable('Tasks', { repeats: false });
  const off = read(w);
  assert.equal(off.total, 13);
  assert.ok(off.items.every((it) => !it.pile));
});

test('a status field that is gone or retyped answers every row instead of failing the read', () => {
  for (const change of [(w) => w.updateField('Tasks', 'State', { type: 'select' }), (w) => w.deleteField('Tasks', 'State')]) {
    const { w } = seeded();
    change(w);
    assert.equal(read(w).total, 13);
  }
});

test('a table that never had repeats answers a folded read as a plain one', () => {
  const w = make();
  add(w, 'A', '2026-12-20');
  const got = read(w);
  assert.equal(got.total, 1);
  assert.equal('rowTotal' in got, false);
});

test('a share of some records never folds, so no row goes missing and no id leaks', () => {
  const { w } = seeded();
  const [top] = read(w).items;
  const middle = top.pile.more[2];
  for (const [kind, ids] of [['entity', { id: middle }], ['entities', { ids: [middle, top.pile.more[3]] }]]) {
    const grant = w.mintShare({ scope: { kind, ...ids } });
    const ask = (body) => shareGate(w, grant, { method: 'POST', path: `/api/tables/${w.getTable('Tasks').id}/query`, body }).data;
    const want = [].concat(ids.id ?? ids.ids).length;
    for (const piles of ['newest', 'oldest']) {
      const got = ask({ piles, openPiles: [] });
      assert.equal(got.total, want, `${kind} ${piles}`);
      assert.equal(JSON.stringify(got).includes(top.id), false);
      assert.ok(got.items.every((it) => !it.pile));
    }
  }
});

test('a view keeps its piles setting, newest when it has none', () => {
  const { w } = seeded();
  const view = () => w.tableView('Tasks/Standard');
  assert.equal('piles' in view(), false);
  assert.equal(w.tableView('Tasks/Standard', { piles: 'oldest' }).piles, 'oldest');
  assert.equal(w.tableView('Tasks/Standard', { piles: 'off' }).piles, 'off');
  assert.equal(w.describeSchema().flatMap((s) => s.tables).find((t) => t.name === 'Tasks').views[0].piles, 'off');
  assert.equal(w.duplicateTable('Tasks').tableViews[0].piles, 'off');
  assert.equal('piles' in w.tableView('Tasks/Standard', { piles: 'newest' }), false);
  assert.equal('piles' in w.tableView('Tasks/Standard', { piles: null }), false);
  assert.throws(() => w.tableView('Tasks/Standard', { piles: 'sideways' }), /piles is newest, oldest or off/);
  assert.throws(() => read(w, { piles: 'sideways' }), /piles is newest, oldest or off/);
  assert.throws(() => read(w, { openPiles: 'x' }), /openPiles/);
  assert.throws(() => read(w, { select: ['Name'] }), /select or piles/);
});

test('REST folds when the page asks', async () => {
  const { w, water } = seeded();
  const { server } = await startServer(w, { port: 0, mail: null });
  const url = `http://127.0.0.1:${server.address().port}/api/tables/Tasks/query`;
  const call = async (body) => (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  try {
    const got = await call({ sort: SORT, piles: 'newest', fields: ['Name'], relations: 'chip', openPiles: [water.id], limit: 200, offset: 0 });
    assert.equal(got.total, 11);
    assert.equal(got.rowTotal, 13);
    assert.equal(got.items[0].pile.open, true);
    assert.equal((await call({ sort: SORT })).total, 13);
  } finally { server.closeAllConnections(); await new Promise((done) => server.close(done)); }
});
