import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { dispatchTool } from '../src/mcp.js';
import { withServer } from './lib/fixtures.mjs';
import { tempDir } from './lib/temp.mjs';

const LA = 'America/Los_Angeles';
const TOKYO = 'Asia/Tokyo';
const NOON = '2026-12-23T18:00:00Z';
const WORDS = 'before today, today, next 7 days, later, over 30 days ago, no date';
const DUE = {
  ago31: '2026-11-22', ago30: '2026-11-23', yesterday: '2026-12-22', today: '2026-12-23',
  tomorrow: '2026-12-24', day7: '2026-12-30', day8: '2026-12-31', blank: null,
};

function at(clock, config = {}, rows = DUE, type = 'date') {
  const w = new Weave();
  w.now = () => new Date(clock);
  w.createSpace({ name: 'S' });
  const t = w.createTable({ space: 'S', name: 'T' });
  w.addField('T', { name: 'Due', type, config });
  for (const [name, value] of Object.entries(rows)) w.createEntity('T', { name, values: { Due: value } });
  return { w, t };
}

const names = (w, where, opts = {}, table = 'T') => w.query(table, { where, ...opts }).items.map((it) => it.name);
const refusal = (fn) => {
  let got = null;
  assert.throws(fn, (err) => { got = err; return err.code === 'invalid'; });
  return got.message;
};

test('each date word names its own days, and the edges fall where the words say (Feature #409)', () => {
  const { w } = at(NOON);
  const read = (word) => names(w, [['Due', 'in', [word]]]);
  assert.deepEqual(read('before today'), ['ago31', 'ago30', 'yesterday']);
  assert.deepEqual(read('today'), ['today']);
  assert.deepEqual(read('next 7 days'), ['tomorrow', 'day7'], 'tomorrow through seven days out, today left out');
  assert.deepEqual(read('later'), ['day8']);
  assert.deepEqual(read('over 30 days ago'), ['ago31'], 'thirty days ago is not over thirty');
  assert.deepEqual(read('no date'), ['blank']);
});

test('= takes one word and != is every record outside it, the undated ones included (Feature #409)', () => {
  const { w } = at(NOON);
  assert.deepEqual(names(w, [['Due', '=', 'today']]), ['today']);
  assert.deepEqual(names(w, [['Due', '!=', 'before today']]), ['today', 'tomorrow', 'day7', 'day8', 'blank']);
  assert.deepEqual(names(w, [['Due', '!=', 'no date'], ['Due', '!=', 'later']]), ['ago31', 'ago30', 'yesterday', 'today', 'tomorrow', 'day7']);
});

test('words mix with ISO dates in one list, in any letter case and inside a group (Feature #409)', () => {
  const { w } = at(NOON);
  assert.deepEqual(names(w, [['Due', 'in', ['Before Today', 'TODAY', '2026-12-31']]]), ['ago31', 'ago30', 'yesterday', 'today', 'day8']);
  assert.deepEqual(names(w, [['Due', 'in', [' Next  7 days ', 'No Date']]]), ['tomorrow', 'day7', 'blank']);
  assert.deepEqual(names(w, { or: [['Due', '=', 'Over 30 days ago'], { and: [['Due', '=', 'later'], ['Name', '=', 'day8']] }] }), ['ago31', 'day8']);
});

test('a word on a field that holds no date is plain text (Feature #409)', () => {
  const { w } = at(NOON, {}, { today: '2026-12-31', other: '2026-12-23' });
  assert.deepEqual(names(w, [['Name', '=', 'today']]), ['today']);
  assert.deepEqual(names(w, [['Name', 'in', ['Today', 'no date']]]), []);
  w.addField('T', { name: 'When', type: 'select', config: { options: ['Now', 'Later'] } });
  w.updateEntity(w.findEntity('T', 'other').id, { When: 'Later' });
  assert.deepEqual(names(w, [['When', 'in', ['Later']]]), ['other'], 'an option that reads like a word is still the option');
  assert.deepEqual(names(w, [['When', '!=', 'Later']]), ['today']);
});

test('the day is the one in the caller zone, and UTC when no zone or a bad one is sent (Feature #409)', () => {
  const { w } = at('2026-12-24T02:00:00Z');
  const today = (viewerZone) => names(w, [['Due', '=', 'today']], { viewerZone });
  assert.deepEqual(today(LA), ['today'], 'the evening of the 23rd in Los Angeles');
  assert.deepEqual(today(TOKYO), ['tomorrow']);
  assert.deepEqual(today(undefined), ['tomorrow'], 'already the 24th in UTC');
  assert.deepEqual(today('Mars/Olympus'), ['tomorrow']);
});

