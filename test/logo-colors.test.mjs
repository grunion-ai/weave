import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { UNREADABLE, filesUnder, judge, marksIn, marksInFile, marksInText } from '../brand/logo-colors.mjs';
import { weaveSvg } from '../brand/build-logos.mjs';
import { H3, markPair } from '../src/mark.js';
import { renderAuthPage } from '../src/auth-page.js';
import { handleApplet } from '../src/applet.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const LIST = JSON.parse(readFileSync(new URL('../brand/approved-colors.json', import.meta.url), 'utf8'));
const SCAN = [ROOT, ['brand', 'public', 'src', 'docs', 'plugins', 'README.md'], ['vendor', 'docs/architecture']];
const FILES = filesUnder(...SCAN);
const appletPage = () => {
  const before = process.env.WEAVE_APPLET_PASSCODE;
  process.env.WEAVE_APPLET_PASSCODE = 'planted';
  try { return handleApplet({ weave: {}, rx: { method: 'GET', header: () => null }, path: '/t', mount: '', out: (status, body) => body }); }
  finally { if (before === undefined) delete process.env.WEAVE_APPLET_PASSCODE; else process.env.WEAVE_APPLET_PASSCODE = before; }
};
const RENDERED = { 'src/mark.js': markPair('t'), 'src/auth-page.js': renderAuthPage({ workspace: 'acme' }), 'src/applet.js': appletPage() };
const pairs = (file, marks) => [...new Map(marks.map(({ lead, second, ground }) => [`${lead} + ${second} on ${ground}`, { file, lead, second, ground }])).values()];
const found = [
  ...FILES.flatMap((file) => pairs(file, marksInFile(ROOT + file))),
  ...Object.entries(RENDERED).flatMap(([file, html]) => pairs(file, marksInText(html))),
];

test('every weave mark in the repo is drawn in approved colors', () => {
  const wrong = found.filter((m) => judge(LIST, m.file, m) === 'not approved').map((m) => `${m.file}: ${m.lead} + ${m.second} on ${m.ground ?? 'a ground the check cannot read'}`);
  assert.deepEqual(wrong, [], 'these marks use strand colors that brand/approved-colors.json does not allow');
  assert.ok(found.filter((m) => judge(LIST, m.file, m) === 'approved').length > 40, 'the scan reads the brand files');
});

test('an exception leaves the list once its file is clean, so the lists only shrink', () => {
  const stale = [...LIST.noRuling, ...LIST.waiting, ...LIST.dimmed].flatMap((v) => v.files
    .filter((file) => !found.some((m) => m.file === file && m.lead === v.lead && m.second === v.second)).map((file) => `${v.id}: ${file}`));
  assert.deepEqual(stale, []);
});

test('a file of a kind the check cannot read is named in the list after someone has looked at it', () => {
  assert.deepEqual(filesUnder(...SCAN, UNREADABLE), [...LIST.cannotRead].sort(), 'look at the logo in a new file, then name it under cannotRead in brand/approved-colors.json');
  for (const kind of ['.webp', '.jpg', '.jpeg', '.gif', '.pdf', '.ico', '.mp4']) assert.ok(UNREADABLE.has(kind), kind);
});

test('the list of dark files names every dark file whose ground the check cannot read', () => {
  const unread = (file) => found.some((m) => m.file === file && (!m.ground || m.ground === 'transparent'));
  assert.deepEqual(FILES.filter((file) => /[-_]dark[-_.]/.test(file) && unread(file) && !LIST.dark.includes(file)), [], 'name these under dark in brand/approved-colors.json');
  assert.deepEqual(LIST.dark.filter((file) => !unread(file)), [], 'these no longer need the list');
});

