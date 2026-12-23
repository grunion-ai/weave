import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { handleMcpMessage, TOOLS } from '../src/mcp.js';
import { startServer } from '../src/server.js';
import { unwrapData } from './lib/fixtures.mjs';

let rpcId = 0;
function call(w, name, args) {
  const res = handleMcpMessage(w, { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } });
  const text = unwrapData(res.result.content[0].text);
  assert.ok(!res.result.isError, `${name}: ${text}`);
  return JSON.parse(text);
}

function fixture() {
  const w = new Weave();
  call(w, 'weave_create_space', { name: 'Ops' });
  call(w, 'weave_create_table', { space: 'Ops', name: 'Project' });
  call(w, 'weave_create_table', { space: 'Ops', name: 'Task' });
  call(w, 'weave_add_field', { db: 'Task', name: 'Points', type: 'number' });
  call(w, 'weave_add_relation', { db: 'Task', name: 'Project', targetDb: 'Project', cardinality: 'many-to-one', inverseName: 'Tasks' });
  call(w, 'weave_create_entity', { db: 'Project', name: 'Apollo' });
  call(w, 'weave_create_entity', { db: 'Task', name: 'Trashed' });
  call(w, 'weave_create_entity', { db: 'Task', name: 'Live' });
  call(w, 'weave_delete_entity', { entity: 'Task#1' });
  return w;
}

const trashHint = (hints) => (hints ?? []).find((h) => /trash/i.test(h) && h.includes('weave_restore_entity'));

test('an update on a trashed record answers ok with deletedAt and a hint naming weave_restore_entity (Issue #1570)', () => {
  const w = fixture();
  const out = call(w, 'weave_update_entity', { entity: 'Task#1', values: { Points: 3 } });
  assert.ok(out.deletedAt, 'reply carries deletedAt');
  assert.ok(trashHint(out.hints), `reply hints name the trash and weave_restore_entity: ${JSON.stringify(out.hints)}`);
  call(w, 'weave_restore_entity', { entity: 'Task#1' });
  const restored = call(w, 'weave_get_entity', { entity: 'Task#1' });
  assert.equal(restored.deletedAt ?? null, null);
  assert.equal(restored.fields.Points, 3, 'the held edit shows once restored');
});

test('an update on a live record carries no trash hint (Issue #1570)', () => {
  const w = fixture();
  const out = call(w, 'weave_update_entity', { entity: 'Task#2', values: { Points: 2 } });
  assert.equal(out.deletedAt, undefined);
  assert.equal(trashHint(out.hints), undefined);
});

test('weave_link from a trashed record carries the same hint (Issue #1570)', () => {
  const w = fixture();
  const out = call(w, 'weave_link', { entity: 'Task#1', field: 'Project', targets: ['Apollo'] });
  assert.ok(out.deletedAt);
  assert.ok(trashHint(out.hints), `link reply hints: ${JSON.stringify(out.hints)}`);
  const live = call(w, 'weave_link', { entity: 'Task#2', field: 'Project', targets: ['Apollo'] });
  assert.equal(trashHint(live.hints), undefined);
});

test('weave_delete_entity says a trashed record stays writable until restored (Issue #1570)', () => {
  const desc = TOOLS.find((t) => t.name === 'weave_delete_entity').description;
  assert.match(desc, /weave_restore_entity/);
});

test('REST PATCH on a trashed record carries the same hint (Issue #1570)', async () => {
  const w = fixture();
  const { server, port } = await startServer(w, { port: 0 });
  try {
    const id = w.readEntity('Task#1').id;
    const res = await fetch(`http://127.0.0.1:${port}/api/entities/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: { Points: 5 } }) });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.deletedAt);
    assert.ok(trashHint(body.hints), `REST hints: ${JSON.stringify(body.hints)}`);
  } finally { server.close(); }
});
