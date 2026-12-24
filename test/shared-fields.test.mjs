import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { Store } from '../src/store.js';
import { startServer } from '../src/server.js';
import { tempDir } from './lib/temp.mjs';

const BASE = ['Phone', 'Desktop', 'Scheduled'];

function workspace(opts = {}, reports = BASE) {
  const w = new Weave(opts);
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'Session' });
  w.createTable({ space: 'Ops', name: 'Report' });
  w.addField('Ops/Session', { name: 'Launcher', type: 'select', config: { options: BASE } });
  w.addField('Ops/Report', { name: 'Launcher', type: 'select', config: { options: reports } });
  return w;
}
function shared(opts, reports, join = {}) {
  const w = workspace(opts, reports);
  w.shareField('Ops/Session', 'Launcher');
  w.shareField('Ops/Report', 'Launcher', { to: 'Launcher', ...join });
  return w;
}
const field = (w, table, name = 'Launcher') => w.getField(`Ops/${table}`, name);
const names = (w, table, name) => field(w, table, name).config.options.map((o) => o.name);
const shows = (w, e, name = 'Launcher') => w.readEntity(e.id).fields[name];
const history = (w) => w.activityFeed({ kinds: ['field-config-updated', 'undo'], limit: -1 }).items;
const bare = (state) => JSON.stringify({ tables: state.tables, meta: { ...state.meta, activitySeq: 0 }, shared: state.sharedFields });
const refused = (fn, code, re) => assert.throws(fn, (err) => err.code === code && re.test(err.message));

test('a workspace that never shares a field stores nothing new', () => {
  const path = join(tempDir('shared-off-'), 'w.db');
  const w = workspace({ path });
  w.createEntity('Ops/Session', { name: 's', Launcher: 'Phone' });
  w.updateField('Ops/Session', 'Launcher', { name: 'Started from', config: { options: ['Phone', 'Mac'] } });
  const saved = new Store(path).load();
  assert.equal('sharedFields' in saved, false);
  assert.equal(Object.values(saved.tables).some((t) => Object.values(t.fields).some((f) => 'shared' in f)), false);
  assert.deepEqual(w.sharedFields(), []);
  assert.equal(JSON.stringify(w.describeSchema()).includes('"shared"'), false);
});

test('two fields that match join by hand, and nothing about them changes', () => {
  const w = workspace();
  const s = w.createEntity('Ops/Session', { name: 's', Launcher: 'Desktop' });
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Phone' });
  const before = structuredClone([field(w, 'Session').config, field(w, 'Report').config]);
  const made = w.shareField('Ops/Session', 'Launcher');
  assert.equal(made.shared.name, 'Launcher');
  assert.deepEqual(made.shared.tables.map((t) => t.table), ['Ops/Session']);
  const joined = w.shareField('Ops/Report', 'Launcher', { to: 'Launcher' });
  assert.equal(joined.shared.id, made.shared.id);
  assert.deepEqual(joined.shared.tables.map((t) => t.table), ['Ops/Session', 'Ops/Report']);
  assert.deepEqual([field(w, 'Session').config, field(w, 'Report').config], before);
  assert.deepEqual([shows(w, s), shows(w, r)], ['Desktop', 'Phone']);
  assert.equal(w.sharedFields().length, 1);
});

test('naming an unshared field shares both in one step, and one undo parts them', () => {
  const w = workspace();
  const before = bare(w.state);
  const out = w.shareField('Ops/Report', 'Launcher', { to: 'Ops/Session.Launcher' });
  assert.equal(out.shared.tables.length, 2);
  w.rollbackFieldConfig(history(w)[0].id, { via: 'undo' });
  assert.equal(bare(w.state), before);
  assert.deepEqual(w.sharedFields(), []);
});

test('a rename reaches every table with its formulas, filters and automations', () => {
  const w = shared();
  w.addField('Ops/Report', { name: 'Said', type: 'formula', config: { expression: 'upper(Launcher)' } });
  w.updateTable('Ops/Report', { filters: { Launcher: ['Phone'] } });
  const rule = w.createAutomation('Ops/Report', { name: 'Ring', trigger: { type: 'entity-created', where: [['Launcher', '=', 'Phone']] }, actions: [{ type: 'add-comment', text: 'From {{Launcher}}' }] });
  w.updateField('Ops/Session', 'Launcher', { name: 'Started from' });
  assert.equal(field(w, 'Report', 'Started from').type, 'select');
  assert.match(field(w, 'Report', 'Said').config.expression, /Started from/);
  assert.deepEqual(w.tableView('Ops/Report').views[0].filters, { 'Started from': ['Phone'] });
  assert.match(JSON.stringify(w.describeAutomations('Ops/Report')), /Started from/);
  assert.ok(rule);
  assert.equal(w.sharedFields()[0].name, 'Started from');
});

