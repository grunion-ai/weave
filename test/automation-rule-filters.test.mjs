import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { dispatchTool } from '../src/mcp.js';
import { withServer } from './lib/fixtures.mjs';

const LA = 'America/Los_Angeles';
const NOON = '2026-12-23T18:00:00Z';
const EVENING = '2026-12-24T02:00:00Z';
const T = (iso) => new Date(iso);
const hit = [{ type: 'add-comment', text: 'hit' }];

function demo(clock = NOON) {
  const w = new Weave();
  const time = { now: T(clock) };
  w.now = () => time.now;
  w.createSpace({ name: 'Backlog' });
  const t = w.createTable({ space: 'Backlog', name: 'Tasks' });
  w.addField(t.id, { name: 'State', type: 'workflow', config: { states: [{ name: 'Open', default: true }, { name: 'In Progress' }, { name: 'Review' }, { name: 'Done', category: 'done' }] } });
  w.addField(t.id, { name: 'Due', type: 'date' });
  w.addField(t.id, { name: 'Tags', type: 'multiselect', config: { options: ['agent', 'chore'] } });
  w.addField(t.id, { name: 'Note', type: 'text' });
  const project = w.createTable({ space: 'Backlog', name: 'Project' });
  w.addField(project.id, { name: 'Tier', type: 'select', config: { options: ['Gold', 'Silver'] } });
  w.addRelation(t.id, { name: 'Project', targetDb: project.id, cardinality: 'many-to-one' });
  return { w, t, time };
}

const rule = (w, t, trigger, actions = hit) => w.createAutomation(t.id, { name: `${trigger.type} rule`, trigger, actions });
const add = (w, t, name, values = {}, opts = {}) => w.createEntity(t.id, { name, values }, opts);
const hits = (w, e) => w.readEntity(e.id).comments.map((c) => c.text);
const script = (w, auto) => JSON.parse(w.readEntity(auto.id).docs.Script);
const said = (fn) => {
  let got = null;
  assert.throws(fn, (err) => { got = err; return err.code === 'invalid' || err.code === 'not-found'; });
  return got.message;
};

function nightly(w, t, time, where, zone = LA) {
  const auto = rule(w, t, { type: 'schedule', cron: '0 18 * * *', zone, where });
  const fire = (iso) => {
    time.now = T(new Date(Date.parse(iso) - 60_000).toISOString());
    w.runSchedules();
    time.now = T(iso);
    return w.runSchedules();
  };
  return { auto, fire };
}

test('a created rule and an updated rule test the record as the whole write left it (Issue #2052)', () => {
  const { w, t } = demo();
  rule(w, t, { type: 'entity-created', where: [['Project.Tier', '=', 'Gold'], ['Due', '=', 'today']] }, [{ type: 'add-comment', text: 'born' }]);
  rule(w, t, { type: 'field-updated', field: 'Due', where: [['Due', '=', 'today'], ['Note', '=', 'go']] }, [{ type: 'add-comment', text: 'moved' }]);
  const gold = w.createEntity('Project', { name: 'gold', values: { Tier: 'Gold' } });
  const born = add(w, t, 'born', { Due: '2026-12-23', Project: gold.id });
  assert.deepEqual(hits(w, born), ['born'], 'the relation is set before the rule looks');
  assert.deepEqual(hits(w, add(w, t, 'late', { Due: '2026-12-24', Project: gold.id })), []);
  const row = add(w, t, 'row', { Due: '2026-12-20' });
  w.updateEntity(row.id, { Due: '2026-12-23', Note: 'go' });
  assert.deepEqual(hits(w, row), ['moved'], 'Note is written after Due in the same patch and still counts');
  w.updateEntity(row.id, { Due: '2026-12-26' });
  assert.deepEqual(hits(w, row), ['moved'], 'it matched before the write and not after');
});

test('rules on one event run in order, and a later filter sees what an earlier rule wrote (Issue #2052)', () => {
  const { w, t } = demo();
  rule(w, t, { type: 'state-changed', field: 'State', toState: 'Review' }, [{ type: 'set-field', field: 'Note', value: 'seen' }]);
  rule(w, t, { type: 'state-changed', field: 'State', toState: 'Review', where: [['Note', '=', 'seen']] });
  const row = add(w, t, 'row');
  w.setState(row.id, 'State', 'Review');
  assert.deepEqual(hits(w, row), ['hit']);
});

