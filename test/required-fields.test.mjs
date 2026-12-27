import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { VOCABULARY, FIELD_TYPE_VOCABULARY } from '../src/vocabulary.js';
import { handleMcpMessage, TOOLS } from '../src/mcp.js';
import { unwrapData, withServer } from './lib/fixtures.mjs';

let rpcId = 0;
function raw(w, name, args) {
  const res = handleMcpMessage(w, { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } });
  return { isError: !!res.result.isError, text: unwrapData(res.result.content[0].text).replace(/<\/?weave_data>/g, '') };
}
function call(w, name, args) {
  const { isError, text } = raw(w, name, args);
  assert.ok(!isError, `${name}: ${text}`);
  return text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text;
}

function fresh() {
  const w = new Weave();
  w.createSpace({ name: 'Backlog' });
  const tasks = w.createTable({ space: 'Backlog', name: 'Task' });
  w.addField(tasks, { name: 'Owner', type: 'text' });
  w.addField(tasks, { name: 'Stage', type: 'select', config: { options: ['Open', 'Done'] } });
  w.addField(tasks, { name: 'Done', type: 'checkbox' });
  const projects = w.createTable({ space: 'Backlog', name: 'Project' });
  w.createEntity(projects, { name: 'Launch' });
  w.addRelation(tasks, { name: 'Project', targetDb: projects.id });
  return { w, tasks, projects };
}
const fieldOf = (w, name, table = 'Task') => w.describeSchema().find((sp) => !sp.system).tables.find((t) => t.name === table).fields.find((f) => f.name === name);
const count = (w, db) => w.listEntities(db.id).length;

test('a field is marked required on create and on update, the schema says so, and false or null clears it', () => {
  const { w, tasks } = fresh();
  assert.equal(fieldOf(w, 'Owner').required, undefined, 'nothing is required until someone says so');
  w.updateField(tasks, 'Owner', { config: { required: true } });
  assert.equal(fieldOf(w, 'Owner').required, true);
  w.updateField(tasks, 'Owner', { config: { width: 140 } });
  assert.equal(fieldOf(w, 'Owner').required, true, 'another config edit keeps it');
  w.updateField(tasks, 'Owner', { config: { required: false } });
  assert.equal(fieldOf(w, 'Owner').required, undefined, 'false clears it');
  w.updateField(tasks, 'Owner', { config: { required: true } });
  w.updateField(tasks, 'Owner', { config: { required: null } });
  assert.equal(fieldOf(w, 'Owner').required, undefined, 'null clears it');
  w.addField(tasks, { name: 'Due', type: 'date', config: { required: true } });
  assert.equal(fieldOf(w, 'Due').required, true, 'a new field can be born required');
  assert.throws(() => w.updateField(tasks, 'Owner', { config: { required: 'yes' } }), /required takes true or false/);
});

test('a document field can be required, the Description included', () => {
  const { w, tasks } = fresh();
  w.updateField(tasks, 'Description', { config: { required: true } });
  assert.equal(fieldOf(w, 'Description').required, true);
  assert.throws(() => w.createEntity(tasks, { name: 'Ship it' }), (err) => err.code === 'invalid' && /'Description' is required on Backlog\/Task/.test(err.message));
  assert.equal(count(w, tasks), 0, 'the refused record is not left behind');
  const viaDoc = w.createEntity(tasks, { name: 'Ship it', doc: 'Cut the release.' });
  const viaDocs = w.createEntity(tasks, { name: 'Ship it twice', docs: { Description: 'Cut it again.' } });
  const viaValues = w.createEntity(tasks, { name: 'Ship it thrice', values: { Description: 'And again.' } });
  assert.equal(w.getDoc(viaDoc.id), 'Cut the release.');
  assert.equal(w.getDoc(viaDocs.id), 'Cut it again.');
  assert.equal(w.getDoc(viaValues.id), 'And again.');
  assert.throws(() => w.createEntity(tasks, { name: 'Blank', doc: '   \n ' }), /'Description' is required/, 'whitespace is not a description');
  assert.equal(viaDoc.publicId + 2, viaValues.publicId, 'a refusal burns no record number');
});

