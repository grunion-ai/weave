import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir } from './lib/temp.mjs';
process.env.WEAVE_KEYSTORE = join(tempDir('weave-ks-'), 'keystore.json');
const { Weave } = await import('../src/engine.js');
const { dispatchTool } = await import('../src/mcp.js');
const { createWorkspaceHub } = await import('../src/server.js');
const { client } = await import('./lib/fixtures.mjs');

const SECRET = 'Acme Secret Deal';
let D = null;
let T = null;

function build() {
  const w = new Weave();
  w.updateWorkspace({ name: 'ws' });
  w.createSpace({ name: 'Sales' });
  w.createSpace({ name: 'Ops' });
  const deal = w.createTable({ space: 'Sales', name: 'Deal' });
  w.addField(deal.id, { name: 'Amount', type: 'number' });
  const task = w.createTable({ space: 'Ops', name: 'Task' });
  D = deal.id;
  T = task.id;
  w.addRelation(task.id, { name: 'Deal', targetDb: deal.id, cardinality: 'many-to-many', inverseName: 'Tasks' });
  w.addField(task.id, { name: 'Deal Amount', type: 'lookup', config: { relationField: 'Deal', targetField: 'Amount' } });
  w.addField(task.id, { name: 'Deal Total', type: 'rollup', config: { relationField: 'Deal', targetField: 'Amount', aggregate: 'sum' } });
  w.addField(task.id, { name: 'Deal Names', type: 'formula', config: { expression: '[Deal]' } });
  const secret = w.createEntity(deal.id, { name: SECRET, Amount: 900 });
  const plain = w.createEntity(task.id, { name: 'Call the client', Deal: [secret.id] });
  const view = w.createView({ name: 'Pipeline', blocks: [{ table: 'Sales/Deal' }, { table: 'Ops/Task' }] });
  const t = {
    arc: w.createAccount({ name: 'arc', role: 'architect' }).token,
    sam: w.createAccount({ name: 'sam', role: 'editor' }).token,
    olive: w.createAccount({ name: 'olive', role: 'editor' }).token,
    obs: w.createAccount({ name: 'obs', role: 'observer' }).token,
  };
  w.updateSpace('Sales', { access: 'private' });
  w.setSpaceMember('Sales', 'sam');
  w.setRequireAuth(true);
  const share = w.mintShare({ scope: { kind: 'workspace' }, mode: 'read' });
  return { w, call: client(createWorkspaceHub(w)), secret, plain, view, t, share, deal, task };
}

const leaks = (value) => JSON.stringify(value ?? null).includes(SECRET);

test('a space is open by default and an open space changes nothing for a one-person workspace', () => {
  const w = new Weave();
  const sp = w.createSpace({ name: 'Home' });
  assert.equal(w.getSpace(sp.id).access ?? 'open', 'open');
  assert.throws(() => w.updateSpace('Home', { access: 'secret' }), /open or private/);
});

test('spaces: a non-member does not see a private space in the space or table lists', async () => {
  const { call, t } = build();
  const spaces = await call('GET', '/api/spaces', { token: t.olive });
  assert.equal(spaces.status, 200);
  assert.ok(!spaces.json.some((s) => s.name === 'Sales'), 'the private space is not listed');
  const tables = await call('GET', '/api/tables', { token: t.olive });
  assert.ok(!tables.json.some((d) => d.qualified === 'Sales/Deal'));
  assert.equal((await call('GET', '/api/spaces/Sales', { token: t.olive })).status, 404);
  const member = await call('GET', '/api/spaces', { token: t.sam });
  assert.ok(member.json.some((s) => s.name === 'Sales'), 'a member sees it');
  const arc = await call('GET', '/api/spaces', { token: t.arc });
  assert.ok(arc.json.some((s) => s.name === 'Sales'), 'an architect sees every private space');
});

test('rows: a non-member gets 404 on a private table, its query and its rows', async () => {
  const { call, t, secret } = build();
  assert.equal((await call('GET', `/api/tables/${D}`, { token: t.olive })).status, 404);
  assert.equal((await call('POST', `/api/tables/${D}/query`, { token: t.olive, body: {} })).status, 404);
  assert.equal((await call('GET', `/api/entities/${secret.id}`, { token: t.olive })).status, 404);
  assert.equal((await call('PATCH', `/api/entities/${secret.id}`, { token: t.olive, body: { Amount: 1 } })).status, 404);
  const ok = await call('POST', `/api/tables/${D}/query`, { token: t.sam, body: {} });
  assert.equal(ok.status, 200);
  assert.ok(leaks(ok.json));
});

