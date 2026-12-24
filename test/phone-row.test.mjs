import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../public/phone-row.js';
import { Weave } from '../src/engine.js';
import { TOOLS, dispatchTool } from '../src/mcp.js';
import { tempDir } from './lib/temp.mjs';
import { withServer } from './lib/fixtures.mjs';

const PR = globalThis.weavePhoneRow;
const FIELDS = [
  { name: 'Name', type: 'text', role: 'name' },
  { name: 'Description', type: 'document' },
  { name: 'Status', type: 'workflow' },
  { name: 'Severity', type: 'select' },
  { name: 'Symptom', type: 'multiselect' },
  { name: 'Card', type: 'view' },
  { name: 'Due', type: 'date' },
];

function issues() {
  const w = new Weave();
  w.createSpace({ name: 'Development' });
  const t = w.createTable({ space: 'Development', name: 'Issue' });
  w.addField(t.id, { name: 'Status', type: 'workflow', config: { states: [{ name: 'Open', category: 'not-started', default: true }, { name: 'Fixed', category: 'done' }] } });
  w.addField(t.id, { name: 'Severity', type: 'select', config: { options: ['Low', 'High'] } });
  w.addField(t.id, { name: 'Symptom', type: 'multiselect', config: { options: ['Slow', 'Error'] } });
  w.addField(t.id, { name: 'Due', type: 'date' });
  return w;
}

test('a view nobody set has no lead: the first workflow field opens the chip line, then the other columns, long-form types off (Feature #413)', () => {
  assert.deepEqual(PR.defaults(FIELDS, ['Name', 'Description', 'Severity', 'Status', 'Symptom', 'Card']),
    { lead: null, chips: ['Status', 'Severity', 'Symptom'], labels: false, wrap: false });
  assert.deepEqual(PR.defaults(FIELDS.filter((f) => f.type !== 'workflow'), ['Name', 'Severity']), { lead: null, chips: ['Severity'], labels: false, wrap: false }, 'no workflow, just the columns');
  assert.deepEqual(PR.defaults(FIELDS, ['Due', 'Severity']).chips, ['Status', 'Due', 'Severity'], 'the state shows on a phone even as a hidden column, and the rest follow the desktop column order');
});

test('a saved phone row wins over the defaults, and names the table no longer has drop out', () => {
  const cfg = PR.resolve(FIELDS, ['Severity'], { lead: 'Severity', chips: ['Due', 'Gone', 'Severity', 'Name', 'Due'], wrap: true });
  assert.deepEqual(cfg, { lead: 'Severity', chips: ['Due'], labels: false, wrap: true });
  assert.equal(PR.resolve(FIELDS, [], { lead: 'Gone', chips: [] }).lead, null);
});

test('every field but the name takes one slot: lead, chips in drag order, then off', () => {
  const cfg = { lead: 'Status', chips: ['Symptom', 'Severity'], labels: false, wrap: false };
  assert.deepEqual(PR.rows(FIELDS, cfg).map((r) => `${r.name}:${r.slot}`),
    ['Status:lead', 'Symptom:chips', 'Severity:chips', 'Description:off', 'Card:off', 'Due:off']);
});

test('setting a slot moves the field, one lead at a time, and chips reorder by drag', () => {
  let cfg = { lead: 'Status', chips: ['Severity'], labels: false, wrap: false };
  cfg = PR.setSlot(cfg, 'Severity', 'lead');
  assert.deepEqual([cfg.lead, cfg.chips], ['Severity', []], 'the old lead goes off');
  cfg = PR.setSlot(cfg, 'Status', 'chips');
  cfg = PR.setSlot(cfg, 'Due', 'chips');
  assert.deepEqual(cfg.chips, ['Status', 'Due']);
  cfg = PR.moveChip(cfg, 'Due', 0);
  assert.deepEqual(cfg.chips, ['Due', 'Status']);
  cfg = PR.setSlot(cfg, 'Severity', 'off');
  assert.equal(cfg.lead, null);
  assert.throws(() => PR.setSlot(cfg, 'Due', 'middle'), /lead, chips or off/);
});

test('a tap on a phone chip picks, flips, dates or types by field type, and anything else opens the row', () => {
  for (const t of ['workflow', 'select', 'multiselect', 'relation']) assert.equal(PR.tapAction(t), 'picker', t);
  for (const t of ['checkbox', 'toggle']) assert.equal(PR.tapAction(t), 'toggle', t);
  assert.equal(PR.tapAction('date'), 'date');
  for (const t of ['number', 'text', 'url', 'email']) assert.equal(PR.tapAction(t), 'value', t);
  for (const t of ['rating', 'daterange', 'attachments', 'formula', 'lookup', 'rollup', 'document', 'view', 'key', 'field']) assert.equal(PR.tapAction(t), null, t);
});

