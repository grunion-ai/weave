import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Weave } from '../src/engine.js';
import { tempDir } from './lib/temp.mjs';

const ENGINE = new URL('../src/engine.js', import.meta.url).href;

function pair() {
  const path = join(tempDir('weave-seq-'), 'w.db');
  const a = new Weave({ path, actor: 'ann' });
  a.createSpace({ name: 'S' });
  const t = a.createTable({ space: 'S', name: 'Task' }).id;
  a.addField(t, { name: 'Note', type: 'text' });
  a.createEntity(t, { name: 'first' });
  const b = new Weave({ path, actor: 'bob' });
  return { path, a, b, t };
}

const feed = (w, opts = {}) => { w.maybeRefresh(); return w.activityFeed({ limit: -1, ...opts }).items; };
const top = (w) => Math.max(...feed(w).map((r) => r.seq));
const counter = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return JSON.parse(db.prepare('SELECT json FROM weave_meta WHERE id = 1').get().json).meta.activitySeq; } finally { db.close(); }
};
function eachOnce(path) {
  const w = new Weave({ path });
  const seqs = w.activityFeed({ limit: -1 }).items.map((r) => r.seq);
  assert.deepEqual(seqs.filter((s, i) => seqs.indexOf(s) !== i), [], 'no number is on two entries');
  assert.ok(counter(path) >= Math.max(...seqs), 'the counter in the file covers every entry');
  return w;
}

test('a save from an engine that has not refreshed is numbered after what the file holds (Issue #2189)', () => {
  const { path, a, b, t } = pair();
  b.createEntity(t, { name: 'b1' });
  b.createEntity(t, { name: 'b2' });
  const cursor = top(b);
  const mine = a.createEntity(t, { name: 'a1', values: { Note: 'x' } });
  const later = feed(b, { sinceSeq: cursor });
  assert.ok(later.length > 0 && later.every((r) => r.entityId === mine.id), 'the page after the cursor holds the save');
  assert.deepEqual(later.map((r) => r.seq), a.state.entities[mine.id].activity.map((x) => x.seq), 'memory and file agree');
  assert.equal(later[0].kind, 'created', 'the entries keep their order');
  a.updateEntity(mine.id, { Note: 'y' });
  eachOnce(path);
});

test('an update numbered before the save takes the lock is raised once, and older entries stay (Issue #2189)', () => {
  const { path, a, b, t } = pair();
  const mine = a.createEntity(t, { name: 'a1' });
  b.maybeRefresh();
  const before = mine.activity.map((x) => x.seq);
  b.createEntity(t, { name: 'b1' });
  const cursor = top(b);
  a.updateEntity(mine.id, { Note: 'x' });
  a.addComment(mine.id, { text: 'hi' });
  const now = a.state.entities[mine.id].activity.map((x) => x.seq);
  assert.deepEqual(now.slice(0, before.length), before, 'a number already in the file never moves');
  assert.deepEqual(now.slice(before.length), [cursor + 1, cursor + 2], 'no number is skipped or repeated');
  eachOnce(path);
});

test('a field change logged by the engine that fell behind follows the file too (Issue #2189)', () => {
  const { path, a, b, t } = pair();
  b.createEntity(t, { name: 'b1' });
  b.createEntity(t, { name: 'b2' });
  const cursor = top(b);
  a.updateField(t, 'Note', { name: 'Remark' });
  assert.ok(feed(b, { sinceSeq: cursor }).some((r) => r.kind === 'field-config-updated'), 'the page after the cursor holds the change');
  eachOnce(path);
});

test('an undo entry names the number its record was saved with (Issue #2189)', () => {
  const { path, a, b, t } = pair();
  const undoSeq = (w) => w.store.listUndo({ limit: 1, actor: 'ann' })[0].data.seq;
  b.createEntity(t, { name: 'b1' });
  b.createEntity(t, { name: 'b2' });
  const plain = a.createEntity(t, { name: 'plain' });
  assert.equal(undoSeq(a), plain.activity[0].seq);
  a.deleteEntity(plain.id);
  b.maybeRefresh();
  b.createEntity(t, { name: 'b3' });
  a.restoreEntity(plain.id);
  assert.equal(undoSeq(a), a.state.entities[plain.id].activity.at(-1).seq);
  b.maybeRefresh();
  b.createEntity(t, { name: 'b4' });
  const withDoc = a.createEntity(t, { name: 'doc', doc: 'text' });
  assert.equal(undoSeq(a), withDoc.activity[0].seq, 'a verb that opens its transaction first');
  b.maybeRefresh();
  b.updateEntity(withDoc.id, { Note: 'bob was here' });
  a.maybeRefresh();
  assert.equal(a.undo().undone[0].skipped, 'changed since');
  eachOnce(path);
});

test('a batch raises what was pending once, and one that rolls back leaves no gap to fall into (Issue #2189)', () => {
  const { path, a, b, t } = pair();
  b.createEntity(t, { name: 'b1' });
  const cursor = top(b);
  assert.throws(() => a.store.batch(() => { a.createEntity(t, { name: 'gone' }); throw new Error('stop'); }));
  assert.equal(counter(path), cursor, 'the file kept its counter');
  const made = [];
  b.createEntity(t, { name: 'b2' });
  a.store.batch(() => {
    for (const name of ['one', 'two', 'three']) made.push(a.createEntity(t, { name }));
  });
  const seqs = made.flatMap((e) => e.activity.map((x) => x.seq));
  assert.deepEqual(seqs, [...seqs].sort((x, y) => x - y));
  assert.ok(seqs[0] > cursor + 1, 'the first follows the other engine');
  a.store.batch(() => {});
  a.createEntity(t, { name: 'after' });
  eachOnce(path);
});

test('a file whose counter an older build set back is put right on open (Issue #2189)', () => {
  const { path, a, b, t } = pair();
  const high = top(a);
  a.store.close();
  b.store.close();
  const db = new DatabaseSync(path);
  db.exec("UPDATE weave_meta SET json = json_set(json, '$.meta.activitySeq', 1) WHERE id = 1");
  db.close();
  const w = new Weave({ path });
  assert.equal(w.state.meta.activitySeq, high);
  w.createEntity(t, { name: 'next' });
  w.store.close();
  eachOnce(path);
});

test('two processes saving at once number every entry once (Issue #2189)', { timeout: 120000 }, async () => {
  const { path, a, b, t } = pair();
  a.store.close();
  b.store.close();
  const script = join(tempDir('weave-seq-'), 'writer.mjs');
  writeFileSync(script, `
    const { Weave } = await import(${JSON.stringify(ENGINE)});
    const [path, table, name, go] = process.argv.slice(2);
    const w = new Weave({ path, actor: name });
    while (Date.now() < Number(go)) await new Promise((r) => setTimeout(r, 1));
    for (let i = 0; i < 60; i++) {
      if (i % 10 === 0) w.maybeRefresh();
      const e = w.createEntity(table, { name: name + i });
      w.updateEntity(e.id, { Note: String(i) });
    }
  `);
  const go = String(Date.now() + 1500);
  const run = (name) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, path, t, name, go], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 60000 });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err || `exit ${code}`))));
  });
  await Promise.all([run('p1-'), run('p2-')]);
  const w = eachOnce(path);
  assert.equal(w.listEntities(t).length, 121);
});
