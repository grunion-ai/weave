import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { launch } from './lib/browser.mjs';
import { FORMATTING_SAMPLES } from '../src/handbook.js';

const UNTOUCHED = {
  'runs of blank lines': '# Title\n\n\n\nFirst.\n\n\n\n\nSecond with snake_case and a > b.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n',
  'capital task boxes': '* [X] done\n* [ ] open\n',
  'Windows line ends': '# Title\r\n\r\nOne_two.\r\n\r\n- a\r\n- b\r\n',
  'escaped brackets': 'See \\[\\[not a reference\\]\\] here.\n',
  'a footnote and link definitions': 'Text[^1] and [site][s].\n\n[^1]: note\n\n[s]: https://example.com\n',
  'an HTML comment and a diagram': '<!-- keep me -->\n\n```mermaid\ngraph TD\n  A --> B\n```\n',
};

const EDITED = [
  ['deep nesting in an ordered list', '1. one\n   - nested\n     1. deep\n2. two\n', '1. oneX\n   - nested\n     1. deep\n2. two\n'],
  ['a task list under an ordered item', '1. one\n   - [x] a\n   - [ ] b\n     - c\n', '1. oneX\n   - [x] a\n   - [ ] b\n     - c\n'],
  ['identifiers, comparisons and a bare link', 'one \\*x\\* MAX_FILE_SIZE ~60px [x] a < b > c https://example.com/a_b/c ok', 'oneX \\*x\\* MAX_FILE_SIZE ~60px [x] a < b > c https://example.com/a_b/c ok\n'],
  ['inline HTML', 'one <kbd>K</kbd> an injected <style> tag', 'oneX <kbd>K</kbd> an injected <style> tag\n'],
  ['inline math', 'one $x^2\\,dx$ and $\\frac{a}{b}_1$ for $939', 'oneX $x^2\\,dx$ and $\\frac{a}{b}_1$ for $939\n'],
  ['references', 'one [[https://example.com/a_b/]] [[Note#1|x_y ~z]]', 'oneX [[https://example.com/a_b/]] [[Note#1|x_y ~z]]\n'],
  ['code spans that hold spaces and backticks', 'one `## ` and `` `x` `` end', 'oneX `## ` and `` `x` `` end\n'],
  ['an image inside a sentence', 'one ![a dot](/dot.png "Dot") two\n', 'oneX ![a dot](/dot.png "Dot") two\n'],
  ['code inside bold', 'one **bold `code` text**', 'oneX **bold `code` text**\n'],
  ['a table', '| one | b |\n| --- | ---: |\n| x<br>y | `p\\|q` |\n| | c_d_e |\n', '| oneX | b |\n| --- | ---: |\n| x<br>y | `p\\|q` |\n| | c_d_e |\n'],
  ['cells that look like a rule, a list or a heading', '| one | b |\n| --- | --- |\n| \\| --- \\| | - x |\n| # y | --- |\n| 1. z | = |\n', '| oneX | b |\n| --- | --- |\n| \\| --- \\| | - x |\n| # y | --- |\n| 1. z | = |\n'],
  ['a table cell whose code holds bare pipes', '| one | b |\n| --- | --- |\n| Table | `| a | b |` |\n', '| oneX | b |\n| --- | --- |\n| Table | `\\| a \\| b \\|` |\n'],
  ['a fence that holds a fence', '````md\none\n```js\nx\n```\n````\n', '````md\noneX\n```js\nx\n```\n````\n'],
  ['a fence set one space deep in a list item', '- one\n\n   ```ts file=a.ts\n   let kept = 1;\n   ```\n- two\n', '- oneX\n  ```ts file=a.ts\n  let kept = 1;\n  ```\n- two\n'],
  ['a fence set one space deep in a quote', '> one\n>\n>  ```\n>  kept\n>  ```\n', '> oneX\n>\n> ```\n> kept\n> ```\n'],
  ['a linked image', 'one [![a dot](/dot.png)](https://example.com/a) two\n', 'oneX [![a dot](/dot.png)](https://example.com/a) two\n'],
  ['a linked image in bold beside a word', 'one **[![a](/a.png) b](https://example.com/a)**\n', 'oneX [**![a](/a.png) b**](https://example.com/a)\n'],
  ['link titles that hold quotes and a link target that holds spaces', 'one [a](https://e.co "t \\"q\\" z") [b](<https://e.co/a b>) [c](https://e.co/a_(b))\n', 'oneX [a](https://e.co "t \\"q\\" z") [b](<https://e.co/a b>) [c](https://e.co/a_(b))\n'],
  ['lines that would open a heading, a list or a rule', 'one\n\\# not\n\\- not\n1\\. not\n\\+ not\n\\---\n', 'oneX\n\\# not\n\\- not\n1\\. not\n\\+ not\n\\---\n'],
  ['a paragraph that starts like a numbered item', '1986\\. one\n', '1986\\. oneX\n'],
  ['a link definition', '[one]: https://example.com/a_b "T"\n\nSee.\n', '[oneX]: https://example.com/a_b "T"\n\nSee.\n'],
  ['Windows line ends', 'one\r\n\r\n- a_b\r\n- c\r\n\r\nEnd.\r\n', 'oneX\r\n\r\n- a_b\r\n- c\r\n\r\nEnd.\r\n'],
  ['line ends of both kinds', 'one\n\n- a_b\r\n- c\r\n\r\nEnd.', 'oneX\n\n- a_b\r\n- c\r\n\r\nEnd.\n'],
  ['a link that has no text', 'one [](https://example.com/guide) two\n\n## [](#a) b\n', 'oneX [](https://example.com/guide) two\n\n## [](#a) b\n'],
  ['a heading with a link that has no text', '## [](#setup) one\n', '## [](#setup) oneX\n'],
  ['an unclosed fence below a link definition', 'See.\n\n[s]: https://example.com\n\n```\none\n', 'See.\n\n[s]: https://example.com\n\n```\noneX\n```\n'],
  ['an escaped bracket that a definition would turn into a link', 'one \\[s\\] z.\n\n[s]: https://example.com\n', 'oneX \\[s\\] z.\n\n[s]: https://example.com\n'],
  ['angle brackets around an address', 'one &lt;a@b.co&gt; z\n', 'oneX &lt;a@b.co> z\n'],
  ['line breaks inside a list item', '- one<br><br>second\n- next\n', '- oneX<br><br>second\n- next\n'],
  ['a line break before a marker', 'one:<br>- red\n', 'oneX:<br>- red\n'],
  ['a line break inside a heading', '### one<br>two\n', '### oneX<br>two\n'],
  ['escaped dollar signs and references', 'one \\$x\\$ \\[\\[Note#1\\]\\]\n', 'oneX \\$x\\$ \\[[Note#1]]\n'],
  ['an image name with one bracket', 'one ![a \\] b](/x.png)\n', 'oneX ![a \\] b](/x.png)\n'],
  ['a link definition inside a list item', '- one [docs]\n- Then build\n\n  [docs]: https://example.com/a_b "T"\n\nMore in [docs].\n', '- oneX [docs](https://example.com/a_b "T")\n- Then build\n\n  [docs]: https://example.com/a_b "T"\n\nMore in [docs].\n'],
  ['a definition inside a quote that stands twice', '> one\n>\n> [d]: https://example.com/1\n\n[d]: https://example.com/2\n\nSee [d].\n', '> oneX\n>\n> [d]: https://example.com/1\n\n[d]: https://example.com/2\n\nSee [d].\n'],
  ['a one-word footnote inside a list', '- one costs a lot[^a].\n- x\n\n  [^a]: Really\n', '- oneX costs a lot[^a].\n- x\n\n  [^a]: Really\n'],
  ['a line break at the end of a source line', 'Type: one<br>\nDefault: none\n', 'Type: oneX<br>\nDefault: none\n'],
  ['emphasis inside emphasis', '*Note: one *object* is new.*\n', '*Note: oneX object is new.*\n'],
  ['a rule and an HTML block inside a list item', '- one\n\n  ***\n\n  z\n  <div>k</div>\n\n  - deep\n- two\n', '- oneX\n  ***\n\n  z\n  <div>k</div>\n\n  - deep\n- two\n'],
  ['a bullet that starts like a number and wraps', '- 1986. one\n    more\n- z\n', '- 1986. oneX\n          more\n- z\n'],
  ['a bullet whose lines are indented', '- config: one\n    a:\n      b: 2\n- z\n', '- config: oneX\n    a:\n  b: 2\n- z\n'],
  ['a task that wraps over two lines', '- [ ] one\n  more\n- [x] z\n', '- [ ] oneX\n  more\n- [x] z\n'],
  ['a list item that opens with code', '- one\n- ```js\n  x\n  ```\n', '- oneX\n- ```js\n  x\n  ```\n'],
];

