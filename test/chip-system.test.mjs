import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readdirSync } from 'node:fs';
import { ROOT, read, APP, HTML, CSS, rulesFor, fnBodyOf } from './lib/source.mjs';

await import('../public/chip-core.js');
await import('../public/field-dialog-core.js');
const chips = globalThis.chipCore;

const ENGINE = read('src/engine.js');
const INDEX = HTML;
const DARK = CSS.split('[data-bs-theme="dark"]').slice(1).join('\n');


const VALUE = ['.k-state', '.k-select', '.k-multi', '.k-key'];
const POINTER = ['.k-rel', '.k-doc', '.k-attach', '.k-more'];

test('the ramp is ten hues, and slate is held back from the rotation', () => {
  assert.equal(chips.HUES.length, 10);
  assert.ok(chips.HUES.includes('slate'));
  assert.equal(chips.RAMP_ORDER.length, 9);
  assert.ok(!chips.RAMP_ORDER.includes('slate'),
    'slate is the resting colour for anything uncoloured, never auto-assigned');
  for (const h of chips.RAMP_ORDER) assert.ok(chips.HUES.includes(h), `${h} is a real hue`);
});

test('a new option walks the ramp in order and wraps', () => {
  assert.equal(chips.hueForIndex(0), chips.RAMP_ORDER[0]);
  assert.equal(chips.hueForIndex(8), chips.RAMP_ORDER[8]);
  assert.equal(chips.hueForIndex(9), chips.RAMP_ORDER[0], 'wraps rather than running out');
  assert.equal(chips.hueForIndex(-1), chips.RAMP_ORDER[0], 'a nonsense index still yields a hue');
});

test('every hue the ramp can hand out has a CSS rule with both tokens', () => {
  for (const h of chips.HUES) {
    const r = rulesFor(`.hue-${h}`);
    assert.ok(r['--fill'], `.hue-${h} defines --fill`);
    assert.ok(r['--text'], `.hue-${h} defines --text`);
  }
});

test('every hue is redefined for dark — a light tint on navy is the classic unreadable cell', () => {
  for (const h of chips.HUES) {
    assert.match(DARK, new RegExp(`\\.hue-${h}\\b`),
      `.hue-${h} has no dark-theme definition`);
  }
});

test("every colour a stored option can already hold is in the ramp", () => {
  const stored = ['#4769eb', '#2ea043', '#f59f00', '#e5484d', '#8e4ec6', '#00a2c7', '#d6409f'];
  for (const hex of stored) {
    const hue = chips.hueFromHex(hex);
    assert.ok(hue, `stored colour ${hex} has no ramp hue`);
    assert.equal(chips.HUE_HEX[hue].toLowerCase(), hex.toLowerCase(),
      `${hex} must map to the hue that resolves back to it`);
  }
});

test('an unset or unknown colour rests on slate rather than throwing', () => {
  assert.equal(chips.hueFromHex(''), 'slate');
  assert.equal(chips.hueFromHex(null), 'slate');
  assert.equal(chips.hueFromHex(undefined), 'slate');
  assert.equal(chips.hueFromHex('#123456'), 'slate');
});

test('hueFromHex ignores case and stray whitespace', () => {
  const hex = chips.HUE_HEX.blue;
  assert.equal(chips.hueFromHex(hex.toUpperCase()), 'blue');
  assert.equal(chips.hueFromHex(` ${hex} `), 'blue');
});

test('the same colleague is the same colour in every table', () => {
  const a = chips.hueForName('Sajit Roshan');
  assert.equal(a, chips.hueForName('Sajit Roshan'), 'the hash is deterministic');
  assert.ok(chips.RAMP_ORDER.includes(a), 'an avatar never lands on slate');
  assert.notEqual(chips.hueForName('Kyle Adriany'), chips.hueForName('Hayden Price'));
});

