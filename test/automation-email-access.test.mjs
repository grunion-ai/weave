import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir } from './lib/temp.mjs';
process.env.WEAVE_KEYSTORE = join(tempDir('weave-ks-'), 'keystore.json');
const { Weave } = await import('../src/engine.js');

const ORIGIN = 'https://weave.example.com';
const ISSUER = 'https://idp.example.com';
const MINUTE = 60_000;
const DAILY = { type: 'schedule', cron: '0 17 * * *' };
const NO = (name) => `${name} cannot open the table this workflow runs on`;

function demo({ path } = {}) {
  const w = new Weave({ path });
  const clock = { t: Date.parse('2026-12-23T16:59:30Z') };
  w.now = () => new Date(clock.t);
  w.updateWorkspace({ name: 'acme' });
  for (const name of ['Sales', 'Ops']) w.createSpace({ name });
  const deal = w.createTable({ space: 'Sales', name: 'Deal' });
  const task = w.createTable({ space: 'Ops', name: 'Task' });
  for (const t of [deal, task]) {
    w.addField(t.id, { name: 'State', type: 'workflow', config: { states: [{ name: 'Open', default: true }, { name: 'Done', category: 'done' }] } });
    w.createEntity(t.id, { Name: `First ${t.name}` });
  }
  for (const [name, role, space] of [['Kara', 'architect'], ['Sam', 'editor'], ['Olive', 'editor'], ['Obie', 'observer'], ['Bot', 'editor', 'Ops']]) {
    w.createAccount({ name, role, ...(space ? { space } : {}) });
    const subject = `user_${name}`;
    w.redeemIdentityInvite(w.linkIdentity(name, { issuer: ISSUER }).code, { issuer: ISSUER, subject });
    w.accountForIdentity({ issuer: ISSUER, subject, email: `${name.toLowerCase()}@example.com` });
  }
  w.updateSpace('Sales', { access: 'private' });
  w.setSpaceMember('Sales', 'Sam');
  const box = [];
  const send = (answer = async () => ({ id: 'mail-1' })) => w.runMaintenance({ origin: ORIGIN, mail: async (m) => { box.push(m); return answer(m); } });
  const rule = (table, to, on = ['every-run'], extra = {}) => w.createAutomation(table.id, { name: 'Deal digest', trigger: DAILY, actions: [], email: { to, on }, ...extra });
  const result = (auto) => {
    const [run] = w.automationRuns(auto.id);
    const { Health, 'Health Reason': reason } = w.readEntity(auto.id).fields;
    return { outcome: run?.outcome, email: run?.email, error: run?.failed?.error ?? null, Health, reason };
  };
  return { w, clock, deal, task, box, send, rule, result, to: () => box.map((m) => m.to) };
}
const down = async () => { throw Object.assign(new Error('down'), { status: 503 }); };

test('automation email: it goes to the people who can open the table, and the run says who it skipped', async () => {
  const { w, deal, send, rule, result, to } = demo();
  const auto = rule(deal, ['Kara', 'Sam', 'Olive', 'Obie', 'Bot']);
  w.runAutomation(auto.id);
  assert.deepEqual(await send(), { sent: 2 });
  assert.deepEqual(to(), ['kara@example.com', 'sam@example.com']);
  const error = ['Olive', 'Obie', 'Bot'].map(NO).join('; ');
  assert.deepEqual(result(auto), { outcome: 'succeeded', email: 'failed', error, Health: 'Warning', reason: `Email was not sent: ${error}` });
  assert.deepEqual(await send(), { sent: 0 }, 'nothing waits');
});

test('automation email: one person who cannot open the table gets nothing', async () => {
  for (const name of ['Olive', 'Obie', 'Bot']) {
    const { w, deal, box, send, rule, result } = demo();
    const auto = rule(deal, [name]);
    w.runAutomation(auto.id);
    assert.deepEqual([await send(), box, result(auto).error], [{ sent: 0 }, [], NO(name)], name);
  }
});

