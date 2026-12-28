import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { dispatchTool } from '../src/mcp.js';

function fixture() {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'Project' });
  w.createTable({ space: 'Ops', name: 'Task' });
  w.addRelation('Task', { name: 'Project', targetDb: 'Project', cardinality: 'many-to-one' });
  for (const name of ['Zeus', 'Apollo', 'Hera']) w.createEntity('Project', { name });
  const task = w.createEntity('Task', { name: 'T1', values: { Project: 'Hera' } });
  const held = () => w.readEntity(task.id).fields.Project?.name ?? null;
  return { w, task, held };
}
const single = (err) => err.code === 'invalid' && /Field 'Project' holds a single entity/.test(err.message);

test('a link of two targets on a to-one relation is refused and the old target stays (Issue #2124)', () => {
  const { w, task, held } = fixture();
  const undo = w.store.listUndo?.({ limit: 100 })?.length;
  assert.throws(() => w.link(task.id, 'Project', ['Zeus', 'Apollo']), single);
  assert.throws(() => dispatchTool(w, 'weave_link', { entity: task.id, field: 'Project', targets: ['Apollo', 'Zeus'] }), single);
  assert.equal(held(), 'Hera');
  assert.equal(w.store.listUndo?.({ limit: 100 })?.length, undo);
  assert.deepEqual(w.readEntity('Project#1').fields.Tasks ?? [], []);
});

test('a bulk link of two targets on a to-one relation lists every record as failed (Issue #2124)', () => {
  const { w, task, held } = fixture();
  const r = w.bulk([task.id], 'link', { field: 'Project', targets: ['Zeus', 'Apollo'] });
  assert.deepEqual(r.done, []);
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0].error, /holds a single entity/);
  assert.equal(held(), 'Hera');
});

test('a link of one target on a to-one relation replaces the current one, the same target twice counts once, and no target changes nothing (Issue #2124)', () => {
  const { w, task, held } = fixture();
  w.link(task.id, 'Project', ['Zeus']);
  assert.equal(held(), 'Zeus');
  w.link(task.id, 'Project', ['Apollo', 'Project#2']);
  assert.equal(held(), 'Apollo');
  w.link(task.id, 'Project', []);
  assert.equal(held(), 'Apollo', 'an empty list never clears the relation');
  w.bulk([task.id], 'link', { field: 'Project' });
  assert.equal(held(), 'Apollo');
});
