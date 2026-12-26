import test from 'node:test';
import assert from 'node:assert/strict';
import { read } from '../lib/source.mjs';
import { buildManifest, scrub, scrubRow } from '../../scripts/export-development.mjs';
import { parseTerms } from '../../scripts/private-terms.mjs';

test('a home directory becomes ~ and an address outside grunion.ai is removed', () => {
  assert.equal(scrub('ran from /Users/kyle/Documents/weave-wt/x and /Users/alice/bin/node'), 'ran from ~/Documents/weave-wt/x and ~/bin/node');
  assert.equal(scrub('`/Users/kyle`, then /Users/kyle/.gerrit/log'), '`~`, then ~/.gerrit/log');
  assert.equal(scrub('mail kyle@undersight.ai or invite-check@example.invalid'), 'mail <email removed> or <email removed>');
  assert.equal(scrub('weave@grunion.ai, kyle@grunion.ai and agent@weave stay; so does core@1.4.0'), 'weave@grunion.ai, kyle@grunion.ai and agent@weave stay; so does core@1.4.0');
  assert.equal(scrub('/home/kyle/x and /Users/ alone'), '/home/kyle/x and /Users/ alone');
});

test('scrubRow cleans every string field and every name in a relation list', () => {
  const row = scrubRow({
    name: 'Error: log at /Users/kyle/.gerrit/weave/review-logs/445-6.log',
    status: 'Open',
    symptom: ['Error', 'from /Users/kyle/bin'],
    fixes: ['Issue about a@b.co'],
    description: 'Filed by kyle@undersight.ai from /Users/kyle/Documents/harness.nosync.',
  });
  assert.deepEqual(row, {
    name: 'Error: log at ~/.gerrit/weave/review-logs/445-6.log',
    status: 'Open',
    symptom: ['Error', 'from ~/bin'],
    fixes: ['Issue about <email removed>'],
    description: 'Filed by <email removed> from ~/Documents/harness.nosync.',
  });
});

