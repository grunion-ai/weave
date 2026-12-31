import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkFileDurable } from '../src/store.js';
import { tempDir } from './lib/temp.mjs';
import { withServer } from './lib/fixtures.mjs';
import { Weave } from '../src/engine.js';
import { backup, compactFiles, inspect, restore } from '../src/backup.js';

const CLI = fileURLToPath(new URL('../bin/weave.js', import.meta.url));
const A = Buffer.from('alpha '.repeat(2000));
const B = Buffer.from('bravo '.repeat(2000));
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(900, 7)]);
const SMALL = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(200, 9)]);

function stand() {
  const dir = tempDir('weave-compact-');
  const path = (id) => join(dir, 'files', id);
  const inode = (id) => statSync(path(id)).ino;
  const apart = (id) => {
    copyFileSync(path(id), `${path(id)}.copy`);
    renameSync(`${path(id)}.copy`, path(id));
  };
  const open = (name) => {
    const w = new Weave({ path: join(dir, `${name}.db`) });
    if (!w.listTables().some((t) => t.name === 'Deck')) {
      w.createSpace({ name: 'Dev' });
      w.createTable({ space: 'Dev', name: 'Deck' });
    }
    const add = (bytes, more = {}) => {
      const file = w.attachFile(w.createEntity('Deck', { name: 'row' }).id, { name: 'x.bin', bytes, ...more });
      apart(file.id);
      if (file.preview) apart(file.preview.id);
      return file;
    };
    return { w, add };
  };
  const hashes = () => Object.fromEntries(readdirSync(join(dir, 'files')).sort().map((id) => [id, createHash('sha256').update(readFileSync(path(id))).digest('hex')]));
  const inodes = () => new Set(readdirSync(join(dir, 'files')).map(inode)).size;
  return { dir, path, inode, open, apart, hashes, inodes };
}

test('a dry run counts what it would share and changes nothing', () => {
  const s = stand();
  const one = s.open('one');
  for (const bytes of [A, A, A, B]) one.add(bytes);
  const before = s.inodes();
  const r = compactFiles({ dataDir: s.dir });
  assert.equal(r.applied, false);
  assert.deepEqual([r.files, r.shared, r.bytes, r.failed], [4, 2, 2 * A.length, 0]);
  assert.deepEqual(r.groups, [{ workspaces: ['one'], files: 4, shared: 2, bytes: 2 * A.length }]);
  assert.equal(s.inodes(), before);
});

test('the pass shares equal files, keeps every byte and finds nothing to do the second time', () => {
  const s = stand();
  const one = s.open('one');
  const files = [A, A, B, A].map((bytes) => one.add(bytes));
  const picture = [one.add(PNG, { preview: { bytes: SMALL } }), one.add(PNG, { preview: { bytes: SMALL } })];
  const gone = one.add(A);
  const holder = Object.values(one.w.state.entities).find((e) => e.files?.some((f) => f.id === gone.id)).id;
  one.w.deleteEntity(holder);
  const before = s.hashes();
  const dry = compactFiles({ dataDir: s.dir });
  const r = compactFiles({ dataDir: s.dir, apply: true });
  assert.deepEqual({ ...r, applied: false }, dry, 'the dry run promised something else');
  assert.equal(r.shared, 5);
  assert.deepEqual(s.hashes(), before, 'a file changed or a name went missing');
  assert.equal(s.inodes(), 4);
  assert.equal(s.inode(files[0].id), s.inode(gone.id), 'a record in the trash is counted');
  assert.equal(s.inode(picture[0].preview.id), s.inode(picture[1].preview.id));
  assert.deepEqual([compactFiles({ dataDir: s.dir, apply: true }).shared, compactFiles({ dataDir: s.dir }).bytes], [0, 0]);
  for (const f of files) assert.equal(one.w.readFile(f.id).bytes.length, f.size);
  one.w.restoreEntity(holder);
  assert.ok(one.w.readFile(gone.id).bytes.equals(A));
});

test('a pass that stopped halfway is finished by the next one', () => {
  const s = stand();
  const one = s.open('one');
  const files = [A, A, A, A].map((bytes) => one.add(bytes));
  let left = 2;
  assert.throws(() => compactFiles({ dataDir: s.dir, apply: true, onShare: () => { if (!--left) throw new Error('stopped'); } }), /stopped/);
  assert.equal(s.inodes(), 2);
  const r = compactFiles({ dataDir: s.dir, apply: true });
  assert.deepEqual([r.shared, r.bytes, s.inodes()], [1, A.length, 1]);
  for (const f of files) assert.ok(one.w.readFile(f.id).bytes.equals(A));
});

