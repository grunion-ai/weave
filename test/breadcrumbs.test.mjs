import test from 'node:test';
import assert from 'node:assert/strict';

await import('../public/breadcrumbs.js');
const { pushTrail, entityCrumbs, dockCrumbs, ROW_MARK } = globalThis.weaveBreadcrumbs;

const ada = { id: 'a', name: 'Ada Chen', space: 'Showcase', spaceId: 's1', table: 'People', tableId: 't1' };
const board = { id: 'b', name: 'Sensor board', space: 'Showcase', spaceId: 's1', table: 'Field Types', tableId: 't2' };
const leo = { id: 'l', name: 'Leo Marsh', space: 'Showcase', spaceId: 's1', table: 'People', tableId: 't1' };

test('an entity reached from another entity extends the trail; from anywhere else it starts fresh', () => {
  assert.deepEqual(pushTrail([], { page: 'db' }, ada), []);
  assert.deepEqual(pushTrail([], { page: 'entity', entity: ada }, board).map((e) => e.id), ['a']);
  const two = pushTrail([ada], { page: 'entity', entity: board }, leo);
  assert.deepEqual(two.map((e) => e.id), ['a', 'b']);
});

test('going back to an entity already on the trail truncates to it (no loops)', () => {
  const t = pushTrail([ada, board], { page: 'entity', entity: leo }, ada);
  assert.deepEqual(t, []);
  const t2 = pushTrail([ada, board], { page: 'entity', entity: leo }, board);
  assert.deepEqual(t2.map((e) => e.id), ['a']);
});

test('a refresh of the same entity leaves the trail alone', () => {
  assert.deepEqual(pushTrail([ada], { page: 'entity', entity: board }, board).map((e) => e.id), ['a']);
});

test('the trail is uncapped: every hop stays, oldest first', () => {
  let trail = [];
  let prev = { page: 'db' };
  for (let i = 0; i < 10; i++) {
    const e = { ...ada, id: `e${i}`, name: `E${i}` };
    trail = pushTrail(trail, prev, e);
    prev = { page: 'entity', entity: e };
  }
  assert.deepEqual(trail.map((e) => e.id), ['e0', 'e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8']);
  assert.equal(globalThis.weaveBreadcrumbs.MAX_TRAIL, undefined, 'no cap left to apply');
  const cut = pushTrail(trail, { page: 'entity', entity: { ...ada, id: 'e9' } }, { ...ada, id: 'e2' });
  assert.deepEqual(cut.map((e) => e.id), ['e0', 'e1']);
});

test('foldPlan: nothing folds when the trail fits', () => {
  const { foldPlan } = globalThis.weaveBreadcrumbs;
  assert.deepEqual(foldPlan([100, 100, 100], 300), []);
  assert.deepEqual(foldPlan([100, 100, 100, 100, 100], 600, { more: 40 }), []);
});

test('foldPlan: the middle folds in order until the rest and the button fit', () => {
  const { foldPlan } = globalThis.weaveBreadcrumbs;
  assert.deepEqual(foldPlan([100, 100, 100, 100, 100, 100], 400, { more: 40 }), [1, 2, 3]);
  assert.deepEqual(foldPlan([100, 100, 100, 100, 100, 100], 560, { more: 40 }), [1]);
});

