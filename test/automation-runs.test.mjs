import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { withViewers } from '../src/access.js';
import { endpoint, receiver, reply } from './lib/receiver.mjs';
import { tempDir } from './lib/temp.mjs';

process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
const { Weave, SCHEDULE_ROW_BUDGET } = await import('../src/engine.js');

const MINUTE = 60_000;
const START = Date.parse('2026-12-23T16:59:30Z');
const HOST = 'api.example.com';

function demo({ path, dir = tempDir('weave-rule-runs-') } = {}) {
  const w = new Weave({ actor: 'kara', path, keystorePath: join(dir, 'keystore.json') });
  const clock = { t: START };
  w.now = () => new Date(clock.t);
  if (!w.findTable('Ops/Task')) {
    w.createSpace({ name: 'Ops' });
    const made = w.createTable({ space: 'Ops', name: 'Task' });
    w.addField(made.id, { name: 'State', type: 'workflow', config: { states: [{ name: 'Open', default: true }, { name: 'Done', category: 'done' }] } });
    for (const name of ['Notes', 'Remote Id']) w.addField(made.id, { name, type: 'text' });
  }
  return { w, clock, dir, t: w.getTable('Ops/Task') };
}

const daily = (extra = {}) => ({ type: 'schedule', cron: '0 17 * * *', zone: 'UTC', ...extra });
const note = (value = 'seen') => ({ type: 'set-field', field: 'Notes', value });
const brief = (e) => ({ id: e.id, publicId: e.publicId, name: e.values ? undefined : e.name });
const named = (w, e) => ({ ...brief(e), name: w.entityName(e) });
const health = (w, id) => w.readEntity(id).fields;

function due(w, clock) {
  w.runSchedules();
  clock.t = Date.parse('2026-12-23T17:00:10Z');
  assert.equal(w.runSchedules(), 1, 'the rule is due');
}

test('a workflow that never ran answers no runs, and each fire is one run with how it started, its record and its outcome (Feature #409)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, { name: 'Note it', trigger: { type: 'entity-created' }, actions: [note()] });
  assert.deepEqual(w.automationRuns(auto.id), []);
  const a = w.createEntity(t.id, { Name: 'A' });
  const b = w.createEntity(t.id, { Name: 'B' });
  const runs = w.automationRuns(auto.id);
  assert.deepEqual(runs.map((r) => r.records), [{ count: 1, sample: [named(w, b)] }, { count: 1, sample: [named(w, a)] }], 'newest first');
  assert.deepEqual(runs[0], {
    id: runs[0].id, at: runs[0].at, by: 'record', outcome: 'succeeded', records: runs[0].records, failed: null, email: null,
  }, 'the whole item, nothing beside it');
  assert.match(runs[0].at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
  assert.notEqual(runs[0].id, runs[1].id);
  assert.deepEqual(w.automationRuns('Note it'), runs, 'a workflow is named as everywhere else');
  assert.throws(() => w.automationRuns('Nobody'), { code: 'not-found' });
});

test('a schedule run counts every record it matched and names ten, and one that matched nothing is still a run (Feature #409)', () => {
  const { w, t, clock } = demo();
  const auto = w.createAutomation(t.id, { name: 'Sweep', trigger: daily({ where: [['State', '!=', 'Done']] }), actions: [note()] });
  due(w, clock);
  assert.deepEqual(w.automationRuns(auto.id).map(({ id, ...x }) => x), [
    { at: '2026-12-23T17:00:10.000Z', by: 'schedule', outcome: 'succeeded', records: { count: 0, sample: [] }, failed: null, email: null },
  ]);
  const made = Array.from({ length: 13 }, (_, i) => w.createEntity(t.id, { Name: `T${i}` }));
  w.setState(made[0].id, 'State', 'Done');
  clock.t += 24 * 60 * MINUTE;
  assert.equal(w.runSchedules(), 1);
  const [run] = w.automationRuns(auto.id);
  assert.equal(run.records.count, 12);
  assert.deepEqual(run.records.sample, made.slice(1, 11).map((e) => named(w, e)));
});

