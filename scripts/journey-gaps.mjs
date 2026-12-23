#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTES, STATES } from '../test/lib/states.mjs';

const ID_AFTER = new Set(['table', 'entity', 'space', 'view', 'f']);
const ID_LIKE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+|[0-9a-f]{12,})$/i;

export function normalise(url) {
  const u = new URL(url, 'http://x');
  const hash = u.hash.startsWith('#/') ? new URL(u.hash.slice(1), 'http://x') : null;
  const at = hash ?? u;
  const parts = at.pathname.split('/').filter(Boolean);
  if (!hash && parts[0] === 'w') parts.splice(0, 2);
  const path = parts.map((p, i) => (ID_AFTER.has(parts[i - 1]) || ID_LIKE.test(p) ? ':id' : p));
  return `/${path.join('/')}${at.searchParams.has('e') ? '?e=:id' : ''}`;
}

const collapse = (steps) => steps.filter((s, i) => s !== steps[i - 1]);
const within = (run, path) => path.some((_, i) => run.every((s, k) => path[i + k] === s));

export function gaps(paths, catalog) {
  const known = catalog.map((c) => collapse(c.path));
  const tally = new Map();
  for (const { steps, count } of paths) {
    const run = collapse(steps.map(normalise));
    if (known.some((path) => within(run, path))) continue;
    const key = run.join('\n');
    tally.set(key, (tally.get(key) ?? 0) + count);
  }
  return [...tally].map(([key, count]) => ({ steps: key.split('\n'), count })).sort((a, b) => b.count - a.count);
}

const PLACEHOLDER = new Proxy(() => {}, {
  get: (_, key) => (key === Symbol.toPrimitive ? () => ':id' : key === 'base' ? '' : PLACEHOLDER),
});

export function catalogPaths(states) {
  const out = [];
  for (const s of states) {
    if (s.path) out.push({ name: s.name, path: s.path });
    else if (ROUTES[s.route]) for (const cell of ['desktop', 'phone']) out.push({ name: s.name, path: [normalise(ROUTES[s.route].url(PLACEHOLDER, cell))] });
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  for (const g of gaps(paths, catalogPaths(STATES))) console.log(`${g.count}\t${g.steps.join(' > ')}`);
}
