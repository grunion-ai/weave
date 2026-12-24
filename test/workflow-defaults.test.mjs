import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Weave } from '../src/engine.js';
import { dispatchTool } from '../src/mcp.js';
import { VOCABULARY } from '../src/vocabulary.js';
import { tempDir } from './lib/temp.mjs';
import { withServer } from './lib/fixtures.mjs';

await import('../public/field-dialog-core.js');
const FDC = globalThis.weaveFieldDialogCore ?? globalThis.fieldDialogCore;
const HB = readFileSync(new URL('../src/handbook/fields/workflow.md', import.meta.url), 'utf8');

const NAMES = ['Not started', 'In progress', 'Done', 'Canceled'];
const CATS = ['not-started', 'in-progress', 'done', 'canceled'];

function ws() {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  return { w, t: w.createTable({ space: 'Ops', name: 'Task' }) };
}

test('a workflow field with no config is created with the four default states', () => {
  const { w, t } = ws();
  const f = w.addField(t, { name: 'Status', type: 'workflow' });
  assert.deepEqual(f.config.states.map((s) => s.name), NAMES);
  assert.deepEqual(f.config.states.map((s) => s.category), CATS);
  assert.deepEqual(f.config.states.map((s) => s.default), [false, false, false, false],
    'Not started leads, and none is the default (Issue #421)');
  const e = w.createEntity(t, { name: 'Ship it' });
  assert.equal(w.readEntity(e.id).fields.Status, null);
});

test('an explicitly empty states array is still refused', () => {
  const { w, t } = ws();
  assert.throws(() => w.addField(t, { name: 'Status', type: 'workflow', config: { states: [] } }),
    /at least one state/i, 'a list emptied on purpose is not a lifecycle');
  const f = w.addField(t, { name: 'Stage', type: 'workflow' });
  assert.throws(() => w.updateField(t, f.id, { config: { states: [] } }), /at least one state/i);
  assert.equal(w.getField(t, f.id).config.states.length, 4, 'the refusal left the field intact');
});

test('states given by hand are still exactly what is stored', () => {
  const { w, t } = ws();
  const f = w.addField(t, {
    name: 'Status',
    type: 'workflow',
    config: { states: [{ name: 'Pending', category: 'not-started' }, { name: 'Approved', category: 'done' }] },
  });
  assert.deepEqual(f.config.states.map((s) => s.name), ['Pending', 'Approved'],
    'the seed never joins a vocabulary someone wrote');
});

test('a select with nothing in it can still become a workflow — it gets the defaults', () => {
  const { w, t } = ws();
  const sel = w.addField(t, { name: 'Stage', type: 'select' });
  w.updateField(t, sel.id, { type: 'workflow' });
  assert.deepEqual(w.getField(t, sel.id).config.states.map((s) => s.name), NAMES);
});

test('the CLI adds a state column with no --config', () => {
  const dir = tempDir('weave-wf-');
  try {
    const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'weave.js');
    const cli = (...args) => execFileSync('node', [BIN, ...args, '--data', join(dir, 'ws.json')], { encoding: 'utf8' });
    cli('space', 'create', 'Work');
    cli('db', 'create', 'Work', 'Task');
    const f = JSON.parse(cli('field', 'add', 'Task', 'Status', 'workflow'));
    assert.deepEqual(f.config.states.map((s) => s.name), NAMES);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the REST route and the MCP tool seed the same four', async () => {
  const { w, t } = ws();
  await withServer(w, async ({ base }) => {
    const res = await fetch(`${base}/api/tables/${t.id}/fields`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Status', type: 'workflow' }),
    });
    assert.equal(res.status, 201);
    assert.deepEqual((await res.json()).config.states.map((s) => s.name), NAMES);
  });
  const viaMcp = dispatchTool(w, 'weave_add_field', { db: t.id, name: 'Stage', type: 'workflow' });
  assert.deepEqual(viaMcp.config.states.map((s) => s.name), NAMES);
});

