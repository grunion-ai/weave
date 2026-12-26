import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './lib/temp.mjs';
import { read } from './lib/source.mjs';
import { parseTerms, redact, findTerms, fetchTerms } from '../scripts/private-terms.mjs';

const LIST = 'Terms the public repo never holds.\n\n```\nAcme Rocketry\nexport: \\borbit\\b\nrocket-ops\n```\n';
const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'private-terms.mjs');

test('the article\'s fenced block holds one pattern per line, and export: limits a line to the export', () => {
  assert.deepEqual(parseTerms(LIST), [
    { number: 1, source: 'Acme\\s+Rocketry', exportOnly: false },
    { number: 2, source: '\\borbit\\b', exportOnly: true },
    { number: 3, source: 'rocket-ops', exportOnly: false },
  ]);
});

test('an empty list, a broken pattern and a pattern that matches nothing at all are refused without printing the pattern', () => {
  assert.throws(() => parseTerms(''), /lists no terms/);
  assert.throws(() => parseTerms('```\n```'), /lists no terms/);
  for (const bad of ['secretword(', 'secretword|', '(secretword)?']) {
    assert.throws(() => parseTerms(`\`\`\`\n${bad}\n\`\`\``), (e) => /Private term 1 is not a usable pattern/.test(e.message) && !e.message.includes('secretword'));
  }
});

test('a second fenced block is refused, so no term goes unread', () => {
  assert.throws(() => parseTerms(`${LIST}\n\`\`\`\nmore\n\`\`\``), /holds 2 fenced blocks/);
});

test('redact replaces every match in any case, export-only terms included', () => {
  assert.equal(redact('ACME rocketry and acme Rocketry in orbit, not orbital', parseTerms(LIST)), '<private> and <private> in <private>, not orbital');
});

test('a match reports its file, line and term number, and never the text', () => {
  const hits = findTerms([
    { path: 'test/a.test.mjs', text: 'one\nfrom acme rocketry\nin orbit' },
    { path: 'docs/rocket-ops.md', text: 'clean' },
  ], parseTerms(LIST));
  assert.deepEqual(hits, [{ path: 'test/a.test.mjs', line: 2, term: 1 }, { path: 'docs/<private>.md', line: 0, term: 3 }]);
});

test('a name wrapped over two lines is found on the line where it starts', () => {
  assert.deepEqual(findTerms([{ path: 'a.md', text: 'one\nfrom Acme\nRocketry' }], parseTerms(LIST)), [{ path: 'a.md', line: 2, term: 1 }]);
});

test('the list is read from the tracker with a token and refused over plain http elsewhere', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push([url, init.headers.Authorization, JSON.parse(init.body).where]); return { ok: true, json: async () => ({ items: [{ docs: { Description: LIST } }] }) }; };
  assert.equal((await fetchTerms('https://tracker.example.com/w/weave/', 'fixture-token', { fetchImpl })).length, 3);
  assert.deepEqual(seen, [['https://tracker.example.com/w/weave/api/tables/Wiki%2FArticle/query', 'Bearer fixture-token', [['Name', '=', 'Private terms']]]]);
  await assert.rejects(fetchTerms('http://tracker.example.com/w/weave', 'fixture-token', { fetchImpl }), /Unsafe tracker URL/);
  await assert.rejects(fetchTerms('https://tracker.example.com/w/weave', 'x', { fetchImpl: async () => ({ ok: true, json: async () => ({ items: [] }) }) }), /needs exactly one/);
  await assert.rejects(fetchTerms('https://tracker.example.com/w/weave', 'x', { fetchImpl: async () => ({ ok: false, status: 503 }) }), (e) => e.outage && /answered 503/.test(e.message));
  await assert.rejects(fetchTerms('https://tracker.example.com/w/weave', 'x', { fetchImpl: async () => ({ ok: false, status: 401 }) }), (e) => !e.outage && /answered 401/.test(e.message));
  await assert.rejects(fetchTerms('https://tracker.example.com/w/weave', 'abc\ndef', { fetchImpl }), (e) => !e.message.includes('abc'));
});