test('a rename that clashes in one table changes nothing and names that table', () => {
  const w = shared();
  w.addField('Ops/Report', { name: 'Started from', type: 'text' });
  const before = bare(w.state);
  refused(() => w.updateField('Ops/Session', 'Launcher', { name: 'Started from' }), 'conflict', /Ops\/Report/);
  assert.equal(bare(w.state), before);
});

test('renaming, adding, recolouring and reordering options shows everywhere and no record loses its value', () => {
  const w = shared();
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  w.updateTable('Ops/Report', { filters: { Launcher: ['Desktop'] } });
  const [phone, desktop, scheduled] = structuredClone(field(w, 'Session').config.options);
  w.updateField('Ops/Session', 'Launcher', { config: { options: [scheduled, { ...desktop, name: 'Mac', hue: 'green', color: '' }, phone, 'Helper'] } });
  assert.deepEqual(names(w, 'Report'), ['Scheduled', 'Mac', 'Phone', 'Helper']);
  assert.deepEqual(field(w, 'Report').config.options, field(w, 'Session').config.options);
  assert.equal(shows(w, r), 'Mac');
  assert.equal(field(w, 'Report').config.options[1].hue, 'green');
  assert.deepEqual(w.tableView('Ops/Report').views[0].filters, { Launcher: ['Mac'] });
});

test('an option sent by name keeps its id after a rename', () => {
  const w = shared();
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  const options = structuredClone(field(w, 'Session').config.options);
  options[1].name = 'Mac';
  w.updateField('Ops/Session', 'Launcher', { config: { options } });
  w.updateField('Ops/Report', 'Launcher', { config: { options: ['Mac', 'Phone', 'Scheduled'] } });
  assert.equal(shows(w, r), 'Mac');
});

test('removing an option in use says who uses it, then moves those records to the replacement', () => {
  const w = shared();
  const s = w.createEntity('Ops/Session', { name: 's', Launcher: 'Desktop' });
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  const binned = w.createEntity('Ops/Report', { name: 'gone', Launcher: 'Desktop' });
  w.deleteEntity(binned.id);
  w.updateField('Ops/Report', 'Launcher', { config: { default: 'Desktop' } });
  const before = bare(w.state);
  const drop = { options: ['Phone', 'Scheduled'] };
  const plan = w.updateSharedField('Launcher', drop, { dryRun: true });
  assert.deepEqual(plan.removed, [{ name: 'Desktop', used: [{ table: 'Ops/Session', records: 1 }, { table: 'Ops/Report', records: 2 }], replacement: null }]);
  refused(() => w.updateSharedField('Launcher', drop), 'conflict', /Desktop.*1 record in Ops\/Session.*2 records in Ops\/Report/s);
  assert.equal(bare(w.state), before);
  refused(() => w.updateSharedField('Launcher', { ...drop, replace: { Desktop: 'Mac' } }), 'invalid', /Mac/);
  w.updateField('Ops/Session', 'Launcher', { config: drop, replace: { Desktop: 'Phone' } });
  assert.deepEqual([shows(w, s), shows(w, r)], ['Phone', 'Phone']);
  assert.equal(field(w, 'Report').config.default, 'phone');
  w.restoreEntity(binned.id);
  assert.equal(shows(w, binned), 'Phone');
});

test('one undo puts a shared edit back in every table, records included', () => {
  const w = shared();
  const s = w.createEntity('Ops/Session', { name: 's', Launcher: 'Desktop' });
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  const kept = w.createEntity('Ops/Report', { name: 'kept', Launcher: 'Phone' });
  const before = bare(w.state);
  w.updateSharedField('Launcher', { name: 'Started from', options: ['Phone', 'Scheduled'], replace: { Desktop: 'Phone' } });
  const rows = history(w).filter((a) => a.detail.changed.includes('name'));
  assert.deepEqual(rows.map((a) => a.detail.table).sort(), ['Ops/Report', 'Ops/Session']);
  assert.ok(w.getActivity(rows[1].id).rollback.ok);
  w.rollbackFieldConfig(rows[1].id, { via: 'undo' });
  assert.equal(bare(w.state), before);
  assert.deepEqual([s, r, kept].map((e) => shows(w, e)), ['Desktop', 'Desktop', 'Phone']);
  const redo = history(w).find((a) => a.kind === 'undo');
  w.rollbackFieldConfig(redo.id);
  assert.deepEqual(names(w, 'Report', 'Started from'), ['Phone', 'Scheduled']);
  assert.equal(shows(w, r, 'Started from'), 'Phone');
});