test('a write the filter turns away leaves no run on the rule or the record (Issue #2052)', () => {
  const { w, t } = demo();
  const auto = rule(w, t, { type: 'entity-created', where: [['Due', '=', 'no date']] });
  const dated = add(w, t, 'dated', { Due: '2026-12-23' });
  const health = w.readEntity(auto.id).fields;
  assert.deepEqual([health.Health, health['Last Run'] ?? null], ['No runs', null]);
  assert.equal(w.readEntity(dated.id).activity.some((a) => a.kind === 'automation-ran'), false);
  add(w, t, 'undated');
  assert.equal(w.readEntity(auto.id).fields.Health, 'Healthy');
});

test('When says a record trigger is filtered, and an empty clause filters nothing (Issue #2052)', () => {
  const { w, t } = demo();
  const where = [['Due', '=', 'today']];
  for (const [trigger, words] of [
    [{ type: 'entity-created', where }, 'A record is created in Backlog/Tasks, matching records only'],
    [{ type: 'field-updated', field: 'Due', where }, 'Due changes in Backlog/Tasks, matching records only'],
    [{ type: 'state-changed', field: 'State', where }, 'State moves in Backlog/Tasks, matching records only'],
    [{ type: 'state-changed', field: 'State', toState: 'Done', where: { or: where } }, 'State moves to Done in Backlog/Tasks, matching records only'],
    [{ type: 'entity-created', where: [] }, 'A record is created in Backlog/Tasks'],
    [{ type: 'schedule', cron: '0 9 * * *', where: [] }, 'Schedule 0 9 * * * UTC, every record in Backlog/Tasks'],
  ]) assert.equal(w.readEntity(rule(w, t, trigger).id).fields.When, words);
});

test('a rule on outside data refuses a filter by name and reads Setup incomplete (Issue #2052)', () => {
  const { w, t } = demo();
  const where = [['Due', '=', 'today']];
  const actions = [{ type: 'upsert-row', table: 'Backlog/Tasks', key: 'Name', fields: { Name: 'trigger.item.id' } }];
  const listener = { type: 'listener-changed', integration: 'Acme', url: 'https://api.acme.test/v1/tasks', key: 'id', where };
  for (const trigger of [{ type: 'webhook-inbound', key: 'id', where }, listener]) {
    assert.match(said(() => w.createAutomation(t.id, { name: 'x', trigger, actions })), new RegExp(`A ${trigger.type} trigger has no where clause: it fires on an item from outside, not on a record of the table`));
  }
  const row = w.createEntity('System/Workflows', { Name: 'By hand' });
  w.setDoc(row.id, JSON.stringify({ table: 'Backlog/Tasks', trigger: { type: 'webhook-inbound', key: 'id', where }, actions }), 'Script');
  const { fields } = w.readEntity(row.id);
  assert.equal(fields.State, 'Setup incomplete');
  assert.match(fields['Health Reason'], /webhook-inbound trigger has no where clause/);
});

test('a filter weave cannot read is refused when the rule is saved, on every trigger that takes one (Issue #2052)', () => {
  const { w, t } = demo();
  for (const trigger of [{ type: 'entity-created' }, { type: 'field-updated', field: 'Due' }, { type: 'state-changed', field: 'State' }, { type: 'schedule', cron: '0 9 * * *' }]) {
    const save = (where) => said(() => rule(w, t, { ...trigger, where }));
    assert.match(save([['Nope', '=', 1]]), /Field 'Nope' not found/);
    assert.match(save([['Due', '~', 'today']]), /Unknown operator '~'/, 'with no record in the table to try it on');
    assert.match(save('Due'), /where clause is a query filter/);
    assert.match(save([['Due']]), /two or three items/);
    assert.match(save([['Due', '=', 'overdue']]), /'overdue' is not a date or a date word/);
    assert.match(save([['Due', '<=', 'today']]), /goes with in, = and !=, not <=/);
  }
  assert.equal(w.listAutomations().length, 0);
});

test('a record trigger reads the words in the zone of whoever wrote, and in UTC without one (Issue #2052)', () => {
  const { w, t } = demo(EVENING);
  rule(w, t, { type: 'entity-created', where: [['Due', '=', 'today']] });
  rule(w, t, { type: 'field-updated', field: 'Note', where: [['Due', '=', 'today']] });
  rule(w, t, { type: 'state-changed', field: 'State', where: [['Due', '=', 'today']] });
  const near = add(w, t, 'near', { Due: '2026-12-23' }, { viewerZone: LA });
  assert.deepEqual(hits(w, near), ['hit'], 'still the 23rd in Los Angeles');
  w.updateEntity(near.id, { Note: 'x' }, { viewerZone: LA });
  w.setState(near.id, 'State', 'Review', { viewerZone: LA });
  assert.equal(hits(w, near).length, 3);
  w.updateEntity(near.id, { Note: 'y' });
  assert.equal(hits(w, near).length, 3, 'the 24th in UTC');
  assert.deepEqual(hits(w, add(w, t, 'utc', { Due: '2026-12-24' })), ['hit']);
});

