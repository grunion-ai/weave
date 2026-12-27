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
  const { id } = w.activityFeed({ kinds: ['field-config-updated'] }).items[0];
  const read = async (who) => [(await feed(who)).find((i) => i.id === id), (await get(who, `/api/activity/${encodeURIComponent(id)}`)).json];
  for (const who of WITHOUT) for (const entry of await read(who)) {
    assert.deepEqual([entry.entityName, entry.detail.changed, entry.detail.after.type], ['Bills', ['subtable'], 'relation'], who);
    assert.deepEqual(has(entry, 'Stage', 'Ledger', ledger.id), [], who);
  }
  for (const who of WITHIN) for (const entry of await read(who)) assert.deepEqual(entry.detail.after.config.subtable, { fields: ['Stage'] }, who);
});

test('field entries: a field stays readable to its own viewers when a table in another space reads it', async () => {
  const { w, get, feed, ledger, task } = build();
  w.addField(task.id, { name: 'Size', type: 'select', config: { options: ['Small'] } });
  w.addRelation(ledger.id, { name: 'Job', targetDb: task.id, cardinality: 'many-to-one', inverseName: 'Bills' });
  w.addField(ledger.id, { name: 'Job size', type: 'lookup', config: { relationField: 'Job', targetField: 'Size' } });
  w.setSpaceMember('Ops', 'obs', { role: 'architect' });
  const obs = w.listAccounts().find((a) => a.name === 'obs');
  w.asAccount(obs, () => w.updateField(task.id, 'Size', { config: { options: ['Small', 'Large'] } }));
  const { id } = w.activityFeed({ kinds: ['field-config-updated'] }).items[0];
  for (const who of [...WITHOUT, ...WITHIN]) {
    for (const entry of [(await feed(who)).find((i) => i.id === id), (await get(who, `/api/activity/${encodeURIComponent(id)}`)).json]) {
      assert.deepEqual(entry.detail.after.config.options.map((o) => o.name), ['Small', 'Large'], who);
    }
  }
  assert.equal(w.asAccount(obs, () => w.rollbackFieldConfig(id)).field.config.options.length, 1);
});

