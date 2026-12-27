import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { handleMcpMessage, dispatchTool } from '../src/mcp.js';
import { unwrapData } from './lib/fixtures.mjs';

const MARKER = 'MARKER_SENTENCE_2093';

function workspace() {
  const w = new Weave({ actor: 'web' });
  w.createSpace({ name: 'Work' });
  w.createTable({ space: 'Work', name: 'Task' });
  w.addField('Task', { name: 'Points', type: 'number' });
  w.addField('Task', { name: 'Notes', type: 'document' });
  const row = w.createEntity('Task', { name: 'Long', values: { Points: 3 } });
  w.setDoc(row.id, `${MARKER} opens a long description.`);
  w.setDoc(row.id, 'Second document text.', 'Notes');
  w.updateEntity(row.id, { Points: 4 });
  w.addComment(row.id, { text: 'a comment' });
  return { w, row };
}

function mcp(w, args) {
  const res = handleMcpMessage(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_get_entity', arguments: args } }, { tools: 'all' }).result;
  assert.ok(!res.isError, res.content[0].text);
  return { text: res.content[0].text, body: JSON.parse(unwrapData(res.content[0].text)) };
}

const count = (text, needle) => text.split(needle).length - 1;

test('weave_get_entity sends each document once by default (Issue #2093)', () => {
  const { w, row } = workspace();
  const { text, body } = mcp(w, { entity: row.id });
  assert.equal(count(text, MARKER), 1, 'the marker from the Description appears once in the reply');
  assert.match(body.docs.Description, new RegExp(MARKER));
  assert.equal(body.docs.Notes, 'Second document text.');
  assert.equal(body.docField, 'Description');
  assert.equal(body.doc, undefined, 'no doc copy');
  assert.equal(body.fields.Description, undefined, 'no document in fields');
  assert.equal(body.fields.Notes, undefined, 'no document in fields');
  assert.equal(body.fields.Points, 4);
  assert.equal(body.fields.Card, undefined, 'no Card view, which repeats the Description');
  assert.equal(body.raw.Card, undefined, 'no Card view in raw');
  assert.equal(body.raw.Description, undefined, 'no document in raw');
  assert.equal(body.raw.Points, undefined, 'raw only where it differs from the shown value');
  assert.equal(body.activity, undefined, 'activity left out unless asked');
  assert.equal(body.activityDropped, undefined);
  assert.equal(body.comments.length, 1);
  assert.equal(body.comments[0].text, 'a comment');
  assert.ok(Array.isArray(body.files));
  for (const k of ['id', 'publicId', 'revision', 'name', 'db', 'url', 'createdAt', 'updatedAt']) assert.ok(body[k] != null, `keeps ${k}`);
});

test('weave_get_entity shape full keeps the whole envelope, as GET /api/entities/:id answers it (Issue #2093)', () => {
  const { w, row } = workspace();
  const { body } = mcp(w, { entity: row.id, shape: 'full' });
  const engine = JSON.parse(JSON.stringify(w.readEntity(row.id)));
  assert.deepEqual(body, engine);
  assert.ok(Array.isArray(body.activity) && body.activity.length);
  assert.match(body.doc, new RegExp(MARKER));
});

test('weave_get_entity refuses an unknown shape (Issue #2093)', () => {
  const { w, row } = workspace();
  assert.throws(() => dispatchTool(w, 'weave_get_entity', { entity: row.id, shape: 'row' }), /shape must be 'lean' or 'full'/);
});

test('the lean read still counts as a read for a later replace (Issue #2093)', () => {
  const { w, row } = workspace();
  w.actor = 'agent';
  mcp(w, { entity: row.id });
  const res = handleMcpMessage(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_set_doc', arguments: { entity: row.id, markdown: 'replaced', mode: 'replace' } } }, { tools: 'all' }).result;
  assert.ok(!res.isError, res.content[0].text);
  assert.equal(w.getDoc(row.id), 'replaced');
});
