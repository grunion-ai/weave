import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { JOURNEYS, cellsOf } from './lib/journeys.mjs';
import { clickKey, unexplainedRaises } from './lib/clicks.mjs';
import { BUDGET_FILE, LEDGER, PLATFORMS, judgeRenders } from './lib/renders.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const budget = JSON.parse(readFileSync(resolve(ROOT, BUDGET_FILE), 'utf8'));

const file = (renders, rest) => ({ renders, raised: {}, platform: {}, ...rest });

test('a render count at or under its budget passes; a median between counts rounds up', () => {
  assert.equal(judgeRenders('edit-cell|desktop', 6, file({ 'edit-cell|desktop': 6 }), 'linux'), null);
  assert.match(judgeRenders('edit-cell|desktop', 6.5, file({ 'edit-cell|desktop': 6 }), 'linux'), /rendered in 7 frames on linux, budget 6/);
});

test('a count over its budget names the way to merge it; a missing budget or count says what to do', () => {
  const why = judgeRenders('open-row|desktop', 40, file({ 'open-row|desktop': 30 }), 'linux');
  assert.match(why, /raised\["open-row\|desktop"\]/);
  assert.match(why, /test\/render-budget\.json/);
  assert.match(judgeRenders('new-thing|phone', 4, file({})), /add "new-thing\|phone": 4/);
  assert.match(judgeRenders('edit-cell|desktop', null, file({ 'edit-cell|desktop': 6 })), /no render count/);
});

test('a platform entry judges that platform and leaves every other one on the Linux budget (Issue #1089)', () => {
  const held = file({ 'type-doc|phone': 14 }, { platform: { 'darwin|type-doc|phone': 55 } });
  assert.equal(judgeRenders('type-doc|phone', 42, held, 'darwin'), null);
  assert.match(judgeRenders('type-doc|phone', 56, held, 'darwin'), /rendered in 56 frames on darwin, budget 55/);
  assert.match(judgeRenders('type-doc|phone', 15, held, 'linux'), /rendered in 15 frames on linux, budget 14/);
});

test('a count over a platform entry names that entry to raise, not the Linux one (Issue #1089)', () => {
  const held = file({ 'type-doc|phone': 14 }, { platform: { 'darwin|type-doc|phone': 55 } });
  const why = judgeRenders('type-doc|phone', 56, held, 'darwin');
  assert.match(why, /raise platform\["darwin\|type-doc\|phone"\]/);
  assert.match(why, /raised\["darwin\|type-doc\|phone"\]/);
});

test('the budget file covers every journey cell, and nothing else', () => {
  const want = JOURNEYS.flatMap((j) => cellsOf(j).map((c) => clickKey(j.name, c))).sort();
  assert.deepEqual(Object.keys(budget.renders).sort(), want);
  assert.ok(Object.values(budget.renders).every((n) => Number.isInteger(n) && n > 0));
  for (const k of Object.keys(budget.raised)) assert.ok(k in budget.renders || k in budget.platform, `raised["${k}"] names no journey`);
});

test('every platform entry names a platform and a journey cell, and carries its reason (Issue #1089)', () => {
  for (const [k, n] of Object.entries(budget.platform)) {
    const cut = k.indexOf('|');
    const platform = k.slice(0, cut);
    const key = k.slice(cut + 1);
    assert.ok(PLATFORMS.includes(platform), `platform["${k}"]: open the key with one of ${PLATFORMS.join(', ')}`);
    assert.ok(key in budget.renders, `platform["${k}"] names no journey cell`);
    assert.ok(Number.isInteger(n) && n > 0, `platform["${k}"] holds ${n}, not a count`);
    assert.ok(String(budget.raised[k] ?? '').trim(), `platform["${k}"] has no reason: write one under raised["${k}"]`);
  }
});

const budgetAt = (rev) => { try { return JSON.parse(execFileSync('git', ['show', `${rev}:${BUDGET_FILE}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return null; } };

test('this change raises no render budget without a reason (Issue #1042)', () => {
  assert.deepEqual(unexplainedRaises(budgetAt('HEAD^1'), budget, LEDGER), []);
  assert.deepEqual(unexplainedRaises(budgetAt('HEAD^1'), budget, { field: 'platform', unit: 'renders' }), []);
});
