import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const SHOT = /\.screenshot\(/;
const PATH = /\bpath:\s*(`[^`]*`|'[^']*'|"[^"]*"|[^,})]+)/;
const ENV_BOUND = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;\n]*process\.env/g;
const HEAD = /^`\$\{\s*([A-Za-z_$][\w$]*)\s*\}/;

export function envRootedNames(source) {
  return new Set([...source.matchAll(ENV_BOUND)].map((m) => m[1]));
}

export function unrootedShotPaths(source) {
  const names = envRootedNames(source);
  const found = [];
  source.split('\n').forEach((line, i) => {
    if (!SHOT.test(line)) return;
    const m = line.match(PATH);
    if (!m) return;
    const expr = m[1].trim();
    if (expr.includes('process.env')) return;
    const head = expr.match(HEAD);
    if (head && names.has(head[1])) return;
    found.push(`${i + 1}: ${expr}`);
  });
  return found;
}

test('a screenshot path rooted in an environment variable passes the scan', () => {
  assert.deepEqual(unrootedShotPaths('await page.screenshot({ path: `${process.env.WEAVE_SHOTS}/a.png` });'), []);
  assert.deepEqual(unrootedShotPaths([
    'const shots = process.env.WEAVE_SHOT_DIR;',
    'if (shots) await page.screenshot({ path: `${shots}/b.png` });',
  ].join('\n')), []);
  assert.deepEqual(unrootedShotPaths('const buf = await page.screenshot({ animations: \'disabled\' });'), []);
});

test('a screenshot path hardcoded outside an environment variable fails the scan', () => {
  assert.deepEqual(unrootedShotPaths('await p.screenshot({ path: `/tmp/weave-status-${theme}.png`, fullPage: true });'), ['1: `/tmp/weave-status-${theme}.png`']);
  assert.deepEqual(unrootedShotPaths([
    'const shots = someOtherSource();',
    'await page.screenshot({ path: `${shots}/c.png` });',
  ].join('\n')), ['2: `${shots}/c.png`']);
});

test('no browser suite writes a screenshot that no run asked for', () => {
  const files = readdirSync('test').filter((f) => f.endsWith('-browser.test.mjs'));
  assert.ok(files.length > 10, 'the scan found the browser suites');
  const hits = files.flatMap((f) => unrootedShotPaths(readFileSync(`test/${f}`, 'utf8')).map((h) => `test/${f}:${h}`));
  assert.deepEqual(hits, [], `a browser suite captures a screenshot on every shard and nothing reads it; root the path in WEAVE_SHOTS or WEAVE_SHOT_DIR, or drop the call:\n${hits.join('\n')}`);
});