test('search: a non-member finds nothing from a private space', async () => {
  const { call, t } = build();
  const hits = await call('GET', `/api/search?q=${encodeURIComponent('Acme')}`, { token: t.olive });
  assert.equal(hits.status, 200);
  assert.ok(!leaks(hits.json), 'search leaks the private row');
  const scoped = await call('GET', `/api/search?q=Acme&tables=${encodeURIComponent('Sales/Deal')}`, { token: t.olive });
  assert.ok(!leaks(scoped.json));
  const member = await call('GET', '/api/search?q=Acme', { token: t.sam });
  assert.ok(leaks(member.json), 'a member finds it');
});

test('search: ?all=1 is ignored, so the palette cannot widen past this workspace (Issue #1308)', async () => {
  const { call, t } = build();
  const all = await call('GET', '/api/search?q=Acme&all=1', { token: t.olive });
  assert.equal(all.status, 200);
  assert.ok(!leaks(all.json), 'the private row stays hidden on the palette path');
  const plain = await call('GET', '/api/search?q=Acme', { token: t.olive });
  assert.deepEqual(all.json, plain.json, 'all=1 answers exactly what this workspace answers');
  const member = await call('GET', '/api/search?q=Acme&all=1', { token: t.sam });
  assert.ok(leaks(member.json), 'a member still finds it');
  assert.equal(member.json.some((h) => h.workspace), false, 'no hit carries a workspace tag');
});

test('relations: a relation into a private space shows a locked chip to a non-member', async () => {
  const { call, t, plain, secret } = build();
  const res = await call('GET', `/api/entities/${plain.id}`, { token: t.olive });
  assert.equal(res.status, 200);
  assert.ok(!leaks(res.json), 'the related row leaks its name');
  const chip = res.json.fields.Deal[0];
  assert.equal(chip.locked, true);
  assert.equal(chip.id, secret.id);
  assert.equal(chip.publicId, null);
  const member = await call('GET', `/api/entities/${plain.id}`, { token: t.sam });
  assert.equal(member.json.fields.Deal[0].name, SECRET);
  assert.ok(!member.json.fields.Deal[0].locked);
});

test('lookups, rollups and formulas: a non-member gets no value from a private row', async () => {
  const { call, t, plain } = build();
  const olive = (await call('GET', `/api/entities/${plain.id}`, { token: t.olive })).json;
  assert.deepEqual(olive.raw['Deal Amount'], [], 'lookup reaches the private row');
  assert.equal(olive.raw['Deal Total'], 0, 'rollup reaches the private row');
  assert.ok(!leaks(olive.fields['Deal Names']), 'formula reaches the private row');
  const sam = (await call('GET', `/api/entities/${plain.id}`, { token: t.sam })).json;
  assert.deepEqual(sam.raw['Deal Amount'], [900]);
  assert.equal(sam.raw['Deal Total'], 900);
  const where = await call('POST', `/api/tables/${T}/query`, { token: t.olive, body: { where: [['Deal.Name', 'contains', 'Acme']] } });
  assert.equal(where.json.total, 0, 'a where clause probes the private row');
  const sorted = await call('POST', `/api/tables/${T}/query`, { token: t.olive, body: { sort: ['Deal Total'] } });
  assert.ok(!leaks(sorted.json));
});

test('views: a non-member sees a view without its private blocks', async () => {
  const { call, t, view } = build();
  const res = await call('GET', `/api/views/${view.id}`, { token: t.olive });
  assert.equal(res.status, 200);
  assert.ok(!leaks(res.json));
  assert.ok(!JSON.stringify(res.json).includes('Sales/Deal'));
  const list = await call('GET', '/api/views', { token: t.olive });
  assert.ok(!JSON.stringify(list.json).includes('Sales/Deal'));
});

test('schema and ontology: a non-member reads no private table or field', async () => {
  const { call, t } = build();
  for (const path of ['/api/schema', '/api/ontology', '/api/ontology?concept=Ops%2FTask']) {
    const res = await call('GET', path, { token: t.olive });
    assert.equal(res.status, 200, path);
    assert.ok(!JSON.stringify(res.json).includes('Sales/Deal'), `${path} names the private table`);
    assert.ok(!JSON.stringify(res.json).includes('"Amount"'), `${path} names a private field`);
  }
  const schema = await call('GET', '/api/schema', { token: t.olive });
  assert.ok(!schema.json.some((s) => s.space === 'Sales'));
  const arc = await call('GET', '/api/schema', { token: t.arc });
  assert.ok(arc.json.some((s) => s.space === 'Sales'));
});

