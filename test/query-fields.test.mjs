import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Weave } from '../src/engine.js';
import { TOOLS, dispatchTool } from '../src/mcp.js';
import { tempDir } from './lib/temp.mjs';
import { withServer } from './lib/fixtures.mjs';

function buildWorkspace(w = new Weave()) {
  w.createSpace({ name: 'Quality' });
  const suites = w.createTable({ space: 'Quality', name: 'Suite' });
  const cases = w.createTable({ space: 'Quality', name: 'Case' });
  w.addField(cases, { name: 'Line', type: 'number' });
  w.addField(cases, {
    name: 'Status', type: 'workflow', config: { states: [
      { name: 'Passing', category: 'done', default: true }, { name: 'Failing', category: 'in-progress' }] },
  });
  w.addField(cases, { name: 'Notes', type: 'document' });
  w.addRelation(cases, { name: 'Suite', targetDb: suites, cardinality: 'many-to-one', inverseName: 'Cases' });
  const grid = w.createEntity(suites, { name: 'grid.test.mjs', doc: 'A long description. '.repeat(50) });
  const eng = w.createEntity(suites, { name: 'engine.test.mjs' });
  const made = [];
  for (let i = 0; i < 6; i++) {
    made.push(w.createEntity(cases, { name: `case ${i}`, values: { Line: i, Status: i % 2 ? 'Failing' : 'Passing', Suite: (i < 4 ? grid : eng).id }, doc: `desc ${i}` }));
  }
  w.addComment(made[0].id, { text: 'a comment' });
  return { w, suites, cases, grid, eng, made };
}

test('fields: the entity shape, cut to the named fields', () => {
  const { w, cases } = buildWorkspace();
  const full = w.query(cases, { sort: ['Line'] });
  const cut = w.query(cases, { sort: ['Line'], fields: ['Name', 'Line'] });
  assert.equal(cut.total, full.total);
  const [a, b] = [full.items[0], cut.items[0]];
  assert.deepEqual(Object.keys(b.fields), ['Name', 'Line'], 'only the named fields, in the table\'s order');
  assert.deepEqual(Object.keys(b.raw), ['Name', 'Line']);
  assert.equal(b.fields.Line, a.fields.Line);
  assert.deepEqual(b.raw.Line, a.raw.Line);
  for (const k of ['id', 'publicId', 'db', 'dbId', 'name', 'createdAt', 'updatedAt', 'createdBy', 'modifiedBy', 'deletedAt', 'url']) {
    assert.deepEqual(b[k], a[k], `${k} is kept`);
  }
  for (const k of ['comments', 'activity', 'files', 'doc', 'docField']) assert.equal(k in b, false, `${k} is left out`);
  assert.deepEqual(b.docs, {}, 'no document was named, so none is sent');
  assert.ok(a.comments.length && a.activity.length, 'the full read still carries them');
});

test('fields: a named document sends its text; Activity is no column, so it is refused (Feature #315)', () => {
  const { w, cases } = buildWorkspace();
  const r = w.query(cases, { sort: ['Line'], fields: ['Description'] }).items[0];
  assert.deepEqual(r.docs, { Description: 'desc 0' }, 'the named document only');
  assert.equal(r.doc, 'desc 0', 'the default document comes with it, as readEntity names it');
  assert.equal(r.docField, 'Description');
  assert.equal('activity' in r, false, 'the history stays on the entity read');
  assert.equal('Notes' in r.docs, false);
  assert.deepEqual(Object.keys(r.fields), ['Description']);
  assert.throws(() => w.query(cases, { fields: ['Description', 'Activity'] }), /Field 'Activity' not found/);
  const desc = TOOLS.find((t) => t.name === 'weave_query').inputSchema.properties.fields.description;
  assert.doesNotMatch(desc, /Activity brings/, 'the tool no longer offers Activity as a column');
});

test('fields: a name that is not a field or a system column is refused', () => {
  const { w, cases } = buildWorkspace();
  assert.throws(() => w.query(cases, { fields: ['Nope'] }), /Field 'Nope' not found/);
  assert.throws(() => w.query(cases, { fields: 'Name' }), /fields/);
  assert.throws(() => w.query(cases, { fields: ['Name'], select: ['Line'] }), /select or fields/);
  assert.equal(w.query(cases, { fields: ['Created At', 'Modified By'] }).items.length, 6);
});

