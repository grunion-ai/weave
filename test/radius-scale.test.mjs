import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const PUBLIC = join(ROOT, 'public');
const BASELINE = JSON.parse(readFileSync(join(ROOT, 'test/radius-baseline.json'), 'utf8'));
export const SCALE = { chip: '4px', control: '6px', surface: '8px', panel: '12px', pill: '999px' };
export const SQUIRCLE = { chip: '6px', control: '9px', surface: '12px', panel: '18px' };
const TOKEN = new RegExp(`^var\\(--wv-radius-(${Object.keys(SCALE).join('|')})(?:,\\s*(\\d+px))?\\)$`);
const token = (part) => { if (part === 'var(--wv-btn-r)' || part === 'var(--wv-radius-inner)') return true; const m = part.match(TOKEN); return !!m && (!m[2] || m[2] === SCALE[m[1]]); };
const KEYWORD = new Set(['0', 'inherit', '50%']);

const sheets = () => readdirSync(PUBLIC).filter((f) => f.endsWith('.css')).map((f) => ({ file: `public/${f}`, css: readFileSync(join(PUBLIC, f), 'utf8') }));
const parts = (value) => value.replace(/\s*!important\s*$/, '').split(/\s*\/\s*|\s+(?![^(]*\))/).filter(Boolean);
export const raw = (value) => parts(value).filter((p) => !KEYWORD.has(p) && !token(p));
const decls = (css, pattern) => [...css.matchAll(pattern)].map((m) => ({ prop: m[1], value: m[2].trim(), line: css.slice(0, m.index).split('\n').length }));

test('raw: tokens, 0, inherit and 50% pass, anything else is raw (Feature #385)', () => {
  assert.deepEqual(raw('var(--wv-radius-control)'), []);
  assert.deepEqual(raw('0 0 var(--wv-radius-panel) var(--wv-radius-panel)'), []);
  assert.deepEqual(raw('50%'), []);
  assert.deepEqual(raw('inherit'), []);
  assert.deepEqual(raw('5px'), ['5px']);
  assert.deepEqual(raw('var(--tblr-border-radius)'), ['var(--tblr-border-radius)']);
  assert.deepEqual(raw('0 14px 14px 0'), ['14px', '14px']);
  assert.deepEqual(raw('var(--wv-radius-surface) !important'), []);
  assert.deepEqual(raw('var(--wv-radius-chip, 4px)'), [], 'a stylesheet read outside the app falls back to the step itself');
  assert.deepEqual(raw('var(--wv-radius-chip, 6px)'), ['var(--wv-radius-chip, 6px)'], 'and never to another value');
  assert.deepEqual(raw('var(--wv-btn-r)'), [], "a button's radius is its step's, which names a radius step (Feature #387)");
});

test('the radius scale lives in one block in public/style.css with the five steps (Feature #385)', () => {
  const css = readFileSync(join(PUBLIC, 'style.css'), 'utf8');
  for (const [step, px] of Object.entries(SCALE)) {
    const defs = decls(css, new RegExp(`(--wv-radius-${step})\\s*:\\s*([^;}]+)`, 'g'));
    assert.equal(defs.length, step in SQUIRCLE ? 2 : 1, `--wv-radius-${step} is defined once, and once more where corners are squircles`);
    assert.equal(defs[0].value, px, `--wv-radius-${step} is ${px}`);
  }
});

test('a squircle corner reads tighter than a circular one, so the four sized steps grow by half where corner-shape is supported (Feature #392)', () => {
  const css = readFileSync(join(PUBLIC, 'style.css'), 'utf8');
  const block = css.match(/@supports \(corner-shape: squircle\) \{ :root \{([^}]*)\} \}/);
  assert.ok(block, 'one @supports (corner-shape: squircle) block restates the steps');
  assert.deepEqual(Object.fromEntries(decls(block[1], /(--[\w-]+)\s*:\s*([^;}]+)/g).map((d) => [d.prop.replace('--wv-radius-', ''), d.value])), SQUIRCLE);
  for (const [step, px] of Object.entries(SQUIRCLE)) assert.equal(parseInt(px, 10), parseInt(SCALE[step], 10) * 1.5, `${step} is its circular step times 1.5`);
});

