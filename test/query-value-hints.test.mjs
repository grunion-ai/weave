import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { dispatchTool } from '../src/mcp.js';
import { withServer } from './lib/fixtures.mjs';

function stocked() {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'Task' });
  w.addField('Task', { name: 'Stage', type: 'workflow', config: { states: [{ name: 'Todo', default: true }, { name: 'Finished', category: 'done' }] } });
  w.addField('Task', { name: 'Kind', type: 'select', config: { options: [{ name: 'Bug' }, { name: 'Chore' }] } });
  w.addField('Task', { name: 'Tags', type: 'multiselect', config: { options: [{ name: 'Red' }, { name: 'Blue' }] } });
  w.addField('Task', { name: 'Est', type: 'number' });
  w.addField('Task', { name: 'Due', type: 'date' });
  w.addField('Task', { name: 'At', type: 'date', config: { grain: [], time: true } });
  w.createEntity('Task', { name: 'A', values: { Kind: 'Bug', Tags: ['Red'], Est: 3, Due: '2026-12-30', At: '09:30' } });
  w.createEntity('Task', { name: 'B', values: { Stage: 'Finished', Kind: 'Chore', Est: 8, Due: '2027-01-05', At: '14:00' } });
  return w;
}
const ask = (w, ...where) => w.query('Task', { where });

test('a state or option the field does not have answers no rows and a hint naming the ones it has (Issue #2122)', () => {
  const w = stocked();
  const stage = ask(w, ['Stage', '=', 'Done']);
  assert.equal(stage.total, 0);
  assert.deepEqual(stage.hints, ["Stage has no state 'Done'; it has Todo, Finished"]);
  assert.deepEqual(ask(w, ['Kind', 'in', ['Bugg', 'Chore']]).hints, ["Kind has no option 'Bugg'; it has Bug, Chore"]);
  assert.equal(ask(w, ['Kind', 'in', ['Bugg', 'Chore']]).total, 1);
  assert.deepEqual(ask(w, ['Tags', '!=', 'Green']).hints, ["Tags has no option 'Green'; it has Red, Blue"]);
  assert.deepEqual(w.query('Task', { where: { or: [['Stage', '=', 'Done'], ['Stage', '=', 'Done'], ['Est', '>', 5]] } }).hints, ["Stage has no state 'Done'; it has Todo, Finished"], 'said once');
});

test('a state or option matches without case, as a write takes it (Issue #2122)', () => {
  const w = stocked();
  for (const cond of [['Stage', '=', 'todo'], ['Kind', '=', 'bug'], ['Kind', 'in', ['BUG']], ['Tags', '=', 'red'], ['Stage', '!=', 'finished']]) {
    const page = ask(w, cond);
    assert.deepEqual(page.items.map((e) => e.name), ['A'], JSON.stringify(cond));
    assert.equal('hints' in page, false);
  }
});

test('an exact name wins over another option that differs in case or keeps that word as its id (Issue #2122)', () => {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'Part' });
  w.addField('Part', { name: 'Unit', type: 'select', config: { options: [{ id: 'mb', name: 'MB' }, { id: 'two', name: 'mb' }, { id: 'kb', name: 'Kilo' }, { id: 'four', name: 'kb' }] } });
  assert.deepEqual(w.findField(w.getTable('Part'), 'Unit').config.options.map((o) => [o.id, o.name]), [['mb', 'MB'], ['two', 'mb'], ['kb', 'Kilo'], ['four', 'kb']]);
  for (const [name, id] of [['x', 'mb'], ['y', 'two'], ['z', 'kb'], ['q', 'four']]) w.createEntity('Part', { name, values: { Unit: id } });
  const rows = (value) => w.query('Part', { where: [['Unit', '=', value]] }).items.map((e) => e.name);
  assert.deepEqual(rows('mb'), ['y']);
  assert.deepEqual(rows('MB'), ['x']);
  assert.deepEqual(rows('kb'), ['q']);
  assert.deepEqual(rows('kilo'), ['z']);
});

test('text that is no number answers a hint on a number field, and a number written as text still compares (Issue #2122)', () => {
  const w = stocked();
  const page = ask(w, ['Est', '>', 'three']);
  assert.equal(page.total, 0);
  assert.deepEqual(page.hints, ["Est holds numbers, and 'three' is not one"]);
  assert.equal(ask(w, ['Est', '>', '5']).total, 1);
  assert.equal('hints' in ask(w, ['Est', '>', '5']), false);
});

