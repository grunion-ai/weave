import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';

function sales() {
  const w = new Weave();
  w.createSpace({ name: 'Sales' });
  const owner = w.createTable({ space: 'Sales', name: 'Owner' });
  const deal = w.createTable({ space: 'Sales', name: 'Deal' });
  const note = w.createTable({ space: 'Sales', name: 'Note' });
  w.addField(deal.id, { name: 'Amount', type: 'number' });
  w.addRelation(deal.id, { name: 'Owner', targetDb: owner.id, cardinality: 'many-to-one', inverseName: 'Deals' });
  w.addRelation(note.id, { name: 'Deal', targetDb: deal.id, cardinality: 'many-to-one', inverseName: 'Notes' });
  const maya = w.createEntity(owner.id, { name: 'Maya' });
  const d1 = w.createEntity(deal.id, { name: 'd1', values: { Owner: maya.id, Amount: 5 } });
  const n1 = w.createEntity(note.id, { name: 'n1', values: { Deal: d1.id } });
  const add = {
    ownerName: () => w.addField(deal.id, { name: 'Owner name', type: 'lookup', config: { relationField: 'Owner', targetField: 'Name' } }),
    shout: () => w.addField(deal.id, { name: 'Shout', type: 'formula', config: { expression: 'upper([Owner name])' } }),
    dealOwner: () => w.addField(note.id, { name: 'Deal owner', type: 'lookup', config: { relationField: 'Deal', targetField: 'Owner name' } }),
    total: () => w.addField(owner.id, { name: 'Total', type: 'rollup', config: { relationField: 'Deals', targetField: 'Amount', aggregate: 'sum' } }),
  };
  const read = (row, field) => w.readEntity(row.id).fields[field];
  const fields = (t) => Object.values(w.getTable(t.id).fields).map((f) => f.name);
  return { w, owner, deal, note, maya, d1, n1, add, read, fields };
}

const refusal = (fn) => { try { fn(); } catch (err) { return err.message; } return null; };

test('a relation whose lookup is read is refused, naming each reader and what it reads through (Issue #1743)', () => {
  const x = sales();
  x.add.ownerName();
  x.add.shout();
  x.add.dealOwner();
  for (const hard of [false, true]) {
    assert.equal(refusal(() => x.w.deleteField(x.deal.id, 'Owner', { hard })),
      "Cannot delete 'Owner': Note.Deal owner (through Owner name), Deal.Shout (through Owner name) read it. Change or delete those first");
  }
  assert.equal(x.read(x.d1, 'Shout'), 'MAYA');
  assert.equal(x.read(x.n1, 'Deal owner'), 'Maya');
  assert.ok(x.fields(x.deal).includes('Owner name'));
});

test('a relation read from its other side is refused, from either side (Issue #1743)', () => {
  const x = sales();
  x.add.total();
  assert.equal(refusal(() => x.w.deleteField(x.deal.id, 'Owner')), "Cannot delete 'Owner': Owner.Total (through Deals) reads it. Change or delete that first");
  assert.equal(x.read(x.maya, 'Total'), 5);
  x.w.deleteField(x.owner.id, 'Total');
  x.add.ownerName();
  assert.equal(refusal(() => x.w.deleteField(x.owner.id, 'Deals')), "Cannot delete 'Deals': Deal.Owner name (through Owner) reads it. Change or delete that first");
  assert.equal(x.read(x.d1, 'Owner name'), 'Maya');
});

test('a relation from a table to itself is refused while a rollup reads through its other end (Issue #1743)', () => {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  const t = w.createTable({ space: 'Ops', name: 'Task' });
  w.addField(t.id, { name: 'Hours', type: 'number' });
  w.addRelation(t.id, { name: 'Parent', targetDb: t.id, cardinality: 'many-to-one', inverseName: 'Subtasks' });
  w.addField(t.id, { name: 'Parent name', type: 'lookup', config: { relationField: 'Parent', targetField: 'Name' } });
  w.addField(t.id, { name: 'Sub hours', type: 'rollup', config: { relationField: 'Subtasks', targetField: 'Hours', aggregate: 'sum' } });
  assert.equal(refusal(() => w.deleteField(t.id, 'Parent')), "Cannot delete 'Parent': Task.Sub hours (through Subtasks) reads it. Change or delete that first");
  w.deleteField(t.id, 'Sub hours');
  assert.equal(w.deleteField(t.id, 'Parent').deleted, true);
});

