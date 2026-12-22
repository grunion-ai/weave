import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { Weave } from '../src/engine.js';
import { withServer } from './lib/fixtures.mjs';
import { tempDir } from './lib/temp.mjs';

function fresh() {
  const w = new Weave();
  w.createSpace({ name: 'Dev' });
  w.createTable({ space: 'Dev', name: 'Contract' });
  w.addField('Contract', { name: 'Signed PDFs', type: 'attachments' });
  return w;
}

test('attachToField uploads and files in one motion', () => {
  const w = fresh();
  const e = w.createEntity('Contract', { name: 'Acme' });
  const file = w.attachToField(e.id, 'Signed PDFs', { name: 'msa.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF-fake') });
  const f = Object.values(w.getTable('Contract').fields).find((x) => x.name === 'Signed PDFs');
  assert.deepEqual(w.getEntity(e.id).values[f.id], [file.id]);
  assert.ok(w.getEntity(e.id).files.some((x) => x.id === file.id), 'the blob rides the entity file store');
  assert.match(String(w.readEntity(e.id).fields['Signed PDFs']), /msa\.pdf/, 'the cell names its files');
});

test('deleting a file plucks it from the column', () => {
  const w = fresh();
  const e = w.createEntity('Contract', { name: 'Acme' });
  const a = w.attachToField(e.id, 'Signed PDFs', { name: 'a.pdf', bytes: Buffer.from('a') });
  const b = w.attachToField(e.id, 'Signed PDFs', { name: 'b.pdf', bytes: Buffer.from('b') });
  w.deleteFile(e.id, a.id);
  const f = Object.values(w.getTable('Contract').fields).find((x) => x.name === 'Signed PDFs');
  assert.deepEqual(w.getEntity(e.id).values[f.id], [b.id], 'no ghost ids');
});

test('the value only accepts the entity\'s own files', () => {
  const w = fresh();
  const e1 = w.createEntity('Contract', { name: 'A' });
  const e2 = w.createEntity('Contract', { name: 'B' });
  const foreign = w.attachFile(e2.id, { name: 'other.pdf', bytes: Buffer.from('x') });
  assert.throws(() => w.updateEntity(e1.id, { 'Signed PDFs': [foreign.id] }), /file/i);
});

test('attachments is definable and registry-visible', () => {
  const w = fresh();
  const row = w.listEntities(w.getTable('Fields').id).find((e) => w.entityName(e) === 'Signed PDFs');
  assert.ok(row, 'the column is in the Fields registry');
});

