import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Weave, WeaveError } from '../src/engine.js';
import { dispatchTool } from '../src/mcp.js';
import { writeFileDurable } from '../src/store.js';
import { tempDir } from './lib/temp.mjs';
import { withServer } from './lib/fixtures.mjs';

const CLI = fileURLToPath(new URL('../bin/weave.js', import.meta.url));

function tmp() {
  return tempDir('weave-blobs-');
}

function seed(w) {
  w.createSpace({ name: 'Dev' });
  w.createTable({ space: 'Dev', name: 'Deck' });
  w.addField('Deck', { name: 'Slides', type: 'attachments' });
  const e = w.createEntity('Deck', { name: 'Q3' });
  const file = w.attachToField(e.id, 'Slides', {
    name: 'c-json-editor.html', mime: 'text/html', bytes: Buffer.from('<h1>deck</h1>'),
  });
  return { entity: e.id, file: file.id };
}

test('a file-backed export carries the blob bytes', () => {
  const w = new Weave({ path: join(tmp(), 'ws.db') });
  const { file } = seed(w);
  const dump = w.exportJSON();
  assert.equal(dump.fileBlobs?.[file], Buffer.from('<h1>deck</h1>').toString('base64'),
    'the dump names the file but does not carry it');
});

test('export → import into a fresh data dir keeps the file readable', () => {
  const src = new Weave({ path: join(tmp(), 'src.db') });
  const { file } = seed(src);
  const dump = JSON.parse(JSON.stringify(src.exportJSON()));

  const dir = tmp();
  const dst = new Weave({ path: join(dir, 'dst.db') });
  dst.importJSON(dump);

  assert.equal(dst.readFile(file).bytes.toString('utf8'), '<h1>deck</h1>');
  assert.ok(existsSync(join(dir, 'files', file)), 'the blob was not landed on disk');
});

test('an import leaves no base64 in the persisted workspace', () => {
  const src = new Weave({ path: join(tmp(), 'src.db') });
  seed(src);
  const dump = JSON.parse(JSON.stringify(src.exportJSON()));

  const dir = tmp();
  const path = join(dir, 'dst.db');
  const dst = new Weave({ path });
  dst.importJSON(dump);
  assert.equal(dst.state.fileBlobs, undefined, 'blobs stayed in live state');

  const db = new DatabaseSync(path, { readOnly: true });
  const meta = db.prepare('SELECT json FROM weave_meta WHERE id = 1').get().json;
  db.close();
  assert.ok(!meta.includes('fileBlobs'), 'base64 blobs were persisted into the .db');
});

test('opening a legacy .json dump lands its blobs too', () => {
  const src = new Weave({ path: join(tmp(), 'src.db') });
  const { file } = seed(src);

  const dir = tmp();
  const jsonPath = join(dir, 'legacy.json');
  writeFileSync(jsonPath, JSON.stringify(src.exportJSON(), null, 1));

  const w = new Weave({ path: jsonPath });
  assert.equal(w.readFile(file).bytes.toString('utf8'), '<h1>deck</h1>');
  const db = new DatabaseSync(join(dir, 'legacy.db'), { readOnly: true });
  const meta = db.prepare('SELECT json FROM weave_meta WHERE id = 1').get().json;
  db.close();
  assert.ok(!meta.includes('fileBlobs'), 'base64 blobs were persisted into the migrated .db');
});

test('the workspace logo survives the round trip', () => {
  const src = new Weave({ path: join(tmp(), 'src.db') });
  seed(src);
  src.setWorkspaceLogo({ name: 'mark.svg', bytes: Buffer.from('<svg id="PNGBYTES"/>') });
  const dump = JSON.parse(JSON.stringify(src.exportJSON()));

  const dst = new Weave({ path: join(tmp(), 'dst.db') });
  dst.importJSON(dump);
  assert.equal(dst.getWorkspaceLogo().bytes.toString('utf8'), '<svg id="PNGBYTES"/>');
});

test('an in-memory workspace still round-trips', () => {
  const src = new Weave();
  const { file } = seed(src);
  const dst = new Weave();
  dst.importJSON(JSON.parse(JSON.stringify(src.exportJSON())));
  assert.equal(dst.readFile(file).bytes.toString('utf8'), '<h1>deck</h1>');
});

