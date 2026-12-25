import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { T, add, make, rows, tick, turnOn } from './lib/repeats.mjs';
import { tempDir } from './lib/temp.mjs';

const SKIP_KINDS = new Set(['tables', 'views', 'repeats']);
const snap = (w) => JSON.stringify(w.state);
const system = (w) => Object.values(w.state.tables).filter((t) => t.system);
const sysRows = (w) => Object.values(w.state.entities).filter((e) => w.state.tables[e.dbId]?.system).map((e) => [w.state.tables[e.dbId].system, JSON.stringify(e)]);

test('with repeats off, a tick changes nothing at all and makes no system table', () => {
  const w = make();
  add(w, 'A', '2026-12-01');
  const before = snap(w);
  const kinds = system(w).map((t) => t.system).sort();
  assert.equal(tick(w, '2027-12-24T07:00:00Z'), 0);
  assert.equal(snap(w), before);
  assert.deepEqual(system(w).map((t) => t.system).sort(), kinds);
  assert.ok(!kinds.includes('repeats'));
});

test('the first table to turn repeats on makes System/Repeats, and only adds to the registry', () => {
  const path = join(tempDir('weave-repeat-late-'), 'w.db');
  const w = make({ path });
  add(w, 'A', '2026-12-01');
  const tables = new Map(system(w).map((t) => [t.system, JSON.stringify(t)]));
  const rowsBefore = sysRows(w);
  assert.deepEqual(w.registryReport().problems, []);
  turnOn(w);
  assert.equal(system(w).filter((t) => t.system === 'repeats').length, 1);
  for (const t of system(w)) if (tables.has(t.system)) assert.equal(JSON.stringify(t).replace(/"publicIdCounter":\d+/, ''), tables.get(t.system).replace(/"publicIdCounter":\d+/, ''), `System/${t.name} keeps its shape`);
  const after = new Set(sysRows(w).map(([, json]) => json));
  for (const [kind, json] of rowsBefore) {
    if (after.has(json)) continue;
    assert.ok(['spaces', 'workspaces'].includes(kind), `a ${kind} row is untouched: ${json.slice(0, 160)}`);
    const was = JSON.parse(json);
    const now = w.getEntity(was.id);
    for (const [id, value] of Object.entries(was.values)) {
      if (!Array.isArray(value)) assert.deepEqual(now.values[id], value);
      else assert.deepEqual(now.values[id].slice(0, value.length), value, 'a list of tables or views only grew');
    }
    assert.deepEqual(now.docs, was.docs);
  }
  const known = new Set(rowsBefore.map(([, json]) => JSON.parse(json).id));
  const added = sysRows(w).filter(([, json]) => !known.has(JSON.parse(json).id));
  assert.ok(added.every(([kind]) => SKIP_KINDS.has(kind)), `new rows describe the new table: ${added.map(([k]) => k)}`);
  assert.deepEqual(w.registryReport().problems, []);
  const settled = snap(w);
  w.syncRegistry();
  assert.equal(snap(w), settled, 'the registry needs no further sync');
  assert.deepEqual(w.rebuildRegistry().remaining, []);
  w.store.close();
  const again = new Weave({ path });
  assert.deepEqual(JSON.parse(JSON.stringify(again.state.tables)), JSON.parse(settled).tables, 'a reopen changes no table');
  assert.equal(system(again).filter((t) => t.system === 'repeats').length, 1);
  assert.deepEqual(again.registryReport().problems, []);
  again.store.close();
});

test('turning a second table on, and off, and on makes no second system table', () => {
  const w = make();
  turnOn(w);
  w.createTable({ space: 'Home', name: 'Chores' });
  w.addField('Chores', { name: 'When', type: 'date' });
  w.addField('Chores', { name: 'Stage', type: 'workflow', config: { states: ['Open', { name: 'Done', category: 'done' }] } });
  turnOn(w, 'Chores');
  w.updateTable('Tasks', { repeats: false });
  turnOn(w);
  assert.equal(system(w).filter((t) => t.system === 'repeats').length, 1);
  assert.deepEqual(w.registryReport().problems, []);
});

test('existing tasks stay byte-identical when a table turns repeats on, off, and on again', () => {
  const w = make();
  for (let i = 0; i < 5; i++) add(w, `Task ${i}`, `2026-12-0${i + 1}`);
  const tasks = () => JSON.stringify(w.listEntities(w.getTable('Tasks').id));
  const before = tasks();
  turnOn(w);
  assert.equal(tasks(), before);
  tick(w, '2027-01-24T07:00:00Z');
  assert.equal(tasks(), before);
  w.updateTable('Tasks', { repeats: null });
  assert.equal(tasks(), before);
  assert.equal('repeats' in w.getTable('Tasks'), false);
});