test('undo is refused once any table moved on, and once a record uses what it would take away', () => {
  const w = shared();
  w.updateSharedField('Launcher', { options: [...BASE, 'Helper'] });
  const [row] = history(w);
  const e = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Helper' });
  refused(() => w.rollbackFieldConfig(row.id), 'conflict', /Helper/);
  w.updateEntity(e.id, { Launcher: 'Phone' });
  w.updateField('Ops/Report', 'Launcher', { config: { description: 'How it started' } });
  refused(() => w.rollbackFieldConfig(row.id), 'conflict', /changed/);
});

test('default, required, width and an own label stay with one table', () => {
  const w = shared();
  w.updateField('Ops/Report', 'Launcher', { config: { default: 'Phone', required: true, width: 220 } });
  assert.equal(field(w, 'Session').config.default, undefined);
  assert.equal(field(w, 'Session').config.required, undefined);
  assert.equal(field(w, 'Session').config.width, undefined);
  w.updateField('Ops/Report', 'Launcher', { label: 'Opened from' });
  assert.equal(field(w, 'Session').name, 'Launcher');
  w.updateField('Ops/Session', 'Launcher', { name: 'Started from' });
  assert.equal(field(w, 'Report', 'Opened from').shared.label, true);
  w.updateField('Ops/Report', 'Opened from', { name: 'Launched from' });
  assert.equal(field(w, 'Session', 'Started from').name, 'Started from');
  w.updateField('Ops/Report', 'Launched from', { label: null });
  assert.equal(field(w, 'Report', 'Started from').shared.label, undefined);
  w.updateField('Ops/Report', 'Started from', { label: 'Started from' });
  w.updateSharedField('Started from', { name: 'Source' });
  assert.equal(field(w, 'Report', 'Started from').shared.label, true, 'a label that repeats the shared name holds it');
});

test('a field with another name joins under its own label', () => {
  const w = workspace();
  w.updateField('Ops/Report', 'Launcher', { name: 'Opened from' });
  w.shareField('Ops/Session', 'Launcher');
  w.shareField('Ops/Report', 'Opened from', { to: 'Launcher' });
  assert.equal(field(w, 'Report', 'Opened from').shared.label, true);
});

test('lists that drifted need the combined list confirmed', () => {
  const w = workspace({}, ['desktop', 'Phone', 'Pager']);
  const mac = field(w, 'Session').config.options;
  mac[2].name = 'Timer';
  w.updateField('Ops/Session', 'Launcher', { config: { options: mac } });
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Pager' });
  w.updateField('Ops/Report', 'Launcher', { config: { default: 'Pager' } });
  w.shareField('Ops/Session', 'Launcher');
  const before = bare(w.state);
  const plan = w.shareField('Ops/Report', 'Launcher', { to: 'Launcher', dryRun: true });
  assert.deepEqual(plan.missing, [{ name: 'Pager', records: 1 }]);
  assert.deepEqual(plan.gains, ['Timer']);
  refused(() => w.shareField('Ops/Report', 'Launcher', { to: 'Launcher' }), 'conflict', /Pager/);
  assert.equal(bare(w.state), before);
  w.shareField('Ops/Report', 'Launcher', { to: 'Launcher', add: true });
  assert.deepEqual(names(w, 'Session'), ['Phone', 'Desktop', 'Timer', 'Pager']);
  assert.equal(shows(w, r), 'Pager');
  assert.equal(field(w, 'Report').config.default, 'pager');
  w.rollbackFieldConfig(history(w)[0].id);
  assert.equal(bare(w.state), before);
});

