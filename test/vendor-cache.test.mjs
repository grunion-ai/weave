import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { startServer } from '../src/server.js';
import { readFileSync } from 'node:fs';

const withServer = async (fn) => {
  const { server } = await startServer(new Weave(), { port: 0 });
  try { await fn((path, init) => fetch(`http://127.0.0.1:${server.address().port}${path}`, init)); } finally { server.close(); }
};

test('vendored files the editor loads on its own stay cached for an hour and revalidate by ETag after (Issue #735)', async () => {
  await withServer(async (get) => {
    for (const path of ['/vendor/vditor/dist/js/icons/ant.js', '/vendor/vditor/dist/js/lute/lute.min.js', '/vendor/vditor/dist/css/content-theme/light.css']) {
      const res = await get(path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('cache-control'), 'public, max-age=3600', `${path} is reused across row opens`);
      const etag = res.headers.get('etag');
      assert.ok(etag, `${path} carries a validator`);
      assert.equal((await get(path, { headers: { 'If-None-Match': etag } })).status, 304);
    }
  });
});

test('first-party files asked for without their version still revalidate every time (Issue #735)', async () => {
  await withServer(async (get) => {
    for (const path of ['/app.js', '/style.css']) assert.equal((await get(path)).headers.get('cache-control'), 'no-cache', path);
  });
});

const EDITOR_BASE = /^\/vendor\/(vditor|crepe|tiptap)@([0-9a-f]{12})$/;

async function editorBases(get) {
  const html = await (await get('/')).text();
  const tag = html.match(/<template id="editor-bases"([^>]*)>/)?.[1] ?? '';
  return Object.fromEntries([...tag.matchAll(/data-([a-z]+)="([^"]+)"/g)].map((m) => [m[1], m[2]]));
}

test('the page names each editor directory at a content-versioned base (Issue #1994)', async () => {
  await withServer(async (get) => {
    const bases = await editorBases(get);
    for (const name of ['vditor', 'crepe', 'tiptap']) assert.match(bases[name] ?? '', EDITOR_BASE, `${name} base is versioned`);
  });
});

test('editor bundles and Vditor sub-assets under a versioned base come back immutable and match the unversioned file (Issue #1994)', async () => {
  await withServer(async (get) => {
    const bases = await editorBases(get);
    const crepeChunk = (await (await get('/vendor/crepe/crepe.js')).text()).match(/\.\/(chunk-[A-Z0-9]+\.js)/)?.[1];
    assert.ok(crepeChunk, 'crepe.js imports a relative chunk');
    const paths = [
      `${bases.tiptap}/tiptap.js`,
      `${bases.crepe}/crepe.js`,
      `${bases.crepe}/crepe.css`,
      `${bases.crepe}/${crepeChunk}`,
      `${bases.vditor}/dist/js/lute/lute.min.js`,
      `${bases.vditor}/dist/js/icons/ant.js`,
      `${bases.vditor}/dist/css/content-theme/light.css`,
    ];
    for (const path of paths) {
      const res = await get(path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable', path);
      const plain = path.replace(/@[0-9a-f]{12}\//, '/');
      assert.equal(Buffer.compare(Buffer.from(await res.arrayBuffer()), Buffer.from(await (await get(plain)).arrayBuffer())), 0, `${path} serves ${plain}`);
    }
  });
});

test('a stale editor version revalidates instead of pinning old bytes, and a bad name is not found (Issue #1994)', async () => {
  await withServer(async (get) => {
    const stale = await get('/vendor/crepe@000000000000/crepe.js');
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get('cache-control'), 'no-cache');
    assert.equal((await get('/vendor/nothing@000000000000/x.js')).status, 404);
  });
});

test('the Vditor mermaid alias still resolves under the versioned base, at the vendor hour (Issue #1994)', async () => {
  await withServer(async (get) => {
    const { vditor } = await editorBases(get);
    const res = await get(`${vditor}/dist/js/mermaid/mermaid.min.js`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
  });
});

test('the client loads editors from the versioned bases (Issue #1994)', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const glue = readFileSync(new URL('../public/doc-editor.js', import.meta.url), 'utf8');
  assert.match(app, /import\(`\$\{editorBase\('tiptap'\)\}\/tiptap\.js`\)/);
  assert.match(app, /import\(`\$\{editorBase\('crepe'\)\}\/crepe\.js`\)/);
  assert.doesNotMatch(app, /import\('\/vendor\/(tiptap|crepe)\//, 'no editor bundle is imported from an unversioned path');
  assert.match(glue, /cdn: editorBase\('vditor'\)/);
  assert.doesNotMatch(glue, /'\/vendor\/vditor/, 'Vditor sub-assets come from the versioned base');
});