test('relations: chip answers a reference per row and each far row once', () => {
  const { w, cases, grid, eng } = buildWorkspace();
  const full = w.query(cases, { sort: ['Line'] });
  const chip = w.query(cases, { sort: ['Line'], relations: 'chip' });
  const ref = chip.items[0].fields.Suite;
  assert.deepEqual(ref, { id: grid.id, publicId: grid.publicId, name: 'grid.test.mjs' }, 'the row carries the reference');
  assert.deepEqual(chip.items[0].raw.Suite, full.items[0].raw.Suite, 'raw is the ids, as ever');
  assert.deepEqual(Object.keys(chip.chips).sort(), [grid.id, eng.id].sort(), 'each far row once');
  assert.deepEqual(chip.chips[grid.id], full.items[0].fields.Suite, 'the chip is the summary a full read embeds');
  const suites = w.query('Suite', { relations: 'chip', sort: ['Name'] });
  assert.deepEqual(suites.items.find((s) => s.id === grid.id).fields.Cases.map((c) => c.name), ['case 0', 'case 1', 'case 2', 'case 3']);
  assert.equal(Object.keys(suites.chips).length, 6);
  assert.throws(() => w.query(cases, { relations: 'bogus' }), /relations/);
});

test('the default query is unchanged: full rows, full summaries, no chips', () => {
  const { w, cases, grid } = buildWorkspace();
  const q = w.query(cases, { sort: ['Line'] });
  assert.deepEqual(Object.keys(q), ['total', 'items']);
  assert.equal(q.items[0].fields.Suite.id, grid.id);
  assert.ok(q.items[0].fields.Suite.chip, 'a full summary carries the chip view');
  assert.deepEqual(q.items[0], w.readEntity(q.items[0].id), 'a row is what readEntity reads');
  assert.deepEqual(w.query(cases, { relations: 'full' }).items[0], q.items[0], "'full' is the default, spelled out");
});

test('fields and relations together: the grid page', () => {
  const { w, cases, grid } = buildWorkspace();
  const q = w.query(cases, { sort: ['Line'], limit: 2, fields: ['Name', 'Suite'], relations: 'chip', trashCount: true });
  assert.deepEqual(Object.keys(q).sort(), ['chips', 'items', 'nextOffset', 'total', 'trashCount']);
  assert.equal(q.total, 6);
  assert.equal(q.nextOffset, 2, 'a page that leaves rows behind says where the next one starts (Issue #1267)');
  assert.equal(w.query(cases, { sort: ['Line'], limit: -1 }).nextOffset, undefined, 'a whole-table read names no next offset');
  assert.deepEqual(Object.keys(q.chips), [grid.id], 'only the far rows this page points at');
  assert.deepEqual(q.items[1].fields, { Name: 'case 1', Suite: { id: grid.id, publicId: grid.publicId, name: 'grid.test.mjs' } });
  const full = JSON.stringify(w.query(cases, { sort: ['Line'], limit: 2 })).length;
  assert.ok(JSON.stringify(q).length < full / 2, `the cut page is under half the full one (${JSON.stringify(q).length} of ${full})`);
});