test('a create names every missing required field at once, and a default fills one', () => {
  const { w, tasks } = fresh();
  for (const name of ['Owner', 'Stage', 'Project', 'Description']) w.updateField(tasks, name, { config: { required: true } });
  assert.throws(() => w.createEntity(tasks, { name: 'Bare' }), /'Description', 'Owner', 'Stage' and 'Project' are required on Backlog\/Task: send a value for each/);
  assert.throws(() => w.createEntity(tasks, { name: 'Half', values: { Owner: 'Kara', Stage: '', Project: [] }, doc: 'Why.' }), /'Stage' and 'Project' are required/);
  w.updateField(tasks, 'Stage', { config: { default: 'Open' } });
  const made = w.createEntity(tasks, { name: 'Whole', values: { Owner: 'Kara', Project: 'Launch' }, doc: 'Why.' });
  assert.equal(w.readEntity(made.id).fields.Stage, 'Open', 'the default satisfies the rule');
  assert.equal(count(w, tasks), 1);
});

test('a write cannot empty a required field, and a record that predates the rule keeps saving', () => {
  const { w, tasks } = fresh();
  const old = w.createEntity(tasks, { name: 'Old' });
  const full = w.createEntity(tasks, { name: 'Full', values: { Owner: 'Kara', Project: 'Launch' }, doc: 'Why.' });
  for (const name of ['Owner', 'Project', 'Description']) w.updateField(tasks, name, { config: { required: true } });
  w.updateEntity(old.id, { Stage: 'Done' });
  w.updateEntity(old.id, { Owner: '' });
  assert.equal(w.readEntity(old.id).fields.Stage, 'Done', 'an old record without the value still takes other edits');
  assert.throws(() => w.updateEntity(full.id, { Owner: '' }), (err) => err.code === 'invalid' && /'Owner' is required on Backlog\/Task and cannot be emptied/.test(err.message));
  assert.throws(() => w.updateEntity(full.id, { Owner: null, Stage: 'Done' }), /cannot be emptied/);
  assert.equal(w.readEntity(full.id).fields.Stage, null, 'a refused write changes nothing else');
  assert.throws(() => w.updateEntity(full.id, { Project: [] }), /'Project' is required/);
  assert.throws(() => w.unlink(full.id, 'Project', ['Launch']), /'Project' is required/);
  assert.throws(() => w.updateEntity(full.id, { Description: '' }), /'Description' is required/);
  assert.throws(() => w.setDoc(full.id, ''), /'Description' is required/);
  assert.equal(w.getDoc(full.id), 'Why.');
  w.updateEntity(full.id, { Owner: 'Ada' });
  w.setDoc(full.id, 'A better why.');
  w.appendDoc(full.id, 'And more.');
  assert.equal(w.readEntity(full.id).fields.Owner, 'Ada');
  const failed = w.bulk([full.id], 'set', { values: { Owner: '' } }).failed;
  assert.match(failed[0].error, /cannot be emptied/, 'a bulk set is held to it row by row');
});

const FILLED_TYPES = ['text', 'number', 'rating', 'date', 'daterange', 'checkbox', 'toggle', 'url', 'email', 'select', 'multiselect', 'workflow', 'relation', 'document', 'attachments', 'avatar', 'field', 'key'];

test('every type a person fills in takes required, computed types do not, and the registry takes none', () => {
  const { w } = fresh();
  for (const type of FILLED_TYPES) {
    assert.ok(FIELD_TYPE_VOCABULARY.find((v) => v.type === type).config.includes('required'), `${type} lists required`);
  }
  for (const type of ['formula', 'lookup', 'rollup', 'view']) {
    assert.ok(!FIELD_TYPE_VOCABULARY.find((v) => v.type === type).config.includes('required'), `${type} does not`);
  }
  assert.deepEqual(FIELD_TYPE_VOCABULARY.map((v) => v.type).filter((t) => !FILLED_TYPES.includes(t)).sort(), ['formula', 'lookup', 'rollup', 'view'], 'no type is left undecided');
  assert.throws(() => w.updateField(w.getTable('Spaces'), 'Description', { config: { required: true } }), /system/, 'the registry tables take none');
});

