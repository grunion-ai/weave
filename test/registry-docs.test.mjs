import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FIELD_TYPES, DEFINABLE_TYPES } from '../src/engine.js';
import { fresh } from './lib/fixtures.mjs';

const README = readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
const UNDEFINABLE = FIELD_TYPES.filter((t) => !DEFINABLE_TYPES.includes(t));
const VERBS = ['weave_update_field', 'weave_add_relation'];

const registryParagraph = () => {
  const paragraph = README.split(/\n\s*\n/).find((p) => p.includes('`System/Fields`'));
  assert.ok(paragraph, 'README has a paragraph on the System/Fields registry');
  return paragraph.replace(/\s+/g, ' ');
};

test('the field types a Definition cannot edit are the relation and computed types', () => {
  assert.deepEqual([...UNDEFINABLE].sort(), ['formula', 'lookup', 'relation', 'rollup', 'view']);
});

test('README states which field shapes edit through Definition and which through the schema verbs', () => {
  const p = registryParagraph();
  assert.doesNotMatch(p, /a field's whole shape edits through its `Definition`/);
  for (const t of UNDEFINABLE) assert.match(p, new RegExp(`\\b${t}\\b`), `README names ${t} as outside Definition`);
  for (const v of VERBS) assert.ok(p.includes(`\`${v}\``), `README names ${v}`);
});

test('the System/Fields table description states the same boundary', () => {
  const description = fresh().getTable('Fields').description;
  for (const t of UNDEFINABLE) assert.match(description, new RegExp(`\\b${t}\\b`), `description names ${t}`);
  for (const v of VERBS) assert.ok(description.includes(v), `description names ${v}`);
});
