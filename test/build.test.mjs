import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Weave } from '../src/engine.js';
import { TOOLS, handleMcpMessage } from '../src/mcp.js';
import { startServer } from '../src/server.js';
import { tempDir } from './lib/temp.mjs';
import { unwrapData, withServer } from './lib/fixtures.mjs';

const SPEC = () => ({
  spaces: [{
    name: 'Budget', icon: 'lucide:wallet',
    tables: [
      {
        name: 'Account', icon: 'lucide:credit-card',
        fields: [{ name: 'Kind', type: 'select', options: [{ name: 'Credit card' }, { name: 'Checking' }] }],
        rows: [{ Name: 'Amex Gold', Kind: 'Credit card' }, { Name: 'Chase', Kind: 'Checking' }],
      },
      {
        name: 'Category',
        fields: [{ name: 'Monthly', type: 'number', format: 'currency', currency: 'USD' }],
        rows: [{ Name: 'Groceries', Monthly: 600 }],
      },
      {
        name: 'Transaction',
        fields: [
          { name: 'Amount', type: 'number', format: 'currency', currency: 'USD' },
          { name: 'Date', type: 'date' },
          { name: 'Account', type: 'relation', to: 'Account', cardinality: 'many-to-one' },
          { name: 'Category', type: 'relation', to: 'Category' },
          { name: 'Account kind', type: 'lookup', relationField: 'Account', targetField: 'Kind' },
          { name: 'Doubled', type: 'formula', expression: 'Amount * 2' },
        ],
        rows: [
          { Name: 'Whole Foods', Amount: 142.18, Date: '2026-08-03', Account: 'Amex Gold', Category: 'Groceries' },
          { Name: 'Rent', Amount: 2400, Date: '2026-08-01', Account: 'Chase' },
        ],
      },
    ],
  }],
});

const userSpaces = (w) => w.listSpaces().filter((s) => !s.system).map((s) => s.name);

test('a three-table build makes the spaces, tables, fields, relations and rows, linked by name', () => {
  const w = new Weave();
  const r = w.build(SPEC());
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.created, { spaces: 1, tables: 3, fields: 6, relations: 2, rows: 5 });
  assert.deepEqual(r.errors, []);
  assert.equal(w.getWorkspace().name, 'personal-workspace', 'a build leaves the workspace name alone');
  assert.equal(w.findSpace('Budget').icon, 'lucide:wallet');
  assert.equal(w.findTable('Budget/Account').icon, 'lucide:credit-card');

  const tx = w.query('Transaction', { where: [['Name', '=', 'Whole Foods']] }).items[0];
  const wf = w.readEntity(tx.id);
  assert.equal(wf.raw.Amount, 142.18);
  assert.equal(wf.raw.Date, '2026-08-03');
  assert.equal(wf.fields.Account.name, 'Amex Gold');
  assert.equal(wf.fields.Category.name, 'Groceries');
  assert.match(String(wf.fields['Account kind']), /credit/i, 'the lookup reads through the relation');
  assert.equal(wf.raw.Doubled, 284.36);
  const amount = w.findField(w.findTable('Transaction'), 'Amount');
  assert.deepEqual([amount.config.format, amount.config.currency], ['currency', 'USD']);
  const amex = w.query('Account', { where: [['Name', '=', 'Amex Gold']] }).items[0];
  assert.equal(w.readEntity(amex.id).fields.Transaction.length, 1);
});

test('dryRun writes nothing and reports what it would make', () => {
  const w = new Weave();
  const before = JSON.stringify(w.state);
  const audits = w.listAudit({ limit: -1 }).length;
  const r = w.build(SPEC(), { dryRun: true });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.dryRun, true);
  assert.deepEqual(r.created, { spaces: 1, tables: 3, fields: 6, relations: 2, rows: 5 });
  assert.equal(JSON.stringify(w.state), before, 'state untouched');
  assert.deepEqual(userSpaces(w), []);
  assert.equal(w.listAudit({ limit: -1 }).length, audits, 'no audit rows from the trial');
});

