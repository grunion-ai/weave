import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Weave } from '../src/engine.js';
import { dispatchTool } from '../src/mcp.js';
import { startServer } from '../src/server.js';
import { tempDir } from './lib/temp.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'weave.js');
const read = (w, id) => w.readEntity(id);
const tagged = [['Tags', 'contains', 'agent']];

function demo() {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  const t = w.createTable({ space: 'Ops', name: 'Task' });
  w.addField(t.id, { name: 'State', type: 'workflow', config: { states: [{ name: 'Open', default: true }, { name: 'Review' }, { name: 'Done', category: 'done' }] } });
  w.addField(t.id, { name: 'Tags', type: 'multiselect', config: { options: ['agent', 'human'] } });
  w.addField(t.id, { name: 'Note', type: 'text' });
  return { w, t };
}

const comments = (w, id) => read(w, id).comments.map((c) => c.text);

test('a state-changed rule with a where clause keeps it in the Script and runs only on a record it admits (Issue #2052)', () => {
  const { w, t } = demo();
  const trigger = { type: 'state-changed', field: 'State', toState: 'Review', where: tagged };
  const auto = w.createAutomation(t.id, { name: 'Agent review', trigger, actions: [{ type: 'add-comment', text: 'agent review' }] });
  const row = read(w, auto.id);
  assert.deepEqual(JSON.parse(row.docs.Script).trigger, trigger);
  assert.equal(row.fields.State, 'Ready');
  assert.deepEqual(w.describeAutomations().find((r) => r.id === auto.id).trigger, trigger);
  assert.match(row.fields.When, /matching records/);
  const agent = w.createEntity(t.id, { Name: 'Bot task', Tags: ['agent'] });
  const human = w.createEntity(t.id, { Name: 'Hand task', Tags: ['human'] });
  w.setState(agent.id, 'State', 'Review');
  w.setState(human.id, 'State', 'Review');
  assert.deepEqual(comments(w, agent.id), ['agent review']);
  assert.deepEqual(comments(w, human.id), [], 'an untagged record moving to Review is outside the where clause');
});

test('entity-created and field-updated rules read their where clause against the firing record (Issue #2052)', () => {
  const { w, t } = demo();
  w.createAutomation(t.id, { name: 'Born agent', trigger: { type: 'entity-created', where: tagged }, actions: [{ type: 'add-comment', text: 'born agent' }] });
  w.createAutomation(t.id, { name: 'Note on agent', trigger: { type: 'field-updated', field: 'Note', where: tagged }, actions: [{ type: 'add-comment', text: 'noted' }] });
  const agent = w.createEntity(t.id, { Name: 'Bot', Tags: ['agent'] });
  const human = w.createEntity(t.id, { Name: 'Hand', Tags: ['human'] });
  assert.deepEqual(comments(w, agent.id), ['born agent']);
  assert.deepEqual(comments(w, human.id), []);
  w.updateEntity(agent.id, { Note: 'x' });
  w.updateEntity(human.id, { Note: 'x' });
  assert.deepEqual(comments(w, agent.id), ['born agent', 'noted']);
  assert.deepEqual(comments(w, human.id), []);
  w.updateEntity(human.id, { Tags: ['agent'] });
  w.updateEntity(human.id, { Note: 'y' });
  assert.deepEqual(comments(w, human.id), ['noted'], 'the clause reads the record as it is when the rule fires');
});

test('a bad where on a record trigger is Setup incomplete with the reason, and a trigger that cannot read one refuses it by name (Issue #2052)', () => {
  const { w, t } = demo();
  const wf = w.getTable('System/Workflows');
  const script = (trigger) => JSON.stringify({ table: 'Ops/Task', trigger, actions: [{ type: 'add-comment', text: 'x' }] });
  const row = w.createEntity(wf.id, { Name: 'Broken' });
  w.setDoc(row.id, script({ type: 'state-changed', field: 'State', where: [['Nope', '=', 1]] }), 'Script');
  assert.equal(read(w, row.id).fields.State, 'Setup incomplete');
  assert.throws(() => w.updateEntity(row.id, { On: true }), /Nope/);
  w.setDoc(row.id, script({ type: 'entity-created', where: 'agent' }), 'Script');
  assert.throws(() => w.updateEntity(row.id, { On: true }), /where clause is a query filter/);
  assert.throws(() => w.createAutomation(t.id, { trigger: { type: 'webhook-inbound', where: tagged }, actions: [{ type: 'upsert-row', table: 'Task', key: 'Name', fields: { Name: 'trigger.body.name' } }] }), /webhook-inbound trigger has no where clause/);
  w.setDoc(row.id, script({ type: 'state-changed', field: 'State', where: tagged }), 'Script');
  assert.equal(read(w, row.id).fields.State, 'Ready');
});

test('renaming a field rewrites a record trigger where clause (Issue #2052)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, { name: 'Agent review', trigger: { type: 'state-changed', field: 'State', toState: 'Review', where: tagged }, actions: [{ type: 'add-comment', text: 'agent review' }] });
  w.updateField(t.id, 'Tags', { name: 'Labels' });
  assert.deepEqual(JSON.parse(read(w, auto.id).docs.Script).trigger.where, [['Labels', 'contains', 'agent']]);
  const agent = w.createEntity(t.id, { Name: 'Bot', Labels: ['agent'] });
  w.setState(agent.id, 'State', 'Review');
  assert.deepEqual(comments(w, agent.id), ['agent review']);
});

test('MCP, HTTP and the CLI all keep a record trigger where clause (Issue #2052)', async () => {
  const trigger = { type: 'state-changed', field: 'State', toState: 'Review', where: tagged };
  const actions = [{ type: 'add-comment', text: 'agent review' }];
  const mcpW = demo().w;
  const out = dispatchTool(mcpW, 'weave_create_automation', { db: 'Ops/Task', name: 'Agent review', trigger, actions });
  assert.deepEqual(out.trigger.where, tagged);
  assert.deepEqual(dispatchTool(mcpW, 'weave_automations', { action: 'describe', db: 'Ops/Task' }).rules[0].trigger, trigger);

  const { w } = demo();
  const { server } = await startServer(w, { port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/automations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ db: 'Ops/Task', name: 'Agent review', trigger, actions }) });
    assert.equal(res.status, 201);
    assert.deepEqual((await res.json()).trigger.where, tagged);
  } finally { server.close(); }

  const dir = tempDir('weave-trigger-where-');
  const data = join(dir, 'ws.db');
  const cli = (...args) => execFileSync('node', [BIN, ...args, '--data', data], { encoding: 'utf8' });
  try {
    cli('space', 'create', 'Ops');
    cli('table', 'create', 'Ops', 'Task');
    cli('field', 'add', 'Task', 'State', 'workflow', '--config', JSON.stringify({ states: [{ name: 'Open', default: true }, { name: 'Review' }] }));
    cli('field', 'add', 'Task', 'Tags', 'multiselect', '--config', '{"options":["agent","human"]}');
    const made = JSON.parse(cli('automation', 'create', 'Task', '--name', 'Agent review', '--trigger', JSON.stringify(trigger), '--actions', JSON.stringify(actions)));
    assert.deepEqual(made.trigger.where, tagged);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
