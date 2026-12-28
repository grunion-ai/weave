import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Weave } from '../src/engine.js';
import { startServer } from '../src/server.js';
import { tempDir } from './lib/temp.mjs';

const diskError = () => Object.assign(new Error('disk I/O error'), { code: 'ERR_SQLITE_ERROR', errcode: 10, errstr: 'disk I/O error' });

function fixture(t) {
  const path = join(tempDir('weave-bulk-rollback-'), 'case.db');
  const w = new Weave({ path });
  t.after(() => w.store.close());
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'Task' });
  w.addField('Task', { name: 'N', type: 'number' });
  const ids = ['A', 'B', 'C'].map((name) => w.createEntity('Task', { name, values: { N: 1 } }).id);
  return { w, path, ids };
}

function refuseSave(w, nth, { sqliteRolledBack = false } = {}) {
  const real = w.store.save.bind(w.store);
  let calls = 0;
  let conn = null;
  const exec = DatabaseSync.prototype.exec;
  if (sqliteRolledBack) {
    DatabaseSync.prototype.exec = function (sql) { conn ??= this; return exec.call(this, sql); };
  }
  w.store.save = (...args) => {
    calls += 1;
    if (calls !== nth) return real(...args);
    w.store.save = real;
    DatabaseSync.prototype.exec = exec;
    if (sqliteRolledBack) exec.call(conn, 'ROLLBACK');
    throw diskError();
  };
  return () => { w.store.save = real; DatabaseSync.prototype.exec = exec; };
}

const memory = (w, ids) => ids.map((id) => w.readEntity(id).fields.N);

function onDisk(path, ids) {
  const fresh = new Weave({ path });
  try { return ids.map((id) => fresh.readEntity(id).fields.N); } finally { fresh.store.close(); }
}

test('a bulk set whose second save is refused throws not-saved and leaves every row unchanged in memory and on disk (Issue #2107)', (t) => {
  const { w, path, ids } = fixture(t);
  t.after(refuseSave(w, 2));
  assert.throws(() => w.bulk(ids, 'set', { values: { N: 9 } }), (err) => err.code === 'not-saved' && /disk I\/O error/.test(err.message));
  assert.deepEqual(memory(w, ids), [1, 1, 1]);
  assert.deepEqual(onDisk(path, ids), [1, 1, 1]);
  w.createEntity('Task', { name: 'Later' });
  assert.deepEqual(onDisk(path, ids), [1, 1, 1], 'the refused values never reach the database with a later write');
  const undo = w.store.listUndo({ limit: 100, actor: w.actor ?? null });
  assert.ok(undo.some((u) => u.kind === 'create' && u.name === 'Later'), 'the later write is on the undo stack');
  assert.ok(!undo.some((u) => u.kind === 'update' && ids.includes(u.entityId)), 'no undo entry for the refused rows rides the later write');
});

test('a bulk set refused after SQLite already rolled the transaction back still restores memory and names the storage error (Issue #2107)', (t) => {
  const { w, path, ids } = fixture(t);
  t.after(refuseSave(w, 1, { sqliteRolledBack: true }));
  assert.throws(() => w.bulk(ids, 'set', { values: { N: 42 } }), (err) => err.code === 'not-saved' && /disk I\/O error/.test(err.message));
  assert.deepEqual(memory(w, ids), [1, 1, 1]);
  w.createEntity('Task', { name: 'Later' });
  assert.deepEqual(onDisk(path, ids), [1, 1, 1]);
});

test('a bulk set still reports a row refused by validation as failed and keeps the others (Issue #2107)', (t) => {
  const { w, path, ids } = fixture(t);
  w.deleteEntity(ids[1], { hard: true });
  const r = w.bulk(ids, 'set', { values: { N: 3 } });
  assert.deepEqual(r.done, [ids[0], ids[2]]);
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].id, ids[1]);
  assert.deepEqual(onDisk(path, [ids[0], ids[2]]), [3, 3]);
});

test('POST /api/bulk answers a refused save with 503 not-saved and keeps the rows (Issue #2107)', async (t) => {
  const { w, path, ids } = fixture(t);
  const { server, port } = await startServer(w, { port: 0 });
  t.after(() => server.close());
  t.after(refuseSave(w, 2));
  const res = await fetch(`http://127.0.0.1:${port}/api/bulk`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids, op: 'set', values: { N: 7 } }) });
  const body = await res.json();
  assert.equal(res.status, 503);
  assert.equal(body.code, 'not-saved');
  assert.deepEqual(memory(w, ids), [1, 1, 1]);
  assert.deepEqual(onDisk(path, ids), [1, 1, 1]);
});
