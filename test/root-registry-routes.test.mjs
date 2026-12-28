import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { withServer } from './lib/fixtures.mjs';

const json = async (r) => r.json();
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const patch = (url, body) => fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('registry routes stay in the requested workspace and reject foreign registry IDs', async () => {
  const root = new Weave();
  root.updateWorkspace({ name: 'root' });
  const studio = new Weave();
  studio.updateWorkspace({ name: 'studio' });
  studio.createSpace({ name: 'Dev' });
  studio.createTable({ space: 'Dev', name: 'Task' });
  await withServer(root, { workspaces: { studio } }, async ({ base }) => {
    const tablesT = studio.getTable('System/Tables');
    const spacesT = studio.getTable('System/Spaces');
    assert.equal((await post(`${base}/w/studio/api/tables/${root.getTable('System/Tables').id}/query`, {})).status, 404);
    const byName = await json(await post(`${base}/w/studio/api/tables/Tables/query`, { where: [['Name', '=', 'Task']] }));
    assert.equal(byName.total, 1);
    const byId = await json(await post(`${base}/w/studio/api/tables/${tablesT.id}/query`, {}));
    assert.ok(byId.items.some((i) => i.sysId === studio.getTable('Dev/Task').id));
    const rowId = byName.items[0].id;
    const row = await json(await fetch(`${base}/w/studio/api/entities/${rowId}`));
    assert.equal(row.sysWorkspaceId, studio.state.meta.id);
    const res = await patch(`${base}/w/studio/api/entities/${rowId}`, { Name: 'Job' });
    assert.equal(res.status, 200, await res.text());
    assert.equal(studio.getTable('Dev/Job').name, 'Job');
    assert.equal((await fetch(`${base}/w/studio/api/entities/nope`)).status, 404);
    const made = await json(await post(`${base}/w/studio/api/tables/${spacesT.id}/entities`, { name: 'Ops' }));
    assert.equal(made.sysWorkspaceId, studio.state.meta.id);
    assert.ok(studio.getSpace('Ops'));
    const rootMade = await json(await post(`${base}/api/tables/${root.getTable('System/Spaces').id}/entities`, { name: 'Wiki' }));
    assert.equal(rootMade.sysWorkspaceId, root.state.meta.id);
    studio.addField(spacesT.id, { name: 'Job · count', type: 'rollup', config: { via: studio.getTable('Dev/Job').id, aggregate: 'count' } });
    const stats = await json(await fetch(`${base}/w/studio/api/tables/${studio.getTable('Dev/Job').id}/stats`));
    assert.equal(stats.rollups[0].name, 'Job · count');
    assert.equal(stats.rollups[0].value, 0);
  });
});
