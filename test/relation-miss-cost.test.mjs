import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';

const ROWS = 5000;

function world() {
  const w = new Weave({ actor: 'kara' });
  w.createSpace({ name: 'Sales' });
  const deal = w.createTable({ space: 'Sales', name: 'Deal' });
  w.importCSV(deal.id, ['Name', ...Array.from({ length: ROWS }, (_, i) => `Deal ${i}`)].join('\n'));
  const note = w.createTable({ space: 'Sales', name: 'Note' });
  w.addRelation(note.id, { name: 'Deal', targetDb: deal.id, cardinality: 'many-to-one' });
  return { w, deal, note };
}

function countListings(dbId, run) {
  const real = Weave.prototype.listEntities;
  let n = 0;
  Weave.prototype.listEntities = function (id, opts) {
    if (id === dbId) n += 1;
    return real.call(this, id, opts);
  };
  try {
    return { result: run(), n };
  } finally {
    Weave.prototype.listEntities = real;
  }
}

test('an import of 50 unmatched names lists the target table for a bounded number of hints', () => {
  const { w, deal, note } = world();
  assert.equal(w.listEntities(deal.id).length, ROWS);
  const csv = ['Name,Deal', ...Array.from({ length: 50 }, (_, i) => `Note ${i},Deel ${i}x`)].join('\n');
  const { result, n } = countListings(deal.id, () => w.importCSV(note.id, csv));
  assert.equal(result.created, 0);
  assert.equal(result.errors.length, 50);
  assert.ok(n <= 3, `listed the Deal table ${n} times for 50 misses`);
  assert.match(result.errors[0].error, /^Deal: no Deal record named 'Deel 0x'; closest: Deal 0, Deal 1, Deal 10 \(weave_search to find one\)$/);
  assert.match(result.errors[49].error, /^Deal: no Deal record named 'Deel 49x'.*\(weave_search to find one\)$/);
});

test('a single create that misses still names the closest records', () => {
  const { w, note } = world();
  assert.throws(() => w.createEntity(note.id, { values: { Name: 'n', Deal: 'Deal 12x' } }), (err) => {
    assert.match(err.message, /closest: Deal 12, /);
    assert.equal(err.detail.closest.length, 3);
    return true;
  });
});

test('a build whose rows point at later rows of the same table computes no closest-names hint', () => {
  const { w, deal } = world();
  w.addRelation(deal.id, { name: 'Follows', targetDb: deal.id, cardinality: 'many-to-one' });
  const rows = Array.from({ length: 20 }, (_, i) => ({ Name: `Fwd ${i}`, Follows: `Fwd ${i + 1}` }));
  rows.push({ Name: 'Fwd 20' });
  const spec = { spaces: [{ name: 'Sales', tables: [{ name: 'Deal', rows }] }] };
  const { result, n } = countListings(deal.id, () => w.build(spec, { dryRun: true }));
  assert.deepEqual(result.errors, []);
  assert.equal(n, 0, `listed the Deal table ${n} times for valid forward references`);
});
