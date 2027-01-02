import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Weave } from '../src/engine.js';
import { startServer } from '../src/server.js';
import { tempDir } from './lib/temp.mjs';

const BIN = fileURLToPath(new URL('../bin/weave.js', import.meta.url));
const csv = (n, from = 0) => ['Name,Count', ...Array.from({ length: n }, (_, i) => `row ${from + i},${from + i}`)].join('\n');

function ledger(t) {
  const path = join(tempDir('weave-import-batches-'), 'ops.db');
  const w = new Weave({ path });
  t.after(() => w.store.close());
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'Entry' });
  w.addField('Entry', { name: 'Count', type: 'number' });
  w.createTable({ space: 'Ops', name: 'Live' });
  return { w, path };
}

function fresh(path, read) {
  const w = new Weave({ path });
  try { return read(w); } finally { w.store.close(); }
}

const entries = (w) => w.listEntities(w.getTable('Entry').id);
const imports = (w) => w.store.listAudit({ limit: -1, actions: ['csv-imported'] }).map((r) => r.detail);

function commits(w, between = () => {}) {
  const { batch } = w.store;
  const sizes = [];
  let deep = false;
  w.store.batch = (fn) => {
    if (deep) return batch.call(w.store, fn);
    deep = true;
    const before = entries(w).length;
    try { return batch.call(w.store, fn); } finally {
      deep = false;
      sizes.push(entries(w).length - before);
      between(sizes.length);
    }
  };
  return sizes;
}

function refuseRow(path, publicId) {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON entities WHEN new.public_id = ${publicId} BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`);
  db.close();
}

function lifted(path) {
  const db = new DatabaseSync(path);
  db.exec('DROP TRIGGER refuse');
  db.close();
}

test('every workspace a server opens waits one second for the write lock, then answers 503 with a line to try again (Issue #2134)', async (t) => {
  const { w, path } = ledger(t);
  const sibling = join(dirname(path), 'second.db');
  fresh(sibling, (s) => { s.createSpace({ name: 'Ops' }); });
  const { exec } = DatabaseSync.prototype;
  const waits = new Map();
  DatabaseSync.prototype.exec = function (sql) {
    const out = exec.call(this, sql);
    if (/busy_timeout/.test(sql)) waits.set(this.location(), Object.values(this.prepare('PRAGMA busy_timeout').get())[0]);
    return out;
  };
  t.after(() => { DatabaseSync.prototype.exec = exec; });
  const { server, port } = await startServer(w, { port: 0 });
  t.after(() => server.close());
  const send = (method, url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await send('POST', '/api/workspaces', { name: 'third' })).status, 201);
  const byName = Object.fromEntries([...waits].map(([file, ms]) => [basename(file), ms]));
  assert.deepEqual(byName, { 'ops.db': 1000, 'second.db': 1000, 'third.db': 1000 });
  const row = w.createEntity('Live', { name: 'Target' });
  const other = new DatabaseSync(path);
  t.after(() => other.close());
  other.exec('BEGIN IMMEDIATE');
  const refused = await send('PATCH', `/api/entities/${row.id}`, { Name: 'Refused' });
  other.exec('ROLLBACK');
  const body = await refused.json();
  assert.equal(refused.status, 503);
  assert.equal(body.code, 'not-saved');
  assert.match(body.error, /try again/);
  assert.equal((await send('PATCH', `/api/entities/${row.id}`, { Name: 'Saved' })).status, 200);
});

test('a batched import commits at most 500 rows at a time, keeps file lines for refused rows and logs one import (Issue #2134)', (t) => {
  const { w, path } = ledger(t);
  const sizes = commits(w);
  const lines = csv(1200).split('\n');
  lines[901] = 'row 900,lots';
  const out = w.importCSV('Entry', lines.join('\n'), { batched: true });
  assert.ok(sizes.length >= 3, `${sizes.length} commits`);
  assert.ok(sizes.every((n) => n <= 500), sizes.join(', '));
  assert.equal(out.created, 1199);
  assert.deepEqual(out.errors, [{ row: 902, error: "Count: 'lots' is not a number; send a number, e.g. 12.5" }]);
  fresh(path, (f) => {
    assert.equal(entries(f).length, 1199);
    assert.deepEqual(imports(f), [{ table: 'Entry', created: 1199 }]);
  });
});

test('a batch ends early when its rows are slow, so the lock is never held for long (Issue #2134)', (t) => {
  const { w } = ledger(t);
  const create = w.createEntity.bind(w);
  w.createEntity = (...args) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
    return create(...args);
  };
  const sizes = commits(w);
  assert.equal(w.importCSV('Entry', csv(6), { batched: true }).created, 6);
  assert.ok(sizes.length >= 3, `six rows of 150 ms took ${sizes.length} commits`);
});

test('a second process waiting for the write lock gets it between two batches, every time (Issue #2134)', async (t) => {
  const { w, path } = ledger(t);
  const waiter = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA busy_timeout = 3000');
    const n = { got: 0, refused: 0 };
    let on = true;
    process.stdin.on('data', () => { on = false; });
    const turn = () => {
      if (!on) { process.stdout.write(JSON.stringify(n)); process.exit(0); }
      try { db.exec('BEGIN IMMEDIATE'); db.exec('COMMIT'); n.got++; } catch { n.refused++; }
      setTimeout(turn, 20);
    };
    process.stdout.write('up');
    turn();
  `, path], { stdio: ['pipe', 'pipe', 'inherit'], timeout: 60_000 });
  let said = '';
  waiter.stdout.on('data', (d) => { said += d; });
  await once(waiter.stdout, 'data');
  const batches = commits(w);
  w.importCSV('Entry', csv(4000), { batched: true });
  waiter.stdin.write('stop');
  await once(waiter, 'close');
  const n = JSON.parse(said.slice(2));
  assert.ok(batches.length >= 8, `${batches.length} batches`);
  assert.equal(n.refused, 0);
  assert.ok(n.got >= batches.length - 1, `${n.got} turns at the lock in ${batches.length} batches`);
});

