#!/usr/bin/env node

import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { availableParallelism, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';
import { testFiles, lanes } from './lanes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPORTER = pathToFileURL(join(ROOT, 'scripts/failed-files.mjs')).href;
const CI_REPORTER = `--test-reporter=${pathToFileURL(join(ROOT, 'scripts/ci-test-reporter.mjs')).href}`;

export const RETRIES = 1;

export { testFiles, lanes };

export const browserConcurrency = (cores = availableParallelism()) => Math.max(1, Math.floor(cores / 2));

export function argsFor(files, failedPath, extraArgs = [], tty = process.stdout.isTTY, cap = 0) {
  const capped = cap && !extraArgs.some((a) => a.startsWith('--test-concurrency'));
  return [
    '--test',
    `--test-reporter=${tty ? 'spec' : 'tap'}`, '--test-reporter-destination=stdout',
    `--test-reporter=${REPORTER}`, `--test-reporter-destination=${failedPath}`,
    ...(capped ? [`--test-concurrency=${cap}`] : []),
    ...extraArgs,
    ...files,
  ];
}

export function readFailedCases(failedPath) {
  if (!existsSync(failedPath)) return [];
  return readFileSync(failedPath, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)
    .map((line) => { try { return JSON.parse(line); } catch { return null; } })
    .filter((entry) => entry?.file).map(({ file, cases = [] }) => ({ file, cases }));
}

export function readFailed(failedPath) {
  return readFailedCases(failedPath).map((entry) => entry.file);
}

const namedFailure = ({ file, cases }) => `${file} (${cases.map((c) => c.name ?? `no case named: ${c.error}`).join('; ') || 'no case named'})`;

export const childEnv = ({ NODE_TEST_CONTEXT, ...rest } = process.env) => rest;

export const PLAYWRIGHT_MISSING = 'playwright is not installed in this checkout: npm ci --prefix .github/test-tools && ln -s .github/test-tools/node_modules node_modules';

export function browserProblem(env = process.env, root = ROOT) {
  let modulePath;
  try {
    const req = createRequire(join(root, 'package.json'));
    const pinned = JSON.parse(readFileSync(join(root, '.github/test-tools/package.json'), 'utf8')).devDependencies.playwright;
    if (JSON.parse(readFileSync(req.resolve('playwright/package.json'), 'utf8')).version !== pinned) return PLAYWRIGHT_MISSING;
    modulePath = req.resolve('playwright');
  } catch { return PLAYWRIGHT_MISSING; }
  const kind = env.WEAVE_BROWSER || 'chromium';
  const probe = `import(${JSON.stringify(pathToFileURL(modulePath).href)}).then(async (m) => { const pw = m.default || m; await (await pw[${JSON.stringify(kind)}].launch()).close(); })`
    + `.catch((e) => { process.stderr.write(String(e.message).split('\\n')[0]); process.exit(1); });`;
  const r = spawnSync(process.execPath, ['-e', probe], { env, encoding: 'utf8', timeout: 60_000 });
  if (r.error) return `${kind} did not launch: ${r.error.message}`;
  return r.status === 0 ? null : (r.stderr.trim().split('\n')[0] || `${kind} did not launch (exit ${r.status})`);
}

export function run(files, extraArgs = [], opts = {}) {
  if (!files.length) throw new Error('Empty test selection refused');
  const { out = console.log, browserCheck = () => browserProblem(opts.env ?? childEnv()) } = opts;
  const { unit, browser } = lanes(files);
  if (browser.length) {
    const problem = browserCheck();
    if (problem) {
      out(`# BROWSER MISSING: ${problem}`);
      if (problem !== PLAYWRIGHT_MISSING) out(`# Install it with \`npx playwright install ${process.env.WEAVE_BROWSER || 'chromium'}\` from this checkout, then rerun.`);
      out('# RESULT red: browser missing, no lane ran');
      return 1;
    }
  }
  let code = 0;
  const said = [];
  for (const [name, lane, cap] of [['unit', unit, 0], ['browser', browser, browserConcurrency()]]) {
    if (!lane.length) continue;
    const status = runLane(lane, extraArgs, cap, opts);
    said.push(`${name} lane ${status ? 'red' : 'green'}`);
    code = status || code;
  }
  out(`# RESULT ${code ? 'red' : 'green'}: ${said.join(', ')}`);
  return code;
}

export function sandboxHome(dir) {
  const home = join(dir, 'home', '.weave');
  mkdirSync(home, { recursive: true });
  return { WEAVE_KEYSTORE: join(home, 'keystore.json'), WEAVE_DATA: join(home, 'workspace.json'), WEAVE_KEYCHAIN: join(home, 'sandbox.keychain-db') };
}

const LANE_PRELOAD_SOURCE = `import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
for (const name of ['spawn', 'spawnSync']) {
  const original = childProcess[name];
  childProcess[name] = function (file, ...rest) { return original.call(this, file === '/usr/bin/security' ? 'security' : file, ...rest); };
}
syncBuiltinESMExports();`;
const KEYCHAIN_GUARD = `--import=data:text/javascript,${encodeURIComponent(LANE_PRELOAD_SOURCE)}`;
const guardedOptions = (options = '') => [options, KEYCHAIN_GUARD].filter(Boolean).join(' ');

function report(type, entries, env, extraArgs) {
  if (!env.WEAVE_CI_REPORT || !extraArgs.includes(CI_REPORTER)) return;
  appendFileSync(env.WEAVE_CI_REPORT, entries.map((entry) => `${JSON.stringify({ type, data: { ...entry, file: relative(ROOT, resolve(ROOT, entry.file)).split('\\').join('/') } })}\n`).join(''));
}

function recordRetried(entries, out, env, extraArgs) {
  out(`# RETRIED and green: ${entries.length} file(s) failed the first run and passed the second: ${entries.map((e) => e.file).join(' ')}`);
  report('retried', entries, env, extraArgs);
}

function runLane(files, extraArgs, cap, { retries = RETRIES, out = console.log, env = childEnv() } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'weave-test-'));
  const laneEnv = { ...env, ...sandboxHome(dir), NODE_OPTIONS: guardedOptions(env.NODE_OPTIONS) };
  try {
    let attempt = files;
    let before = [];
    for (let i = 0; ; i++) {
      const failedPath = join(dir, `failed-${i}`);
      const status = spawnSync(process.execPath, argsFor(attempt, failedPath, extraArgs, undefined, cap),
        { cwd: ROOT, stdio: 'inherit', env: laneEnv }).status;
      const cases = status === 0 ? [] : readFailedCases(failedPath);
      const failed = cases.map((entry) => entry.file);
      const green = !i ? [] : status === 0 ? attempt : failed.length ? attempt.filter((f) => !failed.includes(f)) : [];
      if (green.length) recordRetried(green.map((file) => before.find((entry) => entry.file === file) ?? { file, cases: [] }), out, env, extraArgs);
      if (status === 0) return 0;
      if (i >= retries || !failed.length) {
        if (i) {
          out(`# RETRIED and still red: ${failed.join(' ') || 'the run failed without naming a file'}`);
          report('still-red', failed.map((file) => ({ file })), env, extraArgs);
        }
        return status || 1;
      }
      out(`# RETRYING ${failed.length} file(s) that failed: ${cases.map(namedFailure).join(' ')}`);
      before = cases;
      attempt = failed;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (!process.env.NODE_TEST_CONTEXT && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const argv = process.argv.slice(2).filter((a) => a !== '--');
    const { request, fingerprint, NOT_ADMITTED } = await import('./test-manager.mjs');
    const control = argv.find((a) => ['--status', '--stop'].includes(a) || a.startsWith('--cancel='));
    if (control) {
      const type = control.slice(2).split('=')[0];
      const result = await request({ type, id: control.split('=')[1] }).catch((error) => {
        if (type === 'status' && ['ENOENT', 'ECONNREFUSED'].includes(error.code)) return { type: 'status', running: false };
        throw error;
      });
      console.log(JSON.stringify(result, null, 2)); process.exit(result.code || 0);
    }
    const affected = argv.includes('--affected');
    const targeted = argv.includes('--targeted');
    const base = argv.find((a) => a.startsWith('--base='))?.slice(7) || 'HEAD';
    const timeoutArg = argv.find((a) => a.startsWith('--timeout='));
    const timeout = timeoutArg ? Number(timeoutArg.slice(10)) : undefined;
    if (timeoutArg && (!Number.isFinite(timeout) || timeout < 100)) throw new Error('--timeout requires milliseconds >= 100');
    const args = argv.filter((a) => !['--affected', '--targeted', '--plan'].includes(a) && !/^--(?:base|timeout)=/.test(a));
    const valued = new Set(['--test-name-pattern', '--test-skip-pattern', '--test-concurrency', '--test-timeout']);
    for (let i = 0; i < args.length; i++) if (valued.has(args[i])) {
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`${args[i]} requires a value`);
      args.splice(i, 2, `${args[i]}=${args[i + 1]}`);
    }
    const named = args.filter((a) => !a.startsWith('-'));
    const flags = args.filter((a) => a.startsWith('-'));
    if (targeted && !named.length) throw new Error('--targeted requires a non-empty file selection');
    if (affected && named.length) throw new Error('Use --affected or explicit test files, not both');
    const selection = affected
      ? (await import('./test-selection.mjs')).affectedTests(ROOT, base)
      : { files: named.length ? [...new Set(named)] : testFiles(), mode: named.length ? 'targeted' : 'full', reasons: [named.length ? 'Explicit test selection.' : 'Full verification requested.'] };
    if (!selection.files.length) throw new Error('Empty test selection refused');
    for (const file of selection.files) if (!existsSync(resolve(ROOT, file))) throw new Error(`Test file does not exist: ${file}`);
    if (argv.includes('--plan')) { console.log(JSON.stringify(selection, null, 2)); process.exit(0); }
    if (process.env.WEAVE_TEST_JOB) process.exit(run(selection.files, flags));
    console.log(`# TEST SELECTION ${selection.mode}: ${selection.reasons.join(' ')}`);
    const lane = lanes(selection.files).browser.length ? 'browser' : 'unit';
    const result = await request({ type: 'run', root: ROOT, node: process.execPath, files: selection.files, flags, timeout, lane, scope: 'reach',
      env: childEnv(), fingerprint: fingerprint(ROOT, selection.files, 'reach') }, { start: true, onMessage(message) {
        if (message.stream) process[message.stream].write(Buffer.from(message.data, 'base64'));
        if (message.event) console.log(message.event);
      } });
    if (result.code === NOT_ADMITTED) console.log(`# TEST MANAGER NOT ADMITTED: ${result.error}`);
    else if (result.error) console.error(`# TEST MANAGER ${result.error}`);
    process.exit(result.code);
  } catch (error) { console.error(error.message); process.exit(1); }
}
