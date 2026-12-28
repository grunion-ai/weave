import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Weave } from '../src/engine.js';
import { Store } from '../src/store.js';
import { startServer } from '../src/server.js';
import { handleMcpMessage } from '../src/mcp.js';
import { tempDir } from './lib/temp.mjs';

const locked = () => Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR', errcode: 5, errstr: 'database is locked' });

function fixture(t) {
  const path = join(tempDir('weave-batch-rollback-'), 'case.db');
  const w = new Weave({ path });
  t.after(() => w.store.close());
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'Task' });
  const keep = w.createEntity('Task', { name: 'Keep' });
  return { w, path, keep };
}

function failNextCommit(w, make = locked) {
  const real = w.store.save;
  w.store.save = () => {
    w.store.save = real;
    throw make();
  };
}

const names = (w) => w.query('Task').items.map((e) => e.name).sort();

function onDisk(path) {
  const fresh = new Weave({ path });
  try { return names(fresh); } finally { fresh.store.close(); }
}

function onDiskDoc(path, id) {
  const fresh = new Weave({ path });
  try { return fresh.getDoc(id); } finally { fresh.store.close(); }
}

test('a failed create is refused as not-saved, leaves no row in memory, and a later save does not commit it (Issue #1829)', (t) => {
  const { w, path, keep } = fixture(t);
  failNextCommit(w);
  assert.throws(() => w.createEntity('Task', { name: 'Ghost' }), (err) => err.code === 'not-saved' && /not saved/i.test(err.message));
  assert.deepEqual(names(w), ['Keep']);
  assert.deepEqual(onDisk(path), ['Keep']);
  w.updateEntity(keep.id, { Name: 'Keep v2' });
  assert.deepEqual(names(w), ['Keep v2']);
  assert.deepEqual(onDisk(path), ['Keep v2'], 'the refused row never reaches the database');
});

test('a failed run start is refused as not-saved and leaves no run behind (Issue #1829)', (t) => {
  const { w, path, keep } = fixture(t);
  failNextCommit(w);
  assert.throws(() => w.startRun({ name: 'Ghost run' }), (err) => err.code === 'not-saved');
  assert.equal(w.listRuns().items?.length ?? w.listRuns().length, 0);
  w.updateEntity(keep.id, { Name: 'Keep v2' });
  const fresh = new Weave({ path });
  try {
    const runs = fresh.listRuns();
    assert.equal(runs.items?.length ?? runs.length, 0, 'the refused run never reaches the database');
  } finally { fresh.store.close(); }
});

test('a bug inside a batch keeps its internal code and still rolls memory back (Issue #1829)', (t) => {
  const { w, path, keep } = fixture(t);
  failNextCommit(w, () => new TypeError('boom'));
  assert.throws(() => w.createEntity('Task', { name: 'Ghost' }), (err) => err instanceof TypeError);
  assert.deepEqual(names(w), ['Keep']);
  w.updateEntity(keep.id, { Name: 'Keep v2' });
  assert.deepEqual(onDisk(path), ['Keep v2']);
});

test('REST and MCP refuse a failed create with not-saved (Issue #1829)', async (t) => {
  const { w } = fixture(t);
  const { server, port } = await startServer(w, { port: 0 });
  t.after(() => server.close());
  failNextCommit(w);
  const res = await fetch(`http://127.0.0.1:${port}/api/tables/Task/entities`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Name: 'Ghost' }) });
  const body = await res.json();
  assert.equal(res.status, 503);
  assert.equal(body.code, 'not-saved');
  failNextCommit(w);
  const rpc = handleMcpMessage(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_create_entity', arguments: { db: 'Task', name: 'Ghost' } } });
  assert.equal(rpc.result.isError, true);
  assert.equal(rpc.result.structuredContent.code, 'not-saved');
  assert.deepEqual(names(w), ['Keep']);
});

