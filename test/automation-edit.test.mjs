import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withViewers } from '../src/access.js';
import { Weave } from '../src/engine.js';
import { dispatchTool } from '../src/mcp.js';
import { startServer } from '../src/server.js';
import { tempDir } from './lib/temp.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'weave.js');
const LONG = 'Still open. '.repeat(40).trim();

function demo(options = {}) {
  const w = new Weave(options);
  w.createSpace({ name: 'Ops' });
  const t = w.createTable({ space: 'Ops', name: 'Request' });
  w.addField(t.id, { name: 'Status', type: 'workflow', config: { states: [{ name: 'New', default: true }, { name: 'Done', category: 'done' }] } });
  w.addField(t.id, { name: 'Resolved', type: 'checkbox' });
  w.addField(t.id, { name: 'Notes', type: 'text' });
  const bill = w.createTable({ space: 'Ops', name: 'Bill' });
  w.addField(bill.id, { name: 'Paid', type: 'checkbox' });
  return { w, t, bill };
}
const stamp = {
  name: 'Close out',
  trigger: { type: 'state-changed', field: 'Status', toState: 'Done' },
  actions: [{ type: 'set-field', field: 'Resolved', value: true }, { type: 'append-doc', text: LONG }],
};
const blank = (w, name = 'By hand') => w.createEntity(w.getTable('System/Workflows').id, { Name: name });
const scriptOf = (w, id) => w.readEntity(id).docs.Script;

test('a workflow reads back whole: the rule by name, every text uncut, its words, state and Script (Feature #409)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, stamp);
  const got = w.readAutomation(auto.id);
  assert.equal(got.id, auto.id);
  assert.equal(got.seq, auto.seq);
  assert.equal(got.name, 'Close out');
  assert.equal(got.enabled, true);
  assert.equal(got.state, 'Ready');
  assert.equal(got.table, 'Ops/Request');
  assert.deepEqual(got.trigger, { type: 'state-changed', field: 'Status', toState: 'Done' }, 'names, never ids');
  assert.deepEqual(got.actions, [{ type: 'set-field', field: 'Resolved', value: true }, { type: 'append-doc', text: LONG }]);
  assert.equal(got.when, 'Status moves to Done in Ops/Request');
  assert.equal(got.then, 'Set Resolved to true, then Append to the document');
  assert.equal(got.health, 'No runs');
  assert.equal(got.lastRun, null);
  assert.equal(got.script, scriptOf(w, auto.id));
  assert.equal(got.base, w.docBase(auto.id, 'Script'));
  assert.ok(w.describeAutomations(t.id)[0].actions[1].text.length < LONG.length, 'describe stays the short read');
});

test('a workflow with no finished rule still reads: its problem, whatever parts it has, and its text (Feature #409)', () => {
  const { w } = demo();
  const row = blank(w);
  const empty = w.readAutomation(row.id);
  assert.equal(empty.state, 'Setup incomplete');
  assert.match(empty.problem, /Script is empty: open the workflow and pick what starts it, or write the rule as JSON/, 'the way out a person has comes first');
  assert.deepEqual([empty.table, empty.trigger, empty.actions, empty.script], [null, null, [], '']);
  w.setDoc(row.id, '{"table": "Ops/Request", "trigger": {"type": "state-changed"}}', 'Script');
  const half = w.readAutomation(row.id);
  assert.equal(half.state, 'Setup incomplete');
  assert.deepEqual([half.table, half.trigger, half.actions], ['Ops/Request', { type: 'state-changed' }, []]);
  w.setDoc(row.id, 'not json', 'Script');
  assert.equal(w.readAutomation(row.id).script, 'not json');
  assert.equal(w.readAutomation(row.id).trigger, null);
});

test('a workflow is found by id, number, Table#number or Name, and anything else is not found (Feature #409)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, stamp);
  const request = w.createEntity(t.id, { Name: 'R1' });
  for (const ref of [auto.id, String(auto.seq), `#${auto.seq}`, `Workflows#${auto.seq}`, 'Close out', 'close out']) {
    assert.equal(w.readAutomation(ref).id, auto.id, ref);
    assert.equal(w.updateAutomation(ref, { name: 'Close out' }).id, auto.id, ref);
  }
  for (const ref of [request.id, 'Request#1', 'Nobody', '', null, undefined, '__proto__']) {
    assert.throws(() => w.readAutomation(ref), { code: 'not-found' }, String(ref));
    assert.throws(() => w.updateAutomation(ref, { name: 'x' }), { code: 'not-found' }, String(ref));
  }
  assert.equal(w.deleteAutomation('Close out').deleted, true);
  assert.throws(() => w.readAutomation(auto.id), { code: 'not-found' }, 'a workflow in the trash is gone');
});

