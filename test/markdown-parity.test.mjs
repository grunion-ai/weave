import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderMarkdown } from '../src/markdown.js';
import { FORMATTING_SAMPLES } from '../src/handbook.js';

globalThis.window ??= globalThis;
await import('../public/vendor/vditor/dist/js/lute/lute.min.js');

function editorEngine() {
  const lute = globalThis.Lute.New();
  lute.SetFootnotes(true);
  lute.SetGFMAutoLink(true);
  lute.SetSanitize(true);
  lute.SetCallout(true);
  lute.SetAutoSpace(false);
  lute.SetFixTermTypo(false);
  lute.SetToC(false);
  lute.SetHeadingID(false);
  lute.SetMark(false);
  lute.SetSub(false);
  lute.SetSup(false);
  lute.SetRenderListStyle(false);
  lute.SetChineseParagraphBeginningSpace(false);
  lute.SetInlineMathAllowDigitAfterOpenMarker(false);
  return lute;
}

const lute = editorEngine();

const PRESENTATION_ATTRS = new Set([
  'class', 'id', 'style', 'title', 'target', 'rel', 'data-ms', 'aria-hidden',
  'data-type', 'data-subtype', 'data-node-id', 'contenteditable', 'spellcheck',
]);

function normaliseHtml(html) {
  return String(html)
    .replace(/<([a-zA-Z][\w-]*)((?:\s+[^\s=>]+(?:=(?:"[^"]*"|'[^']*'|[^\s>]*))?)*)\s*\/?>/g, (_, tag, attrs) => {
      const kept = [];
      for (const attr of attrs.matchAll(/([^\s=]+)(?:=("[^"]*"|'[^']*'|[^\s>]*))?/g)) {
        const name = attr[1].toLowerCase();
        if (!name || name === '/' || PRESENTATION_ATTRS.has(name)) continue;
        const value = attr[2] == null ? null : attr[2].replace(/^["']|["']$/g, '');
        kept.push(value ? `${name}="${value}"` : name);
      }
      kept.sort();
      return `<${tag.toLowerCase()}${kept.length ? ` ${kept.join(' ')}` : ''}>`;
    })
    .replace(/>\s+</g, '><')
    .replace(/\s+(<\/)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function visibleText(html) {
  return String(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

const CONSTRUCTS = {
  'atx heading': '## Heading two\n',
  'setext h1': 'Title\n=====\n',
  'setext h2': 'Title\n-----\n',
  paragraph: 'Just a line of prose.\n',
  'soft break': 'one line\nsecond line\n',
  'hard break backslash': 'one line\\\nsecond line\n',
  'hard break spaces': 'one line  \nsecond line\n',
  'emphasis star': '*em* text\n',
  'strong star': '**strong** text\n',
  'strong underscore': '__bold__ text\n',
  'em underscore': '_em_ text\n',
  'triple star': '***both*** text\n',
  'intraword underscore': 'snake_case_name here\n',
  strikethrough: '~~gone~~ text\n',
  'inline code': 'a `piece` of code\n',
  'backslash escape star': 'literal \\*not em\\* here\n',
  'backslash escape underscore': 'a \\_b\\_ c\n',
  link: '[label](https://example.com)\n',
  'link with title': '[label](https://example.com "The title")\n',
  'reference link': '[label][ref]\n\n[ref]: https://example.com\n',
  'angle autolink': '<https://example.com> here\n',
  'bare url': 'see https://example.com here\n',
  'email autolink': 'mail me@example.com now\n',
  image: '![alt](https://example.com/a.png)\n',
  'inline html': 'press <kbd>K</kbd> now\n',
  'block html': '<div class="x">hi</div>\n',
  'html comment': '<!-- hidden -->\n',
  'named entity': '&copy; 2026\n',
  'inline math': 'E is $E=mc^2$ here\n',
  'math with subscript': '$\\sum_{i=1}^{n} c_i$\n',
  'math block': '$$\na^2 + b^2\n$$\n',
  footnote: 'Text[^1]\n\n[^1]: the note\n',
  'unordered list': '- one\n- two\n',
  'ordered list': '1. one\n2. two\n',
  'ordered list start 3': '3. three\n4. four\n',
  'task list': '- [x] done\n- [ ] not\n',
  'lazy list continuation': '- one\ncontinued\n- two\n',
  'lazy quote continuation': '> quoted\ncontinued\n',
  blockquote: '> quoted line\n',
  'nested quote': '> outer\n>\n> > inner\n',
  'fenced code': '```js\nconst a = 1;\n```\n',
  'bare fence': '```\nplain\n```\n',
  'tilde fence': '~~~\nplain\n~~~\n',
  'indented code': '    indented code\n',
  'hr dashes': '***\n',
  'hr underscores': '___\n',
  table: '| a | b |\n| --- | --- |\n| 1 | 2 |\n',
};

const HELD = {
  'soft break': 'the server joins a soft-wrapped line as CommonMark does; the editor engine turns every newline into a `<br>` (test/markdown.test.mjs pins the server rule)',
  'lazy list continuation': 'the continuation line now stays inside its item; what is left is the break itself, a newline on the server and a `<br>` in the editor engine (see soft break)',
  'lazy quote continuation': 'the continuation line now stays inside the quote; what is left is the break itself, a newline on the server and a `<br>` in the editor engine (see soft break)',
  'strong underscore': 'the server reads `_` as a one-character emphasis marker, so `__bold__` nests an em inside literal underscores',
  'triple star': 'the server has no delimiter-run pairing, so `***both***` closes the strong marker against the wrong star',
  'intraword underscore': 'the server applies no left/right flanking rule, so an underscore inside a word still opens emphasis',
  'reference link': 'the server collects no link reference definitions, so `[label][ref]` and its definition line stay literal',
  footnote: 'the server collects no footnote definitions, so the reference and the definition line stay literal',
  'html comment': 'lute drops comments under sanitize; the server passes the comment block through to the page',
  'named entity': 'the server escapes every ampersand, so a named entity reaches the page as its own source',
  'tilde fence': 'the server fences only on backticks, so `~~~` is read as a strikethrough run',
  'indented code': 'the server has no four-space indented code block, so the line stays a paragraph',
};

test('every markdown construct renders the same in the editor engine and on the server', () => {
  const unexpected = [];
  for (const [name, markdown] of Object.entries(CONSTRUCTS)) {
    const editor = normaliseHtml(lute.Md2HTML(markdown));
    const server = normaliseHtml(renderMarkdown(markdown));
    const differs = editor !== server;
    if (differs && !(name in HELD)) unexpected.push(`${name}\n  editor: ${editor}\n  server: ${server}`);
    if (!differs && name in HELD) unexpected.push(`${name} now matches: drop it from HELD`);
  }
  assert.deepEqual(unexpected, [], `markdown parity moved:\n\n${unexpected.join('\n\n')}`);
});

test('every held divergence carries a reason and names a construct in the table', () => {
  for (const [name, reason] of Object.entries(HELD)) {
    assert.ok(name in CONSTRUCTS, `HELD names ${name}, which is not in the construct table`);
    assert.ok(reason.length > 30, `the held divergence ${name} has no reason`);
  }
});

const SAMPLE_HELD = {
  'Inline icons': 'the server resolves `:name:` to the icon registry the editor loads at runtime, so the two carry different markup for the same token',
  'Links to entities, tables and spaces': 'the server resolves `[[…]]` into a chip from the workspace; the editor engine knows no such construct',
  'One page using all of it': 'the page carries a `[[table:Fields]]` mention, which the server resolves into a chip and the editor engine leaves as its own source',
};

test('every handbook formatting sample reads the same in the editor engine and on the server', () => {
  const unexpected = [];
  for (const sample of FORMATTING_SAMPLES) {
    const editor = visibleText(lute.Md2HTML(sample.doc));
    const server = visibleText(renderMarkdown(sample.doc));
    const differs = editor !== server;
    if (differs && !(sample.name in SAMPLE_HELD)) unexpected.push(`${sample.name}\n  editor: ${editor}\n  server: ${server}`);
    if (!differs && sample.name in SAMPLE_HELD) unexpected.push(`${sample.name} now matches: drop it from SAMPLE_HELD`);
  }
  assert.deepEqual(unexpected, [], `formatting sample parity moved:\n\n${unexpected.join('\n\n')}`);
});

test('the formatting guide carries the held divergences, so the guide and this list cannot drift', () => {
  const guide = readFileSync(join(import.meta.dirname, '../src/handbook/guides/document-formatting.md'), 'utf8');
  assert.match(guide, /test\/markdown-parity\.test\.mjs/, 'the guide never names the test that holds its list');
  assert.match(guide, /only shrinks/, 'the guide never says the list only shrinks');
  for (const marker of ['__bold__', '***both***', 'snake_case_name', '[label][ref]', '`[^1]`', '<!-- a comment -->', '&copy;', '~~~', 'four-space indented code']) {
    assert.ok(guide.includes(marker), `the guide never names the held construct ${marker}`);
  }
});
