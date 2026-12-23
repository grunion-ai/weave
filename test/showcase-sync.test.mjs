import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { ROOT } from './lib/source.mjs';
import { bootAndStop } from './lib/serve-fixture.mjs';
import { seedWeaver, seedFieldShowcase, syncShowcase, showcaseHash } from '../src/weaver-seed.js';
import { tempDir } from './lib/temp.mjs';
import { syncDocumentationPresentation } from '../src/documentation-presentation.js';
import { buildPresentation } from '../src/handbook/presentation.js';

const BIN = join(ROOT, 'bin', 'weave.js');
const dir = tempDir('weave-showcase-sync-');
test.after(() => rmSync(dir, { recursive: true, force: true }));

function olderShowcase(w = new Weave()) {
  w.createSpace({ name: 'Showcase' });
  const people = w.createTable({ space: 'Showcase', name: 'People' });
  w.addField(people, { name: 'Age', type: 'number' });
  const ft = w.createTable({ space: 'Showcase', name: 'Field Types' });
  w.addField(ft, { name: 'Count', type: 'number' });
  w.addField(ft, { name: 'Weight', type: 'number' });
  w.addField(ft, { name: 'Progress', type: 'number' });
  w.addRelation(ft, { name: 'Peers', targetDb: people, cardinality: 'many-to-many', inverseName: 'Peer of' });
  w.addField(ft, { name: 'Days left', type: 'formula', config: { expression: '1' } });
  const ada = w.createEntity(people, { name: 'Ada Chen', values: { Age: 34 } });
  const leo = w.createEntity(people, { name: 'Leo Marsh', values: { Age: 41 } });
  w.createEntity(ft, { name: 'Sensor board', values: { Count: 12, Progress: 55, Peers: [ada.id, leo.id] } });
  w.createEntity(ft, { name: 'Blank row', values: {} });
  w.save();
  return w;
}
const field = (w, table, name) => w.findField(w.getTable(`Showcase/${table}`), name);
const row = (w, table, name) => w.findEntity(w.getTable(`Showcase/${table}`), name);

test('an older Showcase gains the rating, the displays and the sparklines, beside their anchors', () => {
  const w = olderShowcase();
  const r = syncShowcase(w);
  assert.equal(r.applied, true);
  for (const name of ['Fit', 'Effort', 'Love', 'Score', 'Completion', 'Load', 'Peer skill', 'Age trend', 'Delta columns', 'Wins and losses', 'Skill trend']) {
    assert.ok(field(w, 'Field Types', name), `Field Types gained ${name}`);
  }
  for (const name of ['Skill', 'Joined', 'Delta']) assert.ok(field(w, 'People', name), `People gained ${name}`);
  const ft = w.getTable('Showcase/Field Types');
  const order = ft.fieldOrder.map((id) => ft.fields[id].name);
  assert.equal(order[order.indexOf('Weight') + 1], 'Progress', 'the person\'s Progress keeps its place after Weight');
  assert.ok(order.indexOf('Age trend') > order.indexOf('Days left'), 'the sparklines sit after the formulas');
  assert.equal(row(w, 'People', 'Ada Chen').values[field(w, 'People', 'Skill').id], 5);
  assert.equal(row(w, 'Field Types', 'Sensor board').values[field(w, 'Field Types', 'Fit').id], 4);
  const sensor = w.readEntity(row(w, 'Field Types', 'Sensor board').id).fields;
  assert.ok(Array.isArray(sensor['Wins and losses']) && sensor['Wins and losses'].length === 2, 'the sparkline reads the existing Peers');
  assert.equal(w.readEntity(row(w, 'Field Types', 'Blank row').id).fields['Skill trend'], null);
});

test('the sync leaves what a person made alone: same-name fields, filled cells, the blank row', () => {
  const w = olderShowcase();
  const before = field(w, 'Field Types', 'Progress');
  syncShowcase(w);
  const after = field(w, 'Field Types', 'Progress');
  assert.equal(after.id, before.id, 'no second Progress');
  assert.equal(after.config?.display, undefined, 'the person\'s Progress is not re-dressed');
  assert.equal(row(w, 'Field Types', 'Sensor board').values[after.id], 55, 'a filled cell is never overwritten');
  assert.equal(row(w, 'Field Types', 'Sensor board').values[field(w, 'Field Types', 'Count').id], 12);
  const blank = row(w, 'Field Types', 'Blank row');
  assert.equal(blank.values[field(w, 'Field Types', 'Fit').id], undefined, 'the blank row stays blank');
});