test('foldPlan: given each crumb\'s floor, the last-but-one folds only when the kept crumbs overflow even at their floors (Issue #765)', () => {
  const { foldPlan } = globalThis.weaveBreadcrumbs;
  const mins = [39, 39, 39, 39, 39, 130];
  assert.deepEqual(foldPlan([200, 200, 200, 200, 200, 400], 231, { more: 40, mins }), [1, 2, 3, 4], 'a 231px dock box keeps the first crumb and the current one');
  assert.deepEqual(foldPlan([200, 200, 200, 200, 200, 400], 251, { more: 40, mins }), [1, 2, 3], 'a 251px box still keeps the last two, squeezed to their floors');
  assert.deepEqual(foldPlan([200, 200, 200, 200, 200, 400], 2000, { more: 40, mins }), [], 'nothing folds when the trail fits');
  assert.deepEqual(foldPlan([80, 90, 120], 200, { more: 40, mins: [39, 39, 84.5] }), [], 'a phone header squeezes the space crumb to its floor instead of folding it (Issues #1127, #1158)');
  assert.deepEqual(foldPlan([80, 90, 120], 150, { more: 40, mins: [39, 39, 84.5] }), [1], 'and folds it only when even the floors overflow');
  assert.deepEqual(foldPlan([39, 400], 100, { mins: [39, 130] }), [], 'two crumbs: nothing can fold');
  assert.deepEqual(foldPlan([60, 80, 70, 120, 120, 400], 200, { from: 5, more: 40, mins: [39, 39, 39, 39, 39, 130] }), [], 'the head kept by from never folds');
  assert.deepEqual(foldPlan([120, 60, 90, 60], 200, { more: 40, mins: [Infinity, Infinity, Infinity, 60], lead: true }), [0, 1], 'a dock folds its first crumb before its table, so table › #id stays (Feature #405)');
  assert.deepEqual(foldPlan([120, 60, 90, 60], 200, { more: 40, mins: [Infinity, Infinity, Infinity, 60] }), [1, 2], 'without lead the table folds and the first crumb stays');
});

test('foldFloor: the room the kept crumbs still need, which drops a path too narrow to hold even the current crumb (Issue #1403)', () => {
  const { foldFloor } = globalThis.weaveBreadcrumbs;
  assert.equal(foldFloor([39, 85], [], { more: 40, mins: [39, 84.5] }), 123.5, 'a phone record trail needs both floors and no fold button');
  assert.equal(foldFloor([39, 85], [], {}), 124, 'without floors a crumb needs its drawn width');
  assert.equal(foldFloor([200, 200, 400], [1], { more: 40, mins: [39, 39, 130] }), 209, 'a folded crumb gives its room to the button');
  assert.equal(foldFloor([], [], { more: 40 }), 0, 'an empty trail needs nothing');
  assert.ok(foldFloor([39, 85], [], { more: 40, mins: [39, 84.5] }) > 9, 'the 9 px left on an iPhone SE record bar cannot hold the trail, so the path drops out');
});

test('foldPlan: the first crumb and the last two never fold, whatever the box', () => {
  const { foldPlan } = globalThis.weaveBreadcrumbs;
  for (const n of [3, 4, 6, 12]) {
    const plan = foldPlan(Array(n).fill(150), 50, { more: 40 });
    assert.ok(!plan.includes(0), `n=${n}: the first crumb stays`);
    assert.ok(!plan.includes(n - 1) && !plan.includes(n - 2), `n=${n}: the last two stay`);
    assert.equal(plan.length, Math.max(0, n - 3), `n=${n}: everything else folds`);
  }
  assert.deepEqual(foldPlan([100, 300], 200), [], 'two crumbs: nothing can fold; the current crumb ellipsizes');
});

test('foldPlan: `from` keeps a head on screen (the full page keeps workspace › space › table and the first row)', () => {
  const { foldPlan } = globalThis.weaveBreadcrumbs;
  const plan = foldPlan([60, 80, 70, 120, 120, 120, 120, 200], 600, { from: 4, more: 40 });
  assert.deepEqual(plan, [4, 5]);
  assert.deepEqual(foldPlan([60, 80, 70, 120, 120, 200], 100, { from: 4, more: 40 }), [], 'from at the tail: nothing left to fold');
});

const adaH = { ...ada, publicId: 7, tableIcon: 'lucide:user', spaceIcon: 'lucide:briefcase' };
const boardH = { ...board, publicId: 3, tableIcon: 'lucide:cpu', spaceIcon: 'lucide:briefcase' };
const leoH = { ...leo, publicId: 9, tableIcon: 'lucide:user', spaceIcon: 'lucide:briefcase' };

test('entityCrumbs: with no trail the crumbs end at the table, which leaves the #id to row 2 (Issue #1878)', () => {
  const c = entityCrumbs('weave', [], boardH);
  assert.deepEqual(c.map((x) => [x.kind, x.label]), [['ws', 'weave'], ['space', 'Showcase'], ['table', 'Field Types']]);
  assert.equal(c[1].icon, 'lucide:briefcase', 'the space crumb wears the space icon');
  assert.equal(c[2].icon, 'lucide:cpu', 'the table crumb wears the table icon');
  assert.equal(c[2].href, '#/table/t2');
  assert.ok(c.every((x) => !x.current && x.publicId == null), 'no crumb is the record, and none carries its #id');
});

