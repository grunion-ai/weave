import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

const GREET = { trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'Hello' }] };
const SECRETS = ['Sales', 'Ledger', 'Stage', 'Bill greeting', 'Margin view', 'Discount'];

test('a purged space: its history and its automations stay with the architects when it was private', async () => {
  const { w, get, call, t, audit, feed, ledger } = build();
  w.createAutomation(ledger.id, { name: 'Bill greeting', ...GREET });
  w.tableView('Sales/Ledger/Margin view', { fields: ['Name'] });
  w.addField(ledger.id, { name: 'Discount', type: 'number' });
  w.deleteSpace('Sales', { hard: true });
  const flows = w.getTable('System/Workflows');
  const reads = async (who) => ({
    audit: await audit(who),
    feed: await feed(who),
    automations: (await get(who, '/api/automations')).json,
    rows: (await call('POST', `/api/tables/${flows.id}/query`, { token: t[who], body: {} })).json,
    stats: (await get(who, `/api/tables/${flows.id}/stats?by=Name`)).json,
    schema: (await get(who, '/api/schema')).json.flatMap((s) => s.tables).filter((d) => d.id === flows.id).map((d) => d.entityCount),
  });
  for (const who of [...WITHOUT, 'sam']) {
    const all = await reads(who);
    for (const [surface, value] of Object.entries(all)) assert.deepEqual(has(value, ...SECRETS), [], `${surface} for ${who}`);
    assert.deepEqual(all.schema, [0], who);
    assert.ok(all.audit.some((r) => r.action === 'space-deleted' && r.detail.name === 'Private'), who);
  }
  const arc = await reads('arc');
  assert.deepEqual(has(arc.audit, ...SECRETS), SECRETS);
  assert.deepEqual(has(arc.automations, 'Bill greeting'), ['Bill greeting']);
  assert.deepEqual(arc.schema, [1]);
});

test('a purged space: its history stays readable when it was open', async () => {
  const { w, audit, feed, get } = build();
  w.createSpace({ name: 'Archive' });
  const box = w.createTable({ space: 'Archive', name: 'Box' });
  w.createAutomation(box.id, { name: 'Box greeting', ...GREET });
  w.deleteSpace('Archive', { hard: true });
  for (const who of ['obs', 'olive', 'sam', 'arc']) {
    assert.deepEqual(has([await audit(who), await feed(who)], 'Archive', 'Box'), ['Archive', 'Box'], who);
    assert.deepEqual(has((await get(who, '/api/automations')).json, 'Box greeting'), ['Box greeting'], who);
  }
  assert.deepEqual(has([await audit('bot'), await feed('bot')], 'Archive', 'Box'), []);
});

test('workspace history: links to spaces, tables, views and fields name what the viewer can list', async () => {
  const { w, feed, get, ledger, task } = build();
  w.tableView('Sales/Ledger/Margin view', { fields: ['Name'] });
  w.tableView('Ops/Task/Board view', { fields: ['Name'] });
  w.addField(ledger.id, { name: 'Discount', type: 'number' });
  w.deleteField(ledger.id, 'Discount', { hard: true });
  w.addField(task.id, { name: 'Effort', type: 'number' });
  w.deleteField(task.id, 'Effort', { hard: true });
  const payroll = w.createTable({ space: 'Sales', name: 'Payroll' });
  w.deleteTable(payroll.id, { hard: true });
  const shared = w.createTable({ space: 'Sales', name: 'Shared' });
  w.moveTable(shared.id, 'Ops');
  const leaving = w.createTable({ space: 'Ops', name: 'Leaving' });
  w.moveTable(leaving.id, 'Sales');
  const system = (items) => items.filter((i) => i.db?.startsWith('System/') && i.kind === 'relation-updated');
  const names = ['Sales', 'Margin view', 'Discount', 'Payroll', 'Leaving'];
  const home = w.listEntities(w.getTable('System/Workspaces').id)[0];
  for (const who of WITHOUT) {
    const seen = system(await feed(who));
    assert.deepEqual(has(seen.map((i) => i.detail), ...names), [], who);
    assert.deepEqual(has(seen.map((i) => i.detail), 'Board view', 'Effort', 'Ops', 'Standard'), ['Board view', 'Effort', 'Ops', 'Standard'], who);
    assert.deepEqual(has((await get(who, `/api/entities/${home.id}`)).json.activity, ...names), [], who);
    assert.ok(seen.some((i) => i.detail.added.includes('')), 'a link made before its record had a name stays blank');
  }
  for (const who of WITHIN) assert.deepEqual(has(system(await feed(who)).map((i) => i.detail), ...names), names, who);
});