test('two workflows of one Name are told apart by number, never picked between (Feature #409)', () => {
  const { w, t } = demo();
  const a = w.createAutomation(t.id, stamp);
  const b = w.createAutomation(t.id, { ...stamp, name: 'CLOSE OUT' });
  assert.equal(w.readAutomation('CLOSE OUT').id, b.id, 'the exact spelling wins');
  w.updateAutomation(b.id, { name: 'Close out' });
  assert.throws(() => w.deleteAutomation('Close out'), (e) => e.code === 'ambiguous' && e.message.includes(`#${a.seq} or #${b.seq}`));
  assert.equal(w.listAutomations().length, 2);
});

test('a workflow on a private space is not found by an account outside it (Feature #409)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, stamp);
  w.updateSpace('Ops', { access: 'private' });
  const as = (role, fn) => withViewers({ of: () => ({ accountId: 'someone', role }) }, fn);
  for (const ref of [auto.id, `#${auto.seq}`, 'Close out']) assert.throws(() => as('editor', () => w.readAutomation(ref)), { code: 'not-found' }, ref);
  assert.equal(as('architect', () => w.readAutomation('Close out')).id, auto.id);
});

test('one part of a rule changes and the rest holds: trigger, actions, then the table with both (Feature #409)', () => {
  const { w, t, bill } = demo();
  const auto = w.createAutomation(t.id, stamp);
  const triggered = w.updateAutomation(auto.id, { trigger: { type: 'entity-created' } });
  assert.deepEqual(triggered.trigger, { type: 'entity-created' });
  assert.deepEqual(triggered.actions, stamp.actions, 'the actions hold');
  assert.equal(triggered.when, 'A record is created in Ops/Request');
  const made = w.createEntity(t.id, { Name: 'R1' });
  assert.equal(w.readEntity(made.id).fields.Resolved, true, 'the new trigger fires');

  const acted = w.updateAutomation(auto.id, { actions: [{ type: 'set-field', field: 'Notes', value: 'Seen' }] });
  assert.deepEqual(acted.trigger, { type: 'entity-created' });
  const second = w.createEntity(t.id, { Name: 'R2' });
  assert.deepEqual([w.readEntity(second.id).fields.Notes, w.readEntity(second.id).fields.Resolved], ['Seen', false], 'only the new step runs');

  const moved = w.updateAutomation(auto.id, { table: 'Ops/Bill', actions: [{ type: 'set-field', field: 'Paid', value: true }] });
  assert.equal(moved.table, 'Ops/Bill');
  assert.deepEqual(w.readEntity(auto.id).fields.Tables.map((x) => x.name), ['Bill'], 'the row follows its rule');
  assert.equal(w.readEntity(w.createEntity(bill.id, { Name: 'B1' }).id).fields.Paid, true);
  assert.equal(w.readEntity(w.createEntity(t.id, { Name: 'R3' }).id).fields.Notes, null, 'the old table is let go');
});

test('the whole Script is written as text or as an object, never beside a part of it (Feature #409)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, stamp);
  const rule = { table: 'Ops/Request', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'Filed' }] };
  assert.equal(w.updateAutomation(auto.id, { script: rule }).when, 'A record is created in Ops/Request');
  assert.deepEqual(JSON.parse(scriptOf(w, auto.id)), rule);
  const text = JSON.stringify({ ...rule, actions: [{ type: 'add-comment', text: 'Logged' }] });
  const got = w.updateAutomation(auto.id, { script: text });
  assert.equal(got.actions[0].text, 'Logged');
  assert.deepEqual(Object.keys(JSON.parse(w.updateAutomation(auto.id, { trigger: null, enabled: false, draft: true }).script)), ['table', 'actions'], 'null takes a part out');
  w.updateAutomation(auto.id, { script: text });
  assert.throws(() => w.updateAutomation(auto.id, { script: rule, actions: [] }), (e) => e.code === 'invalid' && /script/.test(e.message) && /actions/.test(e.message));
  assert.equal(w.readAutomation(auto.id).actions[0].text, 'Logged');
});