test('a bulk edit over REST and a write over MCP carry the X-Weave-Zone header into the filter (Issue #2052)', async () => {
  const { w, t } = demo(EVENING);
  rule(w, t, { type: 'state-changed', field: 'State', where: [['Due', '=', 'today']] });
  const rows = ['bulk', 'plain', 'tool'].map((name) => add(w, t, name, { Due: '2026-12-23' }));
  await withServer(w, async ({ fetch }) => {
    const send = async (path, body, zone) => {
      const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(zone ? { 'X-Weave-Zone': zone } : {}) }, body: JSON.stringify(body) });
      assert.equal(res.status, 200, path);
      return res.json();
    };
    await send('/api/bulk', { ids: [rows[0].id], op: 'set', values: { State: 'Review' } }, LA);
    await send('/api/bulk', { ids: [rows[1].id], op: 'set', values: { State: 'Review' } });
    await send('/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_update_entity', arguments: { entity: rows[2].id, values: { State: 'Review' } } } }, LA);
  });
  assert.deepEqual(rows.map((e) => hits(w, e)), [['hit'], [], ['hit']]);
  assert.equal(w.viewerZone ?? null, null, 'the zone of one request never outlives it');
});

test('a schedule reads the words in its own zone, on the clock of the run (Feature #409)', () => {
  const { w, t, time } = demo();
  const rows = Object.fromEntries(['2026-12-22', '2026-12-23', '2026-12-24'].map((Due) => [Due, add(w, t, Due, { Due })]));
  const done = add(w, t, 'done', { Due: '2026-12-22', State: 'Done' });
  const where = [['Due', 'in', ['before today', 'today']], ['State', 'in', ['Open', 'In Progress']]];
  const { fire, auto } = nightly(w, t, time, where);
  assert.equal(fire('2026-12-24T02:00:10Z'), 1, 'six in the evening of the 23rd in Los Angeles');
  assert.deepEqual(Object.values(rows).map((e) => hits(w, e).length), [1, 1, 0]);
  assert.deepEqual(hits(w, done), []);
  assert.deepEqual(script(w, auto).trigger, { type: 'schedule', cron: '0 18 * * *', zone: LA, where });
  assert.equal(fire('2026-12-25T02:00:10Z'), 1);
  assert.deepEqual(Object.values(rows).map((e) => hits(w, e).length), [2, 2, 1], 'the day moved with the clock');
});

test('a run handed its own clock reads the day from that clock (Feature #409)', () => {
  const { w, t, time } = demo('2026-12-23T17:59:30Z');
  const row = add(w, t, 'row', { Due: '2026-12-23' });
  rule(w, t, { type: 'schedule', cron: '0 18 * * *', where: [['Due', '=', 'today'], ['Due', '=', '{{Today:iso}}']] });
  time.now = T('2026-12-30T00:00:00Z');
  assert.equal(w.runSchedules({ now: T('2026-12-23T18:00:10Z') }), 1);
  assert.deepEqual(hits(w, row), ['hit']);
});

for (const form of ['{{Today:iso}}', '{{Today}}', '{{ Today:iso }}']) {
  test(`a schedule fills ${form} in its filter with the day of the run in its zone (Issue #2051)`, () => {
    const { w, t, time } = demo();
    const rows = ['2026-01-05', '2026-12-23', '2026-12-24', null].map((Due) => add(w, t, String(Due), { Due }));
    const { fire, auto } = nightly(w, t, time, [['Due', '<=', form]]);
    assert.equal(w.readEntity(auto.id).fields.State, 'Ready');
    assert.equal(fire('2026-12-24T02:00:10Z'), 1);
    assert.deepEqual(rows.map((e) => hits(w, e).length), [1, 1, 0, 0], 'due by the 23rd in Los Angeles, and never the undated one');
    assert.deepEqual(script(w, auto).trigger.where, [['Due', '<=', form]], 'the Script keeps the placeholder');
    assert.equal(fire('2026-12-25T02:00:10Z'), 1);
    assert.deepEqual(rows.map((e) => hits(w, e).length), [2, 2, 1, 0]);
  });
}

