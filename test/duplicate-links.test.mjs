import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';

const exclusive = { 'many-to-one': [false, true], 'one-to-many': [true, false], 'many-to-many': [false, false], 'one-to-one': [true, true] };

function world(cardinality, self) {
  const w = new Weave();
  w.createSpace({ name: 'Shelf' });
  const task = w.createTable({ space: 'Shelf', name: 'Task' }).id;
  const other = self ? task : w.createTable({ space: 'Shelf', name: 'Tool' }).id;
  w.addRelation(task, { name: 'Near', targetDb: other, cardinality, inverseName: 'Far' });
  const [nearMany, farMany] = { 'many-to-one': [false, true], 'one-to-many': [true, false], 'many-to-many': [true, true], 'one-to-one': [false, false] }[cardinality];
  const near = Array.from({ length: farMany ? 2 : 1 }, (_, i) => w.createEntity(task, { name: `Near ${i}` }).id);
  const far = Array.from({ length: nearMany ? 2 : 1 }, (_, i) => w.createEntity(other, { name: `Far ${i}` }).id);
  for (const id of near) w.link(id, 'Near', far);
  const links = (id) => { const { raw } = w.readEntity(id); return { Near: [raw.Near ?? []].flat(), Far: [raw.Far ?? []].flat() }; };
  const all = () => Object.fromEntries([...near, ...far].map((id) => [id, links(id)]));
  return { w, near, far, links, all };
}

for (const self of [false, true]) for (const [cardinality, leaves] of Object.entries(exclusive)) for (const [side, field] of ['Near', 'Far'].entries()) {
  test(`${cardinality}${self ? ' to its own table' : ''}: duplicating the ${field} side leaves every link of the original, and one undo leaves all as before`, () => {
    const { w, near, far, links, all } = world(cardinality, self);
    const id = [near, far][side][0];
    const before = all();
    const held = links(id)[field];
    assert.ok(held.length, 'the original starts with links');
    const copy = w.duplicateEntity(id);
    assert.deepEqual(links(id), before[id], 'the original keeps its links');
    assert.deepEqual(links(copy.id)[field], leaves[side] ? [] : held, leaves[side] ? 'the copy takes none' : 'the copy links to the same records');
    const back = field === 'Near' ? 'Far' : 'Near';
    for (const other of held) assert.deepEqual(links(other)[back], [...before[other][back], ...(leaves[side] ? [] : [copy.id])]);
    assert.equal(w.undo().undone.length, 1);
    assert.deepEqual(all(), before);
    assert.ok(w.getEntity(copy.id).deletedAt);
  });
}

test('duplicating a task keeps its subtasks and its parent, and the copy sits under the same parent', () => {
  const w = new Weave();
  w.createSpace({ name: 'Shelf' });
  const task = w.createTable({ space: 'Shelf', name: 'Task' }).id;
  w.addRelation(task, { name: 'Parent', targetDb: task, cardinality: 'many-to-one', inverseName: 'Subtasks' });
  const [top, mid, low] = ['Open the shelf', 'Label the tools', 'Print labels'].map((name) => w.createEntity(task, { name }).id);
  w.link(mid, 'Parent', top);
  w.link(low, 'Parent', mid);
  const copy = w.duplicateEntity(mid);
  assert.deepEqual(w.readEntity(mid).raw.Subtasks, [low]);
  assert.deepEqual(w.readEntity(low).raw.Parent, [mid]);
  assert.deepEqual([copy.raw.Parent, copy.raw.Subtasks ?? []], [[top], []]);
  assert.deepEqual(w.readEntity(top).raw.Subtasks, [mid, copy.id]);
});

test('a copy links to the very records the original links to when names repeat, and a link to several tables comes along', () => {
  const w = new Weave();
  w.createSpace({ name: 'Shelf' });
  const [task, person, tool] = ['Task', 'Person', 'Tool'].map((name) => w.createTable({ space: 'Shelf', name }).id);
  w.addRelation(task, { name: 'Owner', targetDb: person, cardinality: 'many-to-one' });
  w.addRelation(task, { name: 'About', targetDbs: [person, tool], cardinality: 'many-to-many' });
  const [, second] = ['Robin', 'Robin'].map((name) => w.createEntity(person, { name }).id);
  const saw = w.createEntity(tool, { name: 'Saw' }).id;
  const id = w.createEntity(task, { name: 'Lend', values: { Owner: second, About: [second, saw] } }).id;
  const copy = w.duplicateEntity(id);
  assert.deepEqual([copy.raw.Owner, copy.raw.About], [[second], [second, saw]]);
});

test('a link to a record in the trash does not stop Duplicate', () => {
  const { w, near, far } = world('many-to-many', false);
  w.deleteEntity(far[0]);
  assert.deepEqual(w.duplicateEntity(near[0]).raw.Near, [far[1]]);
});

test('a required link that only one record can hold refuses Duplicate in plain words and moves nothing', () => {
  const { w, near, all } = world('one-to-one', false);
  w.updateField(w.getEntity(near[0]).dbId, 'Near', { config: { required: true } });
  const before = all();
  assert.throws(() => w.duplicateEntity(near[0]), (err) => err.code === 'invalid' && /'Near' is required.*only one record/.test(err.message));
  assert.deepEqual(all(), before);
});