test('the same filter asked after midnight in the caller zone answers for the new day (Feature #409)', () => {
  const { w } = at('2026-12-24T07:58:00Z');
  const ask = () => names(w, [['Due', 'in', ['today']]], { viewerZone: LA });
  assert.deepEqual(ask(), ['today']);
  assert.deepEqual(ask(), ['today'], 'a second read inside the day comes from the cache');
  w.now = () => new Date('2026-12-24T08:02:00Z');
  assert.deepEqual(ask(), ['tomorrow']);
});

test('a date with a time is read on the day its cell shows (Feature #409)', () => {
  const floating = at('2026-12-24T02:00:00Z', { time: true }, { late: '2026-12-23T23:30', early: '2026-12-24T00:15' });
  assert.deepEqual(names(floating.w, [['Due', '=', 'today']], { viewerZone: LA }), ['late']);
  const fixed = at('2026-12-24T02:00:00Z', { time: true, zone: 'fixed', zoneName: 'Europe/Berlin' }, { late: '2026-12-23T23:30', early: '2026-12-24T00:15' });
  assert.deepEqual(names(fixed.w, [['Due', '=', 'today']], { viewerZone: LA }), ['late']);
  const instant = at('2026-12-24T02:00:00Z', { time: true, zone: 'instant' }, { evening: '2026-12-24T03:00Z', morning: '2026-12-24T18:00Z' });
  assert.deepEqual(names(instant.w, [['Due', '=', 'today']], { viewerZone: LA }), ['evening'], '19:00 on the 23rd in Los Angeles');
  assert.deepEqual(names(instant.w, [['Due', '=', 'today']]), ['evening', 'morning'], 'both are the 24th in UTC');
});

test('a date the API stored as written still falls on its day (Feature #409)', () => {
  const { w } = at(NOON, {}, { spelled: 'Dec 23, 2026', slashed: '12/22/2026', stamped: '2026-12-23T03:00:00Z' });
  assert.deepEqual(names(w, [['Due', '=', 'today']]), ['spelled', 'stamped']);
  assert.deepEqual(names(w, [['Due', '=', 'before today']]), ['slashed']);
});

test('a range counts as today while it runs, before today once it has ended, and ahead by its start (Feature #409)', () => {
  const span = (start, end) => ({ start, end });
  const { w } = at(NOON, {}, {
    old: span('2026-10-01', '2026-11-22'), ended: span('2026-12-01', '2026-12-22'), running: span('2026-12-01', '2027-02-01'),
    lastDay: span('2026-12-20', '2026-12-23'), soon: span('2026-12-24', '2027-03-01'), far: span('2026-12-31', '2027-01-02'), blank: null,
  }, 'daterange');
  const read = (word) => names(w, [['Due', '=', word]]);
  assert.deepEqual(read('before today'), ['old', 'ended']);
  assert.deepEqual(read('over 30 days ago'), ['old']);
  assert.deepEqual(read('today'), ['running', 'lastDay']);
  assert.deepEqual(read('next 7 days'), ['soon']);
  assert.deepEqual(read('later'), ['far']);
  assert.deepEqual(read('no date'), ['blank']);
});

test('a month or a year reads as all of its days (Feature #409)', () => {
  const month = at(NOON, { grain: ['year', 'month'] }, { oct: '2026-10', nov: '2026-11', dec: '2026-12', jan: '2027-01' });
  const read = (w, word) => names(w, [['Due', '=', word]]);
  assert.deepEqual(read(month.w, 'before today'), ['oct', 'nov']);
  assert.deepEqual(read(month.w, 'over 30 days ago'), ['oct'], 'November ended 23 days ago');
  assert.deepEqual(read(month.w, 'today'), ['dec']);
  assert.deepEqual(read(month.w, 'later'), ['jan']);
  const year = at('2026-12-28T18:00:00Z', { grain: ['year'] }, { last: '2025', now: '2026', next: '2027' });
  assert.deepEqual(read(year.w, 'before today'), ['last']);
  assert.deepEqual(read(year.w, 'today'), ['now']);
  assert.deepEqual(read(year.w, 'next 7 days'), ['next']);
});

test('a field that stores no year takes no date alone and says why (Feature #409)', () => {
  const { w } = at(NOON, { grain: ['month', 'day'] }, { mine: '--12-23', none: null });
  assert.deepEqual(names(w, [['Due', '=', 'no date']]), ['none']);
  assert.match(refusal(() => names(w, [['Due', 'in', ['today']]])), /Due stores no year, so 'today' has no meaning there/);
  assert.deepEqual(names(w, [['Due', '=', '--12-23']]), ['mine']);
});

