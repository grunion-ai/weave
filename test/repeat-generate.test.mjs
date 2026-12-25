import test from 'node:test';
import assert from 'node:assert/strict';
import { STATES, T, add, dues, make, rows, tick, turnOn } from './lib/repeats.mjs';

const daily = (w, extra = {}, due = '2026-12-10') => {
  turnOn(w);
  const e = add(w, 'Log expenses', due);
  return { e, r: w.setRepeat({ record: e.id, rule: 'FREQ=DAILY', ...extra }) };
};
const refused = (fn, say, code) => assert.throws(fn, (err) => { assert.match(err.message, say); if (code) assert.equal(err.code, code); return true; });

test('14 days offline gives 14 tasks, each with its own due date, and a second tick gives none', () => {
  const w = make();
  const { r } = daily(w);
  assert.equal(tick(w, '2026-12-24T07:00:00Z'), 14);
  assert.deepEqual(dues(w, r.id), Array.from({ length: 15 }, (_, i) => `2026-12-${10 + i}`));
  assert.ok(rows(w, r.id).every((x) => x.state === 'Open' && x.name === 'Log expenses' && x.on === x.due));
  assert.equal(tick(w, '2026-12-24T07:01:00Z'), 0);
  assert.equal(w.listRepeats()[0].through, '2026-12-24');
  assert.equal(w.listRepeats()[0].next, '2026-12-25');
});

test('nothing appears before the set time, and the day appears once it passes', () => {
  const w = make();
  const { r } = daily(w, {}, '2026-12-23');
  assert.equal(tick(w, '2026-12-24T06:59:59Z'), 0);
  assert.equal(tick(w, '2026-12-24T07:00:00Z'), 1);
  assert.deepEqual(dues(w, r.id), ['2026-12-23', '2026-12-24']);
});

test('the zone of the table decides what today is', () => {
  const w = make();
  turnOn(w, 'Tasks', { zone: 'America/New_York', at: '07:00' });
  const r = w.setRepeat({ record: add(w, 'A', '2026-12-23').id, rule: 'FREQ=DAILY' });
  assert.equal(tick(w, '2026-12-24T11:59:00Z'), 0);
  assert.equal(tick(w, '2026-12-24T12:00:00Z'), 1);
  assert.equal(tick(w, '2026-12-25T03:00:00Z'), 0, 'late evening in New York is still December 24');
  assert.deepEqual(dues(w, r.id), ['2026-12-23', '2026-12-24']);
});

test('both clock changes give one task a day and skip none', () => {
  for (const [from, days] of [['2026-03-06', 5], ['2026-10-30', 5]]) {
    const w = make();
    turnOn(w, 'Tasks', { zone: 'America/New_York', at: '02:30' });
    const r = w.setRepeat({ record: add(w, 'A', from).id, rule: 'FREQ=DAILY', start: from });
    let made = 0;
    const t0 = T(`${from}T12:00:00Z`).getTime();
    for (let m = 0; m <= days * 24 * 60; m += 10) made += w.runRepeats({ now: new Date(t0 + m * 60_000) });
    assert.equal(made, days, from);
    assert.equal(new Set(dues(w, r.id)).size, days + 1, from);
  }
});

test('heads-up days bring a date in early, and a rule may come only once', () => {
  const w = make();
  turnOn(w);
  const e = add(w, 'Renew the passport');
  const r = w.setRepeat({ record: e.id, rule: 'FREQ=DAILY;COUNT=1', start: '2027-01-20', lead: 10 });
  assert.equal(tick(w, '2027-01-09T09:00:00Z'), 0);
  assert.equal(tick(w, '2027-01-10T07:00:00Z'), 1);
  assert.deepEqual(dues(w, r.id), [null, '2027-01-20']);
  assert.equal(tick(w, '2027-02-20T07:00:00Z'), 0);
  assert.equal(w.listRepeats()[0].next, null);
});

test('after I finish waits for the open task, then counts from the day it was closed', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T('2026-12-24T15:00:00Z') });
  const w = make();
  w.now = () => new Date();
  turnOn(w);
  const e = add(w, 'Descale the kettle', '2026-12-20');
  const r = w.setRepeat({ record: e.id, rule: 'FREQ=DAILY;INTERVAL=3', anchor: 'done' });
  assert.equal(tick(w, '2027-01-24T15:00:00Z'), 0, 'the first one is still open');
  assert.equal(w.listRepeats()[0].next, null);
  t.mock.timers.setTime(T('2026-12-26T15:00:00Z').getTime());
  w.setState(e.id, 'State', 'Done');
  assert.equal(w.runRepeats(), 0);
  assert.equal(tick(w, '2026-12-29T06:59:00Z'), 0);
  assert.equal(tick(w, '2026-12-29T07:00:00Z'), 1);
  assert.equal(tick(w, '2027-01-29T07:00:00Z'), 0, 'one at a time');
  assert.deepEqual(dues(w, r.id), ['2026-12-20', '2026-12-29']);
});