test('a reader of two lookups that go with the relation is named once (Issue #1743)', () => {
  const x = sales();
  x.w.addField(x.owner.id, { name: 'City', type: 'text' });
  x.add.ownerName();
  x.w.addField(x.deal.id, { name: 'Owner city', type: 'lookup', config: { relationField: 'Owner', targetField: 'City' } });
  x.w.addField(x.deal.id, { name: 'Line', type: 'formula', config: { expression: '[Owner name] + [Owner city]' } });
  assert.equal(refusal(() => x.w.deleteField(x.deal.id, 'Owner')), "Cannot delete 'Owner': Deal.Line (through Owner name) reads it. Change or delete that first");
});

test('a relation whose lookups nothing else reads still deletes with them, and a restore brings all of it back (Issue #1743)', () => {
  const x = sales();
  x.add.ownerName();
  x.w.addField(x.deal.id, { name: 'Owner copy', type: 'lookup', config: { relationField: 'Owner', targetField: 'Name' } });
  assert.equal(x.w.deleteField(x.deal.id, 'Owner').deleted, true);
  assert.deepEqual(x.fields(x.deal).filter((n) => n.startsWith('Owner')), []);
  assert.ok(!x.fields(x.owner).includes('Deals'));
  x.w.restoreField(x.deal.id, 'Owner');
  assert.equal(x.read(x.d1, 'Owner name'), 'Maya');
  assert.equal(x.read(x.d1, 'Owner copy'), 'Maya');
  assert.ok(x.fields(x.owner).includes('Deals'));
});

for (const order of [['Owner', 'Deal', 'Note'], ['Note', 'Deal', 'Owner'], ['Deal', 'Owner', 'Note']]) {
  test(`a destructive schema apply drops a relation with everything that reads through it, tables in the order ${order.join(', ')} (Issue #1743)`, () => {
    const x = sales();
    for (const make of Object.values(x.add)) make();
    const doc = x.w.describeSchema().filter((s) => s.space === 'Sales');
    const gone = { Owner: ['Deals', 'Total'], Deal: ['Owner', 'Owner name', 'Shout'], Note: ['Deal owner'] };
    const tables = doc[0].tables;
    for (const t of tables) t.fields = t.fields.filter((f) => !gone[t.name].includes(f.name));
    tables.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
    x.w.applySchema(doc, { allowDestructive: true, partial: true });
    for (const t of [x.owner, x.deal, x.note]) {
      const name = x.w.getTable(t.id).name;
      assert.deepEqual(x.fields(t).filter((n) => gone[name].includes(n)), [], name);
    }
  });
}

test('a schema apply that keeps a reader of the dropped relation is refused and changes nothing (Issue #1743)', () => {
  const x = sales();
  x.add.ownerName();
  x.add.dealOwner();
  const doc = x.w.describeSchema().filter((s) => s.space === 'Sales');
  for (const t of doc[0].tables) t.fields = t.fields.filter((f) => !(t.name === 'Deal' && ['Owner', 'Owner name'].includes(f.name)) && !(t.name === 'Owner' && f.name === 'Deals'));
  assert.match(refusal(() => x.w.applySchema(doc, { allowDestructive: true, partial: true })), /Note\.Deal owner/);
  assert.equal(x.read(x.n1, 'Deal owner'), 'Maya');
});

