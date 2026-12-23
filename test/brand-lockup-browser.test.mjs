import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launch } from './lib/browser.mjs';
import { Weave } from '../src/engine.js';
import { renderAuthPage, renderRefusalPage } from '../src/auth-page.js';
import { handleApplet } from '../src/applet.js';
import { createOidc } from '../src/oidc.js';
import { startIdp } from './lib/idp.mjs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const idp = await startIdp();
const oidc = createOidc({ issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, name: 'Clerk' });
const s = await launch('the weave mark sits on the wordmark x-height and its ink meets the text edge (Issue #1959)', () => {}, { server: () => ({ oidc }) });
test.after(() => idp.stop());

const TOLERANCE = 0.5;

function geometry({ mark, text, edge, center }) {
  const visible = (sel) => [...document.querySelectorAll(sel)].find((el) => el.getBoundingClientRect().width > 0);
  const svg = visible(mark);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of svg.querySelectorAll(':scope > path')) {
    const b = p.getBBox(), w = parseFloat(p.getAttribute('stroke-width')) / 2;
    x0 = Math.min(x0, b.x - w); y0 = Math.min(y0, b.y - w);
    x1 = Math.max(x1, b.x + b.width + w); y1 = Math.max(y1, b.y + b.height + w);
  }
  const m = svg.getScreenCTM();
  const ink = { left: m.a * x0 + m.e, right: m.a * x1 + m.e, top: m.d * y0 + m.f, bottom: m.d * y1 + m.f };
  const out = { ink, inkMidX: (ink.left + ink.right) / 2, inkMidY: (ink.top + ink.bottom) / 2 };
  if (text) {
    const host = visible(text);
    const node = [...host.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    const range = document.createRange();
    range.selectNodeContents(node);
    out.textLeft = range.getBoundingClientRect().left;
    const wrap = document.createElement('span'), probe = document.createElement('span');
    probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
    node.replaceWith(wrap);
    wrap.append(node, probe);
    const baseline = probe.getBoundingClientRect().bottom;
    wrap.replaceWith(node);
    const cs = getComputedStyle(host);
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const xHeight = ctx.measureText('x').actualBoundingBoxAscent;
    out.xMid = baseline - xHeight / 2;
    out.gap = out.textLeft - ink.right;
  }
  if (edge) {
    const el = visible(edge), r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    out.edge = r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
  }
  if (center) {
    const r = visible(center).getBoundingClientRect();
    out.centerX = (r.left + r.right) / 2;
    out.centerY = (r.top + r.bottom) / 2;
  }
  return out;
}

const near = (actual, expected, label) =>
  assert.ok(Math.abs(actual - expected) <= TOLERANCE, `${label}: ${actual.toFixed(2)} vs ${expected.toFixed(2)} (off by ${(actual - expected).toFixed(2)} px)`);

function lockup(g, { gap, page }) {
  near(g.inkMidY, g.xMid, `${page}: mark ink center against the wordmark x-height center`);
  near(g.gap, gap, `${page}: visible gap from mark ink to wordmark against the CSS gap`);
}

const appletHtml = () => {
  const before = process.env.WEAVE_APPLET_PASSCODE;
  process.env.WEAVE_APPLET_PASSCODE = '2468';
  try {
    return handleApplet({ weave: new Weave(), rx: { method: 'GET', header: () => undefined }, path: '/t', mount: '', out: (code, body) => body });
  } finally {
    if (before === undefined) delete process.env.WEAVE_APPLET_PASSCODE; else process.env.WEAVE_APPLET_PASSCODE = before;
  }
};

const statusHtml = () => read('public/status.html')
  .replace('<link rel="stylesheet" href="/status.css">', `<style>${read('public/status.css')}</style>`)
  .replace('<script src="/status.js" defer></script>', '');

