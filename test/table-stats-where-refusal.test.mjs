import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';

function tasks() {
  const w = new Weave();
  w.createSpace({ name: 'Dev' });
  w.createTable({ space: 'Dev', name: 'Task' });
  w.addField('Task', { name: 'Points', type: 'number' });
  w.createEntity('Task', { Name: 'a', Points: 1 });
  w.createEntity('Task', { Name: 'b', Points: 5 });
  return w;
}

test('table stats refuse a where clause that names an unknown field', () => {
  const w = tasks();
  assert.throws(() => w.tableStats('Task', { where: [['Nope', '=', 1]] }), (err) => err.code === 'not-found' && /Field 'Nope' not found in table 'Task'/.test(err.message));
});

test('table stats count only the rows a valid where clause keeps', () => {
  const w = tasks();
  assert.equal(w.tableStats('Task', { where: [['Points', '>', 2]] }).rows, 1);
});

test('table stats refuse an unknown field even when the table has no rows to test it against', () => {
  const w = new Weave();
  w.createSpace({ name: 'Dev' });
  w.createTable({ space: 'Dev', name: 'Task' });
  assert.throws(() => w.tableStats('Task', { where: [['Nope', '=', 1]] }), (err) => err.code === 'not-found' && /Field 'Nope' not found/.test(err.message));
  assert.throws(() => w.tableStats('Task', { where: { and: [['Nope', '=', 1]] } }), /Field 'Nope' not found/);
});

function nested(depth) {
  let node = ['Name', '=', 'a'];
  for (let i = 0; i < depth; i++) node = { and: [node] };
  return node;
}

const refusesNesting = (err) => err.code === 'invalid' && /nests more than 64 groups/.test(err.message);

test('query refuses a where clause nested 5,000 groups deep with an invalid refusal, not a stack overflow', () => {
  const w = tasks();
  assert.throws(() => w.query('Task', { where: nested(5000) }), refusesNesting);
  assert.throws(() => w.query('Task', { where: [nested(5000)] }), refusesNesting);
});

test('table stats refuse a where clause nested 5,000 groups deep', () => {
  const w = tasks();
  assert.throws(() => w.tableStats('Task', { where: nested(5000) }), refusesNesting);
});

test('a where clause nested 64 groups deep still filters', () => {
  const w = tasks();
  assert.deepEqual(w.query('Task', { where: nested(64) }).items.map((e) => e.name), ['a']);
  assert.equal(w.tableStats('Task', { where: nested(64) }).rows, 1);
  assert.throws(() => w.query('Task', { where: nested(65) }), refusesNesting);
});

test('table stats draw the nesting line at the same 64 groups as query', () => {
  const w = tasks();
  assert.equal(w.tableStats('Task', { where: [nested(64)] }).rows, 1);
  assert.throws(() => w.tableStats('Task', { where: nested(65) }), refusesNesting);
  assert.throws(() => w.tableStats('Task', { where: [nested(65)] }), refusesNesting);
});
