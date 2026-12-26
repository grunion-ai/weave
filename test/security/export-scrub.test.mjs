import test from 'node:test';
import assert from 'node:assert/strict';
import { read } from '../lib/source.mjs';
import { scrub, scrubRow } from '../../scripts/export-development.mjs';

test('a home directory becomes ~ and an address outside grunion.ai is removed', () => {
  assert.equal(scrub('ran from /Users/kara/Projects/demo/x and /Users/alice/bin/node'), 'ran from ~/Projects/demo/x and ~/bin/node');
  assert.equal(scrub('`/Users/kara`, then /Users/kara/.cache/log'), '`~`, then ~/.cache/log');
  assert.equal(scrub('mail kara@lighthouse.example.com or invite-check@example.invalid'), 'mail <email removed> or <email removed>');
  assert.equal(scrub('weave@grunion.ai, kara@grunion.ai and agent@weave stay; so does core@1.4.0'), 'weave@grunion.ai, kara@grunion.ai and agent@weave stay; so does core@1.4.0');
  assert.equal(scrub('/home/kara/x and /Users/ alone'), '/home/kara/x and /Users/ alone');
});

test('scrubRow cleans every string field and every name in a relation list', () => {
  const row = scrubRow({
    name: 'Error: log at /Users/kara/.cache/demo/logs/run-1.log',
    status: 'Open',
    symptom: ['Error', 'from /Users/kara/bin'],
    fixes: ['Issue about a@b.co'],
    description: 'Filed by kara@lighthouse.example.com from /Users/kara/Projects/sample.',
  });
  assert.deepEqual(row, {
    name: 'Error: log at ~/.cache/demo/logs/run-1.log',
    status: 'Open',
    symptom: ['Error', 'from ~/bin'],
    fixes: ['Issue about <email removed>'],
    description: 'Filed by <email removed> from ~/Projects/sample.',
  });
});

test('the shipped export carries no home directory and no address outside grunion.ai', () => {
  const text = read('docs/development.json');
  assert.equal((text.match(/\/Users\//g) ?? []).length, 0, 'docs/development.json names a /Users/ path');
  const foreign = [...text.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi)].map((m) => m[0]).filter((a) => !a.toLowerCase().endsWith('@grunion.ai'));
  assert.deepEqual([...new Set(foreign)], [], 'docs/development.json carries a personal address');
});
