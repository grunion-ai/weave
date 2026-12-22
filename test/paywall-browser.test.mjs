import test from 'node:test';
import assert from 'node:assert/strict';
import { createBilling } from '../src/billing.js';
import { createOidc } from '../src/oidc.js';
import { launch } from './lib/browser.mjs';

const shots = process.env.WEAVE_PAYWALL_SHOTS;
const nobody = async () => new Response('{"errors":[{"code":"resource_not_found"}]}', { status: 404 });
const billing = createBilling({ secretKey: 'sk_test_x', plan: 'seat', fetch: nobody });
const oidc = createOidc({ issuer: 'https://idp.example.test', clientId: 'test', clientSecret: 'test', name: 'Test' });

const START = {
  signedIn: true,
  logins: [{ subject: 'user_1', email: 'ada@example.com' }],
  rows: [],
  canCreate: true,
  waiting: null,
  openSignup: false,
  accountName: 'Ada',
  base: 'weave.grunion.ai',
  trialOffer: { days: 14, seatPrice: '$12.00', reminders: true },
};

const BILLING = {
  plan: null, trial: null, seats: 2, orgId: null, planSlug: 'seat', publishableKey: null, seatPrice: '$12.00', me: 'ada', architect: true,
  trialEnded: '2026-12-01T12:00:00.000Z', workspace: 'Harbor',
  usage: { tables: 4, records: 212, people: 3 },
  members: [
    { name: 'ada', role: 'architect', paid: true, seated: false },
    { name: 'ben', role: 'editor', paid: true, seated: false },
    { name: 'cy', role: 'observer', paid: false, seated: true },
  ],
};

const SIZES = [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844 }]];

const s = await launch('paywall', (weave) => {
  weave.createSpace({ name: 'S' });
  weave.createTable({ space: 'S', name: 'T' });
}, { server: () => ({ billing, oidc }) });