test('blue and ink planted in the dark mark of a file or a page is caught', () => {
  const ink = weaveSvg({ c1: '#2563eb', c2: '#0c1b33' });
  assert.equal(judge(LIST, 'public/brand/weave-mark-dark.svg', marksInText(ink)[0]), 'not approved');
  assert.equal(judge(LIST, 'public/brand/weave-mark-light.svg', marksInText(ink)[0]), 'approved');
  const both = (tag, mark) => `<${tag} class="mark-light">${mark}</${tag}><${tag} class="wv-mark mark-dark">${mark}</${tag}>${mark}`;
  for (const text of [both('span', ink), JSON.stringify(both('span', ink)), both('svg', ink.replace(/^<svg[^>]*>|<\/svg>$/g, ''))]) {
    const seen = marksInText(text);
    assert.deepEqual(seen.map((m) => m.ground), ['light', 'dark', undefined]);
    assert.deepEqual(seen.map((m) => judge(LIST, 'any.html', m)).slice(0, 2), ['approved', 'not approved']);
  }
  for (const page of ['public/index.html', 'public/start.html', 'public/404.html', 'public/brand/weave-loader-rope.html']) {
    const text = readFileSync(ROOT + page, 'utf8'), at = text.indexOf('mark-dark', text.indexOf('<svg'));
    const planted = text.slice(0, at) + text.slice(at).replace(/#60a5fa|#2563eb/g, (c, i, rest) => (/M ?12[ ,]+28/.test(rest.slice(rest.lastIndexOf('<', i), i)) ? '#0c1b33' : c));
    assert.ok(marksInText(planted).some((m) => m.second === '#0c1b33' && m.ground === 'dark'), page);
    assert.ok(!marksInText(text).some((m) => m.second === '#0c1b33' && m.ground === 'dark'), page);
  }
});

test('the applet page draws its marks where the check can see them, light and dark, on the keypad and in the header', () => {
  const html = RENDERED['src/applet.js'];
  assert.equal(html.match(/class="wv-mark[^"]*-(light|dark)"/g).length, 4);
  assert.deepEqual(pairs('src/applet.js', marksInText(html)).map((m) => [m.ground, m.second]), [['light', '#0c1b33'], ['dark', '#2563eb']]);
});

test('the status page swaps its second strand in CSS: ink on light, brand blue on dark', () => {
  const strands = [...readFileSync(`${ROOT}public/status.css`, 'utf8').matchAll(/(@media\s*\(prefers-color-scheme:\s*dark\)\s*\{)?:root\{[^}]*--strand:(#[0-9a-f]+)/g)].map((m) => [m[1] ? 'dark' : 'light', m[2]]);
  assert.deepEqual(strands, [['light', '#0c1b33'], ['dark', '#2563eb']]);
  for (const [ground, second] of strands) assert.equal(judge(LIST, 'public/status.html', { lead: '#2563eb', second, ground }), 'approved');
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
  const svg = weaveSvg({ c1: lead, c2: second }).replace('>', `><rect width="48" height="48" fill="${ground}"/>`);
  return [marksInText(svg), marksInText(`<img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">`), marksIn(drawn(lead, second, ground))];
};

test('a planted logo in the wrong colors is caught in an SVG, in embedded data and in pixels', () => {
  for (const [lead, second, ground] of [['#2563eb', '#60a5fa', '#0f1115'], ['#e0dcd4', '#bcd3ff', '#2563eb'], ['#d946ef', '#0c1b33', '#ffffff']]) {
    for (const marks of readings(lead, second, ground)) {
      assert.deepEqual(marks.map((m) => [m.lead, m.second, m.ground]), [[lead, second, ground]]);
      assert.equal(judge(LIST, 'public/brand/planted.svg', marks[0]), 'not approved');
    }
  }
});

const GROUNDS = { light: ['#ffffff', '#eceff3'], dark: ['#0f1115', '#181b21', '#0c1b33'] };
const verdicts = (lead, second, ground) => readings(lead, second, ground).map((marks) => marks.map((m) => judge(LIST, 'any.svg', m)).join());

test('an approved version passes on its own surfaces and fails on the other one', () => {
  for (const { id, lead, second, on } of LIST.approved) for (const [surface, grounds] of Object.entries(GROUNDS)) for (const ground of grounds) {
    if (second === ground) continue;
    const expected = on.includes(surface) ? 'approved' : 'not approved';
    assert.deepEqual(verdicts(lead, second, ground), [expected, expected, expected], `${id} on ${ground}`);
  }
});

test('on dark, only all blue passes, and blue and white fails everywhere', () => {
  assert.deepEqual(LIST.approved.filter((v) => v.on.includes('dark')).map((v) => [v.lead, v.second]), [['#2563eb', '#2563eb']]);
  for (const ground of Object.values(GROUNDS).flat().filter((g) => g !== '#ffffff')) assert.deepEqual(verdicts('#2563eb', '#ffffff', ground), ['not approved', 'not approved', 'not approved'], `blue and white on ${ground}`);
  for (const [lead, second] of [['#2563eb', '#ffffff'], ['#2563eb', '#fefefe'], ['#e0dcd4', '#e0dcd4'], ['#ffffff', '#ffffff'], ['#2563eb', '#e0dcd4'], ['#2563eb', '#bcd3ff'], ['#2563eb', '#60a5fa'], ['#3b82f6', '#60a5fa'], ['#2563eb', '#eef2f8'], ['#ffffff', '#2563eb'], ['#2563eb', '#0c1b33']]) {
    assert.deepEqual(verdicts(lead, second, '#0f1115'), ['not approved', 'not approved', 'not approved'], `${lead} + ${second}`);
  }
});

test('the ground is the last filled shape of the whole drawing, never a mask', () => {
  const inner = weaveSvg({ c1: '#2563eb', c2: '#ffffff' });
  const badge = `<svg viewBox="0 0 90 90"><rect width="90" height="90" fill="#ffffff"/><svg><circle r="4" fill="#eceff3"/></svg><circle r="40" style="fill:#0c1b33"/>${inner}</svg>`;
  for (const text of [badge, JSON.stringify(badge), JSON.stringify(badge).replaceAll('</', '<\\/')]) assert.deepEqual(marksInText(text).map((m) => m.ground), ['#0c1b33']);
  assert.equal(marksInText(`<svg><rect width="9" height="9" fill="#0c1b33"/></svg>${inner}`)[0].ground, undefined);
});

test('a ground the check cannot read counts as light, unless the list names the file as dark', () => {
  const [ink] = marksInText(weaveSvg({ c1: '#2563eb', c2: '#0c1b33' })), [white] = marksInText(weaveSvg({ c1: '#2563eb', c2: '#ffffff' }));
  assert.equal(ink.ground, undefined);
  for (const ground of [undefined, 'transparent']) {
    assert.equal(judge(LIST, 'public/brand/weave-mark-light.svg', { ...ink, ground }), 'approved');
    assert.equal(judge(LIST, 'public/brand/weave-mark-dark.svg', { ...ink, ground }), 'not approved');
    for (const file of ['public/brand/weave-mark-light.svg', 'public/brand/weave-mark-dark.svg']) assert.equal(judge(LIST, file, { ...white, ground }), 'not approved');
  }
  assert.equal(judge(LIST, 'public/brand/weave-mark-dark.svg', { ...ink, ground: '#ffffff' }), 'approved');
});