test('a join maps one option onto another and moves the records', () => {
  const w = workspace({}, ['Phone', 'Laptop']);
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Laptop' });
  w.updateTable('Ops/Report', { filters: { Launcher: ['Laptop'] } });
  w.shareField('Ops/Session', 'Launcher');
  w.shareField('Ops/Report', 'Launcher', { to: 'Launcher', map: { Laptop: 'Desktop' } });
  assert.equal(shows(w, r), 'Desktop');
  assert.deepEqual(w.tableView('Ops/Report').views[0].filters, { Launcher: ['Desktop'] });
  w.rollbackFieldConfig(history(w)[0].id);
  assert.equal(shows(w, r), 'Laptop');
});

test('an option id that means something else in each list never mixes values', () => {
  const w = workspace({}, [{ id: 'phone', name: 'Desktop' }, { id: 'desktop', name: 'Phone' }, { id: 'scheduled', name: 'Pager' }]);
  const rows = ['Desktop', 'Phone', 'Pager'].map((v) => w.createEntity('Ops/Report', { name: v, Launcher: v }));
  w.shareField('Ops/Session', 'Launcher');
  w.shareField('Ops/Report', 'Launcher', { to: 'Launcher', add: true });
  assert.deepEqual(rows.map((e) => shows(w, e)), ['Desktop', 'Phone', 'Pager']);
  assert.equal(new Set(field(w, 'Report').config.options.map((o) => o.id)).size, 4);
});

test('multi-select values follow a replacement without doubling', () => {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  for (const t of ['Session', 'Report']) {
    w.createTable({ space: 'Ops', name: t });
    w.addField(`Ops/${t}`, { name: 'Launcher', type: 'multiselect', config: { options: BASE } });
  }
  w.shareField('Ops/Report', 'Launcher', { to: 'Ops/Session.Launcher' });
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: ['Desktop', 'Phone'] });
  w.updateSharedField('Launcher', { options: ['Phone', 'Scheduled'], replace: { Desktop: 'Phone' } });
  assert.deepEqual(shows(w, r), ['Phone']);
});

test('types: only choice fields share, the types must match, and a shared one keeps its type', () => {
  const w = workspace();
  w.addField('Ops/Report', { name: 'Many', type: 'multiselect', config: { options: BASE } });
  w.addField('Ops/Report', { name: 'Note', type: 'text' });
  w.addField('Ops/Report', { name: 'Stage', type: 'workflow' });
  refused(() => w.shareField('Ops/Report', 'Note'), 'invalid', /select/);
  refused(() => w.shareField('Ops/Report', 'Stage'), 'invalid', /select/);
  w.shareField('Ops/Session', 'Launcher');
  refused(() => w.shareField('Ops/Report', 'Many', { to: 'Launcher' }), 'invalid', /multiselect/);
  refused(() => w.updateField('Ops/Session', 'Launcher', { type: 'text' }), 'invalid', /[Ss]top sharing/);
  refused(() => w.shareField('Ops/Session', 'Launcher'), 'conflict', /already/);
});

test('a new column takes the shared field', () => {
  const w = workspace();
  w.shareField('Ops/Session', 'Launcher');
  w.createTable({ space: 'Ops', name: 'Job' });
  const f = w.addField('Ops/Job', { name: 'Launcher', config: { shared: 'Launcher', default: 'Phone' } });
  assert.equal(f.type, 'select');
  assert.equal(f.config.default, 'phone');
  assert.equal(w.sharedFields()[0].tables.length, 2);
  w.addField('Ops/Job', { name: 'Backup launcher', type: 'select', config: { shared: 'Ops/Report.Launcher' } });
  assert.equal(w.sharedFields().length, 2);
  refused(() => w.addField('Ops/Job', { name: 'X', type: 'text', config: { shared: w.sharedFields()[0].id } }), 'invalid', /select/);
  refused(() => w.addField('Ops/Job', { name: 'Y', config: { shared: 'Nothing' } }), 'not-found', /Nothing/);
});

test('removing the field from one table leaves the others, and it comes back up to date', () => {
  const w = shared();
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  w.updateTable('Ops/Report', { sort: [{ field: 'Launcher', dir: 'asc' }] });
  w.deleteField('Ops/Report', 'Launcher');
  assert.deepEqual(names(w, 'Session'), BASE);
  assert.equal(w.sharedFields()[0].tables.length, 1);
  refused(() => w.updateSharedField('Launcher', { options: ['Phone', 'Scheduled'] }), 'conflict', /Ops\/Report/);
  w.updateSharedField('Launcher', { name: 'Started from', options: ['Phone', 'Timer', 'Scheduled'], replace: { Desktop: 'Phone' } });
  w.restoreField('Ops/Report', 'Launcher');
  assert.deepEqual(names(w, 'Report', 'Started from'), ['Phone', 'Timer', 'Scheduled']);
  assert.equal(shows(w, r, 'Started from'), 'Phone');
  assert.deepEqual(w.tableView('Ops/Report').views[0].sort, [{ field: 'Started from', dir: 'asc' }]);
});