test('a date written another way compares as the date a write would store, and a clock value still works (Issue #2122)', () => {
  const w = stocked();
  assert.deepEqual(ask(w, ['Due', '<', '12/31/2026']).items.map((e) => e.name), ['A']);
  assert.deepEqual(ask(w, ['Due', '=', 'Dec 30, 2026']).items.map((e) => e.name), ['A']);
  assert.equal(ask(w, ['Due', '<', '2026-12-31']).total, 1);
  assert.deepEqual(ask(w, ['At', '<', '12:00']).items.map((e) => e.name), ['A']);
  assert.equal('hints' in ask(w, ['At', '<', '12:00']), false);
});

test('empty values, contains and the null state answer no hint (Issue #2122)', () => {
  const w = stocked();
  for (const cond of [['Stage', '=', ''], ['Stage', '=', null], ['Stage', 'contains', 'od'], ['Kind', 'is-empty'], ['Est', '=', null]]) assert.equal('hints' in ask(w, cond), false, JSON.stringify(cond));
});

test('stats, MCP and REST carry the hint (Issue #2122)', async () => {
  const w = stocked();
  const where = [['Stage', '=', 'Done']];
  const hints = ["Stage has no state 'Done'; it has Todo, Finished"];
  assert.deepEqual(w.tableStats('Task', { where }).hints, hints);
  assert.equal(w.tableStats('Task', { where: [['Stage', '=', 'todo']] }).rows, 1);
  assert.equal('hints' in w.tableStats('Task', { where: [['Stage', '=', 'todo']] }), false);
  assert.deepEqual(dispatchTool(w, 'weave_query', { db: 'Task', where }).hints, hints);
  await withServer(w, async ({ port }) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/tables/Task/query`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ where }) });
    assert.deepEqual((await res.json()).hints, hints);
  });
});

test('a long option list is cut to the nearest names in the hint (Issue #2122)', () => {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'City' });
  w.addField('City', { name: 'Zone', type: 'select', config: { options: Array.from({ length: 60 }, (_, i) => ({ name: `Zone ${i}` })) } });
  const [hint] = w.query('City', { where: [['Zone', '=', 'Zone 7b']] }).hints;
  assert.match(hint, /^Zone has no option 'Zone 7b'; nearest of its 60: Zone 7/);
  assert.ok(hint.length < 200);
});

function lowered(fn) {
  const real = String.prototype.toLowerCase;
  let calls = 0;
  String.prototype.toLowerCase = function () { calls += 1; return real.call(this); };
  try { return { result: fn(), calls }; } finally { String.prototype.toLowerCase = real; }
}

test('a long list of unknown values answers a few hints and searches no more names than it says (Issue #2122)', () => {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'City' });
  w.addField('City', { name: 'Zone', type: 'select', config: { options: Array.from({ length: 1000 }, (_, i) => ({ name: `Zone ${i}` })) } });
  w.addField('City', { name: 'Size', type: 'number' });
  w.createEntity('City', { name: 'x', values: { Zone: 'Zone 5', Size: 1 } });
  const unknown = Array.from({ length: 1000 }, (_, i) => `Area ${i}`);
  const { result: page, calls } = lowered(() => w.query('City', { where: [['Zone', 'in', [...unknown, 'zone 5']]] }));
  assert.equal(page.total, 1);
  assert.equal(page.hints.length, 5);
  assert.ok(calls < 100_000, `${calls} names folded for five hints`);
  assert.equal(w.query('City', { where: [['Size', 'in', unknown]] }).hints.length, 5);
  const same = Array.from({ length: 1000 }, () => 'Area');
  const list = lowered(() => w.query('City', { where: [['Zone', 'in', same]] }));
  assert.equal(list.result.hints.length, 1);
  assert.ok(list.calls < 100_000, `one name a thousand times folded ${list.calls} names`);
  const conditions = lowered(() => w.query('City', { where: { or: same.map((v) => ['Zone', '=', v]) } }));
  assert.equal(conditions.result.hints.length, 1);
  assert.ok(conditions.calls < 100_000, `a thousand conditions folded ${conditions.calls} names`);
});