test('a record trigger fills the placeholder too, in a list and a group, and on text it reads as it does in an action (Issue #2051)', () => {
  const { w, t } = demo(EVENING);
  rule(w, t, { type: 'entity-created', where: { or: [['Due', 'in', ['{{Today:iso}}', '2027-01-01']], ['Note', '=', 'on {{Today}}'], ['Note', '=', 'on {{Today:iso}}']] } });
  const made = (values) => hits(w, add(w, t, 'row', values, { viewerZone: LA })).length;
  assert.equal(made({ Due: '2026-12-23' }), 1);
  assert.equal(made({ Due: '2027-01-01' }), 1);
  assert.equal(made({ Due: '2026-12-24' }), 0);
  assert.equal(made({ Note: 'on Dec 23, 2026' }), 1);
  assert.equal(made({ Note: 'on 2026-12-23' }), 1);
  assert.equal(made({ Note: 'on Dec 24, 2026' }), 0);
});

test('renaming a field rewrites the filter of a record trigger, a two-part condition and a relation path included (Issue #2052)', () => {
  const { w, t } = demo();
  const auto = rule(w, t, { type: 'state-changed', field: 'State', where: [['Due', 'not-empty'], ['Due', 'in', ['today']], ['Project.Tier', '=', 'Gold']] });
  const timer = rule(w, t, { type: 'schedule', cron: '0 9 * * *', where: { or: [['Due', 'is-empty']] } });
  w.updateField(t.id, 'Due', { name: 'Deadline' });
  w.updateField('Project', 'Tier', { name: 'Level' });
  assert.deepEqual(script(w, auto).trigger.where, [['Deadline', 'not-empty'], ['Deadline', 'in', ['today']], ['Project.Level', '=', 'Gold']]);
  assert.deepEqual(script(w, timer).trigger.where, { or: [['Deadline', 'is-empty']] });
  assert.deepEqual(w.listAutomations().map((r) => r.state), ['Ready', 'Ready']);
  const gold = w.createEntity('Project', { name: 'gold', values: { Level: 'Gold' } });
  const row = add(w, t, 'row', { Deadline: '2026-12-23', Project: gold.id });
  w.setState(row.id, 'State', 'Review');
  assert.deepEqual(hits(w, row), ['hit']);
  assert.throws(() => w.updateField(t.id, 'Deadline', { name: 'Due.on' }), /filter path splits on '\.'/);
  assert.deepEqual(Object.keys(script(w, auto).trigger), ['type', 'field', 'where'], 'the filter reads after the event it narrows');
  assert.deepEqual(Object.keys(w.describeAutomations()[0].trigger), ['type', 'field', 'where']);
});

function mixed(clock) {
  const made = demo(clock);
  const { w, t } = made;
  const person = w.createTable({ space: 'Backlog', name: 'Person' });
  w.addField(person.id, { name: 'Seen', type: 'date' });
  const firm = w.createTable({ space: 'Backlog', name: 'Firm' });
  w.addRelation(t.id, { name: 'About', targetDbs: [person.id, firm.id] });
  return { ...made, ada: w.createEntity(person.id, { name: 'ada', values: { Seen: '2026-12-23' } }), acme: w.createEntity(firm.id, { name: 'acme' }) };
}

test('a filter that fails on one record marks the rule Failed and never the write that fired it (Issue #2052)', () => {
  const { w, t, ada, acme } = mixed();
  const auto = rule(w, t, { type: 'field-updated', field: 'Note', where: [['About.Seen', '=', 'today']] });
  const good = add(w, t, 'good', { About: ada.id });
  const bad = add(w, t, 'bad', { About: acme.id });
  w.updateEntity(good.id, { Note: 'x' });
  assert.deepEqual(hits(w, good), ['hit']);
  w.updateEntity(bad.id, { Note: 'x' });
  assert.equal(w.readEntity(bad.id).fields.Note, 'x', 'the write landed');
  assert.deepEqual(hits(w, bad), []);
  const { fields } = w.readEntity(auto.id);
  assert.equal(fields.Health, 'Failed');
  assert.match(fields['Health Reason'], /Field 'Seen' not found/);
  w.updateEntity(good.id, { Note: 'y' });
  assert.equal(w.readEntity(auto.id).fields.Health, 'Healthy', 'the next run that works clears it');
});

