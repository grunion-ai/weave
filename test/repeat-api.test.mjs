import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { dispatchTool } from '../src/mcp.js';
import { startServer } from '../src/server.js';
import { STATES, T, add, make, rows, tick, turnOn } from './lib/repeats.mjs';
import { tempDir } from './lib/temp.mjs';

const today = () => new Date().toISOString().slice(0, 10);
const back = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

async function serve(w) {
  const { server } = await startServer(w, { port: 0, mail: null });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body == null ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, data: await res.json() };
  };
  return { call, close: () => { server.closeAllConnections(); return new Promise((done) => server.close(done)); } };
}
const live = (options = {}) => { const w = make(options); delete w.now; return w; };

test('a pattern set over REST fills 14 missed days once', async () => {
  const w = live();
  const f = await serve(w);
  try {
    assert.equal((await f.call('PATCH', '/api/tables/Tasks', { repeats: { at: '00:00', zone: 'UTC' } })).status, 200);
    const e = add(w, 'Log expenses', back(14));
    const made = await f.call('POST', '/api/repeats', { record: e.id, rule: 'FREQ=DAILY' });
    assert.equal(made.status, 201);
    assert.equal(made.data.words, 'Every day');
    assert.equal(made.data.start, back(14));
    assert.equal(w.runRepeats(), 14);
    assert.equal(w.runRepeats(), 0);
    const [read] = (await f.call('GET', '/api/repeats?table=Tasks')).data;
    assert.equal(read.id, made.data.id);
    assert.equal(read.through, today());
    assert.equal(read.open, 15);
    assert.equal(read.upcoming.length, 5);
    assert.equal('template' in read, false, 'the stored pattern is not echoed');
    const one = (await f.call('GET', `/api/entities/${e.id}`)).data;
    assert.deepEqual(one.series, { id: made.data.id, on: back(14) });
    const changed = await f.call('PATCH', `/api/repeats/${read.id}`, { rule: 'FREQ=WEEKLY;BYDAY=MO', lead: 2 });
    assert.equal(changed.data.words, 'Every Monday');
    const skipped = await f.call('POST', `/api/repeats/${read.id}/skip`, {});
    assert.equal(skipped.data.skipped.length, 14);
    assert.equal((await f.call('POST', `/api/repeats/${read.id}/stop`, {})).data.on, false);
    assert.equal((await f.call('POST', '/api/repeats', { record: e.id, rule: 'FREQ=HOURLY' })).status, 400);
    assert.equal((await f.call('PATCH', '/api/repeats/nope', { lead: 1 })).status, 404);
  } finally { await f.close(); }
});

test('REST, the command line and MCP give the same repeat', () => {
  const path = join(tempDir('weave-repeat-doors-'), 'w.db');
  const w = live({ path });
  const ids = ['rest', 'cli', 'mcp'].map((n) => add(w, n, today()).id);
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, ['bin/weave.js', ...args, '--data', path], { encoding: 'utf8' }));
  cli('table', 'update', 'Tasks', '--repeats', '{"at":"00:00","zone":"UTC"}');
  w.maybeRefresh();
  assert.deepEqual(w.describeSchema().flatMap((s) => s.tables).find((t) => t.name === 'Tasks').repeats, { date: 'Due Date', state: 'State', at: '00:00', zone: 'UTC' });
  const shape = ({ id, publicId, name, source, url, ...rest }) => rest;
  const a = w.setRepeat({ record: ids[0], rule: 'FREQ=WEEKLY;BYDAY=MO,TH', lead: 1, missed: 'latest' });
  const b = cli('repeat', 'set', ids[1], '--rule', 'FREQ=WEEKLY;BYDAY=TH,MO', '--lead', '1', '--missed', 'latest');
  w.maybeRefresh();
  const c = dispatchTool(w, 'weave_repeats', { action: 'set', record: ids[2], rule: 'rrule:freq=weekly;byday=mo,th', lead: 1, missed: 'latest' });
  assert.deepEqual(shape(b), shape(a));
  assert.deepEqual(shape(c), shape(a));
  assert.equal(cli('repeat', 'list', '--table', 'Tasks').length, 3);
  assert.equal(cli('repeat', 'list', '--record', ids[1])[0].id, b.id);
  assert.equal(dispatchTool(w, 'weave_repeats', { action: 'list', record: ids[2] }).repeats[0].id, c.id);
  assert.equal(cli('repeat', 'update', b.id, '--anchor', 'done', '--rule', 'FREQ=DAILY;INTERVAL=2').words, '2 days after I finish');
  assert.equal(cli('repeat', 'stop', b.id).on, false);
  assert.equal(cli('repeat', 'update', b.id, '--on', 'true').on, true);
  assert.deepEqual(cli('repeat', 'skip', b.id).skipped, []);
  w.maybeRefresh();
  assert.equal(dispatchTool(w, 'weave_repeats', { action: 'update', repeat: c.id, lead: 0 }).lead, 0);
  assert.equal(dispatchTool(w, 'weave_repeats', { action: 'stop', repeat: c.id }).on, false);
  assert.equal(cli('table', 'update', 'Tasks', '--repeats', 'off').repeats, undefined);
  w.store.close();
});

