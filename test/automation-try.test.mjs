import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { withViewers } from '../src/access.js';
import { receiver } from './lib/receiver.mjs';
import { tempDir } from './lib/temp.mjs';

process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
const { Weave } = await import('../src/engine.js');
const { createWorkspaceHub } = await import('../src/server.js');
const { client } = await import('./lib/fixtures.mjs');

const STATES = [{ name: 'Open', default: true }, { name: 'Done', category: 'done' }];
const DONE = { type: 'state-changed', field: 'Status', toState: 'Done' };
const NIGHTLY = { type: 'schedule', cron: '0 9 * * *', zone: 'America/Los_Angeles', where: [['Status', '!=', 'Done']] };
const STAMP = { type: 'set-field', field: 'Done on', value: '{{Today:iso}}' };

function demo({ path } = {}) {
  const w = new Weave({ actor: 'kara', path, keystorePath: join(tempDir('weave-try-ks-'), 'keystore.json') });
  w.now = () => new Date('2026-12-23T18:30:00Z');
  w.createSpace({ name: 'Ops' });
  const person = w.createTable({ space: 'Ops', name: 'Person' });
  w.createEntity(person.id, { Name: 'Kim' });
  const t = w.createTable({ space: 'Ops', name: 'Task' });
  w.addField(t.id, { name: 'Status', type: 'workflow', config: { states: STATES } });
  w.addField(t.id, { name: 'Done on', type: 'date' });
  w.addField(t.id, { name: 'Notes', type: 'text' });
  w.addField(t.id, { name: 'Account', type: 'text' });
  w.addField(t.id, { name: 'Size', type: 'select', config: { options: ['Small', 'Large'] } });
  w.addField(t.id, { name: 'Points', type: 'number' });
  w.addField(t.id, { name: 'Flag', type: 'checkbox' });
  w.addRelation(t.id, { name: 'Owner', targetDb: person.id, cardinality: 'many-to-one' });
  const bill = w.createTable({ space: 'Ops', name: 'Account' });
  w.addField(bill.id, { name: 'Ref', type: 'text' });
  w.addField(bill.id, { name: 'Plan', type: 'text' });
  return { w, t, bill, person };
}
const spec = (trigger, ...actions) => ({ table: 'Ops/Task', trigger, actions });
const seen = (w, e) => ({ id: e.id, publicId: e.publicId, name: w.entityName(e) });
const trySpec = (w, rule, extra = {}) => w.tryAutomation(null, { spec: rule, ...extra });
const steps = (r) => r.steps.map((s) => s.say);

test('a dry run answers when the rule runs next, the records it matches and what each step would write (Feature #409)', () => {
  const { w, t } = demo();
  const [a, b, done] = ['A', 'B', 'C'].map((Name) => w.createEntity(t.id, { Name }));
  w.updateEntity(done.id, { Status: 'Done' });
  w.updateEntity(b.id, { 'Done on': '2026-12-01' });
  const auto = w.createAutomation(t.id, { name: 'Nightly', trigger: NIGHTLY, actions: [STAMP, { type: 'add-comment', text: 'Closed {{Name}}' }] });
  assert.deepEqual(w.tryAutomation(auto.id), {
    automation: auto.id,
    state: 'Ready',
    trigger: { type: 'schedule', next: '2026-12-24T17:00:00.000Z' },
    records: { total: 3, matched: 2, sample: [seen(w, a), seen(w, b)] },
    steps: [
      { step: 1, type: 'set-field', say: 'Set Done on to 2026-12-23', records: 2, writes: [{ id: a.id, field: 'Done on', from: null, to: '2026-12-23' }, { id: b.id, field: 'Done on', from: '2026-12-01', to: '2026-12-23' }] },
      { step: 2, type: 'add-comment', say: 'Add a comment to each record, such as: Closed A', records: 2, writes: [{ id: a.id, field: 'Comments', from: null, to: 'Closed A' }, { id: b.id, field: 'Comments', from: null, to: 'Closed B' }] },
    ],
    email: null,
  });
  assert.equal(w.tryAutomation('Nightly').automation, auto.id, 'a saved workflow is named as everywhere else');
  w.updateAutomation(auto.id, { enabled: false });
  assert.equal(w.tryAutomation(auto.id).records.matched, 2, 'Off or On makes no difference');
});

