import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { tempDir } from './lib/temp.mjs';

const real = { linkSync: fs.linkSync, renameSync: fs.renameSync };
let link = real.linkSync;
let rename = real.renameSync;
fs.linkSync = (...args) => link(...args);
fs.renameSync = (...args) => rename(...args);
syncBuiltinESMExports();
const { Weave } = await import('../src/engine.js');
const { linkFileDurable } = await import('../src/store.js');
test.afterEach(() => { ({ linkSync: link, renameSync: rename } = real); });

const TEXT = Buffer.from('the same words '.repeat(900));
const refuse = (code) => () => { throw Object.assign(new Error(code), { code }); };

test('an upload whose link the disk refuses lands as a full copy', async () => {
  for (const code of ['EPERM', 'ENOTSUP', 'EMLINK']) {
    const dir = tempDir('weave-refused-');
    const w = new Weave({ path: join(dir, 'ws.db') });
    w.createSpace({ name: 'Dev' });
    w.createTable({ space: 'Dev', name: 'Deck' });
    const attach = (more) => w.attachFile(w.createEntity('Deck', { name: 'row' }).id, { name: 'x.txt', ...more });
    const first = attach({ bytes: TEXT });
    let asked = 0;
    link = () => { asked++; refuse(code)(); };
    const second = attach({ bytes: TEXT });
    const third = attach({ staged: await w.streamBlob(Readable.from([TEXT]), TEXT.length) });
    assert.ok(asked >= 2, 'the upload never tried to share');
    for (const f of [first, second, third]) {
      assert.ok(w.readFile(f.id).bytes.equals(TEXT), `${code} lost an upload`);
      assert.equal(fs.statSync(join(dir, 'files', f.id)).nlink, 1);
    }
    assert.deepEqual(fs.readdirSync(join(dir, 'files')).sort(), [first.id, second.id, third.id].sort());
    assert.deepEqual(fs.readdirSync(join(dir, 'uploads')), []);
    link = real.linkSync;
  }
});

test('a link never leaves its name without a file, and a refused rename leaves no temp file', () => {
  const dir = tempDir('weave-refused-');
  const at = (name, bytes) => { fs.writeFileSync(join(dir, name), bytes); return join(dir, name); };
  const from = at('from', TEXT);
  const to = at('to', TEXT);
  const seen = [];
  link = (a, b) => { seen.push(fs.existsSync(to)); return real.linkSync(a, b); };
  rename = (a, b) => { seen.push(fs.existsSync(to), dirname(a) === dir, /^to\.[0-9a-f-]{36}\.link\.tmp$/.test(basename(a))); return real.renameSync(a, b); };
  linkFileDurable(from, to);
  assert.deepEqual(seen, [true, true, true, true]);
  assert.equal(fs.statSync(to).ino, fs.statSync(from).ino);
  rename = refuse('EIO');
  assert.throws(() => linkFileDurable(from, join(dir, 'other')), { code: 'EIO' });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['from', 'to']);
});