const TAIL = '\n\nTail one here.\n\nMiddle para.\n\n- a\n- b\n\nEnd of it.\n';
const AROUND = {
  'a table whose header has more cells than its delimiter row': `Intro\n\n| a | b | c |\n|---|---|\n| 1 | 2 | 3 |${TAIL}`,
  'a table whose header has fewer cells than its delimiter row': `| a | b |\n|---|---|---|\n| 1 | 2 | 3 |${TAIL}`,
  'an uneven table right under a sentence': `Text line\n| a | b | c |\n|---|---|\n| 1 | 2 | 3 |${TAIL}`,
  'a sentence that runs into a table header': `See: | a | b |\n|---|---|\n| \`1|x\` | 2 |${TAIL}`,
  'an uneven table without outer pipes': `a | b | c\n---|---\n1 | 2${TAIL}`,
  'an indented uneven table': `x\n\n  | a | b | c |\n  |---|---|${TAIL}`,
  'two uneven tables': `| a | b | c |\n|---|---|\n\nx\n\n| d | e | f |\n|---|---|${TAIL}`,
  'a link definition written twice': `See [s].\n\n[s]: https://example.com/1\n\n[s]: https://example.com/2${TAIL}`,
  'link definitions that differ in case': `See [s].\n\n[s]: https://example.com/1\n[S]: https://example.com/2${TAIL}`,
  'a footnote written twice': `Text[^1].\n\n[^1]: a\n\n[^1]: b${TAIL}`,
};

