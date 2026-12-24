import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Weave } from '../../src/engine.js';
import { startServer } from '../../src/server.js';

const pw = await import('playwright').catch(() => null);
const browserType = pw && (pw[process.env.WEAVE_BROWSER || 'chromium'] ?? pw.chromium);

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

let held = null;
function lease(manager) {
  if (!held) {
    const fresh = { refs: 0 };
    fresh.ready = manager.request({ type: 'lease', root: ROOT, files: [], env: { WEAVE_BROWSER: process.env.WEAVE_BROWSER, ...manager.admissionEnv() } }, { start: true, lease: true })
      .then((r) => {
        if (r.endpoint) return r;
        const refused = r.code === manager.NOT_ADMITTED ? `TEST MANAGER NOT ADMITTED: ${r.error}` : r.error || 'test manager provided no browser endpoint';
        throw Object.assign(new Error(refused), { code: r.code });
      });
    fresh.ready.catch(() => { if (held === fresh) held = null; });
    held = fresh;
  }
  const shared = held;
  shared.refs++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (--shared.refs) return;
    if (held === shared) held = null;
    shared.ready.then((r) => r.release(), () => {});
  };
  return shared.ready.then((r) => ({ endpoint: r.endpoint, release }), (error) => { release(); throw error; });
}

export const chromium = browserType && new Proxy(browserType, {
  get(target, name) {
    if (name !== 'launch') { const value = target[name]; return typeof value === 'function' ? value.bind(target) : value; }
    return async () => {
      let leased;
      let endpoint = process.env.WEAVE_TEST_BROWSER_ENDPOINT;
      if (!endpoint) {
        const manager = await import('../../scripts/test-manager.mjs');
        if (process.env.WEAVE_TEST_JOB) {
          const r = await manager.request({ type: 'browser', job: process.env.WEAVE_TEST_JOB });
          if (!r.endpoint) throw new Error(r.error || 'test manager provided no browser endpoint');
          endpoint = r.endpoint;
        } else ({ endpoint } = leased = await lease(manager));
      }
      let connected;
      try { connected = await target.connect(endpoint); }
      catch (error) { leased?.release(); throw error; }
      if (leased) {
        const close = connected.close.bind(connected);
        connected.close = async () => { try { await close(); } finally { leased.release(); } };
        connected.once('disconnected', leased.release);
      }
      return connected;
    };
  },
});

const engineFor = (engine) => (!engine || pw[engine] === browserType ? chromium : pw[engine]);

export const PHONE = 'iPhone 15';
export function phoneProfile() {
  if (!pw) return null;
  const { defaultBrowserType, ...page } = pw.devices[PHONE];
  return { engine: defaultBrowserType, page };
}
export const phonePage = (browser, options = {}) => browser.newPage({ ...phoneProfile().page, ...options });
export const phoneBrowser = () => engineOf(phoneProfile().engine);

const modeledPhone = (width, height, deviceScaleFactor, screen = { width, height }) => ({
  userAgent: pw?.devices['iPhone 17']?.userAgent,
  viewport: { width, height }, screen, deviceScaleFactor, isMobile: true, hasTouch: true,
});
const listedPhone = (name, fallback) => {
  const listed = pw?.devices[name] ?? fallback;
  if (!listed) throw new Error(`playwright has no device named ${name}; install the version .github/test-tools/package.json pins: npm ci --prefix .github/test-tools && ln -s .github/test-tools/node_modules node_modules`);
  const { defaultBrowserType, ...page } = listed;
  return page;
};
export const PHONES = pw ? [
  { name: 'iPhone SE (3rd generation)', page: listedPhone('iPhone SE (3rd gen)', modeledPhone(375, 667, 2)) },
  { name: 'iPhone 17', page: listedPhone('iPhone 17') },
  { name: 'iPhone 17 Pro Max', page: listedPhone('iPhone 17 Pro Max') },
  { name: 'iPhone Duo closed', page: modeledPhone(382, 580, 3, { width: 466, height: 678 }) },
  { name: 'iPhone Duo open', page: modeledPhone(669, 951, 3) },
] : [];

