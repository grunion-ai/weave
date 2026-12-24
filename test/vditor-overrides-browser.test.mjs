import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launch } from './lib/browser.mjs';

const WRITTEN_AGAINST = '3.11.3';
const DOC = [
  '# First level', '## Second level', '### Third level', '#### Fourth level', '##### Fifth level', '###### Sixth level',
  'A paragraph with `inline code` in it.', '![lock](/vendor/icons/lock.svg)',
  '- [ ] an open task\n- [x] a finished task', '```js\nconst a = 1;\n```', 'Last paragraph.',
].join('\n\n') + '\n';

let id, tableId;
const s = await launch('vditor overrides', (weave) => {
  weave.createSpace({ name: 'Scratch' });
  const notes = weave.createTable({ space: 'Scratch', name: 'Note' });
  tableId = notes.id;
  id = weave.createEntity(notes, { name: 'Overrides', doc: DOC }).id;
}, { editor: 'vditor' });

if (s) {
  const { base, browser } = s;
  const ROOT = '.doc-editor .vditor-ir pre.vditor-reset';
  const BAR = '.doc-editor .vditor-toolbar';
  const CODE = `${ROOT} [data-type="code-block"]`;
  const HINT = '.vditor-hint:not(.vditor-panel--arrow)';
  const CLEAR = 'rgba(0, 0, 0, 0)';

  const open = async (colorScheme = 'light') => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme });
    await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(`${ROOT}[contenteditable="true"]`);
    await page.waitForSelector(`${CODE} .vditor-copy`, { state: 'attached' });
    return page;
  };
  const styles = (page, wanted) => page.evaluate((rows) => rows.map(([selector, want, pseudo]) => {
    const el = document.querySelector(selector);
    if (!el) return { selector, missing: true };
    const host = document.querySelector('.doc-editor').appendChild(document.createElement('i'));
    const got = {}, expected = {};
    for (const [prop, value] of Object.entries(want)) {
      got[prop] = getComputedStyle(el, pseudo ?? null).getPropertyValue(prop);
      host.style.setProperty(prop, value);
      expected[prop] = value.startsWith('var(') ? getComputedStyle(host).getPropertyValue(prop) : value;
    }
    host.remove();
    return { selector: selector + (pseudo ?? ''), got, expected };
  }), wanted);
  const holds = async (page, wanted) => {
    const rows = await styles(page, wanted);
    assert.deepEqual(rows.filter((r) => r.missing).map((r) => r.selector), [], 'every overridden element is still in the markup');
    assert.deepEqual(rows.map((r) => [r.selector, r.got]), rows.map((r) => [r.selector, r.expected]));
  };
  const contract = (name, wanted, reach = () => {}) => test(`vditor override: ${name} (Issue #1719)`, async () => {
    const page = await open();
    try {
      await reach(page);
      await holds(page, wanted);
    } finally { await page.close(); }
  });
  const shiftTypeScale = (page) => page.evaluate(() => {
    const shifted = { '--fs-h1': '41px', '--fs-h2': '37px', '--fs-doc': '33px', '--fs-body': '29px', '--fs-grid': '23px' };
    for (const [token, size] of Object.entries(shifted)) document.documentElement.style.setProperty(token, size);
  });
  const caretInText = async (page) => {
    await page.click(`${ROOT} > p:last-of-type`);
    await page.waitForSelector(`${BAR}.wv-show.wv-bar-block`);
  };

  test(`these overrides were checked against the vendored vditor ${WRITTEN_AGAINST} (Issue #1719)`, () => {
    const { libraries } = JSON.parse(readFileSync(new URL('../security/vendor.lock.json', import.meta.url), 'utf8'));
    assert.equal(libraries.find((l) => l.name === 'vditor').version, WRITTEN_AGAINST,
      'vditor was bumped: get the override cases in this file green on the new version, then move WRITTEN_AGAINST');
  });

  contract('the editor has no frame or panel of its own', [
    ['.doc-editor.vditor', {
      'border-top-width': '0px', 'border-right-width': '0px', 'border-bottom-width': '0px', 'border-left-width': '0px', 'background-color': CLEAR,
    }],
    [ROOT, { 'background-color': CLEAR }],
  ]);

  test('every stylesheet rule for the editor frame matches an editor somewhere (Issue #2031)', async () => {
    const surfaces = [
      ['a record page', 'vditor', `#/entity/${id}`, '#main .doc-editor .vditor-ir > .vditor-reset'],
      ['the docked panel', 'vditor', `#/table/${tableId}`, '#dock .doc-editor .vditor-ir > .vditor-reset'],
      ['a record page on crepe', 'crepe', `#/entity/${id}`, '#main .doc-editor .wv-crepe .ProseMirror'],
      ['a record page on tiptap', 'tiptap', `#/entity/${id}`, '#main .doc-editor .wv-tiptap .ProseMirror'],
    ];
    const matches = new Map();
    for (const [surface, kind, route, ready] of surfaces) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      try {
        await page.addInitScript((editor) => localStorage.setItem('weave.editor', editor), kind);
        await page.goto(`${base}/${route}`, { waitUntil: 'networkidle' });
        if (surface === 'the docked panel') await page.click(`tr[data-eid="${id}"] .open-link`);
        await page.waitForSelector(ready);
        const found = await page.evaluate(() => {
          const sheet = [...document.styleSheets].find((s) => new URL(s.href ?? 'about:blank').pathname.endsWith('/style.css'));
          const frame = /^(?:\.(?:doc-editor|vditor)(?![\w-])[ >]*)+$/;
          return [...sheet.cssRules].flatMap((r) => r.selectorText?.split(',').map((x) => x.trim()) ?? [])
            .filter((selector) => frame.test(selector)).map((selector) => [selector, !!document.querySelector(selector)]);
        });
        for (const [selector, hit] of new Map(found)) matches.set(selector, [...(matches.get(selector) ?? []), ...(hit ? [surface] : [])]);
      } finally { await page.close(); }
    }
    assert.deepEqual(matches.get('.doc-editor'), surfaces.map(([surface]) => surface), 'every surface mounts its editor in a .doc-editor host');
    assert.deepEqual([...matches].filter(([, on]) => on.length === 0).map(([selector]) => selector), [], 'frame rules that match no editor');
  });

  contract('the text starts at the edge of the section at the document size', [
    [ROOT, { 'padding-top': '0px', 'padding-right': '0px', 'padding-bottom': '0px', 'padding-left': '0px', 'font-size': 'var(--fs-doc)' }],
  ], shiftTypeScale);

  contract('headings follow the weave type scale', [
    [`${ROOT} > h1`, { 'font-size': 'var(--fs-h1)' }],
    [`${ROOT} > h2`, { 'font-size': 'var(--fs-h2)' }],
    [`${ROOT} > h3`, { 'font-size': 'var(--fs-doc)', 'font-weight': '700' }],
    [`${ROOT} > h4`, { 'font-size': 'var(--fs-doc)' }],
    [`${ROOT} > h5`, { 'font-size': 'var(--fs-body)' }],
    [`${ROOT} > h6`, { 'font-size': 'var(--fs-body)' }],
  ], shiftTypeScale);

  contract('headings carry no level label in the margin', [1, 2, 3, 4, 5, 6].map((n) => [`${ROOT} > h${n}`, { content: 'none' }, '::before']));

  contract('inline code and code blocks follow the weave type scale', [
    [`${ROOT} > p code`, { 'font-size': 'var(--fs-body)' }],
    [`${CODE} pre.vditor-ir__preview`, { 'font-size': 'var(--fs-grid)' }],
    [`${CODE} pre.vditor-ir__preview > code`, { 'font-size': 'var(--fs-grid)' }],
  ], shiftTypeScale);

  contract('the copy button of a code block shows without a hover and clears the code', [
    [`${CODE} .vditor-copy`, { display: 'block' }],
    [`${CODE} .vditor-copy span`, { top: '8px', right: '10px', opacity: '0.45' }],
    [`${CODE} pre:has(> .vditor-copy) > code`, { 'margin-right': '32px' }],
  ], (page) => page.mouse.move(1, 1));

  contract('a task breaks between words and a finished one is struck through', [
    [`${ROOT} .vditor-task`, { 'word-break': 'normal', 'overflow-wrap': 'anywhere', 'text-decoration-line': 'none' }],
    [`${ROOT} .vditor-task:has(> input:checked)`, { 'text-decoration-line': 'line-through' }],
  ]);

  contract('an image is a block of its own that can be resized', [
    [`${ROOT} img`, { display: 'block', 'max-width': '60%', resize: 'both' }],
  ]);

  contract('the toolbar stays out of the way until the caret is in the text', [
    [BAR, { display: 'none' }],
  ]);

  contract('the toolbar floats with its own padding', [
    [BAR, { display: 'flex', 'flex-wrap': 'wrap', 'padding-top': '2px', 'padding-right': '4px', 'padding-bottom': '2px', 'padding-left': '4px' }],
    [`${BAR} .vditor-toolbar__item`, { float: 'none', 'padding-left': 'var(--wv-nudge)', 'padding-right': 'var(--wv-nudge)' }],
  ], caretInText);

  contract('toolbar icons are 16px line drawings', [
    [`${BAR} [data-type="undo"] svg`, { width: '16px', height: '16px', fill: 'none', 'stroke-width': '2px' }],
    [`${BAR} [data-type="list"] svg *`, { 'stroke-width': '1.4px' }],
  ], caretInText);

  test('vditor override: the block bar shows six of the toolbar items (Issue #1719)', async () => {
    const page = await open();
    try {
      await caretInText(page);
      const bar = await page.evaluate((selector) => {
        const shown = (n) => getComputedStyle(n).display !== 'none';
        const el = document.querySelector(selector);
        return {
          items: [...el.querySelectorAll('.vditor-toolbar__item')].filter(shown).map((n) => n.querySelector('button').dataset.type).sort(),
          dividers: [...el.querySelectorAll('.vditor-toolbar__divider')].map(shown),
        };
      }, BAR);
      assert.deepEqual(bar.items, ['check', 'headings', 'list', 'redo', 'undo', 'wv-insert']);
      assert.ok(bar.dividers.length > 0, 'the toolbar still draws dividers');
      assert.ok(!bar.dividers.includes(true), 'no divider shows in the block bar');
    } finally { await page.close(); }
  });

  contract('the slash menu is a wide list whose rows bring their own padding', [
    [HINT, { 'min-width': '280px', 'max-width': '340px', 'padding-top': '4px' }],
    [`${HINT} button`, { 'padding-top': '0px', 'padding-left': '0px' }],
  ], async (page) => {
    await page.click(`${ROOT} > p:last-of-type`);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/');
    await page.waitForSelector(`${HINT} .slash-item`, { state: 'visible' });
  });

  for (const theme of ['light', 'dark']) {
    test(`vditor override: a code block takes the weave code colours in ${theme} (Issue #1719)`, async () => {
      const page = await open(theme);
      try {
        assert.equal(await page.evaluate(() => document.documentElement.dataset.bsTheme), theme);
        await holds(page, [
          [`${CODE} pre.vditor-ir__preview`, {
            color: 'var(--tblr-body-color)', 'background-color': 'var(--wv-code-bg)',
            'border-top-width': '1px', 'border-top-style': 'solid', 'border-top-color': 'var(--tblr-border-color)',
          }],
          [`${CODE} pre.vditor-ir__preview > code`, { color: 'var(--tblr-body-color)', 'background-color': CLEAR }],
        ]);
      } finally { await page.close(); }
    });
  }
}
