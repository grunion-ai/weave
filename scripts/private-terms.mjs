#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const ARTICLE = { table: 'Wiki/Article', name: 'Private terms' };
const EXPORT_ONLY = /^export:\s*/;
const UNREAD = /^(?:public\/vendor|src\/vendor|test\/vendor)\/|^CHANGELOG\.md$/;

export function parseTerms(markdown) {
  const blocks = [...String(markdown ?? '').matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]);
  if (blocks.length > 1) throw new Error(`The ${ARTICLE.name} article holds ${blocks.length} fenced blocks. Keep every term in one.`);
  const terms = (blocks[0] ?? '').split('\n').map((l) => l.trim()).filter(Boolean).map((line, i) => {
    const source = line.replace(EXPORT_ONLY, '').replace(/ +/g, '\\s+');
    try {
      const probe = new RegExp(source, 'i');
      if (probe.test('')) throw new Error('empty match');
    } catch {
      throw new Error(`Private term ${i + 1} is not a usable pattern. Correct that line in the ${ARTICLE.name} article.`);
    }
    return { number: i + 1, source, exportOnly: EXPORT_ONLY.test(line) };
  });
  if (!terms.length) throw new Error(`The ${ARTICLE.name} article lists no terms. Write one pattern per line in a fenced block.`);
  return terms;
}

export const redact = (text, terms) => terms.reduce((s, t) => s.replace(new RegExp(t.source, 'gi'), '<private>'), String(text));

export function findTerms(files, terms) {
  const live = terms.filter((t) => !t.exportOnly).map((t) => ({ number: t.number, pattern: new RegExp(t.source, 'gi') }));
  return files.flatMap(({ path, text }) => live.flatMap(({ number, pattern }) => {
    const lines = [...text.matchAll(pattern)].map((m) => text.slice(0, m.index).split('\n').length);
    if (path.search(pattern) >= 0) lines.unshift(0);
    return [...new Set(lines)].map((line) => ({ path: redact(path, terms), line, term: number }));
  }));
}

const outage = (message) => Object.assign(new Error(message), { outage: true });

export async function fetchTerms(base, token, { fetchImpl = fetch, timeoutMs = 30_000 } = {}) {
  const url = new URL(base);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Unsafe tracker URL');
  if (token && !/^[\x21-\x7e]+$/.test(token)) throw new Error('The tracker token holds a space or a line break');
  const res = await fetchImpl(`${url.href.replace(/\/+$/, '')}/api/tables/${encodeURIComponent(ARTICLE.table)}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ where: [['Name', '=', ARTICLE.name]], limit: 2 }),
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  }).catch(() => { throw outage('The tracker did not answer'); });
  if (res.status >= 500) throw outage(`The tracker answered ${res.status}`);
  if (!res.ok) throw new Error(`The tracker answered ${res.status} for the ${ARTICLE.name} article`);
  const { items = [] } = await res.json().catch(() => { throw outage('The tracker sent no readable answer'); });
  if (items.length !== 1) throw new Error(`The tracker holds ${items.length} articles named ${ARTICLE.name}; it needs exactly one`);
  return parseTerms(items[0].docs?.Description);
}

export function trackedFiles(root) {
  return execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0')
    .filter((path) => path && !UNREAD.test(path))
    .flatMap((path) => {
      let bytes;
      try { bytes = readFileSync(resolve(root, path)); } catch { return []; }
      return [{ path, text: bytes.subarray(0, 8000).includes(0) ? '' : bytes.toString('utf8') }];
    });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: opts } = parseArgs({ options: { from: { type: 'string' }, 'token-env': { type: 'string' }, terms: { type: 'string' }, root: { type: 'string', default: '.' } } });
  const token = opts['token-env'] ? process.env[opts['token-env']] : null;
  let terms = null;
  if (opts['token-env'] && !token) console.log('::notice::Private terms not checked: this run holds no tracker token.');
  else {
    try { terms = opts.terms ? parseTerms(readFileSync(opts.terms, 'utf8')) : await fetchTerms(opts.from, token); }
    catch (err) {
      console.log(`::${err.outage ? 'warning' : 'error'}::Private terms not checked: ${err.message}`);
      process.exitCode = err.outage ? 0 : 1;
    }
  }
  if (terms) {
    const hits = findTerms(trackedFiles(opts.root), terms);
    for (const h of hits) console.log(`${h.path}:${h.line} matches private term ${h.term}`);
    console.log(hits.length
      ? `${hits.length} private match(es). Read the numbered line of the ${ARTICLE.name} article on the tracker and use invented data instead.`
      : `private terms: pass (${terms.length} terms)`);
    process.exitCode = hits.length ? 1 : 0;
  }
}
