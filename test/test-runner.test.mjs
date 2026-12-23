import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';
import { PLAYWRIGHT_MISSING, RETRIES, argsFor, browserConcurrency, browserProblem, childEnv, lanes, readFailed, run, testFiles } from '../scripts/test.mjs';
import { tempDir } from './lib/temp.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(ROOT, f), 'utf8');

function fixture(kind) {
  const dir = tempDir('weave-runner-');
  writeFileSync(join(dir, 'good.test.mjs'),
    "import test from 'node:test';\ntest('good', () => {});\n");
  const body = kind === 'broken'
    ? "test('subject', () => { throw new Error('always'); });\n"
    : `import { existsSync, writeFileSync } from 'node:fs';
const mark = ${JSON.stringify(join(dir, 'seen'))};
test('subject', () => {
  const first = !existsSync(mark);
  writeFileSync(mark, '1');
  if (first) throw new Error('flaked');
});
`;
  writeFileSync(join(dir, 'subject.test.mjs'), `import test from 'node:test';\n${body}`);
  return { dir, good: join(dir, 'good.test.mjs'), subject: join(dir, 'subject.test.mjs') };
}

function runFixture(kind) {
  const f = fixture(kind);
  try {
    const said = [];
    const code = run([f.good, f.subject], [], { out: (line) => said.push(line) });
    return { code, said: said.join('\n'), ...f };
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
}

test('the gate runs the suite through scripts/test.mjs', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.scripts.test, 'node scripts/test.mjs',
    'weave-review.sh votes on `npm test`; the retry has to be inside what it runs');
});

test('a file that fails once passes on the retry, and the run is green', () => {
  const { code, said, subject } = runFixture('flaky');
  assert.equal(code, 0, 'a failure that does not reproduce must not vote a change down');
  assert.match(said, /RETRIED and green/);
  assert.ok(said.includes(subject), 'the flake is named, not absorbed');
});

test('a file that always fails still fails, and says the retry did not save it', () => {
  const { code, said, subject } = runFixture('broken');
  assert.equal(code, 1, 'a real regression fails twice — the retry cannot hide it');
  assert.match(said, /RETRIED and still red/);
  assert.ok(said.includes(subject));
});

test('only the file that failed runs again', () => {
  const { said, good, subject } = runFixture('flaky');
  const retrying = said.split('\n').find((l) => l.startsWith('# RETRYING'));
  assert.ok(retrying, 'the first run names what it is going back for');
  assert.ok(retrying.includes(subject));
  assert.ok(!retrying.includes(good), 'the 191 suites that passed are not run twice');
  assert.equal(RETRIES, 1, 'a file that needs three goes is broken, not flaky');
});

test('a failing todo or skipped case never names its file for the retry (Issue #1779)', async () => {
  const { default: failedFiles } = await import('../scripts/failed-files.mjs');
  async function* events() {
    yield { type: 'test:fail', data: { file: 'todo.mjs', todo: 'Issue #1' } };
    yield { type: 'test:fail', data: { file: 'skip.mjs', skip: true } };
    yield { type: 'test:fail', data: { file: 'real.mjs' } };
  }
  const out = [];
  for await (const chunk of failedFiles(events())) out.push(chunk);
  assert.deepEqual(out.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line)), [{ file: 'real.mjs', cases: [] }]);
});