function linked(change = () => {}) {
  const base = build();
  const { w, ledger, task, note } = base;
  w.addRelation(task.id, { name: 'Bills', targetDb: ledger.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  w.addRelation(task.id, { name: 'Notes', targetDb: note.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  const old = w.createEntity(ledger.id, { Name: 'Acme first' });
  const gone = w.createEntity(ledger.id, { Name: 'Acme second' });
  const memo = w.createEntity(note.id, { Name: 'Memo first' });
  const row = w.createEntity(task.id, { Name: 'Call first', Bills: [old.id, gone.id], Notes: [memo.id] });
  w.updateEntity(row.id, { Name: 'Call' });
  w.updateEntity(old.id, { Name: 'Acme third' });
  w.updateEntity(memo.id, { Name: 'Memo second' });
  w.deleteEntity(gone.id, { hard: true });
  change(base);
  const reads = async (who) => ({
    feed: (await base.feed(who)).filter((i) => i.entityId === row.id),
    record: (await base.get(who, `/api/entities/${row.id}`)).json.activity,
    mcp: await base.rpc(who, 'weave_activity', { entity: row.id }),
  });
  const inverse = async (who) => (await base.get(who, `/api/entities/${memo.id}`)).json.activity;
  return { ...base, row, reads, inverse };
}
const ACME = ['Acme first', 'Acme second'];

for (const [label, change] of [
  ['a renamed or purged record', () => {}],
  ['a renamed relation', ({ w, task }) => w.updateField(task.id, 'Bills', { name: 'Invoices' })],
  ['a renamed relation to an open table', ({ w, task }) => w.updateField(task.id, 'Notes', { name: 'Memos' })],
  ['a trashed relation to an open table', ({ w, task }) => w.deleteField(task.id, 'Notes')],
  ['a purged relation to an open table', ({ w, task }) => w.deleteField(task.id, 'Notes', { hard: true })],
  ['a renamed inverse of an open relation, then trashed', ({ w, task, note }) => { w.updateField(note.id, 'Tasks', { name: 'Jobs' }); w.deleteField(task.id, 'Notes'); }],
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
    const { reads, inverse } = linked(change);
    for (const who of WITHOUT) assert.deepEqual(has(await inverse(who), 'Call first'), ['Call first'], `the open side for ${who}`);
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

test('automation history: a name with no space reads Private when its table was purged', async () => {
  const { w, feed, audit, ledger } = build();
  w.deleteAutomation(w.createAutomation(ledger.id, { name: 'Bill greeting', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'Hello' }] }).id);
  w.deleteTable(ledger.id, { hard: true });
  for (const r of w.store.listAudit({ limit: -1 })) {
    const { spaces, ...detail } = r.detail;
    w.store.setAuditDetail(r.seq, detail);
  }
  for (const who of WITHOUT) {
    const linkedRules = (await feed(who)).filter((i) => i.detail.field === 'Workflows').map((i) => i.detail);
    assert.deepEqual([has(linkedRules, 'Bill greeting'), has(linkedRules, 'Private')], [[], ['Private']], who);
    assert.deepEqual(has((await audit(who)).filter((r) => r.action.startsWith('automation-')), 'Bill greeting'), [], who);
  }
  assert.deepEqual(has(await feed('arc'), 'Bill greeting'), ['Bill greeting']);
});

test('linked records in history: a private space that came with an import stays private when it is purged', () => {
  const { w, ledger, task } = build();
  w.addRelation(task.id, { name: 'Bills', targetDb: ledger.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  const row = w.createEntity(task.id, { Name: 'Call', Bills: [w.createEntity(ledger.id, { Name: 'Acme first' }).id] });
  const copy = new Weave();
  copy.importJSON(w.exportJSON());
  const names = (who) => has(copy.asAccount(copy.listAccounts().find((a) => a.name === who), () => copy.readEntity(row.id)).activity, 'Acme first', 'Acme second');
  copy.addRelation(task.id, { name: 'Costs', targetDb: ledger.id, cardinality: 'many-to-many', inverseName: 'Jobs' });
  copy.updateEntity(row.id, { Costs: [copy.createEntity(ledger.id, { Name: 'Acme second' }).id] });
  copy.deleteSpace('Sales', { hard: true });
  for (const who of [...WITHOUT, 'sam']) assert.deepEqual(names(who), [], who);
  assert.deepEqual(names('arc'), ['Acme first', 'Acme second']);
});

test('history reads: each viewer gets their own answer, and a change of access, name or space shows at once', () => {
  const path = join(tempDir('weave-history-'), 'ws.db');
  const w = new Weave({ path });
  const sales = w.createSpace({ name: 'Sales' });
  w.createSpace({ name: 'Ops' });
  const ledger = w.createTable({ space: 'Sales', name: 'Ledger' });
  const task = w.createTable({ space: 'Ops', name: 'Task' });
  w.addRelation(task.id, { name: 'Bills', targetDb: ledger.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  const bill = w.createEntity(ledger.id, { Name: 'Acme first' });
  const row = w.createEntity(task.id, { Name: 'Call', Bills: [bill.id] });
  w.updateEntity(bill.id, { Name: 'Acme second' });
  for (const [name, role] of [['arc', 'architect'], ['olive', 'editor'], ['sam', 'editor']]) w.createAccount({ name, role });
  const other = new Weave({ path });
  const names = (engine, who) => has(engine.asAccount(engine.listAccounts().find((a) => a.name === who), () => engine.readEntity(row.id)).activity, 'Acme first').length;
  const all = (engine = w) => ['olive', 'arc', 'sam', 'olive'].map((who) => names(engine, who));
  const steps = [
    [() => {}, [1, 1, 1, 1]],
    [(x) => x.updateSpace(sales.id, { access: 'private' }), [0, 1, 0, 0]],
    [(x) => x.setSpaceMember(sales.id, 'sam'), [0, 1, 1, 0]],
    [(x) => x.updateField(task.id, 'Bills', { name: 'Invoices' }), [0, 1, 1, 0]],
    [(x) => x.removeSpaceMember(sales.id, 'sam'), [0, 1, 0, 0]],
    [(x) => x.updateSpace(sales.id, { access: 'open' }), [1, 1, 1, 1]],
    [(x) => x.updateSpace(sales.id, { access: 'private' }), [0, 1, 0, 0]],
    [(x) => x.deleteSpace(sales.id, { hard: true }), [0, 1, 0, 0]],
  ];
  for (const [i, [change, want]] of steps.entries()) {
    const writer = i % 2 ? other : w;
    writer.maybeRefresh();
    change(writer);
    for (const engine of [w, other]) {
      engine.maybeRefresh();
      assert.deepEqual(all(engine), want, `step ${i}`);
    }
  }
});
