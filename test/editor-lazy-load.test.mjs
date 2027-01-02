import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { withServer } from './lib/fixtures.mjs';

const HTML = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const APP = ['app.js', 'doc-editor.js', 'entity-view.js'].map((f) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8')).join('\n');

test('the document editor is not render-blocking: index.html names its files in a template, not as live tags (Issue #989)', () => {
  const live = HTML.replace(/<template id="vditor-assets">[\s\S]*?<\/template>/, '');
  assert.doesNotMatch(live, /vditor\/dist\/index\.(min\.js|css)/, 'no live script or stylesheet tag loads Vditor');
  const tpl = HTML.match(/<template id="vditor-assets">([\s\S]*?)<\/template>/)?.[1] ?? '';
  assert.match(tpl, /<link rel="stylesheet" href="\/vendor\/vditor\/dist\/index\.css">/);
  assert.match(tpl, /<script src="\/vendor\/vditor\/dist\/index\.min\.js"><\/script>/);
  assert.ok(HTML.indexOf('id="vditor-assets"') < HTML.indexOf('href="/style.css"'), 'the editor CSS lands before style.css, so the house rules still win the cascade');
});

test('the editor mounts only after its files load (Issue #989)', () => {
  assert.match(APP, /function loadVditor\(\)/);
  assert.match(APP, /loadDocEditor\(\)\.then\(mount\)\.catch\(fail\)/, 'the editor waits for its assets, and a failed load or mount shows the source');
  assert.match(APP, /function loadTiptap\(\)/);
  assert.match(APP, /import\(`\$\{editorBase\('tiptap'\)\}\/tiptap\.js`\)[\s\S]{0,80}lazyScript\('\/doc-editor\.js'\)/, 'Tiptap mounts after its module and doc-editor.js');
  assert.match(APP, /function loadCrepe\(\)/);
  assert.match(APP, /Promise\.all\(\[styled, code, lazyScript\('\/doc-editor\.js'\)/, 'Crepe mounts after its stylesheet, its module and doc-editor.js');
});

test('boot preloads only the editor the weave.editor preference mounts (Issue #1993)', () => {
  assert.match(APP, /setTimeout\(\(\) => preloadDocEditor\(\)\.catch\(\(\) => \{\}\), 1500\)/);
  assert.doesNotMatch(APP, /setTimeout\(\(\) => loadVditor\(\)/, 'boot never preloads Vditor unconditionally');
});

function loadingContext() {
  const nodes = [];
  const head = [];
  const context = createContext({
    window: {},
    document: {
      querySelector: () => null,
      head: { append(node) { head.push(node); } },
      getElementById: (id) => head.find((n) => n.id === id && !n.removed) ?? null,
    },
    lazyScript: () => Promise.resolve(),
    WeavePrefs: { read: () => null },
    editorBase: (name) => `/vendor/${name}`,
    el: (tag, attrs = {}) => {
      const node = { tag, id: attrs.id, rel: attrs.rel, href: attrs.href, handlers: {}, addEventListener(name, handler) { this.handlers[name] = handler; }, remove() { this.removed = true; } };
      nodes.push(node);
      return node;
    },
  });
  runInContext(APP.slice(APP.indexOf('let vditorLoading = null;'), APP.indexOf('const docBubbles = new Set();')), context);
  return { context, nodes };
}

test('concurrent editor loads still wait for CSS after the script defines Vditor', async () => {
  const { context, nodes } = loadingContext();
  const first = context.loadVditor();
  context.window.Vditor = function () {};
  nodes[1].handlers.load();
  const second = context.loadVditor();
  nodes[0].handlers.load();
  await new Promise((tick) => setTimeout(tick, 0));
  assert.equal(nodes.length, 3, 'the icon script is the only asset the second call adds');
  assert.equal(nodes[2].id, 'vditorIconScript', 'the icon script carries the id Vditor reads (Issue #2032)');
  nodes[2].handlers.load();
  await Promise.all([first, second]);
  assert.equal(nodes.length, 3);
  await context.loadVditor();
  assert.equal(nodes.length, 3, 'a later load reuses the icon script already in the page');
});

test('the boot preload fetches the icon file without running it, and the first mount runs it (Issue #2037)', async () => {
  const { context, nodes } = loadingContext();
  const preloading = context.preloadDocEditor();
  const files = nodes.filter((n) => n.rel !== 'prefetch');
  assert.deepEqual(nodes.filter((n) => n.rel === 'prefetch').map((n) => n.href), ['/vendor/vditor/dist/js/icons/ant.js']);
  for (const n of files) n.handlers.load();
  await preloading;
  assert.equal(nodes.some((n) => n.id === 'vditorIconScript'), false, 'the preload never runs the icon script');
  const mounting = context.loadVditor();
  await new Promise((tick) => setTimeout(tick, 0));
  const icons = nodes.filter((n) => n.id === 'vditorIconScript');
  assert.equal(icons.length, 1);
  icons[0].handlers.load();
  await mounting;
});

test('a failed stylesheet can retry after the script has already loaded', async () => {
  const { context, nodes } = loadingContext();
  const first = context.loadVditor();
  context.window.Vditor = function () {};
  nodes[1].handlers.load();
  nodes[0].handlers.error();
  await assert.rejects(first, /editor did not load/);
  assert.equal(nodes[0].removed, true);
  const retry = context.loadVditor();
  assert.equal(nodes.length, 4);
  nodes[2].handlers.load();
  nodes[3].handlers.load();
  await new Promise((tick) => setTimeout(tick, 0));
  nodes[4].handlers.load();
  await retry;
});

for (const kind of ['vditor', 'crepe', 'tiptap']) for (const fail of [false, true]) {
  for (const dismissed of [false, true]) {
    test(`a ${dismissed ? 'dismissed' : 'current'} document handles a pending ${kind} editor ${fail ? 'failure' : 'load'}`, async () => {
      let resolve, reject;
      const pending = new Promise((ok, no) => { resolve = ok; reject = no; });
      const calls = [];
      const context = createContext({
        window: {}, console: { error() {} }, host: { isConnected: true, replaceChildren() {}, after() {} }, sourceBox: {}, entity: { docs: {} }, f: { name: 'Body' }, id: 'row', editors: [], pendingDocSaves: new Map(),
        docEditorKind: () => kind,
        loadVditor: () => (kind === 'vditor' ? pending : Promise.reject(new Error('wrong loader'))),
        loadCrepe: () => (kind === 'crepe' ? pending : Promise.reject(new Error('wrong loader'))),
        loadTiptap: () => (kind === 'tiptap' ? pending : Promise.reject(new Error('wrong loader'))),
        mountDocEditor: () => calls.push(kind === 'vditor' ? 'editor' : 'wrong editor'),
        mountCrepeEditor: () => calls.push(kind === 'crepe' ? 'editor' : 'wrong editor'),
        mountTiptapEditor: () => calls.push(kind === 'tiptap' ? 'editor' : 'wrong editor'),
        mountSourceEditor: () => calls.push('source'), toast: () => calls.push('toast'),
      });
      const start = APP.indexOf('    const mountEditor = () => {');
      const end = APP.indexOf('    const mountSourceEditor = () => {', start);
      const loader = APP.match(/function loadDocEditor\(\) \{[\s\S]*?\n\}/)[0];
      runInContext(`${loader}\n${APP.slice(start, end)}\nmountEditor();`, context);
      context.host.isConnected = !dismissed;
      if (fail) reject(new Error('asset failed')); else resolve();
      await new Promise((tick) => setTimeout(tick, 0));
      assert.deepEqual(calls, dismissed ? [] : fail ? ['source', 'toast'] : ['editor']);
      assert.equal(context.editors.length, !dismissed && !fail ? 1 : 0);
    });
  }
}

test('the served page stamps the template files with immutable versions (Issue #989)', async () => {
  await withServer(async ({ base }) => {
    const html = await (await fetch(`${base}/`)).text();
    const tpl = html.match(/<template id="vditor-assets">([\s\S]*?)<\/template>/)?.[1] ?? '';
    assert.match(tpl, /href="\/vendor\/vditor\/dist\/index\.css\?v=[0-9a-f]{12}"/);
    assert.match(tpl, /src="\/vendor\/vditor\/dist\/index\.min\.js\?v=[0-9a-f]{12}"/);
  });
});