test('words read a date formula, a date rollup, a looked up date and the record stamps (Feature #409)', () => {
  const { w } = at(NOON, {}, { early: '2026-12-22', now: '2026-12-23', blank: null });
  w.addField('T', { name: 'Next', type: 'formula', config: { expression: 'if(empty([Due]), "", dateAdd([Due], 1, "day"))', grain: ['year', 'month', 'day'] } });
  assert.deepEqual(names(w, [['Next', '=', 'today']]), ['early']);
  assert.deepEqual(names(w, [['Next', '=', 'no date']]), ['blank']);
  w.addField('T', { name: 'Count', type: 'formula', config: { expression: 'len([Name])', grain: ['year', 'month', 'day'] } });
  assert.deepEqual(names(w, [['Count', 'in', ['before today', 'no date']]]), [], 'a number is not a day');
  w.createTable({ space: 'S', name: 'Proj' });
  w.addRelation('T', { name: 'Proj', targetDb: 'Proj' });
  w.addField('Proj', { name: 'First', type: 'rollup', config: { relationField: 'T', targetField: 'Due', aggregate: 'min' } });
  w.addField('Proj', { name: 'Dues', type: 'lookup', config: { relationField: 'T', targetField: 'Due' } });
  w.createEntity('Proj', { name: 'both', values: { T: ['early', 'now'] } });
  w.createEntity('Proj', { name: 'none' });
  assert.deepEqual(names(w, [['First', '=', 'before today']], {}, 'Proj'), ['both']);
  assert.deepEqual(names(w, [['Dues', '=', 'today']], {}, 'Proj'), ['both']);
  assert.deepEqual(names(w, [['Dues', '=', 'no date']], {}, 'Proj'), ['none']);
  for (const e of Object.values(w.state.entities)) if (e.dbId === w.getTable('T').id) e.createdAt = '2026-12-24T02:00:00.000Z';
  assert.equal(names(w, [['Created At', '=', 'today']], { viewerZone: LA }).length, 3, 'six in the evening of the 23rd in Los Angeles');
  assert.equal(names(w, [['createdAt', '=', 'next 7 days']]).length, 3, 'the 24th in UTC');
});

test('a dotted path to many records needs one record inside the word, never two that straddle it (Feature #409)', () => {
  const { w } = at(NOON, {}, { early: '2026-12-20', late: '2026-12-30', now: '2026-12-23' });
  w.createTable({ space: 'S', name: 'Proj' });
  w.addRelation('T', { name: 'Proj', targetDb: 'Proj' });
  w.createEntity('Proj', { name: 'straddles', values: { T: ['early', 'late'] } });
  w.createEntity('Proj', { name: 'holds', values: { T: ['now'] } });
  w.createEntity('Proj', { name: 'empty' });
  assert.deepEqual(names(w, [['T.Due', '=', 'today']], {}, 'Proj'), ['holds']);
  assert.deepEqual(names(w, [['T.Due', 'in', ['before today', 'no date']]], {}, 'Proj'), ['straddles', 'empty']);
});

test('text that is neither a date nor a word is refused by name with the six words, whatever the operator and with no records to test (Issue #2051)', () => {
  const { w } = at(NOON, {}, {});
  for (const [op, value] of [['=', 'overdue'], ['!=', ''], ['in', ['2026-12-23', 'tomorrow']], ['<', 'soon'], ['<=', '{{Today:iso}}'], ['>', 'today()'], ['>=', 'Friday']]) {
    const said = refusal(() => names(w, [['Due', op, value]]));
    assert.ok(said.startsWith(`Due: '${[].concat(value).at(-1)}' is not a date or a date word`), said);
    assert.ok(said.endsWith(WORDS), said);
  }
  assert.match(refusal(() => w.tableStats('T', { where: [['Due', '=', 'overdue']] })), /not a date or a date word/);
  assert.match(refusal(() => names(w, { or: [{ and: [['Due', '=', 'overdue']] }] })), /not a date or a date word/);
});

test('a word with an ordering operator is refused, since the words already say before and after (Issue #2051)', () => {
  const { w } = at(NOON);
  for (const op of ['<', '<=', '>', '>=']) {
    assert.match(refusal(() => names(w, [['Due', op, 'today']])), new RegExp(`Due: the date word 'today' goes with in, = and !=, not ${op}; ${op} takes a date`));
  }
});

test('dates in every stored form, null, numbers and contains still compare as they did (Issue #2051)', () => {
  const { w } = at(NOON);
  assert.deepEqual(names(w, [['Due', '=', null]]), ['blank']);
  assert.deepEqual(names(w, [['Due', '>=', '2026-12']]), ['yesterday', 'today', 'tomorrow', 'day7', 'day8']);
  assert.deepEqual(names(w, [['Due', '<', '2026-11-23T00:00:00Z']]), ['ago31', 'ago30']);
  assert.deepEqual(names(w, [['Due', 'contains', 'Dec 23']]), ['today']);
  const year = at(NOON, { grain: ['year'] }, { a: '2025', b: '2026' });
  assert.deepEqual(names(year.w, [['Due', '=', 2026]]), ['b']);
  assert.deepEqual(names(year.w, [['Due', '>', 2025]]), ['b']);
  const span = at(NOON, {}, { q4: { start: '2026-10-01', end: '2026-12-31' } }, 'daterange');
  assert.deepEqual(names(span.w, [['Due', '=', '2026-10-01/2026-12-31']]), ['q4']);
});

