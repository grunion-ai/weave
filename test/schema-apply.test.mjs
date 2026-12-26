import test from 'node:test';
import assert from 'node:assert/strict';
import { fresh } from './lib/fixtures.mjs';
import { Weave, FIELD_TYPES } from '../src/engine.js';

test('a round-trip is a no-op', () => {
  const w = fresh();
  const plan = w.applySchema(w.describeSchema(), { dryRun: true });
  assert.deepEqual(plan, [], 'nothing to change');
});

test('additions in the document become real structure', () => {
  const w = fresh();
  const doc = w.describeSchema();
  const dev = doc.find((s) => s.space === 'Dev');
  dev.tables.find((t) => t.name === 'Task').fields.push({ name: 'Estimate', type: 'number' });
  dev.tables.push({ name: 'Project', description: 'What we ship', fields: [{ name: 'Budget', type: 'number' }] });
  doc.push({ space: 'Ops', description: 'Operations', tables: [] });

  const plan = w.applySchema(doc, { dryRun: true });
  const kinds = plan.map((p) => p.action).sort();
  assert.deepEqual(kinds, ['create-field', 'create-space', 'create-table']);

  const applied = w.applySchema(doc);
  assert.equal(applied.length, 3);
  assert.ok(w.getSpace('Ops'));
  assert.ok(w.getTable('Dev/Project'));
  assert.ok(Object.values(w.getTable('Task').fields).find((f) => f.name === 'Estimate'));
  assert.equal(w.getTable('Dev/Project').description, 'What we ship');
});

test('select options and workflow states update in place; descriptions too', () => {
  const w = fresh();
  w.addField('Task', { name: 'Kind', type: 'select', config: { options: [{ name: 'bug' }] } });
  const doc = w.describeSchema();
  const task = doc.find((s) => s.space === 'Dev').tables[0];
  task.fields.find((f) => f.name === 'Kind').options.push('feature');
  task.description = 'The work';

  w.applySchema(doc);
  const kind = Object.values(w.getTable('Task').fields).find((f) => f.name === 'Kind');
  assert.deepEqual(kind.config.options.map((o) => o.name), ['bug', 'feature']);
  assert.equal(w.getTable('Task').description, 'The work');
});

test('a formula field can be authored in the document', () => {
  const w = fresh();
  w.addField('Task', { name: 'Estimate', type: 'number' });
  const doc = w.describeSchema();
  doc.find((s) => s.space === 'Dev').tables[0].fields.push({ name: 'Double', type: 'formula', expression: 'Estimate * 2' });
  w.applySchema(doc);
  const t = w.createEntity('Task', { name: 'T', values: { Estimate: 4 } });
  assert.equal(w.readEntity(t.id).fields.Double, 8);
});

test('omissions are deletions — refused unless allowed, and audited when done', () => {
  const w = fresh();
  w.addField('Task', { name: 'Old', type: 'text' });
  const doc = w.describeSchema();
  const task = doc.find((s) => s.space === 'Dev').tables[0];
  task.fields = task.fields.filter((f) => f.name !== 'Old');

  assert.throws(() => w.applySchema(doc), /destructive|delete/i);
  const plan = w.applySchema(doc, { allowDestructive: true });
  assert.deepEqual(plan.map((p) => p.action), ['delete-field']);
  assert.equal(Object.values(w.getTable('Task').fields).find((f) => f.name === 'Old'), undefined);
});

function retyped(w, name, type) {
  const doc = w.describeSchema();
  doc.find((s) => s.space === 'Dev').tables[0].fields.find((f) => f.name === name).type = type;
  return doc;
}