test('a dry run writes, sends, logs and stamps nothing, in memory or on disk (Feature #409)', async () => {
  const hook = await receiver();
  const path = join(tempDir('weave-try-'), 'ops.db');
  try {
    const { w, t, bill } = demo({ path });
    w.createEntity(t.id, { Name: 'A', Account: 'acme' });
    w.createEntity(bill.id, { Name: 'Acme', Ref: 'acme' });
    const actions = [
      STAMP, { type: 'set-field', field: 'Status', value: 'Done' }, { type: 'set-field', field: 'Owner', value: 'Kim' }, { type: 'append-doc', text: 'More' }, { type: 'add-comment', text: 'Hi' },
      { type: 'upsert-row', table: 'Ops/Account', key: 'Ref', fields: { Ref: 'row.Account', Plan: 'row.Name' } },
      { type: 'upsert-row', table: 'Ops/Account', key: 'Ref', fields: { Ref: 'row.Name', Name: 'row.Name' } },
      { type: 'webhook', url: `${hook.base}/hook` }, { type: 'http-request', url: `${hook.base}/api` }, { type: 'start-run', name: 'Review {{Name}}', recipient: 'owner@example.com' },
    ];
    const auto = w.createAutomation(t.id, { name: 'Everything', trigger: { type: 'entity-created' }, actions, enabled: false });
    const other = new Weave({ path, keystorePath: w.keystorePath });
    const before = { state: JSON.stringify(w.state), audit: w.listAudit({ limit: 500 }).length, undo: w.listUndo({ limit: 200 }).length };
    const writes = [];
    for (const verb of ['save', 'batch', 'audit', 'pushUndo', 'pushDocRevision']) {
      const real = w.store[verb].bind(w.store);
      w.store[verb] = (...args) => { writes.push(verb); return real(...args); };
    }
    for (const r of [w.tryAutomation(auto.id), trySpec(w, spec(NIGHTLY, ...actions)), trySpec(w, spec(DONE)), trySpec(w, spec({ type: 'webhook-inbound' }, { type: 'start-run' }))]) assert.ok(r.records);
    await w.automationsSettled();
    assert.deepEqual(writes, [], 'the store is never written');
    assert.equal(JSON.stringify(w.state), before.state);
    assert.deepEqual([w.listAudit({ limit: 500 }).length, w.listUndo({ limit: 200 }).length], [before.audit, before.undo]);
    assert.equal(other.maybeRefresh(), false, 'another process sees no commit');
    assert.deepEqual(hook.seen, []);
    assert.deepEqual(w.automationRuns(auto.id), []);
    assert.deepEqual([w.listRuns(), w.pendingDeliveries()], [[], []]);
    assert.equal(w.readEntity(auto.id).fields.Health, 'No runs');
    w.store.close();
    other.store.close();
  } finally { await hook.close(); }
});

test('a rule that is not saved is tried as sent, and one that is unfinished answers its problem beside what it can (Feature #409)', () => {
  const { w, t } = demo();
  const a = w.createEntity(t.id, { Name: 'A' });
  w.updateEntity(w.createEntity(t.id, { Name: 'B' }).id, { Status: 'Done' });
  const ready = trySpec(w, spec(NIGHTLY, STAMP));
  assert.equal(ready.automation, null);
  assert.equal(ready.state, 'Ready');
  assert.ok(!('problem' in ready));

  const picked = { trigger: { type: 'schedule', next: '2026-12-24T17:00:00.000Z' }, records: { total: 2, matched: 1, sample: [seen(w, a)] }, steps: [], email: null };
  const noStep = trySpec(w, spec(NIGHTLY));
  assert.match(noStep.problem, /at least one action/);
  assert.deepEqual(noStep, { automation: null, state: 'Setup incomplete', problem: noStep.problem, ...picked });
  const badStep = trySpec(w, spec(NIGHTLY, STAMP, { type: 'set-field', field: 'Nope', value: 1 }));
  assert.match(badStep.problem, /Nope/);
  assert.deepEqual(badStep, { ...noStep, problem: badStep.problem });

  const noTrigger = trySpec(w, { table: 'Ops/Task' });
  assert.deepEqual(noTrigger, { automation: null, state: 'Setup incomplete', problem: noTrigger.problem, trigger: null, records: { total: 2, matched: null, sample: null }, steps: [], email: null });
  assert.match(noTrigger.problem, /trigger/);
  assert.deepEqual(trySpec(w, spec({ type: 'schedule', cron: 'soon' }, STAMP)).records, { total: 2, matched: null, sample: null });
  for (const broken of [{}, { table: 'Nowhere' }, 'not a rule', []]) {
    const r = trySpec(w, broken);
    assert.equal(r.state, 'Setup incomplete');
    assert.deepEqual([r.trigger, r.records, r.steps], [null, { total: null, matched: null, sample: null }, []], JSON.stringify(broken));
  }

  const row = w.createEntity(w.getTable('System/Workflows').id, { Name: 'By hand' });
  assert.match(w.tryAutomation(row.id).problem, /Script is empty/);
  w.setDoc(row.id, JSON.stringify(spec(NIGHTLY)), 'Script');
  assert.deepEqual(w.tryAutomation(row.id), { ...noStep, automation: row.id }, 'a saved draft answers the same');
});