test('registry: the System rows that mirror a private space stay hidden from a non-member', async () => {
  const { call, t } = build();
  for (const table of ['Spaces', 'Tables', 'Fields']) {
    const res = await call('POST', `/api/tables/${table}/query`, { token: t.olive, body: {} });
    assert.equal(res.status, 200, table);
    assert.ok(!res.json.items.some((r) => ['Sales', 'Deal', 'Amount'].includes(r.name) && (table !== 'Fields' || r.fields?.Table?.name === 'Deal')), `${table} mirrors the private space`);
  }
});

test('MCP: query, search, get, CSV and ontology answer nothing from a private space to a non-member (Issue #1723)', async () => {
  const { call, t, secret } = build();
  const rpc = async (token, name, args) => (await call('POST', '/api/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result;
  const text = (res) => res.content[0].text;
  const answered = (res, label) => {
    assert.notEqual(res.isError, true, `${label} was refused: ${text(res)}`);
    return res;
  };
  for (const [name, args, refusal] of [
    ['weave_query', { db: 'Sales/Deal' }, /^Error: Table 'Sales\/Deal' not found(?:; tables: (?:(?!Deal)[^;])*)?$/],
    ['weave_search', { query: 'Acme' }, null],
    ['weave_get_entity', { entity: secret.id }, /^Error: Entity '[^']+' not found$/],
    ['weave_export_csv', { db: 'Ops/Task' }, null],
  ]) {
    const label = `${name} ${JSON.stringify(args)}`;
    assert.ok(leaks(answered(await rpc(t.sam, name, args), label)), `${label} misses the private row for a member, so it cannot guard it`);
    const olive = await rpc(t.olive, name, args);
    if (refusal) assert.match(text(olive), refusal, `${label} answers a non-member with something other than not found`);
    else answered(olive, label);
    assert.ok(!leaks(olive), `${label} leaks the private row`);
  }
  const outlinesPrivate = (res) => /^Sales\b|^\s+Deal:/m.test(text(answered(res, 'weave_ontology')));
  assert.ok(outlinesPrivate(await rpc(t.sam, 'weave_ontology', {})), 'a member reads the private table in the outline');
  assert.ok(!outlinesPrivate(await rpc(t.olive, 'weave_ontology', {})), 'the outline names the private space or its table');
});

test('export: CSV and markdown exports carry nothing from a private space', async () => {
  const { call, t, secret, plain } = build();
  const csvPrivate = await call('GET', `/api/tables/${D}/export.csv`, { token: t.olive });
  assert.equal(csvPrivate.status, 404);
  const md = await call('GET', `/e/${secret.id}/entity.md`, { token: t.olive });
  assert.equal(md.status, 404);
  const doc = await call('GET', `/e/${secret.id}/doc.md`, { token: t.olive });
  assert.equal(doc.status, 404);
  const openMd = await call('GET', `/e/${plain.id}/entity.md`, { token: t.olive });
  assert.equal(openMd.status, 200);
  assert.ok(!leaks(openMd.json));
  const full = await call('GET', '/api/export', { token: t.olive });
  assert.ok(full.status === 403 || !leaks(full.json), 'the JSON export carries the private space');
});

test('export: the CSV of an open table shows a locked cell for a private relation', () => {
  const { w, task } = build();
  const olive = w.listAccounts().find((a) => a.name === 'olive');
  const csv = w.asAccount(olive, () => w.exportCSV(task.id));
  assert.ok(!csv.includes(SECRET));
});

test('share grants: a workspace link never reaches a private space', async () => {
  const { call, share, secret } = build();
  const spaces = await call('GET', `/s/${share.token}/api/spaces`);
  assert.equal(spaces.status, 200);
  assert.ok(!spaces.json.some((s) => s.name === 'Sales'));
  const row = await call('GET', `/s/${share.token}/api/entities/${secret.id}`);
  assert.equal(row.status, 404);
  const query = await call('POST', `/s/${share.token}/api/tables/${D}/query`, { body: {} });
  assert.equal(query.status, 404);
});

test('share grants: a link minted by a member stops at the space when the member leaves it', async () => {
  const { w, call, t } = build();
  const sam = w.listAccounts().find((a) => a.name === 'sam');
  const g = w.asAccount(sam, () => w.mintShare({ scope: { kind: 'table', id: 'Sales/Deal' }, mode: 'read' }));
  assert.equal((await call('POST', `/s/${g.token}/api/tables/${D}/query`, { body: {} })).status, 200);
  w.removeSpaceMember('Sales', 'sam');
  assert.equal((await call('POST', `/s/${g.token}/api/tables/${D}/query`, { body: {} })).status, 404);
  assert.ok(t.sam);
});

test('audit: a non-member reads no audit entry about a private space', async () => {
  const { call, t } = build();
  const olive = await call('GET', '/api/audit?limit=500', { token: t.olive });
  assert.equal(olive.status, 200);
  assert.ok(!olive.json.some((r) => (r.detail?.spaces ?? []).length && JSON.stringify(r).includes('Sales')), 'the audit log names the private space');
  assert.ok(!olive.json.some((r) => r.detail?.name === 'Deal' || r.detail?.name === 'Sales'));
  const arc = await call('GET', '/api/audit?limit=500', { token: t.arc });
  assert.ok(arc.json.some((r) => r.action === 'space-created' && r.detail?.name === 'Sales'));
});

test('space role: a workspace Observer who is a space Editor writes in that space only', async () => {
  const { w, call, t, plain } = build();
  w.setSpaceMember('Sales', 'obs', { role: 'editor' });
  const made = await call('POST', `/api/tables/${D}/entities`, { token: t.obs, body: { Name: 'New deal' } });
  assert.equal(made.status, 201);
  const elsewhere = await call('PATCH', `/api/entities/${plain.id}`, { token: t.obs, body: { Name: 'x' } });
  assert.equal(elsewhere.status, 403);
});

test('space role: a space Observer role takes write away from a workspace Editor in that space', async () => {
  const { w, call, t, secret } = build();
  w.setSpaceMember('Sales', 'sam', { role: 'observer' });
  assert.equal((await call('GET', `/api/entities/${secret.id}`, { token: t.sam })).status, 200);
  assert.equal((await call('PATCH', `/api/entities/${secret.id}`, { token: t.sam, body: { Amount: 1 } })).status, 403);
});

test('space role: a space Editor takes a paid seat', () => {
  const { w } = build();
  w.setSpaceMember('Sales', 'obs', { role: 'editor' });
  const obs = w.listAccounts().find((a) => a.name === 'obs');
  assert.equal(obs.seatRole, 'editor');
  assert.equal(w.listAccounts().find((a) => a.name === 'olive').seatRole, 'editor');
});

test('members: workspace Architects and space Architects manage a private space, nobody else', async () => {
  const { w, call, t } = build();
  assert.equal((await call('PUT', '/api/spaces/Sales/members/olive', { token: t.sam, body: {} })).status, 403);
  w.setSpaceMember('Sales', 'sam', { role: 'architect' });
  assert.equal((await call('PUT', '/api/spaces/Sales/members/olive', { token: t.sam, body: { role: 'observer' } })).status, 200);
  const list = await call('GET', '/api/spaces/Sales/members', { token: t.sam });
  assert.deepEqual(list.json.map((m) => [m.name, m.role]).sort(), [['olive', 'observer'], ['sam', 'architect']]);
  assert.equal((await call('DELETE', '/api/spaces/Sales/members/olive', { token: t.arc })).status, 200);
  assert.equal((await call('PATCH', '/api/spaces/Sales', { token: t.olive, body: { access: 'open' } })).status, 404);
  assert.equal((await call('PATCH', '/api/spaces/Sales', { token: t.arc, body: { access: 'open' } })).status, 200);
  assert.equal(w.getSpace('Sales').access ?? 'open', 'open');
});

test('agent tokens: a token scoped to one space reads that space only', async () => {
  const { w, call } = build();
  const scoped = w.createAccount({ name: 'bot', role: 'editor', space: 'Ops' }).token;
  const spaces = await call('GET', '/api/spaces', { token: scoped });
  assert.deepEqual(spaces.json.filter((s) => !s.system).map((s) => s.name), ['Ops']);
  assert.equal((await call('POST', `/api/tables/${D}/query`, { token: scoped, body: {} })).status, 404);
});

test('agent tokens: a token never exceeds the access of the account that issued it', async () => {
  const { w, call } = build();
  const sam = w.listAccounts().find((a) => a.name === 'sam');
  const minted = w.asAccount(sam, () => w.createAccount({ name: 'sam-bot', role: 'architect', space: 'Sales' }));
  assert.equal(minted.account.role, 'editor', 'the role is capped at the issuer’s');
  assert.equal(minted.account.issuedBy, sam.id);
  assert.equal((await call('POST', `/api/tables/${D}/query`, { token: minted.token, body: {} })).status, 200);
  w.removeSpaceMember('Sales', 'sam');
  assert.equal((await call('POST', `/api/tables/${D}/query`, { token: minted.token, body: {} })).status, 404, 'the token outlives its issuer’s access');
});

test('agent tokens: every write a scoped token makes lands in the audit log', async () => {
  const { w, call } = build();
  const scoped = w.createAccount({ name: 'bot', role: 'editor', space: 'Ops' }).token;
  const made = await call('POST', `/api/tables/${T}/entities`, { token: scoped, body: { Name: 'bot row' } });
  assert.equal(made.status, 201);
  const audit = w.listAudit({ limit: 20 });
  assert.ok(audit.some((r) => r.action === 'token-write' && r.actor === 'bot'), 'the scoped write is audited');
});

test('a field roll back needs the design rights of the space it changes (Issue #2089)', () => {
  const w = new Weave();
  for (const name of ['Ops', 'Fin']) {
    w.createSpace({ name });
    w.createTable({ space: name, name: `${name} table` });
    w.addField(`${name}/${name} table`, { name: 'P', type: 'select', config: { options: ['A'] } });
    w.updateField(`${name}/${name} table`, 'P', { config: { options: ['A', 'B'] } });
  }
  const mia = w.createAccount({ name: 'mia', role: 'observer' }).account;
  w.setSpaceMember('Ops', 'mia', { role: 'architect' });
  const entry = (table) => w.activityFeed({ kinds: ['field-config-updated'] }).items.find((a) => a.detail.table === table).id;
  const caller = { tier: 'architect', workspaceTier: 'observer', role: 'observer' };
  const rollBack = (table) => w.asAccount(mia, () => dispatchTool(w, 'weave_rollback_field', { activity: entry(table) }, { caller }));
  assert.throws(() => rollBack('Fin/Fin table'), (err) => err.code === 'forbidden' && /architect of that space/.test(err.message));
  assert.equal(w.getField('Fin/Fin table', 'P').config.options.length, 2);
  rollBack('Ops/Ops table');
  assert.equal(w.getField('Ops/Ops table', 'P').config.options.length, 1);
});

function registry() {
  const { w, call, t } = build();
  const sys = (name) => w.getTable(`System/${name}`);
  w.updateSpace('Sales', { description: 'Sales plans' });
  const ledger = w.createTable({ space: 'Sales', name: 'Ledger', description: 'Money in progress' });
  const balance = w.addField(ledger.id, { name: 'Balance', type: 'number' });
  w.addField(sys('Tables').id, { name: 'Weight', type: 'number', config: { display: 'bar' } });
  const rowOf = (name, sysId) => w.listEntities(sys(name).id).find((e) => e.sysId === sysId);
  w.updateEntity(rowOf('Tables', ledger.id).id, { Weight: 991717171717 });
  w.updateEntity(rowOf('Tables', T).id, { Weight: 5 });
  const mirrors = [['Spaces', w.getSpace('Sales').id], ['Tables', ledger.id], ['Fields', balance.id]].map(([name, sysId]) => ({ name, row: rowOf(name, sysId) }));
  t.bot = w.createAccount({ name: 'bot', role: 'editor', space: 'Ops' }).token;
  const rpc = async (token, name, args) => (await call('POST', '/api/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result;
  return { w, call, t, sys, mirrors, rpc, without: ['obs', 'olive', 'bot'], within: ['sam', 'arc'] };
}
const total = async (call, token, id) => (await call('POST', `/api/tables/${id}/query`, { token, body: {} })).json.total;

test('registry statistics: every column, group and filter counts the rows the viewer can list', async () => {
  const { w, call, t, sys, without, within } = registry();
  for (const name of ['Spaces', 'Tables', 'Fields', 'Views', 'Workflows', 'Forms', 'Runs']) {
    const table = sys(name);
    const stats = (token, query = '') => call('GET', `/api/tables/${table.id}/stats${query}`, { token });
    for (const who of without) {
      const seen = await total(call, t[who], table.id);
      assert.equal((await stats(t[who])).json.rows, seen, `${name} for ${who}`);
      for (const f of Object.values(table.fields)) {
        const res = await stats(t[who], `?by=${encodeURIComponent(f.name)}`);
        assert.equal(res.status, 200, `${name} by ${f.name}`);
        assert.ok(!(res.json.groups ?? []).some((g) => /Sales|Ledger|Balance|Money in progress/.test(JSON.stringify(g))), `${name} by ${f.name} for ${who}`);
        assert.ok(!JSON.stringify(res.json).includes('991717171717'), `${name} by ${f.name} for ${who}`);
      }
    }
    for (const who of within) assert.equal((await stats(t[who])).json.rows, w.listEntities(table.id).length, `${name} for ${who}`);
  }
  const where = encodeURIComponent(JSON.stringify([['Weight', '=', 991717171717]]));
  const kept = async (who) => (await call('GET', `/api/tables/${sys('Tables').id}/stats?where=${where}`, { token: t[who] })).json.rows;
  for (const who of without) assert.equal(await kept(who), 0, who);
  for (const who of within) assert.equal(await kept(who), 1, who);
});

test('registry statistics: MCP answers from the same rows as REST', async () => {
  const { t, rpc, without, within } = registry();
  const names = async (who, table) => JSON.parse((await rpc(t[who], 'weave_stats', { table, by: 'Name' })).content[0].text.replace(/^<weave_data[^>]*>|<\/weave_data>$/g, '')).groups.map((g) => g.value);
  for (const [table, value] of [['System/Spaces', 'Sales'], ['System/Tables', 'Ledger'], ['System/Fields', 'Balance']]) {
    for (const who of without) assert.ok(!(await names(who, table)).includes(value), `${table} for ${who}`);
    for (const who of within) assert.ok((await names(who, table)).includes(value), `${table} for ${who}`);
  }
});

test('registry export: the CSV holds the rows the viewer can list', async () => {
  const { w, call, t, sys, without, within } = registry();
  for (const name of ['Spaces', 'Tables', 'Fields']) {
    const table = sys(name);
    const lines = (who) => { const a = w.listAccounts().find((x) => x.name === who); return w.asAccount(a, () => w.exportCSV(table.id)).trim().split('\n').slice(1).map((l) => l.split(',')[1]); };
    for (const who of without) {
      assert.equal((await call('GET', `/api/tables/${table.id}/export.csv`, { token: t[who] })).status, 200, `${name} for ${who}`);
      assert.ok(!lines(who).some((n) => ['Sales', 'Ledger', 'Balance'].includes(n)), `${name} for ${who}`);
      assert.equal(lines(who).length, await total(call, t[who], table.id));
    }
    for (const who of within) assert.equal(lines(who).length, w.listEntities(table.id).length, `${name} for ${who}`);
  }
});

test('registry counts and scales: schema, ontology, search and bars measure the rows the viewer can list', async () => {
  const { w, call, t, sys, rpc, without, within } = registry();
  for (const who of [...without, ...within]) {
    const schema = (await call('GET', '/api/schema', { token: t[who] })).json.flatMap((s) => s.tables);
    const found = (await call('GET', '/api/search?q=System', { token: t[who] })).json;
    for (const name of ['Spaces', 'Tables', 'Fields']) {
      const seen = await total(call, t[who], sys(name).id);
      assert.equal(schema.find((d) => d.id === sys(name).id).entityCount, seen, `${name} in the schema for ${who}`);
      assert.equal(found.find((h) => h.id === sys(name).id).entityCount, seen, `${name} in search for ${who}`);
      const page = (await rpc(t[who], 'weave_ontology', { concept: `System/${name}` })).content[0].text;
      assert.match(page, new RegExp(`System/${name}: ${seen} record`), `${name} in the ontology for ${who}`);
    }
    const rows = (await call('POST', `/api/tables/${sys('Tables').id}/query`, { token: t[who], body: {} })).json.items;
    assert.equal(rows[0].scales.Weight, without.includes(who) ? 5 : 991717171717, `the bar scale for ${who}`);
  }
  assert.equal(w.describeSchema().flatMap((s) => s.tables).find((d) => d.id === sys('Tables').id).entityCount, w.listEntities(sys('Tables').id).length);
});

test('registry records: a number or name finds the record only for a viewer who can list it', async () => {
  const { w, call, t, mirrors, without, within } = registry();
  for (const { name, row } of mirrors) {
    const ref = encodeURIComponent(`${name}#${row.publicId}`);
    for (const suffix of ['', '/view']) {
      for (const who of without) assert.equal((await call('GET', `/api/entities/${ref}${suffix}`, { token: t[who] })).status, 404, `${name}${suffix} for ${who}`);
      for (const who of within) assert.equal((await call('GET', `/api/entities/${ref}${suffix}`, { token: t[who] })).status, 200, `${name}${suffix} for ${who}`);
    }
    const obs = w.listAccounts().find((a) => a.name === 'obs');
    assert.equal(w.asAccount(obs, () => w.findEntity(`System/${name}`, w.entityName(row)))?.id === row.id, false, name);
    assert.equal(w.findEntity(`System/${name}`, `#${row.publicId}`).id, row.id);
  }
});

test('registry automations: the list holds the automations of the tables the viewer can list', async () => {
  const { w, call, t, without, within } = registry();
  for (const table of ['Sales/Ledger', 'Ops/Task']) w.createAutomation(table, { name: `Greet ${table}`, trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'Hello' }] });
  const names = async (who) => (await call('GET', '/api/automations', { token: t[who] })).json.map((a) => a.name).sort();
  for (const who of without) assert.deepEqual(await names(who), ['Greet Ops/Task'], who);
  for (const who of within) assert.deepEqual(await names(who), ['Greet Ops/Task', 'Greet Sales/Ledger'], who);
});

const HELLO = { trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'Hello' }] };
const HISTORY_NAMES = ['Ledger greeting', 'Ledger draft', 'Ledger final', 'Ledger retired', 'Ledger hook'];