const PAGES = [
  ...FORMATTING_SAMPLES.map((s) => s.doc),
  ...readdirSync(new URL('../src/handbook/guides/', import.meta.url)).map((f) => readFileSync(new URL(`../src/handbook/guides/${f}`, import.meta.url), 'utf8')),
];

globalThis.window ??= globalThis;
await import('../public/vendor/vditor/dist/js/lute/lute.min.js');
const lute = globalThis.Lute.New();
lute.SetSanitize(false);
const rendered = (md) => lute.Md2HTML(md).replace(/>\s+</g, '><').replace(/\s+/g, ' ').replace(/<\/?p>/g, '').replace(/ ?<br ?\/?> ?/g, '<br>').trim();

const codePipes = (md) => md.replace(/^\|.*$/gm, (row) => row.replace(/`[^`]*`/g, (code) => code.replace(/(?<!\\)\|/g, '\\|')));

for (const engine of ['chromium', 'webkit']) {
  let tableRef;
  const s = await launch(`tiptap fidelity (${engine})`, (weave) => {
    weave.createSpace({ name: 'Scratch' });
    tableRef = weave.createTable({ space: 'Scratch', name: 'Note' });
  }, { engine });
  if (!s) continue;
  const { base, browser, weave } = s;
  const ROOT = '.wv-tiptap .ProseMirror[contenteditable="true"]';

  async function open(doc) {
    const e = weave.createEntity(tableRef, { name: 'Fidelity' });
    weave.setDoc(e.id, doc, 'Description');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => localStorage.setItem('weave.editor', 'tiptap'));
    const writes = [];
    page.on('request', (r) => { if (r.method() === 'PUT' && r.url().endsWith('/doc')) writes.push(r.postDataJSON().doc); });
    await page.goto(`${base}/#/entity/${e.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(ROOT, { timeout: 30000 });
    return { page, writes, stored: () => weave.readEntity(e.id).docs.Description };
  }

  test(`${engine}: opening a document, clicking into it and leaving writes nothing`, async () => {
    for (const [name, doc] of Object.entries(UNTOUCHED)) {
      const { page, writes, stored } = await open(doc);
      try {
        const before = stored();
        await page.click(ROOT);
        await page.evaluate(async () => { document.activeElement.blur(); await window.__weaveFlushDocSaves(); });
        assert.deepEqual(writes, [], name);
        assert.equal(stored(), before, name);
      } finally { await page.close(); }
    }
  });

  test(`${engine}: an edit after runs of blank lines leaves every other block byte for byte`, async () => {
    const doc = UNTOUCHED['runs of blank lines'];
    const { page, stored } = await open(doc);
    try {
      await page.evaluate(async () => {
        const { tiptap } = [...window.__weaveEditors][0];
        tiptap.chain().focus('end').insertContent('last').run();
        await window.__weaveFlushDocSaves();
      });
      assert.equal(stored(), `${doc.trimEnd()}\n\nlast\n`);
    } finally { await page.close(); }
  });

  test(`${engine}: a key typed in one block leaves the blocks around an odd one byte for byte`, async () => {
    for (const [name, doc] of Object.entries(AROUND)) {
      const { page, stored } = await open(doc);
      try {
        await page.evaluate(() => {
          const { tiptap } = [...window.__weaveEditors][0];
          let at = 0;
          tiptap.state.doc.descendants((n, pos) => { if (!at && n.isText && n.text.includes('Tail one')) at = pos + 'Tail one'.length; });
          tiptap.commands.focus(at);
        });
        await page.waitForFunction(() => document.activeElement?.classList.contains('ProseMirror'));
        await page.keyboard.type('X');
        await page.evaluate(() => window.__weaveFlushDocSaves());
        assert.equal(stored(), doc.replace('Tail one', 'Tail oneX'), name);
      } finally { await page.close(); }
    }
  });

  test(`${engine}: a table row with more cells than its header keeps the extra text`, async () => {
    const doc = 'one\n\n| a | b |\n|---|---|\n| 1 | 2 | extra 4 |\n\n| a | b |\n|---|---|\n| 1 | 2 |a\n\n> | a | b |\n> |---|---|\n> | 1 | 2 | ✅ |\n\nEnd.\n';
    const { page } = await open('hello\n');
    try {
      const [shown, got] = await page.evaluate((md) => {
        const editor = [...window.__weaveEditors][0];
        editor.setValue(md);
        editor.tiptap.view.dispatch(editor.tiptap.state.tr.insertText('X', 1));
        return [editor.tiptap.view.dom.textContent, editor.getValue()];
      }, doc);
      assert.match(shown, /extra 4[^]*2 \|a[^]*✅/);
      assert.equal(got, `X${doc}`);
    } finally { await page.close(); }
  });

  test(`${engine}: links that show their own address stay an ordinary list or table`, async () => {
    const { page } = await open('hello\n');
    try {
      const types = await page.evaluate(() => ['- See [https://e.co](https://e.co) now\n- two\n', '| a | b |\n|---|---|\n| [me@e.co](mailto:me@e.co) | [x.md](x.md) |\n', '> [https://e.co](https://e.co)\n', '| a | b |\n|---|---|\n| x | y | |\n', '_Note: one _object_ is new._\n'].map((md) => {
        const editor = [...window.__weaveEditors][0];
        editor.setValue(md);
        return editor.tiptap.state.doc.firstChild.type.name;
      }));
      assert.deepEqual(types, ['bulletList', 'table', 'blockquote', 'table', 'paragraph']);
    } finally { await page.close(); }
  });

  test(`${engine}: a block moved into a table cell keeps its text`, async () => {
    const { page } = await open('hello\n');
    try {
      const got = await page.evaluate(() => {
        const editor = [...window.__weaveEditors][0];
        const { tiptap } = editor;
        return ['| c | d |\n| --- | --- |\n| 3 | 4 |', '- x\n  - y', '> q', '```\nlet a;\n```', '## H', '<div>z</div>'].map((block) => {
          editor.setValue(`| a | b |\n| --- | --- |\n| one | 2 |\n\n${block}\n`);
          const { doc, tr } = tiptap.state;
          const at = doc.firstChild.nodeSize;
          const moved = doc.child(1);
          let cell = 0;
          doc.descendants((n, pos) => { if (n.isText && n.text === 'one') cell = pos + 4; });
          tiptap.view.dispatch(tr.delete(at, at + moved.nodeSize).insert(cell, moved));
          return editor.getValue().split('\n')[2];
        });
      });
      assert.deepEqual(got, [
        '| one<br>\\| c \\| d \\|<br>\\| --- \\| --- \\|<br>\\| 3 \\| 4 \\| | 2 |',
        '| one<br>- x<br>- y | 2 |',
        '| one<br>> q | 2 |',
        '| one<br>```<br>let a;<br>``` | 2 |',
        '| one<br>## H | 2 |',
        '| one<br><div>z</div> | 2 |',
      ]);
    } finally { await page.close(); }
  });

  test(`${engine}: a document the reader cannot place keeps all of its text`, async () => {
    const { page } = await open('hello\n');
    try {
      const got = await page.evaluate(() => {
        const editor = [...window.__weaveEditors][0];
        const md = editor.tiptap.markdown;
        const { createLexer } = md;
        const doc = 'First one.\n\nSecond.\n\nThird.\n';
        const edit = (tokensOf) => {
          md.createLexer = () => {
            const lexer = createLexer();
            return { lex: (text) => { const { links } = lexer.tokens; return Object.assign(tokensOf(lexer.lex(text)), { links }); } };
          };
          editor.setValue(doc);
          md.createLexer = createLexer;
          editor.tiptap.view.dispatch(editor.tiptap.state.tr.insertText('X', 1));
          return editor.getValue();
        };
        return [
          edit((tokens) => tokens.filter((t) => !t.raw.startsWith('Second'))),
          edit((tokens) => tokens.map((t) => (t.raw.startsWith('Second') ? { ...t, raw: 'Sec\nond.' } : t))),
          edit((tokens) => tokens.slice(0, 2)),
        ];
      });
      for (const text of got) assert.equal(text, 'XFirst one.\n\nSecond.\n\nThird.\n');
    } finally { await page.close(); }
  });

  test(`${engine}: a key in a long list or table reads the rest of it once`, async () => {
    const { page } = await open('hello\n');
    try {
      const read = await page.evaluate(() => {
        const editor = [...window.__weaveEditors][0];
        const md = editor.tiptap.markdown;
        const { createLexer } = md;
        const rows = (f) => Array.from({ length: 200 }, (_, i) => f(i)).join('\n');
        const docs = [
          `${rows((i) => `- one snake_case_${i} \\_lit\\_ a < b &lt;b&gt; https://e.co/a_${i}`)}\n`,
          `${rows((i) => `${i + 1}. one \\*lit\\* foo_bar [x${i}](https://e.co/${i})`)}\n`,
          `| one | b |\n| --- | --- |\n${rows((i) => `| r_${i} \\_z\\_ &lt;b&gt; | https://e.co/a_${i} |`)}\n`,
        ];
        return docs.map((doc) => {
          editor.setValue(doc);
          const type = () => {
            let at = 0;
            editor.tiptap.state.doc.descendants((n, pos) => { if (!at && n.isText && n.text.includes('one')) at = pos + 3; });
            editor.tiptap.view.dispatch(editor.tiptap.state.tr.insertText('X', at));
          };
          type();
          let chars = 0;
          md.createLexer = () => {
            const lexer = createLexer();
            const lex = lexer.lex.bind(lexer);
            return Object.assign(lexer, { lex: (text) => { chars += text.length; return lex(text); } });
          };
          type();
          md.createLexer = createLexer;
          return chars / doc.length;
        });
      });
      for (const times of read) assert.ok(times < 6, `read ${times.toFixed(1)} times over`);
    } finally { await page.close(); }
  });

  test(`${engine}: typing in a block keeps the rest of that block as written`, async () => {
    const { page } = await open('hello\n');
    try {
      for (const [name, doc, want] of EDITED) {
        const got = await page.evaluate((md) => {
          const editor = [...window.__weaveEditors][0];
          editor.setValue(md);
          let at = 0;
          editor.tiptap.state.doc.descendants((n, pos) => { if (!at && n.isText && n.text.includes('one')) at = pos + n.text.indexOf('one') + 3; });
          editor.tiptap.view.dispatch(editor.tiptap.state.tr.insertText('X', at));
          return editor.getValue();
        }, doc);
        assert.equal(got, want, name);
      }
    } finally { await page.close(); }
  });

  test(`${engine}: keys typed into a wrapped paragraph leave its soft line ends soft, and pasted HTML still joins its lines (Issue #1881)`, async () => {
    const doc = 'First line\nsecond line\nthird line\n\n## A heading\n\n- item one\n  wrapped\n';
    const { page, stored } = await open(doc);
    try {
      const typeAt = async (text, keys) => {
        await page.evaluate((find) => {
          const { tiptap } = [...window.__weaveEditors][0];
          let at = 0;
          tiptap.state.doc.descendants((n, pos) => { if (!at && n.isText && n.text.includes(find)) at = pos + n.text.indexOf(find) + find.length; });
          tiptap.commands.focus(at);
        }, text);
        await page.waitForFunction(() => document.activeElement?.classList.contains('ProseMirror'));
        await page.keyboard.type(keys);
      };
      await typeAt('second line', ' typed');
      await typeAt('item one', ' typed');
      await page.evaluate(() => window.__weaveFlushDocSaves());
      assert.equal(stored(), doc.replace('second line', 'second line typed').replace('item one', 'item one typed'));
      await page.evaluate(() => {
        const editor = [...window.__weaveEditors][0];
        editor.setValue('');
        editor.tiptap.commands.focus('end');
        const data = new DataTransfer();
        data.setData('text/html', '<p>Pasted\n    from a\n    page</p><pre><code>a\n  b</code></pre>');
        document.querySelector('.wv-tiptap .ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      });
      await page.evaluate(() => window.__weaveFlushDocSaves());
      assert.equal(stored(), 'Pasted from a page\n\n```\na\n  b\n```\n');
    } finally { await page.close(); }
  });

  test(`${engine}: a block the reader typed as text stays text`, async () => {
    const { page } = await open('hello\n');
    try {
      const got = await page.evaluate(() => {
        const editor = [...window.__weaveEditors][0];
        editor.setValue('');
        editor.tiptap.view.dispatch(editor.tiptap.state.tr.insertText('a *b* <kbd>c</kbd> `d` _e_', 1));
        return editor.getValue();
      });
      assert.equal(got, 'a \\*b\\* &lt;kbd>c&lt;/kbd> \\`d\\` \\_e\\_\n');
    } finally { await page.close(); }
  });

  test(`${engine}: math and references typed into a document save as typed`, async () => {
    const { page } = await open('hello\n');
    try {
      const got = await page.evaluate(() => {
        const editor = [...window.__weaveEditors][0];
        editor.setValue('');
        editor.tiptap.view.dispatch(editor.tiptap.state.tr.insertText('Area $x_1^2\\,dx$ in [[Note#1|a_b *c*]]', 1));
        return editor.getValue();
      });
      assert.equal(got, 'Area $x_1^2\\,dx$ in [[Note#1|a_b *c*]]\n');
    } finally { await page.close(); }
  });

  test(`${engine}: every handbook page opens unchanged, and each block it would rewrite still renders the same`, async () => {
    const { page } = await open('hello\n');
    try {
      const pages = await page.evaluate((docs) => {
        const editor = [...window.__weaveEditors][0];
        const md = editor.tiptap.markdown;
        const textOf = tiptapNodeText(md, (v) => WeaveEditorLib.normalizeTaskBoxes(crepeMarkdown(v)), () => ({}));
        return docs.map((doc) => {
          editor.setValue(doc);
          const blocks = tiptapUnits(md, doc).map((u) => [doc.slice(u.from, u.to), u.nodes.map((n) => textOf(editor.tiptap.schema.nodeFromJSON(n))).join('\n\n')]);
          return { open: editor.getValue(), blocks };
        });
      }, PAGES);
      pages.forEach(({ open: got, blocks }, i) => {
        assert.equal(got, PAGES[i]);
        for (const [was, now] of blocks) if (!/^(\*\*\*|---)$/.test(was)) assert.equal(rendered(now), rendered(codePipes(was)), was);
      });
    } finally { await page.close(); }
  });

  test(`${engine}: opening many documents does not stack markdown readers`, async () => {
    const { page } = await open('hello\n');
    try {
      const counts = await page.evaluate(() => {
        const count = () => { const e = [...window.__weaveEditors][0].tiptap.markdown.instance.defaults.extensions; return (e.inline ?? []).length + (e.block ?? []).length; };
        const first = count();
        for (let i = 0; i < 3; i++) {
          const host = document.body.appendChild(document.createElement('div'));
          mountTiptapEditor(host, { value: 'x', onInput() {} }).destroy();
          host.remove();
        }
        return [first, count()];
      });
      assert.equal(counts[1], counts[0]);
    } finally { await page.close(); }
  });

  test(`${engine}: keys that land in one frame keep their order in a new list item and in the slash menu`, async () => {
    const { page, stored } = await open('hello\n');
    try {
      const frame = (texts) => page.evaluate((t) => new Promise((done) => requestAnimationFrame(() => {
        for (const text of t) document.execCommand('insertText', false, text);
        done();
      })), texts);
      await page.evaluate(() => { const e = [...window.__weaveEditors][0]; e.setValue(''); e.tiptap.commands.focus('end'); });
      await page.waitForFunction(() => document.activeElement?.classList.contains('ProseMirror'));
      await page.keyboard.type('-');
      await frame([' ', 'a']);
      await page.keyboard.type('lpha');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await frame(['/', 'c', 'o', 'd']);
      await page.waitForFunction(() => document.querySelectorAll('.wv-slash-row').length === 1);
      await page.keyboard.press('Enter');
      await page.keyboard.type('let x');
      await page.evaluate(() => window.__weaveFlushDocSaves());
      assert.equal(stored(), '- alpha\n\n```\nlet x\n```\n');
    } finally { await page.close(); }
  });
}