if (s) {
  const look = async (page, root) => page.locator(root).evaluate((wall) => {
    const dock = wall.querySelector('.paywall-dock');
    const ctas = [...wall.querySelectorAll('.paywall-cta')];
    const cta = ctas.at(-1);
    return {
      ctas: ctas.length,
      sections: wall.querySelectorAll('.paywall-section').length,
      dock: getComputedStyle(dock).position,
      height: cta.getBoundingClientRect().height,
      wide: cta.getBoundingClientRect().width / wall.getBoundingClientRect().width,
      fill: getComputedStyle(cta).backgroundColor,
      dockLine: getComputedStyle(dock).borderTopStyle,
      dockShadow: getComputedStyle(cta).boxShadow,
      section: ctas.slice(0, -1).map((b) => ({
        fill: getComputedStyle(b).backgroundColor,
        wide: b.getBoundingClientRect().width / wall.getBoundingClientRect().width,
        height: b.getBoundingClientRect().height,
      })),
      boxed: [...wall.querySelectorAll('.paywall-rows, .paywall-faq, .paywall-stat, .paywall-row, .paywall-faq details')]
        .filter((n) => ['Top', 'Right', 'Bottom', 'Left'].filter((side) => getComputedStyle(n)[`border${side}Style`] !== 'none').length > 1)
        .map((n) => n.className || n.tagName),
    };
  });
  const openLayout = (got, where) => {
    assert.deepEqual(got.boxed, [], `${where}: no boxed cards around rows, questions or numbers`);
    assert.equal(got.dockLine, 'none', `${where}: the docked button floats, with no bar line above it`);
    assert.notEqual(got.dockShadow, 'none', `${where}: the floating button casts a shadow`);
    for (const [i, b] of got.section.entries()) {
      assert.notEqual(b.fill, got.fill, `${where}: section button ${i + 1} looks different from the floating one`);
      assert.ok(b.wide < 0.8, `${where}: section button ${i + 1} sits inline, ${Math.round(b.wide * 100)}% wide`);
      assert.ok(b.height >= 44, `${where}: section button ${i + 1} keeps a 44px target`);
    }
  };

  test('before the trial: /start opens on the offer, a button follows every section, and the docked one moves on to the name step', async () => {
    for (const [size, viewport] of SIZES) {
      for (const colorScheme of ['light', 'dark']) {
        const page = await s.browser.newPage({ viewport, colorScheme });
        try {
          const errors = [];
          page.on('pageerror', (e) => errors.push(e.message));
          await page.route('**/api/start', (route) => route.fulfill({ json: START }));
          await page.goto(`${s.base}/start?setup=new`, { waitUntil: 'networkidle' });
          await page.locator('.paywall[data-kind="pre"]').waitFor({ timeout: 5000 });
          assert.equal(await page.locator('#start').getAttribute('data-step'), 'trial');
          assert.match(await page.locator('.paywall-head').textContent(), /free until/);
          assert.match(await page.locator('.paywall-fine').textContent(), /No card needed/);
          const got = await look(page, '.paywall');
          assert.equal(got.sections, 3);
          assert.equal(got.ctas, 4, 'one after each section and one docked');
          assert.equal(got.dock, 'sticky');
          assert.ok(got.height >= 48, `the button is ${got.height}px tall`);
          assert.ok(got.wide > 0.9, 'the docked button spans the column');
          assert.notEqual(got.fill, 'rgba(0, 0, 0, 0)');
          openLayout(got, `pre ${size} ${colorScheme}`);
          if (shots) await page.screenshot({ path: `${shots}/pre-trial-${size}-${colorScheme}.png` });
          await page.locator('.paywall-faq summary', { hasText: 'forget' }).click();
          assert.match(await page.locator('.paywall-faq details[open] p').textContent(), /three days before/);
          if (shots) await page.screenshot({ path: `${shots}/pre-trial-${size}-${colorScheme}-questions.png` });
          await page.locator('.paywall-dock .paywall-cta').click();
          await page.locator('#start[data-step="workspace"]').waitFor({ timeout: 5000 });
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      }
    }
  });

  const tabClear = async (page, where) => {
    const seen = [];
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab');
      const got = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el?.closest('.paywall')) return { other: true };
        if (el.closest('.paywall-dock')) return { done: true };
        if (!el.matches('.paywall-faq summary, .paywall-cta-section')) return { other: true };
        const fine = el.closest('.paywall').querySelector('.paywall-fine').getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return { text: el.textContent.trim(), bottom: Math.round(box.bottom), fine: Math.round(fine.top) };
      });
      if (got.done) break;
      if (got.other) continue;
      seen.push(got.text);
      assert.ok(got.bottom <= got.fine, `${where}: focused "${got.text}" ends at ${got.bottom}px, under the dock from ${got.fine}px`);
    }
    assert.ok(seen.length >= 5, `${where}: tabbed through ${seen.length} questions and section buttons`);
  };

  test('keyboard focus on a question or section button stays clear of the sticky dock', async () => {
    for (const [size, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
      const page = await s.browser.newPage({ viewport, hasTouch: size === 'phone', isMobile: size === 'phone' });
      try {
        await page.route('**/api/start', (route) => route.fulfill({ json: START }));
        await page.goto(`${s.base}/start?setup=new`, { waitUntil: 'networkidle' });
        await page.locator('.paywall[data-kind="pre"]').waitFor({ timeout: 5000 });
        await tabClear(page, `pre ${size}`);
        await page.route('**/api/billing', (route) => route.fulfill({ json: BILLING }));
        await page.goto(`${s.base}/billing`, { waitUntil: 'networkidle' });
        await page.locator('.paywall[data-kind="post"]').waitFor({ timeout: 5000 });
        await tabClear(page, `post ${size}`);
      } finally { await page.close(); }
    }
  });

  test('before the trial: without an offer /start goes straight to the name step', async () => {
    const page = await s.browser.newPage();
    try {
      await page.route('**/api/start', (route) => route.fulfill({ json: { ...START, trialOffer: null } }));
      await page.goto(`${s.base}/start?setup=new`, { waitUntil: 'networkidle' });
      await page.locator('#start[data-step="workspace"]').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('.paywall').count(), 0);
    } finally { await page.close(); }
  });

  test('after the trial: the billing page leads with the convert screen, proof from the workspace and a docked buy button', async () => {
    for (const [size, viewport] of SIZES) {
      for (const colorScheme of ['light', 'dark']) {
        const page = await s.browser.newPage({ viewport, colorScheme });
        try {
          const errors = [];
          page.on('pageerror', (e) => errors.push(e.message));
          let setUp = 0;
          await page.route('**/api/billing', (route) => route.fulfill({ json: BILLING }));
          await page.route('**/api/billing/organization', (route) => { setUp += 1; return route.fulfill({ json: { ...BILLING, orgId: 'org_x' } }); });
          await page.goto(`${s.base}/billing`, { waitUntil: 'networkidle' });
          await page.locator('.paywall[data-kind="post"]').waitFor({ timeout: 5000 });
          assert.equal(await page.locator('.paywall-head').textContent(), 'Keep building Harbor');
          assert.deepEqual(await page.locator('.paywall-stat strong').allTextContents(), ['212', '4', '3']);
          assert.ok((await page.locator('.paywall-row').allTextContents()).some((t) => t.includes('$24.00 a month')));
          assert.equal(await page.locator('#setup').isVisible(), false, 'the convert screen carries the set-up action');
          const got = await look(page, '.paywall');
          assert.equal(got.ctas, 4);
          assert.equal(got.dock, 'sticky');
          assert.ok(got.height >= 48);
          openLayout(got, `post ${size} ${colorScheme}`);
          if (shots) await page.screenshot({ path: `${shots}/post-trial-${size}-${colorScheme}.png` });
          await page.locator('.paywall-dock .paywall-cta').click();
          await page.waitForFunction(() => document.querySelectorAll('.paywall-cta[disabled]').length === 0);
          assert.equal(setUp, 1, 'the buy button sets up billing when the workspace has none');
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      }
    }
  });

  test('after the trial: an Observer sees the screen without a button and is told who buys', async () => {
    const page = await s.browser.newPage();
    try {
      await page.route('**/api/billing', (route) => route.fulfill({ json: { ...BILLING, architect: false } }));
      await page.goto(`${s.base}/billing`, { waitUntil: 'networkidle' });
      await page.locator('.paywall[data-kind="post"]').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('.paywall-cta').count(), 0);
      assert.match(await page.locator('.paywall-fine').textContent(), /Architect/);
    } finally { await page.close(); }
  });

  test('a running trial shows no convert screen on the billing page', async () => {
    const page = await s.browser.newPage();
    try {
      await page.route('**/api/billing', (route) => route.fulfill({ json: { ...BILLING, plan: 'trial', trial: { endsAt: '2026-12-20T00:00:00.000Z', daysLeft: 11 }, trialEnded: undefined, usage: undefined } }));
      await page.goto(`${s.base}/billing`, { waitUntil: 'networkidle' });
      await page.locator('#summary', { hasText: 'free trial' }).waitFor({ timeout: 5000 });
      assert.equal(await page.locator('#paywall').isHidden(), true);
    } finally { await page.close(); }
  });
}
