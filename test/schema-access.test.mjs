import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir } from './lib/temp.mjs';
process.env.WEAVE_KEYSTORE = join(tempDir('weave-ks-'), 'keystore.json');
const { Weave } = await import('../src/engine.js');
const { createWorkspaceHub } = await import('../src/server.js');
const { client } = await import('./lib/fixtures.mjs');

const WITHOUT = ['obs', 'olive', 'bot'];
const WITHIN = ['sam', 'arc'];
const SUBTABLE = { fields: ['Stage'], filter: [['Stage', '=', 'Draft plan']], sort: [{ field: 'Stage', dir: 'asc' }] };
const WHERE = [['Stage', '=', 'Draft plan']];

function build() {
  const w = new Weave();
  w.updateWorkspace({ name: 'ws' });
  for (const name of ['Sales', 'Ops']) w.createSpace({ name });
  const ledger = w.createTable({ space: 'Sales', name: 'Ledger' });
  const task = w.createTable({ space: 'Ops', name: 'Task' });
  const note = w.createTable({ space: 'Ops', name: 'Note' });
  for (const db of [ledger, note]) w.addField(db.id, { name: 'Stage', type: 'select', config: { options: ['Draft plan'] } });
  w.addRelation(task.id, { name: 'Bills', targetDb: ledger.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  w.addRelation(task.id, { name: 'Notes', targetDb: note.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  for (const name of ['Bills', 'Notes']) w.updateField(task.id, name, { config: { subtable: SUBTABLE } });
  w.addRelation(task.id, { name: 'About', targetDbs: [ledger.id, note.id], cardinality: 'many-to-many' });
  for (const [name, via] of [['Open bills', ledger.id], ['Open notes', note.id]]) w.addField('System/Spaces', { name, type: 'rollup', config: { via, aggregate: 'count', where: WHERE } });
  const t = {};
  for (const [name, role] of [['arc', 'architect'], ['sam', 'editor'], ['olive', 'editor'], ['obs', 'observer']]) t[name] = w.createAccount({ name, role }).token;
  w.updateSpace('Sales', { access: 'private' });
  w.setSpaceMember('Sales', 'sam');
  t.bot = w.createAccount({ name: 'bot', role: 'editor', space: 'Ops' }).token;
  w.setRequireAuth(true);
  const call = client(createWorkspaceHub(w));
  const inverse = w.getField(task.id, 'Bills').config.inverseFieldId;
  const spaces = w.getTable('System/Spaces');
  const reads = async (who) => {
    const token = t[who];
    const schema = (await call('GET', '/api/schema', { token })).json;
    const mcp = (await call('POST', '/api/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_schema', arguments: {} } } })).json.result.content[0].text;
    const one = async (id) => (await call('GET', `/api/tables/${id}`, { token })).json;
    const listed = (id) => schema.flatMap((s) => s.tables).find((d) => d.id === id);
    return { mcp, tasks: [await one(task.id), listed(task.id)], spaces: [await one(spaces.id), listed(spaces.id)] };
  };
  w.tableView(`${task.id}/By bill`, { fields: ['Name', 'Bills'], group: ['Bills'] });
  const bill = w.createEntity(ledger.id, { Name: 'Acme first' });
  w.createEntity(task.id, { Name: 'Call', Bills: [bill.id] });
  const view = w.getTable(task.id).tableViews.find((v) => v.name === 'By bill').id;
  const grouped = async (who) => call('POST', `/api/tables/${task.id}/query`, { token: t[who], body: { groupBy: view } });
  return { ledger, note, inverse, reads, grouped };
}
const field = (table, name) => table.fields.find((f) => f.name === name);

test('schema: a link to a table the viewer cannot list carries no id or field name of that table', async () => {
  const { ledger, note, inverse, reads } = build();
  for (const who of WITHOUT) {
    const { mcp, tasks, spaces } = await reads(who);
    for (const id of [ledger.id, inverse]) assert.ok(!JSON.stringify([mcp, tasks, spaces]).includes(id), who);
    for (const table of tasks) {
      const bills = field(table, 'Bills');
      assert.deepEqual([bills.targetDb, bills.locked, bills.many, bills.targetDbId, bills.inverseFieldId, bills.subtable], ['Private', true, true, null, null, undefined], who);
      const notes = field(table, 'Notes');
      assert.deepEqual([notes.targetDb, notes.targetDbId, notes.subtable], ['Ops/Note', note.id, SUBTABLE], who);
      assert.deepEqual([field(table, 'About').targetDbs, field(table, 'About').targetDbIds], [['Private', 'Ops/Note'], [null, note.id]], who);
    }
    for (const table of spaces) {
      assert.equal(field(table, 'Open bills').where, undefined, who);
      assert.deepEqual(field(table, 'Open notes').where, WHERE, who);
    }
  }
});

test('schema: a link reads in full for the viewers of its table', async () => {
  const { ledger, note, inverse, reads } = build();
  for (const who of WITHIN) {
    const { mcp, tasks, spaces } = await reads(who);
    assert.ok(mcp.includes(ledger.id), who);
    for (const table of tasks) {
      const bills = field(table, 'Bills');
      assert.deepEqual([bills.targetDb, bills.locked, bills.targetDbId, bills.inverseFieldId, bills.subtable], ['Sales/Ledger', undefined, ledger.id, inverse, SUBTABLE], who);
      assert.deepEqual(field(table, 'About').targetDbIds, [ledger.id, note.id], who);
    }
    for (const table of spaces) assert.deepEqual(field(table, 'Open bills').where, WHERE, who);
  }
});

test('grouped view: a view grouped by a link opens for every viewer of its own table', async () => {
  const { grouped } = build();
  for (const [people, label] of [[WITHOUT, 'Private'], [WITHIN, 'Acme first']]) {
    for (const who of people) {
      const res = await grouped(who);
      assert.equal(res.status, 200, who);
      assert.deepEqual(res.json.items.map((i) => i.name), ['Call'], who);
      assert.deepEqual(res.json.groups.map((g) => [g.path[0].value, g.count]).filter(([, n]) => n), [[label, 1]], who);
    }
  }
});