test('an unfinished rule is refused with its reason and nothing is saved, unless it is a draft on a workflow that is Off (Feature #409)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, { ...stamp, enabled: false });
  const before = scriptOf(w, auto.id);
  assert.throws(() => w.updateAutomation(auto.id, { trigger: { type: 'state-changed', field: 'Nope' }, name: 'Renamed' }), (e) => e.code === 'invalid' && /Nope/.test(e.message) && /draft/.test(e.message));
  assert.equal(scriptOf(w, auto.id), before);
  assert.equal(w.readAutomation(auto.id).name, 'Close out', 'the rename in the same patch did not land either');

  const draft = w.updateAutomation(auto.id, { trigger: { type: 'state-changed', field: 'Nope' }, draft: true });
  assert.equal(draft.state, 'Setup incomplete');
  assert.match(draft.problem, /Nope/);
  assert.deepEqual(draft.trigger, { type: 'state-changed', field: 'Nope' });
  assert.throws(() => w.updateAutomation(auto.id, { enabled: true }), /Nope/);

  w.updateAutomation(auto.id, { trigger: stamp.trigger, enabled: true });
  assert.throws(() => w.updateAutomation(auto.id, { actions: [], draft: true }), (e) => e.code === 'invalid' && /On/.test(e.message), 'a running rule is never swapped for a broken one');
  assert.equal(w.readAutomation(auto.id).state, 'Ready');
  assert.deepEqual(w.readAutomation(auto.id).actions, stamp.actions);
});

test('a step that would fail or do nothing on every run is refused when it is saved (Issue #2197)', () => {
  const { w, t } = demo();
  w.addField(t.id, { name: 'Points', type: 'number' });
  w.addField(t.id, { name: 'Twice', type: 'formula', config: { expression: '[Points] * 2' } });
  const make = (action, trigger = { type: 'entity-created' }) => w.createAutomation(t.id, { trigger, actions: [action] });
  const refused = (action, words, trigger) => assert.throws(() => make(action, trigger), (e) => e.code === 'invalid' && words.test(e.message), `${JSON.stringify(action)} wants ${words}`);
  for (const type of ['add-comment', 'append-doc']) for (const text of [undefined, '', '  ']) refused({ type, text }, new RegExp(`The ${type} action needs its text`));
  refused({ type: 'set-field', field: 'Twice', value: '{{Points}}' }, /'Twice' is computed \(formula\)/);
  for (const url of ['https://', 'https://:80/x', 'https://e x.example/a']) refused({ type: 'webhook', url }, /is not a URL/);
  refused({ type: 'webhook', url: 'https://example.com/{{PublicId}}' }, /fills no placeholder in it: use http-request/);
  refused({ type: 'update-run', run: 'x' }, /changes nothing: give it a status, summary, error or sessionUrl/);
  refused({ type: 'append-doc', text: 'x' }, /runs upsert-row, http-request, start-run and update-run, plus set-field and add-comment on the record it names: not append-doc/, { type: 'webhook-inbound' });
  assert.deepEqual(w.listAutomations(), []);
});

test('a key weave does not know in a trigger, a step or a Script is refused by name, never dropped (Issue #2198)', () => {
  const { w, t } = demo();
  const note = { type: 'add-comment', text: 'x' };
  const make = (trigger, action = note) => w.createAutomation(t.id, { trigger, actions: [action] });
  assert.throws(() => make({ type: 'entity-created', filter: [['Resolved', '=', true]] }), /'filter' is not a part of the entity-created trigger, which takes where/);
  assert.throws(() => make({ type: 'schedule', cron: '0 9 * * *', timezone: 'UTC' }), /'timezone' is not a part of the schedule trigger, which takes cron, zone and where/);
  assert.throws(() => make({ type: 'entity-created' }, { ...note, txt: 'y' }), /'txt' is not a part of the add-comment action, which takes text and author/);
  const row = blank(w);
  const stray = { table: 'Ops/Request', trigger: { type: 'entity-created' }, where: [['Resolved', '=', true]], actions: [note] };
  w.setDoc(row.id, JSON.stringify(stray), 'Script');
  const got = w.readAutomation(row.id);
  assert.deepEqual([got.state, got.problem], ['Setup incomplete', "'where' is not a part of a workflow, which takes table, trigger, actions, email and name"]);
  assert.match(w.tryAutomation(null, { spec: stray }).problem, /'where' is not a part of a workflow/);
});