test('a required checkbox or toggle must be on: off is what an untouched one holds', () => {
  const { w, tasks } = fresh();
  const old = w.createEntity(tasks, { name: 'Before the rule' });
  w.updateField(tasks, 'Done', { config: { required: true } });
  assert.equal(fieldOf(w, 'Done').required, true);
  assert.equal(fieldOf(w, 'Done').requiredMissing, 1, 'an unticked record counts as missing');
  assert.throws(() => w.createEntity(tasks, { name: 'Not sent' }), /'Done' is required on Backlog\/Task/);
  assert.throws(() => w.createEntity(tasks, { name: 'Sent off', values: { Done: false } }), /'Done' is required on Backlog\/Task/);
  const made = w.createEntity(tasks, { name: 'Ticked', values: { Done: true } });
  assert.throws(() => w.updateEntity(made.id, { Done: false }), /'Done' is required on Backlog\/Task and cannot be emptied/);
  w.updateEntity(old.id, { Owner: 'Kara', Done: false });
  assert.equal(w.readEntity(old.id).fields.Owner, 'Kara', 'a record that never had it keeps saving');
  w.updateField(tasks, 'Done', { config: { required: false } });
  w.addField(tasks, { name: 'Live', type: 'toggle', config: { on: 'Live', off: 'Draft', required: true } });
  assert.throws(() => w.createEntity(tasks, { name: 'Draft one', values: { Live: 'Draft' } }), /'Live' is required/);
  const live = w.createEntity(tasks, { name: 'Live one', values: { Live: 'Live' } });
  assert.throws(() => w.updateEntity(live.id, { Live: 'Draft' }), /cannot be emptied/);
});

test('a required rating needs at least one, a date range both ends, a workflow a state and a key a name', () => {
  const { w, tasks } = fresh();
  w.addField(tasks, { name: 'Score', type: 'rating', config: { required: true } });
  assert.throws(() => w.createEntity(tasks, { name: 'Unrated' }), /'Score' is required/);
  assert.throws(() => w.createEntity(tasks, { name: 'Zero', values: { Score: 0 } }), /'Score' is required/);
  const rated = w.createEntity(tasks, { name: 'Rated', values: { Score: 3 } });
  assert.throws(() => w.updateEntity(rated.id, { Score: 0 }), /'Score' is required on Backlog\/Task and cannot be emptied/);
  w.updateField(tasks, 'Score', { config: { required: false } });

  w.addField(tasks, { name: 'Window', type: 'daterange', config: { required: true } });
  assert.throws(() => w.createEntity(tasks, { name: 'No window' }), /'Window' is required/);
  const ranged = w.createEntity(tasks, { name: 'Windowed', values: { Window: { start: '2026-12-01', end: '2026-12-05' } } });
  assert.throws(() => w.updateEntity(ranged.id, { Window: null }), /'Window' is required on Backlog\/Task and cannot be emptied/);
  w.updateField(tasks, 'Window', { config: { required: false } });

  w.addField(tasks, { name: 'Phase', type: 'workflow', config: { states: [{ name: 'Idea' }, { name: 'Built', category: 'done' }], required: true } });
  assert.equal(fieldOf(w, 'Phase').required, true);
  assert.throws(() => w.createEntity(tasks, { name: 'No phase' }), /'Phase' is required/);
  assert.ok(w.createEntity(tasks, { name: 'Phased', values: { Phase: 'Idea' } }).id);
  w.updateField(tasks, 'Phase', { config: { required: false } });

  w.addField(tasks, { name: 'Secret', type: 'key', config: { required: true } });
  assert.equal(fieldOf(w, 'Secret').required, true);
  assert.throws(() => w.createEntity(tasks, { name: 'No key' }), /'Secret' is required/);
});

