import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Weave, WeaveError } from '../src/engine.js';
import { createWorkspaceHub } from '../src/server.js';
import { tempDir } from './lib/temp.mjs';

const rowNamed = (w, table, name) => w.listEntities(w.getTable(table).id).find((e) => w.entityName(e) === name);
const field = (w, table, name) => Object.values(w.getTable(table).fields).find((f) => f.name === name);

function root() {
  const r = new Weave();
  r.updateWorkspace({ name: 'root' });
  r.createSpace({ name: 'Docs' });
  r.createTable({ space: 'Docs', name: 'Guide' });
  return r;
}
function member(name = 'studio') {
  const m = new Weave();
  m.updateWorkspace({ name });
  m.createSpace({ name: 'Dev' });
  m.createTable({ space: 'Dev', name: 'Task' });
  m.addField('Dev/Task', { name: 'Cost', type: 'number' });
  return m;
}
function onDisk(dir, name) {
  const w = new Weave({ path: join(dir, `${name}.db`), name });
  w.createSpace({ name: 'Dev' });
  w.createTable({ space: 'Dev', name: 'Task' });
  w.addField('Dev/Task', { name: 'Cost', type: 'number' });
  w.createAccount({ name: `${name}-owner`, role: 'architect' });
  return w;
}

test('the root carries a Workspaces table and its own row; every registry table has a Workspace relation', () => {
  const r = root();
  const wsT = r.getTable('System/Workspaces');
  assert.equal(wsT.system, 'workspaces');
  const rows = r.listEntities(wsT.id);
  assert.deepEqual(rows.map((e) => r.entityName(e)), ['root']);
  assert.equal(rows[0].sysId, r.state.meta.id);
  for (const t of ['Spaces', 'Tables', 'Fields', 'Workflows']) {
    const f = field(r, `Workspace/${t}`, 'Workspace');
    assert.equal(f?.type, 'relation', `${t} has no Workspace relation`);
    assert.equal(f.config.targetDb, wsT.id);
    assert.ok(f.system);
  }
  const wsF = field(r, 'System/Tables', 'Workspace');
  assert.equal(rowNamed(r, 'System/Tables', 'Guide').values[wsF.id], rows[0].id);
  assert.equal(r.readEntity(rowNamed(r, 'System/Tables', 'Guide').id).sysWorkspaceId, r.state.meta.id);
});

test('a member joins the root registry: no Workspace space of its own, its structure as root rows', () => {
  const r = root();
  const m = member();
  m.joinRegistry(r);
  assert.equal(m.registryHost, r);
  assert.equal(m.state.meta.registry, 'hub');
  assert.deepEqual(m.listSpaces().map((s) => s.name), ['Dev']);
  assert.throws(() => m.getTable('System/Tables'), WeaveError);
  const wsRow = rowNamed(r, 'System/Workspaces', 'studio');
  assert.equal(wsRow.sysId, m.state.meta.id);
  const wsF = field(r, 'System/Tables', 'Workspace');
  const taskRow = rowNamed(r, 'System/Tables', 'Task');
  assert.equal(taskRow.sysId, m.getTable('Dev/Task').id);
  assert.equal(taskRow.values[wsF.id], wsRow.id);
  assert.equal(r.readEntity(taskRow.id).sysWorkspaceId, m.state.meta.id);
  const spaceF = field(r, 'System/Tables', 'Space');
  assert.equal(taskRow.values[spaceF.id], rowNamed(r, 'System/Spaces', 'Dev').id);
  const costRow = rowNamed(r, 'System/Fields', 'Cost');
  assert.equal(costRow.values[field(r, 'System/Fields', 'Table').id], taskRow.id);
  assert.equal(costRow.values[field(r, 'System/Fields', 'Workspace').id], wsRow.id);
  assert.ok(r.members.includes(m));
  assert.deepEqual(m.registryReport().problems, []);
  assert.deepEqual(r.registryReport().problems, []);
});

test('a member\'s structural verbs keep the root rows true', () => {
  const r = root();
  const m = member();
  m.joinRegistry(r);
  m.updateTable('Dev/Task', { name: 'Job', description: 'work', hiddenFields: ['Cost'] });
  const row = rowNamed(r, 'System/Tables', 'Job');
  assert.ok(row);
  assert.equal(row.values[field(r, 'System/Tables', 'Hidden Fields').id], 'Cost');
  m.addField('Dev/Job', { name: 'Due', type: 'date' });
  assert.ok(rowNamed(r, 'System/Fields', 'Due'));
  m.createSpace({ name: 'Ops' });
  assert.ok(rowNamed(r, 'System/Spaces', 'Ops'));
  m.deleteTable('Dev/Job', { hard: true });
  assert.equal(rowNamed(r, 'System/Tables', 'Job'), undefined);
  assert.equal(rowNamed(r, 'System/Fields', 'Due'), undefined);
  m.deleteSpace('Ops');
  assert.ok(rowNamed(r, 'System/Spaces', 'Ops') === undefined || r.state.entities[rowNamed(r, 'System/Spaces', 'Ops').id].deletedAt);
  assert.deepEqual(r.registryReport().problems, []);
});

