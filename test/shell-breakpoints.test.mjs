import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DESKTOP_MIN, DOCK_TUCK_MAX, PHONE_MAX, TRAY_HIDDEN_MAX, TRAY_SHOWN_MIN, WIDTH } from './lib/viewports.mjs';
import { widthQueries } from './lib/width-queries.mjs';

const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const CSS = read('style.css');
const APP = read('app.js');
const EXCEPTIONS = {
  'style.css': { 'max-width: 999.98px': 'toasts sit at the top of the window up to this width; where they belong from 720 px is open in Issue #2041' },
  'app.js': {
    [`max-width: ${TRAY_HIDDEN_MAX}px`]: 'tightShell, the sidebar switch (Feature #379)',
    [`max-width: ${DOCK_TUCK_MAX}px`]: 'dockTucksNav, the sidebar beside a docked record (Feature #414)',
  },
};
const windowWidths = (source) => widthQueries(source).filter((q) => q.startsWith('window ')).map((q) => q.slice('window '.length));
const onSwitch = (query) => {
  const [, edge, px] = query.match(/^(min|max)-width: ([\d.]+)px$/);
  return edge === 'max' ? Number(px) <= PHONE_MAX : Number(px) === DESKTOP_MIN;
};

test('the shell has two width switches, read from public/app.js (Features #377, #379)', () => {
  assert.equal(PHONE_MAX, 719);
  assert.equal(DESKTOP_MIN, 720);
  assert.equal(TRAY_HIDDEN_MAX, 1199);
  assert.equal(TRAY_SHOWN_MIN, 1200);
  assert.equal(DOCK_TUCK_MAX, 1440, 'a docked record tucks the sidebar up to a laptop window (Feature #414)');
  assert.ok(WIDTH.phone < WIDTH.widestPhoneFormat, 'phones sit inside phone format');
  assert.equal(WIDTH.halfLaptop, 1512 / 2, 'half of a 14-inch laptop screen at its default scale');
  assert.ok(WIDTH.halfLaptop - 24 >= DESKTOP_MIN, 'a half-screen window keeps desktop format with room for tile margins and a scrollbar');
});

for (const [file, source] of Object.entries({ 'style.css': CSS, 'app.js': APP })) {
  test(`every width query in ${file} sits inside phone format, starts desktop format or is a named exception (Feature #377, Issue #2038)`, () => {
    const strays = windowWidths(source).filter((q) => !onSwitch(q));
    assert.deepEqual([...new Set(strays)].sort(), Object.keys(EXCEPTIONS[file]).sort(), 'a desktop rule that starts anywhere but the switch, or a phone rule that reaches past it, brings back an in-between layout');
  });
}

test('both sides of the switch are in use in the stylesheet (Feature #377)', () => {
  const used = windowWidths(CSS);
  assert.ok(used.length > 40, `the stylesheet still carries its width queries: ${used.length}`);
  assert.ok(used.includes(`max-width: ${PHONE_MAX}px`) && used.includes(`min-width: ${DESKTOP_MIN}px`));
});

test('every matchMedia width in the app script is one of the three named ones (Features #377, #414)', () => {
  const named = [...APP.matchAll(/const (\w+) = matchMedia\('\((?:max|min)-width: ([\d.]+)px\)'\)/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(named.sort(), [`dockCoversScreen:${PHONE_MAX}`, `dockTucksNav:${DOCK_TUCK_MAX}`, `tightShell:${TRAY_HIDDEN_MAX}`].sort());
  const inline = [...APP.matchAll(/matchMedia\([^)]*(?:max|min)-width/g)].length;
  assert.equal(inline, named.length, 'no unnamed width query hides in the script');
});

test('the page fills the screen in phone format: no margin, corner or shadow on its card (Feature #429)', () => {
  const base = CSS.match(/\n#main \{[^}]*\}/)[0];
  assert.match(base, /margin: 8px 8px 8px 0;/, 'on desktop the card floats on the canvas');
  assert.match(base, /border-radius: var\(--wv-radius-panel\); box-shadow: var\(--wv-panel-shadow\);/);
  const phone = CSS.match(new RegExp(`@media \\(max-width: ${PHONE_MAX}px\\) \\{ #main \\{([^}]*)\\} \\}`))[1];
  assert.match(phone, /margin: 0; border-radius: 0; box-shadow: none;/, 'a phone gives the page every pixel, as it does the record opened from a table');
  assert.match(phone, /--wv-pane-pad-x: 16px;/, 'and text stays 16 px from the side of the screen');
});