test('delete everywhere is its own action, and one restore brings every column back', () => {
  const w = shared();
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  w.addField('Ops/Report', { name: 'Said', type: 'formula', config: { expression: 'upper(Launcher)' } });
  refused(() => w.deleteSharedField('Launcher'), 'invalid', /Said/);
  assert.ok(w.findField(w.getTable('Ops/Session'), 'Launcher'));
  w.deleteField('Ops/Report', 'Said');
  const gone = w.deleteSharedField('Launcher');
  assert.deepEqual(gone.tables, ['Ops/Session', 'Ops/Report']);
  assert.equal(w.findField(w.getTable('Ops/Session'), 'Launcher'), undefined);
  w.restoreField('Ops/Session', 'Launcher');
  assert.equal(shows(w, r), 'Desktop');
  assert.equal(w.sharedFields()[0].tables.length, 2);
});

test('stop sharing keeps the values and stops following, and undo joins it again', () => {
  const w = shared();
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  w.unshareField('Ops/Report', 'Launcher');
  assert.equal(field(w, 'Report').shared, undefined);
  assert.equal(shows(w, r), 'Desktop');
  const [parted] = history(w);
  w.rollbackFieldConfig(parted.id);
  assert.ok(field(w, 'Report').shared);
  w.unshareField('Ops/Report', 'Launcher');
  w.updateSharedField('Launcher', { options: ['Phone'] });
  assert.deepEqual(names(w, 'Report'), BASE);
  w.unshareField('Ops/Session', 'Launcher');
  assert.equal('sharedFields' in w.state, false);
});

test('a purge of the last column drops the definition', () => {
  const w = workspace();
  w.shareField('Ops/Session', 'Launcher');
  w.deleteField('Ops/Session', 'Launcher');
  assert.equal(w.sharedFields().length, 1);
  w.deleteField('Ops/Session', 'Launcher', { hard: true });
  assert.equal('sharedFields' in w.state, false);
  w.shareField('Ops/Report', 'Launcher');
  w.deleteTable('Ops/Report', { hard: true });
  assert.equal('sharedFields' in w.state, false);
});

test('a table in the trash follows a shared edit', () => {
  const w = shared();
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  w.deleteTable('Ops/Report');
  w.updateSharedField('Launcher', { options: ['Phone', 'Scheduled'], replace: { Desktop: 'Phone' } });
  w.restoreTable('Ops/Report');
  assert.deepEqual(names(w, 'Report'), ['Phone', 'Scheduled']);
  assert.equal(shows(w, r), 'Phone');
});

test('a copied table keeps the field shared, a template copy does not', () => {
  const w = shared();
  const copy = w.duplicateTable('Ops/Report');
  assert.equal(w.sharedFields()[0].tables.length, 3);
  w.updateSharedField('Launcher', { options: [...BASE, 'Helper'] });
  assert.equal(w.getField(copy.id, 'Launcher').config.options.length, 4);
  const other = new Weave();
  w.useTemplate('Ops', other);
  assert.equal('sharedFields' in other.state, false);
  assert.equal(other.getField('Ops/Session', 'Launcher').shared, undefined);
  assert.equal(other.getField('Ops/Session', 'Launcher').config.options.length, 4);
  w.useTemplate('Ops', w, { name: 'Ops two' });
  assert.equal(w.getField('Ops two/Session', 'Launcher').shared, undefined);
});

test('a schema document round-trips and carries the sharing to an empty workspace', () => {
  const w = shared();
  w.updateField('Ops/Report', 'Launcher', { label: 'Opened from' });
  const doc = w.describeSchema();
  assert.deepEqual(w.applySchema(doc, { dryRun: true }), []);
  const other = new Weave();
  other.applySchema(structuredClone(doc.filter((s) => !s.system)), { partial: true });
  const [def] = other.sharedFields();
  assert.deepEqual(def.tables.map((t) => [t.table, t.field, !!t.label]), [['Ops/Session', 'Launcher', false], ['Ops/Report', 'Opened from', true]]);
  const cut = doc.filter((s) => !s.system);
  cut[0].tables[1].fields.find((f) => f.name === 'Opened from').shared = null;
  w.applySchema(cut, { partial: true });
  assert.equal(field(w, 'Report', 'Opened from').shared, undefined);
});