test('a workflow keeps its newest fifty runs, and limit asks for fewer (Feature #409)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, { name: 'Note it', trigger: { type: 'entity-created' }, actions: [note()] });
  for (let i = 0; i < 53; i++) w.createEntity(t.id, { Name: `T${i}` });
  const runs = w.automationRuns(auto.id);
  assert.equal(runs.length, 50);
  assert.deepEqual([runs[0], runs.at(-1)].map((r) => r.records.sample[0].name), ['T52', 'T3']);
  assert.deepEqual(w.automationRuns(auto.id, { limit: 2 }), runs.slice(0, 2));
  assert.deepEqual(w.automationRuns(auto.id, { limit: 500 }), runs, 'asking for more answers what is kept');
  for (const limit of [0, -1, 1.5, 'ten', NaN]) assert.throws(() => w.automationRuns(auto.id, { limit }), { code: 'invalid' }, String(limit));
});

test('a failed run names the step that stopped it, its type and the reason, and ends its records at the one it stopped on (Feature #409)', () => {
  const { w, t, clock } = demo();
  const rows = Array.from({ length: 14 }, (_, i) => w.createEntity(t.id, { Name: `T${i}`, 'Remote Id': i === 11 ? '' : `r${i}` }));
  const auto = w.createAutomation(t.id, { name: 'Mirror', trigger: daily(), actions: [note(), { type: 'upsert-row', table: 'Ops/Task', key: 'Remote Id', fields: { 'Remote Id': 'row.Remote Id' } }] });
  due(w, clock);
  const [run] = w.automationRuns(auto.id);
  assert.equal(run.outcome, 'failed');
  assert.deepEqual(run.failed, { step: 2, type: 'upsert-row', error: health(w, auto.id)['Health Reason'] });
  assert.match(run.failed.error, /no value for the key field 'Remote Id'/);
  assert.equal(run.records.count, 12, 'the two records after it were never reached');
  assert.equal(run.records.sample.length, 10);
  assert.deepEqual(run.records.sample.at(-1), named(w, rows[11]), 'the last one named is where it stopped');
});

test('a run whose delivery waits reads waiting, and the retry that lands settles that same run (Feature #409)', async () => {
  const hook = await endpoint();
  try {
    const { w, t, clock } = demo();
    const auto = w.createAutomation(t.id, { name: 'Tell', trigger: { type: 'entity-created' }, actions: [note(), { type: 'webhook', url: hook.url }] });
    hook.fail(503);
    w.createEntity(t.id, { Name: 'A' });
    const [open] = w.automationRuns(auto.id);
    assert.equal(open.outcome, 'waiting', 'the request is out and nothing has answered');
    assert.equal(open.failed, null);
    await w.automationsSettled();
    const [held] = w.automationRuns(auto.id);
    assert.deepEqual(held, open, 'a retry is still a wait');
    clock.t += MINUTE;
    w.runDeliveries();
    await w.automationsSettled();
    assert.deepEqual(w.automationRuns(auto.id), [{ ...open, outcome: 'succeeded' }]);
  } finally { await hook.close(); }
});

test('a run that runs out of attempts reads failed, and a replay that lands settles it (Feature #409)', async () => {
  const hook = await endpoint();
  try {
    const { w, t, clock } = demo();
    w.deliveryAttempts = 2;
    const auto = w.createAutomation(t.id, { name: 'Tell', trigger: { type: 'entity-created' }, actions: [{ type: 'webhook', url: hook.url }] });
    hook.fail(503, 503);
    w.createEntity(t.id, { Name: 'A' });
    await w.automationsSettled();
    clock.t += MINUTE;
    w.runDeliveries();
    await w.automationsSettled();
    const [lost] = w.automationRuns(auto.id);
    assert.equal(lost.outcome, 'failed');
    assert.equal(lost.failed.step, 1);
    assert.equal(lost.failed.type, 'webhook');
    assert.match(lost.failed.error, /HTTP 503; gave up after 2 attempts/);
    const [letter] = w.listEntities(w.getTable('System/Failed Deliveries').id);
    w.replayDelivery(letter.id);
    assert.equal(w.automationRuns(auto.id)[0].outcome, 'waiting');
    await w.automationsSettled();
    assert.deepEqual(w.automationRuns(auto.id), [{ ...lost, outcome: 'succeeded', failed: null }], 'one run, not two');
  } finally { await hook.close(); }
});

