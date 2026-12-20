import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');
const CSS = read('public/style.css');
const APP = read('public/app.js');
const PUBLIC_PAGES = ['start.js', 'status.css', 'status.js'];
const sources = readdirSync(new URL('public/', ROOT)).filter((f) => /\.(css|js)$/.test(f) && !PUBLIC_PAGES.includes(f));

const part = (doc, heading, level) => {
  const at = doc.indexOf(`\n${level} ${heading}\n`);
  return at < 0 ? '' : doc.slice(at + 1).split(/\n#{2,3} /)[0];
};
const DESIGN = read('DESIGN.md');
const tableOf = (heading) => part(DESIGN, heading, '###').split('\n').filter((l) => l.startsWith('| ')).slice(2)
  .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
const ticked = (cell) => cell.match(/`([^`]+)`/)?.[1];

const widthQueries = (source) => [...source.matchAll(/@(media|container)([^{;]*)\{|matchMedia\('([^']*)'\)/g)].flatMap(([, kind, query, js]) => {
  const on = kind === 'container' ? query.trim().split(/[\s(]/)[0] : 'window';
  return [...(query ?? js).matchAll(/\((min|max)-width:\s*([\d.]+px)\)/g)].map(([, edge, px]) => `${on} ${edge}-width: ${px}`);
});

test('widthQueries reads media, container and script queries, decimals included (Issue #1713)', () => {
  assert.deepEqual(widthQueries('@media (max-width: 999.98px) {'), ['window max-width: 999.98px']);
  assert.deepEqual(widthQueries('@media (min-width: 720px) and (not (pointer: coarse)) {'), ['window min-width: 720px']);
  assert.deepEqual(widthQueries('@container entity-body (max-width: 359px) {'), ['entity-body max-width: 359px']);
  assert.deepEqual(widthQueries("matchMedia('(max-width: 1199px)')"), ['window max-width: 1199px']);
  assert.deepEqual(widthQueries('@media (hover: hover) { a { max-width: 40px } }'), []);
});

test('DESIGN.md lists every width query the app uses, and no other (Issue #1713)', () => {
  const used = new Set(sources.flatMap((f) => widthQueries(read(`public/${f}`))));
  const listed = tableOf('Breakpoints').map(([query, on]) => `${on === 'Window' ? 'window' : ticked(on)} ${ticked(query)}`);
  assert.ok(used.size > 0, 'the scan found the width queries');
  assert.deepEqual(listed.sort(), [...used].sort(), 'reuse a listed breakpoint, or change the Breakpoints table in DESIGN.md with the source');
});

test('DESIGN.md gives each density the heights and line count style.css sets (Issue #1713)', () => {
  const tokens = (prefix, density) => {
    const selector = density === 'comfortable' ? `${prefix}.wv-grid {` : `${prefix}.wv-grid[data-density="${density}"] {`;
    const rule = CSS.split('\n').find((l) => l.trimStart().startsWith(selector) && l.includes('--wv-row-h:'));
    return (name) => rule?.match(new RegExp(`${name}: ([^;]+);`))?.[1].replace('px', ' px');
  };
  const want = ['compact', 'comfortable', 'spacious'].map((density) => {
    const desktop = tokens('', density), phone = tokens('#main > .table-wrap ', density), base = tokens('', 'comfortable');
    return [density, desktop('--wv-row-h'), desktop('--wv-cell-h'), desktop('--wv-lines') ?? base('--wv-lines'), phone('--wv-row-h')];
  });
  assert.ok(want.flat().every(Boolean), `every token was found: ${JSON.stringify(want)}`);
  assert.deepEqual(tableOf('Row density').map(([name, ...rest]) => [name.toLowerCase(), ...rest]), want);
});

test('DESIGN.md lists every mark the phone list reads, and app.js writes each one (Issue #1713)', () => {
  const selectors = CSS.split('\n').map((l) => l.trim().split('{')[0]).filter((s) => s.includes('.wv-grid'));
  const used = new Set(selectors.flatMap((s) => [...s.matchAll(/\[(data-phone-[\w-]+|data-more)|(\.(?:list|phone)-[\w-]+)/g)].map((m) => m[1] ?? m[2])));
  const listed = tableOf('Phone list').map(([mark]) => ticked(mark));
  assert.ok(selectors.length > 20, `the grid rules were found: ${selectors.length}`);
  assert.deepEqual(listed.sort(), [...used].sort(), 'change the Phone list table in DESIGN.md with the stylesheet');
  for (const mark of used) {
    const key = mark.replace(/^data-/, '').replace(/-(\w)/g, (_, c) => c.toUpperCase());
    const written = mark.startsWith('.') ? new RegExp(`['" ]${mark.slice(1)}['" ]`) : new RegExp(`dataset\\.${key} = |\\b${key}: ''`);
    assert.match(APP, written, `public/app.js writes ${mark}`);
  }
});
