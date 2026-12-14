import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { dispatchTool, handleMcpMessage } from '../src/mcp.js';

function fresh() {
  const w = new Weave();
  w.createSpace({ name: 'Money' });
  w.createTable({ space: 'Money', name: 'Txn' });
  w.addField('Txn', { name: 'Date', type: 'date' });
  w.addField('Txn', { name: 'Amount', type: 'number' });
  return w;
}

test('weave_update_entity without values is refused by name, not a TypeError', () => {
  const w = fresh();
  const e = dispatchTool(w, 'weave_create_entity', { db: 'Txn', name: 'Rent' });
  assert.throws(() => dispatchTool(w, 'weave_update_entity', { entity: e.id }),
    (err) => !(err instanceof TypeError) && /values is required: a map of field name to value/.test(err.message));
});

test('weave_update_entity with fields instead of values names the unknown key', () => {
  const w = fresh();
  const e = dispatchTool(w, 'weave_create_entity', { db: 'Txn', name: 'Rent' });
  assert.throws(() => dispatchTool(w, 'weave_update_entity', { entity: e.id, db: 'Txn', fields: { Name: 'x' } }),
    (err) => /values is required/.test(err.message) && /'fields'/.test(err.message) && /'db'/.test(err.message));
  assert.equal(w.readEntity(e.id).name, 'Rent', 'nothing was written');
});

test('weave_update_entity refuses values that are not a map', () => {
  const w = fresh();
  const e = dispatchTool(w, 'weave_create_entity', { db: 'Txn', name: 'Rent' });
  for (const values of [null, 'Name=x', ['Name', 'x']]) {
    assert.throws(() => dispatchTool(w, 'weave_update_entity', { entity: e.id, values }),
      /values is required: a map of field name to value/, JSON.stringify(values));
  }
});

test('weave_create_entity names an unknown key instead of creating an empty row', () => {
  const w = fresh();
  assert.throws(() => dispatchTool(w, 'weave_create_entity', { db: 'Txn', fields: { Name: 'Rent' } }),
    (err) => /'fields'/.test(err.message) && /values/.test(err.message));
  assert.equal(w.listEntities(w.getTable('Txn').id).length, 0, 'no empty row was left behind');
  assert.throws(() => dispatchTool(w, 'weave_create_entity', { db: 'Txn', values: 'Name=Rent' }),
    /values is a map of field name to value/);
});

test('the well-formed calls still land, verbose included', () => {
  const w = fresh();
  const e = dispatchTool(w, 'weave_create_entity', { db: 'Txn', name: 'Rent', values: { Amount: 5 }, verbose: true });
  const r = dispatchTool(w, 'weave_update_entity', { entity: e.id, values: { Amount: 7 }, verbose: true });
  assert.equal(r.fields.Amount, 7);
});

const viewRow = (w, name) => w.listEntities(w.getTable('Views').id).map((e) => w.readEntity(e.id))
  .find((r) => r.name === name);

test('a Views row Sort takes "-Date", "+Date", JSON text and a JSON list', () => {
  const w = fresh();
  w.tableView('Txn/Recent', { fields: ['Name', 'Date'] });
  const id = viewRow(w, 'Recent').id;
  const cases = [
    ['-Date', [{ field: 'Date', dir: 'desc' }]],
    ['+Date, -Amount', [{ field: 'Date', dir: 'asc' }, { field: 'Amount', dir: 'desc' }]],
    ['[{"field":"Date","dir":"desc"}]', [{ field: 'Date', dir: 'desc' }]],
    [[{ field: 'Amount', dir: 'DESC' }, 'Date'], [{ field: 'Amount', dir: 'desc' }, { field: 'Date', dir: 'asc' }]],
    ['["-Amount"]', [{ field: 'Amount', dir: 'desc' }]],
    ['Date desc', [{ field: 'Date', dir: 'desc' }]],
  ];
  for (const [Sort, want] of cases) {
    w.updateEntity(id, { Sort });
    assert.deepEqual(w.tableView('Txn/Recent').sort, want, JSON.stringify(Sort));
  }
  assert.equal(viewRow(w, 'Recent').fields.Sort, 'Date desc', 'the row reads back in the one spelling');
});

test('the same forms land through weave_update_entity on a Views row', () => {
  const w = fresh();
  w.tableView('Txn/Recent', { fields: ['Name', 'Date'] });
  const id = viewRow(w, 'Recent').id;
  dispatchTool(w, 'weave_update_entity', { entity: id, values: { Sort: [{ field: 'Date', dir: 'desc' }] } });
  assert.deepEqual(w.tableView('Txn/Recent').sort, [{ field: 'Date', dir: 'desc' }]);
});

test('a Tables row Sort takes "-Date" too', () => {
  const w = fresh();
  const row = w.listEntities(w.getTable('Tables').id).map((e) => w.readEntity(e.id)).find((r) => r.name === 'Txn');
  w.updateEntity(row.id, { Sort: '-Date' });
  assert.deepEqual(w.tableView('Txn/Standard').sort, [{ field: 'Date', dir: 'desc' }]);
});

test('an unknown Sort field names the accepted form', () => {
  const w = fresh();
  w.tableView('Txn/Recent', { fields: ['Name', 'Date'] });
  const id = viewRow(w, 'Recent').id;
  assert.throws(() => w.updateEntity(id, { Sort: '-When' }),
    (err) => /Field 'When' not found/.test(err.message) && /Date desc/.test(err.message));
  assert.throws(() => w.updateEntity(id, { Sort: '[{"field":"Date"' }),
    (err) => /Sort reads 'Field asc\|desc, Field2 asc\|desc'/.test(err.message));
  assert.throws(() => w.updateEntity(id, { Sort: 'Date sideways' }),
    (err) => /Sort reads 'Field asc\|desc, Field2 asc\|desc'/.test(err.message) || /not found/.test(err.message));
});

const toolCall = (w, name, args = {}, caller = null) => handleMcpMessage(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { caller, tools: 'all' }).result;

test('an unknown tool is a not-found refusal that names the closest tools and points at help (Issue #2012)', () => {
  const w = fresh();
  const res = toolCall(w, 'weave_create_record');
  assert.equal(res.isError, true);
  assert.equal(res.structuredContent.code, 'not-found', res.content[0].text);
  assert.equal(res.structuredContent.rpc, -32001);
  assert.match(res.content[0].text, /^Error: Unknown tool: weave_create_record; closest: [^.]*weave_create_entity/, res.content[0].text);
  assert.match(res.content[0].text, /weave_call \{name:"help"\}/, res.content[0].text);
  const hatch = toolCall(w, 'weave_call', { name: 'weave_create_record', args: {} });
  assert.equal(hatch.structuredContent.code, 'not-found', 'weave_call answers alike');
});

test('an unknown tool never offers a tool the caller cannot see (Issue #2012)', () => {
  const w = fresh();
  const res = toolCall(w, 'weave_add_fieldz', {}, { tier: 'observer', role: 'observer' });
  assert.equal(res.structuredContent.code, 'not-found', res.content[0].text);
  assert.doesNotMatch(res.content[0].text, /weave_add_field\b/, res.content[0].text);
});