test('a file whose only failures are todo cases is not retried beside a real failure (Issue #1779)', () => {
  const f = fixture('broken');
  const todo = join(f.dir, 'todo.test.mjs');
  writeFileSync(todo, "import test from 'node:test';\ntest('pending', { todo: 'Issue #1' }, () => { throw new Error('not yet'); });\n");
  try {
    const said = [];
    run([f.good, todo, f.subject], [], { out: (line) => said.push(line) });
    const retrying = said.find((l) => l.startsWith('# RETRYING'));
    assert.ok(retrying.includes(f.subject));
    assert.ok(!retrying.includes(todo), 'a todo failure is expected, not a flake');
    assert.ok(!said.join('\n').includes(`RETRIED and green: 1 file(s) failed the first run and passed the second: ${todo}`));
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('the failed list names the cases that failed beside their file (Issue #1776)', async () => {
  const { default: failedFiles } = await import('../scripts/failed-files.mjs');
  async function* events() {
    yield { type: 'test:fail', data: { file: 'todo.mjs', name: 'pending', todo: 'Issue #1' } };
    yield { type: 'test:fail', data: { file: 'real.mjs', name: 'the grid keeps focus' } };
    yield { type: 'test:fail', data: { file: 'real.mjs', name: 'the grid saves once' } };
    yield { type: 'test:fail', data: { file: 'teardown.mjs', name: 'teardown.mjs' } };
    yield { type: 'test:fail', data: { file: 'wrapped.mjs', name: 'a case named\nover two lines' } };
  }
  const out = [];
  for await (const chunk of failedFiles(events())) out.push(chunk);
  assert.deepEqual(out.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line)), [
    { file: 'real.mjs', cases: [{ name: 'the grid keeps focus' }, { name: 'the grid saves once' }] },
    { file: 'teardown.mjs', cases: [] },
    { file: 'wrapped.mjs', cases: [{ name: 'a case named over two lines' }] },
  ], 'a file that fails without naming a case carries no name, which is the fact the flake log needs');
});

test('the failed list keeps the error and both test frames of each failure, so a flake row can be read without a job log (Issue #1953)', async () => {
  const { default: failedFiles } = await import('../scripts/failed-files.mjs');
  const url = (f) => pathToFileURL(join(ROOT, f)).href;
  const timeout = new Error('locator.waitFor: Timeout 30000ms exceeded.\nCall log:\n  - waiting for #dock .document-inline iframe');
  timeout.stack = `Error: ${timeout.message}\n    at waitFor (${url('test/lib/browser.mjs')}:41:9)\n`
    + `    at TestContext.<anonymous> (${url('test/display-inline-browser.test.mjs')}:75:3)\n`
    + '    at Test.run (node:internal/test_runner/test:1106:25)';
  const disposed = new Error('route.fulfill: Fetch response has been disposed');
  disposed.stack = `Error: ${disposed.message}\n    at ${url('test/applet-doc-conflict-browser.test.mjs')}:62:40`;
  const closing = new Error('teardown: the server would not close');
  closing.stack = `Error: ${closing.message}\n    at TestContext.<anonymous> (${url('test/hook-browser.test.mjs')}:2:21)`;
  async function* events() {
    yield { type: 'test:fail', data: { file: join(ROOT, 'test/display-inline-browser.test.mjs'), name: 'the dock opens the inline document', details: { error: Object.assign(new Error(timeout.message), { failureType: 'testCodeFailure', cause: timeout }) } } };
    yield { type: 'test:fail', data: { file: join(ROOT, 'test/applet-doc-conflict-browser.test.mjs'), name: 'a route fulfils after the page closed', details: { error: Object.assign(new Error(disposed.message), { failureType: 'unhandledRejection', cause: disposed }) } } };
    yield { type: 'test:fail', data: { file: join(ROOT, 'test/hook-browser.test.mjs'), name: join(ROOT, 'test/hook-browser.test.mjs'), details: { error: Object.assign(new Error(closing.message), { failureType: 'hookFailed', cause: closing }) } } };
  }
  const out = [];
  for await (const chunk of failedFiles(events())) out.push(chunk);
  const records = out.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.deepEqual(records.map((r) => [r.file.split('/').at(-1), r.cases]), [
    ['display-inline-browser.test.mjs', [{
      name: 'the dock opens the inline document',
      error: 'locator.waitFor: Timeout 30000ms exceeded. Call log: - waiting for #dock .document-inline iframe',
      at: 'test/lib/browser.mjs:41',
      from: 'test/display-inline-browser.test.mjs:75',
    }]],
    ['applet-doc-conflict-browser.test.mjs', [{
      name: 'a route fulfils after the page closed',
      error: 'route.fulfill: Fetch response has been disposed',
      at: 'test/applet-doc-conflict-browser.test.mjs:62',
    }]],
    ['hook-browser.test.mjs', [{
      error: 'teardown: the server would not close',
      at: 'test/hook-browser.test.mjs:2',
    }]],
  ], 'the error, the deepest frame inside test/ and its call site are what diagnose a flake; the case name only narrows the file');
});

test('the retry runs the files the reporter named, not its whole lines (Issue #1776)', () => {
  const dir = tempDir('weave-failed-');
  const path = join(dir, 'failed-0');
  writeFileSync(path, `${JSON.stringify({ file: 'a.test.mjs', cases: [{ name: 'one case' }] })}\n${JSON.stringify({ file: 'b.test.mjs', cases: [] })}\n`);
  assert.deepEqual(readFailed(path), ['a.test.mjs', 'b.test.mjs']);
  writeFileSync(path, `${JSON.stringify({ file: 'a.test.mjs', cases: [] })}\n{"file":"b.test`);
  assert.deepEqual(readFailed(path), ['a.test.mjs'], 'a line a killed process left half-written is dropped, never thrown on (Issue #1953)');
});

test('the RETRYING line names the case that failed (Issue #1776)', () => {
  const { said, subject } = runFixture('flaky');
  const retrying = said.split('\n').find((l) => l.startsWith('# RETRYING'));
  assert.ok(retrying.includes(`${subject} (subject)`), retrying);
});

test('a file that fails in teardown is retried with no case named (Issue #1776)', () => {
  const dir = tempDir('weave-runner-');
  const good = join(dir, 'good.test.mjs');
  const subject = join(dir, 'teardown.test.mjs');
  writeFileSync(good, "import test from 'node:test';\ntest('good', () => {});\n");
  writeFileSync(subject, "import test from 'node:test';\ntest('a case that passes', () => {});\ntest.after(() => { throw new Error('teardown'); });\n");
  try {
    const said = [];
    run([good, subject], [], { out: (line) => said.push(line) });
    const retrying = said.find((l) => l.startsWith('# RETRYING'));
    assert.ok(retrying.includes(`${subject} (no case named: teardown)`), retrying);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a file-level failure run from a relative path is named against the file, never as a case (Issue #1974)', () => {
  const dir = tempDir('weave-runner-');
  const good = join(dir, 'good.test.mjs');
  const subject = join(dir, 'late.test.mjs');
  writeFileSync(good, "import test from 'node:test';\ntest('good', () => {});\n");
  writeFileSync(subject, "import test from 'node:test';\ntest('a case that ends first', () => { setTimeout(() => { throw new Error('late'); }, 1); });\n");
  try {
    const said = [];
    run([relative(process.cwd(), good), relative(process.cwd(), subject)], [], { out: (line) => said.push(line) });
    const retrying = said.find((l) => l.startsWith('# RETRYING'));
    assert.ok(retrying, said.join('\n'));
    assert.match(retrying, /\(no case named: test failed\)$/, retrying);
    assert.ok(!retrying.includes(`(${relative(process.cwd(), subject)})`), retrying);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the retry breadcrumb is on stdout, where the gate quotes it', () => {
  const f = fixture('flaky');
  const env = { ...childEnv(), WEAVE_TEST_MANAGER_DIR: join(f.dir, 'manager'), WEAVE_TEST_JOB: '',
    WEAVE_TEST_MIN_FREE_GB: '0', WEAVE_TEST_MIN_MEMORY_PERCENT: '0', WEAVE_TEST_MAX_LOAD: '99999' };
  try {
    const out = execFileSync(process.execPath, ['scripts/test.mjs', f.good, f.subject],
      { cwd: ROOT, encoding: 'utf8', env });
    assert.match(out, /# RETRYING 1 file\(s\) that failed:/);
    assert.match(out, /# RETRIED and green:/);
  } finally {
    execFileSync(process.execPath, ['scripts/test.mjs', '--stop'], { cwd: ROOT, env });
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('importing the runner does not start the suite', () => {
  const out = execFileSync(process.execPath, ['-e',
    "import('./scripts/test.mjs').then((m) => console.log('retries', m.RETRIES))"],
  { cwd: ROOT, encoding: 'utf8' });
  assert.equal(out.trim(), `retries ${RETRIES}`);
  assert.doesNotMatch(out, /TAP version|recursively/, 'importing ran no tests');
});

test('the run finds every suite, and keeps the reporter it would have had', () => {
  const onDisk = readdirSync(join(ROOT, 'test'), { recursive: true })
    .filter((f) => f.endsWith('.test.mjs')).map((f) => `test/${f}`).sort();
  assert.deepEqual(testFiles(), onDisk, 'the walk is the whole suite and nothing else');
  assert.ok(onDisk.includes('test/regression/lifecycle.test.mjs'), 'and it descends');
  assert.ok(onDisk.length > 150, `the suite is there (${onDisk.length} files)`);

  for (const [tty, want] of [[true, 'spec'], [false, 'tap']]) {
    const args = argsFor(['test/x.test.mjs'], '/tmp/f', [], tty);
    assert.ok(args.includes(`--test-reporter=${want}`), `${want} survives the collector`);
    assert.equal(args.at(-1), 'test/x.test.mjs', 'the files come last');
    assert.equal(args.filter((a) => a === '--test-reporter-destination=stdout').length, 1);
  }
});

test('default node discovery does not launch the suite through scripts/test.mjs (Issue #435)', () => {
  const dir = tempDir('weave-discovery-');
  try {
    mkdirSync(join(dir, 'scripts'));
    mkdirSync(join(dir, 'test'));
    for (const file of ['test.mjs', 'lanes.mjs', 'failed-files.mjs']) writeFileSync(join(dir, 'scripts', file), read(`scripts/${file}`));
    const marker = join(dir, 'runs');
    writeFileSync(join(dir, 'test', 'sentinel.test.mjs'),
      `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(marker)}, 'run\\n');`);
    execFileSync(process.execPath, ['--test', '--test-concurrency=1'], { cwd: dir, encoding: 'utf8', env: childEnv(), timeout: 20000 });
    assert.equal(readFileSync(marker, 'utf8'), 'run\n', 'discovery runs the fixture once; the runner must not run it again');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('browser suites run in their own lane, capped at half the cores', () => {
  const { unit, browser } = lanes(['test/a.test.mjs', 'test/grid-range-browser.test.mjs', 'test/nav.test.mjs', 'test/test-runner.test.mjs']);
  assert.ok(browser.includes('test/grid-range-browser.test.mjs'), 'a -browser suite is in the browser lane');
  assert.ok(browser.includes('test/nav.test.mjs'), 'and so is a suite that drives the browser harness without the suffix');
  assert.ok(unit.includes('test/test-runner.test.mjs') && unit.includes('test/a.test.mjs'), 'the rest are not');
  assert.equal(browserConcurrency(10), 5);
  assert.equal(browserConcurrency(2), 1);
  assert.equal(browserConcurrency(1), 1, 'never zero');

  const cap = argsFor(['test/x-browser.test.mjs'], '/tmp/f', [], false, 4);
  assert.ok(cap.includes('--test-concurrency=4'), 'the browser lane carries its cap');
  assert.ok(!argsFor(['test/x.test.mjs'], '/tmp/f', [], false).some((a) => a.startsWith('--test-concurrency')), 'the unit lane keeps node\'s default');
  const mine = argsFor(['test/x-browser.test.mjs'], '/tmp/f', ['--test-concurrency=1'], false, 4);
  assert.deepEqual(mine.filter((a) => a.startsWith('--test-concurrency')), ['--test-concurrency=1'], 'a caller\'s own cap wins');
});

test('both lanes run, and a red one lane is red overall', () => {
  const f = fixture('broken');
  try {
    const browserish = join(f.dir, 'late-browser.test.mjs');
    const mark = join(f.dir, 'late-ran');
    writeFileSync(browserish, `import test from 'node:test';\nimport { writeFileSync } from 'node:fs';\ntest('late', () => writeFileSync(${JSON.stringify(mark)}, '1'));\n`);
    const said = [];
    const code = run([f.good, f.subject, browserish], [], { out: (l) => said.push(l), browserCheck: () => null });
    assert.equal(code, 1, 'the unit lane\'s red is the verdict');
    assert.ok(readdirSync(f.dir).includes('late-ran'), 'the browser lane still ran, so one gate names every red');
    assert.equal(said.at(-1), '# RESULT red: unit lane red, browser lane green', 'one closing line speaks for both lanes (Issue #557)');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('a missing browser fails the run before any lane starts (Issue #557)', () => {
  const f = fixture('broken');
  try {
    const browserish = join(f.dir, 'late-browser.test.mjs');
    writeFileSync(browserish, `import test from 'node:test';\nimport { writeFileSync } from 'node:fs';\ntest('late', () => writeFileSync(${JSON.stringify(join(f.dir, 'late-ran'))}, '1'));\n`);
    const said = [];
    const code = run([f.good, browserish], [], { out: (l) => said.push(l), browserCheck: () => "browserType.launch: Executable doesn't exist at /nowhere" });
    assert.equal(code, 1);
    assert.ok(!readdirSync(f.dir).includes('late-ran'), 'the browser lane never started');
    assert.match(said.join('\n'), /# BROWSER MISSING: browserType\.launch: Executable doesn't exist at \/nowhere/);
    assert.match(said.join('\n'), /npx playwright install chromium/, 'the line names the fix');
    assert.equal(said.at(-1), '# RESULT red: browser missing, no lane ran');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('a run with no browser suite never checks for a browser (Issue #557)', () => {
  const f = fixture('flaky');
  try {
    const said = [];
    const code = run([f.good], [], { out: (l) => said.push(l), browserCheck: () => { throw new Error('checked'); } });
    assert.equal(code, 0);
    assert.equal(said.at(-1), '# RESULT green: unit lane green');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('the browser check reports a launch that cannot find its executable (Issue #557)', () => {
  const empty = tempDir('weave-no-browsers-');
  try {
    const env = { ...childEnv(), PLAYWRIGHT_BROWSERS_PATH: empty };
    const problem = browserProblem(env);
    assert.ok(!problem.includes('\n'), 'one line');
    if (problem !== PLAYWRIGHT_MISSING) assert.match(problem, /Executable doesn't exist/);
  } finally { rmSync(empty, { recursive: true, force: true }); }
});

test('the browser check refuses a checkout that cannot resolve playwright (Issue #1675)', () => {
  const bare = tempDir('weave-no-playwright-');
  const problem = browserProblem(childEnv(), bare);
  assert.equal(problem, PLAYWRIGHT_MISSING);
  assert.match(problem, /npm ci --prefix \.github\/test-tools/, 'the refusal names the install line');
  assert.ok(!problem.includes('\n'), 'one line');
});

test('the browser check refuses a playwright that does not match the pinned version (Issue #2009)', () => {
  const parent = tempDir('weave-stray-playwright-');
  const root = join(parent, 'checkout');
  const stray = join(parent, 'node_modules', 'playwright');
  mkdirSync(stray, { recursive: true });
  mkdirSync(join(root, '.github', 'test-tools'), { recursive: true });
  writeFileSync(join(stray, 'package.json'), JSON.stringify({ name: 'playwright', version: '1.57.0', main: 'index.js', exports: { '.': './index.js', './package.json': './package.json' } }));
  writeFileSync(join(stray, 'index.js'), 'module.exports = { chromium: { launch: async () => ({ close: async () => {} }) }, devices: {} };');
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, '.github', 'test-tools', 'package.json'), JSON.stringify({ devDependencies: { playwright: '1.62.1' } }));
  try {
    const problem = browserProblem(childEnv(), root);
    assert.equal(problem, PLAYWRIGHT_MISSING);
  } finally { rmSync(parent, { recursive: true, force: true }); }
});

test('a phone missing from the installed playwright names the device and the pinned version (Issue #2009)', () => {
  const src = read('test/lib/browser.mjs');
  assert.match(src, /listedPhone[\s\S]{0,400}throw new Error\(`playwright[^`]*\$\{name\}[^`]*test-tools/, 'listedPhone throws a message naming the device and the pin');
});

test('a checkout without the playwright module never starts the browser lane (Issue #1675)', () => {
  const bare = tempDir('weave-no-playwright-');
  const f = fixture('flaky');
  const browserish = join(f.dir, 'late-browser.test.mjs');
  writeFileSync(browserish, `import test from 'node:test';\nimport { writeFileSync } from 'node:fs';\ntest('late', () => writeFileSync(${JSON.stringify(join(f.dir, 'late-ran'))}, '1'));\n`);
  try {
    const said = [];
    const code = run([f.good, browserish], [], { out: (l) => said.push(l), browserCheck: () => browserProblem(childEnv(), bare) });
    assert.equal(code, 1);
    assert.ok(!readdirSync(f.dir).includes('late-ran'), 'the browser lane never started');
    assert.match(said.join('\n'), /# BROWSER MISSING: playwright is not installed/);
    assert.ok(!said.join('\n').includes('npx playwright install'), 'the hint names the module install, not the browser download');
    assert.equal(said.at(-1), '# RESULT red: browser missing, no lane ran');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('npm test exits non-zero before any lane starts when the browser is missing (Issue #557)', () => {
  const f = fixture('flaky');
  const browserish = join(f.dir, 'late-browser.test.mjs');
  writeFileSync(browserish, "import test from 'node:test';\ntest('late', () => {});\n");
  const env = { ...childEnv(), PLAYWRIGHT_BROWSERS_PATH: join(f.dir, 'no-browsers'), WEAVE_TEST_MANAGER_DIR: join(f.dir, 'manager'), WEAVE_TEST_JOB: '',
    WEAVE_TEST_MIN_FREE_GB: '0', WEAVE_TEST_MIN_MEMORY_PERCENT: '0', WEAVE_TEST_MAX_LOAD: '99999' };
  try {
    let out = '', status = 0;
    try { execFileSync(process.execPath, ['scripts/test.mjs', f.good, browserish], { cwd: ROOT, encoding: 'utf8', env, timeout: 120000 }); }
    catch (error) { out = error.stdout; status = error.status; }
    assert.equal(status, 1);
    assert.match(out, /# BROWSER MISSING: /);
    assert.match(out, /# RESULT red: browser missing, no lane ran/);
    assert.doesNotMatch(out, /^(?:not )?ok \d+ /m, 'no test ran before the exit');
  } finally {
    execFileSync(process.execPath, ['scripts/test.mjs', '--stop'], { cwd: ROOT, env });
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('an empty selection is refused instead of voting on nothing (Feature #236)', () => {
  assert.throws(() => run([]), /Empty test selection/);
});

test('a lane cannot fall through to the real ~/.weave keystore (Issue #949)', () => {
  const dir = tempDir('weave-runner-home-');
  const mark = join(dir, 'resolved.json');
  const engine = pathToFileURL(join(ROOT, 'src/engine.js')).href;
  const file = join(dir, 'keystore-default.test.mjs');
  writeFileSync(file, `import test from 'node:test';
import { writeFileSync } from 'node:fs';
test('resolves the default keystore path', async () => {
  const { Weave } = await import(${JSON.stringify(engine)});
  writeFileSync(${JSON.stringify(mark)}, JSON.stringify({
    keystore: new Weave().keystorePath,
    data: process.env.WEAVE_DATA,
  }));
});
`);
  try {
    const said = [];
    const code = run([file], [], { out: (l) => said.push(l) });
    assert.equal(code, 0, said.join('\n'));
    const seen = JSON.parse(readFileSync(mark, 'utf8'));
    const home = userInfo().homedir;
    assert.ok(seen.keystore, 'the lane resolved a keystore path');
    assert.ok(!seen.keystore.startsWith(home),
      `a test that skips the keystore override wrote the developer's own keystore: ${seen.keystore}`);
    assert.ok(seen.data && !seen.data.startsWith(home),
      `a test that skips --data reached the developer's own workspace: ${seen.data}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