test('a workflow saved before these checks keeps running until its rule is edited, a field rename included (Issues #2197, #2198)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, { trigger: { type: 'entity-created' }, actions: [{ type: 'set-field', field: 'Notes', value: 'in' }, { type: 'add-comment', text: 'from {{Notes}}' }] });
  const row = w.state.entities[auto.id];
  const id = w.findField(w.getTable('System/Workflows'), 'Script').id;
  const old = JSON.stringify({ table: 'Ops/Request', trigger: { type: 'entity-created', note: 'mine' }, actions: [{ type: 'set-field', field: 'Notes', value: 'in' }, { type: 'append-doc', text: '' }] });
  row.docs[id] = old;
  row.rule.text = old;
  row.rule.actions = [row.rule.actions[0], { type: 'append-doc', text: '' }];
  w.createEntity(w.getTable('System/Workflows').id, { Name: 'Another' });
  const fires = (field) => w.readEntity(w.createEntity(t.id, { Name: 'N' }).id).fields[field];
  assert.deepEqual([w.readAutomation(auto.id).state, fires('Notes')], ['Ready', 'in']);
  w.updateField(t.id, 'Notes', { name: 'Remarks' });
  assert.deepEqual([w.readAutomation(auto.id).state, fires('Remarks')], ['Ready', 'in']);
  assert.throws(() => w.updateAutomation(auto.id, { trigger: { type: 'field-updated', field: 'Resolved' } }), /The append-doc action needs its text/);
  assert.equal(w.updateAutomation(auto.id, { actions: [{ type: 'set-field', field: 'Remarks', value: 'new' }] }).state, 'Ready', 'the key weave never knew in the trigger does not stop an edit of the steps');

  const idle = w.createAutomation(t.id, { trigger: { type: 'state-changed', field: 'Status' }, actions: [{ type: 'set-field', field: 'Remarks', value: 'by hand' }] });
  const held = w.state.entities[idle.id];
  held.docs[id] = held.docs[id].replace('state-changed', 'field-updated');
  held.rule = { ...held.rule, text: held.docs[id], trigger: { ...held.rule.trigger, type: 'field-updated' } };
  w.createEntity(w.getTable('System/Workflows').id, { Name: 'One more' });
  const e = w.createEntity(t.id, { Name: 'By hand' });
  assert.equal(w.runAutomation(idle.id, { record: e.id }).outcome, 'succeeded', 'a trigger that never fires still runs by hand');
  assert.equal(w.readEntity(e.id).fields.Remarks, 'by hand');
});

test('a trigger that could never fire is refused with the reason, and every field weave reports a change on is watched (Issues #2196, #2126)', () => {
  const { w, t, bill } = demo();
  w.addField(t.id, { name: 'Points', type: 'number' });
  w.addField(t.id, { name: 'Twice', type: 'formula', config: { expression: '[Points] * 2' } });
  w.addRelation(t.id, { name: 'Bill', targetDb: bill.id, cardinality: 'many-to-one' });
  const make = (trigger) => w.createAutomation(t.id, { trigger, actions: [{ type: 'add-comment', text: 'saw it' }] });
  const refused = (trigger, words) => assert.throws(() => make(trigger), (e) => e.code === 'invalid' && words.test(e.message), `${JSON.stringify(trigger)} wants ${words}`);
  refused({ type: 'state-changed', toState: 'Done' }, /^A state-changed trigger needs field: the status it watches$/);
  refused({ type: 'field-updated' }, /^A field-updated trigger needs field: the field it watches$/);
  refused({ type: 'state-changed', field: 'Notes' }, /'Notes' is a text field: use field-updated/);
  refused({ type: 'field-updated', field: 'Status' }, /'Status' is a status, which moves: use state-changed/);
  for (const field of ['Twice', 'Bill', 'Description']) refused({ type: 'field-updated', field }, new RegExp(`cannot watch '${field}'`));
  assert.deepEqual(w.listAutomations(), []);
  assert.throws(() => dispatchTool(w, 'weave_create_automation', { db: 'Ops/Request', trigger: { type: 'state-changed' }, actions: [{ type: 'add-comment', text: 'x' }] }), /needs field/);

  const e = w.createEntity(t.id, { Name: 'Watched' });
  for (const [field, value] of [['Points', 3], ['Resolved', true], ['Notes', 'n'], ['Name', 'Seen']]) {
    const auto = make({ type: 'field-updated', field });
    w.updateEntity(e.id, { [field]: value });
    assert.equal(w.automationRuns(auto.id).length, 1, `${field} starts it`);
    w.deleteAutomation(auto.id);
  }
});