test('equal size or name is not enough, and an empty file is left alone', () => {
  const s = stand();
  const one = s.open('one');
  one.add(A);
  one.add(B);
  one.add(Buffer.alloc(0));
  one.add(Buffer.alloc(0));
  assert.equal(A.length, B.length);
  assert.equal(compactFiles({ dataDir: s.dir, apply: true }).shared, 0);
});

test('workspaces share only when they are named together', () => {
  const s = stand();
  const [one, two, three] = ['one', 'two', 'three'].map((n) => s.open(n));
  const [a, b, c] = [one, two, three].map((x) => x.add(A));
  assert.equal(compactFiles({ dataDir: s.dir, apply: true }).shared, 0);
  const r = compactFiles({ dataDir: s.dir, apply: true, together: ['one', 'two'] });
  assert.deepEqual(r.groups.map((g) => [g.workspaces, g.shared]), [[['one', 'two'], 1], [['three'], 0]]);
  assert.equal(s.inode(a.id), s.inode(b.id));
  assert.notEqual(s.inode(a.id), s.inode(c.id));
  one.w.deleteFile(Object.values(one.w.state.entities).find((e) => e.files?.length).id, a.id);
  assert.ok(two.w.readFile(b.id).bytes.equals(A));
  assert.throws(() => compactFiles({ dataDir: s.dir, together: ['one', 'nope'] }), /No workspace 'nope'/);
  assert.throws(() => compactFiles({ dataDir: s.dir, together: ['one'] }), /two or more/);
});

test('files no record names, temp files and missing files are left as they are', () => {
  const s = stand();
  const one = s.open('one');
  const a = one.add(A);
  const lost = one.add(A);
  rmSync(s.path(lost.id));
  writeFileSync(join(s.dir, 'files', 'stray'), A);
  writeFileSync(join(s.dir, 'files', `${a.id}.x.tmp`), A);
  const before = s.hashes();
  const r = compactFiles({ dataDir: s.dir, apply: true });
  assert.deepEqual([r.files, r.shared], [1, 0]);
  assert.deepEqual(s.hashes(), before);
});

test('a workspace that cannot be read stops the pass before any change', () => {
  const s = stand();
  const one = s.open('one');
  one.add(A);
  one.add(A);
  writeFileSync(join(s.dir, 'broken.db'), Buffer.alloc(4096, 1));
  assert.throws(() => compactFiles({ dataDir: s.dir, apply: true }));
  assert.equal(s.inodes(), 2);
});

test('a file deleted while the pass runs does not come back', () => {
  const s = stand();
  const one = s.open('one');
  const files = [one.add(A), one.add(A), one.add(A)];
  const holder = (id) => Object.values(one.w.state.entities).find((e) => e.files?.some((f) => f.id === id)).id;
  let revived = null;
  compactFiles({ dataDir: s.dir, apply: true, onShare: ({ id }) => {
    if (revived) return;
    revived = id;
    const bytes = readFileSync(s.path(id));
    one.w.deleteFile(holder(id), id);
    assert.equal(existsSync(s.path(id)), false);
    writeFileSync(s.path(id), bytes);
  } });
  assert.equal(existsSync(s.path(revived)), false, 'the pass put a deleted file back');
  for (const f of files.filter((x) => x.id !== revived)) assert.ok(one.w.readFile(f.id).bytes.equals(A));
});

test('a workspace deleted while the pass runs keeps its files, and the others are still tidied', () => {
  const s = stand();
  const one = s.open('one');
  const two = s.open('two');
  const kept = [one.add(A), one.add(A)];
  const others = [two.add(B), two.add(B)];
  let revived = null;
  compactFiles({ dataDir: s.dir, apply: true, onShare: ({ id }) => {
    if (kept.some((f) => f.id === id)) {
      one.w.store.close();
      mkdirSync(join(s.dir, 'trash'));
      renameSync(join(s.dir, 'one.db'), join(s.dir, 'trash', 'one.db'));
      return;
    }
    revived = id;
    two.w.deleteFile(Object.values(two.w.state.entities).find((e) => e.files?.some((f) => f.id === id)).id, id);
    writeFileSync(s.path(id), B);
  } });
  for (const f of kept) assert.ok(readFileSync(s.path(f.id)).equals(A), 'a deleted workspace lost a file it can be brought back with');
  assert.equal(existsSync(s.path(revived)), false, 'the clean-up was skipped');
  assert.ok(two.w.readFile(others.find((f) => f.id !== revived).id).bytes.equals(B));
});

