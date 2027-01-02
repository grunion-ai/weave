import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { dispatchTool, handleMcpMessage } from '../src/mcp.js';
import { unwrapData } from './lib/fixtures.mjs';

function backlog() {
  const w = new Weave();
  w.createSpace({ name: 'Backlog' });
  const tasks = w.createTable({ space: 'Backlog', name: 'Task' });
  w.addField(tasks, { name: 'Due', type: 'date' });
  w.tableView('Task/Board', { fields: ['Name', 'Due'], layout: 'board' });
  w.tableView('Task/Phone', { from: 'Standard' });
  w.createSpace({ name: 'House' });
  const rooms = w.createTable({ space: 'House', name: 'Room' });
  return { w, tasks, rooms };
}
const columns = (w, table) => Object.fromEntries(w.tableView(table).views.map((v) => [v.name, v.fields]));
const tableOf = (w, name) => w.describeSchema().flatMap((s) => s.tables).find((t) => t.name === name);
const fieldOf = (w, table, name) => tableOf(w, table).fields.find((f) => f.name === name);
const linkRooms = (w, tasks, rooms) => w.addRelation(rooms, { name: 'Tasks', targetDb: tasks.id, cardinality: 'many-to-many', inverseName: 'Rooms' });

test('a link from another table stays out of every saved view it lands on and waits last in the field order (Feature #413)', () => {
  const { w, tasks, rooms } = backlog();
  const before = columns(w, 'Task');
  linkRooms(w, tasks, rooms);
  assert.deepEqual(columns(w, 'Task'), before, 'no saved view gains a column, the two-field Board included');
  const order = tableOf(w, 'Task').fields.filter((f) => f.type !== 'view').map((f) => f.name);
  assert.equal(order.at(-1), 'Rooms', 'the field is still in the table order');
  assert.equal(fieldOf(w, 'Task', 'Rooms').newLink, true, 'and says it is new');
  assert.ok(tableOf(w, 'Task').hiddenFields.includes('Rooms'));
  assert.ok(columns(w, 'Room').Standard.includes('Tasks'), 'the side being created shows');
  assert.equal(fieldOf(w, 'Room', 'Tasks').newLink, undefined);
});

test('both sides of a relation from a table to itself show (Feature #413)', () => {
  const { w, tasks } = backlog();
  w.addRelation(tasks, { name: 'Parent', targetDb: tasks.id, cardinality: 'many-to-one', inverseName: 'Subtasks' });
  for (const [name, fields] of Object.entries(columns(w, 'Task'))) {
    assert.ok(fields.includes('Parent') && fields.includes('Subtasks'), `${name} shows both`);
  }
  assert.equal(fieldOf(w, 'Task', 'Subtasks').newLink, undefined);
});

test('a relation someone adds to a system table keeps its inverse out of the views too, and weave\'s own registry links still show (Feature #413)', () => {
  const { w } = backlog();
  const before = columns(w, 'Task');
  const made = dispatchTool(w, 'weave_add_relation', { db: 'System/Users', name: 'Watching', targetDb: 'Task', cardinality: 'many-to-many', inverseName: 'Watchers' });
  assert.deepEqual(columns(w, 'Task'), before);
  assert.match(made.hints[0], /'Watchers' is on Task, hidden/);
  const spaces = w.listTables().find((t) => t.system === 'spaces');
  assert.ok(w.tableView(spaces.id).views[0].fields.includes('Tables'), 'the Spaces registry lists its tables');
});

test('tables made in one build or one schema document show both sides; a later build that links to them hides its own (Feature #413)', () => {
  const w = new Weave();
  const made = w.build({ spaces: [{ name: 'Sales', tables: [
    { name: 'Company', fields: [{ name: 'City', type: 'text' }] },
    { name: 'Deal', fields: [{ name: 'Company', type: 'relation', to: 'Company', inverseName: 'Deals' }] },
  ] }] });
  assert.equal(made.ok, true, JSON.stringify(made.errors));
  assert.ok(columns(w, 'Company').Standard.includes('Deals'), 'both tables are new in this build');
  const later = w.build({ spaces: [{ name: 'Sales', tables: [
    { name: 'Call', fields: [{ name: 'Company', type: 'relation', to: 'Company', inverseName: 'Calls' }] },
  ] }] });
  assert.equal(later.ok, true, JSON.stringify(later.errors));
  assert.ok(!columns(w, 'Company').Standard.includes('Calls'), 'Company was there before the second build');
  assert.equal(fieldOf(w, 'Company', 'Calls').newLink, true);
  assert.ok(later.hints.some((h) => /Calls/.test(h) && /Company/.test(h) && /hidden/.test(h)), JSON.stringify(later.hints));

  const fresh = new Weave();
  const doc = [{ space: 'Lab', tables: [
    { name: 'Sample', fields: [{ name: 'Name', type: 'text', role: 'name' }] },
    { name: 'Run', fields: [{ name: 'Name', type: 'text', role: 'name' }, { name: 'Sample', type: 'relation', targetDb: 'Lab/Sample', inverseField: 'Runs' }] },
  ] }];
  fresh.applySchema(doc, { partial: true });
  assert.ok(columns(fresh, 'Sample').Standard.includes('Runs'), 'both tables came from one document');
});

