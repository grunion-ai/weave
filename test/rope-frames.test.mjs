import test from 'node:test';
import assert from 'node:assert/strict';
import { ropeVerdict } from './lib/rope-frames.mjs';

const task = { t0: 1000, t1: 1250 };
const at = (t, hash) => ({ t, hash });

test('frames only before the last 40% of the task are a starved capture, not a stopped rope (Issue #1844)', () => {
  const { verdict, seen } = ropeVerdict([at(990, 'a'), at(1020, 'b'), at(1060, 'c'), at(1300, 'd')], task);
  assert.equal(verdict, 'starved');
  assert.match(seen, /0 in its last 40%/);
});

test('late frames that all show one picture are a stopped rope', () => {
  assert.equal(ropeVerdict([at(1100, 'a'), at(1180, 'a'), at(1220, 'a'), at(1300, 'b')], task).verdict, 'stopped');
});

test('a late frame that differs from the one before it is a moving rope', () => {
  assert.equal(ropeVerdict([at(1100, 'a'), at(1180, 'a'), at(1220, 'b')], task).verdict, 'moving');
});

test('the first late frame is compared with the last frame before the late window', () => {
  assert.equal(ropeVerdict([at(1100, 'a'), at(1200, 'b')], task).verdict, 'moving');
  assert.equal(ropeVerdict([at(1100, 'a'), at(1200, 'a')], task).verdict, 'stopped');
});
