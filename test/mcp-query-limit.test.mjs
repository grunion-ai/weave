import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { Weave } from '../src/engine.js';
import { dispatchTool, QUERY_PAGE } from '../src/mcp.js';
import { withServer } from './lib/fixtures.mjs';

const ROWS = QUERY_PAGE + 37;

function stocked() {
  const w = new Weave();
  w.createSpace({ name: 'Sales' });
  w.createTable({ space: 'Sales', name: 'Company' });
  w.createTable({ space: 'Sales', name: 'Deal' });
  w.addRelation('Sales/Deal', { name: 'Company', targetDb: 'Sales/Company', cardinality: 'many-to-one' });
  w.createEntity('Sales/Company', { Name: 'Acme' });
  for (let i = 0; i < ROWS; i++) w.createEntity('Sales/Deal', { Name: `Deal ${i}`, Company: 'Acme' });
  return w;
}

function call(port, path, { method = 'POST', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

const post = (port, path, body) => call(port, path, { body });

test('weave_query with no limit answers one page and says how to get the next', () => {
  const w = stocked();
  const page = dispatchTool(w, 'weave_query', { db: 'Sales/Deal' });
  assert.equal(page.total, ROWS, 'total counts every matching row, not the page');
  assert.equal(page.items.length, QUERY_PAGE, 'no limit argument answers the default page');
  assert.equal(page.nextOffset, QUERY_PAGE, 'nextOffset points at the first row the page left out');

  const rest = dispatchTool(w, 'weave_query', { db: 'Sales/Deal', offset: page.nextOffset });
  assert.equal(rest.items.length, ROWS - QUERY_PAGE, 'the next page carries the remainder');
  assert.equal(rest.nextOffset, undefined, 'the last page names no next offset');
  assert.equal(rest.items[0].name, `Deal ${QUERY_PAGE}`, 'paging does not repeat or skip a row');
});

test('weave_query honours an explicit limit and refuses -1, naming the paged read (Issue #1558)', () => {
  const w = stocked();
  assert.equal(dispatchTool(w, 'weave_query', { db: 'Sales/Deal', limit: null }).items.length, QUERY_PAGE, 'an explicit null limit answers the default page');
  assert.equal(dispatchTool(w, 'weave_query', { db: 'Sales/Deal', limit: 5 }).items.length, 5, 'a page size is honoured');
  assert.throws(() => dispatchTool(w, 'weave_query', { db: 'Sales/Deal', limit: -1 }), /at most 2000 rows[^]*nextOffset/, 'a whole-table read on MCP pages instead');
});

test('weave_query sends relation summaries once, in chips, unless the caller asks for full', () => {
  const w = stocked();
  const chipped = dispatchTool(w, 'weave_query', { db: 'Sales/Deal', limit: 3, shape: 'full' });
  assert.ok(chipped.chips, 'a full answer carries the chips map');
  const value = chipped.items[0].fields.Company;
  const chip = Array.isArray(value) ? value[0] : value;
  assert.deepEqual(Object.keys(chip).sort(), ['id', 'name', 'publicId'], 'a chipped relation value is the reference alone');
  const lean = dispatchTool(w, 'weave_query', { db: 'Sales/Deal', limit: 3 });
  assert.equal(lean.chips, undefined, 'the lean default sends no summaries (Issue #1558)');
  assert.deepEqual(lean.items[0].fields.Company, value, 'and the same chip in the value');

  const full = dispatchTool(w, 'weave_query', { db: 'Sales/Deal', limit: 3, shape: 'full', relations: 'full' });
  assert.equal(full.chips, undefined, 'relations: full keeps the embedded summaries');
  assert.ok(JSON.stringify(full).length > JSON.stringify(chipped).length, 'full is the larger answer');
});

test('POST /api/tables/<t>/query with no limit answers one page, and -1 pages at the row cap (Issue #1995)', async () => {
  const w = stocked();
  const cap = 100;
  const was = process.env.WEAVE_MAX_ROWS;
  process.env.WEAVE_MAX_ROWS = String(cap);
  try {
    await withServer(w, async ({ port }) => {
      const page = await post(port, '/api/tables/Sales%2FDeal/query', {});
      assert.equal(page.status, 200);
      assert.equal(page.json.total, ROWS, 'total counts every matching row');
      assert.equal(page.json.items.length, QUERY_PAGE, 'an empty body answers the default page, not the whole table');
      assert.equal(page.json.nextOffset, QUERY_PAGE, 'nextOffset pages the caller forward');

      const whole = await post(port, '/api/tables/Sales%2FDeal/query', { limit: -1 });
      assert.equal(whole.status, 200);
      assert.equal(whole.json.items.length, cap, '-1 with no fields list answers one page of the row cap');
      assert.equal(whole.json.total, ROWS, 'and says how many rows match');
      assert.equal(whole.json.nextOffset, cap, 'and where the next page starts, never a silent cut');

      const names = [];
      for (let offset = 0; offset != null;) {
        const next = await post(port, '/api/tables/Sales%2FDeal/query', { limit: -1, offset });
        names.push(...next.json.items.map((r) => r.name));
        offset = next.json.nextOffset;
      }
      assert.equal(names.length, ROWS, 'a caller that pages to the end gets every row');
      assert.equal(new Set(names).size, ROWS, 'with no row repeated');

      const lean = await post(port, '/api/tables/Sales%2FDeal/query', { limit: -1, fields: ['Company'], relations: 'chip' });
      assert.equal(lean.json.items.length, ROWS, 'a whole read that names a fields list still reads every row');
      assert.equal(lean.json.nextOffset, undefined, 'and names no next offset');

      const sized = await post(port, '/api/tables/Sales%2FDeal/query', { limit: 10, offset: 5 });
      assert.equal(sized.json.items.length, 10, 'a page size is honoured');
      assert.equal(sized.json.nextOffset, 15, 'nextOffset follows the offset the caller asked for');

      const listed = await call(port, '/api/tables/Sales%2FDeal/entities', { method: 'GET' });
      assert.equal(listed.json.items.length, QUERY_PAGE, 'GET entities with no limit answers the default page too');
      assert.equal(listed.json.nextOffset, QUERY_PAGE, 'and says where the next page starts');
      const listedWhole = await call(port, '/api/tables/Sales%2FDeal/entities?limit=-1', { method: 'GET' });
      assert.equal(listedWhole.json.items.length, cap, 'GET entities with limit=-1 pages at the row cap');
      assert.equal(listedWhole.json.total, ROWS, 'and counts every row');
      assert.equal(listedWhole.json.nextOffset, cap, 'and names the next page');
    });
  } finally {
    if (was === undefined) delete process.env.WEAVE_MAX_ROWS;
    else process.env.WEAVE_MAX_ROWS = was;
  }
});

test('weaveListCore.readAll follows nextOffset until every row is read (Issue #1995)', async () => {
  await import('../public/list-core.js');
  const w = stocked();
  const was = process.env.WEAVE_MAX_ROWS;
  process.env.WEAVE_MAX_ROWS = '50';
  try {
    await withServer(w, async ({ port }) => {
      const sent = [];
      const api = async (method, path, body) => {
        sent.push(body);
        return (await call(port, `/api${path}`, { method, body })).json;
      };
      const read = await globalThis.weaveListCore.readAll(api, '/tables/Sales%2FDeal/query', { where: [['Company', 'not-empty']] });
      assert.equal(read.items.length, ROWS, 'every row comes back');
      assert.equal(read.total, ROWS, 'with the total');
      assert.equal(read.nextOffset, undefined, 'and no next offset left over');
      assert.equal(new Set(read.items.map((r) => r.id)).size, ROWS, 'no row twice');
      assert.deepEqual(sent[0], { where: [['Company', 'not-empty']], limit: -1 }, 'the first ask is the whole-table read');
      assert.equal(sent.length, Math.ceil(ROWS / 50), 'one request per page');
      assert.ok(sent.slice(1).every((b, i) => b.offset === (i + 1) * 50 && b.limit === -1), 'later asks carry the next offset');
    });
  } finally {
    if (was === undefined) delete process.env.WEAVE_MAX_ROWS;
    else process.env.WEAVE_MAX_ROWS = was;
  }
});
