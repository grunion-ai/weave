import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { tempDir } from './lib/temp.mjs';
import { withServer } from './lib/fixtures.mjs';
import { Weave } from '../src/engine.js';
import { dispatchTool } from '../src/mcp.js';
import { backup, restore } from '../src/backup.js';
import { linkFileDurable, sameBytes, writeFileDurable } from '../src/store.js';

const CLI = fileURLToPath(new URL('../bin/weave.js', import.meta.url));
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(3000, 7)]);
const SMALL = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(200, 9)]);
const TEXT = Buffer.from('the same words '.repeat(9000));

function stand(dir = tempDir('weave-copies-'), name = 'ws') {
  const path = join(dir, `${name}.db`);
  const w = new Weave({ path });
  w.createSpace({ name: 'Dev' });
  w.createTable({ space: 'Dev', name: 'Deck' });
  w.addField('Deck', { name: 'Slides', type: 'attachments' });
  w.addField('Deck', { name: 'Face', type: 'avatar' });
  const row = (title) => w.createEntity('Deck', { name: title }).id;
  const blob = (id) => join(dir, 'files', id);
  const inode = (id) => statSync(blob(id)).ino;
  const upload = (title, bytes = TEXT, more = {}) => w.attachFile(row(title), { name: `${title}.txt`, mime: 'text/plain', bytes, ...more });
  return { w, dir, path, row, blob, inode, upload };
}

test('a second upload of the same bytes shares the stored copy and keeps its own name, type and date', () => {
  const s = stand();
  const a = s.upload('one');
  const b = s.w.attachFile(s.row('two'), { name: 'other.md', mime: 'text/markdown', bytes: TEXT });
  assert.notEqual(a.id, b.id);
  assert.equal(s.inode(a.id), s.inode(b.id), 'two stored copies of the same bytes');
  assert.equal(statSync(s.blob(a.id)).nlink, 2);
  assert.deepEqual([s.w.readFileMeta(a.id).name, s.w.readFileMeta(a.id).mime], ['one.txt', 'text/plain']);
  assert.deepEqual([s.w.readFileMeta(b.id).name, s.w.readFileMeta(b.id).mime], ['other.md', 'text/markdown']);
  assert.ok(b.createdAt >= a.createdAt);
  assert.ok(s.w.readFile(b.id).bytes.equals(TEXT));
  assert.deepEqual(readdirSync(join(s.dir, 'files')).sort(), [a.id, b.id].sort(), 'no temp file stays');
});

test('files of one size with different bytes stay apart', () => {
  const s = stand();
  const last = Buffer.from(TEXT);
  last[last.length - 1] ^= 1;
  const a = s.upload('one');
  const b = s.upload('two', last);
  assert.equal(a.size, b.size);
  assert.notEqual(s.inode(a.id), s.inode(b.id));
  assert.ok(s.w.readFile(b.id).bytes.equals(last));
});

test('every way in shares: field, avatar, preview, logo, staged stream, MCP, command line and import', async () => {
  const s = stand();
  const first = s.upload('one', PNG, { name: 'one.png', mime: 'image/png' });
  const shares = (id, why) => assert.equal(s.inode(id), s.inode(first.id), why);
  shares(s.w.attachToField(s.row('field'), 'Slides', { name: 'f.png', bytes: PNG }).id, 'attachments field');
  shares(s.w.attachToField(s.row('avatar'), 'Face', { name: 'a.png', bytes: PNG }).id, 'avatar field');
  shares(s.w.setWorkspaceLogo({ name: 'logo.png', bytes: PNG }).id, 'workspace logo');
  shares(dispatchTool(s.w, 'weave_attach_file', { entity: s.row('mcp'), name: 'm.png', contentBase64: PNG.toString('base64') }).id, 'MCP');

  const staged = await s.w.streamBlob(Readable.from([PNG.subarray(0, 100), PNG.subarray(100)]), PNG.length);
  shares(s.w.attachFile(s.row('staged'), { name: 's.png', mime: 'image/png', staged }).id, 'staged stream');
  assert.equal(existsSync(staged.path), false, 'the staged file stays behind');

  const withPreview = s.w.attachFile(s.row('p1'), { name: 'p.png', bytes: PNG, preview: { bytes: SMALL } });
  const again = s.w.attachFile(s.row('p2'), { name: 'p.png', bytes: PNG, preview: { bytes: SMALL } });
  assert.equal(s.inode(withPreview.preview.id), s.inode(again.preview.id), 'preview');

  const row = s.row('cli');
  s.w.store.close();
  const file = join(tempDir('weave-copies-src-'), 'c.png');
  writeFileSync(file, PNG);
  const made = JSON.parse(execFileSync(process.execPath, ['--no-warnings', CLI, 'file', 'attach', row, '--path', file, '--json', '--data', s.path], { encoding: 'utf8' }));
  shares(made.id, 'command line');

  const back = new Weave({ path: s.path });
  const target = stand();
  target.w.importJSON(JSON.parse(JSON.stringify(back.exportJSON())));
  assert.equal(target.inode(first.id), target.inode(made.id), 'import');
  assert.ok(target.w.readFile(made.id).bytes.equals(PNG));
});

