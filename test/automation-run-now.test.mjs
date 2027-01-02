import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withViewers } from '../src/access.js';
import { dispatchTool } from '../src/mcp.js';
import { startServer } from '../src/server.js';
import { endpoint } from './lib/receiver.mjs';
import { tempDir } from './lib/temp.mjs';

process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
const { Weave, SCHEDULE_ROW_BUDGET } = await import('../src/engine.js');

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'weave.js');
const NOTE = { type: 'set-field', field: 'Notes', value: 'swept' };

function demo({ path } = {}) {
  const w = new Weave({ actor: 'kara', path, keystorePath: join(tempDir('weave-run-now-ks-'), 'keystore.json') });
  const clock = { t: Date.parse('2026-12-23T16:59:00Z') };
  w.now = () => new Date(clock.t);
  w.createSpace({ name: 'Ops' });
  const t = w.createTable({ space: 'Ops', name: 'Task' });
  w.addField(t.id, { name: 'State', type: 'workflow', config: { states: [{ name: 'Open', default: true }, { name: 'Done', category: 'done' }] } });
  w.addField(t.id, { name: 'Notes', type: 'text' });
  const [a, b, done] = ['A', 'B', 'C'].map((Name) => w.createEntity(t.id, { Name }));
  w.setState(done.id, 'State', 'Done');
  return { w, clock, t, a, b, done };
}
const sweep = (extra = {}) => ({ name: 'Sweep', trigger: { type: 'schedule', cron: '0 17 * * *', zone: 'UTC', where: [['State', '!=', 'Done']] }, actions: [NOTE], ...extra });
const notes = (w, ...rows) => rows.map((e) => w.readEntity(e.id).fields.Notes);

test('a schedule run by hand runs now on the records it matches and answers that run, On or Off (Feature #409)', () => {
  const { w, t, a, b, done } = demo();
  const auto = w.createAutomation(t.id, sweep({ enabled: false }));
  const run = w.runAutomation(auto.id);
  assert.deepEqual(run, {
    id: run.id, at: '2026-12-23T16:59:00.000Z', by: 'manual', outcome: 'succeeded',
    records: { count: 2, sample: [a, b].map((e) => ({ id: e.id, publicId: e.publicId, name: w.entityName(e) })) }, failed: null, email: null,
  });
  assert.deepEqual(notes(w, a, b, done), ['swept', 'swept', null]);
  assert.deepEqual(w.automationRuns(auto.id), [run], 'it is in the log like any other run');
  assert.equal(w.readAutomation(auto.id).enabled, false, 'running it switches nothing On');
  w.updateAutomation(auto.id, { enabled: true });
  assert.equal(w.runAutomation('Sweep').by, 'manual');
});

test('a run by hand is a real run: undo, activity, Health and Last Run read as when the rule fires (Feature #409)', () => {
  const { w, t, a } = demo();
  const auto = w.createAutomation(t.id, sweep());
  w.actor = 'sam';
  w.runAutomation(auto.id);
  const row = w.readEntity(auto.id).fields;
  assert.equal(row.Health, 'Healthy');
  assert.equal(w.readAutomation(auto.id).lastRun, '2026-12-23T16:59:00.000Z');
  const activity = w.readEntity(a.id).activity;
  assert.equal(activity.find((x) => x.kind === 'field-updated' && x.detail.field === 'Notes').actor, `workflow:${auto.id}`);
  const ran = activity.find((x) => x.kind === 'automation-ran');
  assert.deepEqual([ran.actor, ran.detail.name], ['sam', 'Sweep']);
  w.undo({ steps: 2 });
  assert.equal(w.readEntity(a.id).fields.Notes, null, 'the person who ran it takes it back');
});

test('undo takes back the text a workflow appended, run by hand or fired by a record (Issue #2193)', () => {
  const { w, t, a } = demo();
  const text = (e) => w.getDoc(e.id);
  w.setDoc(a.id, 'Before.');
  const auto = w.createAutomation(t.id, { name: 'Add it', trigger: { type: 'field-updated', field: 'Notes' }, actions: [{ type: 'append-doc', text: 'Added.' }] });
  w.actor = 'sam';
  w.runAutomation(auto.id, { record: a.id });
  assert.equal(text(a), 'Before.\n\nAdded.');
  assert.deepEqual(w.undo().undone.map((u) => [u.kind, u.skipped]), [['update', undefined]]);
  assert.equal(text(a), 'Before.');
  w.updateEntity(a.id, { Notes: 'go' });
  assert.equal(text(a), 'Before.\n\nAdded.');
  w.undo({ steps: 2 });
  assert.deepEqual([text(a), w.readEntity(a.id).fields.Notes], ['Before.', null]);
});

