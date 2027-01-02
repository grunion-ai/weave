import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Weave, SCHEDULE_ROW_BUDGET } from '../src/engine.js';
import { dispatchTool } from '../src/mcp.js';
import { parseCron, cronMatches, zonedParts, dueBetween, nextDue, armSchedules } from '../src/schedule.js';
import { startServer } from '../src/server.js';
import { receiver, reply } from './lib/receiver.mjs';
import { tempDir } from './lib/temp.mjs';

const read = (w, id) => w.readEntity(id);
const lastRun = (w, id) => w.state.entities[id].values[w.getField('System/Workflows', 'Last Run').id];
const LA = 'America/Los_Angeles';
const T = (iso) => new Date(iso);

function demo() {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  const t = w.createTable({ space: 'Ops', name: 'Task' });
  w.addField(t.id, { name: 'State', type: 'workflow', config: { states: [{ name: 'Open', default: true }, { name: 'Done', category: 'done' }] } });
  w.addField(t.id, { name: 'Flag', type: 'checkbox' });
  const a = w.createEntity(t.id, { Name: 'A' });
  const b = w.createEntity(t.id, { Name: 'B' });
  const done = w.createEntity(t.id, { Name: 'Done one' });
  w.setState(done.id, 'State', 'Done');
  return { w, t, a, b, done };
}

const nudge = {
  name: 'Morning nudge',
  trigger: { type: 'schedule', cron: '0 9 * * *', zone: LA, where: [['State', '!=', 'Done']] },
  actions: [{ type: 'set-field', field: 'Flag', value: true }, { type: 'add-comment', text: 'Nudged on {{Today:iso}}' }],
};

