import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { STATES, T, add, dues, make, rows, tick, turnOn } from './lib/repeats.mjs';
import { tempDir } from './lib/temp.mjs';

const file = () => join(tempDir('weave-repeat-'), 'w.db');
const daily = (w, due = '2026-12-20', extra = {}) => w.setRepeat({ record: add(w, 'A', due).id, rule: 'FREQ=DAILY', ...extra });

test('a reopened workspace carries on from its cursor, in the middle of a pile', () => {
  const path = file();
  const w = make({ path });
  turnOn(w);
  const r = daily(w);
  assert.equal(tick(w, '2026-12-22T07:00:00Z'), 2);
  const held = JSON.stringify(w.getEntity(r.id));
  w.store.close();
  const again = make({ path });
  assert.equal(JSON.stringify(again.getEntity(r.id)), held);
  assert.equal(tick(again, '2026-12-22T07:01:00Z'), 0);
  assert.equal(tick(again, '2026-12-24T07:00:00Z'), 2);
  assert.deepEqual(dues(again, r.id), ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
  again.store.close();
});

test('two engines on one file make each date once', () => {
  const path = file();
  const a = make({ path });
  turnOn(a);
  const r = daily(a);
  const b = make({ path });
  assert.equal(tick(a, '2026-12-22T07:00:00Z') + tick(b, '2026-12-22T07:00:00Z'), 2);
  assert.equal(tick(b, '2026-12-24T07:00:00Z') + tick(a, '2026-12-24T07:00:00Z'), 2);
  a.maybeRefresh();
  assert.deepEqual(dues(a, r.id), ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
  assert.equal(new Set(rows(a, r.id).map((x) => a.getEntity(x.id).publicId)).size, 5);
  a.store.close();
  b.store.close();
});

test('two engines that both turn repeats on share one System/Repeats table', () => {
  const path = file();
  const a = make({ path });
  a.createTable({ space: 'Home', name: 'Chores' });
  a.addField('Chores', { name: 'When', type: 'date' });
  a.addField('Chores', { name: 'State', type: 'workflow', config: { states: STATES } });
  const b = make({ path });
  turnOn(a);
  turnOn(b, 'Chores');
  a.maybeRefresh();
  for (const w of [a, b]) {
    assert.equal(Object.values(w.state.tables).filter((t) => t.system === 'repeats').length, 1);
    assert.deepEqual(w.registryReport().problems, []);
    assert.ok(w.getTable('Tasks').repeats && w.getTable('Chores').repeats);
  }
  a.store.close();
  b.store.close();
});

const health = (w, id) => { const r = w.listRepeats().find((x) => x.id === id); return [r.health, r.reason]; };

test('a deleted date field fails that pattern alone, keeps its cursor, and restoring it catches up', () => {
  const w = make();
  turnOn(w);
  const r = daily(w);
  w.createTable({ space: 'Home', name: 'Chores' });
  w.addField('Chores', { name: 'When', type: 'date' });
  w.addField('Chores', { name: 'State', type: 'workflow', config: { states: STATES } });
  turnOn(w, 'Chores');
  const chore = w.setRepeat({ record: w.createEntity('Chores', { name: 'C', values: { When: '2026-12-20' } }).id, rule: 'FREQ=DAILY' });
  tick(w, '2026-12-21T07:00:00Z');
  const field = w.getField('Tasks', 'Due Date').id;
  w.deleteField('Tasks', 'Due Date');
  assert.equal(tick(w, '2026-12-23T07:00:00Z'), 2, 'the other table goes on');
  assert.equal(w.listEntities(w.getTable('Chores').id).length, 4);
  assert.equal(health(w, r.id)[0], 'Failed');
  assert.match(health(w, r.id)[1], /date field.*deleted/);
  assert.deepEqual(health(w, chore.id), ['Healthy', null]);
  assert.equal(w.getEntity(r.id).repeat.through, '2026-12-21');
  const settled = JSON.stringify(w.state);
  assert.equal(tick(w, '2026-12-23T07:01:00Z'), 0);
  assert.equal(JSON.stringify(w.state), settled, 'a pattern that still fails for the same reason is not written again');
  w.restoreField('Tasks', field);
  assert.equal(tick(w, '2026-12-23T07:02:00Z'), 2);
  assert.deepEqual(health(w, r.id), ['Healthy', null]);
});

function twoTables(w) {
  turnOn(w);
  w.createTable({ space: 'Home', name: 'Chores' });
  w.addField('Chores', { name: 'When', type: 'date' });
  w.addField('Chores', { name: 'State', type: 'workflow', config: { states: STATES } });
  turnOn(w, 'Chores');
  const task = daily(w, '2026-12-23');
  const chore = w.setRepeat({ record: w.createEntity('Chores', { name: 'C', values: { When: '2026-12-23' } }).id, rule: 'FREQ=DAILY' });
  return { task, chore };
}

test('a status or date field that changed its type fails that pattern by name, and the others go on', () => {
  for (const [field, patch, say] of [['State', { type: 'select' }, /no longer a status/], ['Due Date', { config: { grain: ['year', 'month'] } }, /full day/]]) {
    const w = make();
    const { task, chore } = twoTables(w);
    w.updateField('Tasks', field, patch);
    assert.equal(tick(w, '2026-12-24T07:00:00Z'), 1, field);
    assert.match(health(w, task.id)[1], say);
    assert.deepEqual(health(w, chore.id), ['Healthy', null]);
    assert.throws(() => w.skipRepeat(task.id), say);
    assert.equal(w.stopRepeat(task.id).on, false);
  }
});

test('an unexpected error in one pattern is stamped once and does not reach the others', () => {
  for (const path of [null, file()]) {
    const w = make({ path });
    const { task, chore } = twoTables(w);
    w.getEntity(task.id).repeat.template.values = null;
    w.updateRepeat(task.id, { missed: 'stack' });
    const said = console.error;
    const lines = [];
    console.error = (x) => lines.push(x);
    try {
      assert.equal(tick(w, '2026-12-24T07:00:00Z'), 1);
      assert.equal(tick(w, '2026-12-24T07:01:00Z'), 0);
    } finally { console.error = said; }
    assert.match(health(w, task.id)[1], /stopped on an error/);
    assert.equal(lines.length, 1);
    assert.equal(health(w, chore.id)[0], 'Healthy');
    w.store.close?.();
  }
});

test('renamed options on System/Repeats never stop a repeat, a stop or the table switch', () => {
  const w = make();
  turnOn(w);
  const r = daily(w, '2026-12-23');
  for (const [field, was] of [['Missed', 'Stack'], ['Health', 'Healthy']]) {
    const options = w.getField('System/Repeats', field).config.options.map((o) => ({ ...o, name: o.name === was ? `${was} (renamed)` : o.name }));
    w.updateField('System/Repeats', field, { config: { options } });
  }
  assert.equal(tick(w, '2026-12-24T07:00:00Z'), 1);
  assert.equal(w.readEntity(r.id).fields.Missed, 'Stack (renamed)');
  assert.equal(w.stopRepeat(r.id).on, false);
  assert.equal(w.updateTable('Tasks', { repeats: false }).repeats, undefined);
});

test('a repeat whose cause is fixed reads Healthy on the next tick, with nothing due', () => {
  const w = make();
  turnOn(w);
  const r = daily(w, '2026-12-23');
  tick(w, '2026-12-24T07:00:00Z');
  const field = w.getField('Tasks', 'Due Date').id;
  w.deleteField('Tasks', 'Due Date');
  tick(w, '2026-12-24T08:00:00Z');
  assert.equal(health(w, r.id)[0], 'Failed');
  w.restoreField('Tasks', field);
  assert.equal(tick(w, '2026-12-24T08:01:00Z'), 0);
  assert.deepEqual(health(w, r.id), ['Healthy', null]);
  const settled = JSON.stringify(w.state);
  tick(w, '2026-12-24T08:02:00Z');
  assert.equal(JSON.stringify(w.state), settled);
});

test('a trashed table waits, and a purged one never throws', () => {
  const w = make();
  turnOn(w);
  const r = daily(w);
  const id = w.getTable('Tasks').id;
  w.deleteTable('Tasks');
  assert.equal(tick(w, '2026-12-22T07:00:00Z'), 0);
  assert.match(health(w, r.id)[1], /trash/);
  w.restoreTable(id);
  assert.equal(tick(w, '2026-12-22T07:00:00Z'), 2);
  w.deleteTable('Tasks', { hard: true });
  assert.equal(tick(w, '2026-12-23T07:00:00Z'), 0);
  assert.match(health(w, r.id)[1], /deleted/);
  assert.equal(w.stopRepeat(r.id).on, false);
  assert.equal(tick(w, '2026-12-24T07:00:00Z'), 0);
});

test('a required field with no value in the pattern fails by name, and filling the pattern catches up', () => {
  const w = make();
  turnOn(w);
  const e = add(w, 'A', '2026-12-20');
  const r = w.setRepeat({ record: e.id, rule: 'FREQ=DAILY' });
  w.addField('Tasks', { name: 'Owner', type: 'text', config: { required: true } });
  assert.equal(tick(w, '2026-12-22T07:00:00Z'), 0);
  assert.match(health(w, r.id)[1], /Owner.*required/);
  assert.equal(w.getEntity(r.id).repeat.through, '2026-12-20', 'the date the task itself stands for');
  assert.equal(rows(w).length, 1);
  w.updateEntity(e.id, { Owner: 'Sam' });
  w.updateRepeat(r.id, { template: e.id });
  assert.equal(tick(w, '2026-12-22T07:01:00Z'), 2);
  assert.equal(w.readEntity(rows(w, r.id)[2].id).fields.Owner, 'Sam');
});

test('a value the table no longer holds is left out instead of failing the date', () => {
  const w = make();
  w.addField('Tasks', { name: 'Priority', type: 'select', config: { options: [{ name: 'P1' }, { name: 'P2' }] } });
  w.addField('Tasks', { name: 'Old', type: 'text' });
  w.createTable({ space: 'Home', name: 'Area' });
  w.addRelation('Tasks', { name: 'Area', targetDb: 'Area', cardinality: 'many-to-one', inverseName: 'Tasks' });
  const area = w.createEntity('Area', { name: 'House' });
  turnOn(w);
  const r = w.setRepeat({ record: add(w, 'A', '2026-12-23', { Priority: 'P1', Old: 'x', Area: area.id }).id, rule: 'FREQ=DAILY' });
  w.deleteField('Tasks', 'Old', { hard: true });
  w.updateField('Tasks', 'Priority', { config: { options: w.getField('Tasks', 'Priority').config.options.slice(1) } });
  w.deleteEntity(area.id);
  assert.equal(tick(w, '2026-12-24T07:00:00Z'), 1);
  const made = w.readEntity(rows(w, r.id)[1].id);
  assert.equal(made.fields.Priority, null);
  assert.equal(made.fields.Area, null);
});

test('an export restored into another workspace goes on from the same cursor', () => {
  const w = make();
  turnOn(w);
  const r = daily(w);
  tick(w, '2026-12-22T07:00:00Z');
  const dump = JSON.parse(JSON.stringify(w.exportJSON()));
  const other = new Weave();
  other.now = () => T('2026-12-24T15:00:00Z');
  other.importJSON(dump);
  assert.deepEqual(other.registryReport().problems, []);
  assert.equal(other.getEntity(r.id).repeat.through, '2026-12-22');
  assert.equal(tick(other, '2026-12-24T07:00:00Z'), 2);
  assert.deepEqual(dues(other, r.id), ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
  assert.equal(tick(other, '2026-12-24T07:01:00Z'), 0);
});

test('turning the table off pauses its patterns, and on again does not fill the pause', () => {
  const w = make();
  turnOn(w);
  const r = daily(w);
  tick(w, '2026-12-21T07:00:00Z');
  w.updateTable('Tasks', { repeats: false });
  assert.equal(w.listRepeats()[0].paused, true);
  assert.equal(tick(w, '2026-12-24T07:00:00Z'), 0);
  assert.equal(rows(w, r.id).length, 2);
  turnOn(w);
  assert.equal(tick(w, '2026-12-24T07:00:00Z'), 1);
  assert.deepEqual(dues(w, r.id), ['2026-12-20', '2026-12-21', '2026-12-24']);
});

test('older code keeps the new keys: the state passes through a save it does not understand', () => {
  const path = file();
  const w = make({ path });
  turnOn(w);
  const r = daily(w);
  tick(w, '2026-12-21T07:00:00Z');
  w.updateEntity(rows(w, r.id)[1].id, { State: 'Done' });
  w.store.close();
  const again = make({ path });
  assert.equal(again.getEntity(rows(again, r.id)[1].id).series.on, '2026-12-21');
  assert.equal(again.getEntity(r.id).repeat.rule, 'FREQ=DAILY');
  again.store.close();
});