test('every other radius token is an alias of a step, so there is one system (Feature #385)', () => {
  const bad = [];
  for (const { file, css } of sheets()) {
    for (const d of decls(css, /(--[\w-]*radius[\w-]*)\s*:\s*([^;}]+)/g)) {
      if (/^--wv-radius-(chip|control|surface|panel|pill|inner)$/.test(d.prop)) continue;
      if (!token(d.value)) bad.push(`${file}:${d.line} ${d.prop}: ${d.value}`);
    }
  }
  assert.deepEqual(bad, [], 'alias each radius token to a --wv-radius-* step');
});

test('raw border-radius values only fall: the count per stylesheet matches test/radius-baseline.json (Feature #385)', () => {
  const counts = {};
  const found = [];
  for (const { file, css } of sheets()) {
    const hits = decls(css, /(border(?:-[a-z]+)*-radius)\s*:\s*([^;}]+)/g).filter((d) => raw(d.value).length);
    counts[file] = hits.length;
    found.push(...hits.map((d) => `${file}:${d.line} ${d.prop}: ${d.value}`));
  }
  for (const [file, n] of Object.entries(counts)) {
    const held = BASELINE[file] ?? 0;
    assert.ok(n <= held, `${file} has ${n} raw radii, over its baseline of ${held}. Use a --wv-radius-* step:\n${found.filter((f) => f.startsWith(file)).join('\n')}`);
    assert.ok(n >= held, `${file} has ${n} raw radii, under its baseline of ${held}: lower test/radius-baseline.json to ${n}`);
  }
  for (const file of Object.keys(BASELINE)) assert.ok(file in counts, `${file} in the baseline is no stylesheet`);
});

const INNER = /^max\(var\(--wv-radius-chip\), calc\(var\(--wv-radius-(control|surface|panel)\) - var\(--wv-nest-pad\)\)\)$/;
const rules = (css) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim().split('\n').pop().trim(), body: m[2] }));
const value = (body, prop) => body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;}]+)`))?.[1].trim();
export const NESTS = ['.chip-pop', '.wv-bubble', '.wv-slash', '.picker-box', '.vp-level'];

test('a nest computes its inner radius: its own step less its padding, never under the chip step (Feature #392)', () => {
  const seen = [];
  for (const { file, css } of sheets()) {
    for (const r of rules(css)) {
      const inner = value(r.body, '--wv-radius-inner');
      if (!inner) continue;
      seen.push(r.selector);
      const step = inner.match(INNER)?.[1];
      assert.ok(step, `${file} ${r.selector}: --wv-radius-inner is max(var(--wv-radius-chip), calc(var(--wv-radius-<step>) - var(--wv-nest-pad)))`);
      assert.match(value(r.body, 'border-radius') ?? '', new RegExp(`^var\\(--wv-radius-${step}(, \\d+px)?\\)$`), `${r.selector} rounds itself with the step its inner radius starts from`);
      assert.match(value(r.body, '--wv-nest-pad') ?? '', /^(\d+px|var\(--wv-space-\d+\))$/, `${r.selector} names its edge padding in --wv-nest-pad`);
      assert.match(value(r.body, 'padding') ?? '', /^var\(--wv-nest-pad\)( \S+)?$/, `${r.selector} pads its edge with --wv-nest-pad`);
    }
  }
  for (const nest of NESTS) assert.ok(seen.includes(nest), `${nest} is a nest`);
});

test('the rows inside a nest take the inner radius (Feature #392)', () => {
  const css = readFileSync(join(PUBLIC, 'style.css'), 'utf8') + readFileSync(join(PUBLIC, 'chip.css'), 'utf8');
  const radius = (selector) => value(rules(css).find((r) => r.selector.split(',').map((s) => s.trim()).includes(selector))?.body ?? '', 'border-radius');
  for (const child of ['.chip-pop-row', '.wv-bubble-btn', '.wv-slash-row', '.picker-search', '.vp-level-n']) assert.equal(radius(child), 'var(--wv-radius-inner)', child);
});