test('entityCrumbs: the head is where the path started; trail rows follow, and the table of the record ends the path (Issue #1878)', () => {
  const c = entityCrumbs('weave', [adaH], boardH);
  assert.deepEqual(c.map((x) => x.label), ['weave', 'Showcase', 'People', 'Ada Chen', 'Field Types']);
  assert.equal(c[3].href, '#/entity/a');
  assert.equal(c[3].current, false);
  assert.equal(c[3].icon, ROW_MARK, 'the first row sits behind its own table crumb, so it wears the row mark');
  assert.equal(c[3].title, 'People \u00b7 Ada Chen', 'the tooltip names the table');
  assert.deepEqual([c[4].kind, c[4].icon, c[4].href], ['table', 'lucide:cpu', '#/table/t2'], 'the hop into Field Types ends on its table');
  assert.deepEqual(entityCrumbs('weave', [adaH], leoH).map((x) => x.label), ['weave', 'Showcase', 'People', 'Ada Chen', 'People']);
});

test('entityCrumbs: no row crumb repeats the glyph of the crumb in front of it (Issue #746)', () => {
  const glyphs = (c) => c.map((x) => x.icon);
  assert.deepEqual(glyphs(entityCrumbs('weave', [adaH], leoH)).slice(2), ['lucide:user', ROW_MARK, 'lucide:user'], 'a row behind its own table wears the row mark');
  assert.deepEqual(glyphs(entityCrumbs('weave', [adaH], boardH)).slice(2), ['lucide:user', ROW_MARK, 'lucide:cpu'], 'a hop into another table keeps that table icon');
});

test('dockCrumbs: the earlier rows of the path, then space, table and the docked record number as one identity line (Feature #405)', () => {
  const one = dockCrumbs([adaH]);
  assert.deepEqual(one.map((c) => [c.kind, c.label, !!c.current]), [['space', 'Showcase', false], ['table', 'People', false], ['record', '#7', true]], 'one docked row: Showcase › People › #7');
  assert.deepEqual(one.map((c) => c.icon ?? null), [null, 'lucide:user', null], 'the table icon shows once');
  assert.ok(one[0].bare, 'the space crumb draws no icon');
  assert.equal(one[0].href, '#/space/s1');
  assert.equal(one[1].href, '#/table/t1');
  assert.equal(one[2].title, 'People #7 \u00b7 Ada Chen');
  const hop = dockCrumbs([adaH, boardH, leoH]);
  assert.deepEqual(hop.map((c) => [c.kind, c.label]), [['row', 'Ada Chen'], ['row', 'Sensor board'], ['space', 'Showcase'], ['table', 'People'], ['record', '#9']]);
  assert.deepEqual(hop.map((c) => c.publicId ?? null), [7, 3, null, null, null]);
  assert.equal(hop[1].icon, 'lucide:cpu', 'the hop into another table is its icon');
  assert.equal(hop[3].icon, 'lucide:user');
  assert.deepEqual(dockCrumbs([{ ...adaH, publicId: null }]).map((c) => c.kind), ['space', 'table'], 'a record without a number ends at its table');
  assert.deepEqual(dockCrumbs([]), []);
});

test('docTitle: <row or table> · <workspace>, the workspace alone, Weave with neither', () => {
  const { docTitle } = globalThis.weaveBreadcrumbs;
  assert.equal(docTitle('Issue', 'weave'), 'Issue · weave');
  assert.equal(docTitle('Acme Working Capital', 'studio'), 'Acme Working Capital · studio');
  assert.equal(docTitle(null, 'weave'), 'weave');
  assert.equal(docTitle('weave', 'weave'), 'weave');
  assert.equal(docTitle('  ', 'weave'), 'weave');
  assert.equal(docTitle('Deals', ''), 'Deals');
  assert.equal(docTitle(null, ''), 'Weave');
  assert.equal(docTitle(undefined, undefined), 'Weave');
});