test('a run whose request is dropped because its rule changed reads failed with that reason, in the log and in Health (Feature #409)', async () => {
  const hook = await endpoint();
  try {
    const { w, t, clock } = demo();
    const auto = w.createAutomation(t.id, { name: 'Tell', trigger: { type: 'entity-created' }, actions: [{ type: 'webhook', url: hook.url }] });
    hook.fail(503);
    w.createEntity(t.id, { Name: 'A' });
    await w.automationsSettled();
    w.updateAutomation(auto.id, { actions: [note()] });
    clock.t += MINUTE;
    w.runSchedules();
    await w.automationsSettled();
    assert.deepEqual(w.pendingDeliveries(), []);
    const [run] = w.automationRuns(auto.id);
    assert.equal(run.outcome, 'failed');
    assert.deepEqual([run.failed.step, run.failed.type], [1, 'webhook']);
    assert.match(run.failed.error, /changed while the request waited/);
    assert.deepEqual([health(w, auto.id).Health, health(w, auto.id)['Health Reason']], ['Failed', run.failed.error]);
    assert.equal(hook.seen.length, 1);
  } finally { await hook.close(); }
});

test('the runs are stored with the workflow: a restart keeps them, and a retry after it settles the run it began (Feature #409)', async () => {
  const hook = await endpoint();
  const dir = tempDir('weave-rule-runs-restart-');
  const path = join(dir, 'ops.db');
  try {
    const first = demo({ path, dir });
    const auto = first.w.createAutomation(first.t.id, { name: 'Tell', trigger: { type: 'entity-created' }, actions: [{ type: 'webhook', url: hook.url }] });
    hook.fail(503);
    first.w.createEntity(first.t.id, { Name: 'A' });
    await first.w.automationsSettled();
    const [held] = first.w.automationRuns(auto.id);
    first.w.store.close();
    const again = demo({ path, dir });
    assert.deepEqual(again.w.automationRuns(auto.id), [held]);
    again.w.runSchedules();
    assert.equal(again.w.automationRuns(auto.id)[0].outcome, 'waiting', 'its retry is on the books, so it is not lost');
    again.clock.t += MINUTE;
    again.w.runSchedules();
    await again.w.automationsSettled();
    assert.deepEqual(again.w.automationRuns(auto.id), [{ ...held, outcome: 'succeeded' }]);
    again.w.store.close();
  } finally { await hook.close(); }
});

test('a run the server stopped in the middle of reads failed on the next start, never waiting for good (Feature #409)', async () => {
  const hook = await endpoint();
  const dir = tempDir('weave-rule-runs-lost-');
  const path = join(dir, 'ops.db');
  try {
    const first = demo({ path, dir });
    const auto = first.w.createAutomation(first.t.id, { name: 'Tell', trigger: { type: 'entity-created' }, actions: [note(), { type: 'webhook', url: hook.url }] });
    hook.fail('hang');
    first.w.createEntity(first.t.id, { Name: 'A' });
    const again = demo({ path, dir });
    assert.equal(again.w.automationRuns(auto.id)[0].outcome, 'waiting');
    again.w.runSchedules();
    const [run] = again.w.automationRuns(auto.id);
    assert.equal(run.outcome, 'failed');
    assert.deepEqual([run.failed.step, run.failed.type], [2, 'webhook'], 'the step it was on');
    assert.match(run.failed.error, /weave stopped before/);
    assert.equal(health(again.w, auto.id).Health, 'Failed');
    assert.equal(health(again.w, auto.id)['Health Reason'], run.failed.error);
    again.w.store.close();
    first.w.store.close();
  } finally { await hook.close(); }
});

test('a schedule over more records than one tick runs is one run, waiting until its last record (Feature #409)', async () => {
  const { w, t, clock } = demo();
  const total = SCHEDULE_ROW_BUDGET + 3;
  for (let i = 0; i < total; i++) w.createEntity(t.id, { Name: `T${i}` });
  const auto = w.createAutomation(t.id, { name: 'Sweep', trigger: daily(), actions: [note()] });
  due(w, clock);
  const [open] = w.automationRuns(auto.id);
  assert.equal(open.outcome, 'waiting');
  assert.equal(open.records.count, total);
  await w.automationsSettled();
  assert.deepEqual(w.automationRuns(auto.id), [{ ...open, outcome: 'succeeded' }]);
});

