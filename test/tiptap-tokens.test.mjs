import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrast } from './lib/contrast.mjs';

const CSS = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const rgbOf = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16));
const tokensOf = (css) => Object.fromEntries([...css.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]]));
const block = (head) => CSS.slice(CSS.indexOf(head), CSS.indexOf('\n}', CSS.indexOf(head)));
const THEMES = { light: tokensOf(block(':root, [data-bs-theme="light"] {')), dark: tokensOf(block('[data-bs-theme="dark"] {')) };
const SYNTAX = ['--wv-code-keyword', '--wv-code-string', '--wv-code-number'];

test('no colour under .wv-tiptap holds a hex literal, fallback included (Issue #2067)', () => {
  const rules = [...CSS.matchAll(/([^{}]*\.wv-tiptap[^{}]*)\{([^}]*)\}/g)];
  const off = rules.flatMap(([, sel, body]) => [...body.matchAll(/(?<![\w-])(color|background(?:-color)?|border(?:-[\w-]+)?|fill|stroke|outline(?:-color)?)\s*:\s*([^;]*#[0-9a-fA-F]{3,8}\b[^;]*)/g)].map((m) => `${sel.trim()} { ${m[1]}: ${m[2].trim()} }`));
  assert.deepEqual(off, [], `public/style.css paints ${off.length} raw hex colours under .wv-tiptap. Name a theme token:\n${off.join('\n')}`);
});

test('the code block syntax colours are theme tokens, each defined for light and dark (Issue #2067)', () => {
  for (const [theme, tokens] of Object.entries(THEMES)) {
    for (const t of SYNTAX) assert.ok(tokens[t], `${t} is defined in the ${theme} token block`);
  }
  for (const [cls, t] of [['hljs-keyword', SYNTAX[0]], ['hljs-string', SYNTAX[1]], ['hljs-number', SYNTAX[2]]]) {
    assert.match(CSS, new RegExp(`\\.wv-tiptap \\.ProseMirror :is\\([^)]*\\.${cls}[^)]*\\)\\s*\\{\\s*color:\\s*var\\(${t}\\);`), `.${cls} takes var(${t})`);
  }
});

test('each code block syntax colour reads 4.5:1 on the code block ground in both themes (Issue #2067)', () => {
  for (const [theme, tokens] of Object.entries(THEMES)) {
    const ground = tokens['--tblr-bg-surface-secondary'];
    for (const t of SYNTAX) {
      assert.ok(tokens[t], `${t} is defined in the ${theme} token block`);
      const r = Math.round(contrast(rgbOf(tokens[t]), rgbOf(ground)) * 100) / 100;
      assert.ok(r >= 4.5, `${theme}: ${t} ${tokens[t]} on ${ground} reads ${r}:1`);
    }
  }
});