test('a schedule whose filter fails is one Failed run for its slot, and the rules after it still fire (Issue #2051)', () => {
  const { w, t, time, acme } = mixed('2026-12-23T17:59:30Z');
  const row = add(w, t, 'row', { About: acme.id });
  const timer = (where) => rule(w, t, { type: 'schedule', cron: '0 18 * * *', where });
  const broken = timer([['About.Seen', '=', 'today']]);
  timer([['Due', '=', 'no date']]);
  time.now = T('2026-12-23T18:00:10Z');
  assert.equal(w.runSchedules(), 2);
  assert.deepEqual(hits(w, row), ['hit']);
  const { fields } = w.readEntity(broken.id);
  assert.equal(fields.Health, 'Failed');
  assert.match(fields['Health Reason'], /Field 'Seen' not found/);
  time.now = T('2026-12-23T18:01:10Z');
  assert.equal(w.runSchedules(), 0, 'the slot is spent, so the next tick does not try it again');
});

test('a build spec and the MCP tool keep the filter, and a held rule that filters differently is reported (Issue #2052)', () => {
  const { w } = demo();
  const where = [['Due', 'in', ['before today', 'today']]];
  const made = dispatchTool(w, 'weave_create_automation', { db: 'Backlog/Tasks', name: 'Due now', trigger: { type: 'entity-created', where }, actions: hit });
  assert.deepEqual(made.trigger.where, where);
  assert.deepEqual(Object.keys(dispatchTool(w, 'weave_automations', { action: 'get', automation: 'Due now' }).trigger), ['type', 'where']);
  const spec = (trigger) => ({ spaces: [{ name: 'Backlog', tables: [{ name: 'Tasks', automations: [{ name: 'Due now', trigger, actions: hit }] }] }] });
  assert.deepEqual(w.build(spec({ type: 'entity-created', where })).ignored, []);
  assert.deepEqual(w.build(spec({ type: 'entity-created' })).ignored.map((x) => x.keys), [['trigger']]);
});

test('renaming a state or an option rewrites the value in a rule filter, through a relation path too, and rolling the change back puts it back (Issue #2057)', () => {
  const { w, t } = demo();
  const states = () => w.getField(t.id, 'State').config.states.map((s) => ({ ...s }));
  const moved = rule(w, t, { type: 'state-changed', field: 'State', where: [['State', 'in', ['Review']], ['Tags', '=', 'agent'], ['Project.Tier', '=', 'Gold']] });
  const timer = rule(w, t, { type: 'schedule', cron: '0 9 * * *', where: { or: [['State', '=', 'Open'], ['Note', '=', 'Review']] } });
  w.updateField(t.id, 'State', { config: { states: states().map((s) => (s.name === 'Review' ? { ...s, name: 'Checking' } : s.name === 'Open' ? { ...s, name: 'To do' } : s)) } });
  w.updateField(t.id, 'Tags', { config: { options: w.getField(t.id, 'Tags').config.options.map((o) => (o.name === 'agent' ? { ...o, name: 'bot' } : o)) } });
  w.updateField('Project', 'Tier', { config: { options: w.getField('Project', 'Tier').config.options.map((o) => (o.name === 'Gold' ? { ...o, name: 'Gilt' } : o)) } });
  assert.deepEqual(script(w, moved).trigger.where, [['State', 'in', ['Checking']], ['Tags', '=', 'bot'], ['Project.Tier', '=', 'Gilt']]);
  assert.deepEqual(script(w, timer).trigger.where, { or: [['State', '=', 'To do'], ['Note', '=', 'Review']] }, 'a text field that holds the old name is left alone');
  assert.deepEqual(w.listAutomations().map((r) => r.state), ['Ready', 'Ready']);
  const gilt = w.createEntity('Project', { name: 'gilt', values: { Tier: 'Gilt' } });
  const row = add(w, t, 'row', { Tags: ['bot'], Project: gilt.id });
  w.setState(row.id, 'State', 'Checking');
  assert.deepEqual(hits(w, row), ['hit'], 'the next move fires the rule');
  const tier = w.getField('Project', 'Tier');
  w.rollbackFieldConfig(w.fieldChangeSince('Project', tier.id, 0).id, { via: 'undo' });
  assert.deepEqual(script(w, moved).trigger.where[2], ['Project.Tier', '=', 'Gold']);
});

test('swapping two state names swaps them in a filter, and a rename with the field rename rewrites both (Issue #2057)', () => {
  const { w, t } = demo();
  const auto = rule(w, t, { type: 'entity-created', where: [['State', 'in', ['Open', 'Done']]] });
  const swap = { Open: 'Done', Done: 'Open' };
  w.updateField(t.id, 'State', { name: 'Stage', config: { states: w.getField(t.id, 'State').config.states.map((s) => ({ ...s, name: swap[s.name] ?? s.name })) } });
  assert.deepEqual(script(w, auto).trigger.where, [['Stage', 'in', ['Done', 'Open']]]);
});