test('a blank workflow takes its rule and its switch in one patch (Feature #409)', () => {
  const { w, t } = demo();
  const row = blank(w);
  const got = w.updateAutomation(row.id, { name: 'File it', table: 'Request', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'Filed' }], enabled: true });
  assert.deepEqual([got.name, got.enabled, got.state, got.table], ['File it', true, 'Ready', 'Ops/Request']);
  const made = w.createEntity(t.id, { Name: 'R1' });
  assert.equal(w.readEntity(made.id).comments[0].text, 'Filed');
});

test('a patch key weave does not know is refused by name, never dropped (Feature #409)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, stamp);
  assert.throws(() => w.updateAutomation(auto.id, { cron: '0 9 * * *', enabled: false }), (e) => e.code === 'invalid' && /'cron'/.test(e.message) && /trigger/.test(e.message));
  assert.equal(w.readAutomation(auto.id).enabled, true);
});

test('a write against an older read is refused as stale; the base a read answers is current (Feature #409)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, stamp);
  const { base } = w.readAutomation(auto.id);
  const next = w.updateAutomation(auto.id, { trigger: { type: 'entity-created' }, base });
  assert.notEqual(next.base, base);
  assert.throws(() => w.updateAutomation(auto.id, { actions: [{ type: 'add-comment', text: 'x' }], base }), { code: 'stale' });
  assert.deepEqual(w.readAutomation(auto.id).actions, stamp.actions);
  assert.equal(w.updateAutomation(auto.id, { actions: [{ type: 'add-comment', text: 'x' }], base: next.base }).actions[0].text, 'x');
});