test('automation email: an open table emails everyone who can open it as before', async () => {
  const { w, task, box, send, rule, result, to } = demo();
  const auto = rule(task, ['Kara', 'Sam', 'Olive', 'Obie', 'Bot'], ['every-run'], { name: 'Task digest' });
  w.runAutomation(auto.id);
  assert.deepEqual(await send(), { sent: 5 });
  assert.deepEqual(to(), ['kara', 'sam', 'olive', 'obie', 'bot'].map((n) => `${n}@example.com`));
  for (const m of box) assert.match(m.text, /^Task digest\n1 record matched\n\n#1 First Task  Open\n/);
  assert.deepEqual(result(auto), { outcome: 'succeeded', email: 'sent', error: null, Health: 'Healthy', reason: null });
});

test('automation email: access is read when the email leaves', async () => {
  const { w, clock, deal, send, rule, result, to } = demo();
  const auto = rule(deal, ['Sam', 'Olive']);
  w.runAutomation(auto.id);
  w.removeSpaceMember('Sales', 'Sam');
  w.setSpaceMember('Sales', 'Olive');
  await send();
  assert.deepEqual([to(), result(auto).error], [['olive@example.com'], NO('Sam')]);
  clock.t += MINUTE;
  w.updateSpace('Sales', { access: 'open' });
  w.runAutomation(auto.id);
  assert.deepEqual(await send(), { sent: 2 });
  assert.equal(result(auto).Health, 'Healthy');
});

test('automation email: a retry and an email left over a restart read access again', async () => {
  const path = join(tempDir('weave-mail-access-'), 'acme.db');
  const { w, clock, deal, box, send, rule, result } = demo({ path });
  const auto = rule(deal, ['Sam']);
  w.runAutomation(auto.id);
  await send(down);
  assert.deepEqual([box.length, result(auto).email], [1, 'pending']);
  w.removeSpaceMember('Sales', 'Sam');
  w.store.close();
  const again = new Weave({ path });
  again.now = () => new Date(clock.t + 5 * MINUTE);
  assert.deepEqual(await again.runMaintenance({ origin: ORIGIN, mail: async (m) => { box.push(m); return { id: 'x' }; } }), { sent: 0 });
  assert.equal(box.length, 1);
  assert.equal(again.automationRuns(auto.id)[0].failed.error, NO('Sam'));
  again.store.close();
});

test('automation email: runs that share one email, a failed run and a switch follow the same rule', async () => {
  const { w, deal, box, send, rule, result, to } = demo();
  const both = ['Sam', 'Olive'];
  const made = rule(deal, both, ['every-run'], { name: 'New deal', trigger: { type: 'entity-created' } });
  for (const Name of ['A', 'B']) w.createEntity(deal.id, { Name });
  await send();
  assert.deepEqual([to(), w.automationRuns(made.id).map((r) => r.failed.error)], [['sam@example.com'], [NO('Olive'), NO('Olive')]]);
  assert.match(box[0].text, /#2 A  Open\n#3 B  Open\n/);
  w.deleteAutomation(made.id);
  const bad = { type: 'upsert-row', table: 'Sales/Deal', key: 'Name', fields: { Name: 'row.Nope' } };
  const failing = rule(deal, both, ['failed'], { trigger: { type: 'entity-created' }, actions: [bad] });
  w.createEntity(deal.id, { Name: 'C' });
  await send();
  assert.deepEqual([to().slice(1), result(failing).outcome, w.automationRuns(failing.id)[0].email], [['sam@example.com'], 'failed', 'failed']);
  w.deleteAutomation(failing.id);
  const off = rule(deal, both, ['turned-off'], { actions: [{ type: 'add-comment', text: 'x' }] });
  w.updateAutomation(off.id, { enabled: false });
  await send();
  assert.deepEqual([to().slice(2), result(off).reason], [['sam@example.com'], `Email was not sent: ${NO('Olive')}`]);
});

test('automation email: a purged table and a rule moved to another table follow the people who can open it', async () => {
  const { w, deal, task, send, rule, result, to } = demo();
  const moved = rule(task, ['Olive', 'Sam'], ['every-run'], { name: 'Moved' });
  w.runAutomation(moved.id);
  w.updateAutomation(moved.id, { script: JSON.stringify({ table: 'Sales/Deal', trigger: DAILY, actions: [], email: { to: ['Olive', 'Sam'], on: ['every-run'] } }) });
  await send();
  assert.deepEqual([to(), result(moved).error], [['sam@example.com'], NO('Olive')]);
  const off = rule(deal, ['Olive', 'Kara'], ['turned-off'], { name: 'Purged', actions: [{ type: 'add-comment', text: 'x' }] });
  w.updateAutomation(off.id, { enabled: false });
  w.deleteSpace('Sales', { hard: true });
  await send();
  assert.ok(!to().includes('olive@example.com'));
});

test('run email from a workflow: an account that cannot open the table gets none, an outside address still does', async () => {
  const cases = [['Olive@example.com', false], ['bot@example.com', false], ['sam@example.com', true], ['kara@example.com', true], ['customer@example.org', true]];
  for (const table of ['deal', 'task']) {
    for (const [recipient, opens] of cases) {
      const base = demo();
      const { w, send, to } = base;
      w.createAutomation(base[table].id, { name: 'Review', trigger: { type: 'entity-created' }, actions: [{ type: 'start-run', name: 'Check {{Name}}', recipient }] });
      w.createEntity(base[table].id, { Name: 'Acme' });
      await w.automationsSettled();
      const [run] = w.listRuns();
      w.updateRun(run.id, { status: 'succeeded' });
      const goes = opens || table === 'task';
      assert.deepEqual(await send(), { sent: goes ? 1 : 0 }, `${table} ${recipient}`);
      assert.deepEqual(to(), goes ? [recipient.toLowerCase()] : [], `${table} ${recipient}`);
      const after = w.listRuns()[0];
      assert.deepEqual([after.status, after.mailStatus, after.mailError], ['succeeded', goes ? 'sent' : 'failed', goes ? null : 'The person at this address cannot open the table this workflow runs on.'], `${table} ${recipient}`);
    }
  }
});

test('run email: a run started by hand, with no workflow, is as before', async () => {
  const { w, send, to } = demo();
  const run = w.startRun({ name: 'Daily review', recipient: 'olive@example.com' });
  w.updateRun(run.id, { status: 'succeeded' });
  assert.deepEqual(await send(), { sent: 1 });
  assert.deepEqual(to(), ['olive@example.com']);
});

test('run email from a workflow: a removed workflow leaves the record to decide', async () => {
  for (const [recipient, sent] of [['olive@example.com', 0], ['sam@example.com', 1]]) {
    const { w, deal, send } = demo();
    const auto = w.createAutomation(deal.id, { name: 'Review', trigger: { type: 'entity-created' }, actions: [{ type: 'start-run', name: 'Check {{Name}}', recipient }] });
    w.createEntity(deal.id, { Name: 'Acme' });
    await w.automationsSettled();
    w.updateRun(w.listRuns()[0].id, { status: 'succeeded' });
    w.deleteEntity(auto.id, { hard: true });
    assert.deepEqual(await send(), { sent }, recipient);
  }
});

test('automation email: the run lists each person it skipped with a reason', async () => {
  const { w, deal, task, send, rule } = demo();
  w.createAccount({ name: 'Nia', role: 'architect' });
  const auto = rule(deal, ['Kara', 'Olive', 'Nia', 'Sam']);
  w.runAutomation(auto.id);
  w.deleteAccount('Sam');
  await send();
  assert.deepEqual(w.automationRuns(auto.id)[0].unsent, [{ name: 'Olive', why: 'no-access' }, { name: 'Nia', why: 'no-address' }, { name: 'Sam', why: 'no-account' }]);
  const open = rule(task, ['Kara'], ['every-run'], { name: 'Open' });
  w.runAutomation(open.id);
  await send(async () => { throw Object.assign(new Error('no'), { status: 401 }); });
  assert.deepEqual(w.automationRuns(open.id)[0].unsent, [{ name: 'Kara', why: 'error' }]);
  w.runAutomation(open.id);
  await send();
  assert.ok(!('unsent' in w.automationRuns(open.id)[0]), 'nobody was skipped');
});

test('automation email: a dry run says who would get it and who would not', () => {
  const { w, deal, rule } = demo();
  const spec = (to) => ({ table: 'Sales/Deal', trigger: DAILY, actions: [], email: { to, on: ['every-run'] } });
  const said = (got) => [got.email.to, got.email.unsent ?? null];
  assert.deepEqual(said(w.tryAutomation(null, { spec: spec(['Kara', 'Olive', 'Bot']) })), [['Kara'], [{ name: 'Olive', why: 'no-access' }, { name: 'Bot', why: 'no-access' }]]);
  assert.deepEqual(said(w.tryAutomation(rule(deal, ['Olive']).id)), [[], [{ name: 'Olive', why: 'no-access' }]]);
  assert.deepEqual(said(w.tryAutomation(null, { spec: spec(['Kara', 'Sam']) })), [['Kara', 'Sam'], null]);
});
