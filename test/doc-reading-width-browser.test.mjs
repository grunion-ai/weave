import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launch, phonePage } from './lib/browser.mjs';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const MEASURE = 68;

test('DESIGN.md states the reading width the stylesheet sets (Feature #433)', () => {
  const text = read('DESIGN.md').split('\n## Text\n')[1].split('\n## ')[0];
  assert.match(text, new RegExp(`\\b${MEASURE}ch\\b`), 'the Text section gives the number');
  assert.match(text, /--wv-measure/, 'and the token that holds it');
  assert.match(read('public/style.css'), new RegExp(`--wv-measure: ${MEASURE}ch;`));
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==', 'base64');
const LONG = 'The cut list was measured again on the boat and twelve planks are full length, so two can be scarfed from shorter stock if the scarf lands forward of the mast step and the garboard gets the widest board of the lot. ';

let row, nested, table, editor, observer;
const s = await launch('document reading width', (weave) => {
  weave.updateWorkspace({ name: 'yard' });
  weave.createSpace({ name: 'Yard' });
  table = weave.createTable({ space: 'Yard', name: 'Task' });
  const other = weave.createEntity(table, { name: 'Order the oak' });
  row = weave.createEntity(table, { name: 'Pick a mill' });
  const pic = weave.attachFile(row.id, { name: 'plan.png', mime: 'image/png', bytes: PNG });
  weave.setDoc(row.id, [
    `Linked: [[Task#${other.publicId}]]. ${LONG}`,
    `## Heading ${LONG}`,
    `### Third ${LONG}`,
    `- ${LONG}\n- ${LONG}`,
    `1. ${LONG}`,
    `- [ ] ${LONG}`,
    `> ${LONG}`,
    '| Mill | Price | Days |\n| --- | --- | --- |\n' + `| ${LONG} | ${LONG} | 9 |`,
    `![plan](/api/files/${pic.id})`,
    '```js\nconst planks = 14;\n```',
    '```mermaid\ngraph LR\n  a[Survey] --> b[Order]\n```',
    `<iframe class="wv-file" src="/api/files/${pic.id}" title="plan"></iframe>`,
    LONG,
  ].join('\n\n'));
  nested = weave.createEntity(table, { name: 'Compare the mills' });
  const wide = ['| Mill | Price | Days |', '| --- | --- | --- |', `| ${LONG} | ${LONG} | 9 |`];
  weave.setDoc(nested.id, [
    `- ${LONG}\n- ![plan](/api/files/${pic.id})\n- ${LONG}`,
    `> ${LONG}\n>\n> ![plan](/api/files/${pic.id})`,
    [LONG, '', ...wide].map((line) => `> ${line}`).join('\n'),
    `1. ${LONG}\n\n${['', ...wide].map((line) => (line ? `   ${line}` : '')).join('\n').trimStart().replace(/^/, '   ')}\n\n2. ${LONG}`,
  ].join('\n\n'));
  editor = weave.createAccount({ name: 'Ada', role: 'editor' }).account;
  observer = weave.createAccount({ name: 'Grace', role: 'observer' }).account;
});

if (s) {
  const { base, browser, weave } = s;
  const ROOT = '.doc-section .doc-editor :is(.vditor-ir > .vditor-reset, .ProseMirror)';
  const open = async (kind, { path = `#/entity/${row.id}`, account = editor, make } = {}) => {
    const page = make ? await make() : await browser.newPage({ viewport: { width: 1720, height: 1000 } });
    await page.context().addCookies([{ name: `wv_session_${weave.state.meta.id}`, value: weave.createSession(account.id).token, url: base }]);
    await page.addInitScript((k) => localStorage.setItem('weave.editor', k), kind);
    await page.goto(`${base}/${path}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(`${ROOT} > blockquote`);
    return page;
  };
  const blocks = (page) => page.evaluate((root) => {
    const doc = document.querySelector(root);
    const pad = getComputedStyle(doc);
    const full = doc.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight);
    const reading = (n) => {
      const ruler = n.ownerDocument.createElement('div');
      ruler.style.cssText = 'position:absolute;visibility:hidden;width:68ch';
      for (const key of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariantNumeric']) ruler.style[key] = getComputedStyle(n)[key];
      document.body.append(ruler);
      const width = ruler.getBoundingClientRect().width;
      ruler.remove();
      return width;
    };
    return {
      full: Math.round(full),
      blocks: [...doc.children].filter((n) => n.offsetHeight > 4 && n.offsetWidth > 4).map((n) => {
        const box = n.getBoundingClientRect();
        const picture = !!n.querySelector('img:not(.emoji, .ProseMirror-separator), iframe');
        return { tag: n.tagName, text: /^(P|H[1-6]|UL|OL|BLOCKQUOTE)$/.test(n.tagName) && !picture, box: [box.left, box.top, box.width, box.height].map(Math.round), reading: Math.round(reading(n)) };
      }),
    };
  }, ROOT);
  const check = (seen, where) => {
    const text = seen.blocks.filter((b) => b.text);
    const wide = seen.blocks.filter((b) => !b.text);
    assert.deepEqual([...new Set(text.map((b) => b.tag))].sort(), ['BLOCKQUOTE', 'H2', 'H3', 'OL', 'P', 'UL'], where);
    for (const b of text) assert.ok(Math.abs(b.box[2] - Math.min(b.reading, seen.full)) <= 1, `${where}: ${b.tag} is ${b.box[2]} px, wanted ${Math.min(b.reading, seen.full)} of ${seen.full}`);
    assert.ok(wide.length >= 4, `${where}: table, picture, code, diagram and embedded file are there: ${wide.map((b) => b.tag)}`);
    for (const b of wide) assert.ok(b.box[2] >= seen.full - 1, `${where}: ${b.tag} keeps the full ${seen.full} px, got ${b.box[2]}`);
  };

  for (const kind of ['vditor', 'crepe', 'tiptap']) {
    test(`${kind}: text stops at the reading width and wide blocks do not, on the page, in the dock and read-only (Feature #433)`, async () => {
      const page = await open(kind);
      try {
        const rest = await blocks(page);
        assert.ok(rest.full > 900, `the page leaves room to spare: ${rest.full} px`);
        check(rest, 'page');
        await page.locator(`${ROOT} > p`).first().click({ position: { x: 300, y: 40 } });
        assert.deepEqual((await blocks(page)).blocks.map((b) => b.box), rest.blocks.map((b) => b.box), 'a click into the text moves nothing');
      } finally { await page.close(); }
      const dock = await open(kind, { path: `#/table/${table.id}?e=${row.id}` });
      try { check(await blocks(dock), 'dock'); } finally { await dock.close(); }
      const locked = await open(kind, { account: observer });
      try {
        assert.equal(await locked.locator(ROOT).first().getAttribute('contenteditable'), 'false');
        check(await blocks(locked), 'read-only');
      } finally { await locked.close(); }
    });
  }

  for (const kind of ['vditor', 'crepe', 'tiptap']) {
    test(`${kind}: a picture leaves its list and quote at the reading width, and a table widens its own (Feature #433)`, async () => {
      const page = await open(kind, { path: `#/entity/${nested.id}` });
      try {
        const { full, seen } = await page.evaluate((root) => {
          const doc = document.querySelector(root);
          const pad = getComputedStyle(doc);
          const reading = (n) => {
            const ruler = document.createElement('div');
            ruler.style.cssText = 'position:absolute;visibility:hidden;width:68ch';
            for (const key of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariantNumeric']) ruler.style[key] = getComputedStyle(n)[key];
            document.body.append(ruler);
            const width = ruler.getBoundingClientRect().width;
            ruler.remove();
            return width;
          };
          return {
            full: doc.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight),
            seen: [...doc.children].filter((n) => /^(UL|OL|BLOCKQUOTE)$/.test(n.tagName)).map((n) => {
              const box = n.getBoundingClientRect();
              const text = [...n.querySelectorAll('p')].filter((x) => !x.closest('table') && x.textContent.length > 100);
              return {
                tag: n.tagName, width: box.width, reading: reading(n),
                picture: [...n.querySelectorAll('img:not(.emoji, .ProseMirror-separator)')].map((x) => x.getBoundingClientRect().right <= box.right),
                table: Math.max(0, ...[...n.querySelectorAll('table')].map((x) => x.getBoundingClientRect().width)),
                text: text.map((x) => x.getBoundingClientRect().width - reading(x)),
              };
            }),
          };
        }, ROOT);
        assert.deepEqual(seen.map((b) => [b.tag, b.picture.length > 0, b.table > 0]), [['UL', true, false], ['BLOCKQUOTE', true, false], ['BLOCKQUOTE', false, true], ['OL', false, true]]);
        for (const b of seen.slice(0, 2)) {
          assert.ok(Math.abs(b.width - b.reading) <= 1, `${b.tag} with a picture is ${b.width} px, wanted ${b.reading}`);
          assert.ok(b.picture.every(Boolean), `the picture stays inside its ${b.tag}`);
        }
        for (const b of seen.slice(2)) {
          assert.ok(b.width >= full - 1, `${b.tag} with a table is ${b.width} px, wanted ${full}`);
          assert.ok(b.table > b.reading, `its table is ${b.table} px, past the reading width`);
          assert.ok(b.text.length && b.text.every((over) => over <= 1), `text beside the table in ${b.tag} passes the reading width by ${b.text}`);
        }
      } finally { await page.close(); }
    });
  }

  test('a phone gives document text the whole column (Feature #433)', async () => {
    const page = await open('vditor', { make: () => phonePage(browser) });
    try {
      const seen = await blocks(page);
      for (const b of seen.blocks.filter((x) => x.text)) assert.ok(Math.abs(b.box[2] - seen.full) <= 1, `${b.tag} is ${b.box[2]} px of ${seen.full}`);
    } finally { await page.close(); }
  });
}