test('a schema document that edits one table edits them all', () => {
  const w = shared();
  const doc = w.describeSchema().filter((s) => !s.system);
  const f = doc[0].tables[0].fields.find((x) => x.name === 'Launcher');
  f.options.push('Helper');
  w.applySchema(doc, { partial: true });
  assert.deepEqual(names(w, 'Report'), [...BASE, 'Helper']);
});

test('export, import and a reopened file keep the sharing', () => {
  const path = join(tempDir('shared-on-'), 'w.db');
  const w = shared({ path });
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  const reopened = new Weave({ path });
  assert.equal(bare(reopened.state), bare(w.state));
  const other = new Weave();
  other.importJSON(w.exportJSON(), { remote: true });
  other.updateSharedField('Launcher', { options: ['Phone'], replace: { Desktop: 'Phone' } });
  assert.equal(shows(other, r), 'Phone');
  assert.equal(shows(w, r), 'Desktop');
});

test('a file or a dump with a broken link opens, and loses only the link', () => {
  const w = shared();
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  const dump = w.exportJSON();
  const id = Object.keys(dump.sharedFields)[0];
  const lost = structuredClone(dump);
  delete lost.sharedFields;
  const a = new Weave();
  a.importJSON(lost, { remote: true });
  assert.equal(field(a, 'Report').shared, undefined);
  assert.equal(shows(a, r), 'Desktop');
  const odd = structuredClone(dump);
  odd.sharedFields[id].options = 'no';
  const b = new Weave();
  b.importJSON(odd, { remote: true });
  assert.equal('sharedFields' in b.state, false);
  const c = new Weave();
  c.importJSON({ ...structuredClone(dump), sharedFields: 'no' }, { remote: true });
  assert.equal('sharedFields' in c.state, false);
  assert.equal(shows(c, r), 'Desktop');
  const proto = JSON.parse(JSON.stringify(dump).replaceAll(id, '__proto__'));
  assert.throws(() => new Weave().importJSON(proto, { remote: true }), /reserved|__proto__/);
});

test('an edit made by an older weave to one table is folded in, never dropped', () => {
  const path = join(tempDir('shared-old-'), 'w.db');
  const w = shared({ path });
  const f = field(w, 'Report');
  f.config.options.push({ id: 'pager', name: 'Pager', hue: 'slate', icon: '', color: '' });
  f.name = 'Opened from';
  w.save();
  const again = new Weave({ path });
  assert.deepEqual(names(again, 'Session'), [...BASE, 'Pager']);
  assert.equal(field(again, 'Report', 'Opened from').shared.label, true);
});

test('design rights: a shared edit needs them in every space, a local one only here', () => {
  const w = workspace();
  w.createSpace({ name: 'Vault' });
  w.createTable({ space: 'Vault', name: 'Deal' });
  w.addField('Vault/Deal', { name: 'Launcher', type: 'select', config: { options: BASE } });
  w.shareField('Ops/Session', 'Launcher');
  w.shareField('Ops/Report', 'Launcher', { to: 'Launcher' });
  w.shareField('Vault/Deal', 'Launcher', { to: 'Launcher' });
  const mia = w.createAccount({ name: 'mia', role: 'editor' }).account;
  w.setSpaceMember('Ops', 'mia', { role: 'architect' });
  const as = (fn) => w.asAccount(mia, fn);
  refused(() => as(() => w.updateField('Ops/Session', 'Launcher', { name: 'Started from' })), 'forbidden', /Vault/);
  w.updateSpace('Vault', { access: 'private' });
  refused(() => as(() => w.updateField('Ops/Session', 'Launcher', { name: 'Started from' })), 'forbidden', /cannot open/);
  assert.throws(() => as(() => w.updateField('Ops/Session', 'Launcher', { name: 'Started from' })), (err) => !/Vault|Deal/.test(err.message + JSON.stringify(err.detail ?? {})));
  const seen = as(() => JSON.stringify([w.describeSchema(), w.sharedFields(), w.ontology({ concept: 'Ops/Session' })]));
  assert.equal(/Vault|Deal/.test(seen), false);
  assert.match(seen, /Private/);
  as(() => w.updateField('Ops/Session', 'Launcher', { config: { default: 'Phone', options: structuredClone(field(w, 'Session').config.options) } }));
  assert.equal(field(w, 'Session').config.default, 'phone');
  w.updateSharedField('Launcher', { options: [...BASE, 'Helper'] });
  const mine = history(w).find((a) => a.detail.table === 'Ops/Session' && a.detail.changed.includes('options'));
  assert.equal(as(() => w.getActivity(mine.id)).rollback.ok, false);
  refused(() => as(() => w.rollbackFieldConfig(mine.id)), 'forbidden', /cannot open/);
  as(() => w.unshareField('Ops/Session', 'Launcher'));
  assert.equal(field(w, 'Session').shared, undefined);
  assert.equal(w.sharedFields()[0].tables.length, 2);
});

