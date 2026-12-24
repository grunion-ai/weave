import test from 'node:test';
import assert from 'node:assert/strict';
import { barGaps } from './lib/png.mjs';

const PANEL = [236, 239, 243];
const THUMB = [120, 124, 132];
const LINE = [205, 210, 218];

function strip(axis, { across, thumb, ground = () => null }) {
  const depth = 8;
  const width = axis === 'v' ? depth : across;
  const height = axis === 'v' ? across : depth;
  return {
    width,
    height,
    at: (x, y) => {
      const i = axis === 'v' ? y : x;
      const d = depth - (axis === 'v' ? x : y);
      const painted = i >= thumb.start && i < thumb.start + thumb.length;
      if (d >= 2 && d <= 5 && painted) return THUMB;
      return ground(i, d) ?? PANEL;
    },
  };
}

test('the bar probe reads the painted thumb off a strip, on either axis (Issue #1310)', () => {
  assert.deepEqual(barGaps(strip('h', { across: 1020, thumb: { start: 10, length: 202 } }), 'h'),
    { before: 10, after: 808, length: 202 }, 'the horizontal thumb starts past the 8px track inset plus its 2px transparent border');
  assert.deepEqual(barGaps(strip('v', { across: 544, thumb: { start: 10, length: 73 } }), 'v'),
    { before: 10, after: 461, length: 73 }, 'the vertical thumb reads the same way down the strip');
});

test('grid content showing through the transparent track does not invert the bar probe (Issue #2073)', () => {
  const mid = (i, d) => (i === 510 && d === 1 ? LINE : null);
  assert.deepEqual(barGaps(strip('h', { across: 1020, thumb: { start: 10, length: 202 }, ground: mid }), 'h'),
    { before: 10, after: 808, length: 202 }, 'a cell border under the one pixel the ground used to be sampled from no longer makes the whole track read as thumb');
  const separators = (i) => (i % 120 === 0 ? LINE : null);
  assert.deepEqual(barGaps(strip('h', { across: 1020, thumb: { start: 10, length: 202 }, ground: separators }), 'h'),
    { before: 10, after: 808, length: 202 }, 'a column separator runs the full depth of the track, so comparing each slot against the track at its own column cancels it');
});

test('the bar probe answers nothing when no thumb is painted (Issue #2073)', () => {
  assert.equal(barGaps(strip('h', { across: 1020, thumb: { start: 0, length: 0 } }), 'h'), null,
    'a bar with no thumb is a null the caller must handle, never a gap of zero it could mistake for a thumb at the corner');
});
