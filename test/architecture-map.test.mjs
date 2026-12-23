import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, 'docs', 'architecture');

const spec = JSON.parse(readFileSync(join(DIR, 'weave.architecture.json'), 'utf8'));
const html = readFileSync(join(DIR, 'weave.architecture.html'), 'utf8');
const sources = spec.components.flatMap((c, i) =>
  (c.sources ?? []).map((s, j) => ({ id: c.id, pointer: `/components/${i}/sources/${j}`, ...s })),
);

const lineCount = (path) => {
  const lines = readFileSync(join(ROOT, path), 'utf8').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.length;
};

const embedded = (id) => {
  const m = html.match(new RegExp(`<script id="${id}" type="application/json">([\\s\\S]*?)</script>`));
  assert.ok(m, `the HTML carries no #${id} block: re-render with node scripts/architecture.mjs`);
  return JSON.parse(m[1]);
};

test('the map is pinned to a commit in this repository', () => {
  const { url, revision } = spec.meta.repository;
  assert.equal(url, 'https://github.com/grunion-ai/weave');
  assert.match(revision, /^[0-9a-f]{40}$/);
  for (const ref of ['HEAD', 'origin/main']) {
    assert.doesNotThrow(
      () => execFileSync('git', ['-C', ROOT, 'merge-base', '--is-ancestor', revision, ref], { stdio: 'ignore' }),
      `pinned revision ${revision} is not an ancestor of ${ref}: run git fetch origin main, or re-pin with node scripts/architecture.mjs`,
    );
  }
});

test('every cited source file still exists', () => {
  assert.ok(sources.length > 0);
  const missing = sources.filter((s) => !existsSync(join(ROOT, s.path))).map((s) => `${s.id}: ${s.path}`);
  assert.deepEqual(missing, [], 'the map cites files that moved or were deleted: update the map and re-pin');
});

test('every cited line is inside its file', () => {
  const cited = sources.filter((s) => s.line !== undefined);
  assert.ok(cited.length > 0);
  const stranded = cited
    .filter((s) => existsSync(join(ROOT, s.path)) && s.line > lineCount(s.path))
    .map((s) => `${s.pointer} ${s.path}:${s.line} past line ${lineCount(s.path)} (${s.label})`);
  assert.deepEqual(stranded, [], 'the map cites lines past the end of their files: move each citation to the line the code sits on now and re-pin');
});

test('every runtime module is named in the map', () => {
  const text = JSON.stringify(spec);
  const modules = [
    ...readdirSync(join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => `src/${f}`),
    ...readdirSync(join(ROOT, 'bin')).filter((f) => f.endsWith('.js')).map((f) => `bin/${f}`),
  ];
  const unnamed = modules.filter((m) => !text.includes(m));
  assert.deepEqual(unnamed, [], 'new modules need a place on the map (a component source or a card line)');
});

test('the HTML was rendered by the archify version the map pins (Issue #1936)', () => {
  const { version } = JSON.parse(readFileSync(join(DIR, 'archify.json'), 'utf8'));
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.match(html, new RegExp(`<meta name="generator" content="archify ${version.replaceAll('.', '\\.')}">`));
});

test('no component sits wholly inside a boundary that does not wrap it (Issue #1936)', () => {
  const box = (c) => ({ x0: c.pos[0], y0: c.pos[1], x1: c.pos[0] + c.size[0], y1: c.pos[1] + c.size[1] });
  const byId = new Map(spec.components.map((c) => [c.id, box(c)]));
  const swallowed = spec.boundaries.flatMap((b) => {
    const members = b.wraps.map((id) => byId.get(id));
    const frame = {
      x0: Math.min(...members.map((m) => m.x0)),
      y0: Math.min(...members.map((m) => m.y0)),
      x1: Math.max(...members.map((m) => m.x1)),
      y1: Math.max(...members.map((m) => m.y1)),
    };
    return spec.components
      .filter((c) => !b.wraps.includes(c.id))
      .filter((c) => {
        const r = byId.get(c.id);
        return r.x0 >= frame.x0 && r.y0 >= frame.y0 && r.x1 <= frame.x1 && r.y1 <= frame.y1;
      })
      .map((c) => `${c.id} inside ${b.label}`);
  });
  assert.deepEqual(swallowed, []);
});

test('the HTML was rendered from the JSON beside it', () => {
  assert.match(html, /<meta name="generator" content="archify [\d.]+">/);
  assert.ok(html.includes(`<title>${spec.meta.title} Diagram</title>`), 'HTML title differs from meta.title');
  const evidence = embedded('archify-source-evidence-data');
  assert.equal(evidence.verified, true);
  assert.equal(evidence.repository.revision, spec.meta.repository.revision, 'HTML is pinned to a different revision');
  const cite = (id, s) => `${id} ${s.path}:${s.line ?? ''}`;
  const rendered = Object.entries(evidence.nodes).flatMap(([id, list]) => list.map((s) => cite(id, s)));
  assert.deepEqual(rendered.sort(), sources.map((s) => cite(s.id, s)).sort(), 'HTML cites different sources');
  assert.equal(spec.meta.views, undefined, 'archify 3 renders no guided views, so meta.views would sit in the JSON unseen');
  for (const c of spec.components) assert.ok(html.includes(`<title>${c.label} · `), `HTML has no node for ${c.id}`);
});
