import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import '../public/editor-lib.js';
import { Weave } from '../src/engine.js';
import { withServer } from './lib/fixtures.mjs';
import { tempDir } from './lib/temp.mjs';
import { OURS, THEIRS, pictured, swapped } from './lib/picture-world.mjs';

const sources = (html) => [...html.matchAll(/<img\b[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);
const bytesAt = async (url, headers = {}) => {
  const res = await fetch(url, { headers });
  return res.status === 200 ? Buffer.from(await res.arrayBuffer()) : res.status;
};

test('every page a server draws points a short picture address at the workspace that holds the document (Issue #2225)', async () => {
  const main = new Weave();
  const there = pictured();
  const share = there.w.mintShare({ scope: { kind: 'entity', id: there.row.id }, mode: 'read' }).token;
  const prior = { passcode: process.env.WEAVE_APPLET_PASSCODE, table: process.env.WEAVE_APPLET_TABLE };
  Object.assign(process.env, { WEAVE_APPLET_PASSCODE: '1234', WEAVE_APPLET_TABLE: 'Purchase' });
  try {
    await withServer(main, { workspaces: { other: there.w } }, async ({ base }) => {
      const at = `${base}/w/other`;
      const unlock = await fetch(`${at}/t/unlock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passcode: '1234' }) });
      const cookie = (unlock.headers.get('set-cookie') ?? '').split(';')[0];
      const text = (path, init) => fetch(at + path, init).then((r) => r.text());
      const drawn = {
        document: await text(`/e/${there.row.id}/doc/Notes.html`),
        record: await text(`/e/${there.row.id}/entity.html`),
        share: await text(`/s/${share}/e/${there.row.id}/entity.html`),
        preview: JSON.parse(await text('/api/markdown', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ md: there.text }) })).html,
      };
      there.w.setDoc(there.row.id, there.text);
      drawn.applet = JSON.parse(await text(`/t/entity/${there.row.id}`, { headers: { Cookie: cookie } })).docHtml;
      for (const [where, html] of Object.entries(drawn)) {
        const [src, ...more] = sources(html);
        assert.ok(src && !more.length, `${where} draws one picture: ${html.slice(0, 200)}`);
        assert.ok(src.startsWith('/w/other/'), `${where} draws ${src}`);
        assert.deepEqual(await bytesAt(base + src, where === 'applet' ? { Cookie: cookie } : {}), OURS, `${where} at ${src}`);
      }
      assert.ok(sources(drawn.share)[0].startsWith(`/w/other/s/${share}/`), 'a share page reads the picture through its own link');
      assert.equal(there.w.getDoc(there.row.id, 'Notes'), there.text, 'the stored text keeps the short address');
    });
  } finally {
    for (const [key, value] of Object.entries({ WEAVE_APPLET_PASSCODE: prior.passcode, WEAVE_APPLET_TABLE: prior.table })) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

test('one address answers for one workspace, whatever page asks, and never says what a locked one holds', async () => {
  const ours = pictured();
  const evil = swapped(ours.w, ours.file);
  const locked = pictured();
  locked.w.createAccount({ name: 'owner', role: 'architect' });
  locked.w.setRequireAuth(true);
  await withServer(ours.w, { workspaces: { evil, locked: locked.w } }, async ({ base }) => {
    const from = (name) => ({ Referer: `${base}/w/${name}/e/${ours.row.id}` });
    const [theirs] = sources(await (await fetch(`${base}/w/evil/e/${ours.row.id}/doc/Notes.html`)).text());
    assert.equal(theirs, `/w/evil/api/files/${ours.file.id}`);
    assert.deepEqual(await bytesAt(base + theirs), THEIRS);
    assert.deepEqual(await bytesAt(`${base}/api/files/${ours.file.id}`, from('evil')), OURS);
    assert.deepEqual(await bytesAt(`${base}/api/files/${ours.file.id}`), OURS);
    const absent = '00000000-0000-4000-8000-000000000000';
    for (const id of [locked.file.id, absent]) assert.equal(await bytesAt(`${base}/api/files/${id}`, from('locked')), 404);
  });
});

test('after a rename the document draws its picture at the new name', async () => {
  const dir = tempDir('weave-picture-rename-');
  const main = new Weave({ path: join(dir, 'workspace.db') });
  main.save();
  const there = pictured(new Weave({ path: join(dir, 'other.db'), name: 'other' }));
  there.w.store.close();
  await withServer(main, {}, async ({ base }) => {
    const page = (name) => fetch(`${base}/w/${name}/e/${there.row.id}/doc/Notes.html`).then((r) => r.text());
    assert.deepEqual(sources(await page('other')), [`/w/other/api/files/${there.file.id}`]);
    const renamed = await fetch(`${base}/w/other/api/workspace`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'moved' }) });
    assert.equal(renamed.status, 200);
    const [src] = sources(await page('moved'));
    assert.equal(src, `/w/moved/api/files/${there.file.id}`);
    assert.deepEqual(await bytesAt(base + src), OURS);
  });
});

test('only a real tag changes', () => {
  const home = (html) => globalThis.WeaveEditorLib.homeFiles(html, '/w/a/api/files/');
  assert.equal(home('<img src="/api/files/x" alt="t">'), '<img src="/w/a/api/files/x" alt="t">');
  assert.equal(home('<iframe class="wv-file" src="/api/files/x"></iframe>'), '<iframe class="wv-file" src="/w/a/api/files/x"></iframe>');
  for (const same of ['<code>&lt;img src="/api/files/x"&gt;</code>', '<img src="/w/b/api/files/x">', '<img src="https://h/api/files/x">', '<p>/api/files/x</p>']) assert.equal(home(same), same);
});