test('a root row edit routes to the owning member', () => {
  const r = root();
  const m = member();
  m.joinRegistry(r);
  const row = rowNamed(r, 'System/Tables', 'Task');
  r.updateEntity(row.id, { Name: 'Job', 'Field Order': 'Cost, Name, Description, Chip, Card' });
  const t = m.getTable('Dev/Job');
  assert.equal(t.name, 'Job');
  assert.deepEqual(t.fieldOrder.map((id) => t.fields[id].name), ['Cost', 'Name', 'Description', 'Chip', 'Card']);
  const made = r.createEntity(r.getTable('System/Tables').id, { name: 'Bug', values: { Space: rowNamed(r, 'System/Spaces', 'Dev').id } });
  assert.ok(m.getTable('Dev/Bug'));
  assert.equal(made.sysId, m.getTable('Dev/Bug').id);
  const f = r.createEntity(r.getTable('System/Fields').id, { name: 'Severity', values: { Table: made.id, Definition: { type: 'text', config: {} } } });
  assert.ok(m.getField('Dev/Bug', 'Severity'));
  assert.equal(f.sysId, m.getField('Dev/Bug', 'Severity').id);
  const sp = r.createEntity(r.getTable('System/Spaces').id, { name: 'Ops', values: { Workspace: rowNamed(r, 'System/Workspaces', 'studio').id } });
  assert.ok(m.getSpace('Ops'));
  assert.equal(sp.sysId, m.getSpace('Ops').id);
  const rootSp = r.createEntity(r.getTable('System/Spaces').id, { name: 'Wiki' });
  assert.equal(rootSp.sysId, r.getSpace('Wiki').id);
  r.deleteEntity(made.id, { hard: true });
  assert.throws(() => m.getTable('Dev/Bug'), WeaveError);
  assert.deepEqual(r.registryReport().problems, []);
});

test('a legacy member tombstones its own Workspace space and carries its space rollups to the root', () => {
  const r = root();
  const m = member();
  m.createEntity('Dev/Task', { name: 'a', values: { Cost: 10 } });
  m.createEntity('Dev/Task', { name: 'b', values: { Cost: 30 } });
  const localSpaces = m.getTable('System/Spaces');
  m.addField(localSpaces.id, { name: 'Task · Cost · sum', type: 'rollup', config: { via: 'Dev/Task', targetField: 'Cost', aggregate: 'sum' } });
  assert.equal(m.tableRollups('Dev/Task')[0].value, 40);
  m.joinRegistry(r);
  const ws = Object.values(m.state.spaces).find((s) => s.system === 'workspace');
  assert.ok(ws.deletedAt, 'the legacy space is tombstoned, not purged');
  assert.ok(Object.values(m.state.tables).filter((t) => t.system).every((t) => t.deletedAt));
  assert.equal(m.listSpaces().length, 1);
  const rf = field(r, 'System/Spaces', 'Task · Cost · sum');
  assert.equal(rf?.type, 'rollup');
  assert.equal(rf.config.via, m.getTable('Dev/Task').id);
  const rolled = m.tableRollups('Dev/Task');
  assert.equal(rolled.length, 1);
  assert.equal(rolled[0].value, 40);
  r.addField(r.getTable('System/Spaces').id, { name: 'Task · count', type: 'rollup', config: { via: m.getTable('Dev/Task').id, aggregate: 'count' } });
  assert.equal(m.tableRollups('Dev/Task').find((x) => x.name === 'Task · count').value, 2);
  const devRow = rowNamed(r, 'System/Spaces', 'Dev');
  const docsRow = rowNamed(r, 'System/Spaces', 'Docs');
  assert.equal(r.readEntity(devRow.id).fields['Task · count'], 2);
  assert.equal(r.readEntity(docsRow.id).fields['Task · count'], null);
  m.deleteTable('Dev/Task', { hard: true });
  assert.equal(field(r, 'System/Spaces', 'Task · count'), undefined);
  assert.equal(field(r, 'System/Spaces', 'Task · Cost · sum'), undefined);
});

