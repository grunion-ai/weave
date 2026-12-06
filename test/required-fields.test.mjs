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
  assert.throws(() => w.createEntity(tasks, { name: 'Half', values: { Owner: 'Kyle', Stage: '', Project: [] }, doc: 'Why.' }), /'Stage' and 'Project' are required/);
  w.updateField(tasks, 'Stage', { config: { default: 'Open' } });
  const made = w.createEntity(tasks, { name: 'Whole', values: { Owner: 'Kyle', Project: 'Launch' }, doc: 'Why.' });
  assert.equal(w.readEntity(made.id).fields.Stage, 'Open', 'the default satisfies the rule');
  assert.equal(count(w, tasks), 1);
});

test('a write cannot empty a required field, and a record that predates the rule keeps saving', () => {
  const { w, tasks } = fresh();
  const old = w.createEntity(tasks, { name: 'Old' });
  const full = w.createEntity(tasks, { name: 'Full', values: { Owner: 'Kyle', Project: 'Launch' }, doc: 'Why.' });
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

test('required applies only where a record can be born with the value', () => {
  const { w, tasks } = fresh();
  w.updateField(tasks, 'Done', { config: { required: true } });
  assert.equal(fieldOf(w, 'Done').required, undefined, 'a checkbox always has a value');
  w.addField(tasks, { name: 'Files', type: 'attachments', config: { required: true } });
  assert.equal(fieldOf(w, 'Files').required, undefined, 'a file is uploaded to a record that already exists');
  for (const type of ['text', 'number', 'date', 'url', 'email', 'select', 'multiselect', 'relation', 'document']) {
    assert.ok(FIELD_TYPE_VOCABULARY.find((v) => v.type === type).config.includes('required'), `${type} lists required`);
  }
  for (const type of ['checkbox', 'toggle', 'workflow', 'formula', 'lookup', 'rollup', 'attachments', 'view']) {
    assert.ok(!FIELD_TYPE_VOCABULARY.find((v) => v.type === type).config.includes('required'), `${type} does not`);
  }
  assert.throws(() => w.updateField(w.getTable('Spaces'), 'Description', { config: { required: true } }), /system/, 'the registry tables take none');
});

test('a type change keeps required only where the new type can carry it', () => {
  const { w, tasks } = fresh();
  w.updateField(tasks, 'Owner', { config: { required: true } });
  w.updateField(tasks, 'Owner', { type: 'select', config: { options: ['Kyle'] } });
  assert.equal(fieldOf(w, 'Owner').required, true, 'text to select keeps it');
  w.updateField(tasks, 'Owner', { type: 'workflow' });
  assert.equal(fieldOf(w, 'Owner').type, 'workflow');
  assert.equal(fieldOf(w, 'Owner').required, undefined, 'a workflow always has a state, so it drops it');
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
  const out = w.importCSV(tasks, 'Name,Owner\nOne,Kyle\nTwo,\nThree,Ada\n');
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
  const ignored = call(w, 'weave_add_field', { db: 'Task', name: 'Done', type: 'checkbox', config: { required: true } });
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
