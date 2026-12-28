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
