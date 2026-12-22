import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, extname } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const EXPORTERS = ['src', 'bin'];
const READERS = ['src', 'bin', 'test', 'scripts', 'public', 'plugins', 'tools', 'agents'];
const SKIP_DIRS = new Set(['vendor', 'node_modules']);
const TEXT = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.html', '.css', '.yml', '.yaml', '.txt', '.sh']);
const KEPT = new Map();
const RULE = 'every src/ and bin/ export has a reference outside its own file (Issue #2001). Drop the export keyword, or name the importer that reads it by string in KEPT with the reason.';

const walk = (dir, out) => {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name), out); }
    else if (e.isFile() && TEXT.has(extname(e.name))) out.push(join(dir, e.name));
  }
  return out;
};

const bareName = (part) => part.trim().split(/\s+as\s+/).pop().trim();

export function exportsOf(src) {
  const names = [];
  for (const line of src.split('\n')) {
    let m = line.match(/^export\s+(?:default\s+)?(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/);
    if (m) { names.push(m[1]); continue; }
    m = line.match(/^export\s+(?:const|let|var)\s+\{([^}]*)\}\s*=/);
    if (m) { for (const p of m[1].split(',')) if (p.trim()) names.push(bareName(p.split(':').pop())); continue; }
    m = line.match(/^export\s*\{([^}]*)\}/);
    if (m) for (const p of m[1].split(',')) if (p.trim()) names.push(bareName(p));
  }
  return names.filter((n) => n && n !== 'default');
}

export function wordsOf(src) {
  return new Set(src.match(/[A-Za-z0-9_]+/g) || []);
}

export function unusedExports(root = ROOT) {
  const files = new Map();
  for (const d of READERS) for (const abs of walk(join(root, d), [])) {
    files.set(relative(root, abs).split('\\').join('/'), readFileSync(abs, 'utf8'));
  }
  const holders = new Map();
  for (const [file, src] of files) for (const w of wordsOf(src)) {
    const at = holders.get(w);
    if (at) at.push(file); else holders.set(w, [file]);
  }
  const unused = [];
  for (const [file, src] of files) {
    if (!EXPORTERS.some((d) => file.startsWith(`${d}/`)) || !/\.(m?js)$/.test(file)) continue;
    for (const name of new Set(exportsOf(src))) {
      if (!(holders.get(name) || []).some((f) => f !== file)) unused.push(`${file}:${name}`);
    }
  }
  return unused;
}

test('the export scanner reads every declaration form', () => {
  const src = [
    'export function a() {}',
    'export async function b() {}',
    'export function* c() {}',
    'export const d = 1;',
    'export let e;',
    'export class F {}',
    'export const { g, h: i } = obj;',
    'export { j, k as l };',
    "export { m } from './x.js';",
    'export default function n() {}',
    'const notExported = 1;',
    '  export const indented = 1;',
  ].join('\n');
  assert.deepEqual(exportsOf(src), ['a', 'b', 'c', 'd', 'e', 'F', 'g', 'i', 'j', 'l', 'm', 'n']);
});

test('a reference is a whole word', () => {
  assert.ok(wordsOf('const x = mod.$probeWord(a);').has('probeWord'));
  assert.ok(!wordsOf('const probeWords = 1;').has('probeWord'));
});

test('every src and bin export has a reference outside its own file', () => {
  const unused = unusedExports().filter((where) => !KEPT.has(where));
  assert.deepEqual(unused, [], `${RULE}\n${unused.length} export(s) with no outside reference:\n${unused.join('\n')}`);
});

test('every KEPT entry is still an export nothing else names', () => {
  const unused = new Set(unusedExports());
  const stale = [...KEPT.keys()].filter((where) => !unused.has(where));
  assert.deepEqual(stale, [], 'drop these KEPT entries: the export now has an outside reference or is gone');
});
