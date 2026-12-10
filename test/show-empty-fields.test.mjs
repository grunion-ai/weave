import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { TOOLS, dispatchTool } from '../src/mcp.js';

function instances() {
  const w = new Weave();
  w.createSpace({ name: 'Stack' });
  w.createTable({ space: 'Stack', name: 'Instance' });
  return w;
}

test('showEmptyFields takes true, false or null; false and null read as unset, so the record panel folds empties by default (Feature #394)', () => {
  const w = instances();
  assert.equal(w.tableView('Instance/Standard').showEmptyFields, undefined, 'a new view folds empty fields');
  assert.throws(() => w.tableView('Instance/Standard', { showEmptyFields: 'yes' }), /showEmptyFields is true, false or null/);
  assert.equal(w.tableView('Instance/Standard', { showEmptyFields: true }).showEmptyFields, true);
  assert.equal(w.tableView('Instance/Standard', { showEmptyFields: false }).showEmptyFields, undefined);
  w.tableView('Instance/Standard', { showEmptyFields: true });
  assert.equal(w.tableView('Instance/Standard', { showEmptyFields: null }).showEmptyFields, undefined);
});

test('showEmptyFields is per view: one view folds, its sibling shows every field (Feature #394)', () => {
  const w = instances();
  w.tableView('Instance/All fields', { from: 'Standard', showEmptyFields: true });
  assert.equal(w.tableView('Instance/All fields').showEmptyFields, true);
  assert.equal(w.tableView('Instance/Standard').showEmptyFields, undefined);
});

test('showEmptyFields travels with describeSchema, the view copy and weave_table_view (Feature #394)', () => {
  const w = instances();
  w.tableView('Instance/Standard', { showEmptyFields: true });
  assert.equal(w.tableView('Instance/Copy', { from: 'Standard' }).showEmptyFields, true);
  const w2 = new Weave();
  w2.applySchema(w.describeSchema());
  assert.equal(w2.tableView('Instance/Standard').showEmptyFields, true);
  w2.tableView('Instance/Standard', { showEmptyFields: null });
  w2.applySchema(w.describeSchema());
  assert.equal(w2.tableView('Instance/Standard').showEmptyFields, true, 'applying the document turns it back on');
  const v = dispatchTool(w, 'weave_table_view', { view: 'Instance/Standard', showEmptyFields: null });
  assert.equal(v.showEmptyFields, undefined);
  const tool = TOOLS.find((x) => x.name === 'weave_table_view');
  assert.ok(tool.inputSchema.properties.showEmptyFields, 'schema names showEmptyFields');
});