test('a required file field lets the record be born, counts it until a file lands, then keeps the last file', () => {
  const { w, tasks } = fresh();
  w.addField(tasks, { name: 'Files', type: 'attachments', config: { required: true } });
  assert.equal(fieldOf(w, 'Files').required, true);
  const made = w.createEntity(tasks, { name: 'Born bare' });
  assert.equal(fieldOf(w, 'Files').requiredMissing, 1, 'a file is uploaded to a record that already exists, so the gap is counted');
  const first = w.attachFile(made.id, { name: 'one.txt', mime: 'text/plain', bytes: Buffer.from('one') });
  w.updateEntity(made.id, { Files: [first.id] });
  assert.equal(fieldOf(w, 'Files').requiredMissing, undefined);
  assert.throws(() => w.updateEntity(made.id, { Files: [] }), /'Files' is required on Backlog\/Task and cannot be emptied/);
  assert.throws(() => w.deleteFile(made.id, first.id), /'Files' is required on Backlog\/Task and cannot be emptied/);
  assert.equal(w.readEntity(made.id).files.length, 1, 'the refused delete left the file');
  const second = w.attachFile(made.id, { name: 'two.txt', mime: 'text/plain', bytes: Buffer.from('two') });
  w.updateEntity(made.id, { Files: [first.id, second.id] });
  assert.equal(w.deleteFile(made.id, first.id).deleted, true, 'a file that is not the last one goes');
  w.addField(tasks, { name: 'Face', type: 'avatar', config: { required: true } });
  assert.equal(fieldOf(w, 'Face').required, true);
  assert.ok(w.createEntity(tasks, { name: 'No face yet', values: { Files: [] } }).id);
});

test('a type change keeps required, since every type a person fills in can carry it', () => {
  const { w, tasks } = fresh();
  w.updateField(tasks, 'Owner', { config: { required: true } });
  w.updateField(tasks, 'Owner', { type: 'select', config: { options: ['Kara'] } });
  assert.equal(fieldOf(w, 'Owner').required, true, 'text to select keeps it');
  w.updateField(tasks, 'Owner', { type: 'workflow' });
  assert.equal(fieldOf(w, 'Owner').type, 'workflow');
  assert.equal(fieldOf(w, 'Owner').required, true, 'select to workflow keeps it');
});

test('required round-trips through a schema document and a JSON export', () => {
  const { w, tasks } = fresh();
  for (const name of ['Description', 'Owner', 'Project']) w.updateField(tasks, name, { config: { required: true } });
  const doc = w.describeSchema();
  assert.deepEqual(w.applySchema(doc, { dryRun: true }), [], 'an untouched document is a no-op');
  const copy = new Weave();
  copy.applySchema(doc.filter((s) => !s.system));
  for (const name of ['Description', 'Owner', 'Project']) assert.equal(fieldOf(copy, name).required, true, `${name} is required in the copy`);
  const edited = JSON.parse(JSON.stringify(doc));
  edited.find((s) => !s.system).tables.find((t) => t.name === 'Task').fields.find((f) => f.name === 'Description').required = false;
  w.applySchema(edited);
  assert.equal(fieldOf(w, 'Description').required, undefined, 'an edited document switches it off');
  w.updateField(tasks, 'Description', { config: { required: true } });
  const again = new Weave();
  again.importJSON(w.exportJSON());
  assert.equal(fieldOf(again, 'Description').required, true);
});

test('a field change that sets required is logged and rolls back', () => {
  const { w, tasks } = fresh();
  w.updateField(tasks, 'Owner', { config: { required: true } });
  const [entry] = w.activityFeed({ entityId: tasks.id, kinds: ['field-config-updated'], limit: 1 }).items;
  assert.deepEqual(entry.detail.changed, ['required']);
  w.rollbackFieldConfig(entry.id);
  assert.equal(fieldOf(w, 'Owner').required, undefined);
  w.createEntity(tasks, { name: 'Free again' });
});

test('a CSV import skips the rows that miss a required field and says which', () => {
  const { w, tasks } = fresh();
  w.updateField(tasks, 'Owner', { config: { required: true } });
  const out = w.importCSV(tasks, 'Name,Owner\nOne,Kara\nTwo,\nThree,Ada\n');
  assert.equal(out.created, 2);
  assert.equal(out.errors.length, 1);
  assert.match(out.errors[0].error, /'Owner' is required/);
});

