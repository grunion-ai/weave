import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';

function seed() {
  const w = new Weave();
  for (const name of ['People', 'Money', 'Yard', 'Boats']) w.createSpace({ name });
  w.createTable({ space: 'People', name: 'Contacts' });
  return w;
}
const shape = (w) => w.listSpaceGroups().map((g) => [g.name, g.spaces.map((id) => w.getSpace(id).name)]);
const order = (w) => w.listSpaces().filter((s) => !s.system).map((s) => s.name);

test('a workspace starts with no groups; a group is made empty, named once, and listed in order', () => {
  const w = seed();
  assert.deepEqual(w.listSpaceGroups(), []);
  const office = w.createSpaceGroup({ name: 'Office' });
  assert.deepEqual(Object.keys(office).sort(), ['id', 'name', 'spaces']);
  w.createSpaceGroup({ name: 'Yard work' });
  assert.deepEqual(shape(w), [['Office', []], ['Yard work', []]]);
  assert.throws(() => w.createSpaceGroup({ name: 'office' }), /already has a group called Office/);
  assert.throws(() => w.createSpaceGroup({ name: '  ' }), /Group name is required/);
  assert.throws(() => w.createSpaceGroup({}), /Group name is required/);
});

test('a space moves into a group, to another group and out again, and keeps its tables', () => {
  const w = seed();
  w.createSpaceGroup({ name: 'Office' });
  const yard = w.createSpaceGroup({ name: 'Yard work' });
  w.updateSpace('People', { group: 'Office' });
  w.updateSpace('Money', { group: 'office' });
  w.updateSpace('Yard', { group: yard.id });
  assert.deepEqual(shape(w), [['Office', ['People', 'Money']], ['Yard work', ['Yard']]]);
  w.updateSpace('Money', { group: 'Yard work', position: 1 });
  assert.deepEqual(shape(w), [['Office', ['People']], ['Yard work', ['Money', 'Yard']]], 'position counts among all the spaces without the one that moves, so 1 lands before Yard');
  w.updateSpace('People', { group: null });
  assert.deepEqual(shape(w), [['Office', []], ['Yard work', ['Money', 'Yard']]]);
  assert.equal(w.getSpace('People').groupId, undefined);
  assert.equal(w.listTables(w.getSpace('People').id).length, 1);
  assert.throws(() => w.updateSpace('Boats', { group: 'Nope' }), /Group 'Nope' not found/);
  const system = w.listSpaces().find((s) => s.system);
  if (system) assert.throws(() => w.updateSpace(system.id, { group: 'Office' }), /system space/);
});

test('the schema names each space\'s group, so every door reads the same grouping', () => {
  const w = seed();
  const office = w.createSpaceGroup({ name: 'Office' });
  w.updateSpace('Money', { group: 'Office' });
  const described = w.describeSchema().filter((s) => !s.system).map((s) => [s.space, s.group ?? null, s.groupId ?? null]);
  assert.deepEqual(described, [['People', null, null], ['Money', 'Office', office.id], ['Yard', null, null], ['Boats', null, null]]);
});

test('a group is renamed and moved; another group\'s name is refused', () => {
  const w = seed();
  w.createSpaceGroup({ name: 'Office' });
  w.createSpaceGroup({ name: 'Yard work' });
  w.createSpaceGroup({ name: 'Archive' });
  assert.equal(w.updateSpaceGroup('Office', { name: 'Front office' }).name, 'Front office');
  assert.equal(w.updateSpaceGroup('Front office', { name: 'front office' }).name, 'front office', 'its own name in another case is a rename');
  assert.throws(() => w.updateSpaceGroup('Archive', { name: 'yard work' }), /already has a group called Yard work/);
  w.updateSpaceGroup('Archive', { position: 0 });
  assert.deepEqual(w.listSpaceGroups().map((g) => g.name), ['Archive', 'front office', 'Yard work']);
  assert.throws(() => w.updateSpaceGroup('Archive', { position: -1 }), /position/);
  assert.throws(() => w.updateSpaceGroup('Nope', { name: 'x' }), /Group 'Nope' not found/);
});

test('deleting a group never deletes a space: its spaces stay in the list, in their order', () => {
  const w = seed();
  w.createSpaceGroup({ name: 'Office' });
  w.updateSpace('People', { group: 'Office' });
  w.updateSpace('Yard', { group: 'Office' });
  w.deleteSpace('Yard');
  const before = order(w);
  const gone = w.deleteSpaceGroup('Office');
  assert.equal(gone.deleted, true);
  assert.deepEqual(gone.spaces.map((id) => w.state.spaces[id].name).sort(), ['People', 'Yard'], 'the answer names the spaces it let go, trashed ones too');
  assert.deepEqual(w.listSpaceGroups(), []);
  assert.deepEqual(order(w), before);
  w.restoreSpace('Yard');
  assert.equal(w.getSpace('Yard').groupId, undefined, 'a restored space does not point at a group that is gone');
  assert.equal(w.listTables(w.getSpace('People').id).length, 1);
});

test('groups are workspace structure: an architect changes them, an editor reads them, and each change is in the audit log', () => {
  const w = seed();
  const arch = w.createAccount({ name: 'arch', role: 'architect' }).account;
  const ed = w.createAccount({ name: 'ed', role: 'editor' }).account;
  w.asAccount(arch, () => w.createSpaceGroup({ name: 'Office' }));
  assert.throws(() => w.asAccount(ed, () => w.createSpaceGroup({ name: 'Mine' })), /needs an architect/);
  assert.throws(() => w.asAccount(ed, () => w.updateSpaceGroup('Office', { name: 'Mine' })), /needs an architect/);
  assert.throws(() => w.asAccount(ed, () => w.deleteSpaceGroup('Office')), /needs an architect/);
  assert.throws(() => w.asAccount(ed, () => w.updateSpace('People', { group: 'Office' })), /architect/);
  assert.deepEqual(w.asAccount(ed, () => w.listSpaceGroups().map((g) => g.name)), ['Office']);
  w.asAccount(arch, () => { w.updateSpace('People', { group: 'Office' }); w.updateSpaceGroup('Office', { name: 'Desk' }); w.deleteSpaceGroup('Desk'); });
  const log = w.listAudit({ limit: 50 });
  const actions = (log.items ?? log).map((a) => a.action);
  for (const a of ['space-group-created', 'space-updated', 'space-group-updated', 'space-group-deleted']) assert.ok(actions.includes(a), `${a} is in the audit log: ${actions}`);
});

test('a private space a person cannot see is left out of the group they read', () => {
  const w = seed();
  w.createAccount({ name: 'root', role: 'architect' });
  const ed = w.createAccount({ name: 'ed', role: 'editor' }).account;
  w.createSpaceGroup({ name: 'Office' });
  w.updateSpace('People', { group: 'Office' });
  w.updateSpace('Money', { group: 'Office', access: 'private' });
  assert.deepEqual(w.asAccount(ed, () => shape(w)), [['Office', ['People']]]);
  assert.deepEqual(shape(w), [['Office', ['People', 'Money']]]);
});

test('a change to groups moves the schema version, so every open browser redraws its navigation', () => {
  const w = seed();
  const v0 = w.schemaVersion();
  w.createSpaceGroup({ name: 'Office' });
  const v1 = w.schemaVersion();
  w.updateSpace('People', { group: 'Office' });
  assert.ok(v0 !== v1 && v1 !== w.schemaVersion());
});