test('the new link mark goes once any view shows the field, and hiding it again does not bring it back (Feature #413)', () => {
  const { w, tasks, rooms } = backlog();
  linkRooms(w, tasks, rooms);
  w.tableView('Task/Phone', { show: ['Rooms'] });
  assert.equal(fieldOf(w, 'Task', 'Rooms').newLink, undefined);
  assert.ok(!columns(w, 'Task').Standard.includes('Rooms'), 'only the view that was asked shows it');
  w.tableView('Task/Phone', { hide: ['Rooms'] });
  assert.equal(fieldOf(w, 'Task', 'Rooms').newLink, undefined);
});

test('a view names the links somebody took off it, and never one that arrived hidden (Feature #436)', () => {
  const { w, tasks, rooms } = backlog();
  const parked = (name) => w.tableView(`Task/${name}`).parked;
  linkRooms(w, tasks, rooms);
  w.tableView('Task/Extra', { from: 'blank' });
  assert.equal(fieldOf(w, 'Task', 'Rooms').newLink, undefined, 'the new view shows it');
  assert.equal(parked('Standard'), undefined);
  w.tableView('Task/Extra', { hide: ['Rooms'] });
  assert.deepEqual(parked('Extra'), ['Rooms']);
  w.tableView('Task/Copy', { from: 'Extra' });
  assert.deepEqual(parked('Copy'), ['Rooms'], 'a copied view keeps the choice');
  assert.deepEqual(w.applySchema(w.describeSchema()), [], 'the document still applies back unchanged');
  w.tableView('Task/Extra', { show: ['Rooms'] });
  assert.equal(parked('Extra'), undefined);
});

test('a text field turned relation and a duplicated table keep their inverse out of the views they land on (Feature #413)', () => {
  const { w, tasks, rooms } = backlog();
  w.addField(rooms, { name: 'Chore', type: 'text' });
  w.updateField(rooms.id, 'Chore', { type: 'relation', config: { targetDb: tasks.id, inverseName: 'Chore rooms' } });
  linkRooms(w, tasks, rooms);
  w.duplicateTable('Room');
  const shown = Object.values(columns(w, 'Task')).flat();
  for (const name of ['Chore rooms', 'Rooms', 'Chore rooms Copy', 'Rooms Copy']) {
    assert.ok(fieldOf(w, 'Task', name), `${name} exists`);
    assert.ok(!shown.includes(name), `${name} is in no saved view`);
    assert.equal(fieldOf(w, 'Task', name).newLink, true, name);
  }
});

test('add relation names the inverse field and the saved views that hide it, on MCP and in process (Feature #413)', () => {
  const { w, tasks } = backlog();
  const made = dispatchTool(w, 'weave_add_relation', { db: 'Room', name: 'Tasks', targetDb: 'Task', cardinality: 'many-to-many', inverseName: 'Rooms' });
  assert.equal(made.inverse.name, 'Rooms');
  assert.equal(made.hints.length, 1);
  assert.match(made.hints[0], /'Rooms' is on Task, hidden in its saved views \(Standard, Board, Phone\)/);
  const self = dispatchTool(w, 'weave_add_relation', { db: 'Task', name: 'Parent', targetDb: 'Task', inverseName: 'Subtasks' });
  assert.equal(self.hints, undefined, 'nothing was hidden, so nothing is said');
  const res = handleMcpMessage(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_add_relation', arguments: { db: 'Room', name: 'Next task', targetDb: 'Task', inverseName: 'Next in' } } }).result;
  const reply = JSON.parse(unwrapData(res.content[0].text));
  assert.match(reply.hints[0], /hidden in/, 'the compact MCP reply keeps the sentence');
  assert.ok(tasks);
});

test('a schema document carries the mark, applies back unchanged, and the trash keeps it (Feature #413)', () => {
  const { w, tasks, rooms } = backlog();
  const before = columns(w, 'Task');
  linkRooms(w, tasks, rooms);
  assert.deepEqual(w.applySchema(w.describeSchema()), [], 'an untouched document is a no-op');
  w.deleteField(rooms.id, 'Tasks');
  w.restoreField(rooms.id, 'Tasks');
  assert.deepEqual(columns(w, 'Task'), before);
  assert.equal(fieldOf(w, 'Task', 'Rooms').newLink, true);
});