test('REST and a prepared upload share the stored copy', async () => {
  const s = stand();
  const first = s.upload('one');
  await withServer(s.w, async ({ base }) => {
    const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const rest = await (await post(`/api/entities/${s.row('rest')}/files`, { name: 'r.txt', mime: 'text/plain', contentBase64: TEXT.toString('base64') })).json();
    assert.equal(s.inode(rest.id), s.inode(first.id));
    const grant = await (await post('/api/uploads', { entity: s.row('raw'), name: 'raw.txt', size: TEXT.length })).json();
    const raw = await (await fetch(new URL(grant.url, base), { method: 'PUT', headers: grant.headers, body: TEXT })).json();
    assert.equal(s.inode(raw.id), s.inode(first.id));
    assert.deepEqual(readdirSync(join(s.dir, 'uploads')), []);
    assert.ok(Buffer.from(await (await fetch(`${base}/api/files/${raw.id}`)).arrayBuffer()).equals(TEXT));
  });
});

test('the stored bytes go with the last file that uses them, whichever order they leave in', () => {
  for (const order of [[0, 1, 2], [2, 1, 0], [1, 0, 2]]) {
    const s = stand();
    const rows = ['a', 'b', 'c'].map((n) => s.row(n));
    const files = rows.map((r) => s.w.attachFile(r, { name: 'x.txt', bytes: TEXT }));
    const left = new Set([0, 1, 2]);
    for (const i of order) {
      if (i === 0) s.w.deleteFile(rows[i], files[i].id);
      else if (i === 1) s.w.deleteEntity(rows[i], { hard: true });
      else { s.w.actor = 'web'; s.w.deleteFile(rows[i], files[i].id); }
      left.delete(i);
      assert.equal(existsSync(s.blob(files[i].id)), false);
      for (const j of left) assert.ok(s.w.readFile(files[j].id).bytes.equals(TEXT), `file ${j} lost its bytes with ${i}`);
    }
    assert.deepEqual(readdirSync(join(s.dir, 'files')), []);
  }
});

test('undoing an upload leaves the copy other records use', () => {
  const s = stand();
  const a = s.upload('one');
  const b = s.upload('two');
  s.w.undo({ count: 1 });
  assert.equal(existsSync(s.blob(b.id)), false);
  assert.ok(s.w.readFile(a.id).bytes.equals(TEXT));
});

test('a record in the trash and a picture in a document keep the shared bytes', () => {
  const s = stand();
  const kept = s.row('kept');
  const a = s.w.attachFile(kept, { name: 'a.png', mime: 'image/png', bytes: PNG });
  s.w.setDoc(kept, `![a](/api/files/${a.id})`);
  s.w.setDoc(kept, 'no picture');
  const gone = s.row('gone');
  const b = s.w.attachFile(gone, { name: 'b.png', mime: 'image/png', bytes: PNG });
  s.w.deleteEntity(kept);
  s.w.deleteEntity(gone, { hard: true });
  assert.equal(existsSync(s.blob(b.id)), false);
  assert.ok(readFileSync(s.blob(a.id)).equals(PNG));
  s.w.restoreEntity(kept);
  s.w.setDoc(kept, `![a](/api/files/${a.id})`);
  assert.ok(s.w.readFile(a.id).bytes.equals(PNG));
});

test('an upload whose save fails takes back only its own name', () => {
  const s = stand();
  const a = s.upload('one');
  const row = s.row('two');
  const save = s.w.store.save;
  s.w.store.save = () => { throw new Error('disk full'); };
  assert.throws(() => s.w.attachFile(row, { name: 'b.txt', bytes: TEXT }));
  s.w.store.save = save;
  assert.deepEqual(readdirSync(join(s.dir, 'files')), [a.id]);
  assert.ok(s.w.readFile(a.id).bytes.equals(TEXT));
});

test('a stored copy that is missing or damaged is never shared', () => {
  const s = stand();
  const missing = s.upload('one');
  rmSync(s.blob(missing.id));
  const b = s.upload('two');
  assert.ok(s.w.readFile(b.id).bytes.equals(TEXT));
  writeFileSync(s.blob(b.id), Buffer.alloc(TEXT.length));
  const c = s.upload('three');
  assert.notEqual(s.inode(c.id), s.inode(b.id));
  assert.ok(s.w.readFile(c.id).bytes.equals(TEXT));
});