test('what another process saves between two batches stays, and numbers never repeat (Issue #2134)', (t) => {
  const { w, path } = ledger(t);
  const other = new Weave({ path });
  t.after(() => other.store.close());
  const live = other.createEntity('Live', { name: 'Before' });
  let rounds = 0;
  const sizes = commits(w, (n) => {
    if (n > 2) return;
    rounds++;
    other.maybeRefresh();
    other.updateEntity(live.id, { Name: `Edit ${n}` });
    other.createEntity('Entry', { name: `beside ${n}`, values: { [n === 1 ? 'Count' : 'Total']: -n } });
    if (n === 1) other.updateField('Entry', 'Count', { name: 'Total' });
  });
  const out = w.importCSV('Entry', csv(1500), { batched: true });
  assert.equal(rounds, 2);
  assert.ok(sizes.length >= 3);
  assert.deepEqual(out, { created: 1500, errors: [] });
  fresh(path, (f) => {
    const all = entries(f);
    assert.equal(all.length, 1502);
    assert.equal(new Set(all.map((e) => e.publicId)).size, 1502, 'every public number once');
    assert.equal(f.getEntity(live.id).values[f.getTable('Live').nameFieldId], 'Edit 2');
    const total = f.findField(f.getTable('Entry'), 'Total');
    assert.ok(total, 'the rename stays');
    assert.ok(all.every((e) => typeof e.values[total.id] === 'number'), 'rows after the rename still fill the field');
    const seqs = Object.values(f.state.entities).flatMap((e) => (e.activity ?? []).map((a) => a.seq));
    assert.equal(new Set(seqs).size, seqs.length, 'every activity number once');
  });
});