test('a run by hand before the due minute leaves the schedule its own run (Feature #409)', () => {
  const { w, t, clock } = demo();
  const auto = w.createAutomation(t.id, sweep());
  w.runSchedules();
  w.runAutomation(auto.id);
  clock.t = Date.parse('2026-12-23T17:00:20Z');
  assert.equal(w.runSchedules(), 1);
  assert.deepEqual(w.automationRuns(auto.id).map((r) => r.by), ['schedule', 'manual']);
});

test('a rule a record fires needs the record, and runs on that one as it stands (Feature #409)', () => {
  const { w, t, a, b, done } = demo();
  const auto = w.createAutomation(t.id, { name: 'Close out', trigger: { type: 'state-changed', field: 'State', toState: 'Done' }, actions: [{ type: 'set-field', field: 'Notes', value: '{{Name}} {{State}}' }] });
  assert.throws(() => w.runAutomation(auto.id), (e) => e.code === 'invalid' && /record/.test(e.message));
  const run = w.runAutomation(auto.id, { record: done.id });
  assert.deepEqual(run.records, { count: 1, sample: [{ id: done.id, publicId: done.publicId, name: 'C' }] });
  assert.equal(w.runAutomation(auto.id, { record: `Task#${a.publicId}` }).records.sample[0].id, a.id);
  assert.equal(w.runAutomation(auto.id, { record: 'B' }).records.sample[0].id, b.id);
  assert.deepEqual(notes(w, a, b, done), ['A Open', 'B Open', 'C Done']);
  assert.equal(w.readEntity(a.id).fields.State, 'Open', 'the record is not moved');
  const other = w.createTable({ space: 'Ops', name: 'Bill' });
  const bill = w.createEntity(other.id, { Name: 'Bill' });
  w.deleteEntity(b.id);
  for (const record of [bill.id, b.id, 'Nobody']) assert.throws(() => w.runAutomation(auto.id, { record }), { code: 'not-found' }, record);
});

