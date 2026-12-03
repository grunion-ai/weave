import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const DESIGN = read('DESIGN.md');
const DEV = read('DEVELOPMENT.md');

const frontMatter = DESIGN.match(/^---\n([\s\S]*?)\n---\n/)[1];
const field = (key) => frontMatter.match(new RegExp(`^${key}: (.*)$`, 'm'))?.[1] ?? '';
const headings = DESIGN.split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => l.replace(/^#+ /, ''));
const overview = DESIGN.slice(DESIGN.indexOf('\n## Overview\n') + 1).split(/\n## /)[0];

test('DESIGN.md names itself the product-wide design record, not the status page (Issue #1594)', () => {
  assert.doesNotMatch(field('name'), /status/i, `front matter name: ${field('name')}`);
  assert.doesNotMatch(field('description'), /status surface/i, `front matter description: ${field('description')}`);
  const title = headings[0];
  assert.match(title, /^Design System: /, `title: ${title}`);
  assert.doesNotMatch(title, /status/i, `title: ${title}`);
  assert.match(overview, /`brand\/README\.md`/, 'the Overview points to the brand kit');
  assert.doesNotMatch(overview, /captures the implemented `\/status` surface/, 'the Overview is not scoped to the status page');
  for (const rule of ['Text', 'Corners', 'Spacing', 'Buttons', 'Elevation & Depth']) {
    assert.ok(overview.includes(rule), `the Overview names the product-wide section ${rule}`);
  }
});

test('every DESIGN.md section DEVELOPMENT.md cites is a heading in DESIGN.md (Issue #1594)', () => {
  const cited = [
    ...[...DEV.matchAll(/\(DESIGN\.md, ([^)]+)\)/g)].map((m) => m[1]),
    ...[...DEV.matchAll(/`DESIGN\.md` under (\w+)/g)].map((m) => m[1]),
  ];
  assert.ok(cited.length >= 5, `DEVELOPMENT.md cites ${cited.length} DESIGN.md sections`);
  for (const name of new Set(cited)) assert.ok(headings.includes(name), `DEVELOPMENT.md cites DESIGN.md section ${name}, which is no heading there`);
});