test('new bytes under one name never reach the other names of a shared copy', async () => {
  const other = Buffer.from(TEXT).reverse();
  const s = stand();
  const a = s.upload('one');
  const b = s.upload('two');
  assert.equal(s.inode(a.id), s.inode(b.id));
  const dump = JSON.parse(JSON.stringify(s.w.exportJSON()));
  dump.fileBlobs[a.id] = other.toString('base64');
  s.w.importJSON(dump);
  assert.ok(s.w.readFile(a.id).bytes.equals(other));
  assert.ok(s.w.readFile(b.id).bytes.equals(TEXT), 'an import wrote into the shared copy');

  const out = tempDir('weave-copies-out-');
  const env = { WEAVE_KEYSTORE: join(out, 'keystore.json') };
  await backup({ dataDir: s.dir, out: join(out, 'all.tar'), env });
  s.w.store.close();
  linkFileDurable(s.blob(b.id), s.blob(a.id));
  linkFileDurable(s.blob(b.id), join(s.dir, 'files', 'third'));
  await restore({ source: join(out, 'all.tar'), dataDir: s.dir, env, force: true });
  assert.ok(readFileSync(s.blob(a.id)).equals(other));
  assert.ok(readFileSync(join(s.dir, 'files', 'third')).equals(TEXT), 'a restore wrote into the shared copy');

  writeFileDurable(join(s.dir, 'files', 'fourth'), TEXT);
  linkFileDurable(join(s.dir, 'files', 'fourth'), join(s.dir, 'files', 'fifth'));
  writeFileDurable(join(s.dir, 'files', 'fourth'), other);
  assert.ok(readFileSync(join(s.dir, 'files', 'fifth')).equals(TEXT), 'writeFileDurable wrote in place');
});

test('two workspaces in one folder never share a stored copy', () => {
  const one = stand();
  const two = stand(one.dir, 'other');
  const a = one.upload('one');
  const b = two.upload('two');
  assert.notEqual(one.inode(a.id), one.inode(b.id));
  assert.equal(statSync(one.blob(b.id)).nlink, 1);
});

test('an upload never shares with a record its account cannot see', async () => {
  const s = stand();
  s.w.createSpace({ name: 'Sales' });
  s.w.createTable({ space: 'Sales', name: 'Deal' });
  const hidden = s.w.attachFile(s.w.createEntity('Deal', { name: 'Secret' }).id, { name: 's.txt', bytes: TEXT });
  const arc = s.w.createAccount({ name: 'arc', role: 'architect' }).token;
  const olive = s.w.createAccount({ name: 'olive', role: 'editor' }).token;
  s.w.updateSpace('Sales', { access: 'private' });
  s.w.setRequireAuth(true);
  await withServer(s.w, async ({ base }) => {
    const send = (token, path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) }).then((r) => r.json());
    const rest = (token) => send(token, `/api/entities/${s.row('r')}/files`, { name: 'r.txt', contentBase64: TEXT.toString('base64') });
    const raw = async (token) => {
      const grant = await send(token, '/api/uploads', { entity: s.row('u'), name: 'u.txt', size: TEXT.length });
      return (await fetch(new URL(grant.url, base), { method: 'PUT', headers: grant.headers, body: TEXT })).json();
    };
    const viaRaw = await raw(olive);
    assert.notEqual(s.inode(viaRaw.id), s.inode(hidden.id), 'a prepared upload shared a hidden copy');
    const viaRest = await rest(olive);
    assert.equal(s.inode(viaRest.id), s.inode(viaRaw.id), 'a copy the account can see was not shared');
    for (const e of Object.values(s.w.state.entities)) for (const f of [...(e.files ?? [])]) if (f.id !== hidden.id) s.w.deleteFile(e.id, f.id);
    assert.equal(s.inode((await raw(arc)).id), s.inode(hidden.id), 'an architect sees the private space, so the upload shares');
  });
});

test('sameBytes compares whole files, and a file system without links leaves nothing behind', () => {
  const dir = tempDir('weave-copies-raw-');
  const at = (name, bytes) => { writeFileSync(join(dir, name), bytes); return join(dir, name); };
  const a = at('a', TEXT);
  assert.equal(sameBytes(a, at('b', TEXT)), true);
  assert.equal(sameBytes(a, TEXT), true);
  assert.equal(sameBytes(a, at('c', TEXT.subarray(0, -1))), false);
  assert.equal(sameBytes(a, Buffer.concat([TEXT, Buffer.from('x')])), false);
  const block = Buffer.alloc(64 * 1024, 1);
  assert.equal(sameBytes(at('d', block), block), true);
  assert.equal(sameBytes(at('e', block), Buffer.concat([block, block])), false);
  assert.throws(() => linkFileDurable(a, join(dir, 'linked'), { fs: { linkSync: () => { throw Object.assign(new Error('no'), { code: 'EPERM' }); } } }), { code: 'EPERM' });
  assert.deepEqual(readdirSync(dir).sort(), ['a', 'b', 'c', 'd', 'e']);
});