test('the build hash makes the sync one pass per build; a workspace with no Showcase is left alone', () => {
  const w = olderShowcase();
  assert.equal(syncShowcase(w).applied, true);
  assert.equal(w.state.meta.showcaseSync, showcaseHash());
  const fields = Object.keys(w.getTable('Showcase/Field Types').fields).length;
  assert.equal(syncShowcase(w).applied, false, 'the second boot writes nothing');
  assert.equal(syncShowcase(w, { force: true }).applied, true);
  assert.equal(Object.keys(w.getTable('Showcase/Field Types').fields).length, fields, 'forcing it again adds nothing twice');
  const bare = new Weave();
  assert.equal(syncShowcase(bare).applied, false);
  assert.equal(bare.listSpaces().some((sp) => sp.name === 'Showcase'), false, 'no Showcase is created');
});

test('a fresh seed is already at the current build, and seedFieldShowcase upgrades an existing Showcase', () => {
  const fresh = seedWeaver(new Weave());
  assert.equal(fresh.state.meta.showcaseSync, showcaseHash());
  assert.equal(syncShowcase(fresh).applied, false);
  const old = olderShowcase();
  seedFieldShowcase(old);
  assert.ok(field(old, 'Field Types', 'Wins and losses'), 'the old early return no longer strands an existing Showcase');
});

test('serve brings an existing docs workspace\'s Showcase up to the current build on boot', async () => {
  const sub = mkdtempSync(join(dir, 'boot-'));
  const docsPath = join(sub, 'weave.db');
  const docs = olderShowcase(new Weave({ path: docsPath }));
  docs.state.meta.name = 'weave';
  docs.save();
  docs.store.close?.();
  const child = spawn('node', [BIN, 'serve', '--port', '0', '--data', join(sub, 'ws.db')], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WEAVE_UPDATE_CHECK: 'off' }, timeout: 300_000 });
  const log = await bootAndStop(child);
  assert.match(log, /Showcase sync: \d+ fields added/);
  const w = new Weave({ path: docsPath });
  try {
    assert.ok(field(w, 'Field Types', 'Wins and losses'));
    assert.equal(w.state.meta.showcaseSync, showcaseHash());
  } finally {
    w.store.close?.();
  }
});

const PUBLIC_SHOWCASE = ['Documents', 'Projects', 'Meetings', 'Docs', 'Notes', 'Tasks', 'Comments', 'Expenses', 'Contracts', 'Deploys', 'Approvals', 'Line Items', 'Tags', 'Activity'];
const showcaseDescription = (w) => w.listSpaces().find((sp) => sp.name === 'Showcase').description;
const showcaseTables = (w) => w.listTables(w.listSpaces().find((sp) => sp.name === 'Showcase').id).map((t) => t.name);

test('the Showcase description names every table the seeded Showcase holds, and a second boot changes nothing (Issue #1251)', () => {
  const fresh = seedWeaver(new Weave());
  const pub = seedWeaver(new Weave());
  for (const name of PUBLIC_SHOWCASE) pub.createTable({ space: 'Showcase', name });
  for (const w of [fresh, pub]) {
    const first = syncDocumentationPresentation(w);
    assert.ok(first.descriptions >= 1, 'the sync rewrote the seeded description');
    const description = showcaseDescription(w);
    for (const name of showcaseTables(w)) assert.ok(description.includes(`**${name}**`), `the Showcase description never names ${name}`);
    const again = syncDocumentationPresentation(w);
    assert.equal(again.descriptions, 0, 'the second boot rewrites nothing');
    assert.equal(again.applied, false, 'the second boot writes nothing');
    assert.equal(showcaseDescription(w), description);
  }
  assert.equal(showcaseTables(pub).length, 18);
  assert.doesNotMatch(showcaseDescription(fresh), /\*\*Contracts\*\*/, 'a fresh instance is not told about tables it lacks');
});

test('an unedited Showcase still on an earlier seeded description moves to the new one; an edited one is kept (Issue #1251)', () => {
  const showcase = buildPresentation(seedWeaver(new Weave())).spaces.find((s) => s.name === 'Showcase');
  const earlier = [showcase.previousDescription].flat();
  assert.ok(earlier.includes('Working examples of relations, workflows, computed fields, documents, and templates. Open the records to see how they connect.'));
  for (const old of [...earlier, 'A person wrote this.']) {
    const w = seedWeaver(new Weave());
    w.updateSpace('Showcase', { description: old });
    syncDocumentationPresentation(w);
    if (old === 'A person wrote this.') assert.equal(showcaseDescription(w), old);
    else assert.match(showcaseDescription(w), /\*\*Field Types\*\*/);
  }
});
