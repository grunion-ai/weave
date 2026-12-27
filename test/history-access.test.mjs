import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir } from './lib/temp.mjs';
process.env.WEAVE_KEYSTORE = join(tempDir('weave-ks-'), 'keystore.json');
process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
const { Weave } = await import('../src/engine.js');
const { createWorkspaceHub } = await import('../src/server.js');
const { client } = await import('./lib/fixtures.mjs');
const { endpoint } = await import('./lib/receiver.mjs');

const WITHOUT = ['obs', 'olive', 'bot'];
const WITHIN = ['sam', 'arc'];

function build() {
  const w = new Weave();
  w.updateWorkspace({ name: 'ws' });
  const sales = w.createSpace({ name: 'Sales' });
  const ops = w.createSpace({ name: 'Ops' });
  const ledger = w.createTable({ space: 'Sales', name: 'Ledger' });
  const task = w.createTable({ space: 'Ops', name: 'Task' });
  const note = w.createTable({ space: 'Ops', name: 'Note' });
  w.addField(ledger.id, { name: 'Stage', type: 'select', config: { options: ['Draft plan'] } });
  const t = {};
  for (const [name, role] of [['arc', 'architect'], ['sam', 'editor'], ['olive', 'editor'], ['obs', 'observer']]) t[name] = w.createAccount({ name, role }).token;
  w.updateSpace('Sales', { access: 'private' });
  w.setSpaceMember('Sales', 'sam');
  t.bot = w.createAccount({ name: 'bot', role: 'editor', space: 'Ops' }).token;
  w.setRequireAuth(true);
  const call = client(createWorkspaceHub(w));
  const get = async (who, path) => call('GET', path, { token: t[who] });
  const rpc = async (who, name, args) => (await call('POST', '/api/mcp', { token: t[who], body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result;
  return {
    w, call, t, get, rpc, sales, ops, ledger, task, note,
    feed: async (who) => (await get(who, '/api/activity?limit=500')).json.items,
    audit: async (who) => (await get(who, '/api/audit?limit=500')).json,
  };
}
const has = (value, ...names) => names.filter((n) => JSON.stringify(value).includes(n));

test('field entries: one entry by its id answers the viewers its table answers', async () => {
  const { w, get, rpc, feed, ledger, task } = build();
  w.updateField(ledger.id, 'Stage', { config: { options: ['Draft plan', 'Signed plan'] } });
  w.addField(task.id, { name: 'Size', type: 'select', config: { options: ['Small'] } });
  w.updateField(task.id, 'Size', { config: { options: ['Small', 'Large'] } });
  const entry = (db) => w.activityFeed({ kinds: ['field-config-updated'] }).items.find((i) => i.dbId === db).id;
  const path = (db) => `/api/activity/${encodeURIComponent(entry(db))}`;
  for (const who of WITHOUT) {
    const res = await get(who, path(ledger.id));
    assert.equal(res.status, 404, who);
    assert.deepEqual(has(res.json, 'Ledger', 'Stage', 'Signed plan'), [], who);
    assert.deepEqual(has(await rpc(who, 'weave_activity', { id: entry(ledger.id) }), 'Ledger', 'Stage', 'Signed plan'), [], who);
    assert.equal((await get(who, path(task.id))).status, 200, who);
  }
  for (const who of WITHIN) {
    assert.deepEqual(has((await get(who, path(ledger.id))).json, 'Ledger', 'Stage', 'Signed plan'), ['Ledger', 'Stage', 'Signed plan'], who);
    assert.ok((await feed(who)).some((i) => i.id === entry(ledger.id)), who);
  }
});

test('field entries: an entry that names a table in another space follows both spaces', async () => {
  const { w, get, feed, ledger, task } = build();
  w.addRelation(task.id, { name: 'Bills', targetDb: ledger.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  w.updateField(task.id, 'Bills', { config: { subtable: { fields: ['Stage'] } } });
  const id = w.activityFeed({ kinds: ['field-config-updated'] }).items[0].id;
  for (const who of WITHOUT) {
    assert.ok(!(await feed(who)).some((i) => i.id === id), who);
    assert.equal((await get(who, `/api/activity/${encodeURIComponent(id)}`)).status, 404, who);
  }
  for (const who of WITHIN) assert.ok((await feed(who)).some((i) => i.id === id), who);
});

function linked(change = () => {}) {
  const base = build();
  const { w, ledger, task, note } = base;
  w.addRelation(task.id, { name: 'Bills', targetDb: ledger.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  w.addRelation(task.id, { name: 'Notes', targetDb: note.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  const old = w.createEntity(ledger.id, { Name: 'Acme first' });
  const gone = w.createEntity(ledger.id, { Name: 'Acme second' });
  const memo = w.createEntity(note.id, { Name: 'Memo first' });
  const row = w.createEntity(task.id, { Name: 'Call', Bills: [old.id, gone.id], Notes: [memo.id] });
  w.updateEntity(old.id, { Name: 'Acme third' });
  w.updateEntity(memo.id, { Name: 'Memo second' });
  w.deleteEntity(gone.id, { hard: true });
  change(base);
  const reads = async (who) => ({
    feed: (await base.feed(who)).filter((i) => i.entityId === row.id),
    record: (await base.get(who, `/api/entities/${row.id}`)).json.activity,
    mcp: await base.rpc(who, 'weave_activity', { entity: row.id }),
  });
  return { ...base, row, reads };
}
const ACME = ['Acme first', 'Acme second'];

for (const [label, change] of [
  ['a renamed or purged record', () => {}],
  ['a renamed relation', ({ w, task }) => w.updateField(task.id, 'Bills', { name: 'Invoices' })],
  ['a renamed relation to an open table', ({ w, task }) => w.updateField(task.id, 'Notes', { name: 'Memos' })],
  ['a trashed relation', ({ w, task }) => w.deleteField(task.id, 'Bills')],
  ['a purged relation', ({ w, task }) => w.deleteField(task.id, 'Bills', { hard: true })],
  ['a purged table', ({ w, ledger }) => w.deleteTable(ledger.id, { hard: true })],
  ['a purged space', ({ w }) => w.deleteSpace('Sales', { hard: true })],
  ['a relation name used again', ({ w, task, note }) => {
    w.deleteField(task.id, 'Bills', { hard: true });
    w.addRelation(task.id, { name: 'Bills', targetDb: note.id, cardinality: 'many-to-many', inverseName: 'Billed' });
  }],
]) {
  test(`linked records in history: ${label} keeps its old names with the viewers of its table`, async () => {
    const { reads } = linked(change);
    for (const who of label === 'a purged space' ? [...WITHOUT, 'sam'] : WITHOUT) for (const [surface, value] of Object.entries(await reads(who))) {
      assert.deepEqual(has(value, ...ACME, 'Acme third'), [], `${surface} for ${who}`);
      assert.deepEqual(has(value, 'Memo first'), ['Memo first'], `${surface} for ${who}`);
    }
    const within = label === 'a purged space' ? ['arc'] : WITHIN;
    for (const who of within) for (const [surface, value] of Object.entries(await reads(who))) assert.deepEqual(has(value, ...ACME), ACME, `${surface} for ${who}`);
  });
}

test('linked records in history: a relation to several tables keeps the names of the tables the viewer can list', async () => {
  const { w, feed, ledger, task, note } = build();
  w.addRelation(task.id, { name: 'About', targetDbs: [ledger.id, note.id], cardinality: 'many-to-many' });
  const bill = w.createEntity(ledger.id, { Name: 'Acme first' });
  const memo = w.createEntity(note.id, { Name: 'Memo first' });
  const row = w.createEntity(task.id, { Name: 'Call', About: [bill.id, memo.id] });
  w.updateEntity(bill.id, { Name: 'Acme second' });
  const read = async (who) => has((await feed(who)).filter((i) => i.entityId === row.id), 'Acme first', 'Memo first');
  for (const who of WITHOUT) assert.deepEqual(await read(who), ['Memo first'], who);
  for (const who of WITHIN) assert.deepEqual(await read(who), ['Acme first', 'Memo first'], who);
});

test('linked records in history: a workspace that never had a private space shows every old name', async () => {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  w.createSpace({ name: 'Old' });
  const task = w.createTable({ space: 'Ops', name: 'Task' });
  const bill = w.createTable({ space: 'Old', name: 'Bill' });
  w.addRelation(task.id, { name: 'Bills', targetDb: bill.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  const row = w.createEntity(task.id, { Name: 'Call', Bills: [w.createEntity(bill.id, { Name: 'Acme first' }).id] });
  w.deleteSpace('Old', { hard: true });
  const obs = w.createAccount({ name: 'obs', role: 'observer' }).account;
  assert.deepEqual(has(w.asAccount(obs, () => w.activityFeed({ entityId: row.id })), 'Acme first'), ['Acme first']);
});

test('linked records in history: a table of the same name in a private space leaves the open one readable', async () => {
  const { w, feed, ledger, task, note } = build();
  const twin = w.createTable({ space: 'Sales', name: 'Task' });
  w.addRelation(twin.id, { name: 'Notes', targetDb: ledger.id, cardinality: 'many-to-many', inverseName: 'Twins' });
  w.addRelation(task.id, { name: 'Notes', targetDb: note.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  const row = w.createEntity(task.id, { Name: 'Call', Notes: [w.createEntity(note.id, { Name: 'Memo first' }).id] });
  for (const who of [...WITHOUT, ...WITHIN]) assert.deepEqual(has((await feed(who)).filter((i) => i.entityId === row.id), 'Memo first'), ['Memo first'], who);
});

test('linked records in history: entries written before the audit log kept spaces follow the tables they name', async () => {
  const { reads } = linked(({ w, task }) => {
    w.deleteField(task.id, 'Bills', { hard: true });
    for (const r of w.store.listAudit({ limit: -1, actions: ['relation-added'] })) {
      const { spaces, ...detail } = r.detail;
      w.store.setAuditDetail(r.seq, detail);
    }
  });
  for (const who of WITHOUT) {
    const { feed } = await reads(who);
    assert.deepEqual(has(feed, ...ACME), [], who);
    assert.deepEqual(has(feed, 'Memo first'), ['Memo first'], who);
  }
  for (const who of WITHIN) assert.deepEqual(has((await reads(who)).feed, ...ACME), ACME, who);
});

test('failed deliveries: the log holds the deliveries of the tables the viewer can list', async () => {
  const hook = await endpoint();
  try {
    const { w, call, t, feed, ledger, task } = build();
    let clock = Date.parse('2026-12-20T10:00:00Z');
    w.now = () => new Date(clock);
    w.deliveryAttempts = 1;
    hook.fail(503, 503);
    for (const [table, name] of [[ledger, 'Bill sender'], [task, 'Task sender']]) w.createAutomation(table.id, { name, trigger: { type: 'entity-created' }, actions: [{ type: 'webhook', url: hook.url }] });
    w.createEntity(ledger.id, { Name: 'Acme first' });
    w.createEntity(task.id, { Name: 'Call' });
    await w.automationsSettled();
    clock += 60_000;
    w.runDeliveries();
    await w.automationsSettled();
    const letters = w.getTable('System/Failed Deliveries').id;
    const query = async (who) => (await call('POST', `/api/tables/${letters}/query`, { token: t[who], body: {} })).json;
    for (const who of WITHOUT) {
      const seen = await query(who);
      assert.equal(seen.total, 1, who);
      assert.deepEqual(has([seen, await feed(who)], 'Acme first', 'Sales/Ledger'), [], who);
      const [hidden] = w.listEntities(letters).filter((e) => e.id !== seen.items[0].id);
      assert.equal((await call('GET', `/api/entities/${hidden.id}`, { token: t[who] })).status, 404, who);
    }
    for (const who of WITHIN) assert.equal((await query(who)).total, 2, who);
  } finally { await hook.close(); }
});