test('parseCron accepts five fields with lists, ranges and steps, and refuses what is not a schedule', () => {
  const c = parseCron('*/15 9-17 1,15 * 1-5');
  assert.deepEqual([...c.minute], [0, 15, 30, 45]);
  assert.deepEqual([...c.hour], [9, 10, 11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual([...c.day], [1, 15]);
  assert.equal(c.month, null, 'a star is no constraint');
  assert.deepEqual([...c.weekday], [1, 2, 3, 4, 5]);
  assert.equal(parseCron('0 9 * * 7').weekday.has(0), true, '7 is Sunday too');
  assert.equal(parseCron(' 0  9 * * * ').text, '0 9 * * *', 'the text is normalised');
  assert.throws(() => parseCron('0 9 * *'), /five fields/);
  assert.throws(() => parseCron('60 9 * * *'), /minute/);
  assert.throws(() => parseCron('0 24 * * *'), /hour/);
  assert.throws(() => parseCron('0 9 0 * *'), /day/);
  assert.throws(() => parseCron('0 9 * 13 *'), /month/);
  assert.throws(() => parseCron('0 9 * * 8'), /weekday/);
  assert.throws(() => parseCron('a b c d e'), /minute/);
  assert.throws(() => parseCron(''), /five fields/);
});

test('cronMatches follows cron: day-of-month and weekday are OR when both are set, AND with a star', () => {
  const at = { minute: 0, hour: 9, day: 15, month: 3, weekday: 1 };
  assert.equal(cronMatches(parseCron('0 9 * * *'), at), true);
  assert.equal(cronMatches(parseCron('0 9 15 * 5'), at), true, 'day matches, weekday does not: OR says yes');
  assert.equal(cronMatches(parseCron('0 9 16 * 1'), at), true, 'weekday matches, day does not: OR says yes');
  assert.equal(cronMatches(parseCron('0 9 16 * 5'), at), false);
  assert.equal(cronMatches(parseCron('0 9 16 * *'), at), false, 'a star weekday leaves the day to decide');
  assert.equal(cronMatches(parseCron('0 9 * * 5'), at), false, 'a star day leaves the weekday to decide');
  assert.equal(cronMatches(parseCron('1 9 * * *'), at), false);
});

test('zonedParts reads the wall clock of a zone, and dueBetween finds a due minute in a window', () => {
  assert.deepEqual(zonedParts(T('2027-03-10T17:00:00Z'), LA), { minute: 0, hour: 9, day: 10, month: 3, weekday: 3 });
  assert.deepEqual(zonedParts(T('2027-03-10T17:00:00Z'), 'UTC'), { minute: 0, hour: 17, day: 10, month: 3, weekday: 3 });
  assert.deepEqual(zonedParts(T('2027-01-01T00:30:00Z'), 'Asia/Tokyo'), { minute: 30, hour: 9, day: 1, month: 1, weekday: 5 });
  const cron = parseCron('0 9 * * *');
  assert.equal(dueBetween(cron, LA, T('2027-03-10T16:59:30Z'), T('2027-03-10T17:00:10Z'))?.toISOString(), '2027-03-10T17:00:00.000Z');
  assert.equal(dueBetween(cron, LA, T('2027-03-10T17:00:10Z'), T('2027-03-10T17:00:50Z')), null, 'the minute mark already passed');
  assert.equal(dueBetween(cron, LA, T('2027-03-10T17:00:00Z'), T('2027-03-10T17:00:50Z')), null, 'the window is open at its start');
  assert.equal(dueBetween(cron, LA, T('2027-03-01T17:00:10Z'), T('2027-03-10T18:00:00Z'))?.toISOString(), '2027-03-10T17:00:00.000Z', 'a long window answers the newest due minute');
  assert.equal(dueBetween(cron, LA, T('2026-01-01T00:00:00Z'), T('2027-03-10T18:00:00Z'))?.toISOString(), '2027-03-10T17:00:00.000Z', 'a window older than seven days is cut to seven');
  assert.equal(dueBetween(parseCron('30 2 * * *'), LA, T('2027-03-14T09:00:00Z'), T('2027-03-14T11:00:00Z')), null, 'a wall-clock minute DST skips never comes due');
});

test('nextDue names the first due minute after an instant: tonight, a weekday, a leap day, or never (Feature #409)', () => {
  const next = (cron, zone, after) => nextDue(parseCron(cron), zone, T(after))?.toISOString() ?? null;
  assert.equal(next('0 9 * * *', LA, '2027-03-10T16:59:30Z'), '2027-03-10T17:00:00.000Z');
  assert.equal(next('0 9 * * *', LA, '2027-03-10T17:00:00Z'), '2027-03-11T17:00:00.000Z', 'the minute it is asked in has started already');
  assert.equal(next('*/15 * * * *', 'UTC', '2027-03-10T17:07:12Z'), '2027-03-10T17:15:00.000Z');
  assert.equal(next('30 8 * * 1-5', 'UTC', '2027-03-12T09:00:00Z'), '2027-03-15T08:30:00.000Z', 'Friday morning waits for Monday');
  assert.equal(next('0 0 1 * *', 'Asia/Tokyo', '2027-03-10T00:00:00Z'), '2027-03-31T15:00:00.000Z');
  assert.equal(next('0 6 13 * 5', 'UTC', '2027-03-01T00:00:00Z'), '2027-03-05T06:00:00.000Z', 'a day and a weekday are OR, as when it fires');
  assert.equal(next('0 12 29 2 *', 'UTC', '2027-03-01T00:00:00Z'), '2028-02-29T12:00:00.000Z');
  assert.equal(next('0 12 30 2 *', 'UTC', '2027-03-01T00:00:00Z'), null, 'a date no year has');
  assert.equal(next('30 2 * * *', LA, '2027-03-14T00:00:00Z'), '2027-03-15T09:30:00.000Z', 'daylight saving skips 02:30 that night');
});

test('nextDue agrees with a scan of every minute, across both clock changes and half-hour zones (Feature #409)', () => {
  const zones = [LA, 'UTC', 'Asia/Kolkata', 'Australia/Lord_Howe', 'Africa/Casablanca'];
  const crons = ['0 9 * * *', '30 1 * * *', '30 2 * * *', '15 0 * * *', '59 23 * * *', '*/20 3 * * 0', '45 */6 1,14,15 * *'];
  for (const from of ['2027-03-13T12:00:00Z', '2027-04-03T02:10:00Z', '2027-10-02T09:00:00Z', '2027-11-06T20:00:00Z']) {
    for (const zone of zones) for (const text of crons) {
      const cron = parseCron(text);
      const got = nextDue(cron, zone, T(from));
      let scan = null;
      for (let t = Date.parse(from) + 60_000; t <= got.getTime() && !scan; t += 60_000) if (cronMatches(cron, zonedParts(new Date(t), zone))) scan = new Date(t);
      assert.equal(got.toISOString(), scan?.toISOString(), `${text} in ${zone} after ${from}`);
    }
  }
});

test('a rule that names its hours runs once on the night the clocks go back, and one that runs every hour runs through both (Issue #2195)', () => {
  const fired = (text, zone, from, to) => {
    const cron = parseCron(text);
    const out = [];
    for (let t = Date.parse(from); t < Date.parse(to); t += 60_000) {
      const due = dueBetween(cron, zone, new Date(t), new Date(t + 60_000));
      if (due) out.push(due.toISOString().slice(11, 16));
    }
    return out;
  };
  const night = [LA, '2027-11-07T07:00:00Z', '2027-11-07T11:00:00Z'];
  assert.deepEqual(fired('30 1 * * *', ...night), ['08:30']);
  assert.deepEqual(fired('0,30 1,2 * * *', ...night), ['08:00', '08:30', '10:00', '10:30']);
  assert.deepEqual(fired('15 * * * *', ...night), ['07:15', '08:15', '09:15', '10:15']);
  assert.deepEqual(fired('30 */1 * * *', ...night), ['07:30', '08:30', '09:30', '10:30']);
  assert.deepEqual(fired('45 1 * * *', 'Australia/Lord_Howe', '2027-04-03T12:00:00Z', '2027-04-03T17:00:00Z'), ['14:45'], 'a half-hour shift');
  assert.deepEqual(fired('30 1 * * *', LA, '2027-11-06T07:00:00Z', '2027-11-08T10:00:00Z'), ['08:30', '08:30', '09:30'], 'the nights around it are as before');
  assert.equal(nextDue(parseCron('30 1 * * *'), LA, T('2027-11-07T08:45:00Z')).toISOString(), '2027-11-08T09:30:00.000Z', 'the page names the next night');
});

test('a schedule rule compiles: the Script round-trips cron, zone and where, State is Ready and describe names them', () => {
  const { w, t } = demo();
  const auto = w.createAutomation(t.id, nudge);
  const row = read(w, auto.id);
  assert.deepEqual(JSON.parse(row.docs.Script), {
    table: 'Ops/Task',
    trigger: { type: 'schedule', cron: '0 9 * * *', zone: LA, where: [['State', '!=', 'Done']] },
    actions: nudge.actions,
  });
  assert.equal(row.fields.State, 'Ready');
  assert.equal(row.fields.Health, 'No runs');
  assert.deepEqual(w.describeAutomations()[0].trigger, { type: 'schedule', cron: '0 9 * * *', zone: LA, where: [['State', '!=', 'Done']] });
  const bare = w.createAutomation(t.id, { name: 'Hourly', trigger: { type: 'schedule', cron: '0 * * * *' }, actions: nudge.actions });
  assert.deepEqual(JSON.parse(read(w, bare.id).docs.Script).trigger, { type: 'schedule', cron: '0 * * * *', zone: 'UTC' }, 'zone defaults to UTC and an absent where stays absent');
});

test('a bad cron, zone or where is Setup incomplete with the reason, and a field named by where is checked', () => {
  const { w, t } = demo();
  const wf = w.getTable('System/Workflows');
  const script = (trigger) => JSON.stringify({ table: 'Ops/Task', trigger, actions: nudge.actions });
  const row = w.createEntity(wf.id, { Name: 'Broken' });
  w.setDoc(row.id, script({ type: 'schedule', cron: '0 9 * *' }), 'Script');
  assert.equal(read(w, row.id).fields.State, 'Setup incomplete');
  assert.throws(() => w.updateEntity(row.id, { On: true }), /five fields/);
  w.setDoc(row.id, script({ type: 'schedule', cron: '0 9 * * *', zone: 'Mars/Olympus' }), 'Script');
  assert.throws(() => w.updateEntity(row.id, { On: true }), /time zone/);
  w.setDoc(row.id, script({ type: 'schedule', cron: '0 9 * * *', where: [['Nope', '=', 1]] }), 'Script');
  assert.throws(() => w.updateEntity(row.id, { On: true }), /Nope/);
  w.setDoc(row.id, script({ type: 'schedule' }), 'Script');
  assert.throws(() => w.updateEntity(row.id, { On: true }), /cron/);
  w.setDoc(row.id, script({ type: 'schedule', cron: '0 9 * * *' }), 'Script');
  assert.equal(read(w, row.id).fields.State, 'Ready');
});

test('runSchedules fires once per due minute on every row the where clause admits, as the automation, stamping Health and Last Run at the tick', () => {
  const { w, t, a, b, done } = demo();
  let clock = T('2027-03-10T16:59:30Z');
  w.now = () => clock;
  const auto = w.createAutomation(t.id, nudge);
  assert.equal(w.runSchedules(), 0, 'before the slot nothing is due');
  clock = T('2027-03-10T17:00:10Z');
  assert.equal(w.runSchedules(), 1, 'at 09:00 Los Angeles the rule fires');
  for (const e of [a, b]) {
    const r = read(w, e.id);
    assert.equal(r.fields.Flag, true, `${r.name} was nudged`);
    assert.equal(r.comments.at(-1).text, 'Nudged on 2027-03-10');
    assert.equal(r.comments.at(-1).author, `workflow:${auto.id}`, 'the automation is the author');
    assert.equal(r.modifiedBy, `workflow:${auto.id}`);
    assert.equal(r.activity.find((x) => x.kind === 'automation-ran')?.detail?.name, 'Morning nudge');
  }
  const d = read(w, done.id);
  assert.equal(d.fields.Flag, false, 'the Done row is outside the where clause');
  assert.equal(d.comments.length, 0);
  const row = read(w, auto.id);
  assert.equal(row.fields.Health, 'Healthy');
  assert.equal(lastRun(w, auto.id), '2027-03-10T17:00:10.000Z', 'Last Run is the tick, on the injected clock');
  clock = T('2027-03-10T17:00:50Z');
  assert.equal(w.runSchedules(), 0, 'the same minute never fires twice');
  assert.equal(read(w, a.id).comments.length, 1);
  clock = T('2027-03-11T17:00:05Z');
  assert.equal(w.runSchedules(), 1, 'the next day fires again');
  assert.equal(read(w, a.id).comments.length, 2);
});

test('an Off rule is skipped, and a rule switched On after its slot waits for the next one instead of replaying it', () => {
  const { w, t, a } = demo();
  let clock = T('2027-03-10T16:59:30Z');
  w.now = () => clock;
  const auto = w.createAutomation(t.id, { ...nudge, enabled: false });
  clock = T('2027-03-10T17:00:10Z');
  assert.equal(w.runSchedules(), 0, 'Off: the engine skips the row');
  assert.equal(read(w, a.id).fields.Flag, false);
  clock = T('2027-03-10T18:00:10Z');
  w.updateAutomation(auto.id, { enabled: true });
  assert.equal(w.runSchedules(), 0, 'the 09:00 slot passed while Off and is not replayed');
  clock = T('2027-03-11T17:00:10Z');
  assert.equal(w.runSchedules(), 1);
  assert.equal(read(w, a.id).fields.Flag, true);
});

test('a box that slept catches up once: three missed days are one run, and the floor is seven days', () => {
  const { w, t, a } = demo();
  let clock = T('2027-03-10T16:59:30Z');
  w.now = () => clock;
  w.createAutomation(t.id, nudge);
  assert.equal(w.runSchedules(), 0);
  clock = T('2027-03-10T17:00:10Z');
  assert.equal(w.runSchedules(), 1);
  clock = T('2027-03-13T20:00:00Z');
  assert.equal(w.runSchedules(), 1, 'one reconcile pass, not three');
  assert.equal(read(w, a.id).comments.length, 2);
  assert.equal(read(w, a.id).comments.at(-1).text, 'Nudged on 2027-03-13', 'the catch-up run reads the clock it runs at');
  clock = T('2027-03-13T20:00:30Z');
  assert.equal(w.runSchedules(), 0);
});

test('a never-run rule starts its window at the tick that first sees it: a slot before that is not due', () => {
  const { w, t } = demo();
  let clock = T('2027-03-10T18:00:00Z');
  w.now = () => clock;
  w.createAutomation(t.id, nudge);
  assert.equal(w.runSchedules(), 0, 'the first tick only opens the window');
  clock = T('2027-03-10T18:00:40Z');
  assert.equal(w.runSchedules(), 0, 'first seen at 10:00 Los Angeles, the 09:00 slot is gone');
  clock = T('2027-03-11T17:00:00Z');
  assert.equal(w.runSchedules(), 1);
});

test('a rule created just before its due minute fires on the first tick after that minute (Issue #1609)', () => {
  const { w, t, a } = demo();
  let clock = T('2027-03-10T16:59:50Z');
  w.now = () => clock;
  const auto = w.createAutomation(t.id, nudge);
  clock = T('2027-03-10T17:00:30Z');
  assert.equal(w.runSchedules(), 1, 'created at 08:59:50 Los Angeles, the 09:00 slot is due on the first tick');
  assert.equal(read(w, a.id).fields.Flag, true);
  assert.equal(lastRun(w, auto.id), '2027-03-10T17:00:30.000Z');
  clock = T('2027-03-10T17:01:30Z');
  assert.equal(w.runSchedules(), 0, 'the slot fires once');
});

test('a rule switched On just before its due minute fires on the first tick after that minute (Issue #1609)', () => {
  const { w, t, a } = demo();
  let clock = T('2027-03-10T16:59:50Z');
  w.now = () => clock;
  const wf = w.getTable('System/Workflows');
  const row = w.createEntity(wf.id, { Name: 'Raw nudge' });
  w.setDoc(row.id, JSON.stringify({ table: 'Ops/Task', ...nudge }), 'Script');
  w.updateEntity(row.id, { On: true });
  clock = T('2027-03-10T17:00:30Z');
  assert.equal(w.runSchedules(), 1, 'the write that armed the rule opens its window');
  assert.equal(read(w, a.id).fields.Flag, true);
});

test('an action that throws stamps Failed with the reason, Last Run still moves and the row stays On', () => {
  const { w, t, a } = demo();
  let clock = T('2027-03-10T16:59:30Z');
  w.now = () => clock;
  const auto = w.createAutomation(t.id, { ...nudge, actions: [{ type: 'upsert-row', table: 'Ops/Task', key: 'Name', fields: { Name: 'row.Nope' } }, { type: 'set-field', field: 'Flag', value: true }] });
  assert.equal(w.runSchedules(), 0);
  clock = T('2027-03-10T17:00:10Z');
  assert.equal(w.runSchedules(), 1);
  const row = read(w, auto.id);
  assert.equal(row.fields.Health, 'Failed');
  assert.match(row.fields['Health Reason'], /key field 'Name'/);
  assert.equal(lastRun(w, auto.id), '2027-03-10T17:00:10.000Z');
  assert.equal(row.fields.On, true);
  assert.equal(read(w, a.id).fields.Flag, false, 'the action after the failure did not run');
});

test('a schedule rule with no where clause fires on every live row of its table, and a row trigger still fires as before', () => {
  const { w, t, a, b, done } = demo();
  let clock = T('2027-03-10T16:59:30Z');
  w.now = () => clock;
  w.createAutomation(t.id, { name: 'All', trigger: { type: 'schedule', cron: '0 9 * * *', zone: LA }, actions: [{ type: 'set-field', field: 'Flag', value: true }] });
  w.createAutomation(t.id, { name: 'On create', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'born' }] });
  assert.equal(w.runSchedules(), 0);
  clock = T('2027-03-10T17:00:10Z');
  assert.equal(w.runSchedules(), 1);
  for (const e of [a, b, done]) assert.equal(read(w, e.id).fields.Flag, true);
  const c = w.createEntity(t.id, { Name: 'C' });
  assert.equal(read(w, c.id).comments[0].text, 'born');
});

