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

async function build({ listen = false } = {}) {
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
  for (const [name, role] of [['arc', 'architect'], ['sam', 'editor'], ['olive', 'editor'], ['obs', 'observer'], ['vic', 'editor']]) t[name] = w.createAccount({ name, role }).token;
  w.updateSpace('Sales', { access: 'private' });
  w.setSpaceMember('Sales', 'sam');
  w.setSpaceMember('Ops', 'vic', { role: 'observer' });
  t.bot = w.createAccount({ name: 'bot', role: 'editor', space: 'Ops' }).token;
  w.setRequireAuth(true);
  w.createEntity(tables.Ledger.id, { Name: 'Acme first' });
  w.createEntity(tables.Task.id, { Name: 'Call' });
  await w.automationsSettled();
  clock += 60_000;
  w.runDeliveries();
  await w.automationsSettled();
  if (!listen) await hook.close();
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
  return { w, tables, letter, get, reads, rpc, hook, post: (who, path, body = {}) => call('POST', path, { token: t[who], body }), patch: (who, path, body) => call('PATCH', path, { token: t[who], body }) };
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

const replays = ({ post, patch, rpc }) => ({
  'the replay route': (who, ref) => post(who, `/api/automations/deliveries/${encodeURIComponent(ref)}/replay`),
  'the replay tool': (who, ref) => rpc(who, 'weave_automations', { action: 'replay', delivery: ref }),
  'the status over REST': (who, ref) => patch(who, `/api/entities/${encodeURIComponent(ref)}`, { Status: 'Replay' }),
  'the status route': (who, ref) => post(who, `/api/entities/${encodeURIComponent(ref)}/state`, { field: 'Status', state: 'Replay' }),
  'the status over MCP': (who, ref) => rpc(who, 'weave_update_entity', { entity: ref, values: { Status: 'Replay' } }),
  'the status in bulk': (who, ref) => post(who, '/api/bulk', { op: 'set', ids: [ref], values: { Status: 'Replay' } }),
  'the entry of its history': (who, ref) => rpc(who, 'weave_activity', { id: `${ref}:0` }),
});
const answer = (res, ref) => JSON.stringify([res.status, res.json ?? res.content]).replaceAll(ref, 'REF');

test('failed deliveries: a replay by a viewer outside the space answers as for an unknown id and sends nothing', async () => {
  for (const purge of [() => {}, ({ w, tables }) => w.deleteTable(tables.Ledger.id, { hard: true })]) {
    const base = await build({ listen: true });
    try {
      purge(base);
      const ways = replays(base);
      const { id, publicId } = base.letter('Acme');
      const before = JSON.stringify(base.w.readEntity(id));
      const sent = base.hook.seen.length;
      for (const who of WITHOUT) {
        for (const [way, replay] of Object.entries(ways)) {
          for (const [ref, unknown] of [[id, '00000000-0000-4000-8000-000000000000'], [`Failed Deliveries#${publicId}`, 'Failed Deliveries#999']]) {
            const res = await replay(who, ref);
            assert.equal(answer(res, ref), answer(await replay(who, unknown), unknown), `${way} for ${who}`);
            assert.ok(!JSON.stringify(res).includes('127.0.0.1'), `${way} for ${who}`);
          }
        }
        for (const ref of [String(publicId), `#${publicId}`]) assert.notEqual((await ways['the replay route'](who, ref)).status, 200, `${ref} for ${who}`);
      }
      await base.w.automationsSettled();
      assert.equal(base.hook.seen.length, sent, 'nothing is sent');
      assert.equal(JSON.stringify(base.w.readEntity(id)), before, 'the record is as it was');
    } finally { await base.hook.close(); }
  }
});

test('failed deliveries: a space member and an architect replay by id and by number, an outsider replays its own', async () => {
  const refs = (r) => [r.id, String(r.publicId), `Failed Deliveries#${r.publicId}`];
  for (const [who, name] of [['sam', 'Acme'], ['arc', 'Acme'], ['olive', 'Call']]) {
    for (const [i] of refs({}).entries()) {
      for (const way of ['the replay route', 'the replay tool']) {
        const base = await build({ listen: true });
        try {
          const row = base.letter(name);
          const sent = base.hook.seen.length;
          const res = await replays(base)[way](who, refs(row)[i]);
          assert.ok(way === 'the replay route' ? res.status === 200 : !res.isError, `${way} for ${who}: ${JSON.stringify(res)}`);
          await base.w.automationsSettled();
          assert.equal(base.hook.seen.length, sent + 1, `${way} for ${who}`);
          assert.equal(base.w.readEntity(row.id).fields.Status, 'Delivered', `${way} for ${who}`);
        } finally { await base.hook.close(); }
      }
    }
  }
});

test('failed deliveries: an observer of the rule\'s space is refused a replay on every way, as a run by hand refuses them, and nothing is sent', async () => {
  const base = await build({ listen: true });
  try {
    const { id } = base.letter('Call');
    const before = JSON.stringify(base.w.readEntity(id));
    const sent = base.hook.seen.length;
    const automation = base.w.listAutomations().find((a) => a.name === 'Task sender');
    const run = await base.post('vic', `/api/automations/${automation.id}/run`, { record: 'Call' });
    assert.equal(run.status, 403, JSON.stringify(run.json));
    const { 'the entry of its history': _, ...ways } = replays(base);
    assert.equal(Object.keys(ways).length, 6);
    for (const [way, replay] of Object.entries(ways)) {
      const res = await replay('vic', id);
      assert.equal(res.json?.code ?? res.structuredContent?.code, 'forbidden', `${way}: ${JSON.stringify(res.json ?? res)}`);
    }
    const vic = Object.values(base.w.state.meta.accounts).find((a) => a.name === 'vic');
    assert.throws(() => base.w.asAccount(vic, () => base.w.updateEntity(id, { Status: 'Replay' })), (err) => err.code === 'forbidden' && /observer/.test(err.message));
    await base.w.automationsSettled();
    assert.equal(base.hook.seen.length, sent, 'the receiver sees no second request');
    assert.equal(JSON.stringify(base.w.readEntity(id)), before, 'the record is as it was');
  } finally { await base.hook.close(); }
});