test('every store batch hands its rollback to the engine that owns the store, so no caller can skip it (Issue #1829)', (t) => {
  const path = join(tempDir('weave-batch-hook-'), 'case.db');
  const store = new Store(path);
  t.after(() => store.close());
  store.load();
  const seen = [];
  store.onRollback = (err, loaded) => { seen.push([err.message, typeof loaded]); return new Error('mapped'); };
  assert.throws(() => store.batch(() => { throw new Error('inner'); }), /mapped/);
  assert.deepEqual(seen, [['inner', 'object']]);
  const { w } = fixture(t);
  assert.equal(typeof w.store.onRollback, 'function', 'the engine registers its rollback on the store it opens');
});

function impatientFixture(t) {
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (sql) { return exec.call(this, sql.replace('busy_timeout = 5000', 'busy_timeout = 50')); };
  try { return fixture(t); } finally { DatabaseSync.prototype.exec = exec; }
}

function holdWriteLock(t, path) {
  const other = new DatabaseSync(path);
  other.exec('BEGIN IMMEDIATE');
  t.after(() => other.close());
  return () => other.exec('ROLLBACK');
}

test('a save refused because another process holds the write lock leaves memory and is never written later (Issue #2132)', (t) => {
  const { w, path, keep } = impatientFixture(t);
  const release = holdWriteLock(t, path);
  assert.throws(() => w.updateEntity(keep.id, { Name: 'Refused' }), (err) => err.code === 'not-saved' && /database is locked/.test(err.message) && /try again/.test(err.message));
  assert.deepEqual(names(w), ['Keep'], 'the refused value is gone from memory');
  release();
  w.createEntity('Task', { name: 'Later' });
  assert.deepEqual(names(w), ['Keep', 'Later']);
  assert.deepEqual(onDisk(path), ['Keep', 'Later'], 'the next save does not carry the refused value');
  const undo = w.store.listUndo({ limit: 100, actor: w.actor ?? null });
  assert.ok(undo.some((u) => u.kind === 'create' && u.name === 'Later'));
  assert.ok(!undo.some((u) => u.kind === 'update' && u.entityId === keep.id), 'no undo entry for the refused write rides the later save');
});

test('a batch refused at the write lock answers not-saved, runs nothing and leaves the store out of its batch (Issue #2132)', (t) => {
  const { w, path } = impatientFixture(t);
  const release = holdWriteLock(t, path);
  assert.throws(() => w.createEntity('Task', { name: 'Ghost' }), (err) => err.code === 'not-saved');
  assert.equal(w.store.batching, false);
  assert.deepEqual(names(w), ['Keep']);
  release();
  w.createEntity('Task', { name: 'Later' });
  assert.deepEqual(onDisk(path), ['Keep', 'Later']);
});

test('a schema apply refused at the write lock keeps the table another process made meanwhile (Issue #2132)', (t) => {
  const { w, path } = impatientFixture(t);
  const [ops] = w.describeSchema().filter((s) => s.space === 'Ops');
  const other = new Weave({ path });
  other.createTable({ space: 'Ops', name: 'Elsewhere' });
  other.createEntity('Elsewhere', { name: 'Kept' });
  other.store.close();
  const release = holdWriteLock(t, path);
  const doc = [{ ...ops, tables: [...ops.tables, { ...structuredClone(ops.tables[0]), name: 'Fresh' }] }];
  assert.throws(() => w.applySchema(doc, { partial: true }), (err) => err.code === 'not-saved');
  release();
  w.createEntity('Task', { name: 'Later' });
  const fresh = new Weave({ path });
  try {
    assert.deepEqual(fresh.query('Elsewhere').items.map((e) => e.name), ['Kept'], 'the later save does not delete the other table');
    assert.ok(!fresh.listTables().some((x) => x.name === 'Fresh'), 'the refused table is not written');
  } finally { fresh.store.close(); }
});