test('try takes a saved workflow or a spec, never both and never neither (Feature #409)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, { name: 'Nightly', trigger: NIGHTLY, actions: [STAMP] });
  assert.throws(() => w.tryAutomation(auto.id, { spec: spec(DONE, STAMP) }), (e) => e.code === 'invalid' && /not both/.test(e.message));
  assert.throws(() => w.tryAutomation(), (e) => e.code === 'invalid' && /spec/.test(e.message));
  assert.throws(() => w.tryAutomation('Nobody'), { code: 'not-found' });
});

test('matched counts what the where clause admits, and equals the table when there is none (Feature #409)', () => {
  const { w, t } = demo();
  const rows = Array.from({ length: 60 }, (_, i) => w.createEntity(t.id, { Name: `T${i}` }));
  w.deleteEntity(rows[0].id);
  const { where, ...all } = NIGHTLY;
  const every = trySpec(w, spec(all, STAMP));
  assert.deepEqual([every.records.total, every.records.matched, every.records.sample.length], [59, 59, 50]);
  assert.deepEqual([every.steps[0].records, every.steps[0].writes.length], [59, 50], 'every matched record is counted, fifty are shown');
  const none = trySpec(w, spec({ ...all, where: [['Name', '=', 'Nobody']] }, STAMP, { type: 'add-comment', text: 'Hi {{Name}}' }));
  assert.deepEqual(none.records, { total: 59, matched: 0, sample: [] });
  assert.deepEqual(none.steps, [
    { step: 1, type: 'set-field', say: 'Set Done on to 2026-12-23', records: 0, writes: [] },
    { step: 2, type: 'add-comment', say: 'Add a comment: Hi {{Name}}', records: 0, writes: [] },
  ]);
  const record = trySpec(w, spec(DONE, STAMP));
  assert.deepEqual([record.records.total, record.records.matched, record.steps[0].records], [59, 59, 1], 'a record trigger runs on one record');
});

test('a record trigger is tried on the newest record it could fire on, read as if it had just fired (Feature #409)', () => {
  const { w, t } = demo();
  const empty = trySpec(w, spec(DONE, STAMP));
  assert.deepEqual(empty.records, { total: 0, matched: 0, sample: [] });
  assert.deepEqual(empty.steps.map((s) => [s.say, s.records, s.writes]), [['Set Done on to 2026-12-23', 0, []]]);
  const [a, b, c] = ['A', 'B', 'C'].map((Name) => w.createEntity(t.id, { Name }));
  w.setState(c.id, 'Status', 'Done');
  const note = { type: 'add-comment', text: '{{Name}} is {{Status}}' };
  const moved = trySpec(w, spec(DONE, note));
  assert.deepEqual(moved.records.sample, [seen(w, b)], 'C is Done already, so it cannot move there');
  assert.equal(moved.steps[0].writes[0].to, 'B is Done', 'a real run reads the state the record moved to');
  assert.equal(w.readEntity(b.id).fields.Status, 'Open');
  assert.deepEqual(trySpec(w, spec({ type: 'entity-created' }, note)).records.sample, [seen(w, c)]);
  assert.deepEqual(trySpec(w, spec({ type: 'field-updated', field: 'Notes' }, note)).records.sample, [seen(w, c)]);
  assert.deepEqual(trySpec(w, spec(DONE, note), { record: a.id }).records.sample, [seen(w, a)]);
  assert.deepEqual(trySpec(w, spec(DONE, note), { record: `Task#${a.publicId}` }).records.sample, [seen(w, a)]);
  for (const e of [a, b]) w.setState(e.id, 'Status', 'Done');
  assert.deepEqual(trySpec(w, spec(DONE, note)).records.sample, [seen(w, c)], 'with every record there already, the newest stands in');
});

