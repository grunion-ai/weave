import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Weave, WeaveError } from '../src/engine.js';
import { tempDir } from './lib/temp.mjs';

const refused = () => Object.assign(new Error('disk I/O error'), { code: 'ERR_SQLITE_ERROR', errcode: 10, errstr: 'disk I/O error' });
const notSaved = (err) => err instanceof WeaveError && err.code === 'not-saved';
const revisions = (w, id) => w.listDocRevisions(id).revisions.length;

function fixture(t) {
  const dir = tempDir('weave-hard-delete-');
  const path = join(dir, 'ws.db');
  const w = new Weave({ path, revisionWindowMs: 0 });
  t.after(() => w.store.close());
  w.createSpace({ name: 'Studio' });
  const rows = [];
  for (const name of ['Deck', 'Shot']) {
    w.createTable({ space: 'Studio', name });
    w.addField(name, { name: 'Files', type: 'attachments' });
    for (let i = 1; i <= 5; i += 1) {
      const row = w.createEntity(name, { name: `${name} ${i}` });
      w.setDoc(row.id, 'first draft');
      w.setDoc(row.id, `second draft of ${name} ${i}`);
      const file = w.attachToField(row.id, 'Files', { name: `${i}.txt`, mime: 'text/plain', bytes: Buffer.from(`${name} ${i}`) });
      rows.push({ id: row.id, table: name, file: file.id, text: `${name} ${i}`, history: revisions(w, row.id) });
    }
  }
  assert.ok(rows.every((r) => r.history > 1), 'every row starts with a history to lose');
  const blobs = () => (existsSync(join(dir, 'files')) ? readdirSync(join(dir, 'files')).sort() : []);
  return { w, path, rows, blobs };
}

function whole(w, rows) {
  for (const r of rows) {
    assert.equal(w.getDoc(r.id), `second draft of ${r.text}`);
    assert.equal(revisions(w, r.id), r.history, `${r.text} keeps its document history`);
    assert.equal(w.readFile(r.file).bytes.toString(), r.text);
  }
}

function onDisk(path, check) {
  const fresh = new Weave({ path });
  try { return check(fresh); } finally { fresh.store.close(); }
}

function refuseNth(w, method, nth) {
  const real = w.store[method];
  let calls = 0;
  w.store[method] = (...args) => {
    calls += 1;
    if (calls !== nth) return real.apply(w.store, args);
    w.store[method] = real;
    throw refused();
  };
  return () => { w.store[method] = real; };
}

for (const method of ['deleteDocRevisions', 'save']) {
  for (const nth of [1, 3]) {
    test(`a hard table delete whose ${method} call ${nth} is refused takes every row or none (Issue #2061)`, (t) => {
      const { w, path, rows, blobs } = fixture(t);
      const decks = rows.filter((r) => r.table === 'Deck');
      const before = blobs();
      t.after(refuseNth(w, method, nth));
      let failed = null;
      try { w.deleteTable('Deck', { hard: true }); } catch (err) { failed = err; }
      const left = (x) => decks.filter((r) => x.state.entities[r.id]).length;
      if (!failed) {
        assert.equal(left(w), 0);
        assert.equal(onDisk(path, left), 0);
        assert.equal(w.findTable('Deck'), undefined);
        return;
      }
      assert.ok(notSaved(failed), failed.message);
      assert.equal(left(w), 5, 'every row is still on the page');
      whole(w, rows);
      onDisk(path, (x) => { assert.equal(left(x), 5, 'and in the database'); whole(x, rows); });
      assert.deepEqual(blobs(), before);
      w.deleteTable('Deck', { hard: true });
      assert.equal(onDisk(path, left), 0, 'the next one goes through');
      assert.equal(blobs().length, 5);
    });
  }
}

test('a hard space delete refused in its second table keeps the first table too (Issue #2061)', (t) => {
  const { w, path, rows, blobs } = fixture(t);
  const before = blobs();
  t.after(refuseNth(w, 'deleteDocRevisions', 8));
  assert.throws(() => w.deleteSpace('Studio', { hard: true }), notSaved);
  whole(w, rows);
  onDisk(path, (x) => { whole(x, rows); assert.equal(x.query('Deck').total, 5); assert.equal(x.query('Shot').total, 5); });
  assert.deepEqual(blobs(), before);
  w.deleteSpace('Studio', { hard: true });
  assert.equal(onDisk(path, (x) => rows.filter((r) => x.state.entities[r.id]).length), 0);
  assert.deepEqual(blobs(), []);
});

test('a hard table delete writes the database once, whatever the number of rows (Issue #2061)', (t) => {
  const { w } = fixture(t);
  const real = w.store.save;
  let saves = 0;
  w.store.save = (...args) => { saves += 1; return real.apply(w.store, args); };
  t.after(() => { w.store.save = real; });
  w.deleteTable('Deck', { hard: true });
  assert.equal(saves, 1);
});
