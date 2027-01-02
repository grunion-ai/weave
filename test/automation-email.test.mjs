import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withViewers } from '../src/access.js';
import { dispatchTool } from '../src/mcp.js';
import { startServer } from '../src/server.js';
import { endpoint } from './lib/receiver.mjs';
import { tempDir } from './lib/temp.mjs';

process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
const { Weave } = await import('../src/engine.js');
const { ruleEmail } = await import('../src/mail.js');

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'weave.js');
const ORIGIN = 'https://weave.example.com';
const ISSUER = 'https://idp.example.com';
const HOUR = 60 * 60_000;
const NOTE = { type: 'set-field', field: 'Notes', value: 'seen' };
const DAILY = { type: 'schedule', cron: '0 17 * * *', where: [['State', '!=', 'Done']] };
const EVERY = { to: ['Kara'], on: ['every-run'] };

function member(w, name, role, email) {
  const { account, token } = w.createAccount({ name, role });
  if (email) {
    w.redeemIdentityInvite(w.linkIdentity(name, { issuer: ISSUER }).code, { issuer: ISSUER, subject: `user_${name}` });
    w.accountForIdentity({ issuer: ISSUER, subject: `user_${name}`, email });
  }
  return { ...account, token };
}

function demo({ path, now = '2026-12-23T16:59:30Z' } = {}) {
  const w = new Weave({ actor: 'agent', path, keystorePath: join(tempDir('weave-rule-mail-ks-'), 'keystore.json') });
  const clock = { t: Date.parse(now) };
  w.now = () => new Date(clock.t);
  w.updateWorkspace({ name: 'acme' });
  const kara = member(w, 'Kara', 'architect', 'kara@example.com');
  const sam = member(w, 'Sam', 'editor', 'sam@example.com');
  const bot = member(w, 'Bot', 'editor');
  w.createSpace({ name: 'Ops' });
  const t = w.createTable({ space: 'Ops', name: 'Task' });
  w.updateTable(t.id, { noun: 'task' });
  w.addField(t.id, { name: 'State', type: 'workflow', config: { states: [{ name: 'Open', default: true }, { name: 'Done', category: 'done' }] } });
  w.addField(t.id, { name: 'Due', type: 'date' });
  w.addField(t.id, { name: 'Notes', type: 'text' });
  const box = [];
  const send = (answer = async () => ({ id: 'mail-1' })) => w.runMaintenance({ origin: ORIGIN, mail: async (m) => { box.push(m); return answer(m); } });
  return { w, clock, t, kara, sam, bot, box, send };
}
const task = (w, t, Name, Due = null, extra = {}) => w.createEntity(t.id, { Name, Due, ...extra });
const make = (w, t, trigger, email, actions = [], extra = {}) => w.createAutomation(t.id, { name: 'Deadline Notification', trigger, actions, email, ...extra });
const script = (w, id) => JSON.parse(w.readEntity(id).docs.Script);
const row = (w, id) => w.readEntity(id).fields;
function fire(w, clock) {
  w.runSchedules();
  clock.t += 40_000;
  assert.equal(w.runSchedules(), 1, 'the rule is due');
}

test('email on a rule names people by account and reads back everywhere, with no address in the Script (Feature #409)', () => {
  const { w, t } = demo();
  const auto = make(w, t, DAILY, { to: ['Kara', 'sam@example.com', 'kara'], on: ['turned-off', 'every-run'] }, [NOTE]);
  const email = { to: ['Kara', 'Sam'], on: ['every-run', 'turned-off'] };
  assert.deepEqual(auto.email, email);
  assert.deepEqual(script(w, auto.id).email, email, 'an address typed for a person is kept as their name');
  assert.deepEqual(w.readAutomation(auto.id).email, email);
  assert.deepEqual(w.describeAutomations(t.id)[0].email, email);
  assert.deepEqual(w.listAutomations(t.id)[0].email, email);
  assert.equal(row(w, auto.id).Then, 'Set Notes to "seen"', 'Then names the email only when it is all the rule does');
  const plain = w.createAutomation(t.id, { name: 'Plain', trigger: DAILY, actions: [NOTE] });
  assert.equal(w.readAutomation(plain.id).email, null);
  assert.ok(!('email' in script(w, plain.id)));
  assert.ok(!('email' in w.describeAutomations(t.id)[1]));
});

test('email goes to accounts of this workspace alone, and anything else in it is refused by name (Feature #409)', () => {
  const { w, t } = demo();
  w.inviteMember({ email: 'dana@example.com', role: 'editor', issuer: ISSUER });
  const refused = (email, words) => assert.throws(() => make(w, t, DAILY, email, [NOTE]), (e) => e.code === 'invalid' && words.test(e.message), JSON.stringify(email));
  refused({ to: ['stranger@example.com'], on: ['failed'] }, /'stranger@example\.com' has no account in this workspace/);
  refused({ to: ['Kara', 'Nobody'], on: ['failed'] }, /'Nobody' has no account/);
  refused({ to: ['dana@example.com'], on: ['failed'] }, /'dana@example\.com' has no account/);
  refused({ to: [], on: ['failed'] }, /email needs to/);
  refused({ on: ['failed'] }, /email needs to/);
  refused({ to: ['Kara'] }, /email needs on: every-run, failed, turned-off/);
  refused({ to: ['Kara'], on: ['weekly'] }, /'weekly' is not an email event/);
  refused({ to: ['Kara'], on: ['failed'], subject: 'Hi' }, /'subject' is not a part of email/);
  refused('Kara', /email is/);
  assert.equal(w.listAutomations().length, 0);
  const bot = make(w, t, DAILY, { to: 'Bot', on: 'failed' }, [NOTE]);
  assert.deepEqual(bot.email, { to: ['Bot'], on: ['failed'] }, 'an account with no address yet is still an account');
  const outside = (fn) => withViewers({ of: () => ({ accountId: 'someone', role: 'editor' }) }, fn);
  const spec = { table: 'Ops/Task', trigger: DAILY, actions: [NOTE], email: { to: ['sam@example.com'], on: ['every-run'] } };
  assert.match(outside(() => w.tryAutomation(null, { spec })).problem, /'sam@example\.com' has no account/, 'an editor cannot ask whose address it is');
});

