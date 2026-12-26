import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Weave } from '../src/engine.js';
import { seedWeaver, syncDevelopment } from '../src/weaver-seed.js';
import { buildManifest } from '../scripts/export-development.mjs';
import { writeReleaseCommit } from '../scripts/release-commit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const findIssue = (w, name) => {
  const db = w.listTables().find((t) => t.name === 'Issue');
  return w.listEntities(db.id).map((e) => w.readEntity(e.id)).find((e) => e.name === name);
};

const manifest = (over = {}) => ({
  version: '9.9.9',
  generatedAt: '2026-08-31T00:00:00.000Z',
  issues: [],
  features: [],
  ...over,
});

test('a shipped status lands on the matching row by name', () => {
  const w = seedWeaver(new Weave());
  const target = 'No filter-builder UI (filters are API/CLI/MCP only)';
  const first = syncDevelopment(w, manifest({ issues: [{ name: target, status: 'Open', severity: 'Medium' }] }));
  assert.equal(first.created, 1);
  assert.equal(findIssue(w, target).fields.Status, 'Open');
  const r = syncDevelopment(w, manifest({ generatedAt: '2026-09-01T00:00:00.000Z', issues: [{ name: target, status: 'Fixed', severity: 'Low' }] }));
  assert.equal(r.applied, true);
  assert.equal(r.updated, 1);
  const after = findIssue(w, target);
  assert.equal(after.fields.Status, 'Fixed');
  assert.equal(after.fields.Severity, 'Low');
});

test('an unmatched manifest row is created, description and all', () => {
  const w = seedWeaver(new Weave());
  const r = syncDevelopment(w, manifest({
    issues: [{ name: 'Brand-new upstream issue', status: 'Fixed', severity: 'High', symptom: ['Error'], description: '**Pain point.** Upstream.' }],
    features: [{ name: 'Brand-new upstream feature', status: 'Shipped', milestone: 'v0.3' }],
  }));
  assert.equal(r.created, 2);
  const issue = findIssue(w, 'Brand-new upstream issue');
  assert.equal(issue.fields.Status, 'Fixed');
  assert.deepEqual(issue.fields.Symptom, ['Error']);
  assert.match(issue.docs.Description, /Upstream/);
});

test('a held row is never written over the copy a read copy already holds, and makes no placeholder', () => {
  const w = seedWeaver(new Weave());
  const issuesT = w.listTables().find((t) => t.name === 'Issue');
  const before = w.listEntities(issuesT.id).length;
  const r = syncDevelopment(w, manifest({ issues: [{ name: 'Issue #7: details held until a fix ships', status: 'Open', held: true }] }));
  assert.equal(r.created, 0);
  assert.equal(w.listEntities(issuesT.id).length, before);
});

test('rows the manifest does not name are left alone', () => {
  const w = seedWeaver(new Weave());
  const issuesT = w.listTables().find((t) => t.name === 'Issue');
  const local = w.createEntity(issuesT.id, { name: 'A locally filed bug', values: { Severity: 'High' } });
  syncDevelopment(w, manifest({ issues: [{ name: 'Something else entirely', status: 'Open' }] }));
  const still = w.readEntity(local.id);
  assert.equal(still.fields.Status, 'Open');
  assert.equal(still.fields.Severity, 'High');
});

test('one manifest applies once — the stamp makes reboots free', () => {
  const w = seedWeaver(new Weave());
  const m = manifest({ issues: [{ name: 'Stamped issue', status: 'Open' }] });
  assert.equal(syncDevelopment(w, m).applied, true);
  assert.equal(syncDevelopment(w, m).applied, false);
});

test('the shipped manifest is present, well-formed, and matches the package version', () => {
  const path = join(ROOT, 'docs', 'development.json');
  assert.ok(existsSync(path), 'docs/development.json ships with every build');
  const m = JSON.parse(readFileSync(path, 'utf8'));
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(m.version, pkg.version, 'export-development.mjs must be re-run for a release');
  assert.ok(m.issues.length >= 50, `a real issue list, found ${m.issues.length}`);
  assert.ok(m.features.length >= 50, `a real roadmap, found ${m.features.length}`);
  for (const row of [...m.issues, ...m.features]) {
    assert.ok(row.name, 'every row is named');
    assert.ok(row.status, `'${row.name}' carries its status`);
  }
});