test('after I finish still comes round when it is finished before its own date', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T('2026-12-24T15:00:00Z') });
  const w = make();
  w.now = () => new Date();
  turnOn(w);
  const e = add(w, 'A', '2026-12-27');
  w.setRepeat({ record: e.id, rule: 'FREQ=DAILY;INTERVAL=3', anchor: 'done' });
  w.setState(e.id, 'State', 'Done');
  assert.equal(tick(w, '2026-12-26T07:00:00Z'), 0);
  assert.equal(tick(w, '2026-12-27T07:00:00Z'), 1, 'three days after it was finished, whatever its own date was');
});

test('after I finish counts from an early finish, and the start of a new one is today', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T('2026-12-24T15:00:00Z') });
  const w = make();
  w.now = () => new Date();
  turnOn(w);
  const e = add(w, 'A', '2026-12-30');
  const r = w.setRepeat({ record: e.id, rule: 'FREQ=DAILY;INTERVAL=3', anchor: 'done' });
  assert.equal(r.start, '2026-12-24');
  w.setState(e.id, 'State', 'Done');
  assert.equal(tick(w, '2026-12-27T07:00:00Z'), 1);
  assert.deepEqual(dues(w, r.id), ['2026-12-30', '2026-12-27']);
});

test('after I finish never makes one date twice, however early it shows', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T('2026-12-24T15:00:00Z') });
  const w = make();
  w.now = () => new Date();
  turnOn(w);
  const e = add(w, 'A', '2026-12-24');
  const r = w.setRepeat({ record: e.id, rule: 'FREQ=DAILY', anchor: 'done', lead: 1 });
  const finish = () => { for (const x of rows(w, r.id)) if (x.state === 'Open') w.setState(x.id, 'State', 'Done'); };
  finish();
  assert.equal(w.runRepeats(), 1);
  finish();
  for (let i = 0; i < 5; i++) assert.equal(w.runRepeats(), 0);
  assert.deepEqual(dues(w, r.id), ['2026-12-24', '2026-12-25']);
  t.mock.timers.setTime(T('2026-12-25T15:00:00Z').getTime());
  assert.equal(w.runRepeats(), 1);
  w.deleteEntity(rows(w, r.id).at(-1).id);
  assert.equal(w.runRepeats(), 0, 'a deleted date stays deleted');
  t.mock.timers.setTime(T('2026-12-26T15:00:00Z').getTime());
  assert.equal(w.runRepeats(), 1);
  assert.equal(new Set(dues(w, r.id)).size, dues(w, r.id).length);
});

test('a rule that finishes every new task at once cannot make one a minute', () => {
  const w = make();
  turnOn(w);
  const e = add(w, 'A', '2026-12-24');
  const r = w.setRepeat({ record: e.id, rule: 'FREQ=DAILY', anchor: 'done', lead: 2 });
  w.createAutomation('Tasks', { trigger: { type: 'entity-created' }, actions: [{ type: 'set-field', field: 'State', value: 'Done' }] });
  w.setState(e.id, 'State', 'Done');
  const day = new Date();
  let made = 0;
  for (let i = 0; i < 20; i++) made += w.runRepeats({ now: day });
  assert.ok(made <= 3, `${made} made`);
  assert.equal(new Set(dues(w, r.id)).size, dues(w, r.id).length);
});

test('an after I finish repeat turned on again starts from today', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T('2026-12-01T15:00:00Z') });
  const w = make();
  w.now = () => new Date();
  turnOn(w);
  const e = add(w, 'A', '2026-12-01');
  const r = w.setRepeat({ record: e.id, rule: 'FREQ=DAILY', anchor: 'done' });
  w.setState(e.id, 'State', 'Done');
  w.stopRepeat(r.id);
  t.mock.timers.setTime(T('2026-12-24T15:00:00Z').getTime());
  w.updateRepeat(r.id, { on: true });
  assert.equal(w.runRepeats(), 1);
  assert.deepEqual(dues(w, r.id), ['2026-12-01', '2026-12-24']);
});