test('every error comes back at once, each with its path, and nothing is written', () => {
  const w = new Weave();
  const spec = SPEC();
  const [account, , txn] = spec.spaces[0].tables;
  account.fields.push({ name: 'Score', type: 'nonsense' });
  txn.fields[2].to = 'Nowhere';
  txn.rows[1].Amount = 'lots';
  spec.spaces.push({ name: 'Other', tables: [{ fields: [] }] });
  const r = w.build(spec);
  assert.equal(r.ok, false);
  const paths = r.errors.map((e) => e.path);
  assert.ok(paths.includes('spaces[0].tables[0].fields[1]'), paths.join(', '));
  assert.ok(paths.includes('spaces[0].tables[2].fields[2]'), paths.join(', '));
  assert.ok(paths.includes('spaces[0].tables[2].rows[1]'), paths.join(', '));
  assert.ok(paths.includes('spaces[1].tables[0]'), paths.join(', '));
  for (const e of r.errors) assert.ok(e.error, `${e.path} carries the engine's message`);
  assert.match(r.errors.find((e) => e.path === 'spaces[0].tables[0].fields[1]').error, /nonsense/);
  assert.deepEqual(userSpaces(w), [], 'a spec with errors writes nothing');
});

test('config keys the type does not take are reported as ignored', () => {
  const w = new Weave();
  const r = w.build({ spaces: [{ name: 'S', tables: [{ name: 'T', fields: [
    { name: 'Amount', type: 'number', format: 'number', currency: 'USD', colour: 'red' },
    { name: 'When', type: 'date', options: ['a'] },
    { name: 'Link', type: 'relation', to: 'T', many: true },
  ] }] }] });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.ignored.map(({ path, keys }) => ({ path, keys })), [
    { path: 'spaces[0].tables[0].fields[0]', keys: ['colour'] },
    { path: 'spaces[0].tables[0].fields[1]', keys: ['options'] },
    { path: 'spaces[0].tables[0].fields[2]', keys: ['many'] },
  ]);
  assert.match(r.ignored[0].reason, /^type number takes .*\bcurrency\b/);
  assert.match(r.ignored[1].reason, /^type date takes .*\bgrain\b/);
  assert.match(r.ignored[2].reason, /^type relation takes to, cardinality, inverseName, required$/);
});

test('a workflow field sent with options lists them under ignored with a reason that names states (Issue #2151)', () => {
  const w = new Weave();
  const r = w.build({ spaces: [{ name: 'S', tables: [{ name: 'Task',
    fields: [{ name: 'Status', type: 'workflow', options: [{ name: 'Todo' }, { name: 'Done' }] }],
    records: [{ Name: 'One', Status: 'Todo' }] }] }] }, { dryRun: true });
  assert.deepEqual(r.ignored, [{ path: 'spaces[0].tables[0].fields[0]', keys: ['options'], reason: 'type workflow takes states: [{name, category, default}]' }]);
  const said = w.build({ spaces: [{ name: 'S', tables: [{ name: 'Task',
    fields: [{ name: 'Status', type: 'workflow', states: [{ name: 'Todo', default: true }, { name: 'Done', category: 'done' }] }],
    records: [{ Name: 'One', Status: 'Todo' }] }] }] });
  assert.equal(said.ok, true, JSON.stringify(said.errors));
  assert.deepEqual(said.ignored, []);
});

test('every ignored entry of a build carries a reason, at each level of the spec (Issue #2151)', () => {
  const w = new Weave();
  const r = w.build({ colour: 'red', spaces: [{ name: 'S', owner: 'me', tables: [{ name: 'T', color: 'blue',
    fields: [{ name: 'N', type: 'number', flavour: 'kg' }, { name: 'Up', type: 'relation', to: 'T', many: true }],
    automations: [{ name: 'R', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'x' }], colour: 'red' }] }] }] });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.ignored.map((i) => i.keys[0]).sort(), ['color', 'colour', 'colour', 'flavour', 'many', 'owner']);
  for (const i of r.ignored) assert.match(i.reason ?? '', /takes /, `${i.path} says what it takes`);
});

