import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Weave } from '../src/engine.js';
import { startServer } from '../src/server.js';

let base, server, weave;

async function rpc(msg, token) {
  const res = await fetch(`${base}/api/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(msg),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

test.before(async () => {
  weave = new Weave();
  ({ server } = await startServer(weave, { port: 0 }));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => server.close());

test('initialize reports the real version over HTTP', async () => {
  const { status, data } = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'test-agent' } } });
  assert.equal(status, 200);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(data.result.serverInfo.version, pkg.version, 'the transport injects the version the health route reports (Issue #19 class)');
  assert.equal(data.result.capabilities.tools !== undefined, true);
});

test('a notification is accepted with 202 and no body', async () => {
  const { status, data } = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(status, 202);
  assert.equal(data, null);
});

test('tools/list and tools/call round-trip through the engine', async () => {
  const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = list.data.result.tools.map((t) => t.name);
  assert.ok(names.includes('weave_call') && !names.includes('weave_undo'), 'the core profile rides HTTP too (Issue #595)');
  const undo = await rpc({ jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'weave_call', arguments: { name: 'weave_undo', args: { list: true } } } });
  assert.ok(!undo.data.result.isError, 'undo is one weave_call away');
  process.env.WEAVE_MCP_TOOLS = 'all';
  try {
    const all = await rpc({ jsonrpc: '2.0', id: 22, method: 'tools/list' });
    assert.ok(all.data.result.tools.some((t) => t.name === 'weave_undo'), 'WEAVE_MCP_TOOLS=all lists every tool over HTTP');
  } finally {
    delete process.env.WEAVE_MCP_TOOLS;
  }

  await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'weave_create_space', arguments: { name: 'S' } } });
  await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'weave_create_table', arguments: { space: 'S', name: 'T' } } });
  const made = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'weave_create_entity', arguments: { db: 'T', name: 'row' } } });
  assert.equal(made.status, 200);
  assert.match(made.data.result.content[0].text, /"row"/);

  const q = await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'weave_query', arguments: { db: 'T' } } });
  assert.match(q.data.result.content[0].text, /"total":1/);
});

test('a batch array returns an array, notifications elided', async () => {
  const { status, data } = await rpc([
    { jsonrpc: '2.0', id: 7, method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 8, method: 'tools/list' },
  ]);
  assert.equal(status, 200);
  assert.equal(data.length, 2);
  assert.deepEqual(data.map((r) => r.id), [7, 8]);
});

test('a tool error is an MCP error result, not a transport failure', async () => {
  const { status, data } = await rpc({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'weave_get_entity', arguments: { entity: 'nope' } } });
  assert.equal(status, 200);
  assert.equal(data.result.isError, true);
});

test('capped tokens cannot widen themselves through the MCP tunnel', async () => {
  const mint = async (role, admin) => (await (await fetch(`${base}/api/accounts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(admin ? { Authorization: `Bearer ${admin}` } : {}) },
    body: JSON.stringify({ name: `${role}-acct`, role }),
  })).json()).token;
  const admin = await mint('admin');
  const writer = await mint('writer', admin);
  const reader = await mint('reader', admin);

  const listed = async (id, token) => {
    const r = await rpc({ jsonrpc: '2.0', id, method: 'tools/list' }, token);
    assert.equal(r.status, 200);
    return r.data.result.tools.map((t) => t.name);
  };
  const forReader = await listed(10, reader);
  assert.equal(forReader.some((n) => /create|update|delete|add_field|add_relation|build|import/.test(n)), false, `reader lists no write tool (Issue #508): ${forReader}`);
  assert.ok(forReader.includes('weave_workspace'), 'a reader reads the workspace record over MCP, as over REST (Feature #363)');
  const forWriter = await listed(11, writer);
  assert.ok(forWriter.includes('weave_create_entity'), 'writer lists the row tools');
  assert.equal(forWriter.some((n) => /_space|table|field|relation|build/.test(n)), false, `writer lists no schema tool (Issue #508): ${forWriter}`);
  assert.ok(forWriter.includes('weave_import_csv'), 'a writer imports records over MCP, as over REST (Feature #363)');
  assert.ok((await listed(12, admin)).includes('weave_create_space'), 'admin lists every tool');
  const widen = await rpc({ jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'weave_accounts', arguments: { action: 'set', account: 'writer-acct', role: 'admin' } } }, writer);
  assert.equal(widen.data.result.isError, true, 'a writer cannot widen itself');
});

test('a tools/call body over MAX_BODY_BYTES answers a JSON-RPC error naming the byte limit and the tools for large content (Issue #1984)', async (t) => {
  const { MAX_BODY_BYTES } = await import('../src/routes.js');
  const { server: own } = await startServer(new Weave(), { port: 0 });
  t.after(() => { own.closeAllConnections(); own.close(); });
  const at = `http://127.0.0.1:${own.address().port}`;
  const msg = { jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'weave_create_entity', arguments: { db: 'Notes', name: 'big', doc: 'x'.repeat(MAX_BODY_BYTES + 1024) } } };
  for (const path of ['/api/mcp', '/mcp']) {
    const res = await fetch(`${at}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg) });
    assert.equal(res.status, 200, path);
    const data = await res.json();
    assert.equal(data.jsonrpc, '2.0');
    assert.equal(data.id, null);
    assert.equal(data.error.code, -32600);
    assert.equal(data.error.data.code, 'too-large');
    assert.equal(data.error.data.limit, MAX_BODY_BYTES);
    assert.ok(data.error.message.includes(String(MAX_BODY_BYTES)), data.error.message);
    assert.match(data.error.message, /weave_set_doc/);
    assert.match(data.error.message, /weave_attach_file/);
  }
  const plain = await fetch(`${at}/api/records`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg) });
  assert.equal(plain.status, 413, 'other routes keep the plain 413');
});
