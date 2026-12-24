import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually } from './lib/browser.mjs';
import { hold } from './lib/hold.mjs';
import { createOidc } from '../src/oidc.js';
import { MIN, SPAN, SWEEP } from './lib/touch.mjs';

const s = await launch('members and invites', (weave) => {
  weave.updateWorkspace({ name: 'home' });
  weave.markOnboarded();
}, { server: () => ({ oidc: createOidc({ issuer: 'https://idp.test', clientId: 'weave' }) }) });

const strayNull = (page) => page.evaluate(() => {
  const root = document.querySelector('#modal');
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const hits = [];
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (/\bnull\b/.test(n.textContent)) hits.push(n.textContent);
  return hits;
});

if (s) {
  const { base, browser, weave } = s;

  {
    const theme = 'light';
    test(`the home header ends on Invite, the default workspace has no workspace dots, and home has no Members box (${theme}, Issue #759, Feature #347)`, async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await page.goto(`${base}/`, { waitUntil: 'networkidle' });
      await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
      const invite = page.locator('#main .view-header .wv-invite-btn');
      await invite.waitFor();
      assert.equal((await invite.textContent()).trim(), 'Invite');
      const order = await page.evaluate(() => {
        const head = document.querySelector('#main .view-header');
        const btn = head.querySelector('.wv-invite-btn');
        const row = [...btn.parentElement.children].filter((n) => n.getClientRects().length);
        return { dots: !!head.querySelector('.dots-btn[title="Workspace actions"]'), last: row.at(-1) === btn };
      });
      assert.equal(order.dots, false, 'the default workspace has no workspace menu, so no dots');
      assert.ok(order.last, 'Invite closes the header actions');
      assert.equal(await page.locator('.wv-members-box').count(), 0, 'no collapsed Members box on home');
      assert.equal(await page.locator('#main .wv-invite-form').count(), 0, 'no invite form on the home page itself');
      await page.close();
    });

    test(`invite, copy the link, revoke from the Invite dialog (${theme}, Issue #759)`, async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await page.goto(`${base}/`, { waitUntil: 'networkidle' });
      await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
      await page.click('#main .view-header .wv-invite-btn');
      await page.locator('#modal .wv-invite-form').waitFor();
      assert.equal((await page.locator('#modal h2').textContent()).trim(), 'Invite people');
      const top = await page.evaluate(() => {
        const m = document.querySelector('#modal');
        const y = (q) => m.querySelector(q)?.getBoundingClientRect().top ?? null;
        return { form: y('.wv-invite-form'), members: y('.wv-members-sub') };
      });
      assert.ok(top.form < top.members, 'email, role and Invite sit above the lists');
      assert.match(await page.locator('#modal').textContent(), /No one else has joined yet/);
      assert.match(await page.locator('#modal').textContent(), /No pending invites/);
      assert.deepEqual(await strayNull(page), [], 'no stray null in the dialog');
      const face = page.locator('#modal .wv-invite-form .picker-face');
      assert.equal((await face.textContent()).trim(), 'Editor, paid seat', 'Editor is the default');
      await page.fill('#modal .wv-invite-form input[type=email]', `${theme}@example.com`);
      await face.click();
      const opts = page.locator('.chip-pop .chip-pop-row');
      await opts.first().waitFor();
      assert.deepEqual((await opts.allTextContents()).map((t) => t.replace(/^\d+|✓/g, '').trim()), ['Editor, paid seat', 'Observer, free', 'Architect, paid']);
      await opts.filter({ hasText: 'Observer, free' }).click();
      await page.click('#modal .wv-invite-form .wv-invite-send');
      const link = page.locator('#modal .wv-invite-link input');
      await link.waitFor();
      assert.match(await link.inputValue(), /\/api\/auth\/oidc\/start\?invite=wvi_[\w-]+$/);
      assert.match(await page.locator('#modal .wv-invite-note', { hasText: 'Send this link' }).textContent(), /does not send email/);
      assert.deepEqual(await strayNull(page), [], 'no stray null after an invite');
      const row = page.locator('#modal .wv-members .list-row', { hasText: `${theme}@example.com` });
      assert.match(await row.textContent(), /Observer, free/);
      assert.deepEqual(weave.listInvites().map((i) => [i.email, i.role]), [[`${theme}@example.com`, 'observer']]);
      await row.locator('button', { hasText: 'Revoke' }).click();
      assert.equal(weave.listInvites().length, 1, 'a click alone revokes nothing');
      await hold(row.locator('button', { hasText: 'Revoke' }));
      await row.waitFor({ state: 'detached' });
      assert.deepEqual(await eventually(() => weave.listInvites().length, 0), 0);
      assert.deepEqual(await strayNull(page), [], 'no stray null after a revoke');
      await page.close();
    });

    test(`Invite lives on the workspace page's Invite button, not in the workspace menu (${theme}, Feature #347)`, async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await page.goto(`${base}/`, { waitUntil: 'networkidle' });
      await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
      await page.locator('#main .view-header .wv-invite-btn').waitFor();
      const dots = page.locator('#main .view-header .dots-btn[title="Workspace actions"]');
      if (await dots.count()) {
        await dots.click();
        await page.waitForSelector('.wv-menu .wv-menu-row');
        assert.equal(await page.locator('.wv-menu .wv-menu-row', { hasText: 'Invite people' }).count(), 0, 'the workspace menu carries no invite row');
        await page.keyboard.press('Escape');
      }
      await page.click('#main .view-header .wv-invite-btn');
      await page.locator('#modal .wv-invite-form input[type=email]').waitFor();
      assert.equal((await page.locator('#modal h2').textContent()).trim(), 'Invite people');
      await page.fill('#modal .wv-invite-form input[type=email]', `enter-${theme}@example.com`);
      await page.press('#modal .wv-invite-form input[type=email]', 'Enter');
      await page.locator('#modal .wv-invite-link input').waitFor();
      assert.ok(await page.locator('#modal').isVisible(), 'Return invites and keeps the dialog open');
      assert.ok(weave.listInvites().some((i) => i.email === `enter-${theme}@example.com`));
      for (const i of weave.listInvites()) weave.revokeInvite(i.id);
      await page.close();
    });
  }

  const BOXES = () => {
    const box = (n) => { const r = n.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    const row = document.querySelector('#modal .list-row[data-invite]');
    return { modal: box(document.querySelector('#modal')), row: box(row), revoke: box(row.querySelector('button.hold-btn')), mail: box(row.firstElementChild), wide: document.querySelector('#modal').scrollWidth - document.querySelector('#modal').clientWidth };
  };
  const inside = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
  const size = (b) => `${Math.round(b.width * 10) / 10}x${Math.round(b.height * 10) / 10}`;
  for (const theme of ['light', 'dark']) {
    test(`on a phone the Invite dialog keeps every control at ${MIN}px and a pending invite shows its whole Revoke button (${theme}, Issues #1225, #2065)`, async () => {
      const mail = `${theme}.pending.phone.invite@example.com`;
      assert.ok(mail.length >= 30, 'the email is long enough to crowd a 390px row');
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      try {
        await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
        await page.goto(`${base}/`, { waitUntil: 'networkidle' });
        await page.tap('#main .wv-invite-btn');
        await page.locator('#modal .wv-invite-form input[type=email]').waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-bs-theme')), theme);
        await page.fill('#modal .wv-invite-form input[type=email]', mail);
        await page.tap('#modal .wv-invite-form .wv-invite-send');
        await page.locator('#modal .list-row[data-invite] button.hold-btn').waitFor();
        await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))));
        const b = await page.evaluate(BOXES);
        const span = (x) => `${Math.round(x.left)} to ${Math.round(x.right)}`;
        const short = [];
        if (!inside(b.revoke, b.modal)) short.push(`Revoke (${span(b.revoke)}) leaves the dialog (${span(b.modal)})`);
        if (!inside(b.revoke, b.row)) short.push(`Revoke (${span(b.revoke)}) leaves its row (${span(b.row)})`);
        if (!inside(b.mail, b.row)) short.push(`the email (${span(b.mail)}) leaves its row (${span(b.row)})`);
        if (b.wide > 0) short.push(`the dialog scrolls sideways by ${b.wide}px`);
        if (b.revoke.height < MIN) short.push(`Revoke draws ${size(b.revoke)}`);
        for (const top of [0, 1]) {
          await page.evaluate((end) => { const m = document.querySelector('#modal'); m.scrollTop = end ? m.scrollHeight : 0; }, top);
          const seen = await page.evaluate(SWEEP, ['#modal']);
          assert.ok(seen.length >= 2, 'the dialog offers controls to sweep');
          for (const c of seen) if (c.over || c.left + c.right < SPAN || c.up + c.down < SPAN) short.push(c.over ? `${c.label} is covered by ${c.over}` : `${c.label} taps ${c.left + c.right}x${c.up + c.down}`);
        }
        assert.deepEqual([...new Set(short)], [], `the phone Invite dialog clips a control or keeps one under the ${MIN}px hit area`);
      } finally {
        for (const i of weave.listInvites()) weave.revokeInvite(i.id);
        await page.close();
      }
    });
  }

  test('on a desktop the Invite dialog keeps its drawn sizes (Issue #1225)', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      await page.goto(`${base}/`, { waitUntil: 'networkidle' });
      await page.click('#main .view-header .wv-invite-btn');
      await page.locator('#modal .wv-invite-form input[type=email]').waitFor();
      const h = await page.evaluate(() => Object.fromEntries(Object.entries({ mail: '#modal .wv-invite-form input', role: '#modal .wv-invite-form .picker-face', send: '#modal .wv-invite-send', done: '#modal .actions .btn' })
        .map(([k, q]) => [k, Math.round(document.querySelector(q).getBoundingClientRect().height)])));
      assert.deepEqual(h, { mail: 40, role: 40, send: 48, done: 32 }, 'a fine pointer keeps the sizes it drew before the touch floor reached this dialog');
    } finally { await page.close(); }
  });
}
