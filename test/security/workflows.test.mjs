import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(import.meta.dirname, '../../.github/workflows');
const files = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f));
const text = (f) => readFileSync(join(DIR, f), 'utf8');
const RETRY_WINDOW_SECONDS = 120;

test('every action in every workflow is pinned to a full commit SHA', () => {
  const bad = [];
  for (const f of files) {
    for (const [i, line] of text(f).split('\n').entries()) {
      const m = line.match(/^\s*-?\s*uses:\s*(\S+)(.*)$/);
      if (!m || m[1].startsWith('./')) continue;
      if (!/@[0-9a-f]{40}$/.test(m[1])) bad.push(`${f}:${i + 1} ${line.trim()}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('workflow write permissions are confined to guarded release delivery', () => {
  for (const f of files) {
    const src = text(f);
    assert.match(src, /^permissions:\n  contents: read\n/m, `${f}: top-level permissions block`);
    if (f === 'sheriff.yml') {
      const head = src.slice(0, src.indexOf('\njobs:'));
      assert.doesNotMatch(head, /(write|admin)\s*$/m, 'sheriff.yml: a top-level write permission');
      assert.match(src, /runs-on: ubuntu-24.04\n    timeout-minutes: 150\n    permissions:\n      contents: write\n      actions: write\n      pull-requests: write\n      issues: write\n    steps:/);
      assert.match(src, /github\.event\.workflow_run\.event == 'push'/);
      assert.match(src, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
      assert.match(src, /ref: main\n/);
      assert.doesNotMatch(src, /workflow_run\.head_sha|workflow_run\.head_branch \}\}|pull_request_target/);
    } else if (f === 'dev-soak.yml') {
      assert.doesNotMatch(src.slice(0, src.indexOf('\njobs:')), /(write|admin)\s*$/m, 'dev-soak.yml: a top-level write permission');
      assert.deepEqual(src.match(/^ +\S+: (write|admin)$/gm).map((l) => l.trim()), ['statuses: write']);
      assert.match(src, /timeout-minutes: 30\n    permissions:\n      contents: read\n      statuses: write\n    concurrency:/);
      assert.match(src, /github\.event\.workflow_run\.event == 'push'/);
      assert.match(src, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
      assert.match(src, /ref: main\n/);
      assert.doesNotMatch(src, /pull_request_target/);
    } else if (f !== 'release.yml') assert.doesNotMatch(src, /(write|admin)\s*$/m, `${f}: a write permission`);
    else {
      const job = (name) => src.slice(src.indexOf(`  ${name}:\n`)).split(/\n(?=  \S)/)[0];
      const publish = job('publish');
      assert.doesNotMatch(src.slice(0, src.indexOf('  publish:')), /(write|admin)\s*$/m);
      assert.match(publish, /permissions:\n      contents: write\n      actions: read/);
      assert.match(job('image'), /permissions:\n      contents: read\n      packages: write\n/);
      assert.match(job('registry'), /permissions:\n      contents: read\n      id-token: write\n/);
      assert.deepEqual(src.match(/^ +\S+: write$/gm).map((l) => l.trim()), ['contents: write', 'packages: write', 'id-token: write']);
      for (const name of ['image', 'registry']) {
        assert.match(job(name), /if: needs.publish.outputs.sha != ''/, `${name} requires a published immutable commit`);
        assert.match(job(name), /ref: \$\{\{ needs.publish.outputs.sha \}\}/, `${name} builds the immutable tested tag SHA`);
      }
      assert.match(job('image'), /needs: \[guard, publish\]/);
      assert.match(job('registry'), /needs: \[guard, publish, image\]/);
      assert.match(publish, /needs: guard/);
      assert.doesNotMatch(src, /environment:/, 'a release never deploys production; promote.yml does');
      assert.match(job('commit'), /permissions:\n      contents: read\n/, 'the tracker write needs no write credentials');
      assert.match(publish, /if: needs.guard.outputs.current == 'true'/);
      assert.match(publish, /ref: \$\{\{ needs.guard.outputs.sha \}\}/);
    }
  }
});

test('every workflow checks out the full history the history-reading tests need', () => {
  const checkouts = [];
  for (const f of files) {
    const lines = text(f).split('\n');
    for (const [i, line] of lines.entries()) {
      if (!/^\s*-\s*uses:\s*actions\/checkout@/.test(line)) continue;
      const indent = line.search(/\S/) + 2;
      const step = [line];
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() && lines[j].search(/\S/) < indent) break;
        step.push(lines[j]);
      }
      checkouts.push({ at: `${f}:${i + 1}`, full: /^\s*fetch-depth:\s*0\s*(#.*)?$/m.test(step.join('\n')) });
    }
  }
  assert.deepEqual(files.filter((f) => !checkouts.some((c) => c.at.startsWith(`${f}:`))), [], 'a workflow that never checks out the repository');
  assert.deepEqual(checkouts.filter((c) => !c.full).map((c) => c.at), [], 'a checkout step without `fetch-depth: 0`');
});

test('security.yml runs on push to main, on pull requests and weekly, and calls the scan script', () => {
  const src = text('security.yml');
  assert.match(src, /^on:\n  push:\n    branches: \[main\]\n  pull_request:\n  schedule:\n(?:    #.*\n)*    - cron: "\d+ \d+ \* \* 1"/m);
  assert.match(src, /node scripts\/security-scan\.mjs/);
});


test('release validates main CI before checking out the tested SHA with write credentials', () => {
  const src = text('release.yml');
  assert.match(src, /^on:\n  workflow_dispatch:\n/m);
  assert.doesNotMatch(src, /workflow_call:|^  push:/m);
  assert.doesNotMatch(text('test.yml'), /release\.yml/);
  assert.match(src, /workflow_run: # zizmor: ignore\[dangerous-triggers\]\n    workflows: \[tests\]\n    types: \[completed\]\n    branches: \[main\]/);
  assert.match(src, /github.event.workflow_run.conclusion == 'success'/);
  assert.match(src, /github.event.workflow_run.head_repository.full_name == github.repository/);
  assert.match(src, /github.event.workflow_run.event == 'push'/);
  assert.match(src, /inputs.run_id \|\| github.event.workflow_run.id/);
  assert.match(src, /needs.publish.outputs.state == 'published' \|\| github.event_name == 'workflow_dispatch'/);
  assert.match(src, /HISTORICAL: \$\{\{ github.event_name == 'workflow_dispatch' && inputs.historical \}\}/);
  assert.match(src, /github.ref == 'refs\/heads\/main'/);
  assert.match(src, /node scripts\/github-release\.mjs --guard/);
  const checkouts = (src.match(/uses: actions\/checkout@/g) ?? []).length;
  assert.equal(checkouts, 6);
  assert.equal((src.match(/persist-credentials: false/g) ?? []).length, checkouts, 'every checkout drops its credentials');
  assert.doesNotMatch(src, /pull_request_target|download-artifact/);
});

test('dev.yml gates ready pull requests in seconds and swaps dev on every main push', () => {
  const src = text('dev.yml');
  assert.match(src, /^on:\n  pull_request:\n    types: \[opened, synchronize, reopened, ready_for_review\]\n  push:\n    branches: \[main\]\n/m);
  const gate = src.slice(src.indexOf('  gate:'), src.indexOf('  deploy:'));
  const deploy = src.slice(src.indexOf('  deploy:'));
  assert.match(gate, /name: Dev gate\n    if: github.event_name == 'pull_request' && !github.event.pull_request.draft\n/);
  assert.match(gate, /timeout-minutes: [1-3]\n/);
  assert.match(gate, /node --check/);
  assert.match(gate, /\/api\/health/);
  assert.doesNotMatch(gate, /secrets\./);
  assert.match(deploy, /if: github.event_name == 'push'\n/);
  assert.match(deploy, /group: dev-deploy\n      cancel-in-progress: true/);
  assert.match(deploy, /DEV_DEPLOY_TOKEN: \$\{\{ secrets.DEV_DEPLOY_TOKEN \}\}/);
  assert.doesNotMatch(deploy.split('run: |')[1], /\$\{\{/, 'no expression is spliced into the deploy script');
  assert.match(deploy, /_supervisor\/check/);
  assert.match(deploy, /\.supervisor\.commit/);
  assert.match(deploy, /-H "X-Weave-Deploy-Token: \$DEV_DEPLOY_TOKEN" https:\/\/dev\.weave\.grunion\.ai\/api\/health/, 'the supervisor block answers the deploy token only (Issue #1650)');
});

test('the Dev gate Boot step outwaits a slow docs-workspace seed inside the job budget and fails at once when the server exits (Issue #1481)', () => {
  const src = text('dev.yml');
  const gate = src.slice(src.indexOf('  gate:'), src.indexOf('  deploy:'));
  const boot = gate.slice(gate.indexOf('- name: Boot'));
  const polls = Number(boot.match(/for _ in \$\(seq (\d+)\)/)?.[1]);
  const nap = Number(boot.match(/sleep (\d+(?:\.\d+)?)\n/)?.[1]);
  const window = polls * nap;
  const budget = Number(gate.match(/timeout-minutes: (\d+)\n/)?.[1]) * 60;
  assert.ok(window >= 95 * 1.5, `the boot waits ${window} s, at least half again the 95 s a seeding runner took on 2026-11-08`);
  assert.ok(window + 25 <= budget, `the ${window} s boot wait leaves the job's ${budget} s cap room for checkout, setup and syntax`);
  assert.match(boot, /serve [^\n]*&\n\s*server=\$!\n/, 'the step keeps the server pid');
  assert.match(boot, /kill -0 "\$server" \|\| exit 1/, 'a server that exits fails the step at once, so the longer wait costs nothing on a real fault');
});

test('dev.yml waits for dev to report the commit instead of failing on a check error', () => {
  const script = text('dev.yml').split('run: |').at(-1);
  assert.doesNotMatch(script, /\|\| body=''\n\s*echo/, 'an unanswered check is no longer the whole verdict');
  assert.match(script, /for round in/, 'the check is retried in rounds');
  assert.match(script, /seq 12/, 'each round polls dev for a minute before checking again');
  const fail = script.slice(script.indexOf('exit 1'));
  assert.match(script, /= skipped \]/, 'a skipped verdict still fails at once');
  assert.match(script, /= waiting \]/, 'a GitHub throttle is a wait, not a failed deploy (Issue #1068)');
  assert.match(script, /sleep "\$nap"/, 'the step sleeps until the reset the supervisor named');
  assert.ok(fail.length > 0);
});

test('no workflow names the floating ubuntu-latest runner, so an Ubuntu bump is a deliberate edit', () => {
  const floating = [];
  for (const f of files) {
    for (const [i, line] of text(f).split('\n').entries()) {
      if (/ubuntu-latest/.test(line)) floating.push(`${f}:${i + 1} ${line.trim()}`);
    }
  }
  assert.deepEqual(floating, [], 'pin the runner by name, as every gating job already does');
});

test('every workflow download of a release asset retries a transient failure and cannot hang', () => {
  const downloads = [];
  for (const f of files) {
    for (const [i, line] of text(f).split('\n').entries()) {
      if (!/\/releases\/download\//.test(line)) continue;
      const at = `${f}:${i + 1}`;
      if (!/\bcurl\b/.test(line)) {
        downloads.push(`${at} the whole curl on one line, where this test can read its flags`);
        continue;
      }
      const retry = line.match(/--retry\s+(\d+)/);
      if (!retry || Number(retry[1]) < 3) downloads.push(`${at} --retry 3 or more`);
      if (!/--retry-all-errors\b/.test(line)) downloads.push(`${at} --retry-all-errors`);
      const delay = line.match(/--retry-delay\s+(\d+)/);
      if (!delay) downloads.push(`${at} --retry-delay`);
      if (!/--max-time\s+\d+/.test(line)) downloads.push(`${at} --max-time`);
      if (retry && delay) {
        const window = Number(retry[1]) * Number(delay[1]);
        if (window < RETRY_WINDOW_SECONDS) downloads.push(`${at} retries span ${window}s, under the ${RETRY_WINDOW_SECONDS}s a release-CDN outage outlasts`);
        const cap = line.match(/--retry-max-time\s+(\d+)/);
        if (cap && Number(cap[1]) < window) downloads.push(`${at} --retry-max-time ${cap[1]} cuts the ${window}s retry window short`);
      }
    }
  }
  assert.deepEqual(downloads, [], 'one 504 from the release-asset CDN fails a required check (Issues #1419, #1490)');
});

test('a scanner that cannot be downloaded reads as a network failure, not as a finding in the repository', () => {
  const step = text('security.yml').split(/^      - name: /m).find((s) => s.startsWith('install gitleaks'));
  assert.ok(step, 'security.yml still installs the scanners in a named step');
  const firstChecksum = step.indexOf('sha256sum');
  const lastDownload = step.lastIndexOf('/releases/download/');
  assert.ok(firstChecksum > lastDownload, 'every scanner downloads before the first checksum, so one trap covers the whole network phase');

  const trap = step.match(/^\s*trap '([^']*)' ERR$/m);
  assert.ok(trap, 'the download phase carries an ERR trap that names the failure');
  assert.match(trap[1], /::error::/, 'the trap writes a GitHub error annotation');
  assert.match(trap[1], /network/i, 'the annotation names the network');
  assert.match(trap[1], /not a security finding/i, 'the annotation says the repository went unscanned');

  const cleared = step.search(/^\s*trap - ERR$/m);
  assert.ok(cleared > 0, 'the trap is cleared again');
  assert.ok(cleared < firstChecksum, 'the trap is cleared before the first checksum, so a bad pin is never blamed on the network');
});

test('release pushes the image at most twice, and the second push runs only after the first one failed', () => {
  const src = text('release.yml');
  const image = src.slice(src.indexOf('  image:\n')).split(/\n(?=  \S)/)[0];
  const pushes = image.split(/\n(?=      - )/).filter((s) => /uses: docker\/build-push-action@/.test(s));
  assert.equal(pushes.length, 2);
  const [first, retry] = pushes;
  assert.match(first, /^      - id: push\n        continue-on-error: true\n        uses: /);
  assert.match(retry, /^      - if: steps\.push\.outcome == 'failure'\n        uses: /);
  assert.equal(retry.match(/uses: (\S+)/)[1], first.match(/uses: (\S+)/)[1]);
  const inputs = (s) => s.slice(s.indexOf('        with:\n')).trimEnd();
  assert.equal(inputs(retry), inputs(first));
});