for (const [how, replace] of Object.entries({
  'a new workspace takes the name of a deleted one': (s, one) => {
    one.w.store.close();
    mkdirSync(join(s.dir, 'trash'));
    renameSync(join(s.dir, 'one.db'), join(s.dir, 'trash', 'one.db'));
    s.open('one').w.store.close();
    return join(s.dir, 'trash', 'one.db');
  },
  'a renamed workspace leaves its name to a new one': (s, one) => {
    one.w.store.close();
    renameSync(join(s.dir, 'one.db'), join(s.dir, 'renamed.db'));
    s.open('one').w.store.close();
    return join(s.dir, 'renamed.db');
  },
  'a restore replaces the workspace': (s, one, archive) => {
    one.w.store.close();
    copyFileSync(join(s.dir, 'one.db'), join(s.dir, 'set-aside'));
    execFileSync(process.execPath, ['--no-warnings', CLI, 'restore', archive, '--force', '--data', s.dir], { timeout: 60_000, env: { ...process.env, WEAVE_KEYSTORE: join(s.dir, 'none', 'keystore.json') } });
    return join(s.dir, 'set-aside');
  },
  'an import of another workspace replaces the records': (s, one) => {
    const other = new Weave({ path: join(tempDir('weave-compact-other-'), 'x.db') });
    copyFileSync(join(s.dir, 'one.db'), join(s.dir, 'set-aside'));
    one.w.importJSON(JSON.parse(JSON.stringify(other.exportJSON())));
    return join(s.dir, 'set-aside');
  },
  'an import of its own older export replaces the records': (s, one, archive, dump) => {
    copyFileSync(join(s.dir, 'one.db'), join(s.dir, 'set-aside'));
    one.w.importJSON(dump);
    return join(s.dir, 'set-aside');
  },
})) test(`the pass keeps every file it had: ${how}`, async () => {
  const s = stand();
  const one = s.open('one');
  const out = tempDir('weave-compact-out-');
  const archive = join(out, 'empty.tar');
  await backup({ dataDir: s.dir, out: archive, env: { WEAVE_KEYSTORE: join(out, 'keystore.json') } });
  const dump = JSON.parse(JSON.stringify(one.w.exportJSON()));
  const files = [one.add(A), one.add(A), one.add(A)];
  let shares = 0;
  let old = null;
  compactFiles({ dataDir: s.dir, apply: true, onShare: () => { if (++shares === 2) old = replace(s, one, archive, dump); } });
  assert.equal(shares, 2);
  assert.ok(existsSync(old));
  assert.deepEqual(inspect(join(s.dir, 'one.db')).refs, [], 'the workspace was not replaced');
  for (const f of files) assert.ok(existsSync(s.path(f.id)) && readFileSync(s.path(f.id)).equals(A), 'a file the old workspace names is gone');
});

test('files an import has landed but not yet saved on their records survive the clean-up', () => {
  const s = stand();
  const one = s.open('one');
  const files = [one.add(A), one.add(A), one.add(A)];
  const dump = JSON.parse(JSON.stringify(one.w.exportJSON()));
  let shares = 0;
  compactFiles({ dataDir: s.dir, apply: true, onShare: () => {
    if (++shares < 2) return;
    for (const e of Object.values(one.w.state.entities).filter((x) => x.files?.length)) one.w.deleteEntity(e.id, { hard: true });
    assert.deepEqual(readdirSync(join(s.dir, 'files')), []);
    const save = one.w.store.save;
    one.w.store.save = function (state, ...rest) {
      if (!state.fileBlobs) throw new Error('not saved yet');
      return save.call(this, state, ...rest);
    };
    assert.throws(() => one.w.importJSON(dump), /not saved yet/);
    one.w.store.save = save;
  } });
  assert.equal(shares, 2);
  for (const f of files) assert.ok(existsSync(s.path(f.id)) && readFileSync(s.path(f.id)).equals(A), 'the pass removed a file an import had just landed');
});

test('names a killed run left behind are counted, then removed, and an upload in flight is not', () => {
  const s = stand();
  const one = s.open('one');
  const a = one.add(A);
  const gone = one.add(B);
  const holder = Object.values(one.w.state.entities).find((e) => e.files?.some((f) => f.id === gone.id)).id;
  const left = (id) => `${s.path(id)}.${randomUUID()}.link.tmp`;
  linkSync(s.path(a.id), left(a.id));
  linkSync(s.path(gone.id), left(randomUUID()));
  one.w.deleteFile(holder, gone.id);
  const flying = `${s.path(randomUUID())}.${randomUUID()}.tmp`;
  writeFileSync(flying, B);
  const before = readdirSync(join(s.dir, 'files')).length;
  const dry = compactFiles({ dataDir: s.dir });
  assert.deepEqual([dry.leftovers, dry.shared, dry.bytes], [2, 0, B.length], 'only the second leftover is the last name of its bytes');
  assert.equal(readdirSync(join(s.dir, 'files')).length, before);
  const cli = (...args) => execFileSync(process.execPath, ['--no-warnings', CLI, 'compact-files', '--data', s.dir, ...args], { encoding: 'utf8', timeout: 60_000 });
  assert.match(cli(), /2 temporary names from a stopped run would be removed/);
  assert.match(cli('--apply'), /2 temporary names from a stopped run were removed/);
  assert.deepEqual(readdirSync(join(s.dir, 'files')).sort(), [a.id, flying.split('/').at(-1)].sort());
  assert.equal(compactFiles({ dataDir: s.dir, apply: true }).leftovers, 0);
  assert.ok(one.w.readFile(a.id).bytes.equals(A));
});

