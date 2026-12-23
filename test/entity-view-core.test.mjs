import test from 'node:test';
import assert from 'node:assert/strict';

await import('../public/entity-view-core.js');
await import('../public/editor-lib.js');
const V = globalThis.weaveEntityView;
const { foldRange } = globalThis.WeaveEditorLib;

test('the blocks sit in the order the table names', () => {
  assert.deepEqual(V.blockOrder(['Description', '@values', 'Brief'], ['@values', 'Brief', 'Description']),
    ['Description', '@values', 'Brief']);
});

test('a table that names no order leads with the fields', () => {
  assert.deepEqual(V.blockOrder(undefined, ['Description', '@values']), ['@values', 'Description']);
});

test('a named block the record did not draw is left out', () => {
  assert.deepEqual(V.blockOrder(['Gone', '@values', 'Description'], ['Description', '@values']), ['@values', 'Description']);
});

test('a drawn block the order does not name follows the named ones, in draw order', () => {
  assert.deepEqual(V.blockOrder(['@values'], ['Spec', '@values', 'Brief']), ['@values', 'Spec', 'Brief']);
});

test('an unplaced Files card sits under the fields and a placed one stays where it was put', () => {
  const drawn = ['Description', '@values', '@files'];
  assert.deepEqual(V.blockOrder(['@values', 'Description'], drawn), ['@values', '@files', 'Description']);
  assert.deepEqual(V.blockOrder(['@values', 'Description', '@files'], drawn), ['@values', 'Description', '@files']);
});

test('the deck follows the Files card, and holds its place when the record has no files', () => {
  assert.deepEqual(V.blockOrder(['@values', 'Description'], ['Description', '@values', '@deck', '@files']),
    ['@values', '@files', '@deck', 'Description']);
  assert.deepEqual(V.blockOrder(['@values', 'Description'], ['Description', '@values', '@deck']),
    ['@values', '@deck', 'Description']);
});

test('a Files card that arrives late goes before the first block the order puts after it', () => {
  assert.equal(V.blocksAfter('@files', ['@values', 'Description', 'Brief'], ['Description', 'Brief', '@values', '@files'])[0], 'Description');
  assert.equal(V.blocksAfter('@files', ['@values', 'Description'], ['Description', '@values', '@deck', '@files'])[0], '@deck');
});

test('nothing follows a Files card that belongs at the end (Issue #2029)', () => {
  assert.deepEqual(V.blocksAfter('@files', ['Description', '@values'], ['Description', '@values', '@files']), []);
  assert.deepEqual(V.blocksAfter('@files', ['@values', 'Description', '@files'], ['Description', '@values', '@files']), []);
});

test('a late Files card lands where a full page load draws it, for every body order (Issue #2029)', () => {
  const orders = (keys) => (keys.length < 2 ? [keys] : keys.flatMap((k) => orders(keys.filter((x) => x !== k)).map((rest) => [k, ...rest])));
  const given = [undefined, ...orders(['@values', 'Description', 'Peers']), ...orders(['@values', '@files', 'Description', 'Peers']), ['@values'], ['Description', '@values']];
  for (const order of given) {
    for (const early of [['Description', '@values', 'Peers'], ['Description', '@values', 'Peers', '@deck'], ['Description', 'Peers']]) {
      const drawn = [...early, '@files'];
      const page = V.blockOrder(order, early);
      const next = V.blocksAfter('@files', order, drawn)[0];
      page.splice(next ? page.indexOf(next) : page.length, 0, '@files');
      assert.deepEqual(page, V.blockOrder(order, drawn), `order ${order}, drawn ${early}`);
    }
  }
});

test('a field is ready when nothing is pending or the first read already carried it', () => {
  assert.equal(V.arrived(false, undefined, 'Owner'), true);
  assert.equal(V.arrived(true, undefined, 'Owner'), false);
  assert.equal(V.arrived(true, { Status: 'Open' }, 'Owner'), false);
  assert.equal(V.arrived(true, { Owner: null }, 'Owner'), true, 'an empty value is still an answer');
});

test('fold state keeps the storage keys browsers already hold', () => {
  assert.equal(V.sectionFoldKey('e1', '@values'), 'weave-doc-collapsed:e1:@values');
  assert.equal(V.headingFoldsKey('e1', 'Description'), 'weave-doc-folds:e1:Description');
});

test('a folded heading hides its section, and nothing hides while no heading is folded', () => {
  const levels = [2, null, 3, null, 2, null];
  const keys = ['2:Plan', null, '3:Detail', null, '2:Risks', null];
  assert.deepEqual([...V.foldedBlocks(levels, keys, new Set(), foldRange)], []);
  assert.deepEqual([...V.foldedBlocks(levels, keys, new Set(['3:Detail']), foldRange)], [3]);
  assert.deepEqual([...V.foldedBlocks(levels, keys, new Set(['2:Plan', '3:Detail']), foldRange)], [1, 2, 3]);
});

test('a title echo carries no level, so a stored fold on it hides nothing', () => {
  assert.deepEqual([...V.foldedBlocks([null, null, 2], ['1:Plan', null, '2:Risks'], new Set(['1:Plan']), foldRange)], []);
});

test('toggling a heading adds it, then takes it back out, without touching the set it was given', () => {
  const was = new Set(['2:Plan']);
  assert.deepEqual([...V.toggled(was, '2:Risks')], ['2:Plan', '2:Risks']);
  assert.deepEqual([...V.toggled(was, '2:Plan')], []);
  assert.deepEqual([...was], ['2:Plan']);
});