test('what a read answers writes back as the same rule, for every trigger and step (Feature #409)', () => {
  process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
  const { w, t } = demo();
  const triggers = [
    { type: 'entity-created' },
    { type: 'field-updated', field: 'Notes' },
    { type: 'state-changed', field: 'Status' },
    { type: 'schedule', cron: '0 9 * * 1-5', zone: 'America/Los_Angeles', where: [['Status', '!=', 'Done']] },
  ];
  const actions = [
    { type: 'set-field', field: 'Notes', value: '{{Today}}' },
    { type: 'append-doc', text: 'More' },
    { type: 'add-comment', text: 'Hello' },
    { type: 'webhook', url: 'https://hooks.example.com/a' },
    { type: 'upsert-row', table: 'Ops/Bill', key: 'Name', fields: { Name: 'row.Name' } },
    { type: 'http-request', method: 'POST', url: 'https://api.example.com/v1', body: { name: '{{Name}}' } },
    { type: 'start-run', name: 'Review {{Name}}' },
  ];
  for (const trigger of triggers) {
    const auto = w.createAutomation(t.id, { name: trigger.type, trigger, actions, enabled: false });
    const got = w.readAutomation(auto.id);
    const back = w.updateAutomation(auto.id, { table: got.table, trigger: got.trigger, actions: got.actions });
    assert.equal(back.script, got.script, trigger.type);
    assert.equal(back.state, 'Ready');
  }
  const hook = w.createAutomation(t.id, { name: 'hook', trigger: { type: 'webhook-inbound', record: 'id' }, actions: [{ type: 'add-comment', text: 'Hi' }], enabled: false });
  const got = w.readAutomation(hook.id);
  assert.match(got.hook.path, /\/api\/hooks\//);
  assert.equal(w.updateAutomation(hook.id, { trigger: got.trigger }).hook.path, got.hook.path, 'the address holds');
});

test('a draft another tool will post to answers its address before it has a step, and the address holds (Feature #409)', () => {
  const { w } = demo();
  const row = blank(w);
  const draft = w.updateAutomation(row.id, { table: 'Ops/Request', trigger: { type: 'webhook-inbound' }, draft: true });
  assert.equal(draft.state, 'Setup incomplete');
  assert.match(draft.hook.path, /\/api\/hooks\/[0-9a-f]{32}$/);
  assert.equal(draft.hook.revealed, false);
  const whole = w.updateAutomation(row.id, { actions: [{ type: 'http-request', url: 'https://api.example.com/v1' }] });
  assert.equal(whole.hook.path, draft.hook.path);
  assert.equal(w.updateAutomation(row.id, { trigger: { type: 'entity-created' } }).hook, undefined);
});

test('an edited rule is audited by the parts that changed, and the edit has a revision to go back to (Feature #409)', () => {
  const { w, t } = demo({ actor: 'kara' });
  const auto = w.createAutomation(t.id, stamp);
  w.actor = 'agent';
  w.updateAutomation(auto.id, { trigger: { type: 'entity-created' }, name: 'Filed' });
  const entry = w.listAudit({ limit: 20 }).find((x) => x.action === 'automation-updated');
  assert.deepEqual(entry.detail, { table: 'Request', name: 'Filed', patch: ['name', 'trigger'], spaces: [t.spaceId] });
  assert.equal(entry.actor, 'agent');
  const { revisions } = w.listDocRevisions(auto.id, 'Script');
  assert.deepEqual(revisions.map((r) => r.actor), ['agent', 'kara']);
  w.restoreDocRevision(auto.id, 'Script', revisions.at(-1).seq);
  assert.deepEqual(w.readAutomation(auto.id).trigger, stamp.trigger, 'restoring the first version brings the old rule back');
});

test('the hub reads and edits a workflow whose table lives in a member; one member never reaches another (Feature #409)', () => {
  const root = new Weave();
  root.updateWorkspace({ name: 'root' });
  const { w: one, t } = demo();
  one.updateWorkspace({ name: 'one' });
  const { w: two } = demo();
  two.updateWorkspace({ name: 'two' });
  one.joinRegistry(root);
  two.joinRegistry(root);
  const auto = one.createAutomation(t.id, stamp);
  assert.deepEqual(root.readAutomation(auto.id).trigger, stamp.trigger);
  assert.equal(root.updateAutomation(auto.id, { trigger: { type: 'entity-created' } }).when, 'A record is created in Ops/Request');
  const made = one.createEntity(t.id, { Name: 'R1' });
  assert.equal(one.readEntity(made.id).fields.Resolved, true);
  assert.throws(() => two.readAutomation(auto.id), { code: 'not-found' });
  assert.throws(() => two.updateAutomation(auto.id, { enabled: false }), { code: 'not-found' });
  assert.equal(two.deleteAutomation(auto.id).deleted, false);
  assert.equal(root.deleteAutomation(auto.id).deleted, true);
});

test('MCP, REST and the CLI read and edit a whole rule with the same answer (Feature #409)', async () => {
  const dir = tempDir('weave-rule-edit-');
  const data = join(dir, 'ws.db');
  const { w, t } = demo({ path: data, actor: 'agent' });
  const auto = w.createAutomation(t.id, stamp);
  const patch = { trigger: { type: 'field-updated', field: 'Notes' }, actions: [{ type: 'add-comment', text: LONG }] };
  const want = w.readAutomation(auto.id);

  const mcp = (args) => dispatchTool(w, 'weave_automations', args);
  assert.deepEqual(mcp({ action: 'get', automation: auto.id }), want);
  const { server } = await startServer(w, { port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;
  const http = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json() };
  };
  try {
    assert.deepEqual((await http('GET', `/api/automations/${auto.id}`)).json, want);
    assert.ok(Array.isArray((await http('GET', '/api/automations/list')).json), 'list keeps its own route');
    assert.equal((await http('GET', '/api/automations/nobody')).status, 404);
    const viaHttp = await http('PATCH', `/api/automations/${auto.id}`, patch);
    assert.equal(viaHttp.status, 200);
    assert.deepEqual(viaHttp.json.trigger, patch.trigger);
    assert.deepEqual(viaHttp.json.actions, patch.actions);
    const stale = await http('PATCH', `/api/automations/${auto.id}`, { ...patch, base: want.base });
    assert.equal(stale.status, 412);
    assert.equal(stale.json.code, 'stale');
    assert.deepEqual(stale.json.automation, w.readAutomation(auto.id), 'the refusal carries the workflow as it stands');
    const refused = await http('PATCH', `/api/automations/${auto.id}`, { actions: [] });
    assert.equal(refused.status, 400);
    assert.match(refused.json.error, /at least one action/);
  } finally { server.close(); }
  const viaMcp = mcp({ action: 'update', automation: 'Close out', patch: { script: JSON.stringify({ table: 'Ops/Request', ...patch, trigger: { type: 'entity-created' } }) } });
  assert.deepEqual(viaMcp.trigger, { type: 'entity-created' });
  w.save();
  w.store.close();

  const env = { ...process.env, WEAVE_KEYSTORE: join(dir, 'keystore.json'), WEAVE_ACTOR: 'agent' };
  const cli = (...args) => spawnSync(process.execPath, ['--no-warnings', BIN, 'automation', ...args, '--data', data], { encoding: 'utf8', env, timeout: 120_000 });
  const read = cli('get', 'Close out');
  assert.equal(read.status, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), { ...want, ...viaMcp });
  const viaCli = cli('update', 'Close out', '--patch', JSON.stringify(patch));
  assert.equal(viaCli.status, 0, viaCli.stderr);
  assert.deepEqual(JSON.parse(viaCli.stdout).trigger, patch.trigger);
  const file = join(dir, 'rule.json');
  writeFileSync(file, JSON.stringify({ table: 'Ops/Request', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'From a file' }] }));
  const viaFile = cli('update', 'Close out', '--file', file);
  assert.equal(viaFile.status, 0, viaFile.stderr);
  assert.equal(JSON.parse(viaFile.stdout).actions[0].text, 'From a file');
});