test('phoneRow is a view setting: absent until written, merged key by key, null clears it', () => {
  const w = issues();
  assert.equal(w.tableView('Issue/Standard').phoneRow, undefined);
  const v = w.tableView('Issue/Standard', { phoneRow: { chips: ['Symptom', 'Severity'] } });
  assert.deepEqual(v.phoneRow, { lead: null, chips: ['Symptom', 'Severity'] }, 'an unnamed key keeps its default');
  assert.deepEqual(w.tableView('Issue/Standard', { phoneRow: { lead: 'Status' } }).phoneRow, { lead: 'Status', chips: ['Symptom', 'Severity'] }, 'a view can still save a lead of its own');
  assert.deepEqual(w.tableView('Issue/Standard', { phoneRow: { labels: true } }).phoneRow, { lead: 'Status', chips: ['Symptom', 'Severity'], labels: true });
  assert.deepEqual(w.tableView('Issue/Standard', { phoneRow: { lead: null, wrap: true } }).phoneRow, { lead: null, chips: ['Symptom', 'Severity'], labels: true, wrap: true });
  assert.deepEqual(w.tableView('Issue/Copy', { from: 'Standard' }).phoneRow.chips, ['Symptom', 'Severity'], 'a copied view keeps it');
  w.tableView('Issue/Standard', { show: ['Due'] });
  assert.deepEqual(w.tableView('Issue/Standard').phoneRow.chips, ['Symptom', 'Severity'], 'the desktop columns never move it');
  assert.equal(w.tableView('Issue/Standard', { phoneRow: null }).phoneRow, undefined);
});

test('phoneRow refuses the name field, unknown fields, duplicates and stray keys, and leaves the view as it was', () => {
  const w = issues();
  w.tableView('Issue/Standard', { phoneRow: { chips: ['Severity'] } });
  assert.throws(() => w.tableView('Issue/Standard', { phoneRow: { chips: ['Name'] } }), /line one/);
  assert.throws(() => w.tableView('Issue/Standard', { phoneRow: { lead: 'Nope' } }), /Nope/);
  assert.throws(() => w.tableView('Issue/Standard', { phoneRow: { chips: ['Severity', 'severity'] } }), /once/);
  assert.throws(() => w.tableView('Issue/Standard', { phoneRow: { lead: 'Severity', chips: ['Severity'] } }), /lead or a chip/);
  assert.throws(() => w.tableView('Issue/Standard', { phoneRow: { colour: 'red' } }), /lead, chips, labels, wrap/);
  assert.throws(() => w.tableView('Issue/Standard', { phoneRow: { labels: 'yes' } }), /true or false/);
  assert.throws(() => w.tableView('Issue/Standard', { phoneRow: ['Severity'] }), /lead, chips, labels, wrap/);
  assert.deepEqual(w.tableView('Issue/Standard').phoneRow, { lead: null, chips: ['Severity'] });
});

test('phoneRow follows a renamed field and drops a deleted one', () => {
  const w = issues();
  w.tableView('Issue/Standard', { phoneRow: { chips: ['Severity', 'Due'] } });
  const t = w.findTable('Issue');
  w.updateField(t.id, 'Severity', { name: 'Priority' });
  w.deleteField(t.id, 'Due');
  assert.deepEqual(w.tableView('Issue/Standard').phoneRow.chips, ['Priority']);
});

test('describeSchema carries phoneRow, applySchema round-trips it, export/import keeps it', () => {
  const w = issues();
  w.tableView('Issue/Standard', { phoneRow: { chips: ['Severity'], wrap: true } });
  const doc = w.describeSchema();
  const t = doc.flatMap((s) => s.tables).find((x) => x.name === 'Issue');
  assert.deepEqual(t.views[0].phoneRow, { lead: null, chips: ['Severity'], wrap: true });
  assert.deepEqual(w.applySchema(doc), [], 'an untouched document is a no-op');
  t.views[0].phoneRow = { lead: 'Severity', chips: ['Symptom'] };
  w.applySchema(doc);
  assert.deepEqual(w.tableView('Issue/Standard').phoneRow, { lead: 'Severity', chips: ['Symptom'] }, 'the document replaces it whole');
  delete t.views[0].phoneRow;
  w.applySchema(doc);
  assert.equal(w.tableView('Issue/Standard').phoneRow, undefined, 'a document without it is the default');
  w.tableView('Issue/Standard', { phoneRow: { chips: ['Due'] } });
  const w2 = new Weave();
  w2.importJSON(w.exportJSON());
  assert.deepEqual(w2.tableView('Issue/Standard').phoneRow.chips, ['Due']);
});

