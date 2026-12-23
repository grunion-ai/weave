import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { fold, foldRepo, stampServerJson, changelogGuard, fragmentGuard, openSecurityCitations, FRAGMENT_NAME } from '../scripts/changelog-fold.mjs';
import { tempDir } from './lib/temp.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const MD = `# Changelog

Preamble.

## Unreleased

- **Old unreleased one** (Issue #1): body.

- **Old unreleased two** (Issue #2): body.

## v0.4.43 (2026-09-26)

- **Released** (Feature #3): body.
`;

const FRAGS = [
  { name: 'zeta-9.md', text: '- **Zeta** (Issue #9): body.\n' },
  { name: 'alpha-7.md', text: '- **Alpha** (Feature #7): body.\n  second line.\n' },
];

test('fold puts the Unreleased bullets and every fragment under the new heading, fragments sorted by name', () => {
  const out = fold(MD, FRAGS, { version: '0.4.44', date: '2026-09-27' });
  assert.equal(out, `# Changelog

Preamble.

## v0.4.44 (2026-09-27)

- **Old unreleased one** (Issue #1): body.

- **Old unreleased two** (Issue #2): body.
- **Alpha** (Feature #7): body.
  second line.
- **Zeta** (Issue #9): body.

## v0.4.43 (2026-09-26)

- **Released** (Feature #3): body.
`);
  assert.doesNotMatch(out, /## Unreleased/);
});

test('fold appends to a heading the release author already wrote', () => {
  const md = MD.replace('## Unreleased\n\n- **Old unreleased one** (Issue #1): body.\n\n- **Old unreleased two** (Issue #2): body.\n\n',
    '## v0.4.44 (2026-09-27)\n\n- **Digest line**.\n\n');
  const out = fold(md, [FRAGS[1]], { version: '0.4.44', date: 'ignored' });
  assert.match(out, /## v0\.4\.44 \(2026-09-27\)\n\n- \*\*Digest line\*\*\.\n- \*\*Alpha\*\*/);
  assert.equal(out.match(/## v0\.4\.44/g).length, 1);
});

test('fold is idempotent, and with nothing to fold it changes nothing', () => {
  const once = fold(MD, FRAGS, { version: '0.4.44', date: '2026-09-27' });
  assert.equal(fold(once, [], { version: '0.4.44', date: '2026-09-28' }), once);
  const plain = MD.replace(/## Unreleased[\s\S]*?(?=## v0)/, '');
  assert.equal(fold(plain, [], { version: '0.4.44', date: '2026-09-27' }), plain);
});

test('foldRepo writes CHANGELOG.md, deletes the fragments, and a second run is a no-op', () => {
  const dir = tempDir('weave-changelog-');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.4.44' }));
  writeFileSync(join(dir, 'CHANGELOG.md'), MD);
  mkdirSync(join(dir, 'changelog.d'));
  for (const f of FRAGS) writeFileSync(join(dir, 'changelog.d', f.name), f.text);
  const first = foldRepo(dir, { date: '2026-09-27' });
  assert.deepEqual(first, { version: '0.4.44', folded: 2, changed: true });
  const after = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8');
  assert.equal(after, fold(MD, FRAGS, { version: '0.4.44', date: '2026-09-27' }));
  assert.deepEqual(readdirSync(join(dir, 'changelog.d')), []);
  assert.deepEqual(foldRepo(dir, { date: '2026-09-28' }), { version: '0.4.44', folded: 0, changed: false });
  assert.equal(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8'), after);
});

test('fold refuses an empty fragment and names it', () => {
  for (const text of ['', '\n', '  \n\t\n']) {
    assert.throws(() => fold(MD, [...FRAGS, { name: 'hollow-12.md', text }], { version: '0.4.44', date: '2026-09-27' }),
      /changelog\.d\/hollow-12\.md is empty/);
  }
});

test('foldRepo with an empty fragment writes nothing and deletes nothing', () => {
  const dir = tempDir('weave-changelog-');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.4.44' }));
  writeFileSync(join(dir, 'CHANGELOG.md'), MD);
  mkdirSync(join(dir, 'changelog.d'));
  for (const f of FRAGS) writeFileSync(join(dir, 'changelog.d', f.name), f.text);
  writeFileSync(join(dir, 'changelog.d', 'hollow-12.md'), '\n');
  assert.throws(() => foldRepo(dir, { date: '2026-09-27' }), /hollow-12\.md is empty/);
  assert.equal(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8'), MD);
  assert.deepEqual(readdirSync(join(dir, 'changelog.d')).sort(), ['alpha-7.md', 'hollow-12.md', 'zeta-9.md']);
});

const ISSUES = [
  { number: 499, name: 'Error: security finding S-22, details held until the fix lands', status: 'Open' },
  { number: 494, name: 'Error: security finding S-17, details held until the fix lands', status: 'Fixed' },
  { number: 388, name: 'Looks broken: a sparkline Sample', status: 'Open' },
];

test('a fragment citing an open security finding is refused; a fixed finding or an ordinary open row passes', () => {
  const hits = openSecurityCitations([
    { name: 'mcp-inject-harness-499.md', text: '- **MCP injection measurement harness** (Issue #499): body.\n' },
    { name: 'pair-494.md', text: '- **Two fixes** (Issues #388 and #494): body.\n' },
    { name: 'list-12.md', text: '- **List** (Feature #12, Issues #388, #499): body.\n' },
  ], ISSUES);
  assert.deepEqual(hits, [
    'changelog.d/mcp-inject-harness-499.md cites Issue #499 (Error: security finding S-22, details held until the fix lands), which is still Open',
    'changelog.d/list-12.md cites Issue #499 (Error: security finding S-22, details held until the fix lands), which is still Open',
  ]);
  assert.deepEqual(openSecurityCitations([{ name: 'a-1.md', text: '- **A** (Issue #4990): body.\n' }], ISSUES), [], '#4990 is not #499');
});

test('the release export runs the security-citation check before it writes', () => {
  const src = readFileSync(join(ROOT, 'scripts', 'export-development.mjs'), 'utf8');
  assert.match(src, /openSecurityCitations\(/);
  assert.ok(src.indexOf('openSecurityCitations(') < src.indexOf('writeFileSync(out'), 'refuses before docs/development.json is written');
});

test('the guard refuses CHANGELOG.md lines added without a version bump', () => {
  const bullets = ['- **One**.', '- **Two**.', '- **Three**.'];
  assert.match(changelogGuard({ addedLines: bullets, versionBefore: '0.4.43', versionAfter: '0.4.43' }), /changelog\.d\//);
  assert.equal(changelogGuard({ addedLines: bullets, versionBefore: '0.4.43', versionAfter: '0.4.44' }), null, 'a release commit');
  assert.equal(changelogGuard({ addedLines: [], versionBefore: '0.4.43', versionAfter: '0.4.43' }), null, 'removals only');
  assert.equal(changelogGuard({ addedLines: ['## v0.4.43 (2026-09-26)'], versionBefore: '0.4.43', versionAfter: '0.4.43' }), null,
    'rewriting a version heading is not release notes written by hand (Issue #566)');
});

test('the guard refuses a CHANGELOG.md line added beside a removed one without a version bump (Issue #917)', () => {
  const at = { versionBefore: '0.4.99', versionAfter: '0.4.99' };
  const removed = ['- **One** \u2014 body.'];
  assert.match(changelogGuard({ addedLines: ['- **Unrelated**: new.'], removedLines: removed, ...at }), /changelog\.d\//, 'an unrelated line beside a removal');
  assert.match(changelogGuard({ addedLines: ['- **One**: body.'], removedLines: removed, ...at }), /changelog\.d\//, 'a rewrite of a released line');
  assert.equal(changelogGuard({ addedLines: ['- **Unrelated**: new.'], removedLines: removed, versionBefore: '0.4.99', versionAfter: '0.5.0' }), null, 'a release commit');
});

const FIX = {
  subject: 'grid: tab starts from the focused row (Issue #551)',
  message: 'grid: tab starts from the focused row (Issue #551)\n\nBody.\n\nChange-Id: I0123456789abcdef\n',
  files: ['src/grid.js', 'public/app.js', 'test/grid.test.mjs'],
  fragmentsAdded: 0,
  versionBefore: '0.4.63',
  versionAfter: '0.4.63',
};

test('a code change naming an Issue or Feature is refused when it adds no fragment', () => {
  const why = fragmentGuard(FIX);
  assert.match(why, /changelog\.d\/<short-slug>/, 'names the file to write');
  assert.match(why, /src\/grid\.js/, 'names the code file that asked for it');
  assert.match(why, /No-changelog/, 'names the opt-out');
  for (const subject of ['grid: two fixes (Issues #551, #552)', 'grid: tab order (Feature #236)', 'grid: three (Features #1, #2)']) {
    assert.match(fragmentGuard({ ...FIX, subject, message: `${subject}\n` }), /adds no changelog\.d/, subject);
  }
  for (const file of ['src/grid.js', 'public/app.js', 'bin/weave.js', 'scripts/changelog-fold.mjs']) {
    assert.match(fragmentGuard({ ...FIX, files: [file] }), /adds no changelog\.d/, file);
  }
});

test('a fragment, a No-changelog reason, or a release commit satisfies the fragment guard', () => {
  assert.equal(fragmentGuard({ ...FIX, fragmentsAdded: 1 }), null, 'a fragment added in the same commit');
  assert.equal(fragmentGuard({ ...FIX, message: `${FIX.message}No-changelog: a rename with no user-visible change\n` }), null, 'the opt-out trailer');
  assert.equal(fragmentGuard({ ...FIX, versionAfter: '0.4.64' }), null, 'a release commit deletes the fragments it folded');
});

test('the fragment guard passes a commit that names no row or touches no code', () => {
  assert.equal(fragmentGuard({ ...FIX, subject: 'grid: tab starts from the focused row', message: 'grid: tab starts from the focused row\n' }), null, 'no Issue or Feature in the subject');
  assert.equal(fragmentGuard({ ...FIX, subject: 'grid: tab order, see Issue #551', message: 'grid: tab order, see Issue #551\n' }), null, 'the subject names the row outside parentheses');
  assert.equal(fragmentGuard({ ...FIX, files: ['DEVELOPMENT.md', 'test/grid.test.mjs', 'docs/architecture/index.html'] }), null, 'no src/, public/, bin/ or scripts/ file');
  assert.equal(fragmentGuard({ ...FIX, files: [] }), null, 'no files at all');
});

test('a No-changelog trailer with no reason does not opt out', () => {
  for (const trailer of ['No-changelog:', 'No-changelog:   ']) {
    assert.match(fragmentGuard({ ...FIX, message: `${FIX.message}${trailer}\n` }), /No-changelog: <reason>/, trailer);
  }
});

test('every fragment is named <slug>-<number>.md and opens on a bullet', () => {
  const dir = join(ROOT, 'changelog.d');
  const names = existsSync(dir) ? readdirSync(dir) : [];
  for (const n of names) {
    assert.match(n, FRAGMENT_NAME, `${n}: name it changelog.d/<short-slug>-<Issue or Feature number>.md`);
    assert.match(readFileSync(join(dir, n), 'utf8'), /^- \S/, `${n} opens on a "- " bullet with text (Issue #629: an empty fragment ships its change with no note)`);
  }
  assert.doesNotMatch(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'), /^## Unreleased/m, 'no Unreleased section: write a fragment');
});

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
const parentsOf = (rev) => git('rev-list', '--parents', '-n', '1', rev).split(' ').slice(1);
const versionAt = (rev) => { try { return JSON.parse(git('show', `${rev}:package.json`)).version; } catch { return null; } };
const pathsIn = (...args) => git(...args).split('\n').filter(Boolean);
const addedFragments = (sha) => pathsIn('diff', '--name-only', '--diff-filter=AM', `${sha}^`, sha, '--', 'changelog.d')
  .map((f) => ({ name: f.replace(/^changelog\.d\//, ''), text: git('show', `${sha}:${f}`) }));
const underTest = () => {
  const parents = parentsOf('HEAD');
  return parents.length > 1 ? parents.filter((p) => parentsOf(p).length === 1) : parents.length ? ['HEAD'] : [];
};

test('this commit edits CHANGELOG.md only if it bumps the version', () => {
  for (const sha of underTest()) {
    const diff = git('diff', '--unified=0', `${sha}^`, sha, '--', 'CHANGELOG.md').split('\n');
    const side = (mark) => diff.filter((l) => l.startsWith(mark) && !l.startsWith(mark.repeat(3))).map((l) => l.slice(1));
    const why = changelogGuard({ addedLines: side('+'), versionBefore: versionAt(`${sha}^`), versionAfter: versionAt(sha) });
    assert.equal(why, null, `${sha.slice(0, 8)}: ${why}`);
  }
});

test('this commit ships the changelog.d fragment the code it changes owes', () => {
  for (const sha of underTest()) {
    const why = fragmentGuard({
      subject: git('log', '-1', '--format=%s', sha),
      message: git('log', '-1', '--format=%B', sha),
      files: pathsIn('diff', '--name-only', `${sha}^`, sha),
      fragmentsAdded: pathsIn('diff', '--name-only', '--diff-filter=A', `${sha}^`, sha, '--', 'changelog.d').length,
      addedFragments: addedFragments(sha),
      versionBefore: versionAt(`${sha}^`),
      versionAfter: versionAt(sha),
    });
    assert.equal(why, null, `${sha.slice(0, 8)}: ${why}`);
  }
});

test('the version heading carries no em dash: the date sits in parentheses (Issue #566)', () => {
  const out = fold(MD, FRAGS, { version: '0.4.44', date: '2026-09-27' });
  const heading = out.split('\n').find((l) => l.startsWith('## v0.4.44'));
  assert.equal(heading, '## v0.4.44 (2026-09-27)');
  assert.ok(!out.includes('\u2014'), 'nothing the fold writes carries U+2014');
});

test('no line of CHANGELOG.md carries an em dash: headings (Issue #566) and body prose (Issue #722)', () => {
  const lines = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8').split('\n');
  const headings = lines.filter((l) => l.startsWith('## v'));
  assert.ok(headings.length > 1, 'the file holds released sections');
  for (const l of headings) assert.match(l, /^## v\d+\.\d+\.\d+ \(\d{4}-\d{2}-\d{2}\)$/);
  const dashed = lines.map((l, i) => (l.includes('\u2014') ? i + 1 : 0)).filter(Boolean);
  assert.deepEqual(dashed, [], 'CHANGELOG.md lines carrying U+2014: use a comma, colon, parentheses or a hyphen');
});

test('every changelog.d fragment on disk is free of em dashes (Issue #722)', () => {
  const dir = join(ROOT, 'changelog.d');
  const names = existsSync(dir) ? readdirSync(dir) : [];
  const dashed = names.filter((n) => readFileSync(join(dir, n), 'utf8').includes('\u2014'));
  assert.deepEqual(dashed, []);
});

test('the fragment guard refuses a new fragment that carries an em dash and names it (Issue #722)', () => {
  const dashed = { name: 'dash-9.md', text: '- **Dash** (Issue #9): one thing \u2014 and another.\n' };
  const clean = { name: 'clean-9.md', text: '- **Clean** (Issue #9): one thing, and another.\n' };
  const why = fragmentGuard({ ...FIX, fragmentsAdded: 2, addedFragments: [clean, dashed] });
  assert.match(why, /changelog\.d\/dash-9\.md/, 'names the fragment');
  assert.match(why, /U\+2014/, 'names the character');
  assert.doesNotMatch(why, /clean-9/);
  assert.equal(fragmentGuard({ ...FIX, fragmentsAdded: 1, addedFragments: [clean] }), null, 'a clean fragment passes');
  assert.match(fragmentGuard({ ...FIX, subject: 'grid: tab order', message: 'grid: tab order\n', fragmentsAdded: 1, addedFragments: [dashed] }), /dash-9\.md/, 'refused even when the subject names no row');
  assert.match(fragmentGuard({ ...FIX, message: `${FIX.message}No-changelog: x\n`, fragmentsAdded: 1, addedFragments: [dashed] }), /dash-9\.md/, 'the opt-out trailer does not excuse a dash');
  assert.equal(fragmentGuard({ ...FIX, versionAfter: '0.4.64', addedFragments: [dashed] }), null, 'a release commit folds and deletes fragments');
});

test('fold finds a heading it wrote itself, so a second fold of one version appends to it (Issue #566)', () => {
  const once = fold(MD, FRAGS, { version: '0.4.44', date: '2026-09-27' });
  const twice = fold(once, [{ name: 'later-11.md', text: '- **Later** (Issue #11): body.\n' }], { version: '0.4.44', date: '2026-09-27' });
  assert.equal(twice.split('## v0.4.44').length - 1, 1, 'one heading, not two');
  assert.match(twice, /## v0\.4\.44 \(2026-09-27\)[\s\S]*- \*\*Alpha\*\*[\s\S]*- \*\*Later\*\*/);
});

test('foldRepo stamps the package version into server.json: the top-level version and the oci tag', () => {
  const dir = tempDir('weave-changelog-');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.4.44' }));
  writeFileSync(join(dir, 'CHANGELOG.md'), MD);
  mkdirSync(join(dir, 'changelog.d'));
  const server = { name: 'io.github.x/y', version: '0.4.43', packages: [{ registryType: 'oci', identifier: 'ghcr.io/x/y:0.4.43', transport: { type: 'stdio' } }] };
  writeFileSync(join(dir, 'server.json'), `${JSON.stringify(server, null, 2)}\n`);
  assert.equal(foldRepo(dir, { date: '2026-09-27' }).folded, 0);
  const doc = JSON.parse(readFileSync(join(dir, 'server.json'), 'utf8'));
  assert.equal(doc.version, '0.4.44');
  assert.equal(doc.packages[0].identifier, 'ghcr.io/x/y:0.4.44');
  assert.equal(stampServerJson(dir, '0.4.44'), false, 'a second stamp changes nothing');
  assert.equal(stampServerJson(join(dir, 'changelog.d'), '0.4.44'), false, 'no server.json, no stamp');
  rmSync(dir, { recursive: true, force: true });
});

test('the release notes record fill rules, the table description standard and strict MCP refusals, shipped in v0.4.213 (Issue #1978)', () => {
  const dir = join(ROOT, 'changelog.d');
  const notes = [readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'), ...(existsSync(dir) ? readdirSync(dir).map((n) => readFileSync(join(dir, n), 'utf8')) : [])];
  const entry = notes.flatMap((t) => t.split('\n')).find((l) => /Issue #1978/.test(l));
  assert.ok(entry, 'a changelog line names Issue #1978');
  assert.match(entry, /fill rule/i);
  assert.match(entry, /v0\.4\.213/);
  assert.match(entry, /120 words/);
  assert.match(entry, /Purpose, Ontology and Relevance/);
  assert.match(entry, /config\.fill/);
  assert.match(entry, /strict/i);
  assert.match(entry, /refused/);
  assert.match(entry, /MCP/);
});
