import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { group } from '../scripts/review-findings.mjs';
import { RULE_CLASSES } from '../scripts/quality-scorecard.mjs';
import { tempDir } from './lib/temp.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const PRS = [
  { number: 1401, body: 'Self-review: the filter chip is a 28 px hit box, below the 44 px tap target.', comments: [] },
  { number: 1402, body: 'Board card menu.', comments: [{ body: 'Finding: the kebab needs a 44 px tap target on phones.' }] },
  { number: 1403, body: 'Grid header.', comments: ['Finding: the long field name shows as a truncated label.'] },
];

test('group returns the classes seen on two or more PRs with their PR numbers, using the scorecard classes (Issue #1467)', () => {
  assert.deepEqual(group(PRS, RULE_CLASSES), [{ class: 'Touch', prs: [1401, 1402] }]);
});

test('group counts a PR once per class, ranks by PR count, and defaults to the scorecard classes', () => {
  const prs = [
    ...PRS,
    { number: 1404, body: 'Cut-off on the sheet title.', comments: [{ body: 'Still clipped at 375.' }] },
    { number: 1405, body: 'The 44px tap target again.', comments: [{ body: 'Also clipped on the chip.' }] },
    { number: 1406, body: null },
    { number: 1407, body: 'Overflow on the toolbar.' },
  ];
  assert.deepEqual(group(prs), [
    { class: 'Cut-off', prs: [1403, 1404, 1405, 1407] },
    { class: 'Touch', prs: [1401, 1402, 1405] },
  ]);
  assert.deepEqual(group([]), []);
});

test('the CLI reads a PR export and prints one line per repeating class', () => {
  const file = join(tempDir('review-findings'), 'prs.json');
  writeFileSync(file, JSON.stringify(PRS));
  const out = execFileSync(process.execPath, [join(ROOT, 'scripts/review-findings.mjs'), file], { encoding: 'utf8' });
  assert.deepEqual(out.trim().split('\n'), ['2\tTouch\t#1401 #1402']);
});