test('a shared field that lives only in a private space is not there for anyone else', () => {
  const w = workspace();
  w.createSpace({ name: 'Vault' });
  w.createTable({ space: 'Vault', name: 'Deal' });
  w.addField('Vault/Deal', { name: 'Codename', type: 'select', config: { options: ['Heron'] } });
  const { shared: def } = w.shareField('Vault/Deal', 'Codename');
  w.updateSpace('Vault', { access: 'private' });
  const mia = w.createAccount({ name: 'mia', role: 'editor' }).account;
  w.setSpaceMember('Ops', 'mia', { role: 'architect' });
  const as = (fn) => w.asAccount(mia, fn);
  assert.deepEqual(as(() => w.sharedFields()), []);
  for (const to of [def.id, 'Codename', 'Vault/Deal.Codename']) {
    refused(() => as(() => w.shareField('Ops/Session', 'Launcher', { to })), 'not-found', /not found/);
    refused(() => as(() => w.addField('Ops/Session', { name: 'C', config: { shared: to } })), 'not-found', /not found/);
  }
  refused(() => as(() => w.updateSharedField(def.id, { name: 'X' })), 'not-found', /not found/);
  refused(() => as(() => w.deleteSharedField(def.id)), 'not-found', /not found/);
});

test('the registry row of a shared field writes through to every table', () => {
  const w = shared();
  const row = w.listEntities(w.getTable('System/Fields').id).find((e) => e.sysId === field(w, 'Report').id);
  w.updateEntity(row.id, { Name: 'Started from' });
  assert.equal(field(w, 'Session', 'Started from').type, 'select');
  const other = w.listEntities(w.getTable('System/Fields').id).find((e) => e.sysId === field(w, 'Session', 'Started from').id);
  assert.equal(w.entityName(other), 'Started from');
});

test('two shared fields may carry one name, and then the id picks one', () => {
  const w = workspace();
  const one = w.shareField('Ops/Session', 'Launcher').shared;
  const two = w.shareField('Ops/Report', 'Launcher').shared;
  assert.notEqual(one.id, two.id);
  refused(() => w.updateSharedField('Launcher', { name: 'X' }), 'invalid', /2 shared fields/);
  w.updateSharedField(two.id, { name: 'X' });
  assert.equal(field(w, 'Session').name, 'Launcher');
});

test('undoing a replacement puts back the saved filters and automations that named the option', () => {
  const w = shared();
  w.updateTable('Ops/Report', { filters: { Launcher: ['Desktop', 'Phone'] } });
  w.createAutomation('Ops/Report', { name: 'Ring', trigger: { type: 'entity-created', where: [['Launcher', '=', 'Desktop']] }, actions: [{ type: 'add-comment', text: 'From {{Launcher}}' }] });
  const rule = () => JSON.stringify(w.describeAutomations('Ops/Report').map((a) => [a.when ?? a.When, a.trigger]));
  const was = rule();
  w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  w.updateSharedField('Launcher', { name: 'Started from', options: ['Phone', 'Scheduled'], replace: { Desktop: 'Phone' } });
  assert.deepEqual(w.tableView('Ops/Report').views[0].filters, { 'Started from': ['Phone'] });
  assert.match(rule(), /Phone/);
  assert.match(rule(), /Started from/);
  w.rollbackFieldConfig(history(w).find((a) => a.detail.changed.includes('options')).id);
  assert.deepEqual(w.tableView('Ops/Report').views[0].filters, { Launcher: ['Desktop', 'Phone'] });
  assert.equal(rule(), was);
});