function history() {
  const base = registry();
  const { w } = base;
  w.createAutomation('Sales/Ledger', { name: 'Ledger greeting', ...HELLO });
  w.updateAutomation(w.createAutomation('Sales/Ledger', { name: 'Ledger draft', ...HELLO }).id, { name: 'Ledger final' });
  w.deleteAutomation(w.createAutomation('Sales/Ledger', { name: 'Ledger retired', ...HELLO }).id);
  const hook = w.createAutomation('Sales/Ledger', { name: 'Ledger hook', trigger: { type: 'webhook-inbound', record: 'id' }, actions: HELLO.actions });
  w.revealHookSecret(hook.id);
  w.createAutomation('Ops/Task', { name: 'Task greeting', ...HELLO });
  w.deleteAutomation(w.createAutomation('Ops/Task', { name: 'Task retired', ...HELLO }).id);
  return base;
}

function untagged(w) {
  for (const r of w.store.listAudit({ limit: -1, actions: AUTOMATION_ENTRIES })) {
    const { spaces, ...detail } = r.detail;
    w.store.setAuditDetail(r.seq, detail);
  }
}
const AUTOMATION_ENTRIES = ['automation-created', 'automation-updated', 'automation-deleted', 'hook-secret-revealed'];
const namesIn = (value, names = HISTORY_NAMES) => names.filter((n) => JSON.stringify(value).includes(n));
const audited = async (call, token) => {
  const rows = (await call('GET', '/api/audit?limit=500', { token })).json;
  return rows.filter((r) => AUTOMATION_ENTRIES.includes(r.action));
};
const feed = async (call, token) => (await call('GET', '/api/activity?limit=500', { token })).json.items;
const reads = async ({ w, call, t, sys, rpc }, who) => {
  const home = w.listEntities(sys('Workspaces').id)[0];
  const items = await feed(call, t[who]);
  const linked = items.find((i) => i.entityId === home.id && i.detail.field === 'Workflows');
  return {
    feed: items,
    page: (await call('GET', `/api/activity?entity=${home.id}&limit=500`, { token: t[who] })).json,
    entry: (await call('GET', `/api/activity/${linked.id}`, { token: t[who] })).json,
    record: (await call('GET', `/api/entities/${home.id}`, { token: t[who] })).json.activity,
    mcp: await rpc(t[who], 'weave_activity', { limit: 500 }),
  };
};

