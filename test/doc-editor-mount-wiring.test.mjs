import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/doc-editor.js', import.meta.url), 'utf8');
const count = (re) => (src.match(re) ?? []).length;

test('crepe and tiptap mounts share one paste and drop upload handler (Issue #2000)', () => {
  assert.equal(count(/addEventListener\('drop'/g), 1);
  assert.equal(count(/addEventListener\('paste', \(e\) => takeFiles/g), 1);
});

test('crepe and tiptap mounts share one focusout pull-and-flush and editor registration (Issue #2000)', () => {
  assert.equal(count(/flushDocSaves\(\); \}\);/g), 2, 'one focusout flush for vditor, one in the shared helper');
  assert.equal(count(/docPulls\.set\(/g), 2, 'one docPulls registration for vditor, one in the shared helper');
  assert.equal(count(/liveEditors\.add\(/g), 2, 'one liveEditors registration for vditor, one in the shared helper');
});