test('export survives a blob that is already gone', () => {
  const dir = tmp();
  const w = new Weave({ path: join(dir, 'ws.db') });
  const { file } = seed(w);
  rmSync(join(dir, 'files', file));
  const dump = w.exportJSON();
  assert.equal(dump.fileBlobs?.[file], undefined, 'a blob that is gone cannot be exported');
  assert.ok(dump.entities, 'the export still succeeded');
});

test('a file whose blob is gone reads as missing', () => {
  const dir = tmp();
  const w = new Weave({ path: join(dir, 'ws.db') });
  const { entity, file } = seed(w);
  assert.equal(w.readEntity(entity).files.find((f) => f.id === file).missing, undefined,
    'a present file must not be flagged');

  rmSync(join(dir, 'files', file));
  const read = w.readEntity(entity);
  assert.equal(read.files.find((f) => f.id === file).missing, true);
  assert.equal(read.files.find((f) => f.id === file).name, 'c-json-editor.html',
    'the name is still shown — the reader must know WHICH file is gone');
  assert.throws(() => w.readFile(file), WeaveError);
});

test('an in-memory workspace flags a lost blob the same way', () => {
  const w = new Weave();
  const { entity, file } = seed(w);
  delete w.state.fileBlobs[file];
  assert.equal(w.readEntity(entity).files.find((f) => f.id === file).missing, true);
});

test('the CLI export → import round trip keeps the file (the reported repro)', () => {
  const srcDir = tmp();
  const src = new Weave({ path: join(srcDir, 'src.db') });
  const { file } = seed(src);

  const dumpPath = join(srcDir, 'dump.json');
  execFileSync('node', [CLI, 'export', '--out', dumpPath, '--data', join(srcDir, 'src.db')], { encoding: 'utf8' });

  const dstDir = tmp();
  const dstPath = join(dstDir, 'dst.db');
  execFileSync('node', [CLI, 'import', '--file', dumpPath, '--data', dstPath], { encoding: 'utf8' });

  assert.equal(new Weave({ path: dstPath }).readFile(file).bytes.toString('utf8'), '<h1>deck</h1>');
});

test('GET /api/export carries the blobs; the MCP tool leaves them out', async () => {
  const w = new Weave({ path: join(tmp(), 'ws.db') });
  const { file } = seed(w);
  await withServer(w, async ({ base }) => {
    const dump = await (await fetch(`${base}/api/export`)).json();
    assert.ok(dump.fileBlobs?.[file], 'the backup route dropped the bytes');
  });
  assert.equal(dispatchTool(w, 'weave_export_json', {}).fileBlobs, undefined,
    'the MCP dump pushed base64 at its reader');
  assert.ok(dispatchTool(w, 'weave_export_json', { blobs: true }).fileBlobs?.[file],
    'an agent that asks for the bytes cannot get them');
});

test('a missing file is named in the cell, not silently dropped', () => {
  const dir = tmp();
  const w = new Weave({ path: join(dir, 'ws.db') });
  const { entity, file } = seed(w);
  assert.equal(w.readEntity(entity).fields.Slides, 'c-json-editor.html');
  rmSync(join(dir, 'files', file));
  assert.equal(w.readEntity(entity).fields.Slides, 'c-json-editor.html (missing)');
});

test('a query select names an attached file the way the record does', () => {
  const dir = tmp();
  const w = new Weave({ path: join(dir, 'ws.db') });
  const { file } = seed(w);
  const [row] = dispatchTool(w, 'weave_query', { db: 'Deck', select: ['Name', 'Slides'] }).items;
  assert.equal(row.Slides, 'c-json-editor.html');
  rmSync(join(dir, 'files', file));
  const [gone] = dispatchTool(w, 'weave_query', { db: 'Deck', select: ['Slides'] }).items;
  assert.equal(gone.Slides, 'c-json-editor.html (missing)', 'a lost blob still names its file');
});

