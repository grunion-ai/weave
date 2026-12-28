import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderMarkdown, renderDocumentPage, parseBlocks } from '../src/markdown.js';

test('headings and paragraphs', () => {
  const html = renderMarkdown('# Title\n\nSome **bold** and *italic* and `code`.');
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<code>code<\/code>/);
});

test('links, images, strikethrough', () => {
  const html = renderMarkdown('See [docs](https://example.com) and ![alt](img.png) and ~~gone~~.');
  assert.match(html, /<a href="https:\/\/example.com" target="_blank" rel="noopener">docs<\/a>/, 'a link that leaves weave opens a new tab');
  assert.match(html, /<img src="img.png" alt="alt">/);
  assert.match(html, /<del>gone<\/del>/);
});

test('code blocks preserve content and escape html', () => {
  const html = renderMarkdown('```js\nconst a = 1 < 2;\n```');
  assert.match(html, /<pre><code class="language-js">const a = 1 &lt; 2;<\/code><\/pre>/);
});

test('lists with nesting and task items', () => {
  const html = renderMarkdown('- one\n- two\n  - nested\n- [x] done\n- [ ] todo');
  assert.match(html, /<ul><li>one<\/li><li>two<ul><li>nested<\/li><\/ul><\/li>/);
  assert.match(html, /<input type="checkbox" disabled checked> done/);
  assert.match(html, /<input type="checkbox" disabled> todo/);
});

test('ordered lists', () => {
  const html = renderMarkdown('1. first\n2. second');
  assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
});

test('blockquote and hr', () => {
  const html = renderMarkdown('> quoted text\n\n---');
  assert.match(html, /<blockquote><p>quoted text<\/p>\n<\/blockquote>/);
  assert.match(html, /<hr>/);
});

test('tables', () => {
  const html = renderMarkdown('| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |');
  assert.match(html, /<table><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead>/);
  assert.match(html, /<td>1<\/td><td>2<\/td>/);
});

