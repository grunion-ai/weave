import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { withServer } from './lib/fixtures.mjs';

function broad(rows = 40) {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  const t = w.createTable({ space: 'Ops', name: 'Note' });
  const made = [];
  for (let i = 0; i < rows; i++) {
    const e = w.createEntity(t, { name: `Meeting note ${i}` });
    w.state.entities[e.id].updatedAt = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
    made.push(e);
  }
  return { w, t, made };
}

const entityIds = (hits) => hits.filter((h) => h.kind === 'entity' || h.kind === undefined).map((h) => h.id);

test('equal scores come back newest first, so the limit drops the oldest (Issue #2098)', () => {
  const { w, made } = broad();
  const newest = made.slice(-5).reverse().map((e) => e.id);
  assert.deepEqual(entityIds(w.universalSearch('meeting', { limit: 5 })), newest);
  assert.deepEqual(entityIds(w.search('meeting', { limit: 5 })), newest);
});

test('a record edited today rises among equal scores (Issue #2098)', () => {
  const { w, made } = broad();
  w.updateEntity(made[5].id, { Name: 'Meeting note 5 (revised)' });
  assert.equal(entityIds(w.universalSearch('meeting', { limit: 3 }))[0], made[5].id);
});

test('a higher score still beats a newer record (Issue #2098)', () => {
  const { w, made } = broad();
  const hits = w.universalSearch(`note#${made[2].publicId}`, { limit: 3 });
  assert.equal(entityIds(hits)[0], made[2].id);
});

test('scoped search breaks ties newest first too (Issue #2098)', () => {
  const { w, t, made } = broad();
  assert.deepEqual(entityIds(w.universalSearch('meeting', { limit: 2, tables: [t.id] })), made.slice(-2).reverse().map((e) => e.id));
});

test('GET /api/search says how many records matched in X-Total-Count, the body stays a list (Issue #2098)', async () => {
  const { w, t, made } = broad();
  await withServer(w, {}, async ({ base }) => {
    const res = await fetch(`${base}/api/search?q=meeting&limit=5`);
    const body = await res.json();
    assert.ok(Array.isArray(body), 'the body is still an array');
    assert.equal(res.headers.get('x-total-count'), '40');
    assert.deepEqual(entityIds(body), made.slice(-5).reverse().map((e) => e.id));
    const scoped = await fetch(`${base}/api/search?q=meeting&limit=5&tables=${t.id}`);
    assert.equal(scoped.headers.get('x-total-count'), '40');
    assert.equal((await scoped.json()).length, 5);
  });
});
