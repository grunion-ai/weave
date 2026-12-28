import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const PUBLIC = join(ROOT, 'public');
const BASELINE = JSON.parse(readFileSync(join(ROOT, 'test/space-baseline.json'), 'utf8'));
export const SCALE = [0, 2, 4, 8, 12, 16, 20, 24, 32, 40, 48];
const PROP = /(?<![\w-])(--[\w-]*(?:pad|gap|inset)[\w-]*|(?:padding|margin|scroll-padding|scroll-margin)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|(?:row-|column-)?gap|inset(?:-(?:inline|block)(?:-(?:start|end))?)?)\s*:\s*([^;}]+)/g;

const sheets = () => readdirSync(PUBLIC).filter((f) => f.endsWith('.css')).map((f) => ({ file: `public/${f}`, css: readFileSync(join(PUBLIC, f), 'utf8') }));
const fallback = (value) => value.replace(/var\(--wv-nudge,\s*1px\)/g, 'var(--wv-nudge)').replace(/var\(--wv-space-(\d+),\s*(\d+)px\)/g, (all, step, px) => (step === px ? `var(--wv-space-${step})` : all));
export const pixels = (value) => [...fallback(value).matchAll(/(-?\d*\.?\d+)px/g)].map((m) => Math.abs(Number(m[1])));
export const odd = (px) => Number.isInteger(px) && px % 2 === 1;
export const offScale = (px) => !SCALE.includes(px);
export const offGrid = (px) => px !== 2 && px % 4 !== 0;
const arithmetic = (expr) => {
  const tokens = expr.replace(/px/g, '').match(/\d*\.?\d+|[-+*/()]/g) ?? [];
  let i = 0;
  const atom = () => { const t = tokens[i++]; if (t === '(') { const v = sum(); i++; return v; } if (t === '-') return -atom(); return Number(t); };
  const product = () => { let v = atom(); while (tokens[i] === '*' || tokens[i] === '/') v = tokens[i++] === '*' ? v * atom() : v / atom(); return v; };
  const sum = () => { let v = product(); while (tokens[i] === '+' || tokens[i] === '-') v = tokens[i++] === '+' ? v + product() : v - product(); return v; };
  return sum();
};
export const rendered = (value) => value.replace(/calc\(([\d.\spx+*/()-]+)\)/g, (all, expr) => `${arithmetic(expr)}px`);
const STRICT = ['public/style.css', 'public/chip.css'];
export const ems = (value) => [...value.matchAll(/(?<![\w.-])-?(\d*\.?\d+)r?em\b/g)].map((m) => Number(m[1])).filter(Boolean);
export const selectorAt = (css, index) => {
  const before = css.slice(0, index);
  const open = before.lastIndexOf('{');
  return before.slice(Math.max(before.lastIndexOf('}', open), before.lastIndexOf('{', open - 1)) + 1, open).trim();
};
export const decls = (css) => [...css.matchAll(PROP)].map((m) => ({ prop: m[1], value: m[2].trim(), line: css.slice(0, m.index).split('\n').length, selector: selectorAt(css, m.index) }));
const emOff = (file, css) => decls(css).flatMap((d) => ems(d.value).map(() => `${file}:${d.line} ${d.selector} { ${d.prop}: ${d.value} }`));

test('pixels: a token fallback that repeats the token is no raw value (Feature #386)', () => {
  assert.deepEqual(pixels('var(--wv-nudge, 1px) 8px'), [8]);
  assert.deepEqual(pixels('var(--wv-space-8, 8px)'), []);
  assert.deepEqual(pixels('var(--wv-space-8, 6px)'), [6]);
  assert.deepEqual(pixels('calc(var(--wv-space-8) - var(--wv-nudge))'), []);
  assert.deepEqual(pixels('-7px 0 5px'), [7, 5]);
  assert.ok(odd(7) && !odd(6) && !odd(.5));
  assert.ok(offScale(6) && offScale(14) && !offScale(12));
  assert.ok(offGrid(6) && offGrid(10) && offGrid(14) && offGrid(3) && !offGrid(2) && !offGrid(28) && !offGrid(0));
  assert.equal(rendered('calc(16px + 22px / 2 - 46px / 2) 0 12px'), '4px 0 12px');
  assert.equal(rendered('calc(8px + var(--level, 0) * 16px)'), 'calc(8px + var(--level, 0) * 16px)');
});