test('the where clause of a record trigger picks the record tried, read as the trigger would leave it (Feature #409)', () => {
  const { w, t } = demo();
  const [big, small, last] = [['Big', 'Large'], ['Small', 'Small'], ['Last', 'Small']].map(([Name, Size]) => w.createEntity(t.id, { Name, Size }));
  const note = { type: 'add-comment', text: '{{Name}}' };
  const large = trySpec(w, spec({ ...DONE, where: [['Size', '=', 'Large'], ['Status', '=', 'Done']] }, note));
  assert.deepEqual(large.records, { total: 3, matched: 0, sample: [seen(w, big)] }, 'none is Done now, and Big matches once it is');
  assert.equal(large.steps[0].say, 'Add a comment: Big');
  assert.deepEqual(trySpec(w, spec({ type: 'entity-created', where: [['Size', '=', 'Small']] }, note)).records, { total: 3, matched: 2, sample: [seen(w, last)] });
  assert.deepEqual(trySpec(w, spec({ type: 'entity-created', where: [['Name', '=', 'Nobody']] }, note)).records, { total: 3, matched: 0, sample: [] });
  assert.throws(() => trySpec(w, spec({ type: 'entity-created', where: [['Size', '=', 'Large']] }, note), { record: small.id }), (e) => e.code === 'invalid' && /outside the where clause/.test(e.message));
});

test('a schedule filtered by date words tries, runs by hand and runs on its cron on the same records (Feature #409)', () => {
  const { w, t } = demo();
  const time = { now: new Date('2026-12-24T01:59:30Z') };
  w.now = () => time.now;
  const due = (Name, day) => w.createEntity(t.id, { Name, 'Done on': day });
  const [late, today] = [due('Late', '2026-12-01'), due('Today', '2026-12-23')];
  due('Tomorrow', '2026-12-24');
  due('Undated', null);
  const trigger = { type: 'schedule', cron: '0 18 * * *', zone: 'America/Los_Angeles', where: [['Done on', 'in', ['before today', 'today']]] };
  const actions = [{ type: 'add-comment', text: 'Due {{Today:iso}}' }];
  const auto = w.createAutomation(t.id, { name: 'Chase', trigger, actions });
  w.runSchedules();
  time.now = new Date('2026-12-24T02:00:10Z');
  const tried = w.tryAutomation(auto.id);
  assert.deepEqual(tried.records, { total: 4, matched: 2, sample: [seen(w, late), seen(w, today)] }, 'it is still the 23rd where the schedule lives');
  assert.deepEqual(trySpec(w, spec(trigger, ...actions)).records, tried.records);
  assert.deepEqual(w.runAutomation(auto.id).records.sample, tried.records.sample);
  time.now = new Date('2026-12-25T02:00:10Z');
  const eve = w.tryAutomation(auto.id).records;
  assert.equal(eve.matched, 3, 'a day later the next one is due');
  assert.equal(w.runSchedules(), 1);
  const [cron, hand] = w.automationRuns(auto.id);
  assert.deepEqual([cron.by, hand.by], ['schedule', 'manual']);
  assert.deepEqual(cron.records.sample, eve.sample);
  const placeholder = { ...trigger, where: [['Done on', '=', '{{Today}}']] };
  assert.deepEqual(trySpec(w, spec(placeholder, ...actions)).records.sample.map((x) => x.name), ['Tomorrow'], 'a placeholder reads the same day');
});