test('the tray hands back the same four states the engine seeds', () => {
  const blank = FDC.blankState('workflow');
  assert.deepEqual(blank.states.map((s) => s.name), NAMES, 'a fresh workflow tray is not an empty list');
  assert.deepEqual(blank.states.map((s) => s.category), CATS);
  const def = FDC.definitionFromState(blank);
  const { w, t } = ws();
  const f = w.addField(t, { name: 'Status', ...def });
  assert.deepEqual(f.config.states.map((s) => s.name), NAMES);
  assert.deepEqual(FDC.stateFromDefinition({ type: 'workflow', config: {} }).states.map((s) => s.name), NAMES);
  assert.deepEqual(FDC.stateFromDefinition({ type: 'workflow', config: { states: [] } }).states, [],
    'an emptied list stays empty');
});

test('the dialog core names the four default states, and the Handbook prints them', () => {
  assert.deepEqual(FDC.DEFAULT_WORKFLOW_STATES.map((s) => s.name), NAMES);
  assert.deepEqual(FDC.DEFAULT_WORKFLOW_STATES.map((s) => s.category), CATS);
  const page = HB;
  for (const n of NAMES) assert.ok(page.includes(n), `the workflow page names ${n}`);
  assert.match(page, /default/i);
});

test('nextStateButton is a setting of the workflow field on every door: stored, read back, cleared and refused (Feature #413)', () => {
  const w = new Weave();
  w.createSpace({ name: 'Ops' });
  const t = w.createTable({ space: 'Ops', name: 'Job' });
  const read = (name) => w.describeSchema().flatMap((s) => s.tables).find((x) => x.name === 'Job').fields.find((f) => f.name === name);
  w.addField(t.id, { name: 'Plain', type: 'workflow' });
  assert.equal('nextStateButton' in read('Plain'), false, 'unset reads as absent');
  const made = dispatchTool(w, 'weave_add_field', { db: 'Job', name: 'State', type: 'workflow', nextStateButton: true });
  assert.equal(made.config.nextStateButton, true, 'a flat key works like every other config key');
  assert.equal(made.hints?.some((h) => /Ignored/.test(h)) ?? false, false);
  assert.equal(read('State').nextStateButton, true);
  w.updateField(t.id, 'State', { config: { states: [{ name: 'Open', category: 'not-started' }] } });
  assert.equal(read('State').nextStateButton, true, 'an edit of the states keeps it');
  w.updateField(t.id, 'State', { config: { nextStateButton: false } });
  assert.equal(read('State').nextStateButton, false);
  w.updateField(t.id, 'State', { config: { nextStateButton: null } });
  assert.equal('nextStateButton' in read('State'), false);
  assert.throws(() => w.updateField(t.id, 'State', { config: { nextStateButton: 'yes' } }), /nextStateButton/);
  assert.throws(() => w.addField(t.id, { name: 'Bad', type: 'workflow', config: { nextStateButton: 1 } }), /nextStateButton/);
  w.updateField(t.id, 'State', { config: { nextStateButton: true } });
  const doc = w.describeSchema();
  assert.deepEqual(w.applySchema(doc), []);
  const copy = new Weave();
  copy.applySchema(doc.filter((s) => !s.system), { partial: true });
  assert.equal(copy.describeSchema().flatMap((s) => s.tables).find((x) => x.name === 'Job').fields.find((f) => f.name === 'State').nextStateButton, true, 'a schema document carries it');
  w.addField(t.id, { name: 'Stage', type: 'select', config: { options: ['A', 'B'] } });
  w.updateField(t.id, 'Stage', { type: 'workflow', config: { nextStateButton: true } });
  assert.equal(read('Stage').nextStateButton, true, 'a select turned workflow keeps the switch the dialog set');
  assert.ok(VOCABULARY.fieldTypes.find((f) => f.type === 'workflow').config.includes('nextStateButton'), 'weave_vocabulary names the key');
});