test('automation history: the activity feed and the Workspaces record name the automations the viewer can list', async () => {
  const base = history();
  for (const who of base.without) {
    for (const [surface, value] of Object.entries(await reads(base, who))) {
      assert.deepEqual(namesIn(value), [], `${surface} for ${who}`);
      if (surface !== 'entry') assert.deepEqual(namesIn(value, ['Task greeting', 'Task retired']), ['Task greeting', 'Task retired'], `${surface} for ${who}`);
    }
  }
  for (const who of base.within) {
    const { feed: items, record } = await reads(base, who);
    for (const value of [items, record]) assert.deepEqual(namesIn(value, ['Ledger greeting', 'Ledger draft', 'Ledger retired', 'Ledger hook']), ['Ledger greeting', 'Ledger draft', 'Ledger retired', 'Ledger hook'], who);
  }
});

for (const [age, prepare] of [['new entries', () => {}], ['entries without a space', untagged]]) {
  test(`automation history: the audit log names the automations the viewer can list, ${age}`, async () => {
    const { w, call, t, rpc, without, within } = history();
    prepare(w);
    for (const who of without) {
      const rows = await audited(call, t[who]);
      assert.deepEqual(namesIn(rows, [...HISTORY_NAMES, 'Ledger']), [], who);
      assert.deepEqual(rows.map((r) => [r.action, r.detail.table, r.detail.name]), [
        ['automation-deleted', 'Task', 'Task retired'], ['automation-created', 'Task', 'Task retired'], ['automation-created', 'Task', 'Task greeting'],
      ], who);
      assert.deepEqual(namesIn(await rpc(t[who], 'weave_audit', { limit: 500 })), [], who);
    }
    for (const who of within) {
      const rows = await audited(call, t[who]);
      assert.deepEqual(namesIn(rows), HISTORY_NAMES, who);
      assert.equal(rows.length, 10, who);
    }
  });
}