test('importing a dump without bytes names every file it could not land', () => {
  const src = new Weave({ path: join(tmp(), 'src.db') });
  const { entity, file } = seed(src);
  const dump = JSON.parse(JSON.stringify(dispatchTool(src, 'weave_export_json', {})));
  const dst = new Weave({ path: join(tmp(), 'dst.db') });
  const res = dispatchTool(dst, 'weave_import_json', { state: dump });
  assert.equal(res.ok, true);
  assert.equal(res.files, 1);
  assert.deepEqual(res.missing, [{ entity, file, name: 'c-json-editor.html' }]);
  assert.match(res.warning, /1 of 1 files? arrived without (its|their) bytes/);
});

test('a dump that carries its bytes imports with nothing missing', () => {
  const src = new Weave({ path: join(tmp(), 'src.db') });
  seed(src);
  const dump = JSON.parse(JSON.stringify(src.exportJSON()));
  const res = new Weave({ path: join(tmp(), 'dst.db') }).importJSON(dump);
  assert.deepEqual(res, { files: 1, missing: [] });
});

test('the MCP dump imported back into its own workspace finds its bytes', () => {
  const w = new Weave({ path: join(tmp(), 'ws.db') });
  seed(w);
  const dump = JSON.parse(JSON.stringify(dispatchTool(w, 'weave_export_json', {})));
  assert.deepEqual(w.importJSON(dump), { files: 1, missing: [] });
});