test('links between rows of one file, automations and undo work across batches (Issue #2134)', (t) => {
  const { w, path } = ledger(t);
  w.addRelation('Entry', { name: 'Parent', targetDb: 'Entry', cardinality: 'many-to-one', inverseName: 'Children' });
  w.addField('Entry', { name: 'Note', type: 'text' });
  w.createAutomation('Entry', { name: 'Stamp', trigger: { type: 'entity-created' }, actions: [{ type: 'set-field', field: 'Note', value: 'seen' }] });
  const rows = ['Name,Parent', 'root,', ...Array.from({ length: 1100 }, (_, i) => `kid ${i},${i ? 'root' : ''}`), 'last,kid 1099'];
  const out = w.importCSV('Entry', rows.join('\n'), { batched: true });
  assert.deepEqual(out, { created: 1102, errors: [] });
  w.undo({ steps: 2 });
  fresh(path, (f) => {
    const all = entries(f).filter((e) => !e.deletedAt);
    assert.equal(all.length, 1101, 'undoing the stamp and the create takes back the last row');
    const at = (name) => f.findField(f.getTable('Entry'), name).id;
    const named = (n) => all.find((e) => e.values[f.getTable('Entry').nameFieldId] === n);
    assert.deepEqual([named('kid 1099').values[at('Parent')]].flat(), [named('root').id], 'a row of a later batch links to one of the first');
    assert.ok(all.every((e) => e.values[at('Note')] === 'seen'), 'the automation ran on every row');
  });
});

test('an import that stops halfway says how many records landed and where to go on (Issue #2134)', (t) => {
  const { w, path } = ledger(t);
  refuseRow(path, 1200);
  const lines = csv(1500).split('\n');
  lines[3] = 'row 2,lots';
  let stop;
  assert.throws(() => w.importCSV('Entry', lines.join('\n'), { batched: true }), (err) => { stop = err; return err.code === 'not-saved'; });
  const [, landed, line] = /^Import stopped\. (\d+) records landed\..* line (\d+)/.exec(stop.message) ?? assert.fail(stop.message);
  assert.match(stop.message, /Reason: the database refused the write/);
  assert.match(stop.message, /1 row was refused.*line 4/);
  assert.doesNotMatch(stop.message, /Nothing changed/);
  assert.equal(entries(w).length, Number(landed), 'memory');
  fresh(path, (f) => {
    assert.equal(entries(f).length, Number(landed), 'disk');
    assert.deepEqual(imports(f), [{ table: 'Entry', created: Number(landed) }]);
  });
  lifted(path);
  w.importCSV('Entry', [lines[0], ...lines.slice(Number(line) - 1)].join('\n'), { batched: true });
  const counts = entries(w).map((e) => e.values[w.findField(w.getTable('Entry'), 'Count').id]).sort((a, b) => a - b);
  assert.deepEqual(counts, Array.from({ length: 1500 }, (_, i) => i).filter((i) => i !== 2), 'going on from that line lands every other row once');
});

test('an import refused in its first batch lands nothing and says so, batched or not (Issue #2134)', (t) => {
  for (const batched of [true, false]) {
    const { w, path } = ledger(t);
    refuseRow(path, 2);
    assert.throws(() => w.importCSV('Entry', csv(3), { batched }), (err) => err.code === 'not-saved' && /Nothing changed; try again/.test(err.message));
    fresh(path, (f) => {
      assert.equal(entries(f).length, 0);
      assert.deepEqual(imports(f), []);
    });
  }
});

test('weave csv import commits in batches and a stop halfway exits 52 with the count (Issue #2134)', (t) => {
  const { w, path } = ledger(t);
  const file = join(dirname(path), 'rows.csv');
  const run = (text) => {
    writeFileSync(file, text);
    return spawnSync(process.execPath, ['--no-warnings', BIN, 'csv', 'import', 'Entry', '--file', file, '--data', path], { encoding: 'utf8', timeout: 60_000 });
  };
  assert.deepEqual(JSON.parse(run(csv(3)).stdout), { created: 3, errors: [] });
  refuseRow(path, 1000);
  const cut = run(csv(1500, 3));
  assert.equal(cut.status, 52, cut.stderr);
  const landed = Number(/Import stopped\. (\d+) records landed/.exec(cut.stderr)?.[1]);
  assert.ok(landed > 0, cut.stderr);
  w.maybeRefresh();
  assert.equal(entries(w).length, landed + 3);
});