test('joining is idempotent and a re-opened member mints nothing until it hosts again', () => {
  const r = root();
  const m = member();
  m.joinRegistry(r);
  m.joinRegistry(r);
  assert.equal(r.listEntities(r.getTable('System/Workspaces').id).length, 2);
  assert.equal(r.listEntities(r.getTable('System/Tables').id).filter((e) => r.entityName(e) === 'Task').length, 1);
  const again = new Weave();
  again.importJSON(m.exportJSON());
  assert.equal(again.state.meta.registry, 'hub');
  assert.deepEqual(again.listSpaces().map((s) => s.name), ['Dev']);
  again.hostRegistry();
  assert.equal(again.state.meta.registry, undefined);
  assert.ok(again.getTable('System/Tables'));
  assert.ok(rowNamed(again, 'System/Tables', 'Task'));
});

const subjects = (w) => {
  const ids = new Set([w.state.meta.id, ...Object.keys(w.state.spaces), ...Object.keys(w.state.meta.accounts ?? {})]);
  for (const t of Object.values(w.state.tables)) {
    ids.add(t.id);
    for (const id of Object.keys(t.fields)) ids.add(id);
    for (const v of t.tableViews ?? []) ids.add(v.id);
  }
  return ids;
};

const leftovers = (r, ids) => Object.values(r.state.entities)
  .filter((row) => !row.deletedAt && r.state.tables[row.dbId]?.system && ids.has(row.sysId))
  .map((row) => `${r.state.tables[row.dbId].system}:${r.entityName(row)}`);

test('a hard workspace delete leaves no live row for that workspace in the default workspace registry', () => {
  const dir = tempDir('weave-hard-delete-');
  const r = onDisk(dir, 'root');
  const studio = onDisk(dir, 'studio');
  const ids = subjects(studio);
  const hub = createWorkspaceHub(r, { workspaces: { studio } });
  hub.remove('studio', { hard: true });
  assert.equal(hub.get('studio'), null);
  assert.deepEqual(r.members, []);
  assert.deepEqual(leftovers(r, ids), []);
  assert.deepEqual(r.registryReport().problems, []);
});

test('a hard delete of a workspace migrated out of the legacy hub registry leaves no live row for it in the root', () => {
  const dir = tempDir('weave-hard-delete-legacy-');
  const r = onDisk(dir, 'root');
  const studio = onDisk(dir, 'studio');
  studio.joinRegistry(r);
  const ids = subjects(studio);
  assert.ok(leftovers(r, ids).length, 'the legacy join put the member\'s structure in the root');
  const hub = createWorkspaceHub(r, { workspaces: { studio } });
  assert.equal(studio.registryHost, null);
  hub.remove('studio', { hard: true });
  assert.equal(hub.get('studio'), null);
  assert.deepEqual(r.members, []);
  assert.deepEqual(leftovers(r, ids), []);
  assert.deepEqual(r.registryReport().problems, []);
});

const stranded = () => {
  const r = root();
  const m = member();
  m.joinRegistry(r);
  r.members = [];
  m.registryHost = null;
  return { r, m };
};

test('a registry row left behind by a workspace outside the registry is a problem', () => {
  const { r } = stranded();
  const problems = r.registryReport().problems;
  assert.equal(problems.find((p) => p.kind === 'space' && p.name === 'Dev')?.problem, 'row belongs to another workspace');
  assert.equal(problems.find((p) => p.kind === 'table' && p.name === 'Task')?.problem, 'row belongs to another workspace');
  assert.deepEqual(problems.filter((p) => ['Docs', 'Guide', 'System'].includes(p.name)), []);
  assert.ok(problems.every((p) => p.rowId));
});

test('the registry repair drops the stranded rows and keeps the host\'s own spaces and their tables', () => {
  const { r } = stranded();
  const docsId = rowNamed(r, 'System/Spaces', 'Docs').id;
  assert.deepEqual(r.rebuildRegistry().remaining, []);
  assert.equal(rowNamed(r, 'System/Spaces', 'Dev'), undefined);
  assert.equal(rowNamed(r, 'System/Tables', 'Task'), undefined);
  assert.equal(rowNamed(r, 'System/Fields', 'Cost'), undefined);
  assert.equal(rowNamed(r, 'System/Spaces', 'Docs').id, docsId);
  assert.equal(rowNamed(r, 'System/Tables', 'Guide').values[field(r, 'System/Tables', 'Space').id], docsId);
  assert.deepEqual(r.registryReport().problems, []);
});

test('a member reading the hub registry does not call the host\'s own rows foreign', () => {
  const r = root();
  const m = member();
  m.joinRegistry(r);
  assert.deepEqual(m.registryReport().problems, []);
});