test('POST /api/import and the CLI report the files without bytes', async () => {
  const srcDir = tmp();
  const src = new Weave({ path: join(srcDir, 'src.db') });
  const { file } = seed(src);
  const dump = dispatchTool(src, 'weave_export_json', {});
  const dst = new Weave({ path: join(tmp(), 'dst.db') });
  await withServer(dst, async ({ base }) => {
    const res = await (await fetch(`${base}/api/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dump),
    })).json();
    assert.equal(res.ok, true);
    assert.equal(res.missing[0].file, file);
  });
  const dumpPath = join(srcDir, 'reader.json');
  writeFileSync(dumpPath, JSON.stringify(dump));
  const out = JSON.parse(execFileSync('node', [CLI, 'import', '--file', dumpPath, '--data', join(tmp(), 'cli.db')], { encoding: 'utf8' }));
  assert.equal(out.missing[0].file, file);
  assert.match(out.warning, /without/);
});

test('writeFileDurable lands the bytes and leaves no temp file beside them', () => {
  const dir = tmp();
  const target = join(dir, 'nested', 'blob.bin');
  writeFileDurable(target, Buffer.from('durable'));
  assert.equal(readFileSync(target, 'utf8'), 'durable');
  assert.deepEqual(readdirSync(join(dir, 'nested')), ['blob.bin'], 'a .tmp sibling survived the write');
});

test('writeFileDurable honours a mode, so a restored keystore stays private', () => {
  const target = join(tmp(), 'keystore.json');
  writeFileDurable(target, Buffer.from('{}'), { mode: 0o600 });
  assert.equal(statSync(target).mode & 0o777, 0o600);
});

test('writeFileDurable removes its temp file when the rename cannot land', () => {
  const dir = tmp();
  const target = join(dir, 'occupied');
  mkdirSync(target);
  assert.throws(() => writeFileDurable(target, Buffer.from('x')));
  assert.deepEqual(readdirSync(dir), ['occupied'], 'the failed write left its temp file behind');
});

for (const [platform, expected] of [
  ['darwin', ['write', 'rename', 'open:/d', 'fsync:fd', 'close:fd', 'rm']],
  ['linux', ['write', 'rename', 'open:/d', 'fsync:fd', 'close:fd', 'rm']],
  ['win32', ['write', 'rename', 'rm']],
]) {
  test(`writeFileDurable fsyncs the parent directory after the rename on ${platform}`, () => {
    const calls = [];
    const fs = {
      mkdirSync: () => {},
      writeFileSync: () => calls.push('write'),
      renameSync: () => calls.push('rename'),
      openSync: (dir) => (calls.push(`open:${dir}`), 'fd'),
      fsyncSync: (fd) => calls.push(`fsync:${fd}`),
      closeSync: (fd) => calls.push(`close:${fd}`),
      rmSync: () => calls.push('rm'),
    };
    writeFileDurable('/d/blob.bin', Buffer.from('x'), {}, { fs, platform });
    assert.deepEqual(calls, expected);
  });
}

test('writeFileDurable closes the directory handle when its fsync fails', () => {
  const calls = [];
  const fs = {
    mkdirSync: () => {},
    writeFileSync: () => {},
    renameSync: () => {},
    openSync: () => 'fd',
    fsyncSync: () => { throw new Error('EIO'); },
    closeSync: (fd) => calls.push(`close:${fd}`),
    rmSync: () => {},
  };
  assert.throws(() => writeFileDurable('/d/blob.bin', Buffer.from('x'), {}, { fs, platform: 'linux' }), /EIO/);
  assert.deepEqual(calls, ['close:fd']);
});

test('every blob write goes through writeFileDurable, and every restore write lands through a synced rename', () => {
  const source = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
  const firstArgs = (file) => [...source(file).matchAll(/writeFileSync\(([^,)]+)/g)].map((m) => m[1].trim());
  assert.deepEqual(firstArgs('../src/engine.js'), [],
    'a bare writeFileSync in the engine: blob bytes land before their record commits, so they go through writeFileDurable');
  assert.deepEqual(firstArgs('../src/backup.js'), [],
    'a bare writeFileSync in backup: a restore lands a whole data directory, so its entries go through landFile');
  assert.match(source('../src/backup.js'), /function landFile[\s\S]*?fsyncSync\(dst\)[\s\S]*?renameSync\(temporary, to\)/,
    'landFile syncs a staged entry before it renames it into place');
});

test('an attachment at the file cap round-trips through the durable write', () => {
  const w = new Weave({ path: join(tmp(), 'big.db') });
  w.createSpace({ name: 'Dev' });
  w.createTable({ space: 'Dev', name: 'Deck' });
  const e = w.createEntity('Deck', { name: 'Big' });
  const bytes = Buffer.alloc(8 * 1024 * 1024, 7);
  const file = w.attachFile(e.id, { name: 'big.bin', bytes });
  assert.deepEqual(w.readFile(file.id).bytes, bytes);
});

test('an 8 MB blob lands in one flushed write and one directory fsync, not one per chunk', () => {
  const calls = [];
  const fs = {
    mkdirSync: () => {},
    writeFileSync: (path, data, options) => calls.push(`write:${data.length}:${options.flush}`),
    renameSync: () => calls.push('rename'),
    openSync: () => 'dir',
    fsyncSync: (fd) => calls.push(`fsync:${fd}`),
    closeSync: () => {},
    rmSync: () => {},
  };
  const bytes = Buffer.alloc(8 * 1024 * 1024, 7);
  writeFileDurable('/d/big.bin', bytes, {}, { fs, platform: 'linux' });
  assert.deepEqual(calls, [`write:${bytes.length}:true`, 'rename', 'fsync:dir']);
});

const refused = () => Object.assign(new Error('disk I/O error'), { code: 'ERR_SQLITE_ERROR', errcode: 10, errstr: 'disk I/O error' });
const LOGO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

function refuseSave(w, nth = 1) {
  const real = w.store.save;
  let calls = 0;
  w.store.save = (...args) => {
    if (++calls < nth) return real.apply(w.store, args);
    w.store.save = real;
    throw refused();
  };
}

function diskSeed(t) {
  const dir = tmp();
  const w = new Weave({ path: join(dir, 'ws.db') });
  t.after(() => w.store.close());
  const made = seed(w);
  const stored = () => (existsSync(join(dir, 'files')) ? readdirSync(join(dir, 'files')).sort() : []);
  return { w, dir, stored, ...made };
}

const notSavedError = (err) => err instanceof WeaveError && err.code === 'not-saved';

test('a refused deleteFile keeps the bytes and the page storage; the next one removes them (Issue #2036)', (t) => {
  const { w, stored, entity, file } = diskSeed(t);
  w.writeFileStorage(file, { draft: 'kept' });
  refuseSave(w);
  assert.throws(() => w.deleteFile(entity, file), notSavedError);
  assert.deepEqual(w.getEntity(entity).files.map((f) => f.id), [file]);
  assert.equal(w.readFile(file).bytes.toString(), '<h1>deck</h1>');
  assert.deepEqual(w.readFileStorage(file).items, { draft: 'kept' });
  assert.equal(w.deleteFile(entity, file).deleted, true);
  assert.deepEqual(stored(), []);
});

test('a refused hard deleteEntity keeps the bytes and the document history; the next one removes them (Issue #2036)', (t) => {
  const { w, stored, entity, file } = diskSeed(t);
  w.setDoc(entity, 'first draft');
  const history = w.listDocRevisions(entity).revisions.length;
  assert.ok(history > 0);
  refuseSave(w);
  assert.throws(() => w.deleteEntity(entity, { hard: true }), notSavedError);
  assert.equal(w.readFile(file).bytes.toString(), '<h1>deck</h1>');
  assert.equal(w.listDocRevisions(entity).revisions.length, history);
  assert.deepEqual(w.deleteEntity(entity, { hard: true }), { id: entity, purged: true });
  assert.deepEqual(stored(), []);
});

test('a refused deleteWorkspaceLogo keeps the logo bytes; the next one removes them (Issue #2036)', (t) => {
  const { w, stored } = diskSeed(t);
  const logo = w.setWorkspaceLogo({ name: 'mark.png', bytes: LOGO });
  refuseSave(w);
  assert.throws(() => w.deleteWorkspaceLogo(), notSavedError);
  assert.deepEqual(w.getWorkspaceLogo().bytes, LOGO);
  w.deleteWorkspaceLogo();
  assert.equal(stored().includes(logo.id), false);
  assert.throws(() => w.getWorkspaceLogo(), (err) => err.code === 'not-found');
});

test('a refused setWorkspaceLogo keeps the old logo and leaves no new bytes; the next one swaps them (Issue #2036)', (t) => {
  const { w, stored } = diskSeed(t);
  const old = w.setWorkspaceLogo({ name: 'mark.png', bytes: LOGO });
  const before = stored();
  refuseSave(w);
  assert.throws(() => w.setWorkspaceLogo({ name: 'next.gif', bytes: GIF }), notSavedError);
  assert.equal(w.getWorkspaceLogo().meta.id, old.id);
  assert.deepEqual(w.getWorkspaceLogo().bytes, LOGO);
  assert.deepEqual(stored(), before);
  const next = w.setWorkspaceLogo({ name: 'next.gif', bytes: GIF });
  assert.deepEqual(w.getWorkspaceLogo().bytes, GIF);
  assert.equal(stored().includes(old.id), false);
  assert.equal(stored().includes(next.id), true);
});

test('a refused hard deleteTable keeps the bytes of its rows; the next one removes them (Issue #2036)', (t) => {
  const { w, stored, file } = diskSeed(t);
  refuseSave(w);
  assert.throws(() => w.deleteTable('Deck', { hard: true }), notSavedError);
  assert.equal(w.readFile(file).bytes.toString(), '<h1>deck</h1>');
  w.deleteTable('Deck', { hard: true });
  assert.deepEqual(stored(), []);
});

test('hard deletes inside one batch drop no bytes until the batch commits (Issue #2036)', (t) => {
  const { w, stored, entity, file } = diskSeed(t);
  const second = w.createEntity('Deck', { name: 'Q4' });
  const other = w.attachToField(second.id, 'Slides', { name: 'q4.txt', mime: 'text/plain', bytes: Buffer.from('q4') });
  const both = stored();
  const purgeBoth = () => w.store.batch(() => {
    w.deleteEntity(entity, { hard: true });
    assert.deepEqual(stored(), both);
    w.deleteEntity(second.id, { hard: true });
  });
  refuseSave(w, 2);
  assert.throws(purgeBoth, notSavedError);
  assert.equal(w.readFile(file).bytes.toString(), '<h1>deck</h1>');
  assert.equal(w.readFile(other.id).bytes.toString(), 'q4');
  purgeBoth();
  assert.deepEqual(stored(), []);
});

test('an in-memory workspace still frees the bytes of a deleted file and a replaced logo (Issue #2036)', () => {
  const w = new Weave();
  const { entity, file } = seed(w);
  const old = w.setWorkspaceLogo({ name: 'mark.png', bytes: LOGO });
  w.setWorkspaceLogo({ name: 'next.gif', bytes: GIF });
  w.deleteFile(entity, file);
  assert.equal(w.state.fileBlobs[file], undefined);
  assert.equal(w.state.fileBlobs[old.id], undefined);
  assert.deepEqual(w.getWorkspaceLogo().bytes, GIF);
});