function repo(files) {
  const root = tempDir('private-terms-');
  for (const [path, text] of Object.entries(files)) { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); }
  spawnSync('git', ['init', '-q'], { cwd: root, timeout: 60_000 });
  spawnSync('git', ['add', '.'], { cwd: root, timeout: 60_000 });
  return root;
}

test('the command fails on a match, prints no private text, and skips vendored files and past release notes', () => {
  const terms = join(tempDir('private-list-'), 'terms.md');
  writeFileSync(terms, LIST);
  const run = (root) => spawnSync(process.execPath, [SCRIPT, '--terms', terms, '--root', root], { encoding: 'utf8', timeout: 60_000 });
  const dirty = run(repo({ 'test/a.mjs': 'x\nAcme Rocketry\n', 'CHANGELOG.md': 'Acme Rocketry', 'public/vendor/a.js': 'Acme Rocketry' }));
  assert.equal(dirty.status, 1);
  assert.match(dirty.stdout, /^test\/a\.mjs:2 matches private term 1$/m);
  assert.match(dirty.stdout, /^1 private match/m);
  assert.doesNotMatch(dirty.stdout + dirty.stderr, /rocketry/i);
  const clean = run(repo({ 'test/a.mjs': 'in orbit\n' }));
  assert.equal(clean.status, 0);
  assert.match(clean.stdout, /private terms: pass \(3 terms\)/);
});

test('with no token or no tracker the command says it did not check and passes, so an outage cannot stop a fix', async (t) => {
  const root = repo({ 'a.txt': 'x' });
  const none = spawnSync(process.execPath, [SCRIPT, '--from', 'https://tracker.example.com', '--token-env', 'NO_SUCH_TOKEN', '--root', root], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(none.status, 0);
  assert.match(none.stdout, /::notice::Private terms not checked: this run holds no tracker token/);
  const server = createServer((_, res) => { res.statusCode = 503; res.end(); }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const down = spawn(process.execPath, [SCRIPT, '--from', `http://127.0.0.1:${server.address().port}`, '--token-env', 'FIXTURE_TOKEN', '--root', root], { env: { ...process.env, FIXTURE_TOKEN: 'fixture' }, timeout: 60_000 });
  let out = '';
  down.stdout.on('data', (d) => { out += d; });
  const [code] = await once(down, 'exit');
  assert.equal(code, 0);
  assert.match(out, /::warning::Private terms not checked: The tracker answered 503/);
});

test('a refused token or an unusable list fails the command, since that is no outage', async (t) => {
  const root = repo({ 'a.txt': 'x' });
  const list = join(root, 'empty.md');
  writeFileSync(list, 'no block');
  const empty = spawnSync(process.execPath, [SCRIPT, '--terms', list, '--root', root], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(empty.status, 1);
  assert.match(empty.stdout, /::error::Private terms not checked: .*lists no terms/);
  const server = createServer((_, res) => { res.statusCode = 401; res.end(); }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const refused = spawn(process.execPath, [SCRIPT, '--from', `http://127.0.0.1:${server.address().port}`, '--token-env', 'FIXTURE_TOKEN', '--root', root], { env: { ...process.env, FIXTURE_TOKEN: 'fixture' }, timeout: 60_000 });
  const [code] = await once(refused, 'exit');
  assert.equal(code, 1);
});

test('the required security scan runs the check, and only that step holds the tracker token', () => {
  const flow = read('.github/workflows/security.yml');
  assert.match(flow, /- name: private terms\n        env:\n          WEAVE_TRACKER_TOKEN: \$\{\{ secrets\.WEAVE_TRACKER_TOKEN \}\}\n        run: node scripts\/private-terms\.mjs --from https:\/\/weave\.grunion\.ai\/w\/weave --token-env WEAVE_TRACKER_TOKEN\n/);
  assert.equal(flow.match(/secrets\.WEAVE_TRACKER_TOKEN/g).length, 1);
  assert.doesNotMatch(flow, /pull_request_target/);
});