test('existing spaces, tables and same-typed fields are reused; rows always append', () => {
  const w = new Weave();
  w.build(SPEC());
  const again = w.build({ spaces: [{ name: 'Budget', tables: [{ name: 'Account',
    fields: [{ name: 'Kind', type: 'select', options: [{ name: 'Credit card' }] }],
    rows: [{ Name: 'Savings', Kind: 'Checking' }] }] }] });
  assert.equal(again.ok, true, JSON.stringify(again.errors));
  assert.deepEqual(again.created, { spaces: 0, tables: 0, fields: 0, relations: 0, rows: 1 });
  assert.deepEqual(again.existing, ['space Budget', 'table Budget/Account', 'field Budget/Account.Kind']);
  assert.equal(w.query('Account', {}).total, 3);
  const clash = w.build({ spaces: [{ name: 'Budget', tables: [{ name: 'Account', fields: [{ name: 'Kind', type: 'text' }] }] }] });
  assert.equal(clash.ok, false);
  assert.match(clash.errors[0].error, /already exists as select/);
});

test('a refused icon or colour is dropped and reported, never a cascade', () => {
  const w = new Weave();
  const r = w.build({ spaces: [{ name: 'Budget', icon: 'wallet', tables: [
    { name: 'Account', icon: 'lucide:not-an-icon',
      fields: [{ name: 'Kind', type: 'select', options: [{ name: 'Card', color: 'mauve-ish' }, { name: 'Cash', color: 'green' }] },
        { name: 'Stars', type: 'rating', icon: 'lucide:nope' }],
      rows: [{ Name: 'Amex', Kind: 'Card' }] },
    { name: 'Txn', fields: [{ name: 'Account', type: 'relation', to: 'Account' }], rows: [{ Name: 'Coffee', Account: 'Amex' }] },
  ] }] });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.created, { spaces: 1, tables: 2, fields: 2, relations: 1, rows: 2 });
  assert.deepEqual(r.ignored.map((i) => [i.path, i.keys]), [
    ['spaces[0]', ['icon']],
    ['spaces[0].tables[0]', ['icon']],
    ['spaces[0].tables[0].fields[0].options[0]', ['color']],
    ['spaces[0].tables[0].fields[1]', ['icon']],
  ]);
  for (const i of r.ignored) assert.match(i.reason, /not in the inventory|Unknown option colour/);
  assert.equal(w.findTable('Budget/Account').icon, '');
  const kind = w.findField(w.findTable('Account'), 'Kind');
  assert.deepEqual(kind.config.options.map((o) => o.hue), ['slate', 'green'], 'the good colour stays');
});

test('resending the whole spec is a no-op for structure; skipExistingRows skips rows already in', () => {
  const w = new Weave();
  assert.equal(w.build(SPEC()).ok, true);
  const again = w.build(SPEC(), { skipExistingRows: true });
  assert.equal(again.ok, true, JSON.stringify(again.errors));
  assert.deepEqual(again.created, { spaces: 0, tables: 0, fields: 0, relations: 0, rows: 0 });
  assert.ok(again.existing.includes('space Budget'));
  assert.ok(again.existing.includes('table Budget/Transaction'));
  assert.ok(again.existing.includes('field Budget/Transaction.Account'));
  assert.ok(again.existing.includes('record Budget/Account: Amex Gold'));
  assert.equal(w.query('Transaction', {}).total, 2);
  assert.equal(w.build(SPEC()).created.rows, 5);
  assert.equal(w.query('Transaction', {}).total, 4);
});

test('every error is found before any write, rows checked against the fields the spec declares', () => {
  const w = new Weave();
  const r = w.build({ spaces: [{ name: 'S', tables: [
    { name: 'A', fields: [{ name: 'Kind', type: 'nope' }, { name: 'Size', type: 'number' }],
      rows: [{ Name: 'a1', Kind: 'x', Size: 'big' }, { Name: 'a2', Colour: 'red' }] },
    { name: 'B', fields: [{ name: 'A', type: 'relation', to: 'Missing' }, { name: 'A kind', type: 'lookup', relationField: 'A', targetField: 'Kind' },
      { name: 'Twice', type: 'formula', expression: 'Size * 2' }],
      rows: [{ Name: 'b1', A: 'a1' }] },
  ] }] });
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors.map((e) => e.path).sort(), [
    'spaces[0].tables[0].fields[0]',
    'spaces[0].tables[0].rows[0]',
    'spaces[0].tables[0].rows[1]',
    'spaces[0].tables[1].fields[0]',
    'spaces[0].tables[1].fields[2]',
  ], JSON.stringify(r.errors));
  assert.deepEqual(userSpaces(w), [], 'nothing written');
});