test('automation history: a table name used again in an open space keeps the older entries with the first table', async () => {
  const { w, call, t, without, within } = history();
  untagged(w);
  w.updateTable('Sales/Ledger', { name: 'Books' });
  w.createTable({ space: 'Ops', name: 'Ledger' });
  for (const who of without) {
    assert.deepEqual(namesIn(await audited(call, t[who])), [], who);
    assert.deepEqual(namesIn(await feed(call, t[who])), [], who);
  }
  for (const who of within) assert.deepEqual(namesIn(await audited(call, t[who])), HISTORY_NAMES, who);
});

test('automation history: an entry that no longer ties to a space keeps its name for an architect only', async () => {
  const base = history();
  const { w, call, t } = base;
  untagged(w);
  w.deleteSpace('Sales', { hard: true });
  for (const who of ['obs', 'olive', 'bot', 'sam']) {
    const rows = await audited(call, t[who]);
    assert.deepEqual(namesIn(rows, [...HISTORY_NAMES, 'Ledger']), [], who);
    assert.ok(rows.some((r) => r.action === 'automation-deleted' && r.detail.name === 'Private' && r.detail.table === 'Private'), who);
    assert.ok(rows.some((r) => r.detail.name === 'Task greeting'), who);
    const linked = (await feed(call, t[who])).filter((i) => i.db === 'System/Workspaces' && i.detail.field === 'Workflows');
    assert.deepEqual(namesIn(linked), [], who);
    assert.deepEqual(namesIn(linked, ['Task greeting', 'Task retired']), ['Task greeting', 'Task retired'], who);
  }
  assert.deepEqual(namesIn(await audited(call, t.arc)), HISTORY_NAMES);
  assert.deepEqual(namesIn(await feed(call, t.arc), ['Ledger greeting', 'Ledger retired']), ['Ledger greeting', 'Ledger retired']);
  assert.deepEqual(namesIn(w.listAudit({ limit: 500 })), HISTORY_NAMES);
});