test('a posted event is a run by delivery and a polled change a run by listener, each naming the record it wrote (Feature #409)', async () => {
  const list = { data: [{ id: 't1', title: 'One' }] };
  const api = await receiver((req, res) => reply(res, 200, JSON.stringify(list)), { host: HOST });
  try {
    const { w, t, clock } = demo();
    const upsert = (from) => [{ type: 'upsert-row', table: 'Ops/Task', key: 'Remote Id', fields: { 'Remote Id': `trigger.${from}.id`, Name: `trigger.${from}.title` } }];
    const hook = w.createAutomation(t.id, { name: 'Intake', trigger: { type: 'webhook-inbound', key: 'id' }, actions: upsert('body') });
    const { secret } = w.revealHookSecret(hook.id);
    const body = Buffer.from(JSON.stringify({ id: 'gh-1', title: 'From outside' }));
    const answer = w.receiveHook(hook.hook.path.split('/').at(-1), { bytes: body, header: (n) => (n === 'x-weave-secret' ? secret : undefined) });
    assert.equal(answer.status, 200);
    const [posted] = w.automationRuns(hook.id);
    assert.equal(posted.by, 'delivery');
    assert.equal(posted.records.count, 1);
    assert.equal(posted.records.sample[0].name, 'From outside');

    const ints = w.getTable('System/Integrations');
    const integration = w.createEntity(ints.id, { name: 'Acme API', values: { Provider: 'Generic API key', Host: HOST } });
    await w.setIntegrationCredential(integration.id, 'key-for-the-run-log-4242');
    const poll = w.createAutomation(t.id, { name: 'Mirror', trigger: { type: 'listener-changed', integration: 'Acme API', url: `https://${HOST}/v1/tasks`, items: 'data', key: 'id' }, actions: upsert('item') });
    w.runSchedules();
    await w.automationsSettled();
    assert.deepEqual(w.automationRuns(poll.id), [], 'the first poll is the baseline');
    list.data.push({ id: 't2', title: 'Two' });
    clock.t += MINUTE;
    w.runSchedules();
    await w.automationsSettled();
    const [polled] = w.automationRuns(poll.id);
    assert.equal(polled.by, 'listener');
    assert.deepEqual([polled.records.count, polled.records.sample[0].name], [1, 'Two']);
  } finally { await api.close(); }
});

test('the runs hold ids, so a renamed record reads its name of today and a purged one leaves the sample (Feature #409)', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, { name: 'Note it', trigger: { type: 'entity-created' }, actions: [note()] });
  const a = w.createEntity(t.id, { Name: 'Before' });
  w.updateEntity(a.id, { Name: 'After' });
  assert.equal(w.automationRuns(auto.id)[0].records.sample[0].name, 'After');
  w.deleteEntity(a.id, { hard: true });
  assert.deepEqual(w.automationRuns(auto.id)[0].records, { count: 1, sample: [] });
});

test('the runs follow who may see the workflow and its records (Feature #409)', () => {
  const { w, t } = demo();
  w.createSpace({ name: 'Sales' });
  const deal = w.createTable({ space: 'Sales', name: 'Deal' });
  w.addField(deal.id, { name: 'Remote Id', type: 'text' });
  const open = w.createAutomation(t.id, { name: 'Intake', trigger: { type: 'webhook-inbound', key: 'id' }, actions: [{ type: 'upsert-row', table: 'Sales/Deal', key: 'Remote Id', fields: { 'Remote Id': 'trigger.body.id', Name: 'trigger.body.title' } }] });
  const closed = w.createAutomation(deal.id, { name: 'Deals only', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'hi' }] });
  const { secret } = w.revealHookSecret(open.id);
  w.receiveHook(open.hook.path.split('/').at(-1), { bytes: Buffer.from('{"id":"d1","title":"Acme secret"}'), header: (n) => (n === 'x-weave-secret' ? secret : undefined) });
  w.updateSpace('Sales', { access: 'private' });
  const as = (role, fn) => withViewers({ of: () => ({ accountId: 'someone', role }) }, fn);
  assert.equal(as('architect', () => w.automationRuns(open.id))[0].records.sample[0].name, 'Acme secret');
  const seen = as('editor', () => w.automationRuns(open.id));
  assert.deepEqual(seen[0].records, { count: 1, sample: [] });
  assert.ok(!JSON.stringify(seen).includes('Acme secret'));
  assert.throws(() => as('editor', () => w.automationRuns(closed.id)), { code: 'not-found' });
});

test('the hub reads the runs of a workflow whose table lives in a member (Feature #409)', () => {
  const root = new Weave();
  root.updateWorkspace({ name: 'root' });
  const { w: one, t } = demo();
  one.updateWorkspace({ name: 'one' });
  one.joinRegistry(root);
  const auto = one.createAutomation(t.id, { name: 'Note it', trigger: { type: 'entity-created' }, actions: [note()] });
  const a = one.createEntity(t.id, { Name: 'A' });
  assert.deepEqual(root.automationRuns(auto.id)[0].records.sample, [named(one, a)]);
  assert.deepEqual(one.automationRuns(auto.id), root.automationRuns(auto.id));
});