test('column stats, a saved view, a subtable filter and a space rollup take the words too (Feature #409)', () => {
  const { w, t } = at('2026-12-24T02:00:00Z');
  const where = [['Due', '=', 'today']];
  const earliest = () => w.tableStats('T', { where }).columns.find((c) => c.name === 'Due').earliest;
  assert.equal(w.inZone(LA, earliest), '2026-12-23');
  assert.equal(earliest(), '2026-12-24');
  const view = w.createView({ name: 'Late', blocks: [{ table: 'T', where: [['Due', 'in', ['before today']]] }] });
  assert.deepEqual(w.resolveView(view.id).blocks[0].items.map((it) => it.name), ['ago31', 'ago30', 'yesterday', 'today']);
  w.createTable({ space: 'S', name: 'Proj' });
  w.addRelation('Proj', { name: 'Tasks', targetDb: 'T', cardinality: 'one-to-many' });
  const subtable = { filter: [['Due', 'in', ['before today', 'today']]] };
  assert.deepEqual(w.updateField('Proj', 'Tasks', { config: { subtable } }).config.subtable, subtable);
  const spaces = w.getTable('System/Spaces');
  w.addField(spaces.id, { name: 'Late tasks', type: 'rollup', config: { via: t.id, aggregate: 'count', where: [['Due', 'in', ['before today', 'today']]] } });
  const count = (viewerZone) => w.query(spaces.id, { where: [['Name', '=', 'S']], viewerZone }).items[0].raw['Late tasks'];
  assert.equal(count(LA), 4);
  assert.equal(count(undefined), 5, 'the 24th is today in UTC');
});

const post = (base, path, body, zone) => fetch(base + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(zone ? { 'X-Weave-Zone': zone } : {}) }, body: JSON.stringify(body),
}).then(async (r) => ({ status: r.status, body: await r.json() }));

test('REST and MCP over HTTP read the day in the X-Weave-Zone header, for a query and for stats (Feature #409)', async () => {
  const { w } = at('2026-12-24T02:00:00Z');
  const where = [['Due', '=', 'today']];
  await withServer(w, async ({ base }) => {
    const query = async (zone) => (await post(base, '/api/tables/T/query', { where }, zone)).body.items.map((it) => it.name);
    assert.deepEqual(await query(LA), ['today']);
    assert.deepEqual(await query(null), ['tomorrow']);
    const stats = async (zone) => (await (await fetch(`${base}/api/tables/T/stats?where=${encodeURIComponent(JSON.stringify(where))}`, { headers: zone ? { 'X-Weave-Zone': zone } : {} })).json()).columns.find((c) => c.name === 'Due').earliest;
    assert.equal(await stats(LA), '2026-12-23');
    assert.equal(await stats(null), '2026-12-24');
    const tool = async (zone) => (await post(base, '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_query', arguments: { db: 'T', where } } }, zone)).body.result.content[0].text;
    assert.match(await tool(LA), /"name":"today"/);
    assert.match(await tool(null), /"name":"tomorrow"/);
    const bad = await post(base, '/api/tables/T/query', { where: [['Due', '=', 'overdue']] });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.error.endsWith(WORDS));
  });
});

test('weave_query and the command line take the words as they are (Feature #409)', () => {
  const { w } = at(NOON);
  assert.deepEqual(dispatchTool(w, 'weave_query', { db: 'T', where: [['Due', 'in', ['before today', 'today']]] }).items.map((it) => it.name), ['ago31', 'ago30', 'yesterday', 'today']);
  const data = join(tempDir('weave-date-words-'), 'w.db');
  const run = (...args) => spawnSync(process.execPath, ['bin/weave.js', '--data', data, ...args], { encoding: 'utf8', timeout: 120_000 });
  run('space', 'create', 'S');
  run('table', 'create', 'S', 'T');
  run('field', 'add', 'T', 'Due', 'date');
  run('create', 'T', 'past', '--values', '{"Due":"2001-01-01"}');
  run('create', 'T', 'future', '--values', '{"Due":"2199-01-01"}');
  const got = run('query', 'T', '--where', '[["Due","in",["Later"]]]');
  assert.deepEqual(JSON.parse(got.stdout).items.map((it) => it.name), ['future'], got.stderr);
  const bad = run('query', 'T', '--where', '[["Due","=","overdue"]]');
  assert.match(bad.stderr, /error \[invalid\].*not a date or a date word/);
});
