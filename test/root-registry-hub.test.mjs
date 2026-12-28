import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { createWorkspaceHub } from '../src/server.js';
import { tempDir } from './lib/temp.mjs';
import { withServer } from './lib/fixtures.mjs';

const json = async (r) => r.json();
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const patch = (url, body) => fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('hub: each workspace owns its registry and registry edits stay local', async () => {
  const root = new Weave();
  root.updateWorkspace({ name: 'root' });
  const studio = new Weave();
  studio.updateWorkspace({ name: 'studio' });
  studio.createSpace({ name: 'Dev' });
  studio.createTable({ space: 'Dev', name: 'Task' });
  await withServer(root, { workspaces: { studio } }, async ({ base }) => {
    const studioSchema = await json(await fetch(`${base}/w/studio/api/schema`));
    assert.ok(studioSchema.some(s => s.system === 'workspace'));
    assert.ok(studioSchema.some(s => s.space === 'Dev'));
    const rootSchema = await json(await fetch(`${base}/api/schema`));
    const ws = studioSchema.find((s) => s.system === 'workspace');
    assert.ok(ws.tables.find((t) => t.system === 'workspaces'), 'the root has the Workspaces table');
    const tablesT = ws.tables.find((t) => t.system === 'tables');
    assert.ok(tablesT.fields.find((f) => f.name === 'Workspace'), 'Tables carries a Workspace column');
    const rows = await json(await post(`${base}/w/studio/api/tables/${tablesT.id}/query`, { where: [['Name', '=', 'Task']] }));
    assert.equal(rows.total, 1);
    const row = await json(await fetch(`${base}/w/studio/api/entities/${rows.items[0].id}`));
    assert.equal(row.fields.Workspace?.name ?? row.fields.Workspace, 'studio');
    assert.equal(row.sysWorkspaceId, studio.state.meta.id);
    const res = await patch(`${base}/w/studio/api/entities/${row.id}`, { Name: 'Job' });
    assert.equal(res.status, 200, await res.text());
    assert.equal(studio.getTable('Dev/Job').name, 'Job');
    assert.equal(rootSchema.some(s => s.tables.some(t => t.name === 'Job' || t.name === 'Task')), false);
    assert.equal((await fetch(`${base}/api/entities/${row.id}`)).status, 404);
    const report = await json(await fetch(`${base}/w/studio/api/registry`));
    assert.deepEqual(report.problems, []);
  });
});

test('hub: adopted and created workspaces keep local registries through their lifecycle', async () => {
  const dir = tempDir('weave-rootreg-');
  try {
    const main = new Weave({ path: join(dir, 'main.db') });
    main.updateWorkspace({ name: 'main' });
    const legacy = new Weave({ path: join(dir, 'legacy.db') });
    legacy.updateWorkspace({ name: 'legacy' });
    legacy.createSpace({ name: 'Ops' });
    legacy.createTable({ space: 'Ops', name: 'Run' });
    assert.ok(legacy.getTable('System/Tables'), 'a legacy workspace minted its own registry');
    legacy.store.close?.();
    await withServer(main, async ({ base }) => {
      const list = await json(await fetch(`${base}/api/workspaces`));
      const leg = list.find((w) => w.name === 'legacy');
      assert.ok(leg, 'scan adopted the sibling');
      const legSchema = await json(await fetch(`${base}/w/${leg.id}/api/schema`));
      assert.ok(legSchema.some(s => s.space === 'Ops'));
      assert.ok(legSchema.some(s => s.system === 'workspace'));
      const wsT = main.getTable('System/Workspaces');
      const names = () => main.listEntities(wsT.id).map((e) => main.entityName(e)).sort();
      assert.deepEqual(names(), ['main']);
      const made = await json(await post(`${base}/api/workspaces`, { name: 'scratch' }));
      assert.equal(made.name, 'scratch');
      assert.deepEqual(names(), ['main']);
      const meta = await json(await fetch(`${base}/w/scratch/api/workspace`));
      assert.equal(meta.name, 'scratch');
      const scratch = list.concat(await json(await fetch(`${base}/api/workspaces`))).find((w) => w.name === 'scratch');
      const wsRow = async () => json(await fetch(`${base}/w/scratch/api/workspace`));
      await fetch(`${base}/api/workspaces/${scratch.id}`, { method: 'DELETE' });
      assert.equal((await json(await fetch(`${base}/api/workspaces`))).some(w => w.name === 'scratch'), false);
      assert.deepEqual(names(), ['main']);
      await post(`${base}/api/workspaces/${scratch.id}/restore`, {});
      assert.equal((await wsRow()).name, 'scratch');
      await fetch(`${base}/api/workspaces/${scratch.id}?hard=1`, { method: 'DELETE' });
      assert.deepEqual(names(), ['main']);
      assert.ok(readdirSync(join(dir, 'trash')).some((f) => f.startsWith('scratch-')));
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('hub: a single-member hub (the worker shape) is its own root, unchanged', () => {
  const only = new Weave();
  only.createSpace({ name: 'S' });
  const hub = createWorkspaceHub(only);
  assert.equal(hub.get(hub.defaultName), only);
  assert.equal(only.registryHost, null);
  assert.ok(only.getTable('System/Workspaces'));
});