test('the reply is one line of compact JSON on MCP, and weave_build is listed with a full example', () => {
  const w = new Weave();
  const tool = TOOLS.find((t) => t.name === 'weave_build');
  assert.ok(tool, 'weave_build is listed');
  assert.ok(tool.description.length <= 1500, `description is ${tool.description.length} characters`);
  for (const k of ['"relation"', '"options"', '"currency"', '"date"', 'dryRun']) assert.ok(tool.description.includes(k), `the example shows ${k}`);
  const example = JSON.parse(tool.description.match(/(\{"spaces".*\})\s*$/m)[1]);
  assert.equal(w.build(example, { dryRun: true }).ok, true, 'the example in the description builds');
  const reply = handleMcpMessage(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_build', arguments: { spec: SPEC() } } });
  const text = unwrapData(reply.result.content[0].text);
  assert.ok(!text.includes('\n'), 'one line');
  assert.deepEqual(JSON.parse(text).created, { spaces: 1, tables: 3, fields: 6, relations: 2, rows: 5 });
  const dry = handleMcpMessage(w, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'weave_build', arguments: { spec: { spaces: [{ name: 'X' }] }, dryRun: true } } });
  assert.equal(JSON.parse(unwrapData(dry.result.content[0].text)).dryRun, true);
  assert.equal(w.findSpace('X'), undefined);
});