test('a shared edit that fails halfway leaves every table and the file as they were', () => {
  const path = join(tempDir('shared-half-'), 'w.db');
  const w = shared({ path });
  const before = bare(w.state);
  const audit = w.store.audit.bind(w.store);
  let calls = 0;
  w.store.audit = (entry) => { if (++calls === 2) throw new Error('disk gone'); return audit(entry); };
  assert.throws(() => w.updateSharedField('Launcher', { name: 'Started from' }), /disk gone/);
  w.store.audit = audit;
  assert.equal(bare(w.state), before);
  assert.equal(bare(new Weave({ path }).state), before);
  assert.equal(history(w).filter((a) => a.detail.changed.includes('name')).length, 0);
});

test('lookups, rollups and other tables that read a shared column keep reading it', () => {
  const w = shared();
  w.addRelation('Ops/Report', { name: 'Session', targetDb: 'Ops/Session', inverseName: 'Reports' });
  w.addField('Ops/Report', { name: 'From', type: 'lookup', config: { relationField: 'Session', targetField: 'Launcher' } });
  w.createEntity('Ops/Session', { name: 's', Launcher: 'Desktop' });
  const r = w.createEntity('Ops/Report', { name: 'r', Session: 's' });
  w.updateSharedField('Launcher', { name: 'Started from', options: ['Phone', 'Scheduled'], replace: { Desktop: 'Phone' } });
  assert.deepEqual([].concat(w.readEntity(r.id).fields.From), ['Phone']);
  assert.equal(w.query('Ops/Report', { where: [['Session.Started from', '=', 'Phone']] }).total, 1);
});

test('a record undo after a replacement never writes an option that is gone', () => {
  const w = shared();
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  w.updateEntity(r.id, { Launcher: 'Phone' });
  w.updateSharedField('Launcher', { options: ['Phone', 'Scheduled'], replace: { Desktop: 'Scheduled' } });
  w.undo();
  const shown = shows(w, r);
  assert.equal(shown, 'Scheduled');
  w.updateEntity(r.id, { Launcher: 'Phone' });
  w.updateSharedField('Launcher', { options: ['Phone'] });
  assert.equal(w.undo().undone[0].skipped, 'changed since');
  assert.equal(shows(w, r), 'Phone');
});

test('a record undo from before a join that moved option ids leaves the value alone', () => {
  const w = workspace({}, [{ id: 'phone', name: 'Desktop' }, { id: 'desktop', name: 'Phone' }, { id: 'mid', name: 'Scheduled' }]);
  const r = w.createEntity('Ops/Report', { name: 'r', Launcher: 'Desktop' });
  w.updateEntity(r.id, { Launcher: null });
  w.shareField('Ops/Session', 'Launcher');
  w.shareField('Ops/Report', 'Launcher', { to: 'Launcher' });
  assert.equal(w.undo().undone[0].skipped, 'changed since');
  assert.equal(shows(w, r), null);
});

test('two processes on one file see each other\'s sharing', () => {
  const path = join(tempDir('shared-two-'), 'w.db');
  const a = shared({ path });
  const b = new Weave({ path });
  a.updateSharedField('Launcher', { options: [...BASE, 'Helper'] });
  b.maybeRefresh();
  assert.deepEqual(names(b, 'Report'), [...BASE, 'Helper']);
  b.unshareField('Ops/Report', 'Launcher');
  a.maybeRefresh();
  assert.equal(a.sharedFields()[0].tables.length, 1);
});

test('a share link shows the table it opens and none of the tables it shares a field with', async () => {
  const w = workspace();
  w.shareField('Ops/Report', 'Launcher', { to: 'Ops/Session.Launcher' });
  w.createEntity('Ops/Report', { name: 'r', Launcher: 'Phone' });
  w.createAccount({ name: 'boss', role: 'architect' });
  const share = w.mintShare({ scope: { kind: 'table', id: w.getTable('Ops/Report').id }, mode: 'read' });
  w.setRequireAuth(true);
  const { server, port } = await startServer(w, { port: 0 });
  try {
    assert.match(JSON.stringify(w.describeSchema()), /"shared"/);
    for (const path of ['/api/schema', `/api/tables/${w.getTable('Ops/Report').id}`, '/api/shared-fields', '/api/ontology?concept=Ops/Report', '']) {
      const seen = await fetch(`http://127.0.0.1:${port}/s/${share.token}${path}`);
      assert.doesNotMatch(await seen.text(), /Session/, `${path || 'the page'} (${seen.status})`);
    }
  } finally { await new Promise((done) => { server.close(done); server.closeAllConnections(); }); }
});