test('MCP, REST and CLI speak phoneRow by name', async () => {
  const w = issues();
  assert.deepEqual(dispatchTool(w, 'weave_table_view', { view: 'Issue/Standard', phoneRow: { chips: ['Severity'] } }).phoneRow.chips, ['Severity']);
  const tool = TOOLS.find((x) => x.name === 'weave_table_view');
  assert.ok(tool.inputSchema.properties.phoneRow, 'the key is in the schema');
  assert.match(tool.description, /phoneRow/);
  await withServer(w, async ({ base }) => {
    const res = await fetch(`${base}/api/tables/Issue/views/Standard`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phoneRow: { lead: 'Severity' } }),
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).phoneRow.lead, 'Severity');
  });
  const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'weave.js');
  const dir = tempDir('weave-phone-row-');
  const data = join(dir, 'ws.db');
  const cli = (...args) => JSON.parse(execFileSync('node', [BIN, ...args, '--data', data], { encoding: 'utf8' }));
  try {
    cli('space', 'create', 'Dev');
    cli('table', 'create', 'Dev', 'Task');
    cli('field', 'add', 'Task', 'Size', 'select', '--config', '{"options":["S","M"]}');
    assert.deepEqual(cli('table', 'view', 'Task/Standard', '--phone-row', '{"chips":["Size"],"labels":true}').phoneRow, { lead: null, chips: ['Size'], labels: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });
const size = (b) => [b.right - b.left, b.bottom - b.top];
const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;

test('a phone row gives the state mark and each chip a 44 px hit box that keeps its drawn pill and splits every gap at its midpoint (Issue #1032)', () => {
  const row = box(14, 140, 339, 88);
  const lead = box(28, 152, 49, 20), link = box(85, 152, 30, 20), name = box(123, 152, 216, 20);
  const sev = box(66, 198, 44, 24), ms = box(116, 198, 42, 24);
  const rects = [lead, sev, ms, link, name];
  const boxes = PR.hitBoxes(row, rects);
  assert.equal(PR.HIT, 44);
  for (const [i, b] of boxes.entries()) {
    const r = rects[i];
    assert.ok(b.left <= r.left && b.right >= r.right && b.top <= r.top && b.bottom >= r.bottom, `box ${i} keeps its pill`);
    assert.ok(b.left >= row.left && b.right <= row.right && b.top >= row.top && b.bottom <= row.bottom, `box ${i} stays in its row`);
    for (const o of boxes.slice(i + 1)) assert.ok(apart(b, o), `box ${i} overlaps no other box`);
  }
  for (const i of [0, 1, 2]) for (const side of size(boxes[i])) assert.ok(side >= 44, `mark ${i} is ${size(boxes[i]).join('x')}`);
  assert.equal(boxes[0].right, 81, 'the state mark owns its half of the 8 px gap before the #id');
  assert.equal(boxes[3].left, 81, 'and the #id owns the other half');
  assert.equal(boxes[1].right, 113, 'two chips split their 6 px gap');
  assert.equal(boxes[0].bottom, 184, 'the state band ends where the chip band starts');
  assert.equal(boxes[1].top, 184);
});

test('a phone row too short for two 44 px bands splits the gap between the state mark and the chip line at its midpoint (Issue #1032)', () => {
  const row = box(0, 0, 339, 68);
  const [lead, chip] = PR.hitBoxes(row, [box(14, 12, 49, 20), box(52, 38, 44, 24)]);
  assert.equal(lead.top, 0);
  assert.equal(lead.bottom, 35);
  assert.equal(chip.top, 35);
  assert.equal(chip.bottom, 68);
});

test('a phone chip beside a two-line name splits across, so the chip keeps its full height (Issue #1032)', () => {
  const row = box(0, 0, 339, 88);
  const [chip, name] = PR.hitBoxes(row, [box(102, 58, 42, 24), box(144, 12, 181, 40)]);
  assert.deepEqual(size(chip), [chip.right - chip.left, 44]);
  assert.equal(chip.right, 144);
  assert.equal(name.left, 144);
});