test('a filter that fails on a record is the problem of a dry run and a failed run in the log (Feature #409)', () => {
  const { w, t, person, bill } = demo();
  w.addField(person.id, { name: 'Seen', type: 'date' });
  w.addRelation(t.id, { name: 'About', targetDbs: [person.id, bill.id] });
  const acme = w.createEntity(bill.id, { Name: 'Acme' });
  const row = w.createEntity(t.id, { Name: 'A', About: acme.id });
  const where = [['About.Seen', '=', 'today']];
  const auto = w.createAutomation(t.id, { name: 'Broken', trigger: { type: 'schedule', cron: '40 18 * * *', where }, actions: [STAMP] });
  const tried = w.tryAutomation(auto.id);
  assert.match(tried.problem, /Field 'Seen' not found/);
  assert.deepEqual(tried, { automation: auto.id, state: 'Setup incomplete', problem: tried.problem, trigger: tried.trigger, records: { total: 1, matched: null, sample: null }, steps: [], email: null });
  assert.match(trySpec(w, spec({ type: 'entity-created', where }, STAMP), { record: row.id }).problem, /Field 'Seen' not found/);
  assert.equal(w.readEntity(auto.id).fields.Health, 'No runs', 'only a real run stamps it');
  w.now = () => new Date('2026-12-23T18:39:30Z');
  w.runSchedules();
  w.now = () => new Date('2026-12-23T18:40:10Z');
  w.runSchedules();
  const [run] = w.automationRuns(auto.id);
  assert.deepEqual({ ...run, id: 0 }, { id: 0, at: '2026-12-23T18:40:10.000Z', by: 'schedule', outcome: 'failed', records: { count: 0, sample: [] }, failed: { step: null, type: null, error: tried.problem }, email: null });
  assert.throws(() => w.runAutomation(auto.id), /Field 'Seen' not found/);
});

test('a record is named only where a rule runs on one, and only from its own table (Feature #409)', () => {
  const { w, t, bill } = demo();
  const a = w.createEntity(t.id, { Name: 'A' });
  const other = w.createEntity(bill.id, { Name: 'Acme' });
  const hook = { type: 'webhook-inbound' };
  assert.throws(() => trySpec(w, spec(NIGHTLY, STAMP), { record: a.id }), (e) => e.code === 'invalid' && /schedule/.test(e.message));
  assert.throws(() => trySpec(w, spec(hook, { type: 'start-run' }), { record: a.id }), { code: 'invalid' });
  assert.throws(() => trySpec(w, spec(DONE, STAMP), { record: other.id }), { code: 'not-found' });
  w.deleteEntity(a.id);
  assert.throws(() => trySpec(w, spec(DONE, STAMP), { record: a.id }), { code: 'not-found' });
  const posted = trySpec(w, spec(hook, { type: 'upsert-row', table: 'Ops/Account', key: 'Ref', fields: { Ref: 'trigger.body.id' } }));
  assert.deepEqual(posted.records.sample, []);
  assert.deepEqual(posted.steps, [{ step: 1, type: 'upsert-row', say: 'Create or update a record in Ops/Account by Ref', records: 0, writes: [] }]);
});

test('set-field shows plain values: an option, a state and a linked record by name, a number as a number, and only what changes (Feature #409)', () => {
  const { w, t } = demo();
  const a = w.createEntity(t.id, { Name: 'A', Notes: 'old', Points: 3 });
  const set = (field, value) => ({ type: 'set-field', field, value });
  const r = trySpec(w, spec({ type: 'entity-created' }, set('Size', 'large'), set('Status', 'done'), set('Owner', 'Kim'), set('Points', 5), set('Flag', true), set('Notes', ''), set('Notes', '{{Size}} for {{Owner}}'), set('Points', 5)));
  assert.deepEqual(steps(r), ['Set Size to Large', 'Set Status to Done', 'Set Owner to Kim', 'Set Points to 5', 'Set Flag to true', 'Clear Notes', 'Set Notes to Large for Kim', 'Set Points to 5']);
  assert.deepEqual(r.steps.map((s) => s.writes.map(({ id, field, ...x }) => [x.from, x.to])), [
    [[null, 'Large']], [['Open', 'Done']], [[null, 'Kim']], [[3, 5]], [[false, true]], [['old', null]], [[null, 'Large for Kim']], [],
  ], 'a later step reads what an earlier one set, and a value already there is no write');
  assert.ok(r.steps.every((s) => s.records === 1));
  assert.equal(r.steps[0].writes[0].id, a.id);
});