test('a member write refused at the lock leaves its hub saving, with no trace of the refused field (Issue #2132)', (t) => {
  const dir = tempDir('weave-hub-lock-');
  const [hubPath, memberPath] = ['hub.db', 'member.db'].map((f) => join(dir, f));
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (sql) { return exec.call(this, sql.replace('busy_timeout = 5000', 'busy_timeout = 50')); };
  let hub; let member;
  try {
    hub = new Weave({ path: hubPath });
    member = new Weave({ path: memberPath });
  } finally { DatabaseSync.prototype.exec = exec; }
  t.after(() => { hub.store.close(); member.store.close(); });
  hub.updateWorkspace({ name: 'root' });
  member.updateWorkspace({ name: 'studio' });
  member.createSpace({ name: 'Dev' });
  member.createTable({ space: 'Dev', name: 'Task' });
  member.joinRegistry(hub);
  const release = holdWriteLock(t, memberPath);
  assert.throws(() => member.addField('Dev/Task', { name: 'Cost', type: 'number' }), (err) => err.code === 'not-saved');
  release();
  const mirrored = (w) => w.listEntities(w.getTable('System/Fields').id).filter((e) => w.entityName(e) === 'Cost').length;
  assert.equal(mirrored(hub), 0);
  hub.createSpace({ name: 'Later' });
  const fresh = new Weave({ path: hubPath });
  try {
    assert.ok(fresh.listSpaces().some((s) => s.name === 'Later'), 'the hub still writes to disk');
    assert.equal(mirrored(fresh), 0);
  } finally { fresh.store.close(); }
  member.addField('Dev/Task', { name: 'Cost', type: 'number' });
  assert.equal(mirrored(hub), 1);
});

test('a document write refused at the write lock leaves memory, its history and the next save clean, in every door (Issue #2132)', async (t) => {
  const { w, path, keep } = impatientFixture(t);
  w.addField('Task', { name: 'Notes', type: 'document' });
  w.addField('Task', { name: 'N', type: 'number' });
  w.setDoc(keep.id, 'kept');
  w.setDoc(keep.id, 'kept notes', 'Notes');
  const { server, port } = await startServer(w, { port: 0 });
  t.after(() => server.close());
  const history = () => ['Description', 'Notes'].map((f) => w.listDocRevisions(keep.id, f).revisions.length);
  const before = history();
  const attempts = {
    write: () => w.setDoc(keep.id, 'refused'),
    append: () => w.appendDoc(keep.id, 'refused'),
    update: () => w.updateEntity(keep.id, { Notes: 'refused', N: 7 }),
    workspace: () => w.updateWorkspace({ description: 'refused' }),
  };
  for (const [name, attempt] of Object.entries(attempts)) {
    const release = holdWriteLock(t, path);
    assert.throws(attempt, (err) => err.code === 'not-saved', name);
    release();
  }
  const release = holdWriteLock(t, path);
  const res = await fetch(`http://127.0.0.1:${port}/api/entities/${keep.id}/doc`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markdown: 'refused' }) });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, 'not-saved');
  release();
  assert.deepEqual(history(), before);
  w.createEntity('Task', { name: 'Later' });
  const fresh = new Weave({ path });
  try {
    for (const x of [w, fresh]) {
      assert.equal(x.getDoc(keep.id), 'kept');
      assert.equal(x.getDoc(keep.id, 'Notes'), 'kept notes');
      assert.equal(x.readEntity(keep.id).fields.N ?? null, null);
      assert.notEqual(x.getWorkspace().description, 'refused');
    }
  } finally { fresh.store.close(); }
  w.appendDoc(keep.id, 'and more');
  assert.equal(onDiskDoc(path, keep.id), 'kept\n\nand more');
});

test('an update with a document that a value rule refuses keeps the record as it was, in memory and on disk (Issue #2132)', (t) => {
  const { w, path, keep } = fixture(t);
  w.addField('Task', { name: 'N', type: 'number' });
  w.setDoc(keep.id, 'kept');
  const held = w.state;
  assert.throws(() => w.updateEntity(keep.id, { Description: 'refused', N: 'three' }), (err) => err.code === 'invalid');
  assert.equal(w.state, held, 'a refused value reloads nothing');
  assert.equal(w.getDoc(keep.id), 'kept');
  assert.equal(onDiskDoc(path, keep.id), 'kept');
});