test('the spacing scale and the nudge live in one block in public/style.css (Feature #386)', () => {
  const css = readFileSync(join(PUBLIC, 'style.css'), 'utf8');
  for (const step of SCALE.filter(Boolean)) {
    const defs = [...css.matchAll(new RegExp(`--wv-space-${step}\\s*:\\s*([^;}]+)`, 'g'))];
    assert.equal(defs.length, 1, `--wv-space-${step} is defined once`);
    assert.equal(defs[0][1].trim(), `${step}px`);
  }
  assert.deepEqual([...css.matchAll(/--wv-nudge\s*:\s*([^;}]+)/g)].map((m) => m[1].trim()), ['1px'], '--wv-nudge is 1px, defined once');
});

test('padding, margin, gap and inset take no odd pixel value, and the raw pixels off the scale only fall: test/space-baseline.json (Feature #386)', () => {
  for (const { file, css } of sheets()) {
    const odds = [];
    const off = [];
    for (const d of decls(css)) {
      const px = pixels(d.value);
      if (px.some(odd)) odds.push(`${file}:${d.line} ${d.prop}: ${d.value}`);
      off.push(...px.filter(offScale).map(() => `${file}:${d.line} ${d.prop}: ${d.value}`));
    }
    const held = BASELINE[file] ?? { odd: 0, offScale: 0 };
    assert.ok(odds.length <= held.odd, `${file} has ${odds.length} odd spacing values, over its ${held.odd}. Use a --wv-space-* step, or --wv-nudge for a 1px border nudge:\n${odds.join('\n')}`);
    assert.ok(odds.length >= held.odd, `${file} has ${odds.length} odd spacing values, under its ${held.odd}: lower test/space-baseline.json`);
    assert.ok(off.length <= held.offScale, `${file} has ${off.length} raw pixels off the scale, over its ${held.offScale}:\n${[...new Set(off)].join('\n')}`);
    assert.ok(off.length >= held.offScale, `${file} has ${off.length} raw pixels off the scale, under its ${held.offScale}: lower test/space-baseline.json`);
  }
  for (const file of Object.keys(BASELINE)) assert.ok(sheets().some((s) => s.file === file), `${file} in the baseline is no stylesheet`);
});

test('the app stylesheets keep padding, margin, gap and inset on the 4px grid: no 6, 10 or 14px, only the 2px half step and multiples of 4, a pure-pixel calc() judged by its result (Feature #386)', () => {
  for (const { file, css } of sheets().filter((s) => STRICT.includes(s.file))) {
    const off = decls(css).filter((d) => pixels(rendered(d.value)).some(offGrid)).map((d) => `${file}:${d.line} ${d.prop}: ${d.value}`);
    assert.deepEqual(off, [], `${file} has ${off.length} spacing values off the 4px grid. Snap each to a multiple of 4, or write a --wv-space-* step:\n${off.join('\n')}`);
  }
});

test('ems: an em or rem spacing value is counted, a zero or a px value is not, and each declaration knows its selector (Issue #2066)', () => {
  assert.deepEqual(ems('1.1em 0 .3em'), [1.1, .3]);
  assert.deepEqual(ems('.5625rem 1rem'), [.5625, 1]);
  assert.deepEqual(ems('0em 8px var(--wv-space-4)'), []);
  assert.deepEqual(ems('calc(-1.6em - 28px)'), [1.6]);
  const css = '.a { padding: 4px; }\n@media (x) { .wv-tiptap .ProseMirror h1 { margin: 1.1em 0 .3em; } }';
  assert.deepEqual(decls(css).map((d) => [d.selector, ems(d.value).length]), [['.a', 0], ['.wv-tiptap .ProseMirror h1', 2]]);
});

test('the Tiptap document writes its padding, margin and gap on the px scale, never in em: none under .wv-tiptap in public/style.css (Issue #2066)', () => {
  const css = readFileSync(join(PUBLIC, 'style.css'), 'utf8');
  const off = emOff('public/style.css', css).filter((line) => line.includes('.wv-tiptap'));
  assert.deepEqual(off, [], `public/style.css has ${off.length} em spacing values under .wv-tiptap. Write a --wv-space-* step:\n${off.join('\n')}`);
});

test('em and rem spacing values only fall: test/space-baseline.json em (Issue #2066)', () => {
  for (const { file, css } of sheets()) {
    const off = emOff(file, css);
    const held = BASELINE[file]?.em ?? 0;
    assert.ok(off.length <= held, `${file} has ${off.length} em or rem spacing values, over its ${held}. Write a --wv-space-* step:\n${off.join('\n')}`);
    assert.ok(off.length >= held, `${file} has ${off.length} em or rem spacing values, under its ${held}: lower test/space-baseline.json`);
  }
});