test('renaming a space keeps the workflows on its tables, and those that write into them, Ready and firing (Issue #2211)', () => {
  const { w, t } = demo();
  w.createSpace({ name: 'Books' });
  const log = w.createTable({ space: 'Books', name: 'Log' });
  w.addField(log.id, { name: 'Ref', type: 'text' });
  const auto = w.createAutomation(t.id, { trigger: { type: 'entity-created' }, actions: [{ type: 'upsert-row', table: 'Books/Log', key: 'Ref', fields: { Ref: 'row.Name' } }] });
  const now = () => { const r = w.readAutomation(auto.id); return [r.state, r.table, r.actions[0].table]; };
  w.updateSpace('Ops', { name: 'Work' });
  assert.deepEqual(now(), ['Ready', 'Work/Request', 'Books/Log']);
  w.updateSpace('Books', { name: 'Ledger' });
  assert.deepEqual(now(), ['Ready', 'Work/Request', 'Ledger/Log']);
  w.createEntity(t.id, { Name: 'N' });
  assert.equal(w.listEntities(log.id).length, 1);
});

test('a field renamed by an architect of the open space alone leaves a rule that writes into a private table Ready and firing (Issue #2071)', () => {
  const { w, t } = demo();
  w.createSpace({ name: 'Sales' });
  const deal = w.createTable({ space: 'Sales', name: 'Deal' });
  w.addField(deal.id, { name: 'Ref', type: 'text' });
  const auto = w.createAutomation(t.id, { name: 'Copy over', trigger: { type: 'state-changed', field: 'Status', toState: 'Done' }, actions: [{ type: 'upsert-row', table: 'Sales/Deal', key: 'Ref', fields: { Ref: 'row.Notes', Name: 'row.Name' } }] });
  assert.equal(w.readEntity(auto.id).fields.State, 'Ready');
  w.updateSpace('Sales', { access: 'private' });
  const ann = w.createAccount({ name: 'ann', role: 'observer' }).account;
  w.setSpaceMember('Ops', 'ann', { role: 'architect' });
  withViewers({ of: () => ({ accountId: ann.id, role: 'observer' }) }, () => w.updateField('Ops/Request', 'Notes', { name: 'Remarks' }));
  const row = w.readEntity(auto.id);
  assert.equal(row.fields.State, 'Ready', row.fields['Health Reason'] ?? '');
  assert.match(scriptOf(w, auto.id), /row\.Remarks/);
  const r = w.createEntity(t.id, { Name: 'R1', Remarks: 'abc' });
  w.setState(r.id, 'Status', 'Done');
  assert.deepEqual(w.listEntities(deal.id).map((e) => w.readEntity(e.id).fields.Ref), ['abc'], 'the rule still fires into the private table');
});

