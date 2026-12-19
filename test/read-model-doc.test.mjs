import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(ROOT, file), 'utf8');
const DOC = 'docs/architecture/read-model.md';
const ENGINE = read('src/engine.js');

const method = (name) => {
  const start = ENGINE.indexOf(`\n  ${name}(`);
  assert.ok(start >= 0, `src/engine.js has no ${name}; move ${DOC} and this test with it`);
  return ENGINE.slice(start, ENGINE.indexOf('\n  }\n', start));
};
const section = (heading) => {
  const [, rest] = read(DOC).split(`\n## ${heading}\n`);
  assert.ok(rest, `${DOC} has a "${heading}" section`);
  return rest.split('\n## ')[0];
};
const firstCells = (text) => [...text.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]).sort();

const clearedSlots = (body) => {
  const listed = body.match(/const maps = \[([^\]]+)\]/)?.[1] ?? '';
  const names = [
    ...[...listed.matchAll(/index\.(\w+)/g)].map((m) => m[1]),
    ...[...body.matchAll(/index\.(\w+)\.clear\(\)/g)].map((m) => m[1]),
    ...[...body.matchAll(/index\.(\w+) = null/g)].map((m) => m[1]),
  ];
  return [...new Set(names)].filter((name) => name !== 'cached').sort();
};

test('the read-model page exists and the maintainer routes link it (Issue #1617)', () => {
  assert.ok(existsSync(join(ROOT, DOC)), `${DOC} states what the engine caches and what drops it`);
  assert.match(read('CLAUDE.md'), /\]\(docs\/architecture\/read-model\.md\)[^\n]*`test\/read-model-doc\.test\.mjs`/, 'CLAUDE.md routes to the page and names this gate');
  assert.match(read('DEVELOPMENT.md'), /\]\(docs\/architecture\/read-model\.md\)/, 'DEVELOPMENT.md links the page');
  assert.match(read('docs/README.md'), /\]\(architecture\/read-model\.md\)/, 'docs/README.md lists the page');
});

test('the page lists exactly the derived caches #forgetDerived clears (Issue #1617)', () => {
  const cleared = clearedSlots(method('#forgetDerived'));
  assert.ok(cleared.length >= 6, `found only ${cleared.join(', ')}: #forgetDerived no longer reads the way this test parses it`);
  assert.deepEqual(firstCells(section('The derived caches')), cleared, `${DOC} and #forgetDerived name different caches`);
});

test('the parser sees a cache added to #forgetDerived by any of its three forms (Issue #1617)', () => {
  const body = 'index.count = null; index.keyed.clear(); const maps = [index.a, index.b]; index.cached.clear();';
  assert.deepEqual(clearedSlots(body), ['a', 'b', 'count', 'keyed']);
});

test('the page names every slot of the row index (Issue #1617)', () => {
  const literal = method('#rowIndex').match(/this\.#rows = \{([^}]+)\}/)?.[1];
  assert.ok(literal, '#rowIndex builds the index from one object literal');
  const slots = literal.split(',').map((part) => part.trim().match(/^\w+/)?.[0]).filter(Boolean);
  assert.ok(slots.length >= 10, `found only ${slots.join(', ')}`);
  const page = read(DOC);
  for (const slot of slots) assert.ok(page.includes(`\`${slot}\``), `${DOC} does not say what ${slot} holds`);
});

test('the page lists exactly the parts #derivedKey joins, in order (Issue #1617)', () => {
  const joined = method('#derivedKey').match(/return \[(.+)\]\.join\('\\n'\)/)?.[1];
  assert.ok(joined, '#derivedKey joins one array into the key');
  const parts = joined.split(/,\s*/).map((part) => part.replace(/^(?:\.\.\.|this\.)/, '').match(/^#?[\w.]+/)[0]);
  const listed = [...section('What a cache key holds').matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
  assert.deepEqual(listed, parts, `${DOC} and #derivedKey name different key parts`);
});

test('every private member and constant the page cites is in the engine (Issue #1617)', () => {
  const page = read(DOC);
  const cited = [...new Set([...page.matchAll(/`(#\w+)(?:\([^`]*\))?`/g)].map((m) => m[1]))];
  assert.ok(cited.length >= 12, `${DOC} cites ${cited.length} engine members`);
  for (const name of cited) assert.match(ENGINE, new RegExp(`^  (?:get )?${name}\\b`, 'm'), `${DOC} cites ${name}, which src/engine.js does not define`);
  const cap = ENGINE.match(/^const DERIVED_CACHE_CAP = (\d+);/m)?.[1];
  assert.match(page, new RegExp(`\`DERIVED_CACHE_CAP\` \\(${cap}\\)`), `${DOC} states the cap src/engine.js sets`);
});