test('a type change TYPE_MIGRATIONS allows plans migrate-field and needs allowDestructive (Issue #1633)', () => {
  const w = fresh();
  w.addField('Task', { name: 'Estimate', type: 'number' });
  const row = w.createEntity('Task', { name: 'one', values: { Estimate: 5 } });
  const doc = retyped(w, 'Estimate', 'text');

  assert.throws(() => w.applySchema(doc, { dryRun: true }), (err) => /allowDestructive/.test(err.message)
    && /weave_update_field/.test(err.message) && /weave field update/.test(err.message) && !/delete the field/.test(err.message));
  const plan = w.applySchema(doc, { dryRun: true, allowDestructive: true });
  assert.deepEqual(plan, [{ action: 'migrate-field', subject: 'Dev/Task.Estimate' }]);
  assert.equal(w.getField('Task', 'Estimate').type, 'number', 'the dry run wrote nothing');

  w.applySchema(doc, { allowDestructive: true });
  assert.equal(w.getField('Task', 'Estimate').type, 'text');
  assert.equal(w.readEntity(row.id).fields.Estimate, '5', 'values convert the way updateField converts them');
  assert.deepEqual(w.applySchema(w.describeSchema(), { dryRun: true }), [], 'the migrated schema round-trips');

  const [entry] = w.activityFeed({ kinds: ['field-config-updated'] }).items.filter((a) => a.detail?.changed?.includes('type'));
  assert.equal(entry.detail.lossy, true, 'recorded as lossy, the way updateField records it');
  w.rollbackFieldConfig(entry.id);
  assert.equal(w.getField('Task', 'Estimate').type, 'number');
  assert.equal(w.readEntity(row.id).fields.Estimate, 5, 'the rollback brings the values back');
});

test('a type change TYPE_MIGRATIONS refuses still throws and names what the field can become (Issue #1633)', () => {
  const w = fresh();
  w.addField('Task', { name: 'Done', type: 'checkbox' });
  assert.throws(() => w.applySchema(retyped(w, 'Done', 'number'), { allowDestructive: true }),
    (err) => /cannot change type/.test(err.message) && /toggle, text/.test(err.message) && /weave_update_field/.test(err.message));
  w.createTable({ space: 'Dev', name: 'Project' });
  w.addRelation('Task', { name: 'Project', targetDb: 'Project' });
  assert.throws(() => w.applySchema(retyped(w, 'Project', 'number'), { allowDestructive: true }), /cannot change type/);
});

test('the system registry is not the document business', () => {
  const w = fresh();
  const doc = w.describeSchema().filter((s) => !s.system);
  const plan = w.applySchema(doc, { dryRun: true });
  assert.deepEqual(plan, [], 'omitting system spaces deletes nothing');
});

test('a refused apply writes nothing (Issue #996)', () => {
  const w = fresh();
  const before = w.listSpaces().map((s) => s.name);
  assert.throws(() => w.applySchema([{ space: 'Design', tables: [] }]), /would delete space/);
  assert.deepEqual(w.listSpaces().map((s) => s.name), before, 'the refused document created no space');
});

test('a hub member retires a space rollup through applySchema (Issue #1630)', () => {
  const root = new Weave();
  root.updateWorkspace({ name: 'root' });
  const member = new Weave();
  member.updateWorkspace({ name: 'studio' });
  member.createSpace({ name: 'Agent' });
  const t = member.createTable({ space: 'Agent', name: 'Sessions' });
  member.addField(t.id, { name: 'Cost', type: 'number' });
  member.joinRegistry(root);
  const docWith = (edit) => {
    const system = root.describeSchema().find((sp) => sp.system === 'workspace');
    const spaces = system.tables.find((x) => x.system === 'spaces');
    spaces.fields = edit(spaces.fields);
    return [...member.describeSchema(), system];
  };
  const rollups = () => root.describeSchema().flatMap((sp) => sp.tables).find((x) => x.system === 'spaces').fields.filter((f) => f.type === 'rollup').map((f) => f.name);
  member.applySchema(docWith((fields) => [...fields, { name: 'Cost sum', type: 'rollup', viaTable: 'Agent/Sessions', targetField: 'Cost', aggregate: 'sum' }]));
  assert.ok(rollups().includes('Cost sum'), 'the rollup landed');
  member.applySchema(docWith((fields) => fields.filter((f) => f.name !== 'Cost sum')), { allowDestructive: true });
  assert.ok(!rollups().includes('Cost sum'), 'the rollup is gone');
});

