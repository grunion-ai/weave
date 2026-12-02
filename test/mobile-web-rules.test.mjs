import test from 'node:test';
import assert from 'node:assert/strict';
import { read, cssRules } from './lib/source.mjs';

const APP = read('public/app.js');
const PALETTE = read('public/command-palette.js');
const rules = cssRules();

test('taps never double-tap zoom or flash grey on controls', () => {
  const rule = rules.find((r) => r.selector.startsWith(':where(a, button') && !r.media);
  assert.ok(rule, 'a zero-specificity rule covers links, buttons and fields');
  assert.match(rule.body, /touch-action:\s*manipulation/);
  assert.match(rule.body, /-webkit-tap-highlight-color:\s*transparent/);
});

test('a pressed control answers on touch screens, and holds still under reduced motion', () => {
  const pressed = rules.filter((r) => r.selector.includes(':active') && /\(hover: none\)/.test(r.media));
  assert.ok(pressed.some((r) => /transform:\s*scale\(\.97\)/.test(r.body) && !/reduce/.test(r.media)));
  assert.ok(pressed.some((r) => /transform:\s*none/.test(r.body) && /prefers-reduced-motion: reduce/.test(r.media)));
});

test('scrolling popups keep their scroll from reaching the page behind', () => {
  const contained = rules.filter((r) => /overscroll-behavior:\s*contain/.test(r.body)).map((r) => r.selector).join(', ');
  for (const q of ['#modal', '#cmdk-results', '.picker-list', '.tray-body', '.chip-pop', '.phone-row-popover', '.subtable-popover']) assert.ok(contained.includes(q), `${q} contains its scroll`);
});

test('number values open the decimal pad and the palette return key reads Go', () => {
  assert.match(APP, /inputmode: type === 'number' \? 'decimal' : null/);
  assert.match(APP, /id: 'cmdk-input'[^}]*enterkeyhint: 'go'/);
  assert.match(PALETTE, /id: 'cmdk-input'[^}]*enterkeyhint: 'go'/);
});
