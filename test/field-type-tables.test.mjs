import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave, FIELD_TYPES, DEFINABLE_TYPES, TYPE_MIGRATIONS } from '../src/engine.js';

const NOT_DEFINABLE = ['relation', 'lookup', 'rollup', 'formula', 'view'];

const NO_MIGRATIONS = ['daterange', 'relation', 'field', 'attachments', 'avatar', 'lookup', 'rollup', 'view', 'document'];

const RICH = {
  text: { literal: true, default: 'hi', width: 200, description: 'A note' },
  number: { format: 'currency', currency: 'EUR', decimals: 2, separator: true, accounting: true, display: 'bar', scale: 10, color: 'accent', default: 3 },
  rating: { max: 10, icon: 'lucide:heart', color: 'accent', default: 7 },
  date: { time: true, clock: '24h', zone: 'fixed', zoneName: 'Europe/Berlin', format: 'iso', pad: true },
  daterange: { time: true, elapsed: true },
  checkbox: { default: true },
  toggle: { on: 'Yes', off: 'No', default: true },
  url: { default: 'https://a.b' },
  email: { default: 'a@b.co' },
  select: { options: ['A', { name: 'B', hue: 'green', icon: 'lucide:star' }], default: 'B' },
  multiselect: { options: ['A', { name: 'B', hue: 'red' }], default: ['A', 'B'] },
  workflow: { states: ['Open', { name: 'Done', category: 'done', default: true, hue: 'green' }] },
  relation: { subtable: { fields: ['Size'], sort: [{ field: 'Size', dir: 'desc' }] }, width: 140 },
  field: { depth: 2 },
  key: { kind: 'pair', parts: ['client', { name: 'secret', secret: true }], keystore: '1password' },
  attachments: { multiple: false, preview: 'cover', size: 'large', fit: 'fill' },
  avatar: { shape: 'square' },
  lookup: { relationField: 'Company', targetField: 'Size', width: 150 },
  rollup: { relationField: 'Company', targetField: 'Size', aggregate: 'avg', format: 'currency', currency: 'EUR', display: 'bar', decimals: 1 },
  formula: { expression: '1 + 1', format: 'currency', currency: 'EUR', display: 'sparkline', style: 'column' },
  view: { fields: ['Company'], description: 'small' },
  document: { kind: 'code' },
};

test('every field type is definable or named as a computed or relational exemption', () => {
  assert.deepEqual(FIELD_TYPES.filter((t) => !DEFINABLE_TYPES.includes(t) && !NOT_DEFINABLE.includes(t)), []);
  assert.deepEqual(DEFINABLE_TYPES.filter((t) => !FIELD_TYPES.includes(t) || NOT_DEFINABLE.includes(t)), []);
  assert.deepEqual(NOT_DEFINABLE.filter((t) => !FIELD_TYPES.includes(t)), []);
});

test('every field type has a migration list or is named as having none', () => {
  const keys = Object.keys(TYPE_MIGRATIONS);
  assert.deepEqual(FIELD_TYPES.filter((t) => !keys.includes(t) && !NO_MIGRATIONS.includes(t)), []);
  assert.deepEqual(NO_MIGRATIONS.filter((t) => keys.includes(t) || !FIELD_TYPES.includes(t)), []);
  for (const [from, tos] of Object.entries(TYPE_MIGRATIONS)) {
    assert.ok(FIELD_TYPES.includes(from), `${from} is a field type`);
    assert.deepEqual(tos.filter((t) => !FIELD_TYPES.includes(t)), [], `${from} migrates only to field types`);
  }
});

test('every field type has a rich config in this gate', () => {
  assert.deepEqual(FIELD_TYPES.filter((t) => !(t in RICH)), []);
  assert.deepEqual(Object.keys(RICH).filter((t) => !FIELD_TYPES.includes(t)), []);
});

function fixture(type) {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  const company = w.createTable({ space: 'Ops', name: 'Company' });
  w.addField(company.id, { name: 'Size', type: 'number' });
  const deal = w.createTable({ space: 'Ops', name: 'Deal' });
  const rel = w.addRelation(deal.id, { name: 'Company', targetDb: company.id, cardinality: 'many-to-one', inverseName: 'Deals' });
  const config = structuredClone(RICH[type]);
  if (type === 'relation') return { w, name: w.updateField(deal.id, rel.field.id, { config }).name };
  if (type === 'view') return { w, name: w.updateField(deal.id, w.viewField(deal, 'chip').id, { config }).name };
  return { w, name: w.addField(deal.id, { name: 'F', type, config }).name };
}

const ID_KEYS = new Set(['id', 'url', 'targetDbId', 'targetDbIds', 'inverseFieldId', 'viaTableId']);
const scrub = (v) => {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !ID_KEYS.has(k)).map(([k, x]) => [k, scrub(x)]));
  return v;
};
const fieldOf = (w, name) => w.describeSchema().find((s) => s.space === 'Ops').tables.find((t) => t.name === 'Deal').fields.find((f) => f.name === name);

for (const type of FIELD_TYPES) {
  test(`a ${type} field keeps its config through describeSchema then applySchema`, () => {
    const { w, name } = fixture(type);
    const before = scrub(fieldOf(w, name));
    assert.equal(before.type, type);
    const fresh = new Weave();
    fresh.applySchema(w.describeSchema().filter((s) => !s.system));
    assert.deepEqual(scrub(fieldOf(fresh, name)), before);
    assert.deepEqual(w.applySchema(w.describeSchema()), [], 'and the same document applies to its source as a no-op');
  });
}

test('a relation subtable naming a computed field of its target survives applySchema on created tables (Issue #1939)', () => {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  const company = w.createTable({ space: 'Ops', name: 'Company' });
  w.addField(company.id, { name: 'Size', type: 'number' });
  w.addField(company.id, { name: 'Score', type: 'formula', config: { expression: 'Size * 2' } });
  const deal = w.createTable({ space: 'Ops', name: 'Deal' });
  const rel = w.addRelation(deal.id, { name: 'Company', targetDb: company.id, cardinality: 'many-to-one', inverseName: 'Deals' });
  const subtable = { fields: ['Score', 'Size'], sort: [{ field: 'Score', dir: 'desc' }] };
  w.updateField(deal.id, rel.field.id, { config: { subtable } });
  const fresh = new Weave();
  fresh.applySchema(w.describeSchema().filter((s) => !s.system));
  assert.deepEqual(fieldOf(fresh, 'Company').subtable, subtable);
});

test('a subtable edited in the document lands on an existing relation, and a second apply is a no-op (Issue #1939)', () => {
  const { w } = fixture('text');
  const doc = w.describeSchema();
  const subtable = { fields: ['Size'], sort: [{ field: 'Size', dir: 'asc' }] };
  doc.find((s) => s.space === 'Ops').tables.find((t) => t.name === 'Deal').fields.find((f) => f.name === 'Company').subtable = subtable;
  assert.deepEqual(w.applySchema(doc).filter((p) => p.action !== 'reorder-fields'), [{ action: 'update-field', subject: 'Ops/Deal.Company' }]);
  assert.deepEqual(fieldOf(w, 'Company').subtable, subtable);
  assert.deepEqual(w.applySchema(w.describeSchema()), []);
});
