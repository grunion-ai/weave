import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, read, fnBody, liftFunction } from './lib/source.mjs';

const PICKER_SELECT_CALL_SITES = 24;
const APP_JS = read('public/app.js');
const DIALOG = read('public/field-dialog.js');

test('pickerSelect opens searchPicker and keeps no filter of its own (Issue #1957)', () => {
  const body = fnBody('pickerSelect', APP_JS);
  assert.match(body, /\bsearchPicker\(\{/);
  assert.doesNotMatch(body, /pickerCore|picker-search|oninput|addEventListener\('(input|keyup|keydown)'/);
});

test('pickerSelect call sites across public/*.js only fall (Issue #1957)', () => {
  const files = readdirSync(join(ROOT, 'public')).filter((f) => f.endsWith('.js'));
  const sites = files.flatMap((f) => [...read(`public/${f}`).matchAll(/(?<!function )\bpickerSelect\(/g)].map(() => f));
  assert.ok(sites.length <= PICKER_SELECT_CALL_SITES, `pickerSelect( has ${sites.length} call sites, the ceiling is ${PICKER_SELECT_CALL_SITES}: route a new known-option pick through an existing control`);
});

test('tablePickOptions labels a table by name with its space as the hint, the Move to shape (Issue #1957)', () => {
  const tablePickOptions = liftFunction('tablePickOptions', {}, APP_JS);
  assert.deepEqual(tablePickOptions([{ id: 't1', name: 'Issue', space: 'Development' }]), [{ id: 't1', label: 'Issue', hint: 'Development' }]);
});

test('the three table pickers share tablePickOptions, and their search hint derives from the Table title (Issue #1957)', () => {
  const tray = fnBody('newRowTray', APP_JS);
  assert.match(tray, /tablePickOptions\(tables\)/);
  assert.match(APP_JS, /move: \(anchor\) => picker\(anchor, \{\s*title: `Move \$\{nRows\(\)\} to…`, placeholder: globalThis\.pickerCore\.hint\('Table'\),\s*options: tablePickOptions\(otherTables\(\)\)/);
  assert.match(DIALOG, /pickerSelect\(\{ name: 'table', title: 'Table', options: tablePickOptions\(pickTables\)/);
  for (const src of [APP_JS, DIALOG]) {
    assert.doesNotMatch(src, /sub: t\.space/);
    assert.doesNotMatch(src, /label: `\$\{t\.space\}\/\$\{t\.name\}`/);
  }
});
