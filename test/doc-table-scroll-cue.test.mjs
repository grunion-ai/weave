import test from 'node:test';
import assert from 'node:assert/strict';
import { STYLE, cssRules } from './lib/source.mjs';

const TABLE = '.doc-editor .vditor-reset table';
const rule = cssRules().find((r) => r.selector === TABLE && /mask-image/.test(r.body));

test('a table in a document fades on the edge that has more to scroll to (Feature #430)', () => {
  assert.ok(rule, `${TABLE} carries the mask`);
  assert.match(rule.body, /mask-image:\s*linear-gradient\(to right, transparent, #000 var\(--wv-cue-start\), #000 calc\(100% - var\(--wv-cue-end\)\), transparent\)/);
  assert.match(rule.body, /animation:\s*wv-scroll-cue linear both/);
  assert.match(rule.body, /animation-timeline:\s*scroll\(self inline\)/);
  assert.ok(rule.body.indexOf('animation-timeline') > rule.body.indexOf('animation:'), 'the timeline follows the shorthand that resets it');
});

test('the fade is off until the table scrolls: both edges start at zero and only the scroll timeline moves them (Feature #430)', () => {
  for (const edge of ['start', 'end']) {
    assert.match(STYLE, new RegExp(`@property --wv-cue-${edge} \\{ syntax: '<length>'; inherits: false; initial-value: 0px; \\}`));
  }
  assert.match(rule.media, /@supports \(animation-timeline: scroll\(\)\)/, 'browsers without scroll timelines keep the plain table');
  const frames = STYLE.match(/@keyframes wv-scroll-cue \{([\s\S]*?\})\s*\}/)?.[1] ?? '';
  assert.match(frames, /0% \{ --wv-cue-start: 0px; --wv-cue-end: var\(--wv-space-24\); \}/, 'at rest the fade is on the right');
  assert.match(frames, /12%, 88% \{ --wv-cue-start: var\(--wv-space-24\); --wv-cue-end: var\(--wv-space-24\); \}/, 'in the middle both edges fade');
  assert.match(frames, /100% \{ --wv-cue-start: var\(--wv-space-24\); --wv-cue-end: 0px; \}/, 'at the end the fade is on the left');
});

test('the fade is a mask, so it paints no colour of its own and reads the same in light and dark (Feature #430)', () => {
  assert.doesNotMatch(rule.body, /background|box-shadow|border/);
  assert.equal(cssRules().filter((r) => /wv-scroll-cue|--wv-cue-(start|end)\b/.test(r.body) && /data-bs-theme/.test(r.selector)).length, 0);
});

test('the fade steps aside while the document has focus, so the caret and the selection stay whole (Feature #430)', () => {
  const focused = cssRules().find((r) => r.selector === '.doc-editor .vditor-reset:focus-within table');
  assert.ok(focused, 'a rule for the focused editor');
  assert.match(focused.body, /mask-image:\s*none/);
  assert.equal(focused.media, rule.media, 'beside the mask it turns off');
  assert.ok(focused.line > rule.line, 'after the mask, so it wins');
});

test('a printed table carries no fade (Feature #430)', () => {
  const printed = cssRules().find((r) => r.selector === TABLE && /@media print/.test(r.media));
  assert.ok(printed, 'a print rule for the table');
  assert.match(printed.body, /mask-image:\s*none/);
});