export async function phoneMatrix(browser) {
  const first = process.env.WEAVE_BROWSER || 'chromium';
  const engines = [[first, browser]];
  if (first !== 'webkit') engines.push(['webkit', await engineOf('webkit')]);
  return engines.flatMap(([engine, b]) => PHONES.map((phone) => ({
    engine, phone, label: `${engine === 'webkit' ? 'Safari' : 'Chrome'} on ${phone.name}`,
    open: (options = {}) => (b ? b.newPage({ ...phone.page, ...options }) : Promise.reject(new Error(`${engine} did not launch`))),
  })));
}

export async function eachPhone(t, matrix, check, { options } = {}) {
  const failed = [];
  for (const [i, run] of matrix.entries()) {
    let page = null;
    try {
      page = await run.open(options);
      const skipped = await check(page, run, i);
      if (typeof skipped === 'string') t.diagnostic(`${run.label}: not checked, ${skipped}`);
    } catch (error) {
      failed.push(`${run.label}: ${String(error.message).split('\n')[0]}`);
    } finally {
      await page?.close().catch(() => {});
    }
  }
  if (failed.length) throw new Error(`${failed.length} of ${matrix.length} phones fail:\n${failed.join('\n')}`);
}
export const touchScroll = (page, { x, y }, dy) => page.evaluate(([px, py, d]) => {
  let n = document.elementFromPoint(px, py);
  while (n && n !== document.documentElement && !(n.scrollHeight > n.clientHeight && /auto|scroll/.test(getComputedStyle(n).overflowY))) n = n.parentElement;
  (n && n !== document.documentElement ? n : document.scrollingElement).scrollBy({ top: d, behavior: 'instant' });
}, [x, y, dy]);

const TORN_DOWN = /has been disposed|has been closed|Target closed|Request context disposed/i;
export const whileOpen = (handler) => async (route, request) => {
  try {
    return await handler(route, request);
  } catch (error) {
    if (!TORN_DOWN.test(String(error?.message ?? ''))) throw error;
    return undefined;
  }
};

export async function launch(name, seed = () => {}, options = {}) {
  if (!chromium) {
    test(`${name} (browser)`, { skip: 'playwright not installed' }, () => {});
    return null;
  }
  if (options.editor) pinned = options.editor;
  const browser = await engineFor(options.phone ? phoneProfile().engine : options.engine).launch();
  if (THROTTLE) throttle(browser);
  pinEditor(browser);
  const weave = options.weave?.() ?? new Weave();
  let server;
  test.after(async () => {
    await browser?.close();
    server?.close();
  });
  const handles = (await seed(weave)) ?? {};
  ({ server } = await startServer(weave, { port: 0, ...(handles.workspaces ? { workspaces: handles.workspaces } : {}), ...(options.server?.(weave) ?? {}) }));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { weave, server, base, browser, ...handles };
}

const THROTTLE = Number(process.env.WEAVE_CPU_THROTTLE) || 0;
function throttle(browser) {
  const slow = async (page) => {
    const cdp = await page.context().newCDPSession(page).catch(() => null);
    await cdp?.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  };
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...a) => { const page = await newPage(...a); await slow(page); return page; };
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => {
    const ctx = await newContext(...a);
    const ctxPage = ctx.newPage.bind(ctx);
    ctx.newPage = async () => { const page = await ctxPage(); await slow(page); return page; };
    return ctx;
  };
}

let pinned = null;
function pinEditor(browser) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => {
    const ctx = await newContext(...a);
    if (pinned) await ctx.addInitScript((kind) => { try { if (!localStorage.getItem('weave.editor')) localStorage.setItem('weave.editor', kind); } catch {} }, pinned);
    return ctx;
  };
}

const extraEngines = new Map();
test.after(async () => {
  for (const browser of extraEngines.values()) await browser?.close().catch(() => {});
  extraEngines.clear();
});
export async function launchEngine(api, name) {
  if (!api[name]) throw new Error(`playwright has no ${name} engine, so the cases that need it cannot run`);
  if (process.env.WEAVE_TEST_ENGINE_FAIL?.split(',').includes(name)) {
    throw new Error(`${name} launch refused by WEAVE_TEST_ENGINE_FAIL`, { cause: new Error(`WEAVE_TEST_ENGINE_FAIL names ${name}`) });
  }
  try {
    return await api[name].launch();
  } catch (cause) {
    throw new Error(`${name} did not launch, so the cases that need it cannot run: ${cause.message}`, { cause });
  }
}
export async function engineOf(name) {
  if (!pw) return null;
  if (!extraEngines.has(name)) {
    const browser = await launchEngine(pw, name);
    if (THROTTLE) throttle(browser);
    pinEditor(browser);
    extraEngines.set(name, browser);
  }
  return extraEngines.get(name);
}