test('a document step and a comment show the text they add, and long text is cut (Feature #409)', () => {
  const { w, t } = demo();
  const a = w.createEntity(t.id, { Name: 'A' });
  w.setDoc(a.id, 'Before');
  const r = trySpec(w, spec({ type: 'entity-created' }, { type: 'append-doc', text: 'Seen on {{Today:iso}}' }, { type: 'add-comment', text: `${'long '.repeat(100)}` }));
  assert.equal(r.steps[0].say, 'Add to Description: Seen on 2026-12-23');
  assert.deepEqual(r.steps[0].writes, [{ id: a.id, field: 'Description', from: null, to: 'Seen on 2026-12-23' }]);
  assert.ok(r.steps[1].writes[0].to.length <= 201);
  assert.match(r.steps[1].say, /^Add a comment: long long/);
});

test('an upsert whose record would have no name says a record, with no gap where the name goes (Issue #2203)', () => {
  const { w, t, bill } = demo();
  w.createEntity(t.id, { Name: 'First', Account: 'AC-1' });
  const upsert = { type: 'upsert-row', table: 'Ops/Account', key: 'Ref', fields: { Ref: 'row.Account' } };
  const say = () => steps(trySpec(w, spec({ type: 'entity-created' }, upsert)))[0];
  assert.equal(say(), 'Create a record in Ops/Account');
  w.createEntity(bill.id, { Ref: 'AC-1' });
  assert.equal(say(), 'Update a record in Ops/Account');
});

test('an upsert says whether it creates or updates, and shows the fields that change on the record it finds (Feature #409)', () => {
  const { w, t, bill } = demo();
  const upsert = { type: 'upsert-row', table: 'Ops/Account', key: 'Ref', fields: { Ref: 'row.Account', Name: 'row.Name', Plan: 'row.Notes' } };
  const acme = w.createEntity(bill.id, { Name: 'Acme', Ref: 'acme', Plan: 'free' });
  const a = w.createEntity(t.id, { Name: 'Acme', Account: 'acme', Notes: 'paid' });
  const one = trySpec(w, spec({ type: 'entity-created' }, upsert, { type: 'add-comment', text: 'Account#{{steps.1.publicId}} {{steps.1.name}}' }));
  assert.equal(one.steps[0].say, 'Update Acme in Ops/Account');
  assert.deepEqual(one.steps[0].writes, [{ id: acme.id, field: 'Plan', from: 'free', to: 'paid' }]);
  assert.equal(one.steps[1].say, `Add a comment: Account#${acme.publicId} Acme`);
  w.createEntity(t.id, { Name: 'Beta', Account: 'beta' });
  const fresh = trySpec(w, spec({ type: 'entity-created' }, upsert, { type: 'add-comment', text: 'Account#{{steps.1.publicId}} {{steps.1.name}}' }));
  assert.equal(fresh.steps[0].say, 'Create Beta in Ops/Account');
  assert.deepEqual(fresh.steps[0].writes, [{ id: null, field: 'Ref', from: null, to: 'beta' }, { id: null, field: 'Name', from: null, to: 'Beta' }]);
  assert.equal(fresh.steps[1].say, 'Add a comment: Account#{{steps.1.publicId}} Beta', 'the number is not known before the record is made');
  w.createEntity(t.id, { Name: 'Beta again', Account: 'beta' });
  const many = trySpec(w, spec({ ...NIGHTLY, where: undefined }, upsert));
  assert.equal(many.steps[0].say, 'Create 1 record and update 1 in Ops/Account');
  assert.deepEqual(many.steps[0].writes.at(-1), { id: null, field: 'Name', from: 'Beta', to: 'Beta again' }, 'the second Beta updates the record the first one makes');
  assert.equal(w.readEntity(a.id).comments.length, 0);
  assert.equal(w.listEntities(bill.id).length, 1);
});

