import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { handleMcpMessage } from '../src/mcp.js';
import { pageWords, PAGE_WORDS_MAX } from '../src/markdown.js';
import { unwrapData } from './lib/fixtures.mjs';

const page = `<!doctype html><html><head><title>Lending shelf &amp; more</title><style>.a{color:red}</style></head><body>
<!-- a note --><h1>Three changes</h1><p>Pick <b>one</b> answer&nbsp;per card.</p><ul><li>Due date tags</li><li>Waiting list</li></ul>
<table><tr><td>Small</td><td>Two days</td></tr></table><img alt="Shelf with tags" src="data:image/png;base64,${'A'.repeat(5000)}"><img alt="" src="x">
<svg><text>drawn</text></svg><template>hidden</template><script>const secret = '</b>' + 1;</script><p>1 &lt; 2</p></body></html>`;

function workspace() {
  const w = new Weave({ actor: 'agent' });
  w.createSpace({ name: 'Shelf' });
  const table = w.createTable({ space: 'Shelf', name: 'Task' }).id;
  w.addField(table, { name: 'Page', type: 'document', config: { kind: 'html', displayInline: true } });
  w.addField(table, { name: 'Introduction', type: 'attachments', config: { multiple: false, displayInline: true } });
  w.addField(table, { name: 'Evidence', type: 'attachments' });
  const id = w.createEntity(table, { name: 'Review', values: { Page: page, Description: 'Plain text stays.' } }).id;
  const attach = (field, name, text, mime = 'text/html') => w.attachToField(id, field, { name, mime, bytes: Buffer.from(text) });
  const call = (name, args) => {
    const { result } = handleMcpMessage(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { tools: 'all' });
    const { text } = result.content[0];
    return { refused: !!result.isError, text, get body() { return JSON.parse(unwrapData(text)); } };
  };
  return { w, table, id, attach, call };
}

test('pageWords keeps what a reader sees and leaves out code, styles and drawings', () => {
  assert.deepEqual(pageWords(page), {
    title: 'Lending shelf & more',
    words: 'Three changes\nPick one answer per card.\nDue date tags\nWaiting list\nSmall Two days\n[Shelf with tags]\n1 < 2',
  });
  assert.deepEqual(pageWords('<p>No title'), { title: null, words: 'No title' });
  const long = pageWords(`<p>${'word '.repeat(5000)}</p>`);
  assert.equal(long.more, true);
  assert.ok(long.words.length <= PAGE_WORDS_MAX && long.words.endsWith('word'));
});

test('pageWords reads a broken page of any size in time that grows with its length', () => {
  for (const piece of ['<', '<script>', '<img alt=', '<!--', '<title>', '<svg><', 'a < b ']) {
    const started = performance.now();
    pageWords(piece.repeat(Math.ceil(2_000_000 / piece.length)));
    assert.ok(performance.now() - started < 3000, `${piece} took ${Math.round(performance.now() - started)} ms`);
  }
  assert.equal(pageWords('<p>a < b and c</p>').words, 'a < b and c');
});

test('weave_get_entity answers an HTML document with its words and says where the source is', () => {
  const { id, call } = workspace();
  const { text, body } = call('weave_get_entity', { entity: id });
  assert.equal(body.docs.Page, undefined);
  assert.equal(body.docs.Description, 'Plain text stays.');
  assert.equal(text.includes('AAAA'), false);
  const [p] = body.pages;
  assert.deepEqual([p.field, p.title, p.file], ['Page', 'Lending shelf & more', undefined]);
  assert.match(p.words, /^Three changes/);
  assert.equal(p.source, `weave_get_doc with field "Page" (${page.length.toLocaleString('en-US')} characters)`);
  assert.equal(call('weave_get_doc', { entity: id, field: 'Page' }).text.includes('const secret'), true);
  assert.equal(call('weave_get_entity', { entity: id, shape: 'full' }).body.docs.Page, page);
});

test('an HTML file shown on the record answers with its words, and any other file stays a name', () => {
  const { id, attach, call } = workspace();
  const file = attach('Introduction', 'intro.html', '<!doctype html><title>Intro</title><p>Read me first</p>');
  attach('Evidence', 'log.html', '<p>not shown in place</p>');
  const { body } = call('weave_get_entity', { entity: id });
  const shown = body.pages.find((p) => p.field === 'Introduction');
  assert.deepEqual([shown.file, shown.name, shown.title, shown.words], [file.id, 'intro.html', 'Intro', 'Read me first']);
  assert.match(shown.source, new RegExp(`weave_files with action "read" and file "${file.id}"`));
  assert.equal(body.pages.length, 2);
});

test('a record with no page answers as it did before', () => {
  const { w, table, call } = workspace();
  const plain = w.createEntity(table, { name: 'Plain', values: { Description: 'Text with <b>tags</b>.' } }).id;
  const { body } = call('weave_get_entity', { entity: plain });
  assert.equal('pages' in body, false);
  assert.deepEqual(body.docs, { Description: 'Text with <b>tags</b>.', Page: '' });
});

test('words alone never count as having read the source, so a replace asks for the source first', () => {
  const { w, id, call } = workspace();
  call('weave_get_entity', { entity: id });
  const blind = call('weave_set_doc', { entity: id, field: 'Page', markdown: '<!doctype html><p>gone</p>', mode: 'replace' });
  assert.equal(blind.refused, true);
  assert.match(blind.text, /You have not read/);
  call('weave_get_doc', { entity: id, field: 'Page' });
  assert.equal(call('weave_set_doc', { entity: id, field: 'Page', markdown: '<!doctype html><p>new</p>', mode: 'replace' }).refused, false);
  assert.equal(w.getDoc(id, 'Page'), '<!doctype html><p>new</p>');
});
