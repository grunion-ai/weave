import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const PUBLIC = join(ROOT, 'public');
const BASELINE = JSON.parse(readFileSync(join(ROOT, 'test/z-baseline.json'), 'utf8'));

export const LADDER = {
  behind: -1,
  cell: 1,
  raised: 2,
  'row-head': 3,
  head: 4,
  'head-pin': 5,
  'pane-head': 6,
  spill: 7,
  tool: 8,
  hint: 9,
  bubble: 30,
  'hot-strip': 55,
  rail: 60,
  pane: 61,
  dock: 62,
  fab: 63,
  'nav-scrim': 65,
  peek: 70,
  'peek-rail': 71,
  'peek-phone': 72,
  fullscreen: 90,
  sheet: 900,
  skip: 1000,
  puck: 1030,
  tray: 1040,
  modal: 1050,
  'share-pane': 1055,
  cmdk: 1060,
  'tray-over-cmdk': 1070,
  readout: 1080,
  lift: 1085,
  tools: 1100,
  'bug-fab': 1150,
  'bar-dock': 1160,
  pop: 1200,
  toast: 2000,
};

const TOKEN = new RegExp(`^var\\(--wv-z-([\\w-]+)(?:,\\s*(-?\\d+))?\\)$`);
const KEYWORD = new Set(['0', 'auto', 'inherit', 'unset']);
export const raw = (value) => {
  const v = value.replace(/\s*!important\s*$/, '').trim();
  if (KEYWORD.has(v)) return [];
  const m = v.match(TOKEN);
  if (m && m[1] in LADDER && (!m[2] || Number(m[2]) === LADDER[m[1]])) return [];
  return [v];
};

const sheets = () => readdirSync(PUBLIC).filter((f) => f.endsWith('.css')).map((f) => ({ file: `public/${f}`, css: readFileSync(join(PUBLIC, f), 'utf8') }));
const decls = (css, pattern) => [...css.matchAll(pattern)].map((m) => ({ prop: m[1], value: m[2].trim(), line: css.slice(0, m.index).split('\n').length }));

test('raw: a layer of the ladder passes, a bare number does not (Issue #1864)', () => {
  assert.deepEqual(raw('var(--wv-z-pop)'), []);
  assert.deepEqual(raw('var(--wv-z-cell, 1)'), [], 'a stylesheet read outside the app falls back to the layer itself');
  assert.deepEqual(raw('var(--wv-z-cell, 2)'), ['var(--wv-z-cell, 2)'], 'and never to another value');
  assert.deepEqual(raw('var(--wv-z-pop) !important'), []);
  assert.deepEqual(raw('auto'), []);
  assert.deepEqual(raw('1200'), ['1200']);
  assert.deepEqual(raw('-1'), ['-1']);
  assert.deepEqual(raw('var(--z-modal, 1055)'), ['var(--z-modal, 1055)'], 'a token outside the ladder is raw');
});

test('the ladder lives in one block in public/style.css and climbs (Issue #1864)', () => {
  const css = readFileSync(join(PUBLIC, 'style.css'), 'utf8');
  for (const [layer, value] of Object.entries(LADDER)) {
    const defs = decls(css, new RegExp(`(--wv-z-${layer})\\s*:\\s*([^;}]+)`, 'g'));
    assert.equal(defs.length, 1, `--wv-z-${layer} is defined once`);
    assert.equal(defs[0].value, String(value), `--wv-z-${layer} is ${value}`);
  }
  const values = Object.values(LADDER);
  for (let i = 1; i < values.length; i += 1) {
    assert.ok(values[i] > values[i - 1], `the ladder climbs: ${values[i]} follows ${values[i - 1]}`);
  }
  const names = Object.keys(LADDER).map((l) => `--wv-z-${l}`);
  const lines = new Set(names.map((n) => decls(css, new RegExp(`(${n})\\s*:\\s*([^;}]+)`, 'g'))[0].line));
  assert.equal(lines.size, 1, 'every layer is declared on one line of the token block');
});

test('no z-index token outside the ladder, so there is one system (Issue #1864)', () => {
  const bad = [];
  for (const { file, css } of sheets()) {
    for (const d of decls(css, /(--[\w-]*\bz(?:-index)?[\w-]*)\s*:\s*([^;}]+)/g)) {
      if (/^--wv-z-[\w-]+$/.test(d.prop) && d.prop.slice(7) in LADDER) continue;
      bad.push(`${file}:${d.line} ${d.prop}: ${d.value}`);
    }
  }
  assert.deepEqual(bad, [], 'name a layer of the ladder instead of defining another stacking token');
});

test('raw z-index values only fall: the count per stylesheet matches test/z-baseline.json (Issue #1864)', () => {
  const counts = {};
  const found = [];
  for (const { file, css } of sheets()) {
    const hits = decls(css, /(z-index)\s*:\s*([^;}]+)/g).filter((d) => raw(d.value).length);
    counts[file] = hits.length;
    found.push(...hits.map((d) => `${file}:${d.line} ${d.prop}: ${d.value}`));
  }
  for (const [file, n] of Object.entries(counts)) {
    const held = BASELINE.raw[file] ?? 0;
    assert.ok(n <= held, `${file} has ${n} raw z-index values, over its baseline of ${held}. Name a --wv-z-* layer:\n${found.filter((f) => f.startsWith(file)).join('\n')}`);
    assert.ok(n >= held, `${file} has ${n} raw z-index values, under its baseline of ${held}: lower test/z-baseline.json to ${n}`);
  }
  for (const file of Object.keys(BASELINE.raw)) assert.ok(file in counts, `${file} in the baseline is no stylesheet`);
});

test('the ladder only shortens: its depth matches test/z-baseline.json (Issue #1864)', () => {
  const n = Object.keys(LADDER).length;
  assert.ok(n <= BASELINE.layers, `the ladder has ${n} layers, over its baseline of ${BASELINE.layers}: take an existing layer instead of adding one`);
  assert.ok(n >= BASELINE.layers, `the ladder has ${n} layers, under its baseline of ${BASELINE.layers}: lower test/z-baseline.json to ${n}`);
});
