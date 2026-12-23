import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { tempDir } from './lib/temp.mjs';

const FIXTURE = new URL('./fixtures/system-registry.json', import.meta.url);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function registrySnapshot(w) {
  const s = w.state;
  const label = new Map([[s.meta.id, 'workspace']]);
  for (const sp of Object.values(s.spaces)) label.set(sp.id, `space:${sp.name}`);
  for (const t of Object.values(s.tables)) {
    label.set(t.id, `table:${t.name}`);
    for (const f of Object.values(t.fields)) label.set(f.id, `field:${t.name}.${f.name}`);
    for (const v of t.tableViews ?? []) label.set(v.id, `view:${t.name}.${v.name}`);
  }
  const nameOf = (e) => Object.values(e.values).find((v, i) => i === 0 && typeof v === 'string');
  for (const e of Object.values(s.entities)) label.set(e.id, `row:${s.tables[e.dbId]?.name}:${label.get(e.sysId) ?? e.sysId ?? nameOf(e)}`);
  let n = 0;
  const scrub = (x) => {
    if (typeof x === 'string') {
      if (ISO.test(x)) return '<time>';
      if (!UUID.test(x)) return x;
      if (!label.has(x)) label.set(x, `id#${++n}`);
      return label.get(x);
    }
    if (Array.isArray(x)) return x.map(scrub);
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [scrub(k), scrub(v)]));
    return x;
  };
  const tables = Object.values(s.tables).filter((t) => t.system).map((t) => ({
    name: t.name, system: t.system, description: t.description, icon: t.icon, space: label.get(t.spaceId),
    publicIdCounter: t.publicIdCounter, workflowPanel: !!t.workflowPanel,
    fields: t.fieldOrder.map((id) => t.fields[id]).filter(Boolean).map((f) => ({ name: f.name, type: f.type, system: !!f.system, config: f.config })),
    unordered: Object.values(t.fields).filter((f) => !t.fieldOrder.includes(f.id)).map((f) => f.name).sort(),
    views: t.tableViews,
    rows: Object.values(s.entities).filter((e) => e.dbId === t.id).map((e) => ({
      row: label.get(e.id), sysId: e.sysId ?? null, deleted: !!e.deletedAt,
      values: Object.fromEntries(Object.entries(e.values).map(([k, v]) => [label.get(k) ?? k, v]).sort(([a], [b]) => a.localeCompare(b))),
    })).sort((a, b) => a.row.localeCompare(b.row)),
  }));
  return scrub({ spaces: Object.values(s.spaces).map(({ name, icon, system, description }) => ({ name, icon, system, description })), tables });
}

test('a fresh workspace builds the same system registry as before the bootstrap was batched (Issue #1628)', () => {
  const got = registrySnapshot(new Weave());
  if (process.env.WEAVE_WRITE_REGISTRY_FIXTURE) writeFileSync(FIXTURE, JSON.stringify(got, null, 1) + '\n');
  const want = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  assert.deepEqual(got, want, 'set WEAVE_WRITE_REGISTRY_FIXTURE=1 only when the system registry is meant to change');
});

test('a file-backed workspace reopens with the registry it was built with (Issue #1628)', () => {
  const path = join(tempDir('weave-bootstrap-'), 'w.db');
  const first = registrySnapshot(new Weave({ path }));
  assert.deepEqual(registrySnapshot(new Weave({ path })), first);
});

test('a fresh registry needs no further sync once built (Issue #1628)', () => {
  const w = new Weave();
  const before = JSON.stringify(registrySnapshot(w));
  w.syncRegistry();
  assert.equal(JSON.stringify(registrySnapshot(w)), before);
});

test('building the system registry syncs each registry row a bounded number of times (Issue #1628)', () => {
  const update = Weave.prototype.updateEntity;
  let updates = 0;
  Weave.prototype.updateEntity = function (...a) { updates++; return update.apply(this, a); };
  let w;
  try { w = new Weave(); } finally { Weave.prototype.updateEntity = update; }
  const systemTables = Object.values(w.state.tables).filter((t) => t.system).length;
  assert.ok(updates <= systemTables, `registry row updates during construction: ${updates}, system tables: ${systemTables}`);
});

test('a file-backed construction writes the store once (Issue #1628)', () => {
  const proto = Object.getPrototypeOf(new Weave().store);
  const orig = proto.save;
  let writes = 0;
  proto.save = function (...a) { writes++; return orig.apply(this, a); };
  try { new Weave({ path: join(tempDir('weave-bootstrap-'), 'w.db') }); } finally { proto.save = orig; }
  assert.equal(writes, 1);
});