function walled() {
  const w = make();
  w.createSpace({ name: 'Private' });
  w.createTable({ space: 'Private', name: 'Secrets' });
  w.addField('Secrets', { name: 'Due Date', type: 'date' });
  w.addField('Secrets', { name: 'State', type: 'workflow', config: { states: STATES } });
  const people = Object.fromEntries(['architect', 'editor', 'observer'].map((role) => [role, w.createAccount({ name: role, role })]));
  const insider = w.createAccount({ name: 'insider', role: 'observer' });
  w.updateSpace('Private', { access: 'private' });
  w.setSpaceMember('Private', insider.account.id, { role: 'editor' });
  return { w, ...people, insider };
}
const as = (w, who, fn) => w.asAccount(who.account, fn);
const refused = (fn, code) => assert.throws(fn, (err) => { assert.equal(err.code, code, err.message); return true; });

test('turning a table on takes an architect, setting a repeat an editor, and an observer only reads', () => {
  const { w, architect, editor, observer } = walled();
  refused(() => as(w, editor, () => w.updateTable('Tasks', { repeats: true })), 'forbidden');
  as(w, architect, () => w.updateTable('Tasks', { repeats: { zone: 'UTC' } }));
  const e = add(w, 'A', '2026-12-20');
  refused(() => as(w, observer, () => w.setRepeat({ record: e.id, rule: 'FREQ=DAILY' })), 'forbidden');
  assert.equal(w.getEntity(e.id).series, undefined);
  const r = as(w, editor, () => w.setRepeat({ record: e.id, rule: 'FREQ=DAILY' }));
  assert.equal(as(w, observer, () => w.listRepeats()).length, 1);
  for (const verb of [() => w.updateRepeat(r.id, { lead: 1 }), () => w.stopRepeat(r.id), () => w.skipRepeat(r.id)]) refused(() => as(w, observer, verb), 'forbidden');
  assert.equal(as(w, editor, () => w.stopRepeat(r.id)).on, false);
});

test('a pattern in a private space is hidden from everyone who cannot see the space', () => {
  const { w, editor, insider } = walled();
  turnOn(w, 'Secrets');
  const e = add(w, 'Merger call', '2026-12-20', {}, 'Secrets');
  const r = as(w, insider, () => w.setRepeat({ record: e.id, rule: 'FREQ=DAILY' }));
  assert.equal(as(w, insider, () => w.listRepeats()).length, 1);
  assert.deepEqual(as(w, editor, () => w.listRepeats()), []);
  for (const verb of [() => w.getEntity(r.id), () => w.updateRepeat(r.id, { lead: 1 }), () => w.stopRepeat(r.id), () => w.skipRepeat(r.id), () => w.setRepeat({ record: e.id, rule: 'FREQ=DAILY' })]) refused(() => as(w, editor, verb), 'not-found');
  for (const ref of ['Merger call', '#1', 'System/Repeats#1']) assert.throws(() => as(w, editor, () => w.stopRepeat(ref)), (err) => err.code === 'not-found' && !/Space/.test(err.message));
  assert.equal(as(w, editor, () => w.query('System/Repeats')).total, 0);
  assert.deepEqual(as(w, editor, () => w.search('Merger')), []);
  tick(w, '2026-12-22T07:00:00Z');
  assert.equal(rows(w, r.id, 'Secrets').length, 3, 'the clock still makes its dates');
  w.deleteTable('Secrets', { hard: true });
  assert.deepEqual(as(w, editor, () => w.listRepeats()), [], 'and still when its table is gone');
});

test('a repeat never carries a link the person setting it cannot see', () => {
  const { w, editor } = walled();
  w.addRelation('Tasks', { name: 'About', targetDb: 'Secrets', cardinality: 'many-to-many', inverseName: 'Tasks' });
  turnOn(w);
  const secret = add(w, 'Merger call', null, {}, 'Secrets');
  const e = add(w, 'A', '2026-12-20', { About: [secret.id] });
  const before = JSON.stringify(w.getEntity(secret.id));
  as(w, editor, () => w.setRepeat({ record: e.id, rule: 'FREQ=DAILY' }));
  tick(w, '2026-12-24T07:00:00Z');
  assert.equal(JSON.stringify(w.getEntity(secret.id)), before);
});