test('a run by hand keeps the where clause of a record trigger (Feature #409)', () => {
  const { w, t, a, done } = demo();
  const auto = w.createAutomation(t.id, { name: 'Close out', trigger: { type: 'field-updated', field: 'Notes', where: [['State', '=', 'Done']] }, actions: [{ type: 'add-comment', text: 'closed' }] });
  assert.equal(w.runAutomation(auto.id, { record: done.id }).outcome, 'succeeded');
  assert.throws(() => w.runAutomation(auto.id, { record: a.id }), (e) => e.code === 'invalid' && /Ops\/Task #1 is outside the where clause/.test(e.message));
  assert.equal(w.automationRuns(auto.id).length, 1);
});

test('what cannot be run by hand is refused with the reason, and nothing runs (Feature #409)', () => {
  const { w, t, a } = demo();
  const refused = (ref, extra, words) => assert.throws(() => w.runAutomation(ref, extra), (e) => e.code === 'invalid' && words.test(e.message), String(words));
  const hook = w.createAutomation(t.id, { name: 'Intake', trigger: { type: 'webhook-inbound' }, actions: [{ type: 'start-run' }] });
  refused(hook.id, {}, /another tool posts/);
  const ints = w.getTable('System/Integrations');
  w.createEntity(ints.id, { name: 'Acme API', values: { Provider: 'Generic API key', Host: 'api.example.com' } });
  const poll = w.createAutomation(t.id, { name: 'Mirror', trigger: { type: 'listener-changed', integration: 'Acme API', url: 'https://api.example.com/v1', key: 'id' }, actions: [{ type: 'start-run' }] });
  refused(poll.id, {}, /source changes/);
  refused(w.createAutomation(t.id, sweep()).id, { record: a.id }, /leave record out/);
  const draft = w.createEntity(w.getTable('System/Workflows').id, { Name: 'Draft' });
  refused(draft.id, {}, /setup is complete.*Script is empty/);
  assert.throws(() => w.runAutomation('Nobody'), { code: 'not-found' });
  for (const id of [hook.id, poll.id, draft.id]) assert.deepEqual(w.automationRuns(id), []);
});

test('a failed run by hand answers its failure instead of throwing (Feature #409)', () => {
  const { w, t, a } = demo();
  const auto = w.createAutomation(t.id, { name: 'Date it', trigger: { type: 'entity-created' }, actions: [NOTE, { type: 'upsert-row', table: 'Ops/Task', key: 'Notes', fields: { Notes: 'row.Nope' } }] });
  const run = w.runAutomation(auto.id, { record: a.id });
  assert.equal(run.outcome, 'failed');
  assert.deepEqual([run.failed.step, run.failed.type], [2, 'upsert-row']);
  assert.match(run.failed.error, /no value for the key field 'Notes'/);
  assert.equal(w.readEntity(auto.id).fields.Health, 'Failed');
});

test('a run that waits on an answer answers waiting, and the same run settles in the log (Feature #409)', async () => {
  const hook = await endpoint();
  try {
    const { w, t, a } = demo();
    const auto = w.createAutomation(t.id, { name: 'Tell', trigger: { type: 'entity-created' }, actions: [{ type: 'webhook', url: hook.url }], enabled: false });
    const run = w.runAutomation(auto.id, { record: a.id });
    assert.equal(run.outcome, 'waiting');
    await w.automationsSettled();
    assert.equal(hook.seen.length, 1);
    assert.deepEqual(w.automationRuns(auto.id), [{ ...run, outcome: 'succeeded' }]);
  } finally { await hook.close(); }
});

test('a rule still working through its records is not started a second time (Feature #409)', async () => {
  const { w, t } = demo();
  for (let i = 0; i < SCHEDULE_ROW_BUDGET + 2; i++) w.createEntity(t.id, { Name: `T${i}` });
  const auto = w.createAutomation(t.id, sweep());
  const run = w.runAutomation(auto.id);
  assert.equal(run.outcome, 'waiting');
  assert.throws(() => w.runAutomation(auto.id), (e) => e.code === 'conflict' && /still running/.test(e.message));
  await w.automationsSettled();
  assert.equal(w.automationRuns(auto.id).length, 1);
  assert.equal(w.runAutomation(auto.id).by, 'manual');
  await w.automationsSettled();
});

test('Today reads the zone of the person who runs a rule a record fires (Feature #409)', () => {
  const { w, t, a } = demo();
  w.now = () => new Date('2026-12-24T03:00:00Z');
  const auto = w.createAutomation(t.id, { name: 'Stamp', trigger: { type: 'entity-created' }, actions: [{ type: 'set-field', field: 'Notes', value: '{{Today:iso}}' }] });
  w.runAutomation(auto.id, { record: a.id, viewerZone: 'America/Los_Angeles' });
  assert.deepEqual(notes(w, a), ['2026-12-23']);
});

test('running takes an editor of the space the table is in, and an architect for a system table (Feature #409)', () => {
  const { w, t, a } = demo();
  const auto = w.createAutomation(t.id, { name: 'Note it', trigger: { type: 'entity-created' }, actions: [NOTE] });
  const tables = w.getTable('System/Tables');
  const sys = w.createAutomation(tables.id, { name: 'Tables', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'hi' }] });
  const row = w.listEntities(tables.id)[0];
  const as = (viewer, fn) => withViewers({ of: () => ({ accountId: 'someone', ...viewer }) }, fn);
  assert.throws(() => as({ role: 'observer' }, () => w.runAutomation(auto.id, { record: a.id })), { code: 'forbidden' });
  assert.equal(as({ role: 'editor' }, () => w.runAutomation(auto.id, { record: a.id })).outcome, 'succeeded');
  assert.throws(() => as({ role: 'editor' }, () => w.runAutomation(sys.id, { record: row.id })), (e) => e.code === 'forbidden' && /architect/.test(e.message));
  assert.equal(as({ role: 'architect' }, () => w.runAutomation(sys.id, { record: row.id })).outcome, 'succeeded');
  w.updateSpace('Ops', { access: 'private' });
  assert.throws(() => as({ role: 'editor' }, () => w.runAutomation(auto.id, { record: a.id })), { code: 'not-found' });
  const sam = w.createAccount({ name: 'sam', role: 'observer' }).account;
  w.setSpaceMember('Ops', 'sam', { role: 'editor' });
  assert.equal(as({ accountId: sam.id, role: 'observer' }, () => w.runAutomation(auto.id, { record: a.id })).outcome, 'succeeded', 'an editor of this space alone');
});

test('a caller outside a private space runs a rule that writes into it, and reading it first never stops it for the rest (Feature #409)', () => {
  const { w, t, a } = demo();
  w.createSpace({ name: 'Sales' });
  const deal = w.createTable({ space: 'Sales', name: 'Deal' });
  w.addField(deal.id, { name: 'Ref', type: 'text' });
  const auto = w.createAutomation(t.id, { name: 'Open a deal', trigger: { type: 'entity-created' }, actions: [{ type: 'upsert-row', table: 'Sales/Deal', key: 'Ref', fields: { Ref: 'row.Name', Name: 'row.Name' } }] });
  const outside = (fn) => withViewers({ of: () => ({ accountId: 'someone', role: 'editor' }) }, fn);
  const reads = [() => w.automationRuns(auto.id), () => w.tryAutomation(auto.id), () => w.listAutomations()];
  w.updateSpace('Sales', { access: 'private' });
  assert.equal(outside(() => w.runAutomation(auto.id, { record: a.id })).outcome, 'succeeded');
  for (const [i, read] of reads.entries()) {
    w.updateSpace('Ops', { description: `Note ${i}` });
    outside(read);
    w.createEntity(t.id, { Name: `T${i}` });
    assert.equal(w.listEntities(deal.id).length, i + 2, `the rule still fires after read ${i}`);
  }
  assert.equal(outside(() => w.tryAutomation(auto.id)).state, 'Ready');
});