test('the day a task was closed holds through a rename and a later edit', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: T('2026-12-01T15:00:00Z') });
  const w = make();
  w.now = () => new Date();
  turnOn(w);
  const e = add(w, 'A', '2026-12-01');
  const r = w.setRepeat({ record: e.id, rule: 'FREQ=WEEKLY', anchor: 'done' });
  w.setState(e.id, 'State', 'Done');
  w.updateField('Tasks', 'State', { name: 'Stage' });
  t.mock.timers.setTime(T('2026-12-07T15:00:00Z').getTime());
  w.updateEntity(e.id, { Name: 'Renamed' });
  t.mock.timers.setTime(T('2026-12-08T15:00:00Z').getTime());
  assert.equal(w.runRepeats(), 1);
  assert.equal(w.listEntities(w.getTable('Tasks').id).filter((x) => x.series?.id === r.id).at(-1).series.on, '2026-12-08');
});

test('latest mode with heads-up days keeps what is still ahead and cancels only what has passed', () => {
  const w = make();
  const { r } = daily(w, { missed: 'latest', lead: 3 }, '2026-12-24');
  const open = () => rows(w, r.id).filter((x) => x.state === 'Open').map((x) => x.due);
  assert.equal(tick(w, '2026-12-24T07:00:00Z'), 3);
  assert.deepEqual(open(), ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']);
  assert.equal(tick(w, '2026-12-25T06:00:00Z'), 0);
  assert.equal(open().length, 4);
  assert.equal(tick(w, '2026-12-25T07:00:00Z'), 1);
  assert.deepEqual(open(), ['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28']);
  const dropped = rows(w, r.id)[0];
  w.setState(dropped.id, 'State', 'Open');
  tick(w, '2026-12-25T08:00:00Z');
  assert.ok(open().includes('2026-12-24'), 'one put back by hand stays back');
});

test('latest mode makes only the newest missed date and cancels the older open ones', () => {
  const w = make();
  const { e, r } = daily(w, { missed: 'latest' }, '2026-12-20');
  assert.equal(tick(w, '2026-12-24T07:00:00Z'), 1);
  assert.deepEqual(rows(w, r.id).map((x) => [x.due, x.state]), [['2026-12-20', 'Canceled'], ['2026-12-24', 'Open']]);
  const now = rows(w, r.id)[1];
  w.setState(now.id, 'State', 'Done');
  assert.equal(tick(w, '2026-12-25T07:00:00Z'), 1);
  assert.deepEqual(rows(w, r.id).map((x) => x.state), ['Canceled', 'Done', 'Open'], 'a finished one stays finished');
  assert.equal(w.getEntity(e.id).activity.at(-1).actor, `repeat:${r.id}`);
});

test('latest mode needs a canceled state', () => {
  const w = make({ states: STATES.slice(0, 3) });
  turnOn(w);
  const e = add(w, 'A', '2026-12-20');
  refused(() => w.setRepeat({ record: e.id, rule: 'FREQ=DAILY', missed: 'latest' }), /canceled state/);
  assert.equal(w.getEntity(e.id).series, undefined);
  assert.equal(w.listRepeats().length, 0);
});

test('a date the series already has is skipped, and a deleted one stays deleted', () => {
  const w = make();
  const { r } = daily(w, {}, '2026-12-22');
  tick(w, '2026-12-23T07:00:00Z');
  const gone = rows(w, r.id).find((x) => x.due === '2026-12-23');
  w.deleteEntity(gone.id);
  w.getEntity(r.id).repeat.through = '2026-12-21';
  assert.equal(tick(w, '2026-12-24T07:00:00Z'), 1);
  assert.deepEqual(dues(w, r.id), ['2026-12-22', '2026-12-24']);
});

test('a due date a person moved does not bring its date back', () => {
  const w = make();
  const { r } = daily(w, {}, '2026-12-23');
  tick(w, '2026-12-24T07:00:00Z');
  const row = rows(w, r.id).find((x) => x.on === '2026-12-24');
  w.updateEntity(row.id, { 'Due Date': '2026-12-30' });
  assert.equal(tick(w, '2026-12-24T08:00:00Z'), 0);
});

test('at most 200 tasks a tick, and the cursor carries on in the next', () => {
  const w = make({ at: '2026-12-24T15:00:00Z' });
  turnOn(w);
  const r = w.setRepeat({ record: add(w, 'A').id, rule: 'FREQ=DAILY', start: '2026-05-01' });
  assert.equal(tick(w, '2026-12-24T07:00:00Z'), 200);
  assert.equal(tick(w, '2026-12-24T07:01:00Z'), 38);
  assert.equal(tick(w, '2026-12-24T07:02:00Z'), 0);
  assert.equal(new Set(dues(w, r.id)).size, 239, '238 dates and the undated task it was set on');
});

test('a task carries the pattern: values and documents, never its state, files or a moving default', () => {
  const w = make();
  w.addField('Tasks', { name: 'Priority', type: 'select', config: { options: [{ name: 'P1' }, { name: 'P2' }] } });
  w.addField('Tasks', { name: 'Minutes', type: 'number' });
  w.addField('Tasks', { name: 'Added', type: 'date', config: { default: 'today()' } });
  w.addField('Tasks', { name: 'Urgent', type: 'checkbox', config: { default: true } });
  w.addField('Tasks', { name: 'Notes', type: 'document' });
  w.addField('Tasks', { name: 'Proof', type: 'attachments' });
  w.addField('Tasks', { name: 'Stage', type: 'workflow', config: { states: STATES } });
  turnOn(w);
  const e = w.createEntity('Tasks', { name: 'Send the numbers', values: { 'Due Date': '2026-12-23', State: 'Doing', Stage: 'Done', Priority: 'P1', Minutes: 15, Urgent: false, Added: '2026-01-01' }, docs: { Notes: 'Use the **template**.' } });
  w.attachToField(e.id, 'Proof', { name: 'a.txt', bytes: Buffer.from('x') });
  const r = w.setRepeat({ record: e.id, rule: 'FREQ=DAILY' });
  w.updateEntity(e.id, { Minutes: 99 });
  tick(w, '2026-12-24T07:00:00Z');
  const made = w.readEntity(rows(w, r.id)[1].id);
  assert.equal(made.fields.Priority, 'P1');
  assert.equal(made.fields.Minutes, 15, 'the pattern is what the task held when Repeat was set');
  assert.equal(made.docs.Notes, 'Use the **template**.');
  assert.equal(made.raw.Urgent, false, 'an unticked box stays unticked');
  assert.equal(made.fields.State, 'Open');
  assert.equal(made.fields.Stage, 'Open');
  assert.notEqual(made.raw.Added, '2026-01-01');
  assert.deepEqual(made.raw.Proof ?? [], []);
  assert.deepEqual(made.files, []);
  assert.equal(made.createdBy, `repeat:${r.id}`);
  w.updateRepeat(r.id, { template: e.id });
  tick(w, '2026-12-25T07:00:00Z');
  assert.equal(w.readEntity(rows(w, r.id)[2].id).fields.Minutes, 99, 'use the notes of this task from now on');
});

test('rules that fire on a new record fire for every date, catch-up dates included', () => {
  const w = make();
  const { r } = daily(w, {}, '2026-12-21');
  w.addField('Tasks', { name: 'Seen', type: 'text' });
  w.createAutomation('Tasks', { trigger: { type: 'entity-created' }, actions: [{ type: 'set-field', field: 'Seen', value: 'yes' }] });
  tick(w, '2026-12-24T07:00:00Z');
  assert.deepEqual(rows(w, r.id).slice(1).map((x) => w.readEntity(x.id).fields.Seen), ['yes', 'yes', 'yes']);
});

test('stop ends future dates and leaves the tasks; on again starts from today, not from the gap', () => {
  const w = make();
  const { r } = daily(w, {}, '2026-12-22');
  tick(w, '2026-12-23T07:00:00Z');
  const before = JSON.stringify(rows(w));
  assert.equal(w.stopRepeat(r.id).on, false);
  assert.equal(tick(w, '2026-12-24T07:00:00Z'), 0);
  assert.equal(JSON.stringify(rows(w)), before);
  w.now = () => T('2027-01-10T15:00:00Z');
  assert.equal(w.updateRepeat(r.id, { on: true }).on, true);
  assert.equal(tick(w, '2027-01-10T15:00:00Z'), 1);
  assert.equal(dues(w, r.id).at(-1), '2027-01-10');
});

test('a stopped task can be given a new repeat', () => {
  const w = make();
  const { e, r } = daily(w);
  refused(() => w.setRepeat({ record: e.id, rule: 'FREQ=WEEKLY' }), /already repeats/, 'conflict');
  w.stopRepeat(r.id);
  const next = w.setRepeat({ record: e.id, rule: 'FREQ=WEEKLY' });
  assert.notEqual(next.id, r.id);
  assert.equal(w.getEntity(e.id).series.id, next.id);
});

test('a changed rule applies from today and does not fill the days before it', () => {
  const w = make();
  turnOn(w);
  const r = w.setRepeat({ record: add(w, 'A', '2026-12-21').id, rule: 'FREQ=WEEKLY;BYDAY=MO' });
  tick(w, '2026-12-21T07:00:00Z');
  assert.equal(w.getEntity(r.id).repeat.through, '2026-12-21');
  w.updateRepeat(r.id, { rule: 'FREQ=DAILY' });
  assert.equal(tick(w, '2026-12-24T15:00:00Z'), 1);
  assert.deepEqual(dues(w, r.id), ['2026-12-21', '2026-12-24']);
});

test('a change that leaves no date is refused', () => {
  const w = make();
  const { r } = daily(w);
  tick(w, '2026-12-24T07:00:00Z');
  refused(() => w.updateRepeat(r.id, { rule: 'FREQ=DAILY;COUNT=3' }), /no date left/);
  assert.equal(w.getEntity(r.id).repeat.rule, 'FREQ=DAILY');
});

test('skip cancels every open date but the newest, and undo puts them back', () => {
  const w = make();
  const { r } = daily(w, {}, '2026-12-21');
  tick(w, '2026-12-24T07:00:00Z');
  const out = w.skipRepeat(r.id);
  assert.equal(out.skipped.length, 3);
  assert.deepEqual(rows(w, r.id).map((x) => x.state), ['Canceled', 'Canceled', 'Canceled', 'Open']);
  w.undo({ steps: 3 });
  assert.deepEqual(rows(w, r.id).map((x) => x.state), ['Open', 'Open', 'Open', 'Open']);
});

test('a date with a time takes the set time, and an instant takes it in the zone of the table', () => {
  const w = make();
  w.addField('Tasks', { name: 'Call At', type: 'date', config: { time: true } });
  w.addField('Tasks', { name: 'Goes Out', type: 'date', config: { time: true, zone: 'instant' } });
  turnOn(w, 'Tasks', { date: 'Call At', zone: 'America/New_York', at: '08:30' });
  const a = w.createEntity('Tasks', { name: 'A', values: { 'Call At': '2026-12-23T10:00' } });
  const r = w.setRepeat({ record: a.id, rule: 'FREQ=DAILY' });
  tick(w, '2026-12-24T13:30:00Z');
  assert.equal(w.readEntity(rows(w, r.id)[1].id).raw['Call At'], '2026-12-24T08:30');
  w.updateTable('Tasks', { repeats: { date: 'Goes Out' } });
  const b = w.createEntity('Tasks', { name: 'B', values: { 'Goes Out': '2026-12-24T02:00:00Z' } });
  const s = w.setRepeat({ record: b.id, rule: 'FREQ=DAILY' });
  assert.equal(s.start, '2026-12-23', 'nine in the evening of the day before in New York');
  tick(w, '2026-12-24T13:30:00Z');
  assert.equal(w.readEntity(rows(w, s.id)[1].id).raw['Goes Out'], '2026-12-24T13:30Z');
});

test('a repeat is refused when it cannot work', () => {
  const w = make();
  const e = add(w, 'A', '2026-12-24');
  refused(() => w.setRepeat({ record: e.id, rule: 'FREQ=DAILY' }), /Repeats are off/);
  turnOn(w);
  const set = (x) => () => w.setRepeat({ record: e.id, rule: 'FREQ=DAILY', ...x });
  refused(set({ rule: 'FREQ=HOURLY' }), /FREQ=HOURLY/);
  refused(set({ rule: null }), /needs a rule/);
  refused(set({ start: '2026-13-01' }), /calendar date/);
  refused(set({ start: '2025-01-01' }), /more than 366 days/);
  refused(set({ lead: -1 }), /lead/);
  refused(set({ lead: 1.5 }), /lead/);
  refused(set({ anchor: 'whenever' }), /anchor/);
  refused(set({ missed: 'none' }), /missed/);
  refused(set({ colour: 'red' }), /colour/);
  refused(set({ rule: 'FREQ=MONTHLY;BYMONTH=2;BYMONTHDAY=30' }), /never comes round/);
  refused(set({ anchor: 'done', rule: 'FREQ=WEEKLY;BYDAY=MO' }), /BYDAY/);
  refused(() => w.setRepeat({ rule: 'FREQ=DAILY' }), /record/);
  assert.equal(w.listRepeats().length, 0);
  assert.equal(w.getEntity(e.id).series, undefined);
});