test('the shipped export carries no home directory and no address outside grunion.ai', () => {
  const text = read('docs/development.json');
  assert.equal((text.match(/\/Users\//g) ?? []).length, 0, 'docs/development.json names a /Users/ path');
  const foreign = [...text.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi)].map((m) => m[0]).filter((a) => !a.toLowerCase().endsWith('@grunion.ai'));
  assert.deepEqual([...new Set(foreign)], [], 'docs/development.json carries a personal address');
});

const issue = (publicId, name, fields) => ({ publicId, name, fields: { Severity: 'High', Symptom: ['Error'], ...fields }, docs: { Description: `write-up of ${name}` } });
const release = (name, fixes = []) => ({ name, fields: { Date: '2026-01-02', Fixes: fixes.map((n) => ({ name: n })) }, docs: { Description: `## ${name}\n\n- the notes of the release` } });
const build = (tracker, over = {}) => buildManifest({ issues: [], features: [], releases: [release('v9.9.9')], ...tracker }, { version: '9.9.9', generatedAt: '2026-01-02T00:00:00.000Z', ...over });
const heldRow = (n, status) => ({ name: `Issue #${n}: details held until a fix ships`, status, held: true });

test('the export carries no Issue or Feature write-up and keeps the release notes', () => {
  const m = build({
    issues: [issue(1, 'Grid jumps', { Status: 'Open', Area: 'Grid' })],
    features: [{ publicId: 2, name: 'Boards', fields: { Status: 'Planned', Milestone: 'v0.5' }, docs: { Description: 'a private plan' } }],
  });
  assert.deepEqual(m.issues, [{ name: 'Grid jumps', status: 'Open', severity: 'High', symptom: ['Error'] }]);
  assert.deepEqual(m.features, [{ name: 'Boards', status: 'Planned', milestone: 'v0.5' }]);
  assert.match(m.releases[0].description, /the notes of the release/);
});

test('an unfixed security, sign-in or unsorted Issue leaves as a number and a status', () => {
  const m = build({ issues: [
    issue(1, 'Door left open', { Status: 'Open', Area: 'Security' }),
    issue(2, 'Session outlives sign-out', { Status: 'In Progress', Area: 'Auth' }),
    issue(3, 'Filed a minute ago', { Status: 'Open' }),
    issue(4, 'Error: security finding S-1', { Status: 'Open', Area: 'Server' }),
  ] });
  assert.deepEqual(m.issues, [heldRow(1, 'Open'), heldRow(2, 'In Progress'), heldRow(3, 'Open'), heldRow(4, 'Open')]);
});

test('a security fix is named once a release lists it, and stays held while it only landed', () => {
  const tracker = { issues: [issue(1, 'Door left open', { Status: 'Fixed', Area: 'Security' }), issue(2, 'Window left open', { Status: 'Fixed', Area: 'Security' })], releases: [release('v9.9.9', ['Door left open'])] };
  assert.deepEqual(build(tracker).issues, [{ name: 'Door left open', status: 'Fixed', severity: 'High', symptom: ['Error'] }, heldRow(2, 'Fixed')]);
  const previous = (row) => ({ issues: [row], releases: [] });
  assert.deepEqual(build(tracker, { previous: previous(heldRow(2, 'Fixed')) }).issues[1], heldRow(2, 'Fixed'), 'a held row does not release itself');
  assert.equal(build(tracker, { previous: previous({ name: 'Window left open', status: 'Fixed' }) }).issues[1].name, 'Window left open', 'an earlier release already named it');
  assert.deepEqual(build(tracker, { previous: previous({ name: 'Window left open', status: 'Open' }) }).issues[1], heldRow(2, 'Fixed'));
});

test('a release that links an unfixed security Issue names it neither in its fixes nor in its notes', () => {
  const linked = release('v9.9.9', ['Door left open', 'Grid jumps']);
  linked.docs.Description += '\n- [[Issue#1]] Door left open';
  const m = build({ issues: [issue(1, 'Door left open', { Status: 'Open', Area: 'Security' })], releases: [linked] });
  assert.deepEqual(m.releases[0].fixes, ['Grid jumps']);
  assert.match(m.releases[0].description, /\[\[Issue#1\]\] Issue #1: details held until a fix ships/);
  assert.doesNotMatch(JSON.stringify(m), /Door left open/);
});

test('a fixed Issue with no Area stays held until a release lists it', () => {
  const issues = [issue(1, 'Filed and fixed in a hurry', { Status: 'Fixed' })];
  assert.deepEqual(build({ issues }).issues, [heldRow(1, 'Fixed')]);
  assert.equal(build({ issues, releases: [release('v9.9.9', ['Filed and fixed in a hurry'])] }).issues[0].name, 'Filed and fixed in a hurry');
});

test('a release drafted for a later version neither ships nor frees anything', () => {
  const m = build({ issues: [issue(1, 'Door left open', { Status: 'Fixed', Area: 'Security' })], releases: [release('v9.9.9'), release('v9.9.10', ['Door left open'])] });
  assert.deepEqual(m.releases.map((r) => r.name), ['v9.9.9']);
  assert.deepEqual(m.issues, [heldRow(1, 'Fixed')]);
});

test('an Issue reopened and held again is freed by the release being cut, never by its first one', () => {
  const issues = [issue(1, 'Door opens from outside', { Status: 'Fixed', Area: 'Security' })];
  const previous = { issues: [heldRow(1, 'Open')], releases: [] };
  assert.deepEqual(build({ issues, releases: [release('v9.9.9'), release('v9.9.1', ['Door opens from outside'])] }, { previous }).issues, [heldRow(1, 'Fixed')]);
  assert.equal(build({ issues, releases: [release('v9.9.9', ['Door opens from outside'])] }, { previous }).issues[0].name, 'Door opens from outside');
});

test('private terms leave every exported field, notes kept from the last manifest included', () => {
  const terms = parseTerms('```\nAcme Rocketry\nexport: \\borbit\\b\n```');
  const m = build({
    issues: [issue(1, 'Grid jumps in orbit', { Status: 'Fixed', Area: 'Grid' })],
    features: [{ publicId: 2, name: 'Acme Rocketry import', fields: { Status: 'Planned' }, docs: {} }],
    releases: [release('v9.9.9', ['Grid jumps in orbit']), { name: 'v9.9.8', fields: { Date: '2026-01-01' }, docs: {} }],
  }, { terms, previous: { releases: [{ name: 'v9.9.8', description: 'asked by Acme Rocketry' }] } });
  assert.equal(m.issues[0].name, 'Grid jumps in <private>');
  assert.equal(m.features[0].name, '<private> import');
  assert.deepEqual(m.releases[0].fixes, ['Grid jumps in <private>']);
  assert.equal(m.releases[1].description, 'asked by <private>');
});

test('a changelog fragment that cites an unfixed security Issue stops the export', () => {
  const issues = [issue(7, 'Door left open', { Status: 'Open', Area: 'Security' }), issue(8, 'Sign-in button is grey', { Status: 'Open', Area: 'Auth' })];
  const cite = (n) => ({ fragments: [{ name: `a-${n}.md`, text: `- **A** (Issue #${n}): body.\n` }] });
  assert.throws(() => build({ issues }, cite(7)), /a-7\.md cites Issue #7/);
  assert.doesNotThrow(() => build({ issues }, cite(8)));
});

test('the shipped manifest holds names and states, never a write-up', () => {
  const m = JSON.parse(read('docs/development.json'));
  const keys = (rows) => [...new Set(rows.flatMap(Object.keys))].sort();
  assert.deepEqual(keys(m.issues).filter((k) => !['held', 'name', 'severity', 'status', 'symptom'].includes(k)), []);
  assert.deepEqual(keys(m.features).filter((k) => !['milestone', 'name', 'status'].includes(k)), []);
  assert.deepEqual(m.issues.filter((i) => i.held && (Object.keys(i).length !== 3 || !/^Issue #\d+: details held until a fix ships$/.test(i.name))), []);
  assert.deepEqual(m.issues.filter((i) => !i.held && i.status !== 'Fixed' && /security finding/i.test(i.name)), []);
});
