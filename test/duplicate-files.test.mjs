import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './lib/temp.mjs';
import { Weave } from '../src/engine.js';
import { startServer } from '../src/server.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

function seed(path = null) {
  const w = new Weave(path ? { path } : {});
  w.createSpace({ name: 'Shelf' });
  const table = w.createTable({ space: 'Shelf', name: 'Task' }).id;
  for (const [name, type, config] of [
    ['Stage', 'select', { options: [{ name: 'Open' }, { name: 'Done' }] }],
    ['Introduction', 'attachments', { multiple: false, displayInline: true }],
    ['Empty file', 'attachments', { multiple: false }],
    ['Evidence', 'attachments', {}],
    ['Face', 'avatar', {}],
  ]) w.addField(table, { name, type, config });
  const id = w.createEntity(table, { name: 'Lending shelf', values: { Stage: 'Done', Description: 'Words' } }).id;
  const put = (field, name, mime, bytes) => w.attachToField(id, field, { name, mime, bytes: Buffer.from(bytes) }).id;
  const page = put('Introduction', 'page.html', 'text/html', '<p>Page</p>');
  put('Evidence', 'a.txt', 'text/plain', 'first');
  put('Evidence', 'b.txt', 'text/plain', 'second');
  put('Face', 'face.png', 'image/png', PNG);
  return { w, table, id, page };
}
const held = (w, id, field) => w.readEntity(id).raw[field].map((f) => w.readFile(f).bytes.toString());

for (const [where, path] of [['in memory', () => null], ['on disk', () => join(tempDir('duplicate-'), 'w.db')]]) {
  test(`a duplicate carries every file in its fields as its own copy, ${where}`, () => {
    const { w, id, page } = seed(path());
    w.writeFileStorage(page, { picked: 'Build' });
    const copy = w.duplicateEntity(id);
    assert.deepEqual([copy.name, copy.fields.Stage], ['Lending shelf', 'Done']);
    assert.deepEqual(held(w, copy.id, 'Introduction'), ['<p>Page</p>']);
    assert.deepEqual(held(w, copy.id, 'Evidence'), ['first', 'second']);
    assert.equal(copy.raw.Face.length, 1);
    assert.equal(copy.files.length, 4);
    const ids = (x) => w.getEntity(x).files.map((f) => f.id);
    assert.deepEqual(ids(copy.id).filter((f) => ids(id).includes(f)), [], 'no stored file is shared');
    assert.deepEqual(w.readFileStorage(copy.raw.Introduction[0]).items, { picked: 'Build' });
    for (const f of ids(copy.id)) w.deleteFile(copy.id, f);
    w.deleteEntity(copy.id, { hard: true });
    assert.deepEqual(held(w, id, 'Introduction'), ['<p>Page</p>']);
    assert.deepEqual(held(w, id, 'Evidence'), ['first', 'second']);
    w.store.close?.();
  });
}

test('one undo takes a duplicate back whole', () => {
  const { w, id, table } = seed();
  const copy = w.duplicateEntity(id);
  w.undo();
  assert.ok(w.getEntity(copy.id).deletedAt);
  assert.equal(w.query(table, {}).total, 1);
});

test('a file whose bytes are gone stays behind', () => {
  const { w, id, page } = seed();
  delete w.state.fileBlobs[page];
  assert.deepEqual(w.duplicateEntity(id).raw.Introduction ?? [], []);
});

test('a full workspace makes no half copy and leaves no stray bytes', () => {
  const dir = tempDir('duplicate-');
  const { w, id, table } = seed(join(dir, 'w.db'));
  const files = readdirSync(join(dir, 'files')).length;
  process.env.WEAVE_WORKSPACE_FILE_MAX_MB = '0.0001';
  try { assert.throws(() => w.duplicateEntity(id), (e) => e.code === 'storage-full'); }
  finally { delete process.env.WEAVE_WORKSPACE_FILE_MAX_MB; }
  assert.equal(w.query(table, {}).total, 1);
  assert.equal(readdirSync(join(dir, 'files')).length, files);
  w.store.close();
});

test('a create or an update takes null for an empty file field', () => {
  const { w, table, id } = seed();
  const made = w.createEntity(table, { name: 'Empty', values: { 'Empty file': null, Face: null } });
  assert.equal(w.readEntity(made.id).fields['Empty file'], null);
  w.updateEntity(id, { Introduction: null });
  assert.equal(w.readEntity(id).fields.Introduction, null);
});

test('Duplicate over HTTP answers the copy, and a view-only account is refused', async () => {
  const { w, id, table } = seed();
  const editor = w.createAccount({ name: 'Robin', role: 'architect' }).token;
  const viewer = w.createAccount({ name: 'Guest', role: 'observer' }).token;
  w.setRequireAuth(true);
  const { server } = await startServer(w, { port: 0 });
  const post = (token) => fetch(`http://127.0.0.1:${server.address().port}/api/entities/${id}/duplicate`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: '{}' });
  try {
    assert.equal((await post(null)).status, 401);
    assert.equal((await post(viewer)).status, 403);
    assert.equal(w.query(table, {}).total, 1);
    const r = await post(editor);
    assert.deepEqual([r.status, (await r.json()).fields.Introduction], [201, 'page.html']);
  } finally { server.close(); }
});
