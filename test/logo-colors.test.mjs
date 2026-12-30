import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { filesUnder, judge, marksIn, marksInFile, marksInText } from '../brand/logo-colors.mjs';
import { weaveSvg } from '../brand/build-logos.mjs';
import { H3, markPair } from '../src/mark.js';
import { renderAuthPage } from '../src/auth-page.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const LIST = JSON.parse(readFileSync(new URL('../brand/approved-colors.json', import.meta.url), 'utf8'));
const FILES = filesUnder(ROOT, ['brand', 'public', 'src', 'docs', 'plugins', 'README.md'], ['vendor', 'docs/architecture']);
const RENDERED = { 'src/mark.js': markPair('t'), 'src/auth-page.js': renderAuthPage({ workspace: 'acme' }) };
const pairs = (file, marks) => [...new Map(marks.map(({ lead, second }) => [`${lead} + ${second}`, { file, lead, second }])).values()];
const found = [
  ...FILES.flatMap((file) => pairs(file, marksInFile(ROOT + file))),
  ...Object.entries(RENDERED).flatMap(([file, html]) => pairs(file, marksInText(html))),
];

test('every weave mark in the repo is drawn in approved colors', () => {
  const wrong = found.filter((m) => judge(LIST, m.file, m) === 'not approved').map((m) => `${m.file}: ${m.lead} + ${m.second}`);
  assert.deepEqual(wrong, [], 'these marks use strand colors that brand/approved-colors.json does not allow');
  assert.ok(found.filter((m) => judge(LIST, m.file, m) === 'approved').length > 40, 'the scan reads the brand files');
});

test('an exception leaves the list once its file is clean, so the lists only shrink', () => {
  const stale = [...LIST.noRuling, ...LIST.waiting, ...LIST.dimmed].flatMap((v) => v.files
    .filter((file) => !found.some((m) => m.file === file && m.lead === v.lead && m.second === v.second)).map((file) => `${v.id}: ${file}`));
  assert.deepEqual(stale, []);
});

test('the animated loaders carry no strand color outside the list', () => {
  const allowed = new Set(LIST.approved.flatMap((v) => [v.lead, v.second]));
  for (const theme of ['light', 'dark']) {
    const gif = readFileSync(`${ROOT}brand/assets/png/weave-loader-${theme}.gif`), entries = 2 ** ((gif[10] & 7) + 1);
    assert.ok(gif[10] & 0x80, 'the loader GIF has one color table');
    const table = Array.from({ length: entries }, (_, i) => '#' + gif.toString('hex', 13 + i * 3, 16 + i * 3));
    for (const color of ['#60a5fa', '#bcd3ff', '#e0dcd4']) assert.ok(!table.includes(color) || allowed.has(color), `weave-loader-${theme}.gif draws ${color}`);
  }
});

const curve = (d) => {
  const n = d.match(/-?[\d.]+/g).map(Number), out = [];
  for (let i = 2; i < n.length; i += 6) {
    const p = [n[i - 2], n[i - 1], ...n.slice(i, i + 6)];
    for (let k = 0; k <= 30; k++) {
      const t = k / 30, u = 1 - t, at = (c) => u ** 3 * p[c] + 3 * u * u * t * p[2 + c] + 3 * u * t * t * p[4 + c] + t ** 3 * p[6 + c];
      out.push([at(0), at(1)]);
    }
  }
  return out;
};
const STRANDS = [H3.a, H3.b, H3.overs[0]].map(curve);

function drawn(lead, second, ground, unit = 4) {
  const width = 48 * unit, height = 48 * unit, data = new Uint8ClampedArray(width * height * 4);
  const rgb = [lead, second, ground].map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [a, b, over] = STRANDS.map((s) => Math.min(...s.map(([px, py]) => Math.hypot(px - (x + 0.5) / unit, py - (y + 0.5) / unit))));
    const c = over <= 1.75 || (a <= 1.75 && b > 3) ? rgb[0] : b <= 1.75 && over > 3 ? rgb[1] : rgb[2];
    data.set([...c, 255], (y * width + x) * 4);
  }
  return { width, height, data };
}

const readings = (lead, second, ground) => {
  const svg = weaveSvg({ c1: lead, c2: second });
  return [marksInText(svg), marksInText(`<img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">`), marksIn(drawn(lead, second, ground))];
};

test('a planted logo in the wrong colors is caught in an SVG, in embedded data and in pixels', () => {
  for (const [lead, second, ground] of [['#2563eb', '#60a5fa', '#0f1115'], ['#e0dcd4', '#bcd3ff', '#2563eb'], ['#d946ef', '#0c1b33', '#ffffff']]) {
    for (const marks of readings(lead, second, ground)) {
      assert.deepEqual(marks.map((m) => [m.lead, m.second]), [[lead, second]]);
      assert.equal(judge(LIST, 'public/brand/planted.svg', marks[0]), 'not approved');
    }
  }
});

test('the approved versions pass the same reading', () => {
  for (const { lead, second } of LIST.approved) {
    for (const marks of readings(lead, second, '#ffffff')) assert.deepEqual(marks.map((m) => judge(LIST, 'any.svg', m)), ['approved']);
  }
});
