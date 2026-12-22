import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { QUARANTINE, quarantinedRed } from './ci-test.mjs';

export const REPO = 'grunion-ai/weave';
export const BISECT_CAP = 4;
export const WORKFLOW = '.github/workflows/test.yml';
export const BRANCH_PREFIX = 'sheriff/revert-';
export const TRACKER = 'https://weave.grunion.ai/w/weave';
const BOT = ['-c', 'user.name=weave-sheriff', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com'];

export const short = (sha) => String(sha).slice(0, 10);
export const subjectOf = (message = '') => String(message).split('\n')[0];
export const probeTitle = (sha) => `tests at ${sha}`;

export function isRevert(message = '') {
  const subject = subjectOf(message);
  return /^revert\b/i.test(subject) || /^sheriff: revert\b/i.test(subject) || /This reverts commit [0-9a-f]{7,40}/.test(message);
}

export function eligible(run, repo = REPO, conclusions = ['failure']) {
  if (run.name !== 'tests' || String(run.path ?? '').split('@')[0] !== WORKFLOW) return 'not the tests workflow';
  if (run.event !== 'push' || run.head_branch !== 'main') return 'not a main push';
  if (run.head_repository?.full_name !== repo) return 'not this repository';
  if (run.status !== 'completed') return 'not a completed run';
  if (!conclusions.includes(run.conclusion)) return `conclusion ${run.conclusion} is no signal`;
  if (!/^[0-9a-f]{40}$/.test(run.head_sha ?? '')) return 'no head commit';
  return null;
}

export function rerunVerdict(gate) {
  return gate === 'success' || gate === 'failure' ? gate : 'unknown';
}

export function gateVerdict(jobs = []) {
  const gate = jobs.find((j) => j.name === 'CI gate')?.conclusion ?? null;
  const shards = jobs.filter((j) => j.name !== 'CI gate');
  return gate === 'failure' && !shards.some((j) => j.conclusion === 'failure') && shards.some((j) => j.conclusion === 'cancelled') ? 'cancelled' : gate;
}

export const flakeName = (file) => `Error: ${file} flakes on main`;

const FLAKE_OUTCOMES = {
  'retried-green': 'failed, then passed on the in-shard retry',
  'rerun-green': 'failed, then passed on rerun',
  'stayed-red': 'failed and stayed red after a rerun; the sheriff escalated instead of reverting',
  'quarantined-red': 'failed on both tries while quarantined, so it did not gate the run',
  'no-verdict': 'failed with no retry verdict, because the shard ended before its retry answered; the sheriff escalated instead of convicting a commit',
};

export const INSTALL_STEP = /^Install (?:browsers and system dependencies|Chromium)$/;

export const failedStep = (job = {}) => (job.steps ?? []).find((s) => s.conclusion === 'failure')?.name ?? null;

export const flakeStep = (jobs = []) => {
  const steps = [...new Set(jobs.map((j) => j.step).filter(Boolean))];
  return steps.length === 1 ? steps[0] : null;
};

export const flakeRows = ({ files = [], jobs = [] }) => {
  const install = jobs.length > 0 && jobs.every((j) => j.step && INSTALL_STEP.test(j.step));
  const names = install || !files.length ? jobs.map((j) => j.name) : files;
  return names.length ? names : ['the tests suite'];
};

const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim();
const hasCaseName = (entry) => Boolean(typeof entry === 'string' ? entry : entry?.name);

function caseText(entry) {
  if (typeof entry === 'string') return oneLine(entry).slice(0, 120);
  const head = entry.name ? oneLine(entry.name).slice(0, 120) : 'no case named';
  const error = entry.error ? ` \u2014 ${oneLine(entry.error).slice(0, 200)}` : '';
  const at = entry.at ? ` at ${entry.at}` : '';
  const from = entry.from && entry.from !== entry.at ? `, called at ${entry.from}` : '';
  return `${head}${error}${at}${from}`;
}

export function flakeLine({ at, sha, url, outcome = 'rerun-green', step = null, shard = null, job = null, cases = [] }) {
  const what = FLAKE_OUTCOMES[outcome];
  if (!what) throw new Error(`unknown flake outcome ${outcome}`);
  const listed = cases.slice(0, 3).map(caseText);
  const named = listed.length
    ? ` (${cases.some(hasCaseName) ? `failing case${listed.length > 1 ? 's' : ''}: ` : ''}${listed.join('; ')})`
    : (shard ? ' (no case named)' : '');
  return `${at} ${short(sha)} ${what}${shard ? `, in ${shard}` : ''}${job ? ` job=${job}` : ''}${step ? ` at the ${step} step` : ''}${named}: ${url}`;
}

export const FLAKE_LOG = 'Flake log kept by the sheriff. Each line is one main run: what failed there, whether a retry or a rerun of its jobs passed, and the run link.';

const retriedEntry = (record) => (typeof record === 'string' ? { file: record, cases: [] } : { file: record.file, cases: record.cases ?? [] });

export function retriedFlakes(results, attempt, quarantine = QUARANTINE) {
  const flakes = [];
  const failedCases = (result, file) => [...new Set((result.cases ?? []).filter((c) => c.file === file && !c.pass).map((c) => c.name))];
  const reported = (cases) => cases.filter((c) => c && (c.name || c.error));
  for (const result of results) {
    if (attempt && Number(result.attempt ?? 1) !== Number(attempt)) continue;
    for (const entry of (result.retried ?? []).map(retriedEntry).filter((e) => (result.files ?? []).includes(e.file))) {
      const detail = reported(entry.cases);
      flakes.push({ file: entry.file, shard: result.id, cases: detail.length ? detail : failedCases(result, entry.file) });
    }
    for (const file of quarantinedRed({ ...result, files: result.files ?? [] }, quarantine)) flakes.push({ file, shard: result.id, cases: failedCases(result, file), outcome: 'quarantined-red' });
  }
  return flakes.sort((a, b) => a.file.localeCompare(b.file));
}

export async function shardJobs(io, id, attempt) {
  try {
    const jobs = (await io.jobs?.(id, attempt)) ?? [];
    return new Map(jobs.filter((j) => j.name !== 'CI gate').map((j) => [String(j.name).split(/\s+/).at(-1), j.id]));
  } catch (error) {
    io.log(`could not read the jobs of run ${id}, so no flake line names one: ${error.message}`);
    return new Map();
  }
}

export async function recordRetries(runId, io, { attempt } = {}) {
  const run = attempt ? await io.attempt(runId, attempt) : await io.run(runId);
  const why = eligible(run, io.repo ?? REPO, ['success', 'failure']);
  if (why) {
    io.log(`skip: ${why}`);
    return { action: 'skip', run: run.id, reason: why };
  }
  const flakes = retriedFlakes(await io.shardResults(run.id), attempt ?? run.run_attempt);
  const jobs = flakes.length ? await shardJobs(io, run.id, attempt ?? run.run_attempt) : new Map();
  for (const flake of flakes) await io.logRetried({ ...flake, run, job: jobs.get(flake.shard) ?? null });
  io.log(flakes.length ? `passed only on the in-shard retry: ${flakes.map((f) => f.file).join(', ')}` : 'no file passed only on its in-shard retry');
  return { action: 'retries', run: run.id, files: flakes.map((f) => f.file) };
}

export const REOPEN = { Issue: { from: 'Fixed', to: 'Open' }, Feature: { from: 'Shipped', to: 'Building' } };

export const AREA_PATHS = [
  ['Vendor', /^(?:public|src)\/vendor\/|^scripts\/(?:vendor-|trim-tabler)/],
  ['Security', /^test\/security\/|^SECURITY\.md$|^src\/keystore\.js$|^scripts\/(?:security-scan|exposure)\.mjs$/],
  ['Gate', /^\.github\/|^test\/lib\/|^scripts\/(?:ci[-/]|test|failed-files|quality-)|sheriff|-budget-browser\.test\.mjs$/],
  ['MCP', /(?:^|[/-])mcp[-.]/],
  ['Auth', /^src\/(?:access|oidc|auth-page)\.js$|(?:^|[/-])(?:auth|oidc|invite|sign-?in|sign-?up)[-.]/],
  ['Hosting', /^(?:Dockerfile|railway\.json)$|docker|(?:^|[/-])(?:supervisor|promote|update-check|soak)[-.]|^scripts\/(?:github-release|release-commit)\.mjs$/],
  ['Formula', /formula/],
  ['Import', /(?:^|[/-])(?:import|csv)[-.]/],
  ['Editor', /(?:^|[/-])(?:editor|doc-editor|markdown|vditor)[-.]/],
  ['Flicker', /flicker/],
  ['Toast', /toast/],
  ['Loader', /loader|skeleton/],
  ['Dock', /dock/],
  ['Picker', /picker|(?:^|[/-])(?:menu|popover)[-.]/],
  ['Nav', /crumb|sidebar|launcher|permalink|(?:^|[/-])nav[-.]/],
  ['Fields', /(?:^|[/-])fields?[-.]/],
  ['Grid', /grid|(?:^|[/-])(?:board|cell|column|row|reorder|selection)[-.]/],
  ['Layout', /(?:^|[/-])(?:phone|layout|pane)[-.]/],
  ['Style', /\.css$|^brand\/|(?:^|[/-])(?:style|theme|chip|icons?)[-.]/],
  ['Workspace', /(?:^|[/-])(?:workspaces?|setup|starter|seed|onboarding|space-home)[-.]|^src\/weaver-seed\.js$/],
  ['Server', /^src\/(?:server|routes|store|runs|schedule|minify|errors)\.js$/],
];

export function areaOf(paths = []) {
  const votes = AREA_PATHS.map(() => 0);
  for (const path of paths) {
    const at = AREA_PATHS.findIndex(([, re]) => re.test(path));
    if (at >= 0) votes[at]++;
  }
  const top = Math.max(0, ...votes);
  return top ? AREA_PATHS[votes.indexOf(top)][0] : null;
}

export const rowArea = ({ blamed = [], files = [] }) => (blamed.length ? areaOf(blamed.flatMap((c) => c.paths ?? [])) ?? areaOf(files) ?? 'Other' : 'Gate');

export const REACHING = /^(?:src|public|bin|test|scripts|agents|tools)\/|^\.github\/workflows\/|^Dockerfile$|^[^/]+\.(?:json|js|mjs|cjs|yaml|yml|lock)$/;
const BROWSER_SUITE = /-browser\.test\.mjs$/;

export function clears(commit, files = [], paths = []) {
  if (isRevert(commit.message)) return 'it is a revert';
  if (!files.length || !paths.length) return null;
  if (paths.some((path) => REACHING.test(path))) return null;
  if (files.some((file) => !BROWSER_SUITE.test(file))) return null;
  return `its diff reaches no path ${files.join(', ')} can read`;
}

export const NO_CULPRIT = 'no commit in the range can explain this red, so the failure is a flake or an ordering effect';

export function revertedRefs(culprits = []) {
  const refs = [];
  for (const c of culprits) {
    for (const [, kind, ids] of subjectOf(c.message).matchAll(/\b(Issue|Feature)s?\s+((?:#\d+(?:\s*,\s*)?)+)/g)) {
      for (const [, id] of ids.matchAll(/#(\d+)/g)) refs.push({ table: kind, publicId: Number(id) });
    }
  }
  return refs.filter((r, i) => refs.findIndex((o) => o.table === r.table && o.publicId === r.publicId) === i);
}

export function reopenNote({ at, ref, culprit, revert }) {
  const where = revert?.html_url ?? revert?.branch ?? 'a revert branch';
  const pr = revert?.number ? `revert PR #${revert.number}` : `the revert on ${where}`;
  return `Reopened ${at} by the sheriff: ${pr} takes ${short(culprit.sha)} (${subjectOf(culprit.message)}) back off main, so the fix this row records is not on main. Reland it as a new PR. ${where}`;
}

export function nextProbe(lo, hi) {
  return hi - lo > 1 ? Math.floor((lo + hi) / 2) : null;
}

export function revertBranch(culprits) {
  const first = short(culprits[0].sha);
  return culprits.length === 1 ? `${BRANCH_PREFIX}${first}` : `${BRANCH_PREFIX}${first}-${short(culprits.at(-1).sha)}`;
}

export function culpritsOf(body = '') {
  return [...String(body).matchAll(/^Sheriff-Culprit: ([0-9a-f]{40})$/gm)].map((m) => m[1]);
}

function fileRuns(results, quarantine = QUARANTINE) {
  const seen = new Map();
  const held = (file) => quarantine.some((q) => q.file === file);
  for (const result of [...results].sort((a, b) => Number(a.attempt ?? 1) - Number(b.attempt ?? 1))) {
    for (const s of result.summaries ?? []) if (s.file && !held(s.file)) seen.set(s.file, { red: s.success === false || s.counts?.failed > 0, runs: (seen.get(s.file)?.runs ?? 0) + 1 });
    for (const file of (result.stillRed ?? []).filter((f) => !held(f))) seen.set(file, { red: true, runs: Math.max(2, seen.get(file)?.runs ?? 0) });
  }
  return seen;
}

export function failingFiles(results, quarantine = QUARANTINE) {
  return [...fileRuns(results, quarantine)].filter(([, v]) => v.red && v.runs > 1).map(([file]) => file).sort();
}

export function unresolvedFiles(results, quarantine = QUARANTINE) {
  return [...fileRuns(results, quarantine)].filter(([, v]) => v.red && v.runs === 1).map(([file]) => file).sort();
}

export function timedOutShards(results) {
  const newest = new Map();
  for (const result of results) {
    const held = newest.get(result.id);
    if (!held || Number(result.attempt ?? 1) > Number(held.attempt ?? 1)) newest.set(result.id, result);
  }
  return [...newest.values()].filter((r) => r.timedOut === true).map((r) => r.id).sort();
}

const prList = (prs) => prs.length > 3 ? `${prs.slice(0, 3).map((p) => `#${p.number}`).join(', ')} and ${prs.length - 3} more` : prs.map((p) => `#${p.number}`).join(', ');

export function issueName({ files = [], unresolved = [], timedOut = [] }) {
  if (!files.length && !unresolved.length && timedOut.length) return 'Error: tests shards time out on main';
  return `Error: ${files[0] ?? 'the tests suite'} fails on main`;
}

export function revertTitle({ culprits, prs, probes = [] }) {
  const what = culprits.length === 1 ? short(culprits[0].sha) : `${culprits.length} commits ${short(culprits[0].sha)}..${short(culprits.at(-1).sha)}`;
  const unprobed = probes.length ? '' : ` (${culprits.length} commit${culprits.length === 1 ? '' : 's'} in range, no bisect probe)`;
  return `sheriff: revert ${what}${prs.length ? ` (PR ${prList(prs)})` : ''} after main went red${unprobed}`;
}

function evidence(ctx) {
  const { run, files, jobs, probes, base, commits, culprits, blamed = [], cleared = [], prs, timedOut = [] } = ctx;
  const lines = [
    `Red run: ${run.html_url} (head ${short(run.head_sha)})`,
    `Rerun of the failed jobs: ${run.html_url}/attempts/2`,
    ...probes.map((p) => `${p.parent ? 'Parent' : 'Bisect'} probe ${short(p.sha)}: ${p.conclusion} ${p.url}`),
    `Last green main: ${base.sha ? `${short(base.sha)} ${base.url}` : 'none found'}`,
    `Range: ${commits.length} commit(s) since the last green run; ${culprits.length === 1 ? 'one culprit' : `${culprits.length} suspects left`}`,
    '',
    'Failing tests:',
    ...(files.length ? files.map((f) => `- ${f}`) : ['- none recorded in the shard results']),
    ...(ctx.unresolved?.length ? ['', 'Red with no retry verdict, because the shard ended before its retry answered:', ...ctx.unresolved.map((f) => `- ${f}`)] : []),
    ...(timedOut.length ? ['', `Shards that hit the test manager timeout: ${timedOut.join(', ')}`] : []),
    '',
    'Failed jobs:',
    ...(jobs.length ? jobs.map((j) => `- ${j.name} ${j.html_url}`) : ['- none listed']),
    '',
    ...(blamed.length
      ? ['Culprit commits:', ...blamed.map((c) => `- ${c.sha} ${subjectOf(c.message)}`)]
      : [`No culprit: ${NO_CULPRIT}.`]),
    ...(cleared.length
      ? ['', 'Cleared:', ...cleared.map((c) => `- ${c.sha} ${subjectOf(c.message)}: ${c.why}`)]
      : []),
    '',
    `Original PR: ${prs.length ? prs.map((p) => `#${p.number} ${p.html_url}`).join(', ') : 'none found'}`,
  ];
  return lines.join('\n');
}

export function revertBody(ctx) {
  return [
    `The tests workflow went red on main and stayed red after a rerun of its failed jobs. The sheriff reverts ${ctx.culprits.length === 1 ? 'the commit that broke it' : 'the commits it could not separate within the bisect cap'}; the fix lands as a new PR.`,
    '',
    evidence(ctx),
    '',
    ...ctx.culprits.map((c) => `Sheriff-Culprit: ${c.sha}`),
    `Sheriff-Run: ${ctx.run.id}`,
  ].join('\n');
}

export function revertMessage(ctx) {
  return [
    revertTitle(ctx),
    '',
    ...ctx.culprits.map((c) => `This reverts commit ${c.sha}.`),
    '',
    `Sheriff-Run: ${ctx.run.id}`,
    'No-changelog: sheriff revert of a commit that turned main red',
  ].join('\n');
}

export function prComment(ctx, revert) {
  return [
    `Main went red after this PR landed and stayed red after a rerun. ${revert?.html_url ? `Revert: ${revert.html_url}.` : 'No revert was opened; the details are below.'} Land the fix as a new PR.`,
    '',
    evidence(ctx),
  ].join('\n');
}

export function issueDescription(ctx, revert, note) {
  return [
    `The sheriff found main red on ${ctx.run.html_url} and it stayed red after a rerun of the failed jobs.`,
    note ? `\n${note}` : '',
    revert?.html_url ? `Revert PR: ${revert.html_url}` : 'No revert PR was opened.',
    '',
    evidence(ctx),
    '',
    ctx.blamed?.length
      ? 'Fix shape: reproduce with `npm test -- --targeted <file>` on the culprit commit, fix, and land the fix with the original change as a new PR.'
      : `Fix shape: ${NO_CULPRIT}. Run \`npm test -- --targeted <file>\` on main; a pass there belongs on the standing row for that file, not on a commit.`,
    '',
    `Filed by the sheriff, run ${ctx.self ?? ctx.run.id}, ${new Date().toISOString().slice(0, 10)}.`,
  ].join('\n');
}

export function alertLine(ctx, outcome) {
  return `weave sheriff: main red at ${short(ctx.run.head_sha)} (${ctx.run.html_url}); ${outcome}`;
}

export function outcomeExitCode(outcome, { dryRun = false } = {}) {
  return !dryRun && (outcome.action === 'escalate' || (outcome.action === 'revert' && outcome.revert?.armed === false)) ? 1 : 0;
}

export async function sheriff(runId, io, { cap = BISECT_CAP, dryRun = false } = {}) {
  const run = await io.run(runId);
  const result = (action, extra = {}) => { io.log(`${action}: ${extra.reason ?? ''}`.trim()); return { action, run: run.id, ...extra }; };
  const why = eligible(run, io.repo ?? REPO);
  if (why) return result('skip', { reason: why });
  if (Number(run.run_attempt) > 1 && !dryRun) return result('skip', { reason: `attempt ${run.run_attempt} exists; the first attempt's sheriff owns this run` });
  const green = await io.greenAfter(run);
  if (green && !dryRun) return result('skip', { reason: `main went green again at ${short(green.sha)}` });
  if (green) io.log(`main went green again at ${short(green.sha)}; a live sheriff stops here, the dry run goes on`);

  const { files, jobs, cancelled = [], unresolved = [], timedOut = [] } = await io.failures(run);
  if (!jobs.length && cancelled.length) return result('skip', { reason: `no job failed; ${cancelled.join(', ')} cancelled, which is no signal` });
  if (Number(run.run_attempt) === 1) await io.rerunFailed(run.id);
  let rerun = await io.waitRun(run.id, 2);
  let verdict = rerunVerdict(await io.gate(rerun.id));
  if (verdict === 'unknown') {
    io.log(`the rerun of ${short(run.head_sha)} reached no CI gate verdict; rerunning its failed jobs once more`);
    try {
      await io.rerunFailed(run.id);
      rerun = await io.waitRun(run.id, Number(rerun.run_attempt ?? 2) + 1);
      verdict = rerunVerdict(await io.gate(rerun.id));
    } catch (error) {
      io.log(`the second rerun of ${short(run.head_sha)} could not be read: ${error.message}`);
    }
  }
  if (verdict === 'success') {
    await io.logFlake({ run, files, jobs });
    return result('flake', { reason: `rerun passed; ${files.length ? files.join(', ') : 'no failing file recorded'}`, files });
  }
  if (verdict === 'unknown') return result('skip', { reason: `two reruns of the failed jobs reached no CI gate verdict; the next red main run judges ${short(run.head_sha)}`, files });
  const healed = dryRun ? null : await io.greenAfter(run);
  if (healed) return result('skip', { reason: `main went green at ${short(healed.sha)} while the rerun ran` });

  const base = (await io.lastGreen(run)) ?? {};
  const commits = base.sha ? await io.range(base.sha, run.head_sha) : [];
  const ctx = { run, files, jobs, unresolved, timedOut, base, commits, culprits: [], blamed: [], cleared: [], probes: [], prs: [], self: io.self };
  const tracked = files.length ? await io.openFlakes(files) : [];
  if (files.length && tracked.length === files.length) {
    await io.logFlake({ run, files, jobs, outcome: 'stayed-red' });
    return escalate(io, ctx, result, `every file still red already has ${tracked.length > 1 ? 'open flake rows' : 'an open flake row'} ${tracked.map((t) => `#${t.publicId} (${t.file})`).join(', ')}; the sheriff never convicts a commit for a tracked flake`);
  }
  if (!files.length && unresolved.length) {
    await io.logFlake({ run, files: unresolved, jobs, outcome: 'no-verdict' });
    return escalate(io, ctx, result, `no file reached a retry verdict: ${unresolved.join(', ')} ${unresolved.length > 1 ? 'were' : 'was'} red with the shard ending before its retry answered, so nothing names what blocked main and the sheriff convicts no commit`);
  }
  if (!files.length && !unresolved.length && timedOut.length) {
    return escalate(io, ctx, result, `shards ${timedOut.join(', ')} hit the test manager timeout and no test recorded a failure, before and after the rerun; a timeout names no culprit (a hang or a shard too heavy for its job), so the sheriff neither bisects nor reverts`);
  }
  if (!commits.length) return escalate(io, ctx, result, 'no green main run to bisect from, or no commits since it');

  const held = (await io.openReverts()).find((pr) => pr.shas.some((sha) => commits.some((c) => c.sha === sha)));
  if (held) return result('skip', { reason: `revert PR #${held.number} already covers this range` });

  let lo = -1, hi = commits.length - 1, dispatched = 0, stopped = null, mismatch = null;
  for (let mid = nextProbe(lo, hi); mid !== null; mid = nextProbe(lo, hi)) {
    const sha = commits[mid].sha;
    let probe = await io.known(sha);
    if (!probe) {
      if (dispatched >= cap) { stopped = `bisect cap of ${cap} runs reached`; break; }
      dispatched++;
      probe = await io.probe(sha);
      if (!probe) { stopped = `dry run: would dispatch tests at ${sha}`; break; }
    }
    ctx.probes.push({ sha, ...probe });
    if (probe.conclusion === 'success') lo = mid;
    else if (probe.conclusion === 'failure') {
      const red = files.length && probe.id ? await io.probeFiles(probe.id) : [];
      if (red.length && !red.some((f) => files.includes(f))) {
        mismatch = `the bisect probe at ${short(sha)} went red on ${red.join(', ')}, not on ${files.join(', ')}, so it is no evidence about this red`;
        break;
      }
      hi = mid;
    }
    else { stopped = `probe at ${short(sha)} ended ${probe.conclusion}`; break; }
  }
  ctx.culprits = commits.slice(lo + 1, hi + 1);
  for (const c of ctx.culprits) {
    const paths = await io.pathsOf(c.sha);
    const why = clears(c, files, paths);
    if (why) ctx.cleared.push({ ...c, why });
    else ctx.blamed.push({ ...c, paths });
  }
  ctx.dispatched = dispatched;
  const seen = new Map();
  for (const c of ctx.culprits) for (const pr of await io.pullsFor(c.sha)) seen.set(pr.number, pr);
  ctx.prs = [...seen.values()];
  if (stopped) io.log(stopped);
  if (mismatch) return escalate(io, ctx, result, mismatch);

  const reverts = ctx.culprits.filter((c) => isRevert(c.message));
  if (reverts.length) return escalate(io, ctx, result, `the culprit range holds a revert (${reverts.map((c) => short(c.sha)).join(', ')}); the sheriff never reverts a revert`);
  if (!ctx.blamed.length) return escalate(io, ctx, result, `${NO_CULPRIT}: ${ctx.cleared.map((c) => `${short(c.sha)} ${c.why}`).join('; ')}`);
  if (lo === -1) {
    const parent = await probeParent(io, ctx, dispatched < cap);
    if (parent.mismatch) return escalate(io, ctx, result, parent.mismatch);
    if (parent.clears) {
      ctx.cleared.push(...ctx.blamed.map((c) => ({ ...c, why: parent.clears })));
      ctx.blamed = [];
      return escalate(io, ctx, result, `${NO_CULPRIT}: ${parent.clears}`);
    }
  }

  const cleared = dryRun ? null : await io.greenAfter(run);
  if (cleared) return result('skip', { reason: `main went green at ${short(cleared.sha)} before the revert was opened; ${short(run.head_sha)} is cleared`, culprits: ctx.culprits.map((c) => c.sha) });

  const opened = await io.openRevert({ branch: revertBranch(ctx.culprits), shas: ctx.culprits.map((c) => c.sha), title: revertTitle(ctx), body: revertBody(ctx), message: revertMessage(ctx) });
  if (opened.exists) return result('skip', { reason: `${revertBranch(ctx.culprits)} already exists; this culprit was handled` });
  if (opened.conflict) return escalate(io, ctx, result, `git revert conflicted: ${opened.error}`);
  if (opened.refused) return escalate(io, ctx, result, `revert branch ${opened.branch} is pushed but GitHub refused its PR (${opened.refused}); open it from ${opened.compare}`);
  return report(io, ctx, result, opened, `revert PR ${opened.html_url ?? opened.branch}${opened.armed === false ? ' (auto-merge not armed: SHERIFF_TOKEN missing)' : ''}`, 'revert');
}

async function probeParent(io, ctx, room) {
  const { base, files } = ctx;
  const at = short(base.sha);
  if (!room) {
    io.log(`the bisect cap is spent, so the last green run at ${at} alone stands for the parent`);
    return {};
  }
  const probe = await io.probe(base.sha);
  if (!probe) {
    io.log(`dry run: would dispatch tests at ${base.sha}, the parent of the suspect range`);
    return {};
  }
  ctx.probes.push({ sha: base.sha, parent: true, ...probe });
  if (probe.conclusion !== 'failure') {
    if (probe.conclusion !== 'success') io.log(`the parent probe at ${at} ended ${probe.conclusion}, so the rerun's red convicts alone`);
    return {};
  }
  const red = files.length && probe.id ? await io.probeFiles(probe.id) : [];
  const shared = red.filter((f) => files.includes(f));
  if (!files.length || shared.length) return { clears: `the parent ${at} went red${shared.length ? ` on ${shared.join(', ')}` : ''} too in a probe after this red (${probe.url}), so the red predates the range` };
  if (red.length) return { mismatch: `the parent probe at ${at} went red on ${red.join(', ')}, not on ${files.join(', ')}, so it neither clears nor convicts the range` };
  io.log(`the parent probe at ${at} went red with no failing file recorded, so the rerun's red convicts alone`);
  return {};
}

async function escalate(io, ctx, result, reason) {
  return report(io, ctx, result, null, `needs a human: ${reason}`, 'escalate', reason);
}

async function report(io, ctx, result, revert, outcome, action, note) {
  for (const pr of ctx.prs) await io.comment(pr.number, prComment(ctx, revert));
  const description = issueDescription(ctx, revert, note);
  const filed = await trackerWrite(async () => {
    const open = ctx.files?.length ? await io.openIncidents(ctx.files) : [];
    return open[0]
      ? io.appendRow(open[0], description)
      : io.fileIssue({ name: issueName(ctx), description, area: rowArea(ctx), symptom: ['Error'] });
  });
  const issue = filed.value;
  const back = action === 'revert' ? await trackerWrite(() => reopenReverted(io, ctx, revert)) : { value: [] };
  const reopened = back.value ?? [];
  const broke = [filed.failed, back.failed].filter(Boolean);
  await io.alert(alertLine(ctx, outcome + (issue?.url ? `; Issue ${issue.url}` : '') + (broke.length ? `; ${broke.join('; ')}` : '')));
  return result(action, { reason: outcome, culprits: ctx.culprits.map((c) => c.sha), prs: ctx.prs.map((p) => p.number), probes: ctx.probes, revert, issue, reopened });
}

async function reopenReverted(io, ctx, revert) {
  const at = new Date().toISOString().slice(0, 10);
  const reopened = [];
  for (const culprit of ctx.culprits) {
    for (const ref of revertedRefs([culprit])) {
      const back = await io.reopenRow({ ...ref, line: reopenNote({ at, ref, culprit, revert }) });
      if (back) reopened.push(back);
      else io.log(`the revert of ${short(culprit.sha)} left ${ref.table} #${ref.publicId} alone`);
    }
  }
  return reopened;
}

export async function trackerWrite(write) {
  try { return { value: await write() }; } catch (error) { return { value: null, failed: `tracker write failed: ${error.message}` }; }
}

export function alertRequest(env, line) {
  return { method: 'POST', body: line, headers: env.SHERIFF_ALERT_TOKEN ? { Authorization: `Bearer ${env.SHERIFF_ALERT_TOKEN}` } : {}, signal: AbortSignal.timeout(10_000) };
}
export function pushArgs(branch) {
  return ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', 'push', 'origin', `HEAD:refs/heads/${branch}`];
}

export function realIO(env = process.env, { cwd = process.cwd(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const repo = env.GITHUB_REPOSITORY || REPO;
  const base = `repos/${repo}`;
  const readToken = env.GH_TOKEN;
  const writeToken = env.SHERIFF_TOKEN || env.GH_TOKEN;
  const workflowRef = env.SHERIFF_WORKFLOW_REF || 'main';
  const run = (cmd, args, { token = readToken, input } = {}) => execFileSync(cmd, args, { cwd, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], timeout: 300_000, maxBuffer: 256 * 1024 * 1024, env: { ...env, GH_TOKEN: token } }).trim();
  const api = (path, { method = 'GET', body, token } = {}) => {
    const out = run('gh', ['api', '-X', method, path, ...(body ? ['--input', '-'] : [])], { token, input: body ? JSON.stringify(body) : undefined });
    return out ? JSON.parse(out) : null;
  };
  const runs = (query) => api(`${base}/actions/workflows/test.yml/runs?${query}`).workflow_runs;
  const jobsOf = (id, attempt) => api(attempt ? `${base}/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100` : `${base}/actions/runs/${id}/jobs?filter=latest&per_page=100`).jobs;
  const gate = (id) => gateVerdict(jobsOf(id));
  const waitRun = async (id, attempt, minutes = 75) => {
    const deadline = Date.now() + minutes * 60_000;
    for (;;) {
      const r = api(`${base}/actions/runs/${id}`);
      if (r.status === 'completed' && Number(r.run_attempt) >= attempt) return r;
      if (Date.now() > deadline) throw new Error(`run ${id} did not complete attempt ${attempt} in ${minutes} minutes`);
      await sleep(30_000);
    }
  };
  const tracker = async (path, init = {}, { held = false } = {}) => {
    const res = await fetch(`${(env.WEAVE_TRACKER_URL || TRACKER).replace(/\/$/, '')}/api${path}`, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.WEAVE_TRACKER_TOKEN}` }, signal: AbortSignal.timeout(20_000) });
    if (held && res.status === 409) {
      const { entity } = await res.json();
      if (entity) return { held: entity };
    }
    if (!res.ok) throw new Error(`tracker ${path}: HTTP ${res.status}`);
    return res.json();
  };
  const rowUrl = (id) => `${env.WEAVE_TRACKER_URL || TRACKER}/e/${id}`;
  const shardResults = (id) => {
    const dir = mkdtempSync(join(tmpdir(), 'sheriff-'));
    try {
      try { run('gh', ['run', 'download', String(id), '-R', repo, '-p', 'ci-*', '-D', dir]); } catch {}
      const results = [];
      const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (f.endsWith('.json')) { try { results.push(JSON.parse(readFileSync(p, 'utf8'))); } catch {} } } };
      walk(dir);
      return results;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const upsertRow = async ({ name, line, reopened, values }) => {
    if (!env.WEAVE_TRACKER_TOKEN) throw new Error(`WEAVE_TRACKER_TOKEN missing; not filed: ${name}`);
    const rows = ((await tracker('/tables/Issue/query', { method: 'POST', body: JSON.stringify({ where: [['Name', '=', name]] }) })).items ?? []).sort((a, b) => b.publicId - a.publicId);
    let row = rows.find((r) => r.fields?.Status !== 'Fixed') ?? rows[0];
    if (!row) {
      const made = await tracker('/tables/Issue/entities', { method: 'POST', body: JSON.stringify({ Name: name, ...values, dedupe: true }) }, { held: true });
      if (!made.held) return { id: made.id, publicId: made.publicId, url: rowUrl(made.id) };
      row = made.held;
    }
    const reopen = row.fields?.Status === 'Fixed';
    await tracker(`/entities/${row.id}/doc`, { method: 'POST', body: JSON.stringify({ doc: `\n\n${line}${reopen ? `\n\n${reopened}` : ''}` }) });
    if (reopen) await tracker(`/entities/${row.id}/state`, { method: 'POST', body: JSON.stringify({ field: 'Status', state: 'Open' }) });
    return { id: row.id, publicId: row.publicId, url: rowUrl(row.id), appended: true, reopened: reopen };
  };
  const upsertFlake = ({ name, line }) => upsertRow({ name, line, reopened: 'Reopened by the sheriff: this file flaked again after this row was marked Fixed.', values: { Severity: 'Low', Symptom: ['Error'], Area: 'Gate', Description: `${FLAKE_LOG}\n\n${line}` } });
  const pushRevert = ({ branch, shas, message }) => {
    run('git', ['fetch', '--quiet', 'origin', 'main']);
    run('git', ['switch', '--quiet', '-C', branch, 'origin/main']);
    try { run('git', [...BOT, 'revert', '--no-commit', ...[...shas].reverse()]); }
    catch (error) { try { run('git', ['revert', '--abort']); } catch {} return { conflict: true, error: String(error.stderr || error.message).split('\n')[0] }; }
    run('git', [...BOT, 'commit', '--quiet', '-F', '-'], { input: message });
    try { run('git', pushArgs(branch), { token: writeToken }); }
    catch (error) { if (/\(fetch first\)|\(non-fast-forward\)|already exists/.test(String(error.stderr))) return { exists: true, branch }; throw error; }
    return null;
  };
  return {
    repo,
    self: env.GITHUB_RUN_ID ? `https://github.com/${repo}/actions/runs/${env.GITHUB_RUN_ID}` : undefined,
    log: (line) => console.log(line),
    run: async (id) => api(`${base}/actions/runs/${id}`),
    attempt: async (id, n) => api(`${base}/actions/runs/${id}/attempts/${n}`),
    shardResults: async (id) => shardResults(id),
    gate: async (id) => gate(id),
    jobs: async (id, attempt) => jobsOf(id, attempt),
    waitRun,
    rerunFailed: async (id) => api(`${base}/actions/runs/${id}/rerun-failed-jobs`, { method: 'POST' }),
    greenAfter: async (r) => {
      const g = runs('branch=main&event=push&status=success&per_page=30').find((g) => g.created_at > r.created_at && g.head_sha !== r.head_sha);
      return g ? { sha: g.head_sha, url: g.html_url } : null;
    },
    lastGreen: async (r) => {
      for (let page = 1; page <= 3; page++) {
        const hit = runs(`branch=main&event=push&status=success&per_page=100&page=${page}`).find((g) => g.created_at < r.created_at && gate(g.id) === 'success');
        if (hit) return { sha: hit.head_sha, url: hit.html_url };
      }
      return null;
    },
    range: async (from, to) => {
      const cmp = api(`${base}/compare/${from}...${to}?per_page=250`);
      if (cmp.status !== 'ahead' || cmp.total_commits !== cmp.commits.length) throw new Error(`compare ${short(from)}...${short(to)} is ${cmp.status} with ${cmp.total_commits} commits`);
      return cmp.commits.map((c) => ({ sha: c.sha, message: c.commit.message }));
    },
    failures: async (r) => {
      const all = api(`${base}/actions/runs/${r.id}/attempts/1/jobs?per_page=100`).jobs.filter((j) => j.name !== 'CI gate');
      const jobs = all.filter((j) => j.conclusion === 'failure').map((j) => ({ name: j.name, html_url: j.html_url, step: failedStep(j) }));
      const cancelled = all.filter((j) => j.conclusion === 'cancelled').map((j) => j.name);
      const results = shardResults(r.id);
      return { jobs, cancelled, files: failingFiles(results), unresolved: unresolvedFiles(results), timedOut: timedOutShards(results) };
    },
    probeFiles: async (id) => failingFiles(shardResults(id)),
    openReverts: async () => api(`${base}/pulls?state=open&per_page=100`).filter((p) => p.head.ref.startsWith(BRANCH_PREFIX)).map((p) => ({ number: p.number, shas: culpritsOf(p.body) })),
    known: async (sha) => {
      const done = [...runs(`head_sha=${sha}&event=push&status=completed&per_page=20`), ...runs('event=workflow_dispatch&status=completed&per_page=100').filter((d) => d.display_title === probeTitle(sha))];
      for (const r of done) { const g = gate(r.id); if (g === 'success' || g === 'failure') return { conclusion: g, url: r.html_url, id: r.id }; }
      return null;
    },
    probe: async (sha) => {
      let id = runs('event=workflow_dispatch&per_page=100').find((d) => d.display_title === probeTitle(sha) && d.status !== 'completed')?.id;
      if (!id) {
        const since = new Date(Date.now() - 60_000).toISOString();
        const answer = api(`${base}/actions/workflows/test.yml/dispatches`, { method: 'POST', body: { ref: workflowRef, inputs: { ref: sha }, return_run_details: true } });
        id = answer?.workflow_run_id;
        for (let i = 0; !id && i < 20; i++) {
          await sleep(15_000);
          id = runs('event=workflow_dispatch&per_page=50').find((d) => d.display_title === probeTitle(sha) && d.created_at >= since)?.id;
        }
        if (!id) throw new Error(`dispatched tests at ${sha} but found no run`);
      }
      const r = await waitRun(id, 1);
      return { conclusion: gate(id) ?? r.conclusion, url: r.html_url, id };
    },
    pullsFor: async (sha) => api(`${base}/commits/${sha}/pulls`).filter((p) => p.merged_at).map((p) => ({ number: p.number, html_url: p.html_url, title: p.title })),
    pathsOf: async (sha) => (api(`${base}/commits/${sha}`)?.files ?? []).map((f) => f.filename),
    openIncidents: async (files) => {
      if (!env.WEAVE_TRACKER_TOKEN) throw new Error('WEAVE_TRACKER_TOKEN missing; cannot read the open rows');
      const found = [];
      for (const file of files) {
        for (const row of (await tracker('/tables/Issue/query', { method: 'POST', body: JSON.stringify({ where: [['Name', 'contains', file], ['Status', '=', 'Open']] }) })).items ?? []) {
          if (row.fields?.Name !== flakeName(file)) found.push({ id: row.id, publicId: row.publicId, file });
        }
      }
      return found;
    },
    appendRow: async ({ id, publicId }, line) => {
      if (!env.WEAVE_TRACKER_TOKEN) throw new Error(`WEAVE_TRACKER_TOKEN missing; cannot append to Issue #${publicId}`);
      await tracker(`/entities/${id}/doc`, { method: 'POST', body: JSON.stringify({ doc: `\n\n${line}` }) });
      return { id, publicId, url: rowUrl(id), appended: true };
    },
    openRevert: async ({ branch, shas, title, body, message }) => {
      let pushed = false;
      try { run('git', ['ls-remote', '--exit-code', 'origin', `refs/heads/${branch}`]); pushed = true; } catch {}
      if (pushed && api(`${base}/pulls?state=all&head=${repo.split('/')[0]}:${branch}`).length) return { exists: true, branch };
      if (!pushed) {
        const made = pushRevert({ branch, shas, message });
        if (made) return made;
      }
      let pr;
      try { pr = api(`${base}/pulls`, { method: 'POST', token: writeToken, body: { title, head: branch, base: 'main', body } }); }
      catch (error) { return { refused: String(error.stderr || error.message).trim().split('\n').at(-1), branch, compare: `https://github.com/${repo}/compare/main...${branch}` }; }
      const armed = Boolean(env.SHERIFF_TOKEN);
      if (armed) run('gh', ['pr', 'merge', String(pr.number), '-R', repo, '--auto', '--squash', '--subject', title, '--body', message.split('\n').slice(2).join('\n')], { token: writeToken });
      return { number: pr.number, html_url: pr.html_url, branch, armed };
    },
    comment: async (number, text) => api(`${base}/issues/${number}/comments`, { method: 'POST', token: writeToken, body: { body: text } }),
    fileIssue: async ({ name, description, area, symptom = ['Error'] }) => upsertRow({ name, line: description, reopened: 'Reopened: this happened again after the row was marked Fixed.', values: { Severity: 'High', Symptom: symptom, Area: area, Description: description } }),
    reopenRow: async ({ table, publicId, line }) => {
      if (!env.WEAVE_TRACKER_TOKEN) throw new Error(`WEAVE_TRACKER_TOKEN missing; cannot reopen ${table} #${publicId}`);
      const back = REOPEN[table];
      const row = (await tracker(`/tables/${table}/query`, { method: 'POST', body: JSON.stringify({ where: [['publicId', '=', publicId]] }) })).items?.[0];
      if (!row || row.fields?.Status !== back.from) return null;
      await tracker(`/entities/${row.id}/doc`, { method: 'POST', body: JSON.stringify({ doc: `\n\n${line}` }) });
      await tracker(`/entities/${row.id}/state`, { method: 'POST', body: JSON.stringify({ field: 'Status', state: back.to }) });
      return { table, publicId, from: back.from, to: back.to };
    },
    openFlakes: async (files) => {
      if (!env.WEAVE_TRACKER_TOKEN) throw new Error('WEAVE_TRACKER_TOKEN missing; cannot read the flake rows');
      const found = [];
      for (const file of files) {
        const row = (await tracker('/tables/Issue/query', { method: 'POST', body: JSON.stringify({ where: [['Name', '=', flakeName(file)], ['Status', '!=', 'Fixed']] }) })).items?.[0];
        if (row) found.push({ file, publicId: row.publicId });
      }
      return found;
    },
    logFlake: async ({ run: r, files, jobs, outcome = 'rerun-green' }) => {
      const line = flakeLine({ at: new Date().toISOString().slice(0, 10), sha: r.head_sha, url: r.html_url, outcome, step: flakeStep(jobs) });
      for (const name of flakeRows({ files, jobs })) await upsertFlake({ name: flakeName(name), line });
    },
    logRetried: async ({ run: r, file, shard, cases, job = null, outcome = 'retried-green' }) => upsertFlake({ name: flakeName(file), line: flakeLine({ at: new Date().toISOString().slice(0, 10), sha: r.head_sha, url: r.html_url, outcome, shard, job, cases }) }),
    alert: async (line) => {
      console.log(`::warning::${line}`);
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
      if (env.SHERIFF_ALERT_URL) await fetch(env.SHERIFF_ALERT_URL, alertRequest(env, line)).catch((e) => console.log(`alert post failed: ${e.message}`));
    },
  };
}

export function dryIO(io) {
  const say = (what) => async (...args) => { io.log(`dry run, would ${what}: ${JSON.stringify(args).slice(0, 400)}`); };
  return {
    ...io,
    rerunFailed: say('rerun failed jobs'),
    waitRun: async (id) => io.run(id),
    probe: async () => null,
    openFlakes: async (files) => { try { return await io.openFlakes(files); } catch (error) { io.log(`dry run could not read the flake rows: ${error.message}`); return []; } },
    openIncidents: async (files) => { try { return await io.openIncidents(files); } catch (error) { io.log(`dry run could not read the open rows: ${error.message}`); return []; } },
    openRevert: async (spec) => { io.log(`dry run, would open ${spec.branch}: ${spec.title}\n${spec.body}`); return { branch: spec.branch, dryRun: true }; },
    comment: say('comment on PR'),
    appendRow: async (row) => { io.log(`dry run, would append to Issue #${row.publicId} (${row.file})`); return null; },
    fileIssue: async (spec) => { io.log(`dry run, would file Issue: ${spec.name} (Area ${spec.area}, Symptom ${spec.symptom.join(', ')})`); return null; },
    logFlake: say('log a flake'),
    logRetried: say('log an in-shard flake'),
    reopenRow: async (spec) => { io.log(`dry run, would reopen ${spec.table} #${spec.publicId} to ${REOPEN[spec.table].to}: ${spec.line}`); return null; },
    alert: async (line) => io.log(`dry run, would alert: ${line}`),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const runId = process.env.SHERIFF_RUN_ID || args.find((a) => !a.startsWith('--'));
  if (!/^\d+$/.test(runId ?? '')) throw new Error('Expected SHERIFF_RUN_ID or a run id argument');
  const dryRun = process.env.SHERIFF_DRY_RUN === '1' || args.includes('--dry-run');
  const io = realIO();
  try {
    if (args.includes('--retries')) {
      console.log(JSON.stringify(await recordRetries(runId, dryRun ? dryIO(io) : io, { attempt: process.env.SHERIFF_RUN_ATTEMPT || undefined }), null, 2));
      return;
    }
    const outcome = await sheriff(runId, dryRun ? dryIO(io) : io, { dryRun });
    console.log(JSON.stringify(outcome, null, 2));
    process.exitCode = outcomeExitCode(outcome, { dryRun });
  } catch (error) {
    if (!dryRun) await io.alert(`weave sheriff: failed on run https://github.com/${io.repo}/actions/runs/${runId}: ${error.message}${io.self ? ` (${io.self})` : ''}`);
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