test('an editor who writes an address into a Script never learns whose it is, and an architect who does is understood (Feature #409)', () => {
  const { w, t } = demo();
  const auto = make(w, t, DAILY, { to: ['Kara'], on: ['failed'] }, [NOTE]);
  const typed = (address) => JSON.stringify({ ...script(w, auto.id), email: { to: [address], on: ['failed'] } });
  const editor = (fn) => withViewers({ of: () => ({ accountId: 'someone', role: 'editor' }) }, fn);
  editor(() => w.setDoc(auto.id, typed('sam@example.com'), 'Script'));
  const stays = (when) => {
    for (const read of [() => w.readAutomation(auto.id), () => w.listAutomations()[0], () => w.tryAutomation(auto.id), () => w.readEntity(auto.id)]) {
      const answer = JSON.stringify(editor(read));
      assert.match(answer, /'sam@example\.com' has no account/, when);
      assert.doesNotMatch(answer, /"Sam"/, when);
    }
  };
  stays('right after');
  w.updateField(t.id, 'Due', { name: 'Deadline' });
  w.renameAccount('Bot', 'Robot');
  stays('after an architect changed something else');
  w.setDoc(auto.id, typed('SAM@example.com'), 'Script');
  assert.deepEqual([w.readAutomation(auto.id).state, script(w, auto.id).email.to], ['Ready', ['Sam']]);
});

test('a rule that emails every run needs no action, and any other still needs one (Feature #409)', () => {
  const { w, t } = demo();
  assert.equal(row(w, make(w, t, DAILY, EVERY).id).Then, 'Email Kara');
  assert.equal(row(w, make(w, t, DAILY, { to: ['Kara', 'Sam', 'Bot'], on: ['every-run'] }).id).Then, 'Email Kara, Sam and Bot');
  for (const email of [undefined, { to: ['Kara'], on: ['failed', 'turned-off'] }]) assert.throws(() => make(w, t, DAILY, email), /at least one action, or an email on every run/);
  assert.throws(() => make(w, t, { type: 'webhook-inbound' }, EVERY), /needs an action: its email says that something arrived/);
  assert.equal(make(w, t, { type: 'webhook-inbound', record: 'id' }, EVERY).state, 'Ready');
});