function salesDoc(x, edit, order = ['Owner', 'Deal', 'Note']) {
  const doc = x.w.describeSchema().filter((s) => s.space === 'Sales');
  edit(doc[0]);
  doc[0].tables.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  return doc;
}
const without = (space, gone) => { for (const t of space.tables) t.fields = t.fields.filter((f) => !(gone[t.name] ?? []).includes(f.name)); };
const live = (x) => x.w.listTables().filter((t) => !t.system).map((t) => t.name).sort();

for (const order of [['Deal', 'Owner'], ['Owner', 'Deal']]) {
  test(`a schema apply drops a table with its own readers and the field pointing back at it, ${order.join(' first, then ')} (Issue #1743)`, () => {
    const x = sales();
    x.w.addField(x.note.id, { name: 'Deal amount', type: 'lookup', config: { relationField: 'Deal', targetField: 'Amount' } });
    const doc = salesDoc(x, (space) => { space.tables = space.tables.filter((t) => t.name !== 'Note'); without(space, { Deal: ['Notes'] }); }, order);
    x.w.applySchema(doc, { allowDestructive: true, partial: true });
    assert.deepEqual(live(x), ['Deal', 'Owner']);
    assert.ok(!x.fields(x.deal).includes('Notes'));
  });

  test(`a schema apply moves a rollup to another relation while it drops the first, ${order.join(' first, then ')} (Issue #1743)`, () => {
    const x = sales();
    x.w.addRelation(x.deal.id, { name: 'Backup', targetDb: x.owner.id, cardinality: 'many-to-one', inverseName: 'Backups' });
    x.add.total();
    const doc = salesDoc(x, (space) => {
      without(space, { Deal: ['Owner'], Owner: ['Deals'] });
      space.tables.find((t) => t.name === 'Owner').fields.find((f) => f.name === 'Total').via = 'Backups';
    }, order);
    x.w.applySchema(doc, { allowDestructive: true, partial: true });
    x.w.updateEntity(x.d1.id, { Backup: x.maya.id });
    assert.equal(x.read(x.maya, 'Total'), 5);
  });

  test(`a schema apply that keeps a lookup and drops its relation is refused, ${order.join(' first, then ')} (Issue #1743)`, () => {
    const x = sales();
    x.add.ownerName();
    const doc = salesDoc(x, (space) => without(space, { Deal: ['Owner'], Owner: ['Deals'] }), order);
    assert.match(refusal(() => x.w.applySchema(doc, { allowDestructive: true, partial: true })), /Deal\.Owner name/);
    assert.equal(x.read(x.d1, 'Owner name'), 'Maya');
  });
}

const ORDERS = [['Owner', 'Deal', 'Note'], ['Owner', 'Note', 'Deal'], ['Deal', 'Owner', 'Note'], ['Deal', 'Note', 'Owner'], ['Note', 'Owner', 'Deal'], ['Note', 'Deal', 'Owner']];
const fieldIn = (space, table, name) => space.tables.find((t) => t.name === table).fields.find((f) => f.name === name);

test('a schema apply that points a reader at a field it drops is refused in every table order (Issue #1743)', () => {
  for (const order of ORDERS) {
    const x = sales();
    x.w.addField(x.deal.id, { name: 'Cost', type: 'number' });
    x.w.updateEntity(x.d1.id, { Cost: 2 });
    x.w.addField(x.note.id, { name: 'Figure', type: 'lookup', config: { relationField: 'Deal', targetField: 'Amount' } });
    const doc = salesDoc(x, (space) => { fieldIn(space, 'Note', 'Figure').targetField = 'Cost'; without(space, { Deal: ['Cost'] }); }, order);
    assert.ok(refusal(() => x.w.applySchema(doc, { allowDestructive: true, partial: true })), order.join());
    assert.deepEqual([x.read(x.n1, 'Figure'), x.read(x.d1, 'Cost')], [5, 2], `${order.join()} changes nothing`);
  }
});