const findRelease = (w, name) => {
  const db = w.listTables().find((t) => t.name === 'Release');
  return db && w.listEntities(db.id).map((e) => w.readEntity(e.id)).find((e) => e.name === name);
};

test('a fresh workspace has Development/Release with Date, Commit and both relations', () => {
  const w = seedWeaver(new Weave());
  const db = w.listTables().find((t) => t.name === 'Release');
  assert.ok(db, 'Development/Release exists');
  assert.equal(w.getSpace(db.spaceId).name, 'Development');
  const names = Object.values(w.getTable(db.id).fields).map((f) => f.name);
  for (const n of ['Date', 'Commit', 'Fixes', 'Ships', 'Description']) assert.ok(names.includes(n), `${n} field`);
  const issueFields = Object.values(w.getTable('Development/Issue').fields).map((f) => f.name);
  assert.ok(issueFields.includes('Fixed in'), 'Issue carries the inverse');
});

test('sync creates the Release table on a workspace seeded before it existed, then the rows', () => {
  const w = seedWeaver(new Weave());
  const rel = w.listTables().find((t) => t.name === 'Release');
  w.deleteTable(rel.id, { hard: true });
  assert.equal(w.listTables().find((t) => t.name === 'Release'), undefined);
  const target = 'No filter-builder UI (filters are API/CLI/MCP only)';
  const r = syncDevelopment(w, manifest({
    issues: [{ name: target, status: 'Fixed', severity: 'Medium' }],
    releases: [{ name: 'v9.9.9', date: '2026-09-05', commit: 'abc1234', description: '## v9.9.9\n\n- fixed the filter builder', fixes: [target] }],
  }));
  assert.equal(r.applied, true);
  const rel2 = findRelease(w, 'v9.9.9');
  assert.ok(rel2, 'release row created');
  assert.equal(rel2.fields.Date, 'Sep 5, 2026');
  assert.equal(rel2.fields.Commit, 'abc1234');
  assert.match(rel2.docs.Description, /filter builder/);
  assert.deepEqual(rel2.fields.Fixes.map((x) => x.name ?? x), [target]);
  assert.deepEqual(findIssue(w, target).fields['Fixed in'].map((x) => x.name ?? x), ['v9.9.9']);
});

test('sync refuses a release row without notes', () => {
  const w = seedWeaver(new Weave());
  assert.throws(
    () => syncDevelopment(w, manifest({ releases: [{ name: 'v9.9.9', date: '2026-09-05', commit: 'abc1234' }] })),
    /release v9\.9\.9 has no notes/,
  );
});