test('a step that calls out is named and never sent, and what only its answer holds stays a placeholder (Feature #409)', async () => {
  const hook = await receiver();
  try {
    const { w, t } = demo();
    const a = w.createEntity(t.id, { Name: 'A' });
    const r = trySpec(w, spec(
      { type: 'entity-created' },
      { type: 'http-request', url: `${hook.base}/items`, body: { name: '{{Name}}' }, response: { Account: 'id' } },
      { type: 'set-field', field: 'Done on', value: '{{steps.1.body.due}}' },
      { type: 'add-comment', text: '{{Name}}: {{steps.1.body.ts}}' },
      { type: 'upsert-row', table: 'Ops/Account', key: 'Ref', fields: { Ref: 'steps.1.body.id' } },
      { type: 'webhook', url: `${hook.base}/hook` },
      { type: 'start-run', name: 'Review {{Name}}' },
      { type: 'update-run', run: '{{steps.6.id}}', status: 'running' },
    ));
    const host = `127.0.0.1:${hook.port}`;
    assert.deepEqual(steps(r), [
      `Send a POST request to ${host}, then write its answer to Account`,
      'Set Done on to {{steps.1.body.due}}',
      'Add a comment: A: {{steps.1.body.ts}}',
      'Create or update a record in Ops/Account by Ref',
      `Post to ${host}`,
      'Start an external run named Review A',
      'Mark the external run running',
    ]);
    assert.ok(!('failed' in r), 'a value that is not known yet is not a failure');
    assert.deepEqual(r.steps[1].writes, [{ id: a.id, field: 'Done on', from: null, to: '{{steps.1.body.due}}' }]);
    assert.deepEqual(r.steps.map((s) => 'writes' in s), [false, true, true, true, false, false, false]);
    assert.deepEqual(hook.seen, []);
  } finally { await hook.close(); }
});

test('a step that would fail says so with the step, its type and the reason, and nothing after it is tried (Feature #409)', () => {
  const { w, t, bill } = demo();
  w.updateField(bill.id, 'Plan', { config: { required: true } });
  const rows = ['A', 'B', 'C'].map((Name) => w.createEntity(t.id, { Name, Notes: Name === 'B' ? 'soon' : '2026-12-30' }));
  const r = trySpec(w, spec({ type: 'schedule', cron: '0 9 * * *' }, { type: 'set-field', field: 'Flag', value: true }, { type: 'set-field', field: 'Done on', value: '{{Notes}}' }, { type: 'add-comment', text: 'hi' }));
  assert.equal(r.state, 'Ready');
  assert.deepEqual([r.failed.step, r.failed.type], [2, 'set-field']);
  assert.match(r.failed.error, /Done on.*not a valid date/);
  assert.deepEqual(r.steps.map((s) => s.records), [2, 1, 1], 'how many records each step finished on');
  assert.deepEqual(r.steps[1].writes.map((x) => x.id), [rows[0].id]);
  const refused = trySpec(w, spec({ type: 'entity-created' }, { type: 'upsert-row', table: 'Ops/Account', key: 'Ref', fields: { Ref: 'row.Name' } }));
  assert.match(refused.failed.error, /'Plan' is required on Ops\/Account/, 'a record that could not be made');
  const keyless = trySpec(w, spec({ type: 'entity-created' }, { type: 'upsert-row', table: 'Ops/Account', key: 'Ref', fields: { Ref: 'row.Account' } }));
  assert.match(keyless.failed.error, /no value for the key field 'Ref'/);
  const gone = trySpec(w, spec({ type: 'entity-created' }, { type: 'set-field', field: 'Owner', value: '{{Name}}' }));
  assert.match(gone.failed.error, /no Person record named 'C'/);
});

test('Today reads the zone of the schedule, and of the caller for a rule a record fires (Feature #409)', () => {
  const { w, t } = demo();
  w.now = () => new Date('2026-12-24T03:00:00Z');
  w.createEntity(t.id, { Name: 'A' });
  assert.equal(trySpec(w, spec(NIGHTLY, STAMP)).steps[0].say, 'Set Done on to 2026-12-23');
  assert.equal(trySpec(w, spec(DONE, STAMP), { viewerZone: 'America/Los_Angeles' }).steps[0].say, 'Set Done on to 2026-12-23');
  assert.equal(trySpec(w, spec(DONE, STAMP)).steps[0].say, 'Set Done on to 2026-12-24');
});

