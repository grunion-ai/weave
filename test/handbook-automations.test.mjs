import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SCHEDULE_ROW_BUDGET } from '../src/engine.js';

const guide = readFileSync(new URL('../src/handbook/guides/automations.md', import.meta.url), 'utf8');
const section = (heading) => {
  const start = guide.indexOf(`\n## ${heading}\n`);
  assert.ok(start >= 0, `the automations guide has no ${heading} section`);
  const end = guide.indexOf('\n## ', start + 1);
  return guide.slice(start, end < 0 ? undefined : end);
};

test('Runs by hand says a run over the schedule budget reads waiting through its batches', () => {
  const text = section('Runs by hand');
  assert.match(text, new RegExp(`over ${SCHEDULE_ROW_BUDGET} records`));
  assert.match(text, /batch/);
  assert.match(text, /still running through the records of its last run/);
  assert.match(text, /409/);
});

test('The run log names the batches as a cause of a waiting outcome', () => {
  const row = section('The run log').split('\n').find((l) => l.startsWith('| `outcome`'));
  assert.ok(row, 'the run log table has no outcome row');
  assert.match(row, /waiting/);
  assert.match(row, new RegExp(`${SCHEDULE_ROW_BUDGET} records`));
  assert.match(row, /batch/);
});

test('Email from a workflow names the triggers whose every-run email still needs an action', () => {
  const text = section('Email from a workflow');
  const para = text.split('\n\n').find((p) => p.includes('`every-run` needs no action'));
  assert.ok(para, 'the Email section no longer says an every-run rule needs no action');
  assert.match(para, /`listener-changed`/);
  assert.match(para, /`webhook-inbound`[^.]*without `record`/);
  assert.match(para, /needs an action/);
});

test('On a schedule says one server runs per data directory, and why (Issue #2119)', () => {
  const text = section('On a schedule');
  const said = text.split(/(?<=\.)\s/).find((l) => /one `weave serve` per data directory/.test(l));
  assert.ok(said, 'the schedule section names no one-server limit');
  assert.match(said, /second/);
  assert.match(said, /twice/);
  const named = [...text.matchAll(/\*\*(Deploy: [^*]+)\*\*/g)].map((m) => m[1]);
  assert.equal(named.length, 1, 'the limit names the deploy guide');
  const deploy = readFileSync(new URL('../src/handbook/guides/deploy-fly-io-render-a-vps-docker.md', import.meta.url), 'utf8');
  assert.equal(deploy.split('\n')[0], `# ${named[0]}`);
  assert.match(deploy, /exactly one running copy per data directory/);
});