test('the REST field-upload route attaches into the column', async () => {
  const w = fresh();
  const e = w.createEntity('Contract', { name: 'Acme' });
  await withServer(w, async ({ base }) => {
    const res = await fetch(`${base}/api/entities/${e.id}/fields/Signed%20PDFs/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'nda.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF-x').toString('base64') }),
    });
    assert.equal(res.status, 201);
    const read = await (await fetch(`${base}/api/entities/${e.id}`)).json();
    assert.match(String(read.fields['Signed PDFs']), /nda\.pdf/);
  });
});

const ioError = () => Object.assign(new Error('disk I/O error'), { code: 'ERR_SQLITE_ERROR', errcode: 10, errstr: 'disk I/O error' });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function onDisk(t) {
  const path = join(tempDir('weave-attach-field-'), 'case.db');
  const w = new Weave({ path });
  t.after(() => w.store.close());
  w.createSpace({ name: 'Dev' });
  w.createTable({ space: 'Dev', name: 'Contract' });
  w.addField('Contract', { name: 'Signed PDFs', type: 'attachments' });
  w.addField('Contract', { name: 'Face', type: 'avatar' });
  const { id } = w.createEntity('Contract', { name: 'Acme' });
  return { w, path, id };
}

function failSave(w, nth) {
  const real = w.store.save;
  let calls = 0;
  w.store.save = (...args) => {
    if (++calls < nth) return real.apply(w.store, args);
    w.store.save = real;
    throw ioError();
  };
}

const blobs = (path) => {
  const dir = join(dirname(path), 'files');
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};

function held(w, id, field) {
  const e = w.getEntity(id);
  const f = Object.values(w.getTable('Contract').fields).find((x) => x.name === field);
  return { files: e.files.map((x) => x.id), field: e.values[f.id] ?? [], activity: e.activity.map((a) => a.kind), undo: w.listUndo().length };
}

function reopened(path, id, field) {
  const w = new Weave({ path });
  try { return held(w, id, field); } finally { w.store.close(); }
}

const msa = { name: 'msa.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF-fake') };
const face = { name: 'face.png', mime: 'image/png', bytes: PNG, preview: { bytes: PNG } };

for (const [field, input] of [['Signed PDFs', msa], ['Face', face]]) {
  test(`an upload to ${field} that fails on its second write leaves no file, value, record or bytes (Issue #2034)`, (t) => {
    const { w, path, id } = onDisk(t);
    const before = held(w, id, field);
    for (let i = 0; i < 2; i++) {
      failSave(w, 2);
      assert.throws(() => w.attachToField(id, field, input), (err) => err.code === 'not-saved');
      assert.deepEqual(held(w, id, field), before, 'memory is back to the row before the upload');
      assert.deepEqual(reopened(path, id, field), before, 'the file holds no half of the upload');
      assert.deepEqual(blobs(path), [], 'files/ keeps no bytes of a refused upload');
    }
    const file = w.attachToField(id, field, input);
    const after = reopened(path, id, field);
    assert.deepEqual(after, held(w, id, field));
    assert.deepEqual([after.files, after.field], [[file.id], [file.id]], 'the retry stores one copy');
    assert.equal(after.undo, before.undo + 2, 'the attach and the field change stay separate undo steps');
    assert.deepEqual(w.readFile(file.id).bytes, input.bytes);
    assert.deepEqual(blobs(path), [file.id, ...(file.preview ? [file.preview.id] : [])].sort());
  });
}

test('a refused upload leaves an earlier file in the field and its bytes alone (Issue #2034)', (t) => {
  const { w, path, id } = onDisk(t);
  const kept = w.attachToField(id, 'Signed PDFs', msa);
  failSave(w, 2);
  assert.throws(() => w.attachToField(id, 'Signed PDFs', msa), (err) => err.code === 'not-saved');
  const now = held(w, id, 'Signed PDFs');
  assert.deepEqual([now.files, now.field], [[kept.id], [kept.id]]);
  assert.deepEqual(blobs(path), [kept.id]);
  assert.deepEqual(w.readFile(kept.id).bytes, msa.bytes);
});

test('a streamed upload that is refused leaves no bytes in files/ or uploads/ (Issue #2034)', async (t) => {
  const { w, path, id } = onDisk(t);
  const staged = await w.streamBlob(Readable.from([msa.bytes]), 100);
  failSave(w, 2);
  assert.throws(() => w.attachToField(id, 'Signed PDFs', { name: 'msa.pdf', mime: 'application/pdf', staged }), (err) => err.code === 'not-saved');
  assert.deepEqual(held(w, id, 'Signed PDFs').files, []);
  assert.deepEqual(blobs(path), []);
  assert.deepEqual(readdirSync(join(dirname(path), 'uploads')), []);
});

test('a file attached to the record alone leaves no bytes when its save is refused (Issue #2034)', (t) => {
  const { w, path, id } = onDisk(t);
  failSave(w, 1);
  assert.throws(() => w.attachFile(id, face), (err) => err.code === 'not-saved');
  assert.deepEqual(w.getEntity(id).files, []);
  assert.deepEqual(blobs(path), []);
});

test('an upload refused inside a larger batch that carries on keeps the bytes its record names (Issue #2034)', (t) => {
  const { w, path, id } = onDisk(t);
  w.store.batch(() => {
    failSave(w, 2);
    assert.throws(() => w.attachToField(id, 'Signed PDFs', msa));
  });
  assert.deepEqual(blobs(path), reopened(path, id, 'Signed PDFs').files);
});
