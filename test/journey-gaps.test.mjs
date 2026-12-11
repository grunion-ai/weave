import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogPaths, gaps, normalise } from '../scripts/journey-gaps.mjs';
import { STATES } from './lib/states.mjs';
import { tempDir } from './lib/temp.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TABLE = '7f3c2a10-4b5e-4c8d-9a1b-2c3d4e5f6a7b';
const ROW = 'e75eebc7-262f-4d5e-924d-aa3325cd02d1';

test('normalise drops the origin, the workspace prefix and every id, and reads the hash route', () => {
  assert.equal(normalise(`https://weave.grunion.ai/w/weave/#/table/${TABLE}?e=${ROW}`), '/table/:id?e=:id');
  assert.equal(normalise(`https://weave.grunion.ai/w/weave/#/table/${TABLE}/view/Board`), '/table/:id/view/:id');
  assert.equal(normalise(`#/entity/${ROW}`), '/entity/:id');
  assert.equal(normalise('https://weave.grunion.ai/w/weave/'), '/');
  assert.equal(normalise('https://weave.grunion.ai/w/weave/#/'), '/');
  assert.equal(normalise('/start?plan=team'), '/start');
  assert.equal(normalise(`/f/${ROW}`), '/f/:id');
  assert.equal(normalise('#/settings'), '/settings');
});

test('a sequence that matches a catalog journey after id normalisation is no gap; the one that does not comes back with its count', () => {
  const catalog = [
    { name: 'open-table', path: ['/', '/table/:id'] },
    { name: 'settings', path: ['/settings'] },
  ];
  const paths = [
    { steps: ['https://weave.grunion.ai/w/weave/#/', `https://weave.grunion.ai/w/weave/#/table/${TABLE}`], count: 40 },
    { steps: [`#/table/${TABLE}`, '#/trash'], count: 7 },
  ];
  assert.deepEqual(gaps(paths, catalog), [{ steps: ['/table/:id', '/trash'], count: 7 }]);
});

test('gaps merges sequences that normalise alike, collapses repeated steps, matches a run inside a longer journey, and ranks by count', () => {
  const catalog = [{ name: 'switch-view', path: ['/table/:id', '/table/:id/view/:id', '/table/:id'] }];
  const paths = [
    { steps: [`#/table/${TABLE}`, `#/table/${TABLE}/view/Board`], count: 30 },
    { steps: ['#/map'], count: 3 },
    { steps: [`#/entity/${ROW}`, '#/map'], count: 5 },
    { steps: [`#/entity/${TABLE}`, `#/entity/${TABLE}`, '#/map'], count: 4 },
    { steps: ['#/trash'], count: 12 },
  ];
  assert.deepEqual(gaps(paths, catalog), [
    { steps: ['/trash'], count: 12 },
    { steps: ['/entity/:id', '/map'], count: 9 },
    { steps: ['/map'], count: 3 },
  ]);
});

test('every journey in the state catalog names the route path it walks, and every state route is in the catalog paths', () => {
  const journeys = STATES.filter((s) => s.open === 'journey');
  assert.ok(journeys.length > 0);
  for (const j of journeys) {
    assert.ok(Array.isArray(j.path) && j.path.length > 0, `${j.name} has no path`);
    for (const step of j.path) assert.equal(normalise(step), step, `${j.name} path step ${step} is not normalised`);
  }
  const paths = catalogPaths(STATES).map((c) => c.path.join(' > '));
  for (const want of ['/ > /table/:id', '/table/:id?e=:id', '/settings', '/trash', '/table/:id/view/:id', '/entity/:id', '/start', '/f/:id']) {
    assert.ok(paths.includes(want), `catalog paths miss ${want}`);
  }
});

test('the CLI reads a paths export and prints the unmatched sequences ranked by count', () => {
  const dir = tempDir('journey-gaps');
  const file = join(dir, 'paths.json');
  writeFileSync(file, JSON.stringify([
    { steps: ['#/', `#/table/${TABLE}`], count: 40 },
    { steps: ['#/activity', '#/zzz-new-surface'], count: 2 },
    { steps: ['#/zzz-new-surface'], count: 9 },
  ]));
  const out = execFileSync(process.execPath, [join(ROOT, 'scripts/journey-gaps.mjs'), file], { encoding: 'utf8' });
  assert.deepEqual(out.trim().split('\n'), ['9\t/zzz-new-surface', '2\t/activity > /zzz-new-surface']);
});