test('rowTitle: <table> #<id> · <name>, the ref alone for an unnamed row, the name alone without a ref', () => {
  const { rowTitle } = globalThis.weaveBreadcrumbs;
  assert.equal(rowTitle({ table: 'Issue', publicId: 287, name: 'Slow: page load' }), 'Issue #287 · Slow: page load');
  assert.equal(rowTitle({ tableName: 'Deals', publicId: 1, name: 'Acme' }), 'Deals #1 · Acme');
  assert.equal(rowTitle({ table: 'Issue', publicId: 287, name: '  ' }), 'Issue #287');
  assert.equal(rowTitle({ table: 'Issue', publicId: 0, name: 'Zero' }), 'Issue #0 · Zero');
  assert.equal(rowTitle({ name: 'Loose row' }), 'Loose row');
  assert.equal(rowTitle({ table: 'Issue', name: 'No id' }), 'No id');
  assert.equal(rowTitle(null), '');
});

const N = () => globalThis.weaveBreadcrumbs;
const h = (id) => ({ id, name: id.toUpperCase(), tableId: 't1', table: 'People' });
const ids = (hops) => hops.map((x) => x.id);

test('nav: a fresh open starts the history; a hop extends it; reopening the current row keeps it', () => {
  const { navOpen, navHop, navPath, navCurrent } = N();
  let nav = navOpen(undefined, h('a'));
  assert.deepEqual(ids(navPath(nav)), ['a']);
  nav = navHop(nav, h('b'));
  nav = navHop(nav, h('c'));
  assert.deepEqual(ids(navPath(nav)), ['a', 'b', 'c']);
  assert.equal(navCurrent(nav).id, 'c');
  assert.equal(navOpen(nav, h('c')), nav, 'expand and collapse reopen the current row: the path survives the pose flip');
  assert.equal(navHop(nav, h('c')), nav, 'a hop to the row you are on changes nothing');
  assert.deepEqual(ids(navPath(navOpen(nav, h('z')))), ['z'], 'opening another row afresh starts over');
});

test('nav: the crumb cuts back on a revisit; Back and Forward replay the clicks', () => {
  const { navOpen, navHop, navBack, navForward, navPath, navCanBack, navCanForward } = N();
  let nav = navOpen(undefined, h('i583'));
  nav = navHop(nav, h('r54'));
  nav = navHop(nav, h('i589'));
  nav = navHop(nav, h('r54'));
  assert.deepEqual(ids(navPath(nav)), ['i583', 'r54'], 'crumb after click 3: #583 › v0.4.55');
  assert.ok(!navCanForward(nav));
  nav = navBack(nav);
  assert.deepEqual(ids(navPath(nav)), ['i583', 'r54', 'i589'], 'Back returns to #589, the row you came from');
  assert.ok(navCanForward(nav));
  nav = navForward(nav);
  assert.deepEqual(ids(navPath(nav)), ['i583', 'r54'], 'Forward returns to v0.4.55');
  nav = navBack(navBack(navBack(nav)));
  assert.deepEqual(ids(navPath(nav)), ['i583']);
  assert.ok(!navCanBack(nav), 'nothing before the first click');
  assert.equal(navBack(nav), nav);
  nav = navHop(navForward(nav), h('x'));
  assert.ok(!navCanForward(nav), 'a new hop after Back discards the forward stack');
  assert.deepEqual(ids(navPath(nav)), ['i583', 'r54', 'x']);
});

test('nav: navUpdate fills a hop in wherever it sits (a name learnt after the fetch, a rename)', () => {
  const { navOpen, navHop, navUpdate, navPath } = N();
  let nav = navHop(navOpen(undefined, { id: 'a' }), { id: 'b' });
  nav = navUpdate(nav, { id: 'a', name: 'Ada', publicId: 7 });
  assert.deepEqual(navPath(nav).map((x) => [x.id, x.name, x.publicId]), [['a', 'Ada', 7], ['b', undefined, undefined]]);
});

test('a trail row with an avatar wears it in the crumb in place of the row mark', () => {
  const face = { shape: 'round', initials: 'AC', hue: 'blue', file: null, badge: null };
  const crumbs = entityCrumbs('weave', [{ ...adaH, avatar: face }], leoH);
  assert.deepEqual(crumbs[3].avatar, face);
  assert.equal(entityCrumbs('weave', [adaH], leoH)[3].avatar, null);
  assert.equal(entityCrumbs('weave', [adaH], leoH)[3].icon, ROW_MARK);
  assert.deepEqual(dockCrumbs([{ ...leo, avatar: face }, ada])[0].avatar, face);
});
