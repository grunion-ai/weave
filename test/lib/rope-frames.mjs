export function ropeVerdict(frames, { t0, t1 }) {
  const span = t1 - t0, lateFrom = t0 + 0.6 * span;
  const inside = frames.filter((f) => f.t > t0 && f.t < t1);
  const before = [...frames].reverse().find((f) => f.t <= lateFrom);
  const late = inside.filter((f) => f.t > lateFrom);
  const moved = late.filter((f, i) => f.hash !== (i ? late[i - 1] : before)?.hash).length;
  const seen = `${inside.length} frames in a ${Math.round(span)} ms task, ${late.length} in its last 40% (${moved} changed), ` +
    `last at +${inside.length ? Math.round(inside.at(-1).t - t0) : 'none'} ms`;
  const verdict = !late.length ? 'starved' : moved ? 'moving' : 'stopped';
  return { verdict, seen };
}