test('entity mentions resolve via callback', () => {
  const resolve = (kind, ref) =>
    kind === 'entity' && ref === 'Task#12' ? { href: '/e/abc', label: 'Task #12 — Fix login' } : null;
  const html = renderMarkdown('Blocked by [[Task#12]] and [[Task#12|the login fix]] and [[Nope#9]].', { resolveMention: resolve });
  assert.match(html, /<span class="k k-rel kind-entity"><a class="mention mention-entity" href="\/e\/abc" [^>]*><span class="k-label">Task #12 — Fix login<\/span><\/a><\/span>/);
  assert.match(html, /<span class="k-label">the login fix<\/span>/);
  assert.match(html, /<span class="mention broken">Nope#9<\/span>/);
});

test('html is escaped in text', () => {
  const html = renderMarkdown('Evil <script>alert(1)</script> text');
  assert.ok(!html.includes('<script>'));
  assert.match(html, /&lt;script&gt;/);
});

test('parseBlocks block structure', () => {
  const blocks = parseBlocks('# H\n\npara\n\n```\ncode\n```\n\n- a\n- b\n\n| X |\n|---|\n| 1 |');
  assert.deepEqual(blocks.map((b) => b.type), ['heading', 'paragraph', 'code', 'list', 'table']);
});

test('full document page renders standalone html', () => {
  const page = renderDocumentPage({ title: 'My Doc', subtitle: 'Task #4', markdown: '# Hi\n\nBody' });
  assert.match(page, /^<!doctype html>/);
  assert.match(page, /<title>My Doc<\/title>/);
  assert.match(page, /<h1>Hi<\/h1>/);
  assert.match(page, /Task #4/);
});

test('a rendered document page gives every code block a copy button', () => {
  const page = renderDocumentPage({ title: 'D', subtitle: '', markdown: '```js\nconst x = 1;\n```' });
  assert.match(page, /code-copy/, 'the page builds a copy control for its code blocks');
  assert.match(page, /pre:not\(\.mermaid\)/, 'a mermaid diagram is a picture, not code to copy');
  assert.match(page, /position: absolute/, 'the button is pinned rather than pushed into the flow');
  assert.match(page, /@media print \{[\s\S]*?\.code-copy \{ display: none/,
    'a printed page (and every PDF export) must not carry a button');
  assert.match(page, /navigator\.clipboard/, 'copying uses the clipboard API');
});

test('isHtmlDocument: a complete HTML file, not a markdown doc with an HTML block', async () => {
  const { isHtmlDocument } = await import('../src/markdown.js');
  assert.ok(isHtmlDocument('<!DOCTYPE html>\n<html>'));
  assert.ok(isHtmlDocument('  <!doctype HTML>'));
  assert.ok(isHtmlDocument('<html lang="en"><body>'));
  assert.ok(!isHtmlDocument('# Heading\n\n<div>block</div>'));
  assert.ok(!isHtmlDocument('<div>just a block</div>'));
  assert.ok(!isHtmlDocument(''));
  assert.ok(!isHtmlDocument(null));
});

test('hard line breaks: two trailing spaces or a backslash become <br>', () => {
  assert.match(renderMarkdown('a  \nb'), /<p>a<br>\nb<\/p>/);
  assert.match(renderMarkdown('a\\\nb'), /<p>a<br>\nb<\/p>/);
  assert.match(renderMarkdown('> a  \n> b'), /a<br>/);
  assert.doesNotMatch(renderMarkdown('a\nb'), /<br>/);
  assert.doesNotMatch(renderMarkdown('a  '), /<br>/);
});

test('a mention-free document page carries no mention class, so no wait may key on the bare word', () => {
  const page = renderDocumentPage({ title: 'T', subtitle: 'S', markdown: 'A plain paragraph with no chips.' });
  assert.match(page, /mention/, 'the page script names .mention-caret even with nothing to mention');
  assert.doesNotMatch(page, /class="mention/, 'and nothing on it is a chip');
  const waiter = readFileSync(join(import.meta.dirname, 'slash-commands.test.mjs'), 'utf8');
  assert.doesNotMatch(waiter, /includes\('mention'\)/, 'a doc.html wait on the bare word never waits, so the GET races the PUT');
});

test('an exported page carries its chip stylesheet and favicon, so neither needs the serving origin (Issue #1600)', () => {
  const page = renderDocumentPage({ title: 'T', subtitle: '', markdown: 'plain words' });
  assert.doesNotMatch(page, /href="\/chip\.css"/, 'a root-relative stylesheet 404s from disk');
  assert.match(page, /\.k-rel, \.k-doc/, 'chip.css is inlined, so a chip keeps its outline wherever the file is opened');
  assert.doesNotMatch(page, /href="\/brand\/weave-favicon\.svg"/, 'the favicon travels with the page');
  assert.match(page, /href="data:image\/svg\+xml,/, 'as a data URI');
});

test('with an origin an exported page links mermaid, highlighting and the editor library absolutely (Issue #1600)', () => {
  const page = renderDocumentPage({ title: 'T', markdown: '```mermaid\ngraph LR\n  A --> B\n```\n\n```js\nconst x = 1;\n```', origin: 'https://weave.example' });
  assert.match(page, /src="https:\/\/weave\.example\/vendor\/mermaid\.min\.js"/);
  assert.match(page, /href="https:\/\/weave\.example\/vendor\/vditor\/dist\/js\/highlight\.js\/styles\/github\.min\.css"/);
  assert.match(page, /src="https:\/\/weave\.example\/editor-lib\.js"/);
  assert.doesNotMatch(page, /class="wv-export-note"/, 'the bundles resolve, so the page says nothing');
});

test('a served page keeps its bundles root-relative, which is what same-origin means (Issue #1600)', () => {
  const page = renderDocumentPage({ title: 'T', markdown: '```mermaid\ngraph LR\n  A --> B\n```\n\n```js\nconst x = 1;\n```', origin: '' });
  assert.match(page, /src="\/vendor\/mermaid\.min\.js"/, 'a page served from the origin that holds the bundles links them the way it always did');
  assert.match(page, /src="\/editor-lib\.js"/);
  assert.doesNotMatch(page, /class="wv-export-note"/, 'and says nothing, because nothing is missing');
});

test('with no origin an exported page drops the bundles that would 404 and says so once (Issue #1600)', () => {
  const page = renderDocumentPage({ title: 'T', markdown: '```mermaid\ngraph LR\n  A --> B\n```\n\n```js\nconst x = 1;\n```' });
  assert.doesNotMatch(page, /mermaid\.min\.js/, 'a 404 leaves the diagram as source text with no word of why');
  assert.doesNotMatch(page, /highlight\.min\.js/);
  assert.doesNotMatch(page, /editor-lib\.js/);
  assert.match(page, /class="wv-export-note"/, 'one line names what is missing and how to get it');
  assert.match(page, /pre\.mermaid \{ text-align: left; \}/, 'an undrawn diagram reads as the source it is, left aligned, the way the dropped onerror handler left it');
  assert.match(page, /--origin/, 'and names the flag that links them');
});

test('a page with neither a diagram nor a code block says nothing about bundles (Issue #1600)', () => {
  const page = renderDocumentPage({ title: 'T', markdown: '# Hi\n\nJust prose.' });
  assert.doesNotMatch(page, /class="wv-export-note"/, 'a share page and a legal page carry no notice');
});

test('a backslash before ASCII punctuation renders the punctuation alone (Issue #1902)', () => {
  assert.equal(renderMarkdown('\\- X\n').trim(), '<p>- X</p>');
  assert.equal(renderMarkdown('7\\) X\n').trim(), '<p>7) X</p>');
  assert.equal(renderMarkdown('\\*not em\\*').trim(), '<p>*not em*</p>');
  assert.equal(renderMarkdown('a \\\\ b').trim(), '<p>a \\ b</p>');
  assert.equal(renderMarkdown('\\<b\\>').trim(), '<p>&lt;b&gt;</p>');
  assert.equal(renderMarkdown('C:\\dir and \\9').trim(), '<p>C:\\dir and \\9</p>', 'a backslash before a letter or digit stays');
  assert.equal(renderMarkdown('`\\*x\\*`').trim(), '<p><code>\\*x\\*</code></p>', 'escapes inside a code span stay literal');
  assert.match(renderMarkdown('line one\\\nline two'), /line one<br>\nline two/, 'a trailing backslash is still a hard break');
});

test('inline html passes through a sandboxed page and stays source for the applet (Issue #1596)', () => {
  assert.match(renderMarkdown('press <kbd>K</kbd> now'), /press <kbd>K<\/kbd> now/);
  assert.match(renderMarkdown('press <kbd>K</kbd> now', { rawHtml: false }), /&lt;kbd&gt;K&lt;\/kbd&gt;/);
});

test('inline html passthrough refuses scripts, frames and event handlers (Issue #1596)', () => {
  for (const source of ['<script>alert(1)</script>', '<iframe src="/x"></iframe>', '<object data="/x"></object>']) {
    const html = renderMarkdown(`before ${source} after`);
    assert.doesNotMatch(html, /<(script|iframe|object)/, `${source} reached the page as a tag`);
  }
  const handler = renderMarkdown('text <span onclick="alert(1)">x</span> text');
  assert.match(handler, /<span>x<\/span>/, 'the span survives');
  assert.doesNotMatch(handler, /onclick/, 'its handler does not');
  assert.doesNotMatch(renderMarkdown('text <a href="javascript:alert(1)">x</a> text'), /javascript:/);
});

test('autolinks and bare urls become links, as they do in the editor (Issue #1596)', () => {
  assert.match(renderMarkdown('<https://example.com> here'), /<a href="https:\/\/example\.com"[^>]*>https:\/\/example\.com<\/a>/);
  assert.match(renderMarkdown('see https://example.com here'), /<a href="https:\/\/example\.com"[^>]*>https:\/\/example\.com<\/a>/);
  assert.match(renderMarkdown('mail me@example.com now'), /<a href="mailto:me@example\.com">me@example\.com<\/a>/);
  assert.match(renderMarkdown('(https://example.com/a) tail'), /<a href="https:\/\/example\.com\/a"/, 'a wrapping bracket is not part of the url');
  assert.doesNotMatch(renderMarkdown('[label](https://example.com)'), /example\.com<\/a>/, 'a labelled link keeps its label');
  assert.doesNotMatch(renderMarkdown('`https://example.com`'), /<a /, 'a url in code stays code');
});

test('setext headings, ordered-list starts and link titles match the editor (Issue #1596)', () => {
  assert.match(renderMarkdown('Title\n=====\n'), /<h1>Title<\/h1>/);
  assert.match(renderMarkdown('Title\n-----\n'), /<h2>Title<\/h2>/);
  assert.match(renderMarkdown('***\n'), /<hr>/, 'a rule with no paragraph over it is still a rule');
  assert.match(renderMarkdown('---\n'), /<hr>/);
  assert.match(renderMarkdown('3. three\n4. four\n'), /<ol start="3">/);
  assert.match(renderMarkdown('1. one\n'), /<ol>/, 'a list that starts at one carries no start');
  assert.match(renderMarkdown('[label](https://example.com "The title")'), /title="The title"/);
  assert.doesNotMatch(renderMarkdown('[label](https://example.com "The title")'), /\[label\]/, 'the title no longer leaves the link as source');
});

test('a lazy continuation line stays inside its list item and its quote (Issue #1596)', () => {
  const list = renderMarkdown('- one\ncontinued\n- two');
  assert.match(list, /<li>one\ncontinued<\/li>/, 'the continuation line left the item');
  assert.doesNotMatch(list, /<\/ul>\n?<p>continued/, 'the continuation line became its own paragraph');
  const quote = renderMarkdown('> quoted\ncontinued');
  assert.match(quote, /<blockquote><p>quoted\ncontinued<\/p>/, 'the continuation line left the quote');
  assert.match(renderMarkdown('- one\n\n# After'), /<h1>After<\/h1>/, 'a real block after a list still ends it');
});

test('math carries its own element, so the tex survives emphasis and KaTeX can read it (Issue #1596)', () => {
  assert.match(renderMarkdown('E is $E=mc^2$ here'), /<span class="language-math">E=mc\^2<\/span>/);
  assert.match(renderMarkdown('$\\sum_{i=1}^{n} c_i$'), /<span class="language-math">\\sum_\{i=1\}\^\{n\} c_i<\/span>/, 'the underscores are no longer eaten by emphasis');
  assert.match(renderMarkdown('$$\na^2 + b^2\n$$\n'), /<div class="language-math">a\^2 \+ b\^2<\/div>/);
  assert.match(renderMarkdown('cost $100 and $200 today'), /cost \$100 and \$200 today/, 'a price is not a formula');
  assert.doesNotMatch(renderMarkdown('E is $E=mc^2$ here'), /\$E=mc/, 'the delimiters do not reach the page');
});

test('a served page with math links KaTeX, and an offline export says it did not (Issue #1596)', () => {
  const served = renderDocumentPage({ title: 'T', subtitle: '', markdown: 'r is $x^2$', origin: '' });
  assert.match(served, /katex\/katex\.min\.js/);
  assert.match(served, /katex\/katex\.min\.css/);
  assert.match(served, /katex\/mhchem\.min\.js/, 'mhchem carries the chemistry the handbook promises');
  assert.match(served, /renderToString/);
  const offline = renderDocumentPage({ title: 'T', subtitle: '', markdown: 'r is $x^2$' });
  assert.doesNotMatch(offline, /katex\.min\.js/, 'an offline file links nothing that would 404');
  assert.match(offline, /wv-export-note/);
  assert.match(offline, /typeset maths/);
  assert.doesNotMatch(renderDocumentPage({ title: 'T', subtitle: '', markdown: 'plain words', origin: '' }), /katex/, 'a page with no math links no KaTeX');
});

function scannedChars(run) {
  const exec = RegExp.prototype.exec;
  const indexOf = String.prototype.indexOf;
  let chars = 0;
  RegExp.prototype.exec = function (input) {
    const str = String(input);
    const from = this.global || this.sticky ? this.lastIndex : 0;
    const m = exec.call(this, str);
    chars += this.sticky ? (m ? m[0].length : 1) : (m ? m.index + m[0].length : str.length) - from;
    return m;
  };
  String.prototype.indexOf = function (needle, from = 0) {
    const at = indexOf.call(this, needle, from);
    chars += (at < 0 ? this.length : at + String(needle).length) - from;
    return at;
  };
  try { run(); } finally {
    RegExp.prototype.exec = exec;
    String.prototype.indexOf = indexOf;
  }
  return chars;
}

for (const [shape, unit] of [['image openers', '!['], ['double-bracket openers', '[['], ['link openers', '['], ['links with an unclosed address', '[a](b']]) {
  test(`text made of unclosed ${shape} renders with work linear in its length (Issue #1997)`, () => {
    const small = scannedChars(() => renderMarkdown(unit.repeat(2000)));
    const large = scannedChars(() => renderMarkdown(unit.repeat(8000)));
    assert.ok(large <= small * 6, `four times the text scanned ${(large / small).toFixed(1)} times the characters (${small} then ${large})`);
  });
}

function fastestMs(run) {
  let best = Infinity;
  for (let k = 0; k < 3; k++) {
    const t = performance.now();
    run();
    best = Math.min(best, performance.now() - t);
  }
  return best;
}

for (const [shape, unit] of [['an email-shaped run with dots', 'a.'], ['an email-shaped run after one at sign', 'b.'], ['a run with a second at sign', 'c.']]) {
  test(`an unclosed autolink opener followed by ${shape} renders in time linear in its length (Issue #2022)`, () => {
    const head = shape.includes('after one') || shape.includes('second') ? '<x@' : '<';
    const tail = shape.includes('second') ? '@' : '';
    const text = (n) => head + unit.repeat(n) + tail;
    const small = fastestMs(() => renderMarkdown(text(5000)));
    const large = fastestMs(() => renderMarkdown(text(20000)));
    assert.ok(large <= small * 8 + 10, `four times the text took ${(large / small).toFixed(1)} times as long (${small.toFixed(1)} ms then ${large.toFixed(1)} ms)`);
  });
}

test('angle-bracket autolinks render exactly as they did before the bounded scan (Issue #2022)', () => {
  const edge = [
    '<https://e.com/a?b=1&c=2> <mailto:a@b.co> <a@b.co> <a.b+c@d.e.f>',
    '<a@b> <a@.b> <a@b.> <@b.c> <a@b@c.d> <a@b.c d> <a b@c.d> <https://e.com <x>',
    '<<a@b.co>> <a@b.c<d> <javascript:alert(1)> <ftp://x.y/z> <1a:b> <b>bold</b>',
  ];
  assert.deepEqual(edge.map((e) => renderMarkdown(e)), ["<p><a href=\"https://e.com/a?b=1&amp;c=2\" target=\"_blank\" rel=\"noopener\">https://e.com/a?b=1&amp;c=2</a> <a href=\"mailto:a@b.co\">mailto:a@b.co</a> <a href=\"mailto:a@b.co\">a@b.co</a> <a href=\"mailto:a.b+c@d.e.f\">a.b+c@d.e.f</a></p>\n","<p>&lt;a@b&gt; &lt;a@.b&gt; &lt;a@b.&gt; &lt;@b.c&gt; &lt;a@<a href=\"mailto:b@c.d\">b@c.d</a>&gt; &lt;<a href=\"mailto:a@b.c\">a@b.c</a> d&gt; <a b@c.d> &lt;<a href=\"https://e.com\" target=\"_blank\" rel=\"noopener\">https://e.com</a> <x></p>\n","<p>&lt;<a href=\"mailto:a@b.co\">a@b.co</a>&gt; &lt;<a href=\"mailto:a@b.c\">a@b.c</a><d> &lt;javascript:alert(1)&gt; &lt;ftp://x.y/z&gt; &lt;1a:b&gt; <b>bold</b></p>\n"]);
});

for (const [shape, text] of [
  ['spaces then a letter', (n) => 'a' + ' '.repeat(n) + 'x'],
  ['tabs then a letter', (n) => 'a' + '\t'.repeat(n) + 'x'],
  ['spaces then a line break', (n) => 'a' + ' '.repeat(n) + '\nb'],
]) {
  test(`a long run of ${shape} renders in time linear in its length (Issue #2158)`, () => {
    const small = fastestMs(() => renderMarkdown(text(5000)));
    const large = fastestMs(() => renderMarkdown(text(20000)));
    assert.ok(large <= small * 8 + 10, `four times the text took ${(large / small).toFixed(1)} times as long (${small.toFixed(1)} ms then ${large.toFixed(1)} ms)`);
  });
}

test('hard breaks and trailing spaces render exactly as they did before the linear scan (Issue #2158)', () => {
  const edge = [
    'a  \nb', 'a \nb', 'a\\\nb', 'a\\\\\nb', 'a   \\\nb', 'a\t\t\nb', 'a \t \nb',
    'a  \n  \nb', 'a  \nb  \nc\\\nd \ne', 'trailing   ', 'trailing\t \t', 'tab\t  \nx',
    '**a**  \n*b*\\\n`c`  ', '- item  \n  next\\\n  last  ',
  ];
  assert.deepEqual(edge.map((e) => renderMarkdown(e)), ["<p>a<br>\nb</p>\n","<p>a \nb</p>\n","<p>a<br>\nb</p>\n","<p>a\\<br>\nb</p>\n","<p>a   <br>\nb</p>\n","<p>a\t\t\nb</p>\n","<p>a \t \nb</p>\n","<p>a</p>\n<p>b</p>\n","<p>a<br>\nb<br>\nc<br>\nd \ne</p>\n","<p>trailing</p>\n","<p>trailing</p>\n","<p>tab\t<br>\nx</p>\n","<p><strong>a</strong><br>\n<em>b</em><br>\n<code>c</code></p>\n","<ul><li>item<br>\nnext<br>\nlast</li></ul>\n"]);
});

test('links, images and mentions render exactly as they did before the linear scan (Issue #1997)', () => {
  const edge = [
    '![](x.png) and ![alt](y.png "t") and ![a](z.png \'q\')',
    '[](x) [a]( b ) [a](b "t") [a](b \'t\') [a](b "t" ) [a](b "t"x) [a](b c)',
    '[a [b](c) d](e) ![![x](y)](z) [x]((y)) [a](<b>) [a](b)c)',
    '[[Task#1]] then [[a|label]] and [[b and ]] [[ ]]',
    '[a](javascript:alert(1)) ![i](javascript:x) [a](https://e.com/p_q?r=1&s=2 "T&<")',
    '[a]\n(b) [a](b\n"t") [a]( b ) [a](b )',
    '**[a](b)** *[c](d)* `[e](f)` [g](h) ~~[i](j)~~ [k](l "m") ]] [[ ](',
  ];
  assert.deepEqual(edge.map((e) => renderMarkdown(e)), ["<p><img src=\"x.png\" alt=\"\"> and <img src=\"y.png\" alt=\"alt\" title=\"t\"> and <img src=\"z.png\" alt=\"a\"></p>\n","<p>[](x) <a href=\"b\">a</a> <a href=\"b\" title=\"t\">a</a> <a href=\"b\">a</a> <a href=\"b\" title=\"t\">a</a> [a](b &quot;t&quot;x) [a](b c)</p>\n","<p><a href=\"c\">a [b</a> d](e) <img src=\"y\" alt=\"![x\">](z) <a href=\"(y\">x</a>) <a href=\"&lt;b&gt;\">a</a> <a href=\"b\">a</a>c)</p>\n","<p><span class=\"mention broken\">Task#1</span> then <span class=\"mention broken\">a|label</span> and <span class=\"mention broken\">b and </span> <span class=\"mention broken\"> </span></p>\n","<p>a) i <a href=\"https://e.com/p_q?r=1&amp;s=2\" target=\"_blank\" rel=\"noopener\" title=\"T&amp;&lt;\">a</a></p>\n","<p>[a]\n(b) <a href=\"b\" title=\"t\">a</a> <a href=\"b\">a</a> <a href=\"b\">a</a></p>\n","<p><strong><a href=\"b\">a</a></strong> <em><a href=\"d\">c</a></em> <code>[e](f)</code> <a href=\"h\">g</a> <del><a href=\"j\">i</a></del> <a href=\"l\" title=\"m\">k</a> ]] [[ ](</p>\n"]);
});

test('a list whose first item is indented renders balanced nested HTML (Issue #1986)', () => {
  const count = (html, re) => (html.match(re) || []).length;
  for (const md of ['  - a\n- b', '      - a\n- b', '  1. a\n2. b']) {
    const html = renderMarkdown(md);
    assert.equal(html.includes('undefined'), false, `${JSON.stringify(md)} -> ${html}`);
    assert.equal(count(html, /<(ul|ol)>/g), count(html, /<\/(ul|ol)>/g), html);
    assert.equal(count(html, /<li>/g), count(html, /<\/li>/g), html);
  }
  assert.equal(renderMarkdown('  - a\n- b'), '<ul><li>a</li><li>b</li></ul>\n');
  assert.equal(renderMarkdown('  - a\n    - b\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>\n');
});

test('a 10 MB email-shaped run renders without a stack overflow and links nothing past 254 characters (Issue #2025)', () => {
  const run = 'b.'.repeat(5_000_000);
  for (const input of ['x@' + run, '<x@' + run]) {
    const html = renderMarkdown(input);
    const linkTexts = [...html.matchAll(/<a [^>]*>([^<]*)<\/a>/g)].map((link) => link[1]);
    assert.deepEqual(linkTexts.filter((text) => text.length > 254), []);
  }
  const edge = 'a'.repeat(64) + '@' + 'b'.repeat(63) + '.' + 'c'.repeat(63) + '.' + 'd'.repeat(61);
  assert.equal(edge.length, 254);
  assert.match(renderMarkdown(`mail ${edge} now`), new RegExp(`<a href="mailto:${edge}">${edge}</a>`), 'a 254-character address still links');
  assert.doesNotMatch(renderMarkdown(`mail ${edge}e now`), /<a /, 'a 255-character address is not an address');
});