test('freed bytes count a stored copy once, when its last name moves', () => {
  const s = stand();
  const one = s.open('one');
  const [a, b, c, d, e, f] = [A, A, A, A, A, A].map((bytes) => one.add(bytes));
  linkFileDurable(s.path(a.id), s.path(b.id));
  linkFileDurable(s.path(a.id), s.path(c.id));
  linkFileDurable(s.path(a.id), s.path(f.id));
  linkFileDurable(s.path(d.id), s.path(e.id));
  linkSync(s.path(d.id), join(s.dir, 'files', 'held-elsewhere'));
  const onDisk = () => [...new Map(readdirSync(join(s.dir, 'files')).map((n) => [s.inode(n), statSync(s.path(n)).size])).values()].reduce((x, y) => x + y, 0);
  const count = () => { const r = compactFiles({ dataDir: s.dir }); return [r.shared, r.bytes]; };
  assert.deepEqual(count(), [2, 0], 'another name still holds those bytes');
  rmSync(join(s.dir, 'files', 'held-elsewhere'));
  assert.deepEqual(count(), [2, A.length]);
  const before = onDisk();
  const r = compactFiles({ dataDir: s.dir, apply: true });
  assert.equal(before - onDisk(), r.bytes);
});

test('a file the pass cannot link keeps its own copy and is counted', { skip: process.getuid?.() === 0 }, () => {
  const s = stand();
  const one = s.open('one');
  const files = [one.add(A), one.add(A)];
  chmodSync(join(s.dir, 'files'), 0o555);
  try {
    const r = compactFiles({ dataDir: s.dir, apply: true });
    assert.deepEqual([r.shared, r.bytes, r.failed], [0, 0, 1]);
  } finally { chmodSync(join(s.dir, 'files'), 0o755); }
  for (const f of files) assert.ok(one.w.readFile(f.id).bytes.equals(A));
});

test('a running server serves every file through the pass, and backup and restore carry each one', async () => {
  const s = stand();
  const one = s.open('one');
  const files = [A, A, B, B].map((bytes) => one.add(bytes));
  await withServer(one.w, async ({ base }) => {
    const get = async (f) => Buffer.from(await (await fetch(`${base}/api/files/${f.id}`)).arrayBuffer());
    execFileSync(process.execPath, ['--no-warnings', CLI, 'compact-files', '--apply', '--data', s.dir], { timeout: 60_000 });
    assert.equal(s.inodes(), 2);
    for (const [i, f] of files.entries()) assert.ok((await get(f)).equals([A, A, B, B][i]));
  });
  const out = tempDir('weave-compact-out-');
  const env = { WEAVE_KEYSTORE: join(out, 'keystore.json') };
  const made = await backup({ dataDir: s.dir, out: join(out, 'all.tar'), env });
  assert.deepEqual([made.files, made.orphans.count], [4, 0]);
  const landed = join(out, 'restored');
  mkdirSync(landed);
  await restore({ source: join(out, 'all.tar'), dataDir: landed, env });
  const back = new Weave({ path: join(landed, 'one.db') });
  for (const [i, f] of files.entries()) assert.ok(back.readFile(f.id).bytes.equals([A, A, B, B][i]));
  assert.equal(compactFiles({ dataDir: landed, apply: true }).shared, 2, 'the pass works on a restored folder');
});

test('the command prints counts, acts only with --apply and never names a file', () => {
  const s = stand();
  const one = s.open('one');
  s.open('two').add(A);
  for (const bytes of [A, A]) one.add(bytes, { name: 'private name.pdf' });
  const run = (...args) => spawnSync(process.execPath, ['--no-warnings', CLI, 'compact-files', '--data', s.dir, ...args], { encoding: 'utf8', timeout: 60_000 });
  const dry = run();
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Dry run: 1 of 3 files would share a stored copy, freeing 0\.0 MB/);
  assert.match(dry.stdout, /one: 1 of 2 files/);
  assert.match(dry.stdout, /--apply/);
  assert.doesNotMatch(dry.stdout, /private name/);
  assert.equal(s.inodes(), 3);
  assert.equal(JSON.parse(run('--json', '--together', 'one,two').stdout).shared, 2);
  assert.match(run('--apply').stdout, /^1 of 3 files now share a stored copy/);
  assert.equal(s.inodes(), 2);
});