test('waiving lets one write through, and only for as long as the call runs', () => {
  const { w, tasks } = fresh();
  w.updateField(tasks, 'Description', { config: { required: true } });
  const made = w.waivingRequired(() => w.createEntity(tasks, { name: 'Quick note' }));
  assert.equal(count(w, tasks), 1);
  assert.throws(() => w.createEntity(tasks, { name: 'Held again' }), /'Description' is required/);
  w.setDoc(made.id, 'Filled in later.');
  w.waivingRequired(() => w.setDoc(made.id, ''));
  assert.equal(w.getDoc(made.id), '');
  assert.throws(() => w.waivingRequired(() => { throw new Error('boom'); }), /boom/);
  assert.throws(() => w.createEntity(tasks, { name: 'Still held' }), /'Description' is required/, 'a throw inside does not leave the waiver on');
});

test('MCP sets required on a document field and is always held to it', () => {
  const w = new Weave();
  call(w, 'weave_create_space', { name: 'Backlog', icon: 'lucide:briefcase' });
  call(w, 'weave_create_table', { space: 'Backlog', name: 'Task', icon: 'lucide:square-check' });
  const set = call(w, 'weave_update_field', { db: 'Task', field: 'Description', config: { required: true } });
  assert.equal(set.config.required, true);
  assert.ok(!(set.hints ?? []).some((h) => /Ignored required/.test(h)), 'required is no longer an ignored key on a document');
  const ignored = call(w, 'weave_add_field', { db: 'Task', name: 'Twice', type: 'formula', config: { expression: '1 + 1', required: true } });
  assert.ok((ignored.hints ?? []).some((h) => /Ignored required/.test(h)), 'a type that cannot carry it says so');
  const refused = raw(w, 'weave_create_entity', { db: 'Task', name: 'No words' });
  assert.ok(refused.isError);
  assert.match(refused.text, /'Description' is required on Backlog\/Task: send a value for it/);
  const made = call(w, 'weave_create_entity', { db: 'Task', name: 'With words', docs: { Description: 'What to do and why.' } });
  assert.ok(made.id);
  const note = (records) => ({ spec: { spaces: [{ name: 'Backlog', tables: [
    { name: 'Note', fields: [{ name: 'Body', type: 'text', required: true }, { name: 'Task', type: 'relation', to: 'Task', required: true }], records },
  ] }] } });
  const bare = raw(w, 'weave_build', { spec: { spaces: [{ name: 'Backlog', tables: [{ name: 'Task', records: [{ Name: 'Built bare' }] }] }] } });
  assert.match(bare.text, /'Description' is required on Backlog\/Task/, 'a build is held to it too');
  assert.equal(w.listEntities(w.getTable('Task').id).length, 1);
  const dropped = raw(w, 'weave_build', note([{ Name: 'Dropped' }]));
  assert.match(dropped.text, /'Body' and 'Task' are required on Backlog\/Note/, 'a build can mark its own fields required, relations included');
  const kept = JSON.parse(raw(w, 'weave_build', note([{ Name: 'Kept', Body: 'Words', Task: 'With words' }])).text);
  assert.equal(kept.ok, true, JSON.stringify(kept.errors));
  assert.equal(w.listEntities(w.getTable('Note').id).length, 1);
  const schema = call(w, 'weave_schema', {});
  assert.match(JSON.stringify(schema), /"required":true/, 'weave_schema shows it');
  assert.match(TOOLS.find((t) => t.name === 'weave_update_field').description, /required/, 'the tool says the key exists');
  assert.match(VOCABULARY.fieldRequired.note, /required/);
});

