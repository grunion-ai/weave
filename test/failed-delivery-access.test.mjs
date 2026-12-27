import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir } from './lib/temp.mjs';
process.env.WEAVE_KEYSTORE = join(tempDir('weave-ks-'), 'keystore.json');
process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
const { Weave } = await import('../src/engine.js');
const { ANONYMOUS, spaceRole, viewerFor } = await import('../src/access.js');
const { createWorkspaceHub } = await import('../src/server.js');
const { client } = await import('./lib/fixtures.mjs');
const { endpoint } = await import('./lib/receiver.mjs');

const WITHOUT = ['obs', 'olive', 'bot'];

async function build() {
  const hook = await endpoint();
  hook.fail(503, 503);
  const w = new Weave();
  w.updateWorkspace({ name: 'ws' });
  let clock = Date.parse('2026-12-20T10:00:00Z');
  w.now = () => new Date(clock);
  w.deliveryAttempts = 1;
  const tables = {};
  for (const [space, name] of [['Sales', 'Ledger'], ['Ops', 'Task']]) {
    w.createSpace({ name: space });
    tables[name] = w.createTable({ space, name });
    w.createAutomation(tables[name].id, { name: `${name} sender`, trigger: { type: 'entity-created' }, actions: [{ type: 'webhook', url: hook.url }] });
  }
  const t = {};
  for (const [name, role] of [['arc', 'architect'], ['sam', 'editor'], ['olive', 'editor'], ['obs', 'observer']]) t[name] = w.createAccount({ name, role }).token;
  w.updateSpace('Sales', { access: 'private' });
  w.setSpaceMember('Sales', 'sam');
  t.bot = w.createAccount({ name: 'bot', role: 'editor', space: 'Ops' }).token;
  w.setRequireAuth(true);
  w.createEntity(tables.Ledger.id, { Name: 'Acme first' });
  w.createEntity(tables.Task.id, { Name: 'Call' });
  await w.automationsSettled();
  clock += 60_000;
  w.runDeliveries();
  await w.automationsSettled();
  await hook.close();
  const call = client(createWorkspaceHub(w));
  const letters = w.getTable('System/Failed Deliveries');
  const rows = w.listEntities(letters.id).map((e) => w.readEntity(e.id));
  const letter = (name) => rows.find((r) => r.fields.Record.includes(name));
  const get = async (who, path) => call('GET', path, { token: t[who] });
  const rpc = async (who, name, args) => (await call('POST', '/api/mcp', { token: t[who], body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result;
  const reads = async (who) => ({
    query: (await call('POST', `/api/tables/${letters.id}/query`, { token: t[who], body: {} })).json,
    search: [...(await get(who, '/api/search?q=Acme')).json, ...(await get(who, '/api/search?q=Ledger')).json].filter((h) => h.db === 'System/Failed Deliveries'),
    stats: (await get(who, `/api/tables/${letters.id}/stats?by=Record`)).json,
    csv: await rpc(who, 'weave_export_csv', { db: 'System/Failed Deliveries' }),
    count: (await get(who, '/api/schema')).json.flatMap((s) => s.tables).find((d) => d.id === letters.id).entityCount,
    feed: (await get(who, '/api/activity?limit=500')).json.items.some((i) => i.entityId === letter('Acme').id),
    record: (await get(who, `/api/entities/${letter('Acme').id}`)).status,
    number: (await get(who, `/api/entities/${encodeURIComponent(`Failed Deliveries#${letter('Acme').publicId}`)}`)).status,
    doc: !!(await rpc(who, 'weave_get_doc', { entity: letter('Acme').id, field: 'Request' })).isError,
  });
  return { w, tables, letter, get, reads };
}

const outside = async ({ reads, letter, get }, who, open) => {
  const seen = await reads(who);
  assert.ok(!/Acme|Sales|Ledger/.test(JSON.stringify([seen.query, seen.search, seen.stats, seen.csv])), who);
  assert.deepEqual([seen.query.total, seen.count, seen.record, seen.number, seen.doc, seen.feed], [open, open, 404, 404, true, false], who);
  assert.equal((await get(who, `/api/entities/${letter('Call').id}`)).status, open ? 200 : 404, who);
};
const inside = async ({ reads }, who) => {
  const seen = await reads(who);
  for (const surface of ['query', 'search', 'stats', 'csv']) assert.ok(/Acme first/.test(JSON.stringify(seen[surface])), `${surface} for ${who}`);
  assert.deepEqual([seen.query.total, seen.count, seen.record, seen.number, seen.doc, seen.feed], [2, 2, 200, 200, false, true], who);
};

test('failed deliveries: a record follows the table its automation ran on', async () => {
  const base = await build();
  for (const who of WITHOUT) await outside(base, who, 1);
  for (const who of ['sam', 'arc']) await inside(base, who);
});

test('failed deliveries: a record follows the space of a purged table', async () => {
  const base = await build();
  for (const { id } of Object.values(base.tables)) base.w.deleteTable(id, { hard: true });
  for (const who of WITHOUT) await outside(base, who, 1);
  for (const who of ['sam', 'arc']) await inside(base, who);
});

test('failed deliveries: a record of a purged space stays with the architects', async () => {
  const base = await build();
  base.w.deleteSpace('Sales', { hard: true });
  for (const who of [...WITHOUT, 'sam']) await outside(base, who, 1);
  await inside(base, 'arc');
  base.w.createSpace({ name: 'Sales' });
  base.w.createTable({ space: 'Sales', name: 'Ledger' });
  for (const who of [...WITHOUT, 'sam']) assert.equal((await base.get(who, `/api/entities/${base.letter('Acme').id}`)).status, 404, `${who}, with the names used again`);
});

test('failed deliveries: a table purged before the audit log kept spaces stays with the architects', async () => {
  const base = await build();
  base.w.deleteSpace('Sales', { hard: true });
  for (const r of base.w.store.listAudit({ limit: -1 })) {
    const { spaces, ...detail } = r.detail;
    base.w.store.setAuditDetail(r.seq, detail);
  }
  for (const who of [...WITHOUT, 'sam']) await outside(base, who, 1);
  await inside(base, 'arc');
});

test('space access: a space with no id admits an architect only', () => {
  const w = new Weave();
  const role = (viewer) => spaceRole(w, viewer, { id: null, access: 'private' });
  for (const name of ['observer', 'editor']) assert.equal(role(viewerFor({ id: name, role: name })), null, name);
  assert.equal(role(ANONYMOUS), null);
  assert.equal(role(viewerFor({ id: 'arc', role: 'architect' })), 'architect');
});
