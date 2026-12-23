import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const TEST = import.meta.dirname;
const BODY = /\btest(?:\.skip)?\(/g;
const SKIPPED_BUILD = /signIn\([^)]*'bypass'\)|\/start\?setup=skip|go\((?:p|q|owner), 'skip'\)/g;
const LANDING = /waitForURL\(|landed\(/g;
const WORKSPACE_URL = /^[^;]{0,120}?(?:\\\/|\/)w(?:\\\/|\/)/;
const ANSWERED = /built\(|builds\(|step\((?:p|q|owner), '(?:agent|done)'\)/;

function unansweredLandings(src) {
  const bounds = [...[...src.matchAll(BODY)].map((m) => m.index), src.length];
  const misses = [];
  for (let i = 0; i < bounds.length - 1; i += 1) {
    const body = src.slice(bounds[i], bounds[i + 1]);
    const triggers = [...body.matchAll(SKIPPED_BUILD)];
    if (!triggers.length) continue;
    for (const landing of body.matchAll(LANDING)) {
      if (landing[0] === 'waitForURL(' && !WORKSPACE_URL.test(body.slice(landing.index + landing[0].length))) continue;
      const started = triggers.filter((t) => t.index < landing.index).at(-1);
      if (!started) continue;
      if (ANSWERED.test(body.slice(0, started.index)) || ANSWERED.test(body.slice(started.index, landing.index))) continue;
      misses.push(src.slice(0, bounds[i] + landing.index).split('\n').length);
    }
  }
  return misses;
}

test('the guard flags a workspace landing wait that shares its window with a build nobody waited for', () => {
  assert.deepEqual(unansweredLandings("test('a', async () => {\n  await signIn(p, h, 'bypass');\n  await p.waitForURL(/\\/w\\/a\\/$/);\n});"), [3]);
  assert.deepEqual(unansweredLandings("test('a', async () => {\n  await builds(p, () => signIn(p, h, 'bypass'));\n  await p.waitForURL(/\\/w\\/a\\/$/);\n});"), []);
  assert.deepEqual(unansweredLandings("test('a', async () => {\n  await go(p, 'skip');\n  await landed(p, 'a');\n});"), [3]);
  assert.deepEqual(unansweredLandings("test('a', async () => {\n  await step(p, 'agent');\n  await go(p, 'skip');\n  await p.waitForURL(/\\/w\\/a\\/$/);\n});"), []);
  assert.deepEqual(unansweredLandings("test('a', async () => {\n  await p.goto(`${h.base}/start?setup=skip`);\n  await p.waitForURL(`${h.base}/start?pick=1`);\n});"), []);
});

test('every browser test waits for the build answer before it judges the workspace landing (Issue #1488)', () => {
  const misses = readdirSync(TEST).filter((f) => f.endsWith('-browser.test.mjs'))
    .flatMap((f) => unansweredLandings(readFileSync(join(TEST, f), 'utf8')).map((line) => `${f}:${line}`));
  assert.deepEqual(misses, []);
});