test('POST /api/build is the HTTP door', async () => {
  const w = new Weave();
  await withServer(w, async ({ base }) => {
    const post = (body) => fetch(`${base}/api/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const dry = await (await post({ spec: SPEC(), dryRun: true })).json();
    assert.equal(dry.dryRun, true);
    assert.deepEqual(userSpaces(w), []);
    const res = await post(SPEC());
    assert.equal(res.status, 200);
    assert.equal((await res.json()).created.rows, 5);
    const bad = await post({ spaces: [{ name: 'Y', tables: [{ name: 'Z', fields: [{ name: 'Q', type: 'nope' }] }] }] });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).errors[0].path, 'spaces[0].tables[0].fields[0]');
  });
});

test('weave build <file.json> is the CLI door, with --dry-run', () => {
  const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'weave.js');
  const dir = tempDir('weave-build-');
  const data = join(dir, 'ws.db');
  const file = join(dir, 'spec.json');
  writeFileSync(file, JSON.stringify(SPEC()));
  const cli = (...args) => execFileSync('node', [BIN, ...args, '--data', data], { encoding: 'utf8' });
  try {
    const dry = JSON.parse(cli('build', file, '--dry-run'));
    assert.equal(dry.dryRun, true);
    assert.equal(JSON.parse(cli('schema')).some((sp) => sp.space === 'Budget'), false, 'the dry run wrote nothing');
    const out = cli('build', file);
    assert.equal(out.trim().split('\n').length, 1, 'one line');
    assert.deepEqual(JSON.parse(out).created, { spaces: 1, tables: 3, fields: 6, relations: 2, rows: 5 });
    writeFileSync(file, JSON.stringify({ spaces: [{ name: 'B', tables: [{ name: 'C', fields: [{ name: 'D', type: 'nope' }] }] }] }));
    assert.throws(() => cli('build', file), 'a failed build exits non-zero');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a built row is one write: its relations are in place when its on-create automation reads them, and an empty placeholder says so (Issue #681)', () => {
  const w = new Weave();
  w.createSpace({ name: 'Workflow Demo' });
  const font = w.createTable({ space: 'Workflow Demo', name: 'Font' });
  w.addField(font.id, { name: 'License', type: 'text' });
  const review = w.createTable({ space: 'Workflow Demo', name: 'Review' });
  w.addRelation(review.id, { name: 'Font', targetDb: font.id, cardinality: 'many-to-one' });
  w.createAutomation(review.id, {
    name: 'Start the license check',
    trigger: { type: 'entity-created' },
    actions: [{ type: 'add-comment', text: 'Review #{{PublicId}} opened for {{Font}}.' }],
  });
  const res = w.build({ spaces: [{ name: 'Workflow Demo', tables: [
    { name: 'Review', rows: [{ Name: 'Anton for the deck', Font: 'Anton' }, { Name: 'Nothing picked' }] },
    { name: 'Font', rows: [{ Name: 'Anton', License: 'SIL OFL' }] },
  ] }] });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  const anton = w.findEntity(review.id, 'Anton for the deck');
  assert.equal(anton.publicId, 1, 'rows keep spec order within their table');
  assert.deepEqual(anton.comments.map((c) => c.text), ['Review #1 opened for Anton.'], 'the Font table is built first, so the create carries the relation');
  assert.equal(anton.activity.filter((a) => a.kind === 'relation-updated').length, 1, 'linked once, in the create');
  const blank = w.findEntity(review.id, 'Nothing picked');
  assert.deepEqual(blank.comments.map((c) => c.text), ['Review #2 opened for (no Font).'], 'an empty placeholder says so instead of leaving a gap');
});

test('an architect whose identity is bound to the live engine builds into a space it just made, on MCP (Issue #1799)', () => {
  const w = new Weave();
  const { account } = w.createAccount({ name: 'kara', role: 'architect' });
  const call = (id, name, args) => JSON.parse(unwrapData(w.asAccount(account, () => handleMcpMessage(w, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })).result.content[0].text));
  call(1, 'weave_create_space', { name: 'Training' });
  const spec = { spaces: [{ name: 'Training', tables: [{ name: 'Athlete', fields: [{ name: 'Age', type: 'number' }], records: [{ Name: 'Ada', Age: 30 }] }] }] };
  const dry = call(2, 'weave_build', { spec, dryRun: true });
  assert.deepEqual(dry.errors, []);
  assert.equal(dry.ok, true);
  const built = call(3, 'weave_build', { spec });
  assert.deepEqual(built.errors, []);
  assert.deepEqual(built.created, { spaces: 0, tables: 1, fields: 1, relations: 0, rows: 1 });
  const fresh = call(4, 'weave_build', { spec: { spaces: [{ name: 'Racing', tables: [{ name: 'Race' }] }] } });
  assert.deepEqual(fresh.errors, []);
  assert.equal(fresh.created.spaces, 1);
});

test('the trial pass of a build keeps the caller\'s role: an observer is still refused (Issue #1799)', () => {
  const w = new Weave();
  w.createSpace({ name: 'Training' });
  const { account } = w.createAccount({ name: 'reader', role: 'observer' });
  const built = w.asAccount(account, () => w.build({ spaces: [{ name: 'Training', tables: [{ name: 'Athlete' }] }] }));
  assert.equal(built.ok, false);
  assert.match(built.errors[0].error, /needs an architect of that space/);
  assert.equal(w.findTable('Training/Athlete'), undefined);
});

const watchStateClones = (w) => {
  const real = globalThis.structuredClone;
  let whole = 0;
  globalThis.structuredClone = (value, ...rest) => {
    if (value === w.state) whole += 1;
    return real(value, ...rest);
  };
  return { count: () => whole, stop: () => { globalThis.structuredClone = real; } };
};

test('a real build with no passing dry run behind it clones the whole state for its trial', () => {
  const w = new Weave();
  const spy = watchStateClones(w);
  try {
    assert.equal(w.build(SPEC()).ok, true);
  } finally { spy.stop(); }
  assert.ok(spy.count() >= 1, 'the trial copy clones the whole state');
});

test('a real build right after a passing dry run of the same spec skips the trial clone', () => {
  const w = new Weave();
  assert.equal(w.build(SPEC(), { dryRun: true }).ok, true);
  const spy = watchStateClones(w);
  let r;
  try {
    r = w.build(SPEC());
  } finally { spy.stop(); }
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.created, { spaces: 1, tables: 3, fields: 6, relations: 2, rows: 5 });
  assert.equal(spy.count(), 0, 'the dry run already proved this spec against this state');
  assert.deepEqual(userSpaces(w), ['Budget']);
});

test('a dry run does not license a second real build', () => {
  const w = new Weave();
  assert.equal(w.build(SPEC(), { dryRun: true }).ok, true);
  assert.equal(w.build(SPEC()).ok, true);
  const spy = watchStateClones(w);
  try { w.build(SPEC(), { skipExistingRows: true }); } finally { spy.stop(); }
  assert.ok(spy.count() >= 1, 'the second real build runs its own trial');
});

test('a state change between the dry run and the real build brings the trial back', () => {
  const w = new Weave();
  w.build({ spaces: [{ name: 'Notes', tables: [{ name: 'Note' }] }] });
  assert.equal(w.build(SPEC(), { dryRun: true }).ok, true);
  w.createEntity('Note', { Name: 'Changed' });
  const spy = watchStateClones(w);
  try { assert.equal(w.build(SPEC()).ok, true); } finally { spy.stop(); }
  assert.ok(spy.count() >= 1, 'the memo does not survive a write');
});

test('a dry run of one spec does not license a real build of another', () => {
  const w = new Weave();
  assert.equal(w.build(SPEC(), { dryRun: true }).ok, true);
  const other = SPEC();
  other.spaces[0].tables[0].fields.push({ name: 'Nickname', type: 'text' });
  const spy = watchStateClones(w);
  try { assert.equal(w.build(other).ok, true); } finally { spy.stop(); }
  assert.ok(spy.count() >= 1, 'a different spec runs its own trial');
});

test('a failing dry run does not license a real build', () => {
  const w = new Weave();
  const bad = SPEC();
  bad.spaces[0].tables[0].fields.push({ name: 'Score', type: 'nonsense' });
  assert.equal(w.build(bad, { dryRun: true }).ok, false);
  const spy = watchStateClones(w);
  try { w.build(bad); } finally { spy.stop(); }
  assert.ok(spy.count() >= 1, 'a red dry run licenses nothing');
});

test('a failed build that writes nothing reports zero created and its would-be counts under planned (Issue #1985)', () => {
  const w = new Weave();
  const spec = SPEC();
  spec.spaces[0].tables[2].rows[1].Amount = 'lots';
  const r = w.build(spec);
  assert.equal(r.ok, false);
  assert.equal(r.written, false);
  assert.deepEqual(r.created, { spaces: 0, tables: 0, fields: 0, relations: 0, rows: 0 });
  assert.deepEqual(r.planned, { spaces: 1, tables: 3, fields: 6, relations: 2, rows: 4 });
  assert.match(r.message, /nothing was written/i);
  assert.deepEqual(userSpaces(w), []);
  const dry = w.build(spec, { dryRun: true });
  assert.equal(dry.ok, false);
  assert.deepEqual(dry.created, { spaces: 1, tables: 3, fields: 6, relations: 2, rows: 4 }, 'a dry run keeps its counts under created');
  assert.equal(dry.planned, undefined);
});

test('a build that names another workspace is refused, dry run and real run, and never renames (Issue #1980)', () => {
  const w = new Weave();
  const here = w.state.meta.name;
  const spec = { workspace: 'acme-sales', description: 'Sales desk', spaces: [{ name: 'Pipeline', tables: [{ name: 'Deal', records: [{ Name: 'Acme' }] }] }] };
  const before = JSON.stringify(w.exportJSON());
  const dry = w.build(spec, { dryRun: true });
  assert.equal(dry.ok, false, 'the dry run refuses');
  const refusal = dry.errors.find((e) => e.path === 'workspace');
  assert.ok(refusal, JSON.stringify(dry.errors));
  assert.ok(refusal.error.includes(`'${here}'`) && refusal.error.includes("'acme-sales'"), refusal.error);
  assert.match(refusal.error, /weave_workspace/);
  assert.match(refusal.error, /open or create/i);
  const real = w.build(spec);
  assert.equal(real.ok, false);
  assert.equal(real.written, false);
  assert.ok(real.errors.some((e) => e.path === 'workspace' && e.error === refusal.error));
  assert.equal(w.state.meta.name, here, 'the workspace keeps its name');
  assert.equal(JSON.stringify(w.exportJSON()), before, 'nothing was written, the description included');
  assert.ok(!w.findTable('Deal'), 'no table was made');
});

test('a build that names the workspace it runs in builds, and a description still lands (Issue #1980)', () => {
  const w = new Weave();
  const here = w.state.meta.name;
  const title = w.getWorkspace().title;
  const spec = { workspace: here, description: 'Household money', spaces: [{ name: 'Notes', tables: [{ name: 'Note' }] }] };
  assert.equal(w.build(spec, { dryRun: true }).ok, true);
  const r = w.build(spec);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual([w.state.meta.name, w.getWorkspace().description], [here, 'Household money']);
  assert.ok(w.findTable('Note'));
  const titled = w.build({ workspace: 'Personal Workspace', spaces: [{ name: 'Notes', tables: [{ name: 'Memo' }] }] });
  assert.equal(titled.ok, true, 'the display form of the same name is the same workspace');
  assert.deepEqual([w.state.meta.name, w.getWorkspace().title], [here, title], 'and it changes neither the name nor the title');
});

test('MCP, REST and CLI refuse a build that names another workspace the same way (Issue #1980)', async () => {
  const dir = tempDir('weave-build-ws-');
  const main = new Weave({ path: join(dir, 'main.db'), name: 'main' });
  const { server } = await startServer(main, { port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const names = async () => (await call('GET', '/api/workspaces')).body.map((x) => x.name).sort();
  const stored = async (slug) => (await call('GET', `/w/${slug}/api/workspace`)).body.name;
  const spec = { workspace: 'sales', spaces: [{ name: 'Pipeline', tables: [{ name: 'Deal' }] }] };
  try {
    assert.equal((await call('POST', '/api/workspaces', { name: 'acme-ops' })).status, 201);
    assert.equal((await call('POST', '/api/workspaces', { name: 'sales' })).status, 201);
    const listed = await names();
    for (const dryRun of [true, false]) {
      const viaMcp = await call('POST', '/w/acme-ops/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_build', arguments: { spec, dryRun } } });
      const built = JSON.parse(unwrapData(viaMcp.body.result.content[0].text));
      assert.equal(built.ok, false, `MCP dryRun ${dryRun}`);
      assert.ok(built.errors[0].error.includes("'acme-ops'") && built.errors[0].error.includes("'sales'"), built.errors[0].error);
      const viaRest = await call('POST', '/w/acme-ops/api/build', { spec, dryRun });
      assert.equal(viaRest.status, 400, `REST dryRun ${dryRun}`);
      assert.equal(viaRest.body.errors[0].error, built.errors[0].error);
    }
    assert.deepEqual([await stored('acme-ops'), await stored('sales')], ['acme-ops', 'sales'], 'no two workspaces share a stored name');
    assert.deepEqual(await names(), listed);
    assert.equal((await call('GET', '/w/acme-ops/api/tables')).body.some((t) => t.name === 'Deal'), false, 'nothing was built');
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
  const cliDir = tempDir('weave-build-ws-cli-');
  try {
    const data = join(cliDir, 'acme-ops.json');
    const file = join(cliDir, 'spec.json');
    writeFileSync(file, JSON.stringify(spec));
    const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'weave.js');
    let out = '';
    let code = 0;
    try { out = execFileSync(process.execPath, [bin, 'build', file, '--data', data], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (err) { out = err.stdout; code = err.status; }
    assert.equal(code, 1);
    const built = JSON.parse(out);
    assert.equal(built.ok, false);
    assert.ok(built.errors[0].error.includes("'sales'"), built.errors[0].error);
  } finally {
    rmSync(cliDir, { recursive: true, force: true });
  }
});
