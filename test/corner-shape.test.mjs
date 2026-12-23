import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (file) => readFileSync(join(ROOT, file), 'utf8');
const APP = readdirSync(join(ROOT, 'public')).filter((f) => f.endsWith('.css') && f !== 'status.css').map((f) => `public/${f}`);
const ROUND = /(?:^|[\s:])(?:50%|999px|var\(--wv-radius-pill(?:,\s*999px)?\))/;
const PILL_BUTTON = /--wv-btn-r\s*:\s*var\(--wv-btn-(?:touch|xl)-r\)/;
const VENDOR_ROUND = ['.form-check-input[type="radio"]', '.badge:empty', '.avatar .badge', '.loader::after'];

export const blocks = (css) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim().split('\n').pop().trim(), body: m[2], line: css.slice(0, m.index + m[1].length).split('\n').length }));
export const roundWithoutShape = (css) => blocks(css).filter((b) => (PILL_BUTTON.test(b.body) || [...b.body.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;}]+)/g)].some((d) => ROUND.test(d[1]))) && !/corner-shape\s*:\s*round/.test(b.body));

test('roundWithoutShape: a pill or a circle that leaves its corner shape to the squircle default is reported (Feature #392)', () => {
  assert.equal(roundWithoutShape('.a { border-radius: 50%; }').length, 1);
  assert.equal(roundWithoutShape('.a { border-radius: var(--wv-radius-pill); }').length, 1);
  assert.equal(roundWithoutShape('.a { border-radius: var(--wv-radius-pill, 999px); }').length, 1);
  assert.equal(roundWithoutShape('.a { border-radius: 999px; }').length, 1);
  assert.equal(roundWithoutShape('.a { --wv-btn-r: var(--wv-btn-touch-r); }').length, 1, 'a button step whose radius is the pill step');
  assert.equal(roundWithoutShape('.a { border-radius: 50%; corner-shape: round; }').length, 0);
  assert.equal(roundWithoutShape('.a { border-radius: var(--wv-radius-surface); }').length, 0);
  assert.equal(roundWithoutShape('.a { border-radius: 0 0 var(--wv-radius-panel) var(--wv-radius-panel); }').length, 0);
});

test('one token and one rule give every element and pseudo-element a squircle corner (Feature #392)', () => {
  const css = read('public/style.css');
  assert.equal([...css.matchAll(/--wv-corner\s*:\s*([^;}]+)/g)].map((m) => m[1].trim()).join('|'), 'squircle', '--wv-corner is defined once, as squircle');
  const rule = blocks(css).filter((b) => /corner-shape\s*:\s*var\(--wv-corner\)/.test(b.body));
  assert.equal(rule.length, 1, 'one rule reads the token');
  assert.deepEqual(rule[0].selector.split(',').map((s) => s.trim()).sort(), ['*', '::after', '::before']);
  assert.deepEqual(blocks(css).filter((b) => /corner-shape\s*:\s*squircle/.test(b.body)).map((b) => b.selector), [], 'no rule writes the keyword itself');
});

test('pills and circles in the app stylesheets keep a round corner (Feature #392)', () => {
  for (const file of APP) assert.deepEqual(roundWithoutShape(read(file)).map((b) => `${file}:${b.line} ${b.selector}`), [], 'add corner-shape: round beside the radius');
});

test("Tabler's own circles keep a round corner (Feature #392)", () => {
  const round = blocks(read('public/style.css')).filter((b) => /^\s*corner-shape\s*:\s*round;?\s*$/.test(b.body)).flatMap((b) => b.selector.split(',').map((s) => s.trim()));
  for (const selector of VENDOR_ROUND) assert.ok(round.includes(selector), `${selector} takes corner-shape: round`);
});