test('the MCP tool creates a schedule rule and lists it', () => {
  const { w } = demo();
  const out = dispatchTool(w, 'weave_create_automation', { db: 'Ops/Task', name: 'Nightly', trigger: { type: 'schedule', cron: '0 2 * * *', zone: 'UTC' }, actions: [{ type: 'add-comment', text: 'night' }] });
  assert.equal(out.trigger.type, 'schedule');
  const listed = dispatchTool(w, 'weave_automations', { action: 'describe', db: 'Ops/Task' });
  assert.deepEqual(listed.rules.find((x) => x.name === 'Nightly').trigger, { type: 'schedule', cron: '0 2 * * *', zone: 'UTC' });
});

test('armSchedules ticks on its timer, swallows a tick that throws, and stops', () => {
  const timers = [];
  const setTimer = (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length - 1; };
  const clearTimer = (id) => { timers[id].cleared = true; };
  let ticks = 0;
  const log = [];
  const s = armSchedules(() => { ticks++; if (ticks === 2) throw new Error('boom'); }, { setTimer, clearTimer, log: (m) => log.push(m) });
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 60_000);
  timers[0].fn();
  timers[0].fn();
  timers[0].fn();
  assert.equal(ticks, 3);
  assert.match(log[0], /boom/);
  s.stop();
  assert.equal(timers[0].cleared, true);
});