test('a dry run shows a caller nothing they could not already read (Feature #409)', () => {
  const { w, t } = demo();
  w.createSpace({ name: 'Sales' });
  const deal = w.createTable({ space: 'Sales', name: 'Deal' });
  w.addField(deal.id, { name: 'Ref', type: 'text' });
  w.addField(deal.id, { name: 'Terms', type: 'text' });
  w.addRelation(t.id, { name: 'Deal', targetDb: deal.id, cardinality: 'many-to-one' });
  w.addField(t.id, { name: 'Deal Terms', type: 'lookup', config: { relationField: 'Deal', targetField: 'Terms' } });
  w.createEntity(deal.id, { Name: 'Acme secret', Ref: 'A', Terms: 'half price' });
  const a = w.createEntity(t.id, { Name: 'A', Deal: 'Acme secret' });
  const upsert = { type: 'upsert-row', table: 'Sales/Deal', key: 'Ref', fields: { Ref: 'row.Name', Terms: 'row.Notes' } };
  const leaky = spec({ type: 'entity-created' }, { type: 'add-comment', text: '{{Deal}} {{Deal Terms}}' }, { type: 'set-field', field: 'Notes', value: '{{Deal}}' });
  const saved = w.createAutomation(t.id, { name: 'Copy the deal', ...leaky, actions: [...leaky.actions, upsert] });
  const closed = w.createAutomation(deal.id, { name: 'Deals only', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'hi' }] });
  w.updateSpace('Sales', { access: 'private' });
  const as = (role, fn) => withViewers({ of: () => ({ accountId: 'someone', role }) }, fn);
  assert.match(JSON.stringify(as('architect', () => trySpec(w, leaky))), /Acme secret half price/);
  for (const r of [as('editor', () => trySpec(w, leaky)), as('editor', () => w.tryAutomation(saved.id))]) {
    assert.deepEqual(r.records.sample, [seen(w, a)]);
    assert.ok(!/Acme secret|half price/.test(JSON.stringify(r)), JSON.stringify(r));
  }
  assert.deepEqual(as('editor', () => w.tryAutomation(saved.id)).steps[2], { step: 3, type: 'upsert-row', say: 'Create or update a record in Sales/Deal by Ref', records: 1, writes: [] });
  assert.throws(() => as('editor', () => w.tryAutomation(closed.id)), { code: 'not-found' });
  assert.match(as('editor', () => trySpec(w, { ...leaky, table: 'Sales/Deal' })).problem, /not found/);
  const users = spec({ type: 'entity-created' }, { type: 'upsert-row', table: 'System/Tables', key: 'Name', fields: { Name: 'row.Name', Description: 'row.Notes' } });
  assert.deepEqual(as('editor', () => trySpec(w, users)).steps[0], { step: 1, type: 'upsert-row', say: 'Create or update a record in System/Tables by Name', records: 1, writes: [] }, 'a system table is named and never looked into');
});

test('a dry run by a token held to one space is no write in the audit log, and a run is one (Feature #409)', async () => {
  const { w, t } = demo();
  w.updateWorkspace({ name: 'ws' });
  w.createEntity(t.id, { Name: 'A' });
  const auto = w.createAutomation(t.id, { name: 'Nightly', trigger: NIGHTLY, actions: [STAMP] });
  w.createAccount({ name: 'arc', role: 'architect' });
  const { token } = w.createAccount({ name: 'bot', role: 'editor', space: 'Ops' });
  const call = client(createWorkspaceHub(w));
  const logged = () => w.listAudit({ limit: 50 }).filter((x) => x.action === 'token-write').map((x) => x.detail.path);
  for (const [path, body] of [[`/api/automations/${auto.id}/try`, {}], ['/api/automations/try', { spec: spec(NIGHTLY, STAMP) }]]) {
    assert.equal((await call('POST', path, { token, body })).status, 200, path);
  }
  assert.deepEqual(logged(), []);
  assert.equal((await call('POST', `/api/automations/${auto.id}/run`, { token })).status, 200);
  assert.deepEqual(logged(), [`/api/automations/${auto.id}/run`]);
});

test('the hub tries a workflow whose table lives in a member (Feature #409)', () => {
  const root = new Weave();
  root.updateWorkspace({ name: 'root' });
  const { w: one, t } = demo();
  one.updateWorkspace({ name: 'one' });
  one.joinRegistry(root);
  const a = one.createEntity(t.id, { Name: 'A' });
  const auto = one.createAutomation(t.id, { name: 'Note it', trigger: { type: 'entity-created' }, actions: [{ type: 'set-field', field: 'Notes', value: 'seen' }] });
  assert.deepEqual(root.tryAutomation(auto.id).steps[0].writes, [{ id: a.id, field: 'Notes', from: null, to: 'seen' }]);
});
