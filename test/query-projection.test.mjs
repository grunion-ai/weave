import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { dispatchTool } from '../src/mcp.js';
import { withServer } from './lib/fixtures.mjs';

function boardTable(rows) {
  const w = new Weave();
  w.createSpace({ name: 'Sales' });
  const deals = w.createTable({ space: 'Sales', name: 'Deal' });
  w.addField(deals, { name: 'Stage', type: 'select', config: { options: ['Lead', 'Won'] } });
  w.addField(deals, { name: 'Amount', type: 'number' });
  for (let i = 0; i < rows; i++) w.createEntity(deals, { name: `Deal ${i}`, values: { Stage: i % 2 ? 'Won' : 'Lead', Amount: i } });
  return { w, deals };
}

test('shape board: a 2,000-row projected read replies under 250 bytes a row with no per-row dbId or url (Issue #1992)', async () => {
  const { w } = boardTable(2000);
  await withServer(w, async ({ base }) => {
    const res = await fetch(`${base}/api/tables/Deal/query`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: ['Name'], relations: 'chip', limit: -1, trashCount: true, countAll: true, shape: 'board' }),
    });
    assert.equal(res.status, 200);
    const text = await res.text();
    const body = JSON.parse(text);
    assert.equal(body.items.length, 2000);
    const perRow = Buffer.byteLength(text) / body.items.length;
    assert.ok(perRow < 250, `board read is ${perRow.toFixed(1)} B a row`);
    for (const item of body.items) {
      for (const k of ['db', 'dbId', 'url']) assert.equal(k in item, false, `${k} is not sent per row`);
      assert.match(item.revision, /^[a-f0-9]{64}$/, 'the revision a save checks is still there');
      assert.ok(item.updatedAt, 'the stamp a write claim pins on is still there');
    }
  });
});

test('shape board: keeps what the grid reads and drops only what it can rebuild (Issue #1992)', () => {
  const { w, deals } = boardTable(3);
  const opts = { fields: ['Name', 'Stage', 'Amount'], relations: 'chip', sort: ['Amount'] };
  const full = w.query(deals, opts).items[0];
  const board = w.query(deals, { ...opts, shape: 'board' }).items[0];
  for (const k of ['id', 'publicId', 'name', 'revision', 'updatedAt']) assert.equal(board[k], full[k], `${k} is kept`);
  assert.deepEqual(board.fields, full.fields, 'the drawn fields are untouched');
  for (const [name, value] of Object.entries(full.raw)) {
    assert.deepEqual(board.raw?.[name] ?? board.fields[name], value, `${name} raw is rebuilt from fields when it is left out`);
  }
  for (const k of ['db', 'dbId', 'url', 'createdAt', 'createdBy', 'modifiedBy', 'deletedAt']) assert.equal(k in board, false, `${k} is left out of a board row`);
});

test('shape board: a system column the grid draws is still sent (Issue #1992)', () => {
  const { w, deals } = boardTable(2);
  const full = w.query(deals, { fields: ['Name', 'Created At', 'Created By', 'Modified By'] }).items[0];
  const board = w.query(deals, { fields: ['Name', 'Created At', 'Created By', 'Modified By'], shape: 'board' }).items[0];
  for (const k of ['createdAt', 'createdBy', 'modifiedBy']) assert.equal(board[k], full[k], `${k} stays when its column is drawn`);
});

test('shape board: a trashed card keeps its tombstone (Issue #1992)', () => {
  const { w, deals } = boardTable(3);
  const victim = w.query(deals, { sort: ['Amount'] }).items[0];
  w.deleteEntity(victim.id);
  const items = w.query(deals, { fields: ['Name'], includeDeleted: true, shape: 'board' }).items;
  assert.ok(items.find((i) => i.id === victim.id).deletedAt, 'the trashed card says so');
  assert.equal('deletedAt' in items.find((i) => i.id !== victim.id), false, 'a live card spends no bytes on it');
});

test('shape board: MCP keeps its own shapes and the default query keeps url (Issue #1992)', () => {
  const { w, deals } = boardTable(2);
  assert.ok(w.query(deals, { fields: ['Name'] }).items[0].url, 'the default projected envelope still carries url');
  assert.throws(() => dispatchTool(w, 'weave_query', { db: 'Deal', shape: 'board' }), /shape must be 'lean', 'row' or 'full'/);
  assert.throws(() => w.query(deals, { shape: 'thin' }), /shape must be 'full', 'row' or 'board'/);
});