export const journeyCells = (browser, cells) => ({
  desktop: { browser: async () => browser, options: cells.desktop },
  phone: { browser: () => engineOf(cells.phone.engine), options: { engine: cells.phone.engine, ...phoneProfile()?.page } },
});

export async function painted(page, selector, { timeout = 30000, state } = {}) {
  try {
    await page.waitForSelector(selector, state ? { timeout, state } : { timeout });
  } catch (err) {
    const read = page.evaluate(() => {
      const main = document.querySelector('#main');
      return {
        hash: location.hash,
        skeleton: !!document.querySelector('#main .sk-row, #main .sk-card, #main .sk-toolbar'),
        main: main ? [...main.children].map((n) => n.className || n.tagName) : null,
        rows: document.querySelectorAll('.wv-grid tbody tr.entity-row').length,
        toast: document.querySelector('#wv-toasts')?.textContent?.trim() || '',
      };
    }).catch((unreadable) => ({ unreadable: String(unreadable) }));
    const gaveUp = new Promise((say) => setTimeout(() => say({ unreadable: 'the page did not answer in 2000 ms' }), 2000).unref());
    const why = await Promise.race([read, gaveUp]);
    err.message += `\n${selector} never painted within ${timeout} ms; the page says ${JSON.stringify(why)}`;
    throw err;
  }
}

export async function styleOf(locator, prop, want, { timeout = 10000 } = {}) {
  const handle = await locator.elementHandle();
  await locator.page().waitForFunction(([n, p, w]) => getComputedStyle(n)[p] === w, [handle, prop, want], { timeout }).catch(() => {});
  return handle.evaluate((n, p) => getComputedStyle(n)[p], prop);
}

export async function settled(locator, { timeout = 10000 } = {}) {
  const handle = await locator.elementHandle();
  await locator.page().waitForFunction((n) => n.getAnimations({ subtree: true }).every((a) => a.playState !== 'running'), handle, { timeout });
}

export async function atRest(locator, { timeout = 10000 } = {}) {
  const handle = await locator.elementHandle();
  await locator.page().waitForFunction((n) => {
    if (n.getAnimations({ subtree: true }).some((a) => a.playState === 'running')) return false;
    if (!new DOMMatrix(getComputedStyle(n).transform).isIdentity) return false;
    const box = n.getBoundingClientRect();
    const now = `${Math.round(box.height)},${Math.round(box.top)}`;
    const seen = (window.__atRest ??= new WeakMap());
    const was = seen.get(n);
    seen.set(n, now);
    return was === now;
  }, handle, { timeout });
}

export async function eventually(read, want, { timeout = 10000, every = 50 } = {}) {
  const { isDeepStrictEqual } = await import('node:util');
  const end = Date.now() + timeout;
  let got = await read();
  while (!isDeepStrictEqual(got, want) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, every));
    got = await read();
  }
  return got;
}

export async function headerAction(page, scope, selector, label) {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const direct = page.locator(`${scope} .view-header ${selector} >> visible=true`);
  if (await direct.count() && await direct.first().click({ timeout: 2000 }).then(() => true, () => false)) return;
  await page.click(`${scope} .view-header .head-bar .dots-btn`);
  await page.locator('.wv-menu >> visible=true').locator('.wv-menu-label', { hasText: label }).click();
}
export async function toggleActivity(page, scope = '#main') {
  const direct = page.locator(`${scope} .view-header .activity-btn >> visible=true`);
  if (await direct.count()) return direct.first().click();
  await page.click(`${scope} .view-header .crumb-actions > .eye-btn`);
  await page.click('.table-fields-popover [data-record-activity]');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.table-fields-popover', { state: 'detached' });
}
export async function addDocument(page, scope = '', field = 'Description') {
  const section = `${scope ? `${scope} ` : ''}.doc-section[data-doc-field="${field}"]`;
  await page.waitForFunction((sel) => {
    const s = document.querySelector(sel);
    return !!s && (s.classList.contains('doc-section-empty') || !!s.querySelector('.doc-editor')?.childElementCount);
  }, section, { timeout: 30000 }).catch(() => {});
  const add = page.locator(`${section} > .doc-add`).first();
  if (await add.isVisible()) await add.click();
}
export { openBugReport } from './bug-report.mjs';