test('enabled takes only true or false on create and update, in every door, and a refusal leaves the rule as it was (Issue #2149)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, stamp);
  const count = () => w.listAutomations(t.id).length;
  for (const enabled of ['false', 'no', 0, 1]) {
    const says = (err) => err.code === 'invalid' && err.message.includes(`enabled takes true or false, got ${JSON.stringify(enabled)}`);
    assert.throws(() => w.updateAutomation(auto.id, { enabled }), says);
    assert.throws(() => w.createAutomation(t.id, { ...stamp, name: 'Off one', enabled }), says);
    assert.throws(() => dispatchTool(w, 'weave_automations', { action: 'update', automation: auto.id, patch: { name: 'Renamed', enabled } }), says);
    assert.throws(() => dispatchTool(w, 'weave_create_automation', { db: t.id, ...stamp, enabled }), says);
  }
  assert.equal(count(), 1, 'no rule was made');
  assert.equal(w.readAutomation(auto.id).enabled, true);
  assert.equal(w.readAutomation(auto.id).name, 'Close out', 'the refused patch changed nothing');
  assert.equal(w.updateAutomation(auto.id, { enabled: false }).enabled, false);
  assert.throws(() => w.updateAutomation(auto.id, { enabled: 'true' }), /enabled takes true or false/);
  assert.equal(w.readAutomation(auto.id).enabled, false, 'a refused value never turns a rule on');
  assert.equal(w.createAutomation(t.id, { ...stamp, name: 'Left out' }).enabled, true);
  assert.equal(w.createAutomation(t.id, { ...stamp, name: 'Off', enabled: false }).enabled, false);
});

test('the CLI refuses --enabled with a word it does not know instead of making the rule On (Issue #2149)', () => {
  const dir = tempDir('weave-rule-enabled-');
  const data = join(dir, 'ws.db');
  const { w } = demo({ path: data });
  w.store.close();
  const env = { ...process.env, WEAVE_KEYSTORE: join(dir, 'keystore.json') };
  const make = (...flags) => spawnSync(process.execPath, ['--no-warnings', BIN, 'automation', 'create', 'Request', '--trigger', JSON.stringify(stamp.trigger), '--actions', JSON.stringify(stamp.actions), ...flags, '--data', data], { encoding: 'utf8', env, timeout: 120_000 });
  const refused = make('--name', 'No', '--enabled', 'no');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr + refused.stdout, /enabled takes true or false, got "no"/);
  const off = make('--name', 'Off', '--enabled', 'false');
  assert.equal(off.status, 0, off.stderr);
  assert.equal(JSON.parse(off.stdout).enabled, false);
  const on = make('--name', 'On', '--enabled', 'true');
  assert.equal(on.status, 0, on.stderr);
  assert.equal(JSON.parse(on.stdout).enabled, true);
});

test('the CLI reads --enabled=false as --enabled false (Issue #2167)', () => {
  const dir = tempDir('weave-rule-enabled-eq-');
  const data = join(dir, 'ws.db');
  const { w } = demo({ path: data });
  w.store.close();
  const env = { ...process.env, WEAVE_KEYSTORE: join(dir, 'keystore.json') };
  const r = spawnSync(process.execPath, ['--no-warnings', BIN, 'automation', 'create', 'Request', `--trigger=${JSON.stringify(stamp.trigger)}`, '--actions', JSON.stringify(stamp.actions), '--name=Off=quiet', '--enabled=false', '--data', data], { encoding: 'utf8', env, timeout: 120_000 });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.enabled, false);
  assert.equal(out.name, 'Off=quiet', 'a value holding = stays whole');
});