test('REST refuses with 400, and the X-Weave-Required: off header lets the caller save anyway', async () => {
  const { w, tasks } = fresh();
  w.updateField(tasks, 'Description', { config: { required: true } });
  await withServer(w, async ({ fetch }) => {
    const post = (body, headers = {}) => fetch(`/api/tables/${tasks.id}/entities`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const refused = await post({ name: 'No words' });
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).error, /'Description' is required on Backlog\/Task/);
    const made = await post({ name: 'With words', docs: { Description: 'Why.' } });
    assert.equal(made.status, 201);
    const row = await made.json();
    const patch = (body, headers = {}) => fetch(`/api/entities/${row.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const cleared = await patch({ values: { Description: '' } });
    assert.equal(cleared.status, 400);
    const put = await fetch(`/api/entities/${row.id}/doc`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markdown: '' }) });
    assert.equal(put.status, 400);
    const waived = await post({ name: 'Quick note' }, { 'X-Weave-Required': 'off' });
    assert.equal(waived.status, 201, 'the header waives the rule for that request');
    assert.equal((await patch({ values: { Description: '' } }, { 'X-Weave-Required': 'off' })).status, 200);
    assert.equal((await post({ name: 'Held again' })).status, 400, 'and for that request only');
  });
});

test('a form marks a required table field required and refuses a submit without it', async () => {
  const { createForm, submitForm } = await import('../src/forms.js');
  const { w, tasks } = fresh();
  w.updateField(tasks, 'Owner', { config: { required: true } });
  const form = createForm(w, { name: 'Intake', table: 'Backlog/Task', fields: ['Name', 'Owner'] });
  assert.equal(form.fields.find((f) => f.field === 'Owner').required, true, 'the form field wears the table rule');
  assert.equal(form.fields.find((f) => f.field === 'Name').required, false);
  assert.throws(() => submitForm(w, form.id, { values: { Name: 'No owner' } }), /'Owner' is required/);
  assert.equal(count(w, tasks), 0);
});

test('an automation is held to required like any other writer, and its run records the refusal', () => {
  const { w, tasks, projects } = fresh();
  w.addField(projects, { name: 'Lead', type: 'text' });
  w.updateField(projects, 'Lead', { config: { required: true } });
  w.createAutomation(tasks.id, {
    name: 'Open a project',
    trigger: { type: 'field-updated', field: 'Owner' },
    actions: [{ type: 'upsert-row', table: 'Backlog/Project', key: 'Name', fields: { Name: 'row.Name' } }],
  });
  w.createAutomation(tasks.id, {
    name: 'Blank the owner',
    trigger: { type: 'field-updated', field: 'Done' },
    actions: [{ type: 'set-field', field: 'Owner', value: null }],
  });
  const made = w.createEntity(tasks, { name: 'Ship it' });
  w.updateEntity(made.id, { Owner: 'Kara' });
  assert.equal(count(w, projects), 1, 'the automation made no project without its Lead');
  const runs = () => w.readEntity(made.id).activity.filter((a) => a.kind === 'automation-ran');
  assert.match(runs().at(-1).detail.failed.error, /'Lead' is required on Backlog\/Project: send a value for it/);
  assert.equal(w.readEntity(made.id).fields.Owner, 'Kara', 'the person\'s own save stands');
  w.updateField(tasks, 'Owner', { config: { required: true } });
  w.updateEntity(made.id, { Done: true });
  assert.match(runs().at(-1).detail.failed.error, /'Owner' is required on Backlog\/Task and cannot be emptied/);
  assert.equal(w.readEntity(made.id).fields.Owner, 'Kara');
  assert.equal(w.readEntity(made.id).fields.Done, true);
});

test('records that predate a required field are counted where the schema is read, and never blocked', () => {
  const { w, tasks } = fresh();
  const old = w.createEntity(tasks, { name: 'Old one' });
  const other = w.createEntity(tasks, { name: 'Old two' });
  w.createEntity(tasks, { name: 'Has one', values: { Owner: 'Kara' } });
  const gone = w.createEntity(tasks, { name: 'Binned' });
  w.deleteEntity(gone.id);
  const set = call(w, 'weave_update_field', { db: 'Task', field: 'Owner', config: { required: true } });
  assert.equal(set.requiredMissing, 2, 'the answer to the change counts the records that lack the value');
  assert.equal(fieldOf(w, 'Owner').requiredMissing, 2, 'the schema carries the same count');
  assert.equal(w.requiredMissing(tasks, 'Owner'), 2);
  assert.equal(fieldOf(w, 'Stage').requiredMissing, undefined, 'a field that is not required carries no count');
  const listed = call(w, 'weave_query', { db: 'Task', where: [['Owner', 'is-empty']] });
  assert.equal(listed.total, 2, 'a query lists them');
  w.updateEntity(old.id, { Stage: 'Open' });
  assert.equal(w.readEntity(old.id).fields.Stage, 'Open', 'such a record keeps saving its other fields');
  w.updateEntity(old.id, { Owner: 'Ada' });
  assert.equal(fieldOf(w, 'Owner').requiredMissing, 1);
  w.updateEntity(other.id, { Owner: 'Bo' });
  assert.equal(fieldOf(w, 'Owner').requiredMissing, undefined, 'the count leaves once every record has the value');
  const docSet = call(w, 'weave_update_field', { db: 'Task', field: 'Description', config: { required: true } });
  assert.equal(docSet.requiredMissing, 3, 'a document field counts empty documents');
  const off = call(w, 'weave_update_field', { db: 'Task', field: 'Description', config: { required: false } });
  assert.equal(off.requiredMissing, undefined);
});

test('the outline marks a required field, and the tool says how', () => {
  const { w, tasks } = fresh();
  w.updateField(tasks, 'Owner', { config: { required: true } });
  w.updateField(tasks, 'Project', { config: { required: true } });
  const outline = call(w, 'weave_ontology', {});
  assert.match(outline, /Owner text!/);
  assert.match(outline, /Project -> Project \(Task\)!/);
  assert.doesNotMatch(outline, /Description doc/, 'the Description every table has stays out of the line');
  w.updateField(tasks, 'Description', { config: { required: true } });
  assert.match(call(w, 'weave_ontology', {}), /Description doc!/, 'until it is required');
  assert.match(outline, /Stage one\[Open\|Done\];/, 'a field that is not required has no mark');
  assert.match(outline, /^weave ontology: .*a trailing ! is required\./, 'the legend names the mark');
  assert.doesNotMatch(call(fresh().w, 'weave_ontology', {}), /a trailing !/, 'and stays out where nothing is required');
});

test('MCP holds CSV import, weave_call, weave_update_entity, weave_bulk and weave_unlink to required', () => {
  const { w, tasks } = fresh();
  w.updateField(tasks, 'Owner', { config: { required: true } });
  w.updateField(tasks, 'Project', { config: { required: true } });
  const csv = call(w, 'weave_import_csv', { db: 'Task', csv: 'Name,Owner,Project\nOne,Kara,Launch\nTwo,,Launch\nThree,Ada,\n' });
  assert.equal(csv.created, 1);
  assert.equal(csv.errors.length, 2);
  assert.match(csv.errors[0].error, /'Owner' is required on Backlog\/Task/);
  assert.match(csv.errors[1].error, /'Project' is required on Backlog\/Task/);
  const viaCall = raw(w, 'weave_call', { name: 'weave_create_entity', args: { db: 'Task', name: 'Through call' } });
  assert.ok(viaCall.isError);
  assert.match(viaCall.text, /'Owner' and 'Project' are required on Backlog\/Task: send a value for each/);
  assert.equal(count(w, tasks), 1);
  const one = w.listEntities(tasks.id)[0];
  const emptied = raw(w, 'weave_update_entity', { entity: one.id, values: { Owner: '' } });
  assert.ok(emptied.isError);
  assert.match(emptied.text, /'Owner' is required on Backlog\/Task and cannot be emptied/);
  const bulk = raw(w, 'weave_call', { name: 'weave_bulk', args: { op: 'set', ids: [one.id], values: { Owner: null } } });
  assert.match(bulk.text, /'Owner' is required on Backlog\/Task and cannot be emptied/);
  const unlinked = raw(w, 'weave_call', { name: 'weave_unlink', args: { entity: one.id, field: 'Project', targets: ['Launch'] } });
  assert.match(unlinked.text, /'Project' is required on Backlog\/Task and cannot be emptied/);
  assert.equal(w.readEntity(one.id).fields.Owner, 'Kara');
  assert.equal(w.readEntity(one.id).fields.Project.name, 'Launch');
});

test('REST holds CSV import to required and shows the flag in its schema read', async () => {
  const { w, tasks } = fresh();
  w.updateField(tasks, 'Owner', { config: { required: true } });
  await withServer(w, async ({ fetch }) => {
    const send = (path, body, method = 'POST') => fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const csv = await (await send(`/api/tables/${tasks.id}/import.csv`, { csv: 'Name,Owner\nOne,Kara\nTwo,\n' })).json();
    assert.equal(csv.created, 1);
    assert.match(csv.errors[0].error, /'Owner' is required on Backlog\/Task/);
    const schema = await (await fetch('/api/schema')).json();
    assert.match(JSON.stringify(schema), /"required":true/, 'the REST schema read shows the flag');
  });
});