test('a nameless person still gets a chip instead of a crash', () => {
  for (const bad of ['', null, undefined, '   ']) {
    assert.ok(chips.RAMP_ORDER.includes(chips.hueForName(bad)));
    assert.equal(typeof chips.initialsFor(bad), 'string');
  }
});

test('initials are at most two letters, upper case', () => {
  assert.equal(chips.initialsFor('Sajit Roshan'), 'SR');
  assert.equal(chips.initialsFor('kyle adriany'), 'KA');
  assert.equal(chips.initialsFor('Cher'), 'C');
  assert.equal(chips.initialsFor('Ana Maria de Souza'), 'AM', 'never more than two');
  assert.equal(chips.initialsFor('weave-fixer'), 'WF', 'a one-word handle splits on dashes');
  assert.equal(chips.initialsFor('scout_bot'), 'SB', 'and on underscores');
  assert.equal(chips.initialsFor('Jean-Luc Picard'), 'JP', 'a name with spaces keeps its words whole');
});

test('the avatar is a real element, but no longer a default on the chip', () => {
  assert.match(APP, /class: `av /, 'app.js still builds an .av element for actors and the account');
  const r = rulesFor('.av');
  assert.ok(r.width && r.height, '.av is a fixed square');
  assert.ok(r['border-radius'], '.av declares its own radius');
  assert.ok(!/personAvatar/.test(APP),
    'Feature #185 dropped the avatar lead; a person table opts in through its Chip config (Feature #193)');
});

test("the fifth state category is gone — nothing seeded 'other'", () => {
  const cats = globalThis.fieldDialogCore.STATE_CATEGORIES;
  assert.deepEqual(cats, ['not-started', 'in-progress', 'done', 'canceled']);
  assert.equal(chips.CATEGORIES.length, 4);
  assert.deepEqual(chips.CATEGORIES.map((c) => c.id), cats,
    'chip-core and the engine name the same four');
});

test("a state stored as 'other' migrates rather than failing validation", () => {
  assert.equal(chips.categoryOrDefault('other'), 'in-progress');
  assert.equal(chips.categoryOrDefault('nonsense'), 'in-progress');
  assert.equal(chips.categoryOrDefault('done'), 'done');
});

test('each category carries a default hue and glyph', () => {
  for (const c of chips.CATEGORIES) {
    assert.ok(chips.HUES.includes(c.hue), `${c.id} names a real hue`);
    assert.ok(c.icon && c.icon.length, `${c.id} has a default glyph`);
  }
});

function cssRules(file) {
  const src = read(file).replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '}') { depth = Math.max(0, depth - 1); start = i + 1; continue; }
    if (ch === ';' && !depth) { start = i + 1; continue; }
    if (ch !== '{') continue;
    const prelude = src.slice(start, i);
    if (prelude.trim().startsWith('@')) { depth++; start = i + 1; continue; }
    const end = src.indexOf('}', i);
    const lead = prelude.length - prelude.trimStart().length;
    const line = src.slice(0, start + lead).split('\n').length;
    for (const selector of prelude.trim().split(/,(?![^(]*\))/)) {
      out.push({ where: `${file}:${line}`, selector: selector.trim(), body: src.slice(i + 1, end) });
    }
    i = end;
    start = end + 1;
  }
  return out;
}

const PUBLIC_CSS = readdirSync(join(ROOT, 'public')).filter((f) => f.endsWith('.css')).map((f) => `public/${f}`);
const HUE_SOURCE = new RegExp(`^(\\[data-bs-theme="dark"\\] )?\\.hue-(${chips.HUES.join('|')})$`);
const SUBJECT_CHIP = /\.(k-state|k-select|k-multi|k-key|hue-[a-z]+|cat-[a-z-]+)(?![\w-])/;
const subjectOf = (selector) => selector.split(/[\s>+~]+/).filter(Boolean).pop() ?? '';

test('only .hue-<name> sets a chip colour token, so nothing can re-tint a chip by category, type or state', () => {
  const offenders = [];
  for (const file of PUBLIC_CSS) {
    for (const r of cssRules(file)) {
      if (/--(fill|text|dot)\s*:/.test(r.body) && !HUE_SOURCE.test(r.selector)) {
        offenders.push(`${r.where} ${r.selector} sets ${r.body.match(/--(fill|text|dot)/)[0]}`);
      }
    }
  }
  assert.ok(PUBLIC_CSS.includes('public/chip.css') && PUBLIC_CSS.includes('public/style.css'));
  assert.deepEqual(offenders, [], 'a chip paints from its hue class and nothing else');
});

test('no rule paints a value chip directly around its hue tokens', () => {
  const offenders = [];
  for (const file of PUBLIC_CSS) {
    for (const r of cssRules(file)) {
      if (!SUBJECT_CHIP.test(subjectOf(r.selector))) continue;
      const paint = r.body.match(/(?:^|[;\s])(background|background-color|color)\s*:\s*([^;]+)/g) ?? [];
      const base = VALUE.includes(r.selector) && paint.every((d) => /var\(--(fill|text),/.test(d));
      if (paint.length && !base) offenders.push(`${r.where} ${r.selector} paints ${paint.map((d) => d.trim()).join('; ')}`);
    }
  }
  assert.deepEqual(offenders, [], 'value chips take background and text from --fill and --text only');
});

test('the lint reads a re-tint rule as an offence and names where it lives', () => {
  const rules = cssRules('public/chip.css');
  const hue = rules.find((r) => r.selector === '.hue-green');
  assert.ok(hue && /^public\/chip\.css:\d+$/.test(hue.where), 'a rule carries file:line');
  assert.ok(HUE_SOURCE.test('[data-bs-theme="dark"] .hue-amber'), 'the dark twin is a source');
  for (const bad of ['.k-state.cat-done', '[data-bs-theme="dark"] .k-state.cat-done', '.k-select.hue-green', '.wv-grid .hue-blue', '.hue-chartreuse']) {
    assert.ok(!HUE_SOURCE.test(bad), `${bad} is not a hue source`);
  }
  assert.ok(SUBJECT_CHIP.test(subjectOf('.wv-grid td .k-state.cat-done')), 'a scoped state chip is still a chip');
  assert.ok(!SUBJECT_CHIP.test(subjectOf('.fx-ac-item .k')), 'a bare .k label is not a value chip');
});

test('canceled reads as ended, not as finished', () => {
  assert.equal(rulesFor('.k-state.cat-canceled')['text-decoration'], 'line-through');
});

test('the value tier is 4px and square-ish — set E, not the pill', () => {
  assert.equal(rulesFor('.k')['border-radius'], 'var(--wv-radius-chip, 4px)',
    'Kyle chose 4px over the pill on 2026-08-24');
});

test('a value chip is a fill with no border — colour is the whole signal', () => {
  const r = rulesFor(VALUE.join(', ')) ;
  const merged = Object.keys(r).length ? r : rulesFor('.k-state');
  assert.match(merged.background ?? '', /var\(--fill/, 'value chips fill from the hue token');
  assert.match(merged.color ?? '', /var\(--text/, 'and take their text from it too');
  assert.equal(merged.border, '0', 'a value chip carries no border');
});

test('a pointer chip is an outline with no fill — Kyle chose none over faint', () => {
  for (const sel of POINTER) {
    const r = rulesFor(POINTER.join(', '));
    const merged = Object.keys(r).length ? r : rulesFor(sel);
    assert.match(merged.border ?? '', /^1px solid/, `${sel} is a 1px outline`);
    assert.equal(merged.background, 'none', `${sel} carries no fill`);
  }
  assert.ok(!/\.k-rel[^{]*\{[^}]*background:\s*var\(--fill/.test(CSS),
    'a pointer must never borrow the value tier’s fill');
});

test('a document or attachment chip says it opens something', () => {
  for (const sel of ['.k-doc::after', '.k-attach::after']) {
    const r = rulesFor(['.k-doc::after', '.k-attach::after'].join(', '));
    const merged = Object.keys(r).length ? r : rulesFor(sel);
    assert.match(merged.content ?? '', /↗/, `${sel} wears the open mark`);
  }
  assert.ok(!/\.k-rel > a::after/.test(CSS),
    'Feature #185 dropped the ↗ from the reference chip: the chip is the link');
});

test('a computed value is never a chip', () => {
  const r = rulesFor('.k-computed');
  assert.equal(r.background, 'none');
  assert.equal(r.border, '0');
  assert.equal(r.padding, '0');
});

test('an empty cell is an invitation, not a disabled control', () => {
  assert.match(rulesFor('.k-add')['border'] ?? '', /dashed/);
  assert.match(CSS, /\.k-doc\.is-empty[^{]*\{[^}]*border-style:\s*dashed/,
    'an empty document chip is dashed too');
  assert.ok(!/\.k-(doc|attach)\.empty\b/.test(CSS), 'and never answers to the framework global');
});

test('key and overflow are real chips with real rules', () => {
  assert.ok(Object.keys(rulesFor('.k-key')).length, '.k-key has a rule');
  assert.ok(Object.keys(rulesFor('.k-more')).length, '.k-more has a rule');
  assert.match(APP, /k-more/, 'app.js renders the overflow chip');
  assert.match(APP, /k-key/, 'app.js renders the key chip');
});

test('one neutral system chip replaces both of the old ones', () => {
  assert.ok(Object.keys(rulesFor('.k-sys')).length, '.k-sys has a rule');
  assert.ok(!/\.kind-badge\b/.test(CSS), '.kind-badge is gone');
  assert.ok(!/kind-badge/.test(APP), 'app.js no longer builds a .kind-badge');
});

test('the old .chip class still resolves for one release', () => {
  assert.match(CSS, /\.chip\b/, '.chip is kept as an alias while callers migrate');
});

test("the retired 'other' category leaves no styling behind", () => {
  assert.ok(!/state-other/.test(CSS), 'state-other CSS is removed');
  assert.ok(!/state-other/.test(APP), 'app.js never emits state-other');
});

test('chip-core is loaded by the page, not just by the tests', () => {
  assert.match(INDEX, /<script src="\/chip-core\.js" defer><\/script>/);
  assert.ok(INDEX.indexOf('/chip-core.js') < INDEX.indexOf('/app.js'),
    'chip-core must load before app.js reads it');
});

test('a chip keeps its own type on a picker button', () => {
  const trigger = rulesFor('button.chip-trigger');
  assert.equal(trigger.font, undefined,
    'the font shorthand resets size and must not fight the chip base');
  assert.equal(trigger['font-size'], undefined, 'nor may it set a size directly');
  assert.equal(rulesFor('.k')['font-size'], 'var(--wv-chip-font)', 'one size for every tier, read from the token');
});

test('an empty chip is dashed, never dimmed', () => {
  assert.equal(rulesFor('.doc-chip.empty').opacity, undefined);
  for (const sel of ['.k-doc.empty', '.k-attach.empty', '.k-add']) {
    assert.notEqual(rulesFor(sel).opacity, '.5', `${sel} must not dim`);
  }
});

test('the filter row above the grid is the baseline chip, not a second build (Issue #769)', () => {
  const f = rulesFor('.filter-chip');
  for (const prop of ['border-radius', 'font-size', 'line-height', 'padding', 'border']) {
    assert.equal(f[prop], undefined, `.filter-chip writes no ${prop} of its own: .k carries it`);
  }
  assert.match(APP, /class: `k \$\{FILTER_CHIP_ROLE\[f\.type\] \?\? 'k-state'\} filter-chip/,
    'a filter value is drawn as .k with the role its field type calls for');
});

