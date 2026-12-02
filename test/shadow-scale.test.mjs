import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const PUBLIC = join(ROOT, 'public');
const BASELINE = JSON.parse(readFileSync(join(ROOT, 'test/shadow-baseline.json'), 'utf8'));

export const STEPS = { 1: '--wv-panel-shadow', 2: '--wv-pop-shadow', 3: '--wv-lift-shadow' };

const layers = (value) => value.replace(/\s*!important\s*$/, '').split(/,(?![^()]*\))/).map((p) => p.trim()).filter(Boolean);
const LEN = String.raw`-?[\d.]+(?:px|rem|em|vmax|vh|vw)?`;
const BLUR = new RegExp(`^(?:inset\\s+)?${LEN}\\s+${LEN}\\s+(${LEN})(?:\\s|$)`);

export const raw = (value) => {
  const v = value.replace(/\s*!important\s*$/, '').trim();
  if (v === 'none' || v === 'inherit') return [];
  const drops = layers(v).filter((p) => {
    if (p.startsWith('inset')) return false;
    if (/^var\(--/.test(p)) return false;
    const m = p.match(BLUR);
    return !m || Number(m[1]) !== 0;
  });
  return drops;
};

const sheets = () => readdirSync(PUBLIC).filter((f) => f.endsWith('.css')).map((f) => ({ file: `public/${f}`, css: readFileSync(join(PUBLIC, f), 'utf8') }));
const decls = (css, pattern) => [...css.matchAll(pattern)].map((m) => ({ prop: m[1], value: m[2].trim(), line: css.slice(0, m.index).split('\n').length }));

test('raw: none, a token, a ring and an inset pass; a hand-set drop shadow does not (Issue #1864)', () => {
  assert.deepEqual(raw('none'), []);
  assert.deepEqual(raw('var(--wv-shadow-2)'), []);
  assert.deepEqual(raw('var(--wv-panel-shadow)'), []);
  assert.deepEqual(raw('0 0 0 2px var(--tblr-primary)'), [], 'a ring has no blur');
  assert.deepEqual(raw('inset 0 -1px 0 var(--tblr-border-color)'), [], 'an inset rule is not elevation');
  assert.deepEqual(raw('var(--wv-panel-shadow), inset 0 0 0 1px var(--wv-glass-line)'), []);
  assert.deepEqual(raw('0 4px 16px rgba(0, 0, 0, .12)'), ['0 4px 16px rgba(0, 0, 0, .12)']);
  assert.deepEqual(raw('0 8px 24px rgba(var(--wv-shade-rgb), .22)'), ['0 8px 24px rgba(var(--wv-shade-rgb), .22)']);
});

test('three elevation steps live in public/style.css and the named shadows alias them (Issue #1864)', () => {
  const css = readFileSync(join(PUBLIC, 'style.css'), 'utf8');
  for (const step of Object.keys(STEPS)) {
    const defs = decls(css, new RegExp(`(--wv-shadow-${step})\\s*:\\s*([^;}]+)`, 'g'));
    assert.ok(defs.length >= 1, `--wv-shadow-${step} is defined`);
    for (const d of defs) assert.ok(raw(d.value).length, `--wv-shadow-${step} holds a drop shadow of its own, never another token`);
  }
  for (const [step, alias] of Object.entries(STEPS)) {
    const defs = decls(css, new RegExp(`(${alias})\\s*:\\s*([^;}]+)`, 'g'));
    assert.ok(defs.length >= 1, `${alias} is defined`);
    for (const d of defs) assert.equal(d.value, `var(--wv-shadow-${step})`, `${alias} is step ${step}`);
  }
});

test('raw box-shadow values only fall: the count per stylesheet matches test/shadow-baseline.json (Issue #1864)', () => {
  const counts = {};
  const found = [];
  for (const { file, css } of sheets()) {
    const hits = decls(css, /(box-shadow)\s*:\s*([^;}]+)/g)
      .filter((d) => !/^--/.test(d.prop))
      .filter((d) => raw(d.value).length);
    counts[file] = hits.length;
    found.push(...hits.map((d) => `${file}:${d.line} ${d.prop}: ${d.value}`));
  }
  for (const [file, n] of Object.entries(counts)) {
    const held = BASELINE[file] ?? 0;
    assert.ok(n <= held, `${file} has ${n} hand-set drop shadows, over its baseline of ${held}. Take a --wv-shadow-* step:\n${found.filter((f) => f.startsWith(file)).join('\n')}`);
    assert.ok(n >= held, `${file} has ${n} hand-set drop shadows, under its baseline of ${held}: lower test/shadow-baseline.json to ${n}`);
  }
  for (const file of Object.keys(BASELINE)) assert.ok(file in counts, `${file} in the baseline is no stylesheet`);
});