test('a schema apply that changes a lookup and drops its relation is refused in every table order (Issue #1743)', () => {
  for (const order of ORDERS) {
    const x = sales();
    x.w.addField(x.owner.id, { name: 'City', type: 'text' });
    x.w.updateEntity(x.maya.id, { City: 'Porto' });
    x.w.addField(x.deal.id, { name: 'Owner info', type: 'lookup', config: { relationField: 'Owner', targetField: 'Name' } });
    const doc = salesDoc(x, (space) => { fieldIn(space, 'Deal', 'Owner info').targetField = 'City'; without(space, { Deal: ['Owner'], Owner: ['Deals'] }); }, order);
    assert.ok(refusal(() => x.w.applySchema(doc, { allowDestructive: true, partial: true })), order.join());
    assert.equal(x.read(x.d1, 'Owner info'), 'Maya', `${order.join()} changes nothing`);
  }
});

test('a schema apply that rewrites a formula and drops the relation it read goes through in every table order (Issue #1743)', () => {
  for (const order of ORDERS) {
    const x = sales();
    x.w.addField(x.owner.id, { name: 'Line', type: 'formula', config: { expression: '[Deals]' } });
    const doc = salesDoc(x, (space) => { fieldIn(space, 'Owner', 'Line').expression = 'upper([Name])'; without(space, { Deal: ['Owner'], Owner: ['Deals'] }); }, order);
    x.w.applySchema(doc, { allowDestructive: true, partial: true });
    assert.equal(x.read(x.maya, 'Line'), 'MAYA', order.join());
  }
});

test('a full schema apply drops a whole space whose tables read through a dropped relation (Issue #1743)', () => {
  const x = sales();
  x.w.createSpace({ name: 'Archive' });
  const old = x.w.createTable({ space: 'Archive', name: 'Old' });
  x.w.addRelation(old.id, { name: 'Deal', targetDb: x.deal.id, cardinality: 'many-to-one', inverseName: 'Olds' });
  x.w.addField(old.id, { name: 'Deal amount', type: 'lookup', config: { relationField: 'Deal', targetField: 'Amount' } });
  const doc = x.w.describeSchema().filter((s) => s.space !== 'Archive');
  without(doc.find((s) => s.space === 'Sales'), { Deal: ['Olds'] });
  x.w.applySchema(doc, { allowDestructive: true });
  assert.deepEqual(live(x), ['Deal', 'Note', 'Owner']);
});

test('a reader in the trash does not hold up a relation delete (Issue #1743)', () => {
  const x = sales();
  x.w.addField(x.note.id, { name: 'Deal amount', type: 'lookup', config: { relationField: 'Deal', targetField: 'Amount' } });
  assert.match(refusal(() => x.w.deleteField(x.deal.id, 'Notes')), /Note\.Deal amount \(through Deal\)/);
  x.w.deleteTable(x.note.id);
  assert.equal(x.w.deleteField(x.deal.id, 'Notes').deleted, true);
});

test('a reader in a space the person cannot open is counted and not named (Issue #1743)', () => {
  const x = sales();
  x.add.ownerName();
  x.w.createSpace({ name: 'Board' });
  const plan = x.w.createTable({ space: 'Board', name: 'Plan' });
  x.w.addRelation(plan.id, { name: 'Deal', targetDb: x.deal.id, cardinality: 'many-to-one', inverseName: 'Plans' });
  x.w.addField(plan.id, { name: 'Bonus owner', type: 'lookup', config: { relationField: 'Deal', targetField: 'Owner name' } });
  x.w.createAccount({ name: 'arc', role: 'architect' });
  const { account } = x.w.createAccount({ name: 'olive', role: 'editor' });
  x.w.setSpaceMember('Sales', 'olive', { role: 'architect' });
  x.w.updateSpace('Board', { access: 'private' });
  assert.match(refusal(() => x.w.deleteField(x.deal.id, 'Owner')), /Plan\.Bonus owner \(through Owner name\) reads it/);
  const told = refusal(() => x.w.asAccount(account, () => x.w.deleteField(x.deal.id, 'Owner')));
  assert.equal(told, "Cannot delete 'Owner': 1 field in a space you cannot open reads it. Ask an architect of the workspace");
});