test('the shipped manifest carries release notes for the package version', () => {
  const m = JSON.parse(readFileSync(join(ROOT, 'docs', 'development.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.ok(Array.isArray(m.releases) && m.releases.length >= 1, 'releases exported');
  const current = m.releases.find((r) => r.name === `v${pkg.version}`);
  assert.ok(current, `a Development/Release row named v${pkg.version} — write the notes, then re-run export-development.mjs`);
  assert.ok((current.description ?? '').trim().length >= 40, `v${pkg.version} release notes are written`);
  for (const r of m.releases) assert.ok(r.date, `${r.name} is dated`);
  const lost = m.releases.filter((r) => !(r.description ?? '').trim()).map((r) => r.name);
  assert.deepEqual(lost, [], `release notes lost on ${lost.join(', ')} — restore them on the tracker, where the export reads them`);
});

test('the written release order ends with the tag and the GitHub Release', () => {
  const dev = readFileSync(join(ROOT, 'DEVELOPMENT.md'), 'utf8');
  const start = dev.indexOf('## Releasing');
  assert.ok(start >= 0, 'DEVELOPMENT.md has a Releasing section');
  const releasing = dev.slice(start, dev.indexOf('\n## ', start + 1));
  assert.match(releasing, /`## v<version>`/, 'the CHANGELOG heading the notes are read from');
  assert.match(releasing, /`v<version>` tag/, 'the tag');
  assert.match(releasing, /GitHub Release/, 'the Release');
  assert.match(releasing, /release` workflow/, 'the workflow that publishes them');
  assert.match(releasing, /gh release list -R grunion-ai\/weave/, 'the check a person or agent runs');
  assert.match(releasing, /exact tested SHA/, 'publication uses the tested commit');
  assert.doesNotMatch(releasing, /~\/Documents\/harness\.nosync/, 'not the shared harness checkout');
  let at = -1;
  for (const step of ['`Development/Release` row', '`package.json`', 'export-development.mjs', 'changelog-fold.mjs', 'architecture.mjs', 'pull request', '`v<version>` tag', 'gh release list']) {
    const next = releasing.indexOf(step, at + 1);
    assert.ok(next > at, `the release order names ${step} after the step before it`);
    at = next;
  }
  const claude = readFileSync(join(ROOT, 'CLAUDE.md'), 'utf8');
  assert.match(claude, /DEVELOPMENT\.md#releasing/, 'CLAUDE.md routes releases to the one written order');
  assert.doesNotMatch(claude, /changelog-fold\.mjs|bump `package\.json`/, 'CLAUDE.md keeps no second copy of the order');
});

const WATCHER_INCIDENT = /^gerrit\/main @ [0-9a-f]+ did not reach\b/;

test('no release claims a watcher incident row as one of its fixes', () => {
  const m = JSON.parse(readFileSync(join(ROOT, 'docs', 'development.json'), 'utf8'));
  const claimed = m.releases.flatMap((r) => (r.fixes ?? [])
    .filter((name) => WATCHER_INCIDENT.test(name))
    .map((name) => `${r.name} → ${name}`));
  assert.deepEqual(claimed, [], 'watcher mirror/deploy incidents are not release contents');
});

const relNames = (w, name, field) => (findRelease(w, name).fields[field] ?? []).map((x) => x.name ?? x).sort();

test('a corrected manifest takes back a release claim the wrong one made', () => {
  const w = seedWeaver(new Weave());
  const [a, b] = ['Upstream issue A', 'Upstream issue B'];
  const issues = [{ name: a, status: 'Fixed' }, { name: b, status: 'Fixed' }];
  const release = (fixes) => ({ name: 'v9.9.9', date: '2026-09-05', commit: 'abc1234', description: '## v9.9.9\n\n- the notes', fixes });
  syncDevelopment(w, manifest({ issues, releases: [release([a, b])] }));
  assert.deepEqual(relNames(w, 'v9.9.9', 'Fixes'), [a, b]);

  syncDevelopment(w, manifest({ generatedAt: '2026-09-08T00:00:00.000Z', issues, releases: [release([a])] }));
  assert.deepEqual(relNames(w, 'v9.9.9', 'Fixes'), [a], 'the release ends with the one fix the corrected manifest names');
  assert.deepEqual(findIssue(w, b).fields['Fixed in'].map((x) => x.name ?? x), [], 'the inverse goes with it');
});

test('a release the corrected manifest empties keeps no fixes and no ships', () => {
  const w = seedWeaver(new Weave());
  const issue = 'Upstream issue A', feature = 'Upstream feature A';
  const base = { name: 'v9.9.9', date: '2026-09-05', commit: 'abc1234', description: '## v9.9.9\n\n- the notes' };
  const issues = [{ name: issue, status: 'Fixed' }], features = [{ name: feature, status: 'Shipped' }];
  syncDevelopment(w, manifest({ issues, features, releases: [{ ...base, fixes: [issue], ships: [feature] }] }));
  assert.deepEqual(relNames(w, 'v9.9.9', 'Ships'), [feature]);

  syncDevelopment(w, manifest({ generatedAt: '2026-09-08T00:00:00.000Z', issues, features, releases: [base] }));
  assert.deepEqual(relNames(w, 'v9.9.9', 'Fixes'), []);
  assert.deepEqual(relNames(w, 'v9.9.9', 'Ships'), []);
});

test('reconciling a release leaves locally filed Issue and Feature rows alone', () => {
  const w = seedWeaver(new Weave());
  const issuesT = w.listTables().find((t) => t.name === 'Issue');
  const local = w.createEntity(issuesT.id, { name: 'A locally filed bug', values: { Severity: 'High' } });
  const upstream = 'Upstream issue A';
  syncDevelopment(w, manifest({
    issues: [{ name: upstream, status: 'Fixed' }],
    releases: [{ name: 'v9.9.9', date: '2026-09-05', commit: 'abc1234', description: '## v9.9.9\n\n- the notes', fixes: [upstream] }],
  }));
  const still = w.readEntity(local.id);
  assert.equal(still.fields.Severity, 'High');
  assert.equal(still.fields.Status, 'Open');
  assert.deepEqual(still.fields['Fixed in'] ?? [], []);
});

test('the shipped manifest applies whole to a freshly seeded workspace', () => {
  const w = seedWeaver(new Weave());
  const m = JSON.parse(readFileSync(join(ROOT, 'docs', 'development.json'), 'utf8'));
  const r = syncDevelopment(w, m);
  assert.equal(r.applied, true);
  assert.deepEqual(r.skipped, [], 'every row applied');
  const rel = w.listTables().find((t) => t.name === 'Release');
  assert.equal(w.listEntities(rel.id).length, m.releases.length, 'the release block ran');
  const current = findRelease(w, m.releases.at(-1).name);
  assert.ok((current.docs.Description ?? '').trim(), 'release contents landed');
  assert.ok(w.state.meta.developmentSync, 'a whole pass stamps itself done');
  assert.equal(syncDevelopment(w, m).applied, false, 'and the next boot is free');
});

test('a milestone the seed never heard of widens the select instead of throwing', () => {
  const w = seedWeaver(new Weave());
  const featuresT = w.listTables().find((t) => t.name === 'Feature');
  const milestone = () => Object.values(w.getTable(featuresT.id).fields).find((f) => f.name === 'Milestone');
  assert.deepEqual(milestone().config.options.map((o) => o.name), ['v0.1', 'v0.2', 'v0.3']);
  const r = syncDevelopment(w, manifest({
    features: [{ name: 'A far-future feature', status: 'Planned', milestone: 'v9.9' }],
    issues: [{ name: 'A far-future bug', status: 'Open', severity: 'Critical', symptom: ['Ate my homework'] }],
  }));
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(milestone().config.options.map((o) => o.name), ['v0.1', 'v0.2', 'v0.3', 'v9.9']);
  const feature = w.listEntities(featuresT.id).map((e) => w.readEntity(e.id)).find((e) => e.name === 'A far-future feature');
  assert.equal(feature.fields.Milestone, 'v9.9');
  const issue = findIssue(w, 'A far-future bug');
  assert.equal(issue.fields.Severity, 'Critical');
  assert.deepEqual(issue.fields.Symptom, ['Ate my homework']);
});

test('a row that cannot be applied is skipped and named, and the pass does not stamp itself done', () => {
  const w = seedWeaver(new Weave());
  const r = syncDevelopment(w, manifest({
    issues: [{ name: 'A bug with an unknown status', status: 'Wontfix', severity: 'Low' }],
    features: [{ name: 'A feature that applies fine', status: 'Planned', milestone: 'v0.3' }],
    releases: [{ name: 'v9.9.9', date: '2026-09-05', commit: 'abc1234', description: '## v9.9.9\n\n- the notes' }],
  }));
  assert.equal(r.applied, true);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0], /A bug with an unknown status/);
  assert.match(r.skipped[0], /not a state/);
  const featuresT = w.listTables().find((t) => t.name === 'Feature');
  assert.ok(w.listEntities(featuresT.id).map((e) => w.entityName(e)).includes('A feature that applies fine'), 'the pass carried on past it');
  assert.ok(findRelease(w, 'v9.9.9'), 'and reached the release block');
  assert.equal(w.state.meta.developmentSync, undefined, 'a half-applied pass leaves no stamp');
});

test('widening a select keeps the options already there, colours and all', () => {
  const w = seedWeaver(new Weave());
  const featuresT = w.listTables().find((t) => t.name === 'Feature');
  const milestone = () => Object.values(w.getTable(featuresT.id).fields).find((f) => f.name === 'Milestone');
  const before = milestone();
  w.updateField(featuresT.id, before.id, { config: { options: before.config.options.map((o) => ({ ...o, hue: 'purple' })) } });
  const painted = milestone().config.options;
  syncDevelopment(w, manifest({ features: [{ name: 'A far-future feature', status: 'Planned', milestone: 'v9.9' }] }));
  const after = milestone().config.options;
  assert.deepEqual(after.slice(0, painted.length), painted, 'the existing options are untouched');
  assert.equal(after.at(-1).name, 'v9.9');
});

const AT = '2026-11-05T00:00:00.000Z';
const relRow = (name, description) => ({
  name,
  fields: { Date: '2026-09-05', Commit: 'abc1234' },
  docs: description ? { Description: description } : {},
});
const trackerOf = (...releases) => ({ issues: [], features: [], releases });

test('the export refuses when the row being released has lost its notes', () => {
  assert.throws(
    () => buildManifest(trackerOf(relRow('v9.9.9', '')), { version: '9.9.9', generatedAt: AT }),
    /Release v9\.9\.9 has no notes/,
  );
});

test('an older release row with no notes is reported and does not stop the export', () => {
  const reported = [];
  const m = buildManifest(trackerOf(relRow('v9.9.8', ''), relRow('v9.9.9', '## v9.9.9\n\n- the notes')), {
    version: '9.9.9',
    generatedAt: AT,
    warn: (line) => reported.push(line),
  });
  assert.equal(m.releases.length, 2, 'the export carried on');
  const said = reported.join('\n');
  assert.match(said, /v9\.9\.8/, 'it names the row at fault');
  assert.match(said, /historical/, 'and says the row is historical');
  assert.match(said, /docs\/development\.json/, 'and where its notes are held');
});

test('the export keeps the notes the committed manifest already carries for an emptied historical row', () => {
  const previous = { releases: [{ name: 'v9.9.8', description: '## v9.9.8\n\n- what it shipped' }] };
  const m = buildManifest(trackerOf(relRow('v9.9.8', ''), relRow('v9.9.9', '## v9.9.9\n\n- the notes')), {
    version: '9.9.9',
    generatedAt: AT,
    previous,
  });
  assert.match(m.releases.find((r) => r.name === 'v9.9.8').description, /what it shipped/);
});

test('a boot sync refuses only the release row the manifest is for', () => {
  const w = seedWeaver(new Weave());
  const notes = '## v9.9.9\n\n- the notes';
  const r = syncDevelopment(w, manifest({
    releases: [
      { name: 'v9.9.8', date: '2026-09-04', commit: 'dead123' },
      { name: 'v9.9.9', date: '2026-09-05', commit: 'abc1234', description: notes },
    ],
  }));
  assert.equal(r.applied, true, 'an older row with no notes does not refuse the manifest');
  assert.ok(findRelease(w, 'v9.9.8'), 'the historical row still lands');
  assert.match(findRelease(w, 'v9.9.9').docs.Description, /the notes/);
});

test('DEVELOPMENT.md names the post-merge commit write as a release step', () => {
  const dev = readFileSync(join(ROOT, 'DEVELOPMENT.md'), 'utf8');
  const releasing = dev.slice(dev.indexOf('## Releasing'), dev.indexOf('\n## ', dev.indexOf('## Releasing') + 1));
  assert.match(releasing, /scripts\/release-commit\.mjs/, 'the script that writes the merged commit');
  assert.match(releasing, /reads the row back/, 'and what it guards');
});

const releaseRow = (notes) => {
  const calls = [];
  let description = notes;
  const call = async (path, init = {}) => {
    calls.push({ path, method: init.method ?? 'GET' });
    if (init.method === 'POST' && path.endsWith('/doc')) description += init.body.doc;
    if (init.method) return {};
    return { docs: { Description: description } };
  };
  return { calls, call, read: () => description };
};

test('the post-merge commit write appends and never replaces the notes', async () => {
  const row = releaseRow('## v9.9.9\n\n- the notes');
  const r = await writeReleaseCommit(row.call, { id: 'rel-1', name: 'v9.9.9', sha: 'abc1234def' });
  assert.equal(r.sha, 'abc1234def');
  assert.equal(r.appended, true);
  assert.deepEqual(row.calls.map((c) => c.method), ['GET', 'PATCH', 'POST', 'GET'], 'read the notes, patch the field, append the line, read it back');
  assert.ok(!row.calls.some((c) => c.method === 'PUT'), 'no whole-document replace');
  assert.ok(row.calls.some((c) => c.method === 'POST' && c.path.endsWith('/doc')));
  assert.match(row.read(), /- the notes\n\nLanded on main as abc1234def\.$/);
});

test('a second commit write for the same sha patches the field and appends nothing', async () => {
  const row = releaseRow('## v9.9.9\n\n- the notes\n\nLanded on main as abc1234def.');
  const r = await writeReleaseCommit(row.call, { id: 'rel-1', name: 'v9.9.9', sha: 'abc1234def' });
  assert.equal(r.appended, false);
  assert.deepEqual(row.calls.map((c) => c.method), ['GET', 'PATCH', 'GET'], 'no second append');
  assert.equal(row.read().match(/Landed on main as abc1234def\./g).length, 1, 'the notes carry the line once');
});

test('the release workflow writes the published commit onto the Release row', () => {
  const src = readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8');
  const commit = src.slice(src.indexOf('\n  commit:') + 1).split(/\n(?=  \S)/)[0];
  const run = commit.split('\n').find((l) => l.includes('release-commit.mjs'));
  assert.ok(run, 'a job of its own runs the commit write, so no release waits on a hand-run step');
  assert.match(run, /node scripts\/release-commit\.mjs --from https:\/\/weave\.grunion\.ai\/w\/weave --token-env WEAVE_TRACKER_TOKEN/);
  assert.doesNotMatch(run, /\$\{\{/, 'no workflow expression is spliced into the command');
  assert.match(commit, /WEAVE_TRACKER_TOKEN: \$\{\{ secrets\.WEAVE_TRACKER_TOKEN \}\}/, 'the token comes from the Actions secret');
  assert.match(commit, /if: needs\.publish\.outputs\.state == 'published'/, 'only a release that published writes a commit');
  assert.match(commit, /ref: \$\{\{ needs\.publish\.outputs\.sha \}\}/, 'the released commit names its own version');
  for (const delivery of ['image', 'registry']) {
    const needs = src.slice(src.indexOf(`\n  ${delivery}:`) + 1).split(/\n(?=  \S)/)[0].match(/needs: \[(.+)\]/)[1];
    assert.ok(!needs.includes('commit'), `${delivery} delivery does not wait on the tracker write`);
  }
});

test('the commit write refuses an incomplete command line before it reaches the tracker', () => {
  const script = join(ROOT, 'scripts/release-commit.mjs');
  const unreachable = 'http://127.0.0.1:1/w/weave';
  const run = (args, env = {}) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 120_000 });
  const bare = run([]);
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /usage: release-commit\.mjs --from <workspace base url> --token-env <var> --release v<version> --sha <merged sha>/);
  assert.equal(run(['--from', unreachable, '--release', 'v9.9.9']).status, 1, 'a missing sha is a refusal, never a release row left unwritten in silence');
  const empty = run(['--from', unreachable, '--release', 'v9.9.9', '--sha', 'abc1234def', '--token-env', 'WEAVE_TRACKER_TOKEN_FIXTURE']);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /--token-env WEAVE_TRACKER_TOKEN_FIXTURE: that variable is empty/, 'a workflow step that lost its secret fails loudly');
});

test('the post-merge read-back refuses a release row that came back empty', async () => {
  const call = async (path, init = {}) => (init.method ? {} : { docs: { Description: '' } });
  await assert.rejects(
    () => writeReleaseCommit(call, { id: 'rel-1', name: 'v9.9.9', sha: 'abc1234def' }),
    /v9\.9\.9 came back with no notes/,
  );
});
