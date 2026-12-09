import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../public/', import.meta.url);
await import('../public/palette-core.js');
const P = globalThis.weavePalette;

test('every /search caller in public/ builds its URL through weavePalette.searchPath (Issue #781)', () => {
  const offenders = readdirSync(root)
    .filter((f) => f.endsWith('.js') && f !== 'palette-core.js')
    .filter((f) => /[`'"]\/search\?/.test(readFileSync(new URL(f, root), 'utf8')));
  assert.deepEqual(offenders, []);
});

test('searchPath sends one limit for the workspace search and the scoped search (Issue #781)', () => {
  const limits = [P.searchPath('acme'), P.searchPath('acme', { tables: ['t1', 't 2'] })]
    .map((url) => new URL(url, 'http://x').searchParams.get('limit'));
  assert.equal(limits[0], String(P.SEARCH_LIMIT));
  assert.deepEqual(limits, [limits[0], limits[0]]);
  assert.equal(P.searchPath('a b&c'), `/search?q=a%20b%26c&limit=${P.SEARCH_LIMIT}`);
  assert.equal(P.searchPath('x', { tables: ['t1', 't 2'] }), `/search?q=x&tables=t1,t%202&limit=${P.SEARCH_LIMIT}`);
});
