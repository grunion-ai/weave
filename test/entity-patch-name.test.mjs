import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { startServer } from '../src/server.js';
import { handleMcpMessage } from '../src/mcp.js';

async function fixture(t, { nameField = null } = {}) {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  const db = w.createTable({ space: 'Ops', name: 'Task' });
  if (nameField) w.updateField(db.id, 'Name', { name: nameField });
  w.addField(db.id, { name: 'Status', type: 'select', config: { options: ['Open', 'Done'] } });
  const row = w.createEntity('Task', { name: 'Placeholder', values: { Status: 'Open' } });
  const { server, port } = await startServer(w, { port: 0 });
  t.after(() => server.close());
  const patch = async (body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/entities/${row.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { w, row, patch };
}

test('PATCH /api/entities/:entity takes a name sent beside values as the rename, as create does (Issue #2163)', async (t) => {
  const { w, row, patch } = await fixture(t);
  const res = await patch({ name: 'New name', values: { Status: 'Done' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.name, 'New name');
  assert.equal(w.readEntity(row.id).name, 'New name');
  assert.equal(w.readEntity(row.id).fields.Status, 'Done');
});

test('PATCH takes a name beside values on a table whose name field is renamed (Issue #2163)', async (t) => {
  const { w, row, patch } = await fixture(t, { nameField: 'Title' });
  const res = await patch({ name: 'New title', values: { Status: 'Done' } });
  assert.equal(res.status, 200);
  assert.equal(w.readEntity(row.id).name, 'New title');
  assert.equal(w.readEntity(row.id).fields.Status, 'Done');
});

test('PATCH keeps a name given inside values over the one beside it (Issue #2163)', async (t) => {
  const { w, row, patch } = await fixture(t, { nameField: 'Title' });
  const res = await patch({ name: 'Outer', values: { Title: 'Inner' } });
  assert.equal(res.status, 200);
  assert.equal(w.readEntity(row.id).name, 'Inner');
});

test('PATCH refuses an unknown key beside values, names it, and changes nothing (Issue #2163)', async (t) => {
  const { w, row, patch } = await fixture(t);
  const res = await patch({ Colour: 'Red', values: { Status: 'Done' } });
  assert.ok(res.status >= 400 && res.status < 500, `status ${res.status}`);
  assert.match(res.body.error, /Colour/);
  assert.equal(w.readEntity(row.id).fields.Status, 'Open');
  assert.equal(w.readEntity(row.id).name, 'Placeholder');
});

test('PATCH with a flat body still writes its fields (Issue #2163)', async (t) => {
  const { w, row, patch } = await fixture(t);
  const res = await patch({ Name: 'Flat', Status: 'Done' });
  assert.equal(res.status, 200);
  assert.equal(w.readEntity(row.id).name, 'Flat');
  assert.equal(w.readEntity(row.id).fields.Status, 'Done');
});

test('weave_update_entity refuses a name beside values out loud instead of dropping it (Issue #2163)', async (t) => {
  const { w, row } = await fixture(t);
  const out = await handleMcpMessage(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_update_entity', arguments: { entity: row.id, name: 'Via MCP', values: { Status: 'Done' } } } });
  assert.equal(out.result?.isError, true);
  assert.match(out.result.content[0].text, /unknown 'name'/);
  assert.equal(w.readEntity(row.id).name, 'Placeholder');
  assert.equal(w.readEntity(row.id).fields.Status, 'Open');
});