test('the hub runs a workflow whose table lives in a member (Feature #409)', () => {
  const root = new Weave();
  root.updateWorkspace({ name: 'root' });
  const { w: one, t, a } = demo();
  one.updateWorkspace({ name: 'one' });
  one.joinRegistry(root);
  const auto = one.createAutomation(t.id, { name: 'Note it', trigger: { type: 'entity-created' }, actions: [NOTE] });
  assert.equal(root.runAutomation(auto.id, { record: a.id }).records.sample[0].id, a.id);
  assert.deepEqual(notes(one, a), ['swept']);
  assert.equal(one.automationRuns(auto.id)[0].by, 'manual');
});

test('MCP, REST and the CLI run, try and read the runs of a workflow with one answer (Feature #409)', async () => {
  const path = join(tempDir('weave-run-now-'), 'ws.db');
  const { w, t, a } = demo({ path });
  delete w.now;
  const auto = w.createAutomation(t.id, sweep());
  const spec = { table: 'Ops/Task', trigger: { type: 'entity-created' }, actions: [NOTE] };
  const { server } = await startServer(w, { port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;
  const http = async (method, at, body) => {
    const res = await fetch(base + at, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json() };
  };
  const mcp = (args) => dispatchTool(w, 'weave_automations', args);
  let runs;
  let tried;
  try {
    const ran = await http('POST', `/api/automations/${auto.id}/run`, {});
    assert.equal(ran.status, 200, JSON.stringify(ran.json));
    assert.equal(ran.json.by, 'manual');
    const viaMcp = mcp({ action: 'run', automation: 'Sweep' });
    runs = (await http('GET', `/api/automations/${auto.id}/runs`)).json;
    assert.deepEqual(runs, [viaMcp, ran.json]);
    assert.deepEqual(mcp({ action: 'runs', automation: 'Sweep' }), { runs });
    assert.deepEqual((await http('GET', `/api/automations/${auto.id}/runs?limit=1`)).json, [viaMcp]);
    assert.deepEqual(mcp({ action: 'runs', automation: 'Sweep', limit: 1 }).runs, [viaMcp]);
    assert.equal((await http('GET', `/api/automations/${auto.id}/runs?limit=none`)).status, 400);
    assert.equal((await http('GET', '/api/automations/nobody/runs')).status, 404);

    tried = (await http('POST', `/api/automations/${auto.id}/try`, {})).json;
    assert.equal(tried.records.matched, 2);
    assert.deepEqual({ ...mcp({ action: 'try', automation: 'Sweep' }), trigger: tried.trigger }, tried);
    const unsaved = await http('POST', '/api/automations/try', { spec, record: a.id });
    assert.equal(unsaved.status, 200);
    assert.deepEqual(unsaved.json.records.sample.map((x) => x.id), [a.id]);
    assert.deepEqual(mcp({ action: 'try', spec, record: a.id }), unsaved.json);
    const problem = await http('POST', '/api/automations/try', { spec: { table: 'Ops/Task' } });
    assert.deepEqual([problem.status, problem.json.state], [200, 'Setup incomplete']);
    assert.equal((await http('POST', '/api/automations/try', {})).status, 400);
    assert.equal((await http('POST', `/api/automations/${auto.id}/run`, { record: a.id })).status, 400);
  } finally { server.close(); }
  w.store.close();

  const env = { ...process.env, WEAVE_KEYSTORE: w.keystorePath, WEAVE_ACTOR: 'agent' };
  const cli = (...args) => {
    const r = spawnSync(process.execPath, ['--no-warnings', BIN, 'automation', ...args, '--data', path], { encoding: 'utf8', env, timeout: 120_000 });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.deepEqual(cli('runs', 'Sweep'), runs);
  assert.deepEqual(cli('runs', 'Sweep', '--limit', '1'), runs.slice(0, 1));
  assert.deepEqual({ ...cli('try', 'Sweep'), trigger: tried.trigger }, tried);
  assert.deepEqual(cli('try', '--spec', JSON.stringify(spec), '--record', 'Task#1').records.sample.map((x) => x.id), [a.id]);
  const ran = cli('run', 'Sweep');
  assert.equal(ran.by, 'manual');
  assert.deepEqual(cli('runs', 'Sweep')[0], ran);
});