function logged() {
  const base = build();
  const { w, ledger, task } = base;
  for (const [db, view, label] of [[ledger, 'Margin view', 'Bill link'], [task, 'Board view', 'Task link']]) {
    const at = w.qualifiedName(db);
    w.tableView(`${at}/${view}`, { fields: ['Name'] });
    w.tableView(`${at}/${view}`, { delete: true });
    w.importCSV(db.id, 'Name\nFirst row');
    w.addField(db.id, { name: 'Size', type: 'number' });
    w.updateField(db.id, 'Size', { description: 'How big' });
    w.mintShare({ scope: { kind: 'table', id: db.id }, mode: 'read', label });
    w.mintShare({ scope: { kind: 'space', id: db.spaceId }, mode: 'read', label });
    const grant = w.mintShare({ scope: { kind: 'entity', id: w.listEntities(db.id)[0].id }, mode: 'read', label });
    w.renewShare(grant.id);
    w.revokeShare(grant.id);
  }
  return base;
}
const LOGGED = ['table-view-created', 'table-view-deleted', 'csv-imported', 'field-updated', 'share-minted', 'share-renewed', 'share-revoked'];

test('audit log: view, import, field and share entries follow the table they name', async () => {
  const { w, audit, rpc } = logged();
  const counts = (rows) => LOGGED.map((a) => rows.filter((r) => r.action === a).length);
  for (const who of WITHOUT) {
    const rows = await audit(who);
    assert.deepEqual(has(rows, 'Sales', 'Ledger', 'Margin view', 'Bill link'), [], who);
    assert.deepEqual(has(rows, 'Ops/Task', 'Board view', 'Task link'), ['Ops/Task', 'Board view', 'Task link'], who);
    assert.deepEqual(counts(rows), [1, 1, 1, 1, 3, 1, 1], who);
    assert.deepEqual(has(await rpc(who, 'weave_audit', { limit: 500 }), 'Ledger', 'Margin view', 'Bill link'), [], who);
  }
  for (const who of WITHIN) assert.deepEqual(counts(await audit(who)), [2, 2, 2, 2, 6, 2, 2], who);
  w.updateSpace('Sales', { name: 'Deals' });
  w.updateTable('Deals/Ledger', { name: 'Books' });
  for (const who of WITHOUT) assert.deepEqual(has(await audit(who), 'Sales', 'Ledger', 'Margin view', 'Bill link', 'Books'), [], who);
});