if (s) {
  const open = async (width = 800) => {
    const page = await s.browser.newPage({ viewport: { width, height: 900 }, colorScheme: 'light' });
    page.on('pageerror', () => {});
    return page;
  };

  test('start page: the brand mark sits on the "weave" x-height, its ink on the pane edge, 8px from the word (Issue #1959)', async () => {
    const page = await open();
    try {
      await page.goto(`${s.base.replace('127.0.0.1', 'localhost')}/start`);
      await page.waitForSelector('main h1');
      const g = await page.evaluate(geometry, { mark: '.brand .mark svg', text: '.brand', edge: '.pane' });
      lockup(g, { gap: 8, page: 'start' });
      near(g.ink.left, g.edge, 'start: mark ink left edge against the pane content edge');
      const h1 = await page.evaluate(() => document.querySelector('main h1').getBoundingClientRect().left);
      near(g.ink.left, h1, 'start: mark ink left edge against the heading edge');
    } finally { await page.close(); }
  });

  test('start page: the weave tile mark is centered in its tile (Issue #1959)', async () => {
    const page = await open();
    try {
      await page.goto(`${s.base.replace('127.0.0.1', 'localhost')}/start`);
      await page.waitForSelector('main h1');
      await page.evaluate(() => {
        const tile = Object.assign(document.createElement('span'), { className: 'app-tile weave-tile', id: 'probe-tile' });
        tile.append(document.getElementById('weave-mark').content.firstElementChild.cloneNode(true));
        document.querySelector('main').append(tile);
      });
      const g = await page.evaluate(geometry, { mark: '#probe-tile svg', center: '#probe-tile' });
      near(g.inkMidX, g.centerX, 'tile: ink center x');
      near(g.inkMidY, g.centerY, 'tile: ink center y');
    } finally { await page.close(); }
  });

  test('404 page: the mark ink is centered over the heading, 18px above it (Issue #1959)', async () => {
    const page = await open();
    try {
      await page.setContent(read('public/404.html'));
      const g = await page.evaluate(geometry, { mark: '.mark svg', center: 'h1' });
      near(g.inkMidX, g.centerX, '404: mark ink center against the heading center');
      const top = await page.evaluate(() => document.querySelector('h1').getBoundingClientRect().top);
      near(top - g.ink.bottom, 18, '404: visible gap from mark ink to heading against the CSS margin');
    } finally { await page.close(); }
  });

  for (const [name, html] of [['sign-in page', () => renderAuthPage({ workspace: 'acme' })], ['refusal page', () => renderRefusalPage({ title: 'No access' })]]) {
    test(`${name}: the card mark's ink starts on the heading edge (Issue #1959)`, async () => {
      const page = await open();
      try {
        await page.setContent(html());
        await page.waitForSelector('.card h1:visible');
        const g = await page.evaluate(geometry, { mark: '.card > .mark', edge: '.card' });
        const h1 = await page.evaluate(() => [...document.querySelectorAll('.card h1')].find((h) => h.getBoundingClientRect().width).getBoundingClientRect());
        near(g.ink.left, g.edge, `${name}: mark ink left edge against the card content edge`);
        near(g.ink.left, h1.left, `${name}: mark ink left edge against the heading edge`);
        near(h1.top - g.ink.bottom, 18, `${name}: visible gap from mark ink to heading against the CSS margin`);
      } finally { await page.close(); }
    });
  }

  test('status page: the brand mark sits on the "weave" x-height, its ink on the heading edge (Issue #1959)', async () => {
    const page = await open();
    try {
      await page.setContent(statusHtml());
      const g = await page.evaluate(geometry, { mark: '.brand svg', text: '.brand span', edge: '.shell' });
      lockup(g, { gap: 16, page: 'status' });
      near(g.ink.left, g.edge, 'status: mark ink left edge against the shell content edge');
      const h1 = await page.evaluate(() => document.querySelector('h1').getBoundingClientRect().left);
      near(g.ink.left, h1, 'status: mark ink left edge against the heading edge');
    } finally { await page.close(); }
  });

  test('applet: the header mark sits on the "Tasks" x-height, its ink on the header edge (Issue #1959)', async () => {
    const page = await open(390);
    try {
      await page.setContent(appletHtml());
      const g = await page.evaluate(geometry, { mark: '.wv-head .wv-mark', text: '.wv-head h1', edge: '.wv-head' });
      lockup(g, { gap: 9, page: 'applet' });
      near(g.ink.left, g.edge, 'applet: mark ink left edge against the header content edge');
    } finally { await page.close(); }
  });

  test('applet gate: the logo ink is centered over the title, 22px above it (Issue #1959)', async () => {
    const page = await open(390);
    try {
      await page.setContent(appletHtml());
      const g = await page.evaluate(geometry, { mark: '.wv-gate .logo svg', center: '.wv-gate h2' });
      near(g.inkMidX, g.centerX, 'gate: logo ink center against the title center');
      const top = await page.evaluate(() => document.querySelector('.wv-gate h2').getBoundingClientRect().top);
      near(top - g.ink.bottom, 22, 'gate: visible gap from logo ink to title against the CSS margin');
    } finally { await page.close(); }
  });
}