test('choosing Repeat adds one link to one task and leaves its fields and every other task alone', () => {
  const w = make();
  const e = add(w, 'A', '2026-12-20');
  const other = add(w, 'B', '2026-12-20');
  turnOn(w);
  const was = JSON.parse(JSON.stringify(e));
  const otherWas = JSON.stringify(other);
  const r = w.setRepeat({ record: e.id, rule: 'FREQ=DAILY' });
  assert.deepEqual(JSON.parse(JSON.stringify(w.getEntity(e.id))), { ...was, series: { id: r.id, on: '2026-12-20' } });
  tick(w, '2026-12-24T07:00:00Z');
  assert.deepEqual(JSON.parse(JSON.stringify(w.getEntity(e.id))), { ...was, series: { id: r.id, on: '2026-12-20' } });
  assert.equal(JSON.stringify(w.getEntity(other.id)), otherWas);
});

test('subtasks stay with their parent, and a relation that owns nothing is carried', () => {
  const w = make();
  w.addRelation('Tasks', { name: 'Parent', targetDb: 'Tasks', cardinality: 'many-to-one', inverseName: 'Subtasks' });
  w.createTable({ space: 'Home', name: 'Area' });
  w.addRelation('Tasks', { name: 'Area', targetDb: 'Area', cardinality: 'many-to-one', inverseName: 'Tasks' });
  w.addRelation('Tasks', { name: 'Tags', targetDb: 'Area', cardinality: 'many-to-many', inverseName: 'Tagged' });
  w.addRelation('Tasks', { name: 'Slot', targetDb: 'Area', cardinality: 'one-to-one', inverseName: 'Held By' });
  const area = w.createEntity('Area', { name: 'House' });
  const parent = add(w, 'Clean', '2026-12-23', { Area: area.id, Tags: [area.id], Slot: area.id });
  const kids = ['Kitchen', 'Bath'].map((n) => add(w, n, null, { Parent: parent.id }));
  turnOn(w);
  const r = w.setRepeat({ record: parent.id, rule: 'FREQ=DAILY' });
  tick(w, '2026-12-24T07:00:00Z');
  const made = w.readEntity(rows(w, r.id)[1].id);
  assert.equal(made.fields.Area.name, 'House');
  assert.deepEqual(made.fields.Tags.map((x) => x.name), ['House']);
  assert.equal(made.fields.Slot, null, 'a one-to-one link stays where it is');
  assert.deepEqual(made.fields.Subtasks, []);
  assert.deepEqual(w.readEntity(parent.id).fields.Subtasks.map((x) => x.name), ['Kitchen', 'Bath']);
  for (const k of kids) assert.equal(w.readEntity(k.id).fields.Parent.id, parent.id);
});

test('generation closes a task only in latest mode, and only one of its own series', () => {
  const w = make();
  turnOn(w);
  const stack = w.setRepeat({ record: add(w, 'Stacked', '2026-12-20').id, rule: 'FREQ=DAILY' });
  const latest = w.setRepeat({ record: add(w, 'Latest', '2026-12-20').id, rule: 'FREQ=DAILY', missed: 'latest' });
  const loose = add(w, 'Loose', '2026-12-01');
  tick(w, '2026-12-24T07:00:00Z');
  assert.ok(rows(w, stack.id).every((x) => x.state === 'Open'));
  assert.equal(rows(w, latest.id).filter((x) => x.state === 'Open').length, 1);
  assert.equal(w.readEntity(loose.id).fields.State, 'Open');
});

test('a tick with nothing due writes nothing', () => {
  const path = join(tempDir('weave-repeat-quiet-'), 'w.db');
  const w = make({ path });
  turnOn(w);
  w.setRepeat({ record: add(w, 'A', '2026-12-23').id, rule: 'FREQ=DAILY' });
  tick(w, '2026-12-24T07:00:00Z');
  const proto = Object.getPrototypeOf(w.store);
  const orig = proto.save;
  let writes = 0;
  proto.save = function (...a) { writes++; return orig.apply(this, a); };
  const before = snap(w);
  try { for (let i = 1; i < 10; i++) w.runRepeats({ now: T(`2026-12-24T07:0${i}:00Z`) }); } finally { proto.save = orig; }
  assert.equal(writes, 0);
  assert.equal(snap(w), before);
  w.store.close();
});

test('the cursor lives on the pattern, so a generated date does not read as a schema change', () => {
  const w = make();
  turnOn(w);
  w.setRepeat({ record: add(w, 'A', '2026-12-20').id, rule: 'FREQ=DAILY' });
  const before = w.schemaVersion();
  tick(w, '2026-12-24T07:00:00Z');
  assert.equal(w.schemaVersion(), before);
});

test('a copied, moved or re-created table row is not part of the series, and a copied table has repeats off', () => {
  const w = make();
  turnOn(w);
  const e = add(w, 'A', '2026-12-20');
  w.setRepeat({ record: e.id, rule: 'FREQ=DAILY' });
  const copy = w.duplicateTable('Tasks');
  assert.equal(copy.repeats, undefined);
  const { moved } = w.bulk([e.id], 'move', { table: copy.id });
  assert.equal(w.getEntity(moved[0].to).series, undefined);
});
