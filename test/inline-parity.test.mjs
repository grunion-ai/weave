import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/markdown.js';
import { stripInline } from '../src/pdf.js';

await import('../public/icon-registry.js');
await import('../public/editor-lib.js');
const LIB = globalThis.WeaveEditorLib;
const accept = (name) => globalThis.weaveIconRegistry.inline(name);

const SAMPLES = [
  { name: 'a reference with a label', md: '[[Task#3|the plan]]', text: 'the plan', html: /the plan/ },
  { name: 'a bare reference', md: '[[Task#4]]', text: 'Task#4', html: /Task#4/ },
  { name: 'strong', md: '**bold**', text: 'bold', html: /<strong>bold<\/strong>/ },
  { name: 'underscore emphasis', md: '_em_', text: 'em', html: /<em>em<\/em>/ },
  { name: 'star emphasis', md: '*em*', text: 'em', html: /<em>em<\/em>/ },
  { name: 'a code span', md: '`code`', text: 'code', html: /<code>code<\/code>/ },
  { name: 'an icon token', md: ':check:', text: 'check', html: /class="wv-icon md-icon/ },
  { name: 'an escaped list marker', md: '\\- X', text: '- X', html: />- X</ },
  { name: 'markup inside a code span', md: '`**x**`', text: '**x**', html: /<code>\*\*x\*\*<\/code>/ },
];

const tokenText = (md) => LIB.inlineTokens(md, accept).map((t) => t.text).join('');

for (const s of SAMPLES) {
  test(`${s.name} reads the same through all three inline readers (Issue #1603)`, () => {
    assert.match(renderMarkdown(s.md), s.html, 'the HTML renderer');
    assert.equal(stripInline(s.md), s.text, 'the PDF stripper');
    assert.equal(tokenText(s.md), s.text, 'the editor tokenizer');
  });
}

test('the editor tokenizer still reads an image as a link with a leading bang (Issue #1603)', () => {
  assert.match(renderMarkdown('![alt](pic.png)'), /<img[^>]+alt="alt"/);
  assert.equal(stripInline('![alt](pic.png)'), 'alt');
  assert.equal(tokenText('![alt](pic.png)'), '!alt', 'the image rule the editor tokenizer still lacks');
});

test('an unknown icon name is left alone by every reader (Issue #1603)', () => {
  assert.equal(stripInline(':nosuchicon:'), ':nosuchicon:');
  assert.equal(tokenText(':nosuchicon:'), ':nosuchicon:');
  assert.match(renderMarkdown(':nosuchicon:'), /:nosuchicon:/);
});