test('audit log: schema entries written without a space follow the names they hold', async () => {
  const { w, audit, ledger, task } = build();
  w.addRelation(task.id, { name: 'Bills', targetDb: ledger.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  for (const r of w.store.listAudit({ limit: -1 })) {
    const { spaces, ...detail } = r.detail;
    w.store.setAuditDetail(r.seq, detail);
  }
  for (const who of WITHOUT) {
    assert.deepEqual(has(await audit(who), 'Sales', 'Ledger', 'Stage'), [], who);
    assert.deepEqual(has(await audit(who), 'Ops', 'Note'), ['Ops', 'Note'], who);
  }
  for (const who of WITHIN) assert.deepEqual(has(await audit(who), 'Sales', 'Ledger', 'Stage'), ['Sales', 'Ledger', 'Stage'], who);
});

test('moved records: the entry names the table the record left for the viewers of that table', async () => {
  const { w, get, feed, ledger, note } = build();
  const bill = w.createEntity(ledger.id, { Name: 'Call', Stage: 'Draft plan' });
  const memo = w.createEntity(note.id, { Name: 'Memo' });
  const [a, b] = [bill, memo].map((e) => w.bulk([e.id], 'move', { table: 'Ops/Task' }).moved[0].to);
  for (const who of WITHOUT) {
    const items = await feed(who);
    const moved = (id) => items.find((i) => i.entityId === id && i.kind === 'moved').detail;
    assert.deepEqual([moved(a).from, moved(a).skipped], ['Private', []], who);
    assert.equal(moved(b).from, 'Ops/Note', who);
    assert.deepEqual(has((await get(who, `/api/entities/${a}`)).json.activity, 'Sales', 'Ledger', 'Stage'), [], who);
  }
  for (const who of WITHIN) assert.deepEqual(has((await get(who, `/api/entities/${a}`)).json.activity, 'Sales/Ledger', 'Stage'), ['Sales/Ledger', 'Stage'], who);
});

test('audit log: entries written while a workspace opens follow the table they name', async () => {
  const path = join(tempDir('weave-history-'), 'ws.db');
  const first = new Weave({ path });
  const tables = {};
  for (const [space, name] of [['Sales', 'Ledger'], ['Ops', 'Task']]) {
    first.createSpace({ name: space });
    const db = (tables[name] = first.createTable({ space, name }));
    first.addField(db.id, { name: `${name} total`, type: 'number', config: { display: 'bar' } });
    tables[`${name} rows`] = ['One', 'Two'].map((Name) => first.createEntity(db.id, { Name }).id);
  }
  first.updateSpace('Sales', { access: 'private' });
  first.createAccount({ name: 'sam', role: 'editor' });
  first.setSpaceMember('Sales', 'sam');
  for (const [name, role] of [['arc', 'architect'], ['olive', 'editor'], ['obs', 'observer']]) first.createAccount({ name, role });
  first.createAccount({ name: 'bot', role: 'editor', space: 'Ops' });
  first.store.close();
  const raw = new DatabaseSync(path);
  raw.exec('DROP INDEX idx_entities_pid; CREATE INDEX idx_entities_pid ON entities(db_id, public_id)');
  for (const name of ['Ledger', 'Task']) {
    raw.prepare("UPDATE entities SET public_id = 1, json = json_set(json, '$.publicId', 1) WHERE id = ?").run(tables[`${name} rows`][1]);
    const row = JSON.parse(raw.prepare('SELECT json FROM tables WHERE id = ?').get(tables[name].id).json);
    Object.values(row.fields).find((f) => f.name === `${name} total`).config.display = 'gauge';
    raw.prepare('UPDATE tables SET json = ? WHERE id = ?').run(JSON.stringify(row), tables[name].id);
  }
  raw.close();
  const warn = console.warn;
  console.warn = () => {};
  let w;
  try { w = new Weave({ path }); } finally { console.warn = warn; }
  const actions = ['field-config-tolerated', 'public-id-renumbered'];
  const read = (who) => w.asAccount(w.listAccounts().find((a) => a.name === who), () => w.listAudit({ limit: 500 })).filter((r) => actions.includes(r.action));
  for (const who of WITHOUT) assert.deepEqual(read(who).map((r) => [r.action, r.detail.table]).sort(), actions.map((a) => [a, 'Task']), who);
  for (const who of WITHIN) assert.equal(read(who).length, 4, who);
});

test('audit log: a template copy names its source space for the viewers of that space', async () => {
  const { w, audit } = build();
  w.updateSpace('Sales', { template: true });
  w.updateSpace('Ops', { template: true });
  w.useTemplate('Sales', w, { name: 'Copy one' });
  w.useTemplate('Ops', w, { name: 'Copy two' });
  const copies = async (who) => (await audit(who)).filter((r) => r.action === 'space-from-template').map((r) => r.detail.template).sort();
  for (const who of ['obs', 'olive']) assert.deepEqual(await copies(who), ['Ops'], who);
  assert.deepEqual(await copies('bot'), []);
  for (const who of WITHIN) assert.deepEqual(await copies(who), ['Ops', 'Sales'], who);
  const other = new Weave();
  other.updateWorkspace({ name: 'other' });
  w.useTemplate('Sales', other, { name: 'Copy three' });
  const away = (role) => other.asAccount(other.listAccounts().find((a) => a.name === role) ?? other.createAccount({ name: role, role }).account, () => other.listAudit({ limit: 500 })).find((r) => r.action === 'space-from-template').detail;
  assert.deepEqual([away('observer').name, away('editor').template, away('architect').template], ['Copy three', 'Private', 'Sales']);
});

test('audit log: a name that holds a slash or a number sign stays with its own space and table', async () => {
  const { w, audit, feed } = build();
  w.createSpace({ name: 'Ops/Board' });
  const pay = w.createTable({ space: 'Ops/Board', name: 'Task #2' });
  w.updateSpace('Ops/Board', { access: 'private' });
  const row = w.createEntity(pay.id, { Name: 'Raise' });
  w.tableView(`${pay.id}/Pay view`, { fields: ['Name'] });
  w.mintShare({ scope: { kind: 'table', id: pay.id }, mode: 'read' });
  w.mintShare({ scope: { kind: 'entity', id: row.id }, mode: 'read' });
  w.bulk([row.id], 'move', { table: 'Ops/Task' });
  for (const who of [...WITHOUT, 'sam']) assert.deepEqual(has([await audit(who), await feed(who)], 'Ops/Board', 'Task #2', 'Pay view'), [], who);
  assert.deepEqual(has(await audit('arc'), 'Ops/Board', 'Task #2', 'Pay view'), ['Ops/Board', 'Task #2', 'Pay view']);
});

test('automations: one whose table was purged stays with its space', async () => {
  const { w, get, ledger, task } = build();
  w.createAutomation(ledger.id, { name: 'Bill greeting', ...GREET });
  w.createAutomation(task.id, { name: 'Task greeting', ...GREET });
  w.deleteTable(ledger.id, { hard: true });
  w.deleteTable(task.id, { hard: true });
  for (const who of WITHOUT) assert.deepEqual((await get(who, '/api/automations')).json.map((a) => a.name), ['Task greeting'], who);
  for (const who of WITHIN) assert.equal((await get(who, '/api/automations')).json.length, 2, who);
});

test('trashed fields: a field in the trash stays with the viewers of its table', async () => {
  const { w, call, t, get, feed, ledger, task } = build();
  w.addRelation(ledger.id, { name: 'Payer', targetDb: task.id, cardinality: 'many-to-one', inverseName: 'Paid' });
  w.addField(ledger.id, { name: 'Payer name', type: 'lookup', config: { relationField: 'Payer', targetField: 'Name' } });
  w.addField(task.id, { name: 'Effort', type: 'number' });
  for (const [db, name] of [[ledger, 'Stage'], [ledger, 'Payer name'], [ledger, 'Payer'], [task, 'Effort']]) w.deleteField(db.id, name);
  const fields = w.getTable('System/Fields').id;
  const reads = async (who) => [
    (await feed(who)).filter((i) => i.db === 'System/Fields').map((i) => i.entityName),
    (await get(who, '/api/trash')).json,
    (await call('POST', `/api/tables/${fields}/query`, { token: t[who], body: { includeDeleted: true } })).json.items.map((i) => i.name),
  ];
  for (const who of WITHOUT) {
    assert.deepEqual(has(await reads(who), 'Stage', 'Payer'), [], who);
    assert.deepEqual(has((await reads(who))[0], 'Effort'), ['Effort'], who);
  }
  for (const who of WITHIN) assert.deepEqual(has(await reads(who), 'Stage', 'Payer'), ['Stage', 'Payer'], who);
});

test('weave_activity since takes an ISO 8601 timestamp and refuses anything else by name (Issue #2152)', () => {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  const task = w.createTable({ space: 'Ops', name: 'Task' });
  w.createEntity(task.id, { Name: 'One' });
  const total = w.activityFeed({ limit: -1 }).total;
  assert.ok(total > 0);
  for (const since of ['yesterday', 'banana', '12/26/2026', '2026-13-40']) {
    assert.throws(() => w.activityFeed({ since }), (err) => err.code === 'invalid' && /\bsince\b/.test(err.message) && /ISO 8601/.test(err.message) && err.message.includes(since), since);
  }
  assert.equal(w.activityFeed({ since: '2000-01-01' }).total, total);
  assert.equal(w.activityFeed({ since: '2000-01-01T00:00:00+02:00' }).total, total);
  assert.equal(w.activityFeed({ since: '2999-01-01T00:00:00Z' }).total, 0);
  assert.equal(w.activityFeed({ since: '2999-01-01T00:00' }).total, 0);
  const at = new Date(Math.floor(Date.parse(w.activityFeed({ limit: 1 }).items[0].ts) / 1000) * 1000);
  const utc = at.toISOString().replace(/\.\d+/, '');
  const ahead = new Date(at.getTime() + 3_600_000).toISOString().replace(/\.\d+Z$/, '+01:00');
  assert.equal(w.activityFeed({ since: ahead }).total, w.activityFeed({ since: utc }).total);
  assert.ok(w.activityFeed({ since: utc }).total > 0);
});

function countAuditReads(w, fn) {
  const { listAudit } = w.store;
  const seen = { full: 0, newer: 0 };
  w.store.listAudit = function (opts = {}) {
    if (opts.limit < 0) seen[opts.after ? 'newer' : 'full']++;
    return listAudit.call(this, opts);
  };
  try { fn(); } finally { delete w.store.listAudit; }
  return seen;
}

test('history index: a read after an edit reads the new audit entries only (Issue #2136)', () => {
  const { w, task, note } = build();
  w.addRelation(task.id, { name: 'Notes', targetDb: note.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  const row = w.createEntity(task.id, { Name: 'Call', Notes: [w.createEntity(note.id, { Name: 'Agenda' }).id] });
  w.addField(task.id, { name: 'Size', type: 'number' });
  const obs = w.listAccounts().find((a) => a.name === 'obs');
  const read = () => w.asAccount(obs, () => w.readEntity(row.id));
  for (let i = 0; i < 5000; i++) w.store.audit({ at: '2026-12-01T00:00:00.000Z', actor: 'local', action: 'field-updated', detail: { table: 'Ops/Task', tableId: task.id, name: 'Size', spaces: [task.spaceId] } });
  read();
  const edits = {
    'field edit': () => w.updateField(task.id, 'Size', { name: 'Length' }),
    'view edit': () => w.tableView('Ops/Task/Long calls', { fields: ['Name'] }),
    'automation edit': () => w.createAutomation(task.id, { name: 'Greeting', ...GREET }),
    'table edit': () => w.createTable({ space: 'Ops', name: 'Visit' }),
  };
  for (const [label, edit] of Object.entries(edits)) {
    edit();
    assert.deepEqual(countAuditReads(w, read), { full: 0, newer: 1 }, label);
    assert.deepEqual(countAuditReads(w, read), { full: 0, newer: 0 }, `${label}, read again`);
  }
  w.store.setAuditDetail(1, {});
  assert.deepEqual(countAuditReads(w, read), { full: 1, newer: 0 }, 'an edit to an old entry reads the log again');
});

test('history index: the held index equals a fresh one after every step (Issue #2136)', () => {
  const path = join(tempDir('weave-history-fold-'), 'ws.db');
  const w = new Weave({ path });
  w.updateWorkspace({ name: 'ws' });
  const other = new Weave({ path });
  const at = '2026-01-01T00:00:00.000Z';
  const legacy = (x, action, detail) => x.store.audit({ at, actor: 'local', action, detail });
  let backup;
  const steps = {
    'spaces and tables': (x) => {
      for (const name of ['Sales', 'Ops', 'Lab']) x.createSpace({ name });
      x.createTable({ space: 'Sales', name: 'Ledger' });
      x.createTable({ space: 'Ops', name: 'Task' });
      x.createTable({ space: 'Lab', name: 'Sample' });
      for (const [name, role] of [['arc', 'architect'], ['olive', 'editor'], ['obs', 'observer'], ['sam', 'editor']]) x.createAccount({ name, role });
    },
    'link added': (x) => x.addRelation('Ops/Task', { name: 'Bills', targetDb: x.getTable('Sales/Ledger').id, cardinality: 'many-to-many', inverseName: 'Tasks' }),
    'records linked': (x) => {
      const bill = x.createEntity('Sales/Ledger', { Name: 'Acme first' });
      x.createEntity('Ops/Task', { Name: 'Call', Bills: [bill.id] });
      x.updateEntity(bill.id, { Name: 'Acme second' });
    },
    'entries written before spaces were kept': (x) => {
      legacy(x, 'relation-added', { table: 'Old/Gone', name: 'Bills', target: 'Sales/Ledger' });
      legacy(x, 'field-added', { table: 'Old/Gone', name: 'Weight' });
      legacy(x, 'table-created', { name: 'Gone', space: 'Old' });
      legacy(x, 'automation-updated', { table: 'Later', name: 'Late greeting' });
      legacy(x, 'automation-updated', { automation: 'Late greeting', name: 'Later greeting' });
    },
    'a later table takes an old name': (x) => x.createTable({ space: 'Lab', name: 'Gone' }),
    'another later table': (x) => x.createTable({ space: 'Ops', name: 'Later' }),
    'space made private': (x) => x.updateSpace('Sales', { access: 'private' }),
    'member added': (x) => x.setSpaceMember('Sales', 'sam'),
    'field renamed': (x) => x.updateField('Ops/Task', 'Bills', { name: 'Invoices' }),
    'field renamed back': (x) => x.updateField('Ops/Task', 'Invoices', { name: 'Bills' }),
    'view added': (x) => x.tableView('Ops/Task/Open calls', { fields: ['Name'] }),
    'automation added': (x) => x.createAutomation('Ops/Task', { name: 'Greeting', ...GREET }),
    'automation renamed': (x) => x.updateAutomation('Greeting', { name: 'Welcome' }),
    'table moved': (x) => x.moveTable('Lab/Sample', 'Sales'),
    'table renamed': (x) => x.updateTable('Sales/Sample', { name: 'Probe' }),
    'field added': (x) => x.addField('Ops/Task', { name: 'Size', type: 'text' }),
    'field converted': (x) => x.updateField('Ops/Task', 'Size', { type: 'number' }),
    'undo': (x) => x.undo(),
    'field trashed': (x) => x.deleteField('Ops/Task', 'Bills'),
    'field purged': (x) => x.deleteField('Ops/Task', 'Size', { hard: true }),
    'exported': (x) => { backup = x.exportJSON(); },
    'space purged': (x) => x.deleteSpace('Sales', { hard: true }),
    'space made again': (x) => x.createSpace({ name: 'Sales' }),
    'its table made again': (x) => x.createTable({ space: 'Sales', name: 'Ledger' }),
    'write taken back': (x) => assert.throws(() => x.store.batch(() => {
      x.createSpace({ name: 'Ghost' });
      x.historyIndex();
      throw new Error('stop');
    })),
    'the same entry numbers again': (x) => x.createSpace({ name: 'Real' }),
    'imported': (x) => x.importJSON(backup),
    'purged after the import': (x) => x.deleteSpace('Lab', { hard: true }),
    'old entry edited': (x) => {
      const r = x.store.listAudit({ limit: -1, actions: ['space-deleted'] }).at(-1);
      x.store.setAuditDetail(r.seq, { ...r.detail, name: 'Renamed later' });
      other.store.auditEdits++;
      w.store.auditEdits++;
    },
  };
  const seen = (x) => Object.fromEntries(x.listAccounts().map((a) => [a.name, x.asAccount(a, () => ({
    audit: x.listAudit({ limit: -1 }),
    feed: x.activityFeed({ limit: 500 }).items,
  }))]));
  const sorted = ({ homes, ...rest }) => ({ ...rest, homes: Object.fromEntries(Object.entries(homes).map(([kind, names]) => [kind, new Map([...names].map(([name, ids]) => [name, ids.toSorted()]))])) });
  const compare = (label) => {
    const fresh = new Weave({ path });
    for (const [who, x] of Object.entries({ writer: w, other })) {
      x.maybeRefresh();
      const index = x.historyIndex();
      const held = seen(x);
      x.store.auditEdits++;
      assert.deepEqual(index, x.historyIndex(), `${label}: ${who} index against its own rebuild`);
      assert.deepEqual(sorted(index), sorted(fresh.historyIndex()), `${label}: ${who} index against a fresh engine`);
      assert.deepEqual(held, seen(x), `${label}: ${who} reads against its own rebuild`);
      assert.deepEqual(held, seen(fresh), `${label}: ${who} reads against a fresh engine`);
    }
  };
  const once = ['spaces and tables', 'exported', 'a later table takes an old name', 'another later table', 'table moved', 'table renamed'];
  for (const turn of [0, 1]) {
    let i = turn;
    for (const [label, step] of Object.entries(steps)) {
      if (turn && once.includes(label)) continue;
      const x = i++ % 2 ? other : w;
      x.maybeRefresh();
      step(x);
      compare(`${turn}: ${label}`);
    }
  }
});