test('the server ticks every hub workspace: a due rule fires without any request', async () => {
  const { w, t, a } = demo();
  let clock = T('2027-03-10T16:59:30Z');
  w.now = () => clock;
  w.createAutomation(t.id, nudge);
  assert.equal(w.runSchedules(), 0);
  const { server } = await startServer(w, { port: 0, scheduleEvery: 15 });
  try {
    clock = T('2027-03-10T17:00:10Z');
    const until = Date.now() + 5000;
    while (read(w, a.id).fields.Flag !== true && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
    assert.equal(read(w, a.id).fields.Flag, true, 'the ticker fired the rule');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('a schedule over more rows than the per-tick budget runs one budget inline and the rest on later turns, stamping Last Run once at the end (Issue #1899)', async () => {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  const t = w.createTable({ space: 'Ops', name: 'Task' });
  w.addField(t.id, { name: 'Flag', type: 'checkbox' });
  const total = SCHEDULE_ROW_BUDGET * 2 + 5;
  const ids = Array.from({ length: total }, (_, i) => w.createEntity(t.id, { Name: `R${i}` }).id);
  let clock = T('2027-03-10T16:59:30Z');
  w.now = () => clock;
  const auto = w.createAutomation(t.id, { name: 'Flag all', trigger: { type: 'schedule', cron: '0 9 * * *', zone: LA }, actions: [{ type: 'set-field', field: 'Flag', value: true }, { type: 'add-comment', text: 'tick' }] });
  w.runSchedules();
  clock = T('2027-03-10T17:00:10Z');
  assert.equal(w.runSchedules(), 1);
  const flagged = () => ids.filter((id) => read(w, id).fields.Flag === true).length;
  assert.ok(flagged() > 0, 'the first chunk runs inside the tick');
  assert.ok(flagged() <= SCHEDULE_ROW_BUDGET, `the tick ran ${flagged()} rows, over the budget of ${SCHEDULE_ROW_BUDGET}`);
  assert.equal(lastRun(w, auto.id) ?? null, null, 'Last Run waits for the last chunk');
  clock = T('2027-03-11T17:00:05Z');
  assert.equal(w.runSchedules(), 0, 'a rule whose run is still in flight is not fired again');
  await w.automationsSettled();
  assert.equal(flagged(), total, 'every row ran once the queued chunks drained');
  assert.ok(ids.every((id) => read(w, id).comments.length === 1), 'no row ran twice');
  assert.equal(lastRun(w, auto.id), '2027-03-10T17:00:10.000Z', 'Last Run is the tick that started the run');
  assert.equal(read(w, auto.id).fields.Health, 'Healthy');
});

test('a workspace whose Workflows table is trashed ticks without throwing, and one that keeps it still fires its rule (Issue #2059)', () => {
  const bare = new Weave();
  bare.createSpace({ name: 'Ops' });
  bare.createTable({ space: 'Ops', name: 'Task' });
  const wf = Object.values(bare.state.tables).find((x) => x.system === 'workflows');
  wf.deletedAt = new Date().toISOString();
  assert.doesNotThrow(() => bare.runSchedules());
  assert.equal(bare.runSchedules(), 0);

  const { w, t, a } = demo();
  let clock = T('2027-03-10T16:59:30Z');
  w.now = () => clock;
  w.createAutomation(t.id, nudge);
  assert.equal(w.runSchedules(), 0);
  clock = T('2027-03-10T17:00:10Z');
  assert.equal(w.runSchedules(), 1, 'the guard leaves a healthy workspace firing');
  assert.equal(read(w, a.id).fields.Flag, true);
});

async function slowHook() {
  const held = [];
  let hold = true;
  const hook = await receiver((req, res) => (hold ? held.push(res) : reply(res)));
  const names = () => hook.seen.map((r) => JSON.parse(r.body).entity.name);
  const release = () => { hold = false; held.splice(0).forEach((res) => reply(res)); };
  return { hook, names, release, url: `${hook.base}/hook` };
}

const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); };

test('a scheduled run still waiting on its webhook is not fired again on the next minute ticks (Issue #2118)', async () => {
  process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
  const slow = await slowHook();
  try {
    const { w, t, a, b } = demo();
    w.webhookTimeoutMs = 60_000;
    let clock = T('2027-03-10T16:59:30Z');
    w.now = () => clock;
    w.createAutomation(t.id, { ...nudge, actions: [{ type: 'add-comment', text: 'sent' }, { type: 'webhook', url: slow.url }] });
    assert.equal(w.runSchedules(), 0);
    clock = T('2027-03-10T17:00:10Z');
    assert.equal(w.runSchedules(), 1);
    await until(() => slow.hook.seen.length === 1);
    for (const at of ['2027-03-10T17:01:10Z', '2027-03-10T17:02:10Z']) {
      clock = T(at);
      assert.equal(w.runSchedules(), 0, `${at}: the 09:00 run is still sending`);
      await new Promise((r) => setTimeout(r, 30));
    }
    slow.release();
    await w.automationsSettled();
    clock = T('2027-03-10T17:03:10Z');
    assert.equal(w.runSchedules(), 0, 'the run ended, and its slot is spent');
    await w.automationsSettled();
    assert.deepEqual(slow.names().sort(), ['A', 'B'], 'each row gets one delivery');
    for (const e of [a, b]) assert.equal(read(w, e.id).comments.length, 1);
  } finally { slow.release(); await slow.hook.close(); }
});

test('an hourly rule whose 09:00 delivery lands by retry at 10:03 runs the 10:00 slot once, after it (Issue #2118)', async () => {
  process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
  const plan = [503, 503, 503, 503, 503, 503];
  const hook = await receiver((req, res) => reply(res, plan.length ? plan.shift() : 200));
  try {
    const { w, t } = demo();
    let clock = T('2027-03-10T15:59:30Z');
    w.now = () => clock;
    w.createAutomation(t.id, { name: 'Hourly', trigger: { type: 'schedule', cron: '0 * * * *', zone: LA, where: [['Name', '=', 'A']] }, actions: [{ type: 'webhook', url: `${hook.base}/hook` }] });
    w.runSchedules();
    const started = [];
    for (let m = 0; m <= 65; m++) {
      clock = new Date(Date.parse('2027-03-10T16:00:10Z') + m * 60_000);
      if (w.runSchedules()) started.push(clock.toISOString().slice(11, 16));
      await w.automationsSettled();
    }
    assert.deepEqual(started, ['16:00', '17:04']);
    assert.equal(hook.seen.length, 8, 'seven attempts for the 09:00 slot, one for the 10:00 slot');
  } finally { await hook.close(); }
});

const stopped = (path, clock) => {
  const w = new Weave({ path });
  w.now = () => new Date(clock.t);
  return w;
};

test('a scheduled run the server stopped in the middle of goes on after the restart: done records stay done, the open request is sent again, the rest get their turn (Issue #2159)', async () => {
  process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
  const names = (hook) => hook.seen.map((s) => JSON.parse(s.body).n).join(' ');
  for (const ranBefore of [true, false]) {
    const dir = tempDir('weave-cut-off-');
    const plan = [];
    const hook = await receiver((req, res) => { if (plan.shift() !== 'hang') reply(res); });
    const clock = { t: Date.parse('2027-03-10T08:59:30Z') };
    const opened = [];
    try {
      const w = stopped(join(dir, 'ops.db'), clock);
      opened.push(w);
      w.webhookTimeoutMs = 60_000;
      w.createSpace({ name: 'Ops' });
      const t = w.createTable({ space: 'Ops', name: 'Task' });
      const auto = w.createAutomation(t.id, {
        name: 'Tell', trigger: { type: 'schedule', cron: '0 9 * * *' },
        actions: [{ type: 'add-comment', text: 'before' }, { type: 'http-request', url: `${hook.base}/hook`, body: { n: '{{Name}}' } }, { type: 'add-comment', text: 'after' }],
      });
      w.runSchedules();
      if (ranBefore) {
        clock.t += 60_000;
        assert.equal(w.runSchedules(), 1);
        clock.t += 24 * 60 * 60_000 - 60_000;
        w.runSchedules();
      }
      const rows = ['r1', 'r2', 'r3'].map((Name) => w.createEntity(t.id, { Name }));
      plan.push('answer', 'hang');
      clock.t += 60_000;
      const slot = w.now().toISOString();
      assert.equal(w.runSchedules(), 1);
      await until(() => hook.seen.length === 2);
      assert.equal(names(hook), 'r1 r2');

      const again = stopped(join(dir, 'ops.db'), clock);
      opened.push(again);
      clock.t += 60_000;
      assert.equal(again.runSchedules(), 0, 'the slot is not started a second time');
      assert.equal(again.automationRuns(auto.id)[0].outcome, 'waiting');
      assert.match(read(again, auto.id).fields['Health Reason'], /weave stopped before the answer came; attempt 1 of 8 failed, next try/);
      for (let i = 0; i < 3; i++) {
        clock.t += 60_000;
        assert.equal(again.runSchedules(), 0);
        await again.automationsSettled();
      }
      assert.equal(names(hook), 'r1 r2 r2 r3', 'only the request without an answer is sent twice');
      const [run] = again.automationRuns(auto.id);
      assert.deepEqual([run.at, run.outcome, run.records.count], [slot, 'succeeded', 3]);
      assert.equal(again.automationRuns(auto.id).length, ranBefore ? 2 : 1);
      assert.equal(lastRun(again, auto.id), slot);
      for (const e of rows) assert.deepEqual(read(again, e.id).comments.map((c) => c.text), ['before', 'after']);
      assert.deepEqual([again.state.meta.openRuns, again.state.meta.deliveries], [undefined, undefined]);
    } finally {
      for (const w of opened) w.store.close();
      await hook.close();
    }
  }
});

test('a scheduled run over many records that the server stopped between two batches goes on with the next batch (Issue #2159)', async () => {
  const path = join(tempDir('weave-cut-batch-'), 'ops.db');
  const clock = { t: Date.parse('2027-03-10T08:59:30Z') };
  const w = stopped(path, clock);
  w.createSpace({ name: 'Ops' });
  const t = w.createTable({ space: 'Ops', name: 'Task' });
  const total = SCHEDULE_ROW_BUDGET * 2 + 3;
  for (let i = 0; i < total; i++) w.createEntity(t.id, { Name: `T${i}` });
  const auto = w.createAutomation(t.id, { name: 'Sweep', trigger: { type: 'schedule', cron: '0 9 * * *' }, actions: [{ type: 'add-comment', text: 'swept' }] });
  w.runSchedules();
  clock.t += 60_000;
  assert.equal(w.runSchedules(), 1);
  const again = stopped(path, clock);
  try {
    const done = () => again.listEntities(t.id).map((e) => e.comments.length);
    assert.equal(done().filter((n) => n === 1).length, SCHEDULE_ROW_BUDGET, 'the first batch is on disk');
    clock.t += 60_000;
    assert.equal(again.runSchedules(), 0);
    await again.automationsSettled();
    assert.deepEqual([...new Set(done())], [1], 'every record once');
    const [run, ...rest] = again.automationRuns(auto.id);
    assert.deepEqual([run.outcome, run.records.count, rest.length], ['succeeded', total, 0]);
  } finally {
    again.store.close();
    w.store.close();
    await w.automationsSettled().catch(() => {});
  }
});

async function cutOff(between, { minutes = 4 } = {}) {
  process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
  const path = join(tempDir('weave-cut-off-'), 'ops.db');
  const plan = ['answer', 'hang'];
  const hook = await receiver((req, res) => { if (plan.shift() !== 'hang') reply(res); });
  const clock = { t: Date.parse('2027-03-10T08:59:30Z') };
  const w = stopped(path, clock);
  let again = null;
  try {
    w.webhookTimeoutMs = 60_000;
    w.createSpace({ name: 'Ops' });
    const t = w.createTable({ space: 'Ops', name: 'Task' });
    for (const Name of ['r1', 'r2', 'r3']) w.createEntity(t.id, { Name });
    const auto = w.createAutomation(t.id, { name: 'Tell', trigger: { type: 'schedule', cron: '0 9 * * *' }, actions: [{ type: 'http-request', url: `${hook.base}/hook`, body: { n: '{{Name}}' } }] });
    w.runSchedules();
    clock.t += 60_000;
    w.runSchedules();
    await until(() => hook.seen.length === 2);
    again = stopped(path, clock);
    const ctx = { again, auto, clock, place: () => Object.values(again.state.meta.openRuns ?? {})[0] };
    await between(ctx);
    for (let i = 0; i < minutes; i++) {
      clock.t += 60_000;
      again.runSchedules();
      await again.automationsSettled();
    }
    const [run] = again.automationRuns(auto.id);
    return { sent: hook.seen.map((s) => JSON.parse(s.body).n).join(' '), outcome: run?.outcome, error: run?.failed?.error ?? null, left: again.state.meta.openRuns };
  } finally {
    again?.store.close();
    w.store.close();
    await hook.close();
  }
}

test('a cut-off run that no longer fits its rule ends as failed, and one bad place stops nothing else (Issue #2159)', async () => {
  const LOST = 'weave stopped before this step finished, and the run was cut off';
  const ended = { sent: 'r1 r2', outcome: 'failed', error: LOST, left: undefined };
  assert.deepEqual(await cutOff(({ again, auto }) => { again.updateAutomation(auto.id, { trigger: { type: 'schedule', cron: '0 10 * * *' } }); }), ended, 'the Script was edited');
  assert.deepEqual(await cutOff(({ clock, again, auto }) => { again.updateAutomation(auto.id, { enabled: false }); clock.t += 8 * 24 * 60 * 60_000; }), ended, 'more than seven days passed');
  assert.deepEqual(await cutOff(({ place }) => { place().request.url = 'no url'; }), ended, 'the place cannot be read');
  assert.deepEqual(await cutOff(({ again, auto }) => { again.updateAutomation(auto.id, { enabled: false }); }), { sent: 'r1 r2 r2 r3', outcome: 'succeeded', error: null, left: undefined }, 'Off keeps what is under way');
  assert.deepEqual(await cutOff(({ again }) => { again.state.meta.openRuns.bad = { id: 'bad' }; }), { sent: 'r1 r2 r2 r3', outcome: 'succeeded', error: null, left: undefined }, 'a bad place beside a good one');
  const copied = await cutOff(({ again }) => { assert.equal(again.exportJSON().meta.openRuns, undefined, 'an export carries no run under way'); });
  assert.equal(copied.sent, 'r1 r2 r2 r3');
});

test('a scheduled run whose save is refused once goes on from its last place, and the rule keeps its next days (Issue #2159)', async () => {
  const got = await cutOff(async ({ again, clock }) => {
    clock.t += 60_000;
    again.runSchedules();
    clock.t += 60_000;
    const { save } = again.store;
    let refuse = 1;
    again.store.save = function held(...a) { if (a[0].meta.openRuns && refuse-- > 0) throw new Error('database is locked'); return save.apply(this, a); };
    again.runSchedules();
    await again.automationsSettled();
    assert.equal(refuse < 1, true, 'one save was refused');
  }, { minutes: 6 });
  assert.equal(got.outcome, 'succeeded');
  assert.match(got.sent, /^r1 r2( r2)+( r3)+$/);
  assert.equal(got.left, undefined);
});

test('a save refused between two records puts a scheduled run back to its last place, and the next tick goes on (Issue #2159)', async () => {
  process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
  const hook = await receiver();
  const clock = { t: Date.parse('2027-03-10T08:59:30Z') };
  const w = stopped(join(tempDir('weave-parked-'), 'ops.db'), clock);
  try {
    w.createSpace({ name: 'Ops' });
    const t = w.createTable({ space: 'Ops', name: 'Task' });
    const rows = ['r1', 'r2', 'r3'].map((Name) => w.createEntity(t.id, { Name }));
    const auto = w.createAutomation(t.id, { name: 'Tell', trigger: { type: 'schedule', cron: '0 9 * * *' }, actions: [{ type: 'http-request', url: `${hook.base}/hook`, body: { n: '{{Name}}' } }, { type: 'add-comment', text: 'told' }] });
    w.runSchedules();
    const { save } = w.store;
    let refused = 0;
    w.store.save = function held(...a) {
      const place = Object.values(a[0].meta.openRuns ?? {})[0];
      if (place?.r === 1 && !refused++) throw new Error('database is locked');
      return save.apply(this, a);
    };
    for (let i = 0; i < 5; i++) {
      clock.t += 60_000;
      w.runSchedules();
      await w.automationsSettled();
    }
    assert.ok(refused > 1, 'the place of the second record was refused once');
    assert.equal(hook.seen.map((s) => JSON.parse(s.body).n).join(' '), 'r1 r1 r2 r3');
    assert.deepEqual(w.automationRuns(auto.id).map((run) => [run.outcome, run.records.count]), [['succeeded', 3]]);
    for (const e of rows) assert.equal(read(w, e.id).comments.length, 1);
  } finally {
    w.store.close();
    await hook.close();
  }
});

test('a run by hand before the first tick after a restart leaves a cut-off run its turn (Issue #2159)', async () => {
  const got = await cutOff(async ({ again }) => {
    const t = again.getTable('Ops/Task');
    const other = again.createAutomation(t.id, { name: 'Other', trigger: { type: 'schedule', cron: '0 0 1 1 *', where: [['Name', '=', 'r1']] }, actions: [{ type: 'http-request', url: again.listAutomations()[0].actions[0].url, body: { n: 'other' } }] });
    again.runAutomation(other.id);
    await again.automationsSettled();
  });
  assert.deepEqual(got, { sent: 'r1 r2 other r2 r3', outcome: 'succeeded', error: null, left: undefined });
});

test('a tick with nothing due looks at one minute per weekly rule, however long ago the rule was armed (Issue #2137)', () => {
  const { w, t } = demo();
  let clock = T('2027-04-05T17:00:30Z');
  w.now = () => clock;
  for (let i = 0; i < 20; i++) w.createAutomation(t.id, { ...nudge, name: `Weekly ${i}`, trigger: { ...nudge.trigger, cron: '0 9 * * 1' } });
  assert.equal(w.runSchedules(), 0, 'the first tick opens the window after the Monday slot');
  clock = T('2027-04-11T17:00:30Z');
  assert.equal(w.runSchedules(), 0, 'six days on, nothing is due yet');
  const formatToParts = Intl.DateTimeFormat.prototype.formatToParts;
  let calls = 0;
  Intl.DateTimeFormat.prototype.formatToParts = function (...args) {
    calls++;
    return formatToParts.apply(this, args);
  };
  clock = T('2027-04-11T17:01:30Z');
  try {
    assert.equal(w.runSchedules(), 0);
  } finally {
    Intl.DateTimeFormat.prototype.formatToParts = formatToParts;
  }
  assert.ok(calls <= 20, `the tick read the zoned clock ${calls} times`);
  clock = T('2027-04-12T16:00:10Z');
  assert.equal(w.runSchedules(), 20, 'the next Monday slot still fires every rule');
});