test('REST, MCP and CLI carry fields and relations', async () => {
  const { w, grid } = buildWorkspace();
  const props = TOOLS.find((t) => t.name === 'weave_query').inputSchema.properties;
  assert.ok(props.fields && props.relations, 'MCP query must advertise fields and relations');
  const m = dispatchTool(w, 'weave_query', { db: 'Case', fields: ['Suite'], relations: 'chip', shape: 'full', limit: 1 });
  assert.deepEqual(Object.keys(m.items[0].fields), ['Suite']);
  assert.ok(m.chips[grid.id]);
  assert.deepEqual(dispatchTool(w, 'weave_query', { db: 'Case', emptyFields: ['Notes', 'Line'], limit: 1 }).emptyFields, ['Notes'], 'MCP answers which fields are empty');

  await withServer(w, async ({ base }) => {
    const res = await fetch(`${base}/api/tables/Case/query`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: ['Name', 'Suite'], relations: 'chip', limit: 1 }),
    });
    const body = await res.json();
    assert.deepEqual(Object.keys(body.items[0].fields), ['Name', 'Suite']);
    assert.equal(body.items[0].fields.Suite.name, 'grid.test.mjs');
    assert.ok(body.chips[grid.id].chip, 'the chip rides once, in chips');
    const bare = await fetch(`${base}/api/tables/Case/query`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ emptyFields: ['Notes', 'Line'], limit: 0 }),
    });
    assert.deepEqual(await bare.json(), { total: 6, items: [], emptyFields: ['Notes'] }, 'REST answers it without a single record');
  });

  const dir = tempDir('weave-query-fields-');
  try {
    const data = join(dir, 'ws.db');
    const d = new Weave({ path: data });
    buildWorkspace(d);
    d.close?.();
    const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'weave.js');
    const out = JSON.parse(execFileSync('node', [BIN, 'query', 'Case', '--fields', 'Name,Suite', '--relations', 'chip', '--limit', '1', '--data', data], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    assert.deepEqual(Object.keys(out.items[0].fields), ['Name', 'Suite']);
    assert.equal(Object.keys(out.chips).length, 1);
    const bare = JSON.parse(execFileSync('node', [BIN, 'query', 'Case', '--empty-fields', 'Notes,Line', '--limit', '1', '--data', data], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    assert.deepEqual(bare.emptyFields, ['Notes'], 'the command line answers which fields are empty');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('emptyFields: the asked fields that hold nothing in any matching record, every page counted (Feature #413)', () => {
  const w = new Weave();
  w.createSpace({ name: 'Backlog' });
  const people = w.createTable({ space: 'Backlog', name: 'Person' });
  w.addField(people, { name: 'Phone', type: 'text' });
  const tasks = w.createTable({ space: 'Backlog', name: 'Task' });
  for (const f of [
    { name: 'Note', type: 'text' }, { name: 'Due', type: 'date' }, { name: 'Size', type: 'number' }, { name: 'Stars', type: 'rating' },
    { name: 'Tags', type: 'multiselect', config: { options: ['a'] } }, { name: 'Brief', type: 'document' }, { name: 'Files', type: 'attachments' }]) w.addField(tasks, f);
  w.addRelation(tasks, { name: 'Owner', targetDb: people, cardinality: 'many-to-one', inverseName: 'Tasks' });
  w.addRelation(tasks, { name: 'Watchers', targetDb: people, cardinality: 'many-to-many', inverseName: 'Watching' });
  w.addField(tasks, { name: 'Phones', type: 'lookup', config: { relationField: 'Watchers', targetField: 'Phone' } });
  w.addField(tasks, { name: 'Watch count', type: 'rollup', config: { relationField: 'Watchers', aggregate: 'count' } });
  w.addField(tasks, { name: 'Echo', type: 'formula', config: { expression: 'Note' } });
  const ada = w.createEntity(people, { name: 'Ada' });
  const rows = Array.from({ length: 30 }, (_, i) => w.createEntity(tasks, { name: `Task ${i}`, values: { Size: 0, Stars: 0, ...(i === 29 ? { Due: '2026-12-23' } : {}) } }));
  w.link(rows[3].id, 'Watchers', ada.id);
  const ALL = ['Note', 'Due', 'Size', 'Stars', 'Tags', 'Brief', 'Files', 'Owner', 'Watchers', 'Phones', 'Watch count', 'Echo'];
  const ask = (opts = {}) => w.query(tasks, { limit: 5, emptyFields: ALL, ...opts });
  assert.deepEqual(ask().emptyFields, ['Note', 'Stars', 'Tags', 'Brief', 'Files', 'Owner', 'Phones', 'Echo'],
    'Due is held on the last page, a zero and a count of zero are values, a rating of zero and a link to a record with no phone are not');
  assert.equal(ask().items.length, 5);
  assert.deepEqual(ask({ where: [['Name', '=', 'Task 3']] }).emptyFields.includes('Due'), true, 'only matching records count');
  assert.deepEqual(ask({ search: 'Task 29' }).emptyFields.includes('Due'), false);
  w.setDoc(rows[0].id, 'words', 'Brief');
  assert.equal(ask().emptyFields.includes('Brief'), false);
  assert.equal('emptyFields' in w.query(tasks, { limit: 5 }), false, 'absent unless asked');
  assert.throws(() => ask({ emptyFields: ['Nope'] }), /Nope/);
  assert.throws(() => ask({ emptyFields: 'Note' }), /list/);
});