test('REST holds an observer and an anonymous caller to reading', async () => {
  const { w, editor, observer } = walled();
  turnOn(w);
  const e = add(w, 'A', '2026-12-20');
  const f = await serve(w);
  try {
    assert.equal((await f.call('POST', '/api/repeats', { record: e.id, rule: 'FREQ=DAILY' })).status, 401);
    assert.equal((await f.call('POST', '/api/repeats', { record: e.id, rule: 'FREQ=DAILY' }, observer.token)).status, 403);
    assert.equal((await f.call('PATCH', '/api/tables/Tasks', { repeats: false }, editor.token)).status, 403);
    const made = await f.call('POST', '/api/repeats', { record: e.id, rule: 'FREQ=DAILY' }, editor.token);
    assert.equal(made.status, 201);
    assert.equal((await f.call('GET', '/api/repeats', null, observer.token)).data.length, 1);
    assert.equal((await f.call('POST', `/api/repeats/${made.data.id}/stop`, {}, observer.token)).status, 403);
  } finally { await f.close(); }
});

test('the pattern row is read-only through every generic door', () => {
  const w = make();
  turnOn(w);
  const r = w.setRepeat({ record: add(w, 'A', '2026-12-20').id, rule: 'FREQ=DAILY' });
  const say = /repeat API|read-only|stopped/i;
  assert.throws(() => w.createEntity('System/Repeats', { Name: 'Fake' }), say);
  assert.throws(() => w.updateEntity(r.id, { On: false }), say);
  assert.throws(() => w.deleteEntity(r.id), say);
  assert.throws(() => w.deleteEntity(r.id, { hard: true }), say);
  assert.throws(() => w.createAutomation('System/Repeats', { trigger: { type: 'schedule', cron: '* * * * *' }, actions: [{ type: 'set-field', field: 'Rule', value: 'x' }] }), say);
  assert.equal(w.bulk([r.id], 'set', { values: { Rule: 'x' } }).failed.length, 1);
  assert.equal(w.readEntity(r.id).readOnly, true);
  assert.equal(w.readEntity(r.id).fields.Rule, 'Every day');
  assert.equal(w.readEntity(r.id).fields.Next, 'Dec 20, 2026');
});

test('a table setting is refused when it cannot work, and nothing is written', () => {
  const w = make();
  w.addField('Tasks', { name: 'Month', type: 'date', config: { grain: ['year', 'month'] } });
  w.addField('Tasks', { name: 'Note', type: 'text' });
  const say = (repeats, re, table = 'Tasks') => assert.throws(() => w.updateTable(table, { name: 'Renamed', repeats }), re);
  say({ date: 'Nope' }, /no field 'Nope'/);
  say({ date: 'Note' }, /full day/);
  say({ date: 'Month' }, /full day/);
  say({ state: 'Note' }, /workflow/);
  say({ at: '7 AM' }, /24-hour/);
  say({ at: '24:00' }, /24-hour/);
  say({ zone: 'Mars/Olympus' }, /time zone/);
  say({ days: 3 }, /days/);
  say('yes', /repeats takes/);
  say(true, /system registry/, 'System/Users');
  w.createTable({ space: 'Home', name: 'Bare' });
  say(true, /date field/, 'Bare');
  assert.equal(w.getTable('Tasks').repeats, undefined);
  assert.equal(w.findTable('System/Repeats'), undefined);
  assert.deepEqual(w.updateTable('Tasks', { repeats: {} }).repeats, { date: w.getField('Tasks', 'Due Date').id, state: w.getField('Tasks', 'State').id, at: '07:00', zone: 'UTC' });
  w.inZone('America/New_York', () => w.updateTable('Tasks', { repeats: { at: '06:00' } }));
  assert.equal(w.getTable('Tasks').repeats.zone, 'UTC', 'the zone stays what it was');
  w.updateTable('Tasks', { repeats: false });
  w.inZone('America/New_York', () => w.updateTable('Tasks', { repeats: true }));
  assert.equal(w.getTable('Tasks').repeats.zone, 'America/New_York', 'a new setting starts in the zone of the caller');
});

test('a template made from a space with repeats builds a table with repeats off', () => {
  const w = make();
  turnOn(w);
  w.updateSpace('Home', { template: true });
  w.useTemplate('Home', new Weave());
  const copy = new Weave();
  copy.now = () => T('2026-12-24T15:00:00Z');
  w.useTemplate('Home', copy);
  assert.equal(copy.getTable('Tasks').repeats, undefined);
  assert.equal(copy.findTable('System/Repeats'), undefined);
});