test('an option carries a hue and a glyph, not a loose hex', () => {
  assert.match(ENGINE, /icon: o\.icon/, 'the option normaliser keeps a glyph');
  assert.match(ENGINE, /hue:/, 'and a ramp hue');
});

test('describeSchema hands the client the hue and the glyph', () => {
  const at = ENGINE.indexOf('out.optionsFull =');
  const line = ENGINE.slice(at, at + 220);
  assert.match(line, /hue/, 'optionsFull exposes hue');
  assert.match(line, /icon/, 'optionsFull exposes icon');
});

test('the colour control opens the ramp instead of cycling seven hexes', () => {
  const ed = fnBodyOf('optionListEditor');
  assert.match(ed, /huePopover|openHuePicker/, 'the swatch opens a picker');
  assert.doesNotMatch(ed, /Cycle color/, 'no more one-click-at-a-time cycling');
});

test('a select option can wear a glyph, not just a workflow state', () => {
  assert.match(fnBodyOf('optionListEditor'), /choiceListEditor\(state, 'options',/, 'the option row is the shared choice row');
  assert.match(fnBodyOf('choiceListEditor'), /iconButton\(/, 'which offers the icon button');
});

test('a select option row previews the chip it produces, and a state row does not', () => {
  assert.match(fnBodyOf('optionListEditor'), /optionPreview\(/, 'an option row shows its chip');
  assert.doesNotMatch(fnBodyOf('stateListEditor'), /preview:/, 'a state row shows no chip, so its columns line up (Issue #2021)');
  assert.match(fnBodyOf('choiceListEditor'), /chip\?\.rename\(x\.name\)/, 'and the shared row renames it as the name is typed');
  assert.match(fnBodyOf('previewChip'), /opt-preview/, 'previewChip builds the preview cell');
  assert.match(fnBodyOf('previewChip'), /rename/,
    'and hands back a rename, so a row follows the name as it is typed (Issue #553)');
  for (const fn of ['optionPreview']) {
    assert.match(fnBodyOf(fn), /previewChip\(/, `${fn} goes through the one preview builder`);
    assert.match(fnBodyOf(fn), /`k k-/, `${fn} builds a real chip, not a swatch`);
  }
  assert.ok(Object.keys(rulesFor('.opt-preview')).length, '.opt-preview has a rule');
});

test('a workflow row seeds its swatch from the category and lets a state override it', () => {
  const ed = fnBodyOf('stateListEditor');
  assert.match(ed, /chipCore\.stateHue\(s, cat\)/, 'the swatch wears the state colour, seeded by the category');
  assert.match(ed, /huePopover\(/, 'clicking it opens the picker a select option uses (Issue #427)');
  assert.match(ed, /Reset to category colour/, 'and there is a way back to the category');
  assert.ok(!/disabled: true/.test(ed), 'the swatch is never a locked label');
  assert.match(ed, /categor/i, 'the title still names the category a state inherits from');
});

test('the chip size is two tokens on :root: 13px label, 22px line — a 24px target with the 1px padding', () => {
  const root = rulesFor(':root');
  assert.equal(root['--wv-chip-font'], 'var(--fs-grid)', 'the grid step, one below the body, never smaller');
  assert.equal(root['--fs-grid'], '13px', 'and the grid step is 13px');
  assert.equal(root['--wv-chip-line'], '22px', '22 + 1 + 1 = 24px, the hit target');
  assert.equal(rulesFor('body')['font-size'], 'var(--fs-body)', 'the body the chip is one step below');
  assert.equal(root['--fs-body'], '14px');
  for (const sel of ['.k', '.chip']) {
    const r = rulesFor(sel);
    assert.equal(r['font-size'], 'var(--wv-chip-font)', `${sel} reads the font token`);
    assert.equal(r['line-height'], 'var(--wv-chip-line)', `${sel} reads the line token`);
    assert.match(r.padding, /^var\(--wv-nudge(, 1px)?\) 8px$/, `${sel} keeps the 1px vertical nudge the 24px sum counts on`);
  }
  assert.ok(!/font-size:\s*11\.5px[^;]*;[^}]*border-radius:\s*4px/.test(CSS),
    'no chip-shaped rule keeps its own 11.5px');
});