test('automation history: a workspace of open spaces shows every name to everyone', async () => {
  const { w, call, t } = history();
  untagged(w);
  w.updateSpace('Sales', { access: 'open' });
  for (const who of ['obs', 'olive', 'sam', 'arc']) {
    assert.deepEqual(namesIn(await audited(call, t[who])), HISTORY_NAMES, who);
    assert.deepEqual(namesIn(await feed(call, t[who]), ['Ledger greeting', 'Ledger draft', 'Ledger retired', 'Ledger hook']), ['Ledger greeting', 'Ledger draft', 'Ledger retired', 'Ledger hook'], who);
  }
});

test('automation history: a shared registry names an automation only for a viewer of its own workspace', () => {
  const root = new Weave();
  root.updateWorkspace({ name: 'root' });
  const { w } = history();
  w.joinRegistry(root);
  w.createAutomation('Sales/Ledger', { name: 'Ledger joined', ...HELLO });
  const viewer = root.createAccount({ name: 'rita', role: 'observer' }).account;
  const linked = () => root.activityFeed({ limit: -1 }).items.filter((i) => i.db === 'System/Workspaces' && i.detail.field === 'Workflows');
  assert.deepEqual(namesIn(linked(), ['Ledger joined']), ['Ledger joined']);
  assert.deepEqual(namesIn(root.asAccount(viewer, linked), ['Ledger joined', ...HISTORY_NAMES]), []);
});

test('a query says when the caller may not write to the table, even when it holds no records (Feature #435)', async () => {
  const { w, call, t } = build();
  const empty = w.createTable({ space: 'Ops', name: 'Visit' });
  const sam = w.listAccounts().find((a) => a.name === 'sam');
  w.setSpaceMember('Ops', sam.id, { role: 'observer' });
  const ask = async (token) => (await call('POST', `/api/tables/${empty.id}/query`, { token, body: { countAll: true } })).json;
  assert.deepEqual(await ask(t.olive), { total: 0, items: [], all: 0 }, 'an editor');
  assert.deepEqual(await ask(t.obs), { total: 0, items: [], all: 0, readOnly: true }, 'an observer');
  assert.deepEqual(await ask(t.sam), { total: 0, items: [], all: 0, readOnly: true }, 'an editor who is an observer in this space');
});
