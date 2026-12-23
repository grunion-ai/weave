import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store, DOC_REVISION_CAP } from '../src/store.js';
import { tempDir } from './lib/temp.mjs';

const ROOT = join(import.meta.dirname, '..');
const plain = (v) => (Array.isArray(v) ? v.map(plain) : v && { ...v });
const UNDO_CAP = Number(readFileSync(join(ROOT, 'src/store.js'), 'utf8').match(/const UNDO_CAP = (\d+)/)[1]);

test('src/store.js keeps no in-memory twin of the logs (Issue #1664)', () => {
  const src = readFileSync(join(ROOT, 'src/store.js'), 'utf8');
  assert.deepEqual(src.match(/#mem\w*/g) ?? [], [], 'a pathless Store uses SQLite :memory:, never hand-written arrays');
});

const kinds = {
  pathless: () => new Store(null),
  'temp file': () => {
    const s = new Store(join(tempDir('weave-store-'), 'ws.db'));
    s.load();
    return s;
  },
};

for (const [kind, make] of Object.entries(kinds)) {
  test(`${kind} Store: undo keeps UNDO_CAP entries per actor (Issue #1664)`, () => {
    const s = make();
    for (let i = 0; i < UNDO_CAP + 5; i++) s.pushUndo({ actor: 'a', n: i });
    s.pushUndo({ actor: 'b', n: 0 });
    s.pushUndo({ n: 'anon' });
    const mine = s.listUndo({ actor: 'a', limit: UNDO_CAP + 10 });
    assert.equal(mine.length, UNDO_CAP);
    assert.equal(mine[0].n, UNDO_CAP + 4);
    assert.equal(mine.at(-1).n, 5);
    assert.deepEqual(s.listUndo({ actor: 'b' }), [{ actor: 'b', n: 0 }]);
    assert.deepEqual(s.popUndo(), { n: 'anon' });
    assert.equal(s.popUndo(), null);
    assert.equal(s.popUndo('a').n, UNDO_CAP + 4);
    assert.equal(s.listUndo({ actor: 'a', limit: 2 })[0].n, UNDO_CAP + 3);
    s.close();
  });

  test(`${kind} Store: doc revisions keep DOC_REVISION_CAP per record and field (Issue #1664)`, () => {
    const s = make();
    let last;
    for (let i = 0; i < DOC_REVISION_CAP + 3; i++) last = s.pushDocRevision({ entityId: 'e1', fieldId: 'f', at: `t${i}`, actor: 'k', text: `v${i}` });
    const other = s.pushDocRevision({ entityId: 'e1', fieldId: 'g', at: 't', text: 'other', restoredFrom: 7 });
    const list = s.listDocRevisions('e1', 'f', { limit: DOC_REVISION_CAP + 10 });
    assert.equal(list.length, DOC_REVISION_CAP);
    assert.deepEqual(plain(list[0]), { seq: last.seq, at: `t${DOC_REVISION_CAP + 2}`, actor: 'k', len: String(`v${DOC_REVISION_CAP + 2}`).length, restoredFrom: null });
    assert.deepEqual(plain(s.listDocRevisions('e1', 'g')), [{ seq: other.seq, at: 't', actor: null, len: 5, restoredFrom: 7 }]);
    s.replaceDocRevision(last.seq, { at: 'later', text: 'replaced' });
    assert.deepEqual(plain(s.getDocRevision('e1', 'f', last.seq)), { seq: last.seq, at: 'later', actor: 'k', len: 8, restoredFrom: null, text: 'replaced' });
    assert.equal(s.getDocRevision('e1', 'g', last.seq), null);
    s.deleteDocRevisions('e1');
    assert.deepEqual(s.listDocRevisions('e1', 'f'), []);
    assert.deepEqual(s.listDocRevisions('e1', 'g'), []);
    s.close();
  });

  test(`${kind} Store: audit lists newest first with limit -1, offset, actions and setAuditDetail (Issue #1664)`, () => {
    const s = make();
    for (let i = 1; i <= 5; i++) s.audit({ at: `t${i}`, actor: 'k', action: i % 2 ? 'odd' : 'even', detail: { i } });
    const all = s.listAudit({ limit: -1 });
    assert.deepEqual(all.map((r) => r.detail.i), [5, 4, 3, 2, 1]);
    assert.deepEqual(Object.keys(all[0]).sort(), ['action', 'actor', 'at', 'detail', 'seq']);
    assert.deepEqual(s.listAudit({ limit: 2, offset: 1 }).map((r) => r.detail.i), [4, 3]);
    assert.deepEqual(s.listAudit({ limit: -1, offset: 3 }).map((r) => r.detail.i), [2, 1]);
    assert.deepEqual(s.listAudit({ actions: ['even'] }).map((r) => r.detail.i), [4, 2]);
    s.setAuditDetail(all[0].seq, { i: 50, note: 'x' });
    assert.deepEqual(s.listAudit({ limit: 1 })[0].detail, { i: 50, note: 'x' });
    s.close();
  });

  test(`${kind} Store: file storage upserts and deletes (Issue #1664)`, () => {
    const s = make();
    assert.equal(s.getFileStorage('f1'), null);
    s.setFileStorage('f1', { at: 't1', json: '{"a":1}' });
    s.setFileStorage('f1', { at: 't2', json: '{"a":2}' });
    assert.deepEqual(plain(s.getFileStorage('f1')), { at: 't2', json: '{"a":2}' });
    s.deleteFileStorage('f1');
    assert.equal(s.getFileStorage('f1'), null);
    s.close();
  });
}

test('a pathless Store still has no write-behind (Issue #1664)', () => {
  const s = new Store(null);
  s.audit({ at: 't', actor: 'k', action: 'x' });
  assert.equal(s.load(), null);
  assert.equal(s.save({ spaces: {}, tables: {}, entities: {}, automations: {} }), undefined);
  assert.equal(s.changedExternally(), false);
  assert.equal(s.reload(), null);
  assert.equal(s.maxPublicId('t'), 0);
  assert.equal(s.sizeBytes(), null);
  assert.equal(s.batch(() => 7), 7);
  s.close();
});
