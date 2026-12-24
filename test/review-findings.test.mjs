import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { group, resolution } from '../scripts/review-findings.mjs';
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

const MARKED = [
  { number: 1501, body: '## Self-review\n- [fixed] the chip lost focus on undo\n- [skipped] the toast copy is long, out of scope' },
  { number: 1502, body: '## Review findings\n* [Fixed] the panel drew under the dock\n- [filed #2029] docked-panel ordering, its own row\n- [after-merge] the cap undid Issue #1347, landed as PR 1198' },
  { number: 1503, body: 'Self-review found nothing worth a line, written as prose.\nA line like [fixed] mid-sentence is not a mark.' },
  { number: 1504, body: null },
];

test('resolution reads the marked findings in PR bodies and gives the share fixed before merge (Issue #1468)', () => {
  assert.deepEqual(resolution(MARKED), {
    findings: 5, fixed: 2, skipped: 1, afterMerge: 1, filed: [2029], rate: 0.6667, unmeasured: [1503, 1504],
  });
});

test('a filed or after-merge finding stays out of the rate, and PRs with no marks are unmeasured, never zero findings (Issue #1468)', () => {
  assert.deepEqual(resolution([MARKED[2], MARKED[3]]), { findings: 0, fixed: 0, skipped: 0, afterMerge: 0, filed: [], rate: null, unmeasured: [1503, 1504] });
  assert.equal(resolution([{ number: 1, body: '- [filed #7] a\n- [after-merge] b' }]).rate, null);
  assert.equal(resolution([{ number: 1, body: '- [skipped] a' }]).rate, 0);
  assert.deepEqual(resolution([]).unmeasured, []);
  assert.deepEqual(resolution([{ number: 9, body: '- [filed] no Issue named' }]).unmeasured, [9], 'a filed mark names its Issue');
});

test('the CLI adds a resolution line once any PR carries marks (Issue #1468)', () => {
  const file = join(tempDir('review-findings'), 'prs.json');
  writeFileSync(file, JSON.stringify(MARKED));
  const out = execFileSync(process.execPath, [join(ROOT, 'scripts/review-findings.mjs'), file], { encoding: 'utf8' });
  assert.deepEqual(out.trim().split('\n'), ['resolution\t0.6667\tfixed 2, skipped 1, filed 1 (#2029), after merge 1, unmeasured 2 (#1503 #1504)']);
});
