import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const DIR = dirname(fileURLToPath(import.meta.url));
const suites = readdirSync(DIR).filter((f) => f.endsWith('.test.mjs'))
  .map((f) => [f, readFileSync(join(DIR, f), 'utf8')]);

test('every suite that needs a browser gets it from the shared harness', () => {
  const drivers = suites.filter(([f, src]) => f.endsWith('-browser.test.mjs') || /\bbrowser\.newPage\(|chromium\.launch\(/.test(src));
  assert.ok(drivers.length >= 20, `the browser suites are found (${drivers.length})`);
  for (const [f, src] of drivers) {
    assert.ok(src.includes("from './lib/browser.mjs'"), `${f} must import the harness`);
    assert.ok(!src.includes("import('playwright')"), `${f} must not import playwright itself; engineOf() launches an extra engine through the harness, so WEAVE_CPU_THROTTLE reaches it and the suite closes it (Issue #711)`);
    assert.ok(!/startServer\(/.test(src), `${f} must not start its own server; launch() does`);
  }
});

test('a required engine that will not launch throws, naming the engine and keeping the cause (Issue #1451)', async () => {
  const { launchEngine } = await import('./lib/browser.mjs');
  const cause = new Error("Executable doesn't exist at /ms-playwright/webkit-2203/pw_run.sh");
  const thrown = await launchEngine({ webkit: { launch: () => Promise.reject(cause) } }, 'webkit').then(() => null, (e) => e);
  assert.ok(thrown, 'a launch failure is an error, not a null the caller can quietly drop');
  assert.match(thrown.message, /webkit/, 'the message names the engine that did not come up');
  assert.equal(thrown.cause, cause, 'the original launch error survives, so the log says why');
  const absent = await launchEngine({}, 'webkit').then(() => null, (e) => e);
  assert.match(absent?.message ?? '', /webkit/, 'an engine playwright does not carry fails the same way');
});

test('no browser suite registers fewer cases when an engine will not launch (Issue #1451)', () => {
  const silent = suites.flatMap(([f, src]) => [...src.matchAll(/const (\w+) = await engineOf\([^)]*\);\s*\n\s*if \(\1[\s&)]/g)]
    .map((m) => `${f}: ${m[0].split('\n').pop().trim()}`));
  assert.deepEqual(silent, [], 'engineOf throws when a required engine cannot launch; a suite that still guards on its result registers fewer cases instead of going red');
});

test('no browser suite hands the phone cell the desktop engine or skips it when the handset will not launch (Issue #1935)', () => {
  const fallbacks = suites.flatMap(([f, src]) => [...src.matchAll(/\?\? (?:s\.)?browser\b|\? CELLS\.phone\.engine : CELLS\.desktop\.engine|!handset\) return t\.skip/g)]
    .map((m) => `${f}: ${m[0]}`));
  assert.deepEqual(fallbacks, [], 'engineOf throws when the handset engine cannot launch, so a desktop fallback or a skip on its result is dead code that reads as a live path');
});

test('the budget and flicker suites look the handset up inside the phone case, so a refused handset leaves the desktop cell running (Issue #1935)', () => {
  for (const f of ['render-budget-browser.test.mjs', 'click-budget-browser.test.mjs', 'feedback-budget-browser.test.mjs', 'flicker-gate-browser.test.mjs']) {
    const src = suites.find(([name]) => name === f)?.[1] ?? '';
    assert.match(src, /journeyCells\(/, `${f} builds its cells with journeyCells`);
    assert.doesNotMatch(src, /^\s*const \w+ = await engineOf\(/m, `${f} launches no engine at load`);
  }
});

test('the harness itself skips cleanly without playwright and closes what it opened', () => {
  const src = readFileSync(join(DIR, 'lib/browser.mjs'), 'utf8');
  assert.match(src, /skip: 'playwright not installed'/, 'a missing playwright is a skip, not a failure');
  assert.match(src, /test\.after\([^]*?browser\?\.close\(\)[^]*?server\?\.close\(\)/, 'browser and server close after the suite');
  assert.match(src, /port: 0/, 'every suite gets a free port');
});

test('a route handler whose context closes mid-flight leaves the suite green, and a real fault still reds it by name (Issue #2053)', async () => {
  const { whileOpen } = await import('./lib/browser.mjs');
  const seen = [];
  const passed = await whileOpen((route, request) => { seen.push([route, request]); return 'answered'; })('r', 'q');
  assert.deepEqual([passed, seen], ['answered', [['r', 'q']]], 'the wrapper hands the handler its route and request and returns what it answers');
  for (const message of ['apiResponse.json: Response has been disposed', 'route.fulfill: Target page, context or browser has been closed', 'Request context disposed']) {
    assert.equal(await whileOpen(() => Promise.reject(new Error(message)))('r', 'q'), undefined, `the teardown race is swallowed: ${message}`);
  }
  const real = new Error('the fixture answered 500');
  const thrown = await whileOpen(() => Promise.reject(real))('r', 'q').then(() => null, (e) => e);
  assert.equal(thrown, real, 'an error that is not the teardown race still reaches the runner, so it reds the case that caused it');
});
