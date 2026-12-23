import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { tempDir } from './lib/temp.mjs';

const wf = (w) => w.getTable('System/Workflows');

function demo(path = null) {
  const w = new Weave({ path });
  w.createSpace({ name: 'Workflow Demo' });
  const t = w.createTable({ space: 'Workflow Demo', name: 'Request' });
  w.addField(t.id, { name: 'Status', type: 'workflow', config: { states: [{ name: 'New', default: true }, { name: 'Done', category: 'done' }] } });
  w.addField(t.id, { name: 'Resolved', type: 'checkbox' });
  const auto = w.createAutomation(t.id, {
    name: 'Close out on Done',
    trigger: { type: 'state-changed', field: 'Status', toState: 'Done' },
    actions: [{ type: 'set-field', field: 'Resolved', value: true }],
  });
  return { w, t, auto };
}

function spySaves(w, probe) {
  const seen = [];
  const save = w.store.save.bind(w.store);
  w.store.save = (...args) => { seen.push(probe()); return save(...args); };
  return seen;
}

test('reading the rules after another process rewrote the file never saves, even when a stamp is stale (Issue #1608)', () => {
  const dir = tempDir('weave-wfsettle-');
  try {
    const path = join(dir, 'ws.db');
    const { w, auto } = demo(path);
    const other = new Weave({ path });
    const health = other.getField(wf(other).id, 'Health');
    other.state.entities[auto.id].values[health.id] = null;
    other.store.save(other.state, { all: true, dirty: new Set([auto.id]) });
    other.store.close();
    assert.equal(w.maybeRefresh(), true, 'the reader picks up the other write');
    const saves = spySaves(w, () => true);
    assert.equal(w.listAutomations().length, 1);
    assert.equal(w.describeAutomations().length, 1);
    assert.equal(saves.length, 0, 'a lookup is a read: it must not write the data file');
    w.store.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a schema write that breaks a rule saves the settled State and Health stamps (Issue #1608)', () => {
  const { w, t, auto } = demo();
  const state = w.getField(wf(w).id, 'State');
  const broken = state.config.states.find((o) => o.name === 'Setup incomplete').id;
  const saves = spySaves(w, () => w.state.entities[auto.id].values[state.id]);
  w.deleteField(t.id, 'Resolved');
  assert.equal(saves.at(-1), broken, 'the last save carries the Setup incomplete stamp');
  const row = w.readEntity(auto.id);
  assert.equal(row.fields.State, 'Setup incomplete');
  const after = saves.length;
  w.listAutomations();
  assert.equal(saves.length, after, 'the read that follows writes nothing');
});