function everyType() {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  const company = w.createTable({ space: 'Ops', name: 'Company' });
  w.addField(company.id, { name: 'Size', type: 'number' });
  const task = w.createTable({ space: 'Ops', name: 'Task' });
  const rel = w.addRelation(task.id, { name: 'Company', targetDb: company.id, cardinality: 'many-to-one', inverseName: 'Tasks' });
  w.updateField(task.id, rel.field.id, { config: { subtable: { fields: ['Size'] } } });
  w.updateField(task.id, w.viewField(task, 'chip').id, { config: { fields: ['Company'], description: 'small' } });
  const rich = {
    text: { literal: true }, number: { format: 'currency', currency: 'EUR', display: 'bar', scale: 10 }, rating: { max: 7 },
    date: { time: true, clock: '24h', zone: 'fixed', zoneName: 'Europe/Berlin', pad: true }, daterange: { time: true, elapsed: true },
    toggle: { on: 'Yes', off: 'No' }, select: { options: [{ name: 'A', hue: 'green', icon: 'lucide:star' }] }, multiselect: { options: ['A'] },
    workflow: { states: ['Open', { name: 'Done', category: 'done', default: true }] }, field: { depth: 2 },
    key: { kind: 'pair', parts: ['client', { name: 'secret', secret: true }] }, attachments: { multiple: false, preview: 'cover', displayInline: true },
    avatar: { shape: 'square' }, lookup: { relationField: 'Company', targetField: 'Size' },
    rollup: { relationField: 'Company', targetField: 'Size', aggregate: 'avg', display: 'ring' },
    formula: { expression: '1 + 1', display: 'sparkline', style: 'column' }, document: { kind: 'code', displayInline: true },
  };
  for (const type of FIELD_TYPES) {
    if (type === 'relation' || type === 'view') continue;
    w.addField(task.id, { name: `F ${type}`, type, config: rich[type] ?? {} });
  }
  const spacesT = Object.values(w.state.tables).find((x) => x.system === 'spaces');
  w.addField(spacesT.id, { name: 'Tasks · count', type: 'rollup', config: { via: 'Ops/Task', aggregate: 'count', where: [['F checkbox', '=', true]] } });
  return w;
}

test('every describeSchema output dry-runs with no error, for a workspace holding every field type and a Spaces rollup (Issue #1634)', () => {
  const w = everyType();
  const doc = w.describeSchema();
  const types = new Set(doc.flatMap((sp) => sp.tables.flatMap((t) => t.fields.map((f) => f.type))));
  assert.deepEqual(FIELD_TYPES.filter((t) => !types.has(t)), [], 'the fixture holds every field type');
  assert.deepEqual(w.applySchema(doc, { dryRun: true }), []);
  const blank = new Weave();
  blank.applySchema(doc.filter((s) => !s.system), { dryRun: true });
});

test('a field key the document format does not know fails the dry run and the real run, naming the key and the field (Issue #1634)', () => {
  const w = everyType();
  const doc = w.describeSchema();
  doc.find((s) => s.space === 'Ops').tables.find((t) => t.name === 'Task').fields.find((f) => f.name === 'F text').bogusKey = 1;
  assert.throws(() => w.applySchema(doc, { dryRun: true }), (err) => err.code === 'invalid' && /bogusKey/.test(err.message) && /Ops\/Task\.F text/.test(err.message));
  assert.throws(() => w.applySchema(doc), /bogusKey/);
  const spaces = doc.find((s) => s.system === 'workspace').tables.find((t) => t.system === 'spaces');
  delete doc.find((s) => s.space === 'Ops').tables.find((t) => t.name === 'Task').fields.find((f) => f.name === 'F text').bogusKey;
  spaces.fields.find((f) => f.name === 'Tasks · count').viaTabel = 'Ops/Task';
  assert.throws(() => w.applySchema(doc, { dryRun: true }), /viaTabel.*System\/Spaces\.Tasks · count/);
});
