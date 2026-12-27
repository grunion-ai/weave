import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { withServer } from './lib/fixtures.mjs';

function people() {
  const w = new Weave();
  w.createSpace({ name: 'Crm' });
  const t = w.createTable({ space: 'Crm', name: 'Contact' });
  const ada = w.createEntity(t, { name: 'Ada Lovelace' });
  const abc = w.createEntity(t, { name: 'Alpha Bravo Charlie' });
  const noted = w.createEntity(t, { name: 'Quarterly review' });
  w.addComment(noted.id, { text: 'Ask about the budget before Friday' });
  const task = w.createTable({ space: 'Crm', name: 'Task' });
  for (let i = 0; i < 14; i++) w.createEntity(task, { name: `Follow up ${i}` });
  return { w, t, ada, abc, noted, task };
}

const names = (hits) => hits.filter((h) => h.kind === 'entity' || h.kind === undefined).map((h) => h.name);

test('words in a different order from the record still find it (Issue #2097)', () => {
  const { w } = people();
  assert.deepEqual(names(w.universalSearch('Lovelace Ada')), ['Ada Lovelace']);
  assert.deepEqual(names(w.search('lovelace ada')), ['Ada Lovelace']);
});

test('words with a gap between them still find the record (Issue #2097)', () => {
  const { w } = people();
  assert.deepEqual(names(w.universalSearch('alpha charlie')), ['Alpha Bravo Charlie']);
});

test('the words may be split between the name and the text (Issue #2097)', () => {
  const { w } = people();
  const [hit] = w.universalSearch('quarterly budget').filter((h) => h.kind === 'entity');
  assert.equal(hit?.name, 'Quarterly review');
  assert.match(hit.snippet, /budget/i);
});

test('a record missing one of the words is not found (Issue #2097)', () => {
  const { w } = people();
  assert.deepEqual(names(w.universalSearch('ada babbage')), []);
});

test('the whole phrase still ranks above a words-only match (Issue #2097)', () => {
  const { w, t } = people();
  w.createEntity(t, { name: 'Lovelace Ada Byron' });
  const hits = w.universalSearch('lovelace ada').filter((h) => h.kind === 'entity');
  assert.deepEqual(hits.map((h) => h.name), ['Lovelace Ada Byron', 'Ada Lovelace']);
  assert.ok(hits[0].score > hits[1].score, 'phrase scores above words');
  assert.ok(hits[1].score > 0 && hits[1].score < 5, `words-only scores under a text phrase hit: ${hits[1].score}`);
});

test('"task 12" reads as task#12 (Issue #2097)', () => {
  const { w } = people();
  const want = w.universalSearch('task#12').find((h) => h.kind === 'entity');
  const [first] = w.universalSearch('task 12').filter((h) => h.kind === 'entity');
  assert.equal(first?.id, want.id);
  assert.equal(first.score, want.score);
  assert.equal(w.search('task 12')[0]?.id, want.id);
});

test('"<word> <number>" with no table of that name is no id hit (Issue #2097)', () => {
  const { w } = people();
  const hits = w.universalSearch('nothing 12').filter((h) => h.kind === 'entity');
  assert.deepEqual(hits.map((h) => h.publicId), []);
});

test('a table search box finds words in any order (Issue #2097)', () => {
  const { w, t } = people();
  const { items } = w.query(t.id, { search: 'lovelace ada' });
  assert.deepEqual(items.map((r) => w.entityName(w.getEntity(r.id))), ['Ada Lovelace']);
});

test('GET /api/search answers words in any order (Issue #2097)', async () => {
  const { w } = people();
  await withServer(w, {}, async ({ base }) => {
    const hits = await (await fetch(`${base}/api/search?q=${encodeURIComponent('Lovelace Ada')}`)).json();
    assert.deepEqual(names(hits), ['Ada Lovelace']);
  });
});

test('a word matches at the start of a word, never inside one (Issue #2097)', () => {
  const { w, task } = people();
  w.createEntity(task, { name: 'Call Ada' });
  assert.deepEqual(names(w.search('up 1')).sort(), ['Follow up 1', 'Follow up 10', 'Follow up 11', 'Follow up 12', 'Follow up 13']);
  assert.deepEqual(names(w.universalSearch('da call')), []);
});

test('a record named like "<table> <number>" outranks the id reading (Issue #2097)', () => {
  const { w } = people();
  const named = w.search('follow up 12');
  assert.equal(named[0].name, 'Follow up 12');
  const t = w.createTable({ space: 'Crm', name: 'Row' });
  const rows = Array.from({ length: 5 }, (_, i) => w.createEntity(t, { name: `Row ${i}` }));
  assert.deepEqual(w.search('Row 3').map((h) => h.id), [rows[3].id], 'the phrase hit alone, no Row#3 id hit');
});