test('every-run sends each person one email for the whole run, with every matched record and one detail (Feature #409)', async () => {
  const { w, t, clock, box, send } = demo();
  const wheels = task(w, t, 'Address carry-on wheels', '2026-12-12');
  task(w, t, 'Renew the lease', '2025-12-30');
  const undated = task(w, t, 'Call <Ann>');
  w.updateEntity(task(w, t, 'Closed', '2026-12-01').id, { State: 'Done' });
  const auto = make(w, t, { ...DAILY, where: [['State', '!=', 'Done']] }, { to: ['Kara', 'Sam'], on: ['every-run'] });
  fire(w, clock);
  assert.equal(w.automationRuns(auto.id)[0].email, 'pending');
  assert.deepEqual(await send(), { sent: 2 });
  assert.deepEqual(box.map((m) => m.to), ['kara@example.com', 'sam@example.com'], 'neither sees the other');
  const [mail] = box;
  assert.equal(mail.subject, 'Deadline Notification: 3 tasks matched');
  assert.match(mail.text, /^Deadline Notification\n3 tasks matched\n\n#1 Address carry-on wheels  Dec 12\n#2 Renew the lease  Dec 30, 2025\n#3 Call <Ann>  Open\n/);
  assert.ok(mail.html.includes(`${ORIGIN}/e/${wheels.id}`) && mail.html.includes('Call &lt;Ann&gt;') && !mail.html.includes('<Ann>'));
  assert.ok(mail.html.includes(`${ORIGIN}/e/${auto.id}`), 'it links the workflow');
  assert.ok(!mail.text.includes('Closed'));
  assert.notEqual(box[0].idempotencyKey, box[1].idempotencyKey);
  assert.equal(w.automationRuns(auto.id)[0].email, 'sent');
  assert.equal(w.automationRuns(auto.id)[0].failed, null);
  assert.deepEqual(await send(), { sent: 0 }, 'it goes out once');
  assert.equal(w.readEntity(undated.id).fields.State, 'Open');
});

test('the detail is the first date the where clause names, then the first date of the table, then the status (Feature #409)', () => {
  const { w, t } = demo();
  w.addField(t.id, { name: 'Review', type: 'date' });
  w.createEntity(t.id, { Name: 'A', Due: '2026-12-12', Review: '2026-12-20' });
  const detail = (where) => w.tryAutomation(null, { spec: { table: 'Ops/Task', trigger: { ...DAILY, where }, email: EVERY } }).email.lines[0].detail;
  assert.equal(detail([['State', '=', 'Open'], ['Review', 'not-empty', '']]), 'Dec 20');
  assert.equal(detail([['State', '=', 'Open']]), 'Dec 12');
  assert.equal(detail([]), 'Dec 12');
  assert.equal(detail([['Review', 'in', ['next 7 days', 'today', 'before today']], ['Due', '!=', 'no date']]), 'Dec 20', 'the first one named wins');
  w.updateEntity(w.listEntities(t.id)[0].id, { Review: null });
  assert.equal(detail([['Review', 'is-empty', '']]), 'Open', 'an empty date falls back to the status');
  const plain = w.createTable({ space: 'Ops', name: 'Note' });
  w.createEntity(plain.id, { Name: 'N' });
  const bare = w.tryAutomation(null, { spec: { table: 'Ops/Note', trigger: { type: 'schedule', cron: '0 9 * * *' }, email: EVERY } });
  assert.deepEqual([bare.email.lines[0].detail, bare.email.summary], [null, '1 record matched'], 'a table with neither, and no word of its own');
});

test('a run that matched nothing sends nothing, and a long list stops at fifty and counts the rest (Feature #409)', async () => {
  const { w, t, clock, box, send } = demo();
  const auto = make(w, t, DAILY, EVERY);
  fire(w, clock);
  assert.deepEqual(w.automationRuns(auto.id).map((r) => [r.records.count, r.email]), [[0, null]]);
  assert.deepEqual(await send(), { sent: 0 });
  for (let i = 1; i <= 62; i++) task(w, t, `T${i}`);
  w.runAutomation(auto.id);
  await send();
  assert.equal(box[0].subject, 'Deadline Notification: 62 tasks matched');
  assert.match(box[0].text, /\n#50 T50  Open\nand 12 more\n/);
  assert.ok(!box[0].text.includes('T51'));
  const made = make(w, t, { type: 'entity-created' }, EVERY, [], { name: 'New' });
  w.deleteEntity(task(w, t, 'Short lived').id);
  await send();
  assert.deepEqual([box[1].subject, /Short lived/.test(box[1].text), /\n1 you cannot open\n/.test(box[1].text)], ['New: A task is created', false, true]);
  assert.equal(w.automationRuns(made.id)[0].email, 'sent');
});

test('a rule that only emails touches no record and leaves nothing on one to undo (Feature #409)', async () => {
  const { w, t, clock, send } = demo();
  const a = task(w, t, 'A');
  const before = JSON.stringify(w.state.entities[a.id]);
  const auto = make(w, t, DAILY, EVERY);
  const undo = w.listUndo().length;
  fire(w, clock);
  await send();
  assert.equal(JSON.stringify(w.state.entities[a.id]), before);
  assert.equal(w.listUndo().length, undo);
  assert.deepEqual([row(w, auto.id).Health, w.automationRuns(auto.id)[0].records.count], ['Healthy', 1]);
});

test('a rule a record fires says what happened and lists the record; one minute of them is one email (Feature #409)', async () => {
  const { w, t, box, send } = demo();
  const rows = ['A', 'B', 'C'].map((name) => task(w, t, name, '2026-12-12'));
  const auto = make(w, t, { type: 'state-changed', field: 'State', toState: 'Done' }, EVERY);
  w.setState(rows[0].id, 'State', 'Done');
  await send();
  assert.equal(box[0].subject, 'Deadline Notification: State moves to Done');
  assert.match(box[0].text, /^Deadline Notification\nState moves to Done\n\n#1 A  Dec 12\n/);
  w.bulk([rows[1].id, rows[2].id], 'set', { values: { State: 'Done' } });
  assert.deepEqual(w.automationRuns(auto.id).map((r) => r.email), ['pending', 'pending', 'sent']);
  await send();
  assert.equal(box.length, 2, 'two records in one edit are not two emails');
  assert.match(box[1].text, /\n#2 B  Dec 12\n#3 C  Dec 12\n/);
  assert.deepEqual(w.automationRuns(auto.id).map((r) => r.email), ['sent', 'sent', 'sent']);
  w.runAutomation(auto.id, { record: rows[0].id });
  await send();
  assert.equal(box[2].subject, 'Deadline Notification: Run by hand', 'nothing moved');
  const made = make(w, t, { type: 'entity-created' }, EVERY, [], { name: 'New work' });
  task(w, t, 'D');
  await send();
  assert.equal(box[3].subject, 'New work: A task is created');
  assert.equal(w.automationRuns(made.id)[0].email, 'sent');
});

test('failed sends the step and the reason once for one failure, a replay that fails again included (Feature #409)', async () => {
  const hook = await endpoint();
  try {
    const { w, t, clock, box, send } = demo();
    w.deliveryAttempts = 1;
    const auto = make(w, t, { type: 'entity-created' }, { to: ['Kara'], on: ['failed'] }, [NOTE, { type: 'webhook', url: hook.url }]);
    task(w, t, 'Fine');
    await w.automationsSettled();
    assert.deepEqual(await send(), { sent: 0 }, 'a run that lands sends nothing');
    hook.fail(503, 503);
    const lost = task(w, t, 'Lost');
    await w.automationsSettled();
    assert.equal(w.automationRuns(auto.id)[0].email, 'pending');
    await send();
    assert.equal(box[0].subject, 'Deadline Notification: Failed at step 2');
    assert.match(box[0].text, new RegExp(`Step 2, webhook: POST 127\\.0\\.0\\.1:${hook.port}: HTTP 503; gave up after 1 attempt`));
    assert.match(box[0].text, /#2 Lost/);
    assert.ok(box[0].html.includes(lost.id));
    const [letter] = w.listEntities(w.getTable('System/Failed Deliveries').id);
    clock.t += HOUR;
    w.replayDelivery(letter.id);
    await w.automationsSettled();
    assert.equal(w.automationRuns(auto.id)[0].outcome, 'failed');
    assert.deepEqual(await send(), { sent: 0 }, 'the same run failing again is not news');
    assert.deepEqual([w.automationRuns(auto.id)[0].email, w.automationRuns(auto.id)[0].failed.type], ['sent', 'webhook']);
  } finally { await hook.close(); }
});

test('every-run covers a failed run with that same one email, never two (Feature #409)', async () => {
  const { w, t, box, send } = demo();
  const bad = { type: 'upsert-row', table: 'Ops/Task', key: 'Notes', fields: { Notes: 'row.Nope' } };
  make(w, t, { type: 'entity-created' }, EVERY, [bad], { name: 'One' });
  make(w, t, { type: 'entity-created' }, { to: ['Kara'], on: ['every-run', 'failed'] }, [bad], { name: 'Two' });
  make(w, t, { type: 'entity-created' }, { to: ['Kara'], on: ['turned-off'] }, [bad], { name: 'Three' });
  task(w, t, 'A');
  await send();
  assert.deepEqual(box.map((m) => m.subject), ['One: Failed at step 1', 'Two: Failed at step 1']);
});

test('every-run sends the failed email when a run breaks before it reaches a record, and nothing when none matched (Issue #2140)', async () => {
  const { w, t, clock, box, send } = demo();
  const page = w.createTable({ space: 'Ops', name: 'Page' });
  const site = w.createTable({ space: 'Ops', name: 'Site' });
  w.addField(page.id, { name: 'Seen', type: 'date' });
  w.addRelation(t.id, { name: 'About', targetDbs: [page.id, site.id], cardinality: 'many-to-one' });
  const a = task(w, t, 'A', null, { About: w.createEntity(page.id, { Name: 'Home' }).id });
  const auto = make(w, t, { type: 'schedule', cron: '0 17 * * *', where: [['About.Seen', '=', 'today']] }, EVERY, [NOTE]);
  fire(w, clock);
  assert.deepEqual([w.automationRuns(auto.id)[0].outcome, await send()], ['succeeded', { sent: 0 }], 'no record matched');
  w.updateEntity(a.id, { About: w.createEntity(site.id, { Name: 'Shop' }).id });
  clock.t += 24 * HOUR - 40_000;
  fire(w, clock);
  await send();
  const [run] = w.automationRuns(auto.id);
  assert.deepEqual([run.outcome, run.records.count, run.email], ['failed', 0, 'sent']);
  assert.deepEqual(box.map((m) => m.subject), ['Deadline Notification: Failed at its where filter']);
  assert.match(box[0].text, /Seen/);
});

test('turned-off says who switched the rule Off, once, and a rule back On first says nothing (Feature #409)', async () => {
  const { w, t, sam, box, send } = demo();
  const auto = make(w, t, DAILY, { to: ['Kara'], on: ['turned-off'] }, [NOTE]);
  w.asAccount({ ...sam, role: 'architect' }, () => w.updateAutomation(auto.id, { enabled: false }));
  w.updateAutomation(auto.id, { name: 'Renamed' });
  await send();
  assert.deepEqual(box.map((m) => m.subject), ['Renamed: Switched Off by Sam']);
  assert.match(box[0].text, /It does not run again until someone switches it On\./);
  assert.deepEqual(await send(), { sent: 0 });
  w.updateEntity(auto.id, { On: true });
  w.updateEntity(auto.id, { On: false });
  w.updateEntity(auto.id, { On: true });
  assert.deepEqual(await send(), { sent: 0 }, 'it is On again by the time the email would leave');
  w.updateEntity(auto.id, { On: false });
  await send();
  assert.equal(box.length, 2, 'a second switch is a second email');
  assert.deepEqual(w.automationRuns(auto.id), [], 'a switch is not a run');
});

test('with no mail provider the steps land and the run reads failed at its email, with the reason on the run and in Health (Feature #409, Issue #2165)', async () => {
  const { w, t, clock, box, send } = demo();
  const a = task(w, t, 'A');
  const auto = make(w, t, DAILY, EVERY, [NOTE]);
  fire(w, clock);
  assert.deepEqual(await w.runMaintenance({ origin: ORIGIN }), { sent: 0 });
  assert.equal(w.readEntity(a.id).fields.Notes, 'seen');
  const [run] = w.automationRuns(auto.id);
  assert.deepEqual([run.outcome, run.email], ['failed', 'failed']);
  assert.deepEqual(run.failed, { step: null, type: 'email', error: 'this server has no mail provider: set WEAVE_MAIL_KEY and WEAVE_MAIL_FROM' });
  assert.deepEqual([row(w, auto.id).Health, row(w, auto.id)['Health Reason']], ['Warning', `Email was not sent: ${run.failed.error}`]);
  await send();
  assert.deepEqual(box, [], 'a provider set up later does not send old mail');
  w.runAutomation(auto.id);
  await w.runMaintenance({ mail: async () => ({}) });
  assert.match(w.automationRuns(auto.id)[0].failed.error, /no public address for the links/);
});

test('a provider that refuses is final, one that is down is tried again with the same email and key, eight times at most (Feature #409)', async () => {
  const { w, t, clock, box, send } = demo();
  task(w, t, 'A');
  const auto = make(w, t, DAILY, EVERY);
  const answer = (status) => async () => { throw Object.assign(new Error(`Resend answered ${status}`), { status }); };
  w.runAutomation(auto.id);
  await send(answer(401));
  const [refused] = w.automationRuns(auto.id);
  assert.deepEqual([refused.outcome, refused.email, refused.failed], ['failed', 'failed', { step: null, type: 'email', error: 'the mail provider answered 401' }]);

  w.runAutomation(auto.id);
  await send(answer(500));
  const newest = () => { const [x] = w.automationRuns(auto.id); return [x.outcome, x.email, x.failed]; };
  assert.deepEqual(newest(), ['succeeded', 'pending', null], 'an email still on its way has not failed');
  await send(answer(500));
  assert.equal(box.length, 2, 'it waits before the next try');
  w.updateEntity(w.listEntities(t.id)[0].id, { Name: 'Renamed since' });
  clock.t += 61_000;
  await send();
  assert.deepEqual(box[2], box[1], 'a retry is the very same email');
  assert.deepEqual(newest(), ['succeeded', 'sent', null]);
  assert.equal(row(w, auto.id).Health, 'Healthy');

  w.runAutomation(auto.id);
  const before = box.length;
  for (let i = 0; i < 10; i++) { clock.t += HOUR; await send(answer(503)); }
  assert.equal(box.length - before, 8);
  assert.equal(w.automationRuns(auto.id)[0].email, 'failed');
});

test('a run whose email failed reads failed over MCP and on the space home, a failed step keeps its own reason, and one lost email among several counts (Issue #2165)', async () => {
  const { w, t, send } = demo();
  task(w, t, 'A');
  const auto = make(w, t, DAILY, { to: ['Kara', 'Sam'], on: ['every-run', 'failed'] }, [NOTE]);
  const refuse = (who) => send(async (m) => { if (m.to === who) throw Object.assign(new Error('no'), { status: 401 }); return { id: 'x' }; });
  w.runAutomation(auto.id);
  await refuse('sam@example.com');
  const lost = { step: null, type: 'email', error: 'Sam: the mail provider answered 401' };
  const mcp = await dispatchTool(w, 'weave_automations', { action: 'runs', automation: auto.id });
  assert.deepEqual([mcp.runs[0].outcome, mcp.runs[0].failed], ['failed', lost]);
  const home = w.spaceHome('Ops').runs[0];
  assert.deepEqual([home.outcome, home.failedStep], ['attention', { step: null, error: `Email was not sent: ${lost.error}` }]);

  w.updateAutomation(auto.id, { actions: [{ type: 'set-field', field: 'Due', value: '{{Name}}' }] });
  w.runAutomation(auto.id);
  await refuse('sam@example.com');
  const [broken] = w.automationRuns(auto.id);
  assert.deepEqual([broken.outcome, broken.email, broken.failed.step, broken.failed.type], ['failed', 'failed', 1, 'set-field']);
});

test('a run a replay mends reads succeeded, though the email about its failure was lost before or after (Issue #2165)', async () => {
  const hook = await endpoint();
  try {
    const { w, t, send } = demo();
    w.deliveryAttempts = 1;
    task(w, t, 'A');
    const auto = make(w, t, DAILY, { to: ['Kara'], on: ['failed'] }, [{ type: 'webhook', url: hook.url }]);
    const refuse = () => send(async () => { throw Object.assign(new Error('no'), { status: 401 }); });
    for (const first of ['email', 'replay']) {
      hook.fail(503);
      w.runAutomation(auto.id);
      await w.automationsSettled();
      const letter = w.query('System/Failed Deliveries', { where: [['Status', '=', 'Failed']] }).items[0];
      if (first === 'email') await refuse();
      w.replayDelivery(letter.id);
      await w.automationsSettled();
      if (first === 'replay') await refuse();
      const [run] = w.automationRuns(auto.id);
      assert.deepEqual([run.outcome, run.failed, run.email], ['succeeded', null, null], `${first} first`);
    }
  } finally { await hook.close(); }
});

test('a person with no address, or no account any more, is named, and the others still get theirs (Feature #409)', async () => {
  const { w, t, box, send } = demo();
  task(w, t, 'A');
  const auto = make(w, t, DAILY, { to: ['Kara', 'Bot', 'Sam'], on: ['every-run'] });
  w.deleteAccount('Sam');
  assert.equal(w.readAutomation(auto.id).state, 'Ready', 'a person leaving does not stop the rule');
  w.runAutomation(auto.id);
  assert.deepEqual(await send(), { sent: 1 });
  assert.deepEqual(box.map((m) => m.to), ['kara@example.com']);
  const [run] = w.automationRuns(auto.id);
  assert.deepEqual([run.outcome, run.email], ['succeeded', 'failed'], 'people who cannot get it are skipped, which fails nothing');
  assert.equal(run.failed.error, 'Bot has no email address in weave; Sam has no account in this workspace any more');
  assert.throws(() => w.updateAutomation(auto.id, { email: { to: ['Nobody'], on: ['failed'] } }), /'Nobody' has no account/);
  assert.equal(w.updateAutomation(auto.id, { trigger: { ...DAILY, cron: '0 9 * * *' } }).state, 'Ready', 'another part still saves');
});

test('an email left waiting survives a restart, and one that waited a day is not sent (Feature #409)', async () => {
  const path = join(tempDir('weave-rule-mail-'), 'acme.db');
  const first = demo({ path });
  task(first.w, first.t, 'A');
  const auto = make(first.w, first.t, DAILY, EVERY);
  first.w.runAutomation(auto.id);
  await first.send(async () => { throw new Error('network'); });
  first.w.store.close();
  const again = new Weave({ path });
  again.now = () => new Date(first.clock.t + 2 * 60_000);
  let second;
  await again.runMaintenance({ origin: 'https://moved.example.com', mail: async (m) => { second = m; return { id: 'x' }; } });
  assert.deepEqual(second, first.box[0]);
  assert.equal(again.automationRuns(auto.id)[0].email, 'sent');
  again.runAutomation(auto.id);
  again.now = () => new Date(first.clock.t + 30 * HOUR);
  let late = 0;
  await again.runMaintenance({ origin: ORIGIN, mail: async () => { late++; } });
  assert.equal(late, 0);
  assert.match(again.automationRuns(auto.id)[0].failed.error, /waited more than 23 hours/);
  again.store.close();
});

test('an address sits only on the waiting email: no export, answer or Script carries it, and it goes when the email does (Feature #409)', async () => {
  const { w, t, send } = demo();
  task(w, t, 'A');
  const auto = make(w, t, DAILY, EVERY);
  w.runAutomation(auto.id);
  await send(async () => { throw new Error('network'); });
  const address = /kara@example\.com/;
  assert.ok(!address.test(JSON.stringify(w.exportJSON())));
  const editor = (fn) => withViewers({ of: () => ({ accountId: 'someone', role: 'editor' }) }, fn);
  for (const read of [() => w.readAutomation(auto.id), () => w.automationRuns(auto.id), () => w.listAutomations(), () => w.readEntity(auto.id), () => w.tryAutomation(auto.id)]) {
    assert.ok(!address.test(JSON.stringify(editor(read))), String(read));
  }
  const back = new Weave();
  back.importJSON(w.exportJSON());
  let sent = 0;
  await back.runMaintenance({ origin: ORIGIN, mail: async () => { sent++; } });
  assert.equal(sent, 0, 'a copy of the workspace does not send it a second time');
  assert.equal(back.automationRuns(auto.id)[0].email, null, 'and does not read as if it still will');
  assert.equal(back.readAutomation(auto.id).state, 'Ready');
  const kept = () => JSON.stringify(w.state.entities[auto.id]);
  assert.ok(address.test(kept()));
  w.now = () => new Date('2026-12-23T18:00:00Z');
  await send();
  assert.ok(!address.test(kept()));
});

test('update, a null part, renames, a restored version and a build spec all carry email (Feature #409)', async () => {
  const { w, t, box, send } = demo();
  const auto = make(w, t, DAILY, EVERY, [{ type: 'add-comment', text: 'Due {{Due}}' }]);
  w.actor = 'another agent';
  assert.deepEqual(w.updateAutomation(auto.id, { email: { to: ['Sam'], on: ['failed'] } }).email, { to: ['Sam'], on: ['failed'] });
  w.restoreDocRevision(auto.id, 'Script', w.listDocRevisions(auto.id, 'Script').revisions.at(-1).seq);
  assert.deepEqual(w.readAutomation(auto.id).email, EVERY);
  w.updateAutomation(auto.id, { email: { to: ['Sam'], on: ['failed'] } });
  w.updateField(t.id, 'Due', { name: 'Deadline' });
  w.updateField(t.id, 'State', { name: 'Stage' });
  assert.deepEqual([script(w, auto.id).email, script(w, auto.id).actions[0].text], [{ to: ['Sam'], on: ['failed'] }, 'Due {{Deadline}}']);
  w.renameAccount('Sam', 'Samantha');
  assert.deepEqual(script(w, auto.id).email.to, ['Samantha'], 'the Script follows the person');
  w.setDoc(auto.id, JSON.stringify({ ...script(w, auto.id), email: { to: ['sam@example.com'], on: ['failed'] } }), 'Script');
  assert.deepEqual(script(w, auto.id).email.to, ['Samantha'], 'an address typed into the Script is kept as the name');
  const off = w.updateAutomation(auto.id, { email: null });
  assert.deepEqual([off.email, 'email' in script(w, auto.id)], [null, false]);

  const rule = { name: 'Built', trigger: { type: 'entity-created' }, email: EVERY };
  const spec = { spaces: [{ name: 'Lab', tables: [{ name: 'Sample', automations: [rule] }] }] };
  const built = w.build(spec);
  assert.deepEqual([built.ok, built.ignored], [true, []], JSON.stringify(built));
  assert.deepEqual(w.describeAutomations('Lab/Sample')[0].email, EVERY);
  const differs = w.build({ spaces: [{ name: 'Lab', tables: [{ name: 'Sample', automations: [{ ...rule, email: { to: ['Kara'], on: ['every-run', 'failed'] } }] }] }] });
  assert.deepEqual(differs.ignored[0].keys, ['email']);
  const refused = w.build({ spaces: [{ name: 'Lab', tables: [{ name: 'Other', automations: [{ ...rule, email: { to: ['Nobody'], on: ['every-run'] } }] }] }] }, { dryRun: true });
  assert.match(refused.errors[0].error, /'Nobody' has no account/);
  w.createEntity('Lab/Sample', { Name: 'S1' });
  await send();
  assert.equal(box[0].subject, 'Built: A record is created');
});

test('try answers the email a run would send, drawn from what the real one uses (Feature #409)', async () => {
  const { w, t, box, send } = demo();
  const wheels = task(w, t, 'Address carry-on wheels', '2026-12-12');
  const lease = task(w, t, 'Renew the lease');
  const auto = make(w, t, DAILY, { to: ['Kara', 'Sam'], on: ['every-run'] }, [{ type: 'set-field', field: 'State', value: 'Done' }]);
  const tried = w.tryAutomation(auto.id);
  assert.deepEqual(tried.email, {
    to: ['Kara', 'Sam'], subject: 'Deadline Notification: 2 tasks matched', heading: 'Deadline Notification', summary: '2 tasks matched',
    lines: [
      { id: wheels.id, publicId: 1, name: 'Address carry-on wheels', detail: 'Dec 12' },
      { id: lease.id, publicId: 2, name: 'Renew the lease', detail: 'Done' },
    ],
    count: 2,
  }, 'read after the steps, as the email is');
  assert.deepEqual([box, w.state.entities[auto.id].mail], [[], undefined]);
  w.runAutomation(auto.id);
  await send();
  assert.equal(box[0].subject, tried.email.subject);
  for (const line of tried.email.lines) assert.ok(box[0].text.includes(`#${line.publicId} ${line.name}  ${line.detail}`));

  const spec = { table: 'Ops/Task', trigger: { type: 'state-changed', field: 'State', toState: 'Done' }, email: EVERY };
  task(w, t, 'Open one');
  const fired = w.tryAutomation(null, { spec: { ...spec, name: 'Close out' } });
  assert.deepEqual([fired.email.heading, fired.email.summary, fired.email.lines.map((x) => [x.name, x.detail]), fired.email.count], ['Close out', 'State moves to Done', [['Open one', 'Done']], 1]);
  assert.equal(w.tryAutomation(null, { spec }).email.heading, 'Untitled workflow');
  const none = (email, trigger = DAILY) => w.tryAutomation(null, { spec: { table: 'Ops/Task', trigger, actions: [NOTE], email } }).email;
  assert.equal(none({ to: ['Kara'], on: ['failed', 'turned-off'] }), null);
  assert.equal(none(undefined), null);
  assert.equal(none(EVERY, { ...DAILY, where: [['Name', '=', 'Nobody']] }), null, 'no record, no email');
  const failing = w.tryAutomation(null, { spec: { table: 'Ops/Task', trigger: DAILY, actions: [NOTE, { type: 'set-field', field: 'Due', value: '{{Name}}' }], email: EVERY } });
  assert.deepEqual([failing.email.summary, failing.email.count], ['Failed at step 2', 1]);
});

test('a person who may not open a record gets the count and not its name (Feature #409)', async () => {
  const { w, t, box, send } = demo();
  w.createSpace({ name: 'Sales' });
  w.createTable({ space: 'Sales', name: 'Deal' });
  w.addField('Sales/Deal', { name: 'Remote Id', type: 'text' });
  const auto = make(w, t, { type: 'webhook-inbound', key: 'id' }, { to: ['Kara', 'Sam'], on: ['every-run'] }, [{ type: 'upsert-row', table: 'Sales/Deal', key: 'Remote Id', fields: { 'Remote Id': 'trigger.body.id', Name: 'trigger.body.title' } }]);
  w.updateSpace('Sales', { access: 'private' });
  const { secret, endpoint: hook } = w.revealHookSecret(auto.id);
  const bytes = Buffer.from(JSON.stringify({ id: 'r1', title: 'Acme secret' }));
  const stamp = String(Math.floor(w.now().getTime() / 1000));
  const headers = { 'x-weave-timestamp': stamp, 'x-weave-signature': `sha256=${createHmac('sha256', secret).update(`${stamp}.${bytes}`).digest('hex')}` };
  await w.receiveHook(hook.split('/').at(-1), { bytes, header: (name) => headers[name.toLowerCase()], size: bytes.length });
  await w.automationsSettled();
  await send();
  const [kara, sam] = box;
  assert.match(kara.text, /#1 Acme secret/);
  assert.equal(sam.to, 'sam@example.com', 'Sam can open the table the rule runs on');
  assert.ok(!/Acme secret/.test(JSON.stringify(sam)));
  assert.match(sam.text, /\n1 you cannot open\n/);
});

test('a person who leaves gets no retry, and one added before the email leaves gets it (Feature #409)', async () => {
  const { w, t, clock, box, send } = demo();
  const a = task(w, t, 'A');
  const auto = make(w, t, DAILY, { to: ['Kara', 'Sam'], on: ['every-run'] });
  w.runAutomation(auto.id);
  await send(async () => { throw new Error('network'); });
  assert.equal(box.length, 2);
  w.deleteAccount('Sam');
  assert.ok(JSON.stringify(w.state.entities[auto.id].mail).includes('sam@example.com'));
  clock.t += 2 * 60_000;
  await send();
  assert.deepEqual(box.slice(2).map((m) => m.to), ['kara@example.com']);
  assert.equal(w.automationRuns(auto.id)[0].failed.error, 'Sam has no account in this workspace any more');
  assert.ok(!JSON.stringify(w.state.entities[auto.id]).includes('sam@example.com'));

  member(w, 'Dana', 'editor', 'dana@example.com');
  const made = make(w, t, { type: 'field-updated', field: 'Notes' }, EVERY, [], { name: 'Notes' });
  w.updateEntity(a.id, { Notes: 'one' });
  w.updateAutomation(made.id, { email: { to: ['Kara', 'Dana'], on: ['every-run'] } });
  w.updateEntity(a.id, { Notes: 'two' });
  const before = box.length;
  await send();
  assert.deepEqual(box.slice(before).map((m) => m.to), ['kara@example.com', 'kara@example.com', 'dana@example.com']);
  assert.deepEqual(w.automationRuns(made.id).map((r) => r.email), ['sent', 'sent']);
});

test('a rule kept on the hub emails the people of the workspace its table is in (Feature #409)', async () => {
  const path = join(tempDir('weave-rule-mail-hub-'), 'root.db');
  const root = new Weave({ path });
  root.updateWorkspace({ name: 'root' });
  member(root, 'Rooter', 'architect', 'rooter@example.com');
  const { w: one, t, sam, clock, box, send } = demo();
  root.now = one.now;
  one.updateWorkspace({ name: 'one' });
  one.joinRegistry(root);
  assert.throws(() => make(one, t, DAILY, { to: ['Rooter'], on: ['every-run'] }), /'Rooter' has no account/);
  const a = task(one, t, 'A');
  const auto = make(one, t, { type: 'field-updated', field: 'Notes' }, { to: ['Kara'], on: ['every-run', 'turned-off'] });
  one.updateEntity(a.id, { Notes: 'x' });
  assert.deepEqual(await root.runMaintenance({ origin: ORIGIN, mail: async (m) => { box.push(m); } }), { sent: 0 }, 'the workspace of the table sends it');
  await send(async () => { throw new Error('network'); });
  assert.match(box[0].text, /\nNotes changes\n\n#1 A  Open\n/);
  assert.match(box[0].text, /in the one workspace/);
  const other = new Weave({ path });
  assert.equal(other.state.entities[auto.id].mail[0].parts[0].mailAttempts, 1, 'the claim is on disk where the rule is');
  other.store.close();
  clock.t += 2 * 60_000;
  await send();
  assert.deepEqual([box.length, one.automationRuns(auto.id)[0].email, root.automationRuns(auto.id)[0].email], [2, 'sent', 'sent']);
  one.asAccount({ ...sam, role: 'architect' }, () => one.updateAutomation(auto.id, { enabled: false }));
  await send();
  assert.equal(box[2].subject, 'Deadline Notification: Switched Off by Sam');
  root.store.close();
});

test('MCP, REST and the CLI set the email of a rule with one answer (Feature #409)', async () => {
  const path = join(tempDir('weave-rule-mail-doors-'), 'acme.db');
  const { w, kara } = demo({ path });
  const email = { to: ['Kara'], on: ['every-run'] };
  const viaMcp = dispatchTool(w, 'weave_create_automation', { db: 'Ops/Task', name: 'Mcp', trigger: DAILY, email });
  assert.deepEqual(viaMcp.email, email);
  assert.deepEqual(dispatchTool(w, 'weave_automations', { action: 'update', automation: 'Mcp', patch: { email: { to: ['Sam'], on: ['failed', 'every-run'] } } }).email, { to: ['Sam'], on: ['every-run', 'failed'] });
  const { server } = await startServer(w, { port: 0, mail: null });
  const base = `http://127.0.0.1:${server.address().port}`;
  const http = async (method, at, body) => {
    const res = await fetch(base + at, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${kara.token}` }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  try {
    const made = await http('POST', '/api/automations', { db: 'Ops/Task', name: 'Rest', trigger: DAILY, email });
    assert.deepEqual([made.status, made.json.email], [201, email]);
    assert.equal((await http('PATCH', '/api/automations/Rest', { email: null })).status, 400, 'a rule with nothing left to do is refused');
    assert.equal((await http('POST', '/api/automations', { db: 'Ops/Task', name: 'No', trigger: DAILY, email: { to: ['Nobody'], on: ['failed'] } })).status, 400);
  } finally { server.closeAllConnections(); await new Promise((done) => server.close(done)); }
  w.store.close();
  const env = { ...process.env, WEAVE_KEYSTORE: w.keystorePath, WEAVE_ACTOR: 'agent' };
  const r = spawnSync(process.execPath, ['--no-warnings', BIN, 'automation', 'create', 'Ops/Task', '--name', 'Cli', '--trigger', JSON.stringify(DAILY), '--email', JSON.stringify(email), '--data', path], { encoding: 'utf8', env, timeout: 120_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).email, email);
});

test('the email lays out in light and dark, keeps its subject on one line and escapes what it lists (Feature #409)', () => {
  const card = {
    heading: 'Due\r\nBcc: victim@example.com', summary: '2 tasks matched', count: 2, notes: ['<script>x</script>'],
    lines: [{ id: 'a', publicId: 1, name: '<img src=x onerror=alert(1)>', detail: 'Dec 12' }, { id: 'b', publicId: 2, name: 'Plain', detail: null }],
    workspace: 'acme', ruleUrl: `${ORIGIN}/e/rule`, recordUrl: (id) => (id === 'b' ? 'javascript:alert(1)' : `${ORIGIN}/e/${id}`), origin: ORIGIN,
  };
  for (const theme of ['light', 'dark']) {
    const m = ruleEmail({ ...card, theme });
    assert.equal(m.subject, 'Due Bcc: victim@example.com: 2 tasks matched');
    assert.ok(m.html.includes(`email-lockup-${theme}.png`) && m.html.includes('max-width:600px'));
    assert.ok(m.html.includes('#1 &lt;img src=x') && m.html.includes(`href="${ORIGIN}/e/a"`));
    assert.doesNotMatch(m.html, /<script>|<img src=x|javascript:/);
    assert.match(m.text, /\n#2 Plain\n/);
  }
});

test('every-run goes out for an item from outside even when no step touches a record, and the dry run shows it (Issue #2194)', async () => {
  const { w, t, box, send } = demo();
  const auto = make(w, t, { type: 'webhook-inbound', key: 'id' }, EVERY, [{ type: 'start-run', name: 'Job {{trigger.body.id}}' }]);
  const tried = w.tryAutomation(auto.id).email;
  assert.deepEqual([tried.to, tried.subject, tried.count], [['Kara'], 'Deadline Notification: An event is posted', 0]);
  const { secret } = w.revealHookSecret(auto.id);
  const post = (id) => w.receiveHook(auto.hook.path.split('/').at(-1), { bytes: Buffer.from(JSON.stringify({ id })), header: (n) => (n === 'x-weave-secret' ? secret : undefined) });
  assert.equal(post('a').answer.ran, 1);
  await send();
  const [run] = w.automationRuns(auto.id);
  assert.deepEqual([run.outcome, run.records.count, run.email], ['succeeded', 0, 'sent']);
  assert.deepEqual(box.map((m) => m.subject), ['Deadline Notification: An event is posted']);
  post('b');
  post('c');
  await send();
  assert.equal(box.length, 2, 'posts in one minute share an email');
});

test('the server tick sends it, through the sender that run confirmations use (Feature #409)', { timeout: 10_000 }, async () => {
  const { w, t } = demo();
  task(w, t, 'A');
  const auto = make(w, t, DAILY, EVERY);
  w.runAutomation(auto.id);
  const run = w.startRun({ name: 'Nightly', recipient: 'owner@example.com' });
  w.updateRun(run.id, { status: 'succeeded' });
  const got = [];
  const { server } = await startServer(w, { port: 0, origin: ORIGIN, scheduleEvery: 10, mail: async (m) => { got.push(m); return { id: 'x' }; } });
  try {
    const until = Date.now() + 5000;
    while (got.length < 2 && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(got.map((m) => m.to).sort(), ['kara@example.com', 'owner@example.com']);
  } finally { server.closeAllConnections(); await new Promise((done) => server.close(done)); }
});
