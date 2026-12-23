import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, phoneBrowser, phonePage } from './lib/browser.mjs';

let ada, ed, tasks;
const rows = [];
const s = await launch('update button', (root) => {
  root.updateWorkspace({ name: 'root' });
  root.createSpace({ name: 'Work' });
  tasks = root.createTable({ space: 'Work', name: 'Tasks' });
  for (let i = 0; i < 3; i++) rows.push(root.createEntity(tasks.id, { Name: `task ${i}` }).id);
  ada = root.createAccount({ name: 'Ada Lovelace', role: 'architect' }).account;
  ed = root.createAccount({ name: 'Ed Editor', role: 'editor' }).account;
});

if (s) {
  const { base, browser, weave: root } = s;
  const NEXT = '99.0.0';
  const BTN = '#sidebar .nav-identity .update-btn';

  async function open({ account = ada, phone = false, theme = 'light', health = {}, path = '/', start = true } = {}) {
    const says = { ...health };
    const page = phone ? await phonePage(await phoneBrowser()) : await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    if (account) await page.context().addCookies([{ name: `wv_session_${root.state.meta.id}`, value: root.createSession(account.id).token, url: base }]);
    await page.addInitScript((t) => { try { localStorage.setItem('weave-theme', t); } catch {} }, theme);
    await page.route('**/api/health', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), ...says } });
    });
    await page.goto(`${base}${path}`, { waitUntil: 'load' });
    await page.waitForSelector('#sidebar .nav-identity .nav-account[data-state]', { state: 'attached' });
    await page.waitForFunction(() => !!state.health);
    if (start) await page.evaluate(() => startUpdates());
    return { page, says, version: await page.evaluate(() => `v${state.health.version}`), close: () => page.context().close() };
  }
  const label = (page) => page.evaluate((q) => document.querySelector(q)?.textContent ?? null, BTN);
  const reads = (page, want) => page.waitForFunction(([q, t]) => (document.querySelector(q)?.textContent ?? null) === t, [BTN, want]);
  const look = (page) => page.evaluate(() => state.updates.ask());
  const box = (page, sel) => page.locator(sel).first().boundingBox();

  test('a page on the newest version shows no button, no notice and no version label (Feature #408)', async () => {
    const { page, close } = await open({ health: { latestRelease: NEXT, releaseBehind: true }, start: false });
    await page.waitForTimeout(400);
    assert.equal(await label(page), null);
    assert.equal(await page.evaluate(() => !!state.updates), false, 'a fresh page loads none of the update code');
    assert.equal(await page.locator('.wv-toast').count(), 0, 'a newer release raises no notice');
    assert.equal(await page.locator('.nav-health:not([hidden])').count(), 0);
    assert.equal(await page.locator('#sidebar .nav-account-role').isVisible(), true);
    await close();
  });

  for (const theme of ['light', 'dark']) {
    test(`Update takes the role label's place and nothing else in the row moves (${theme}) (Feature #408)`, async () => {
      const { page, says, close } = await open({ theme });
      const before = { row: await box(page, '#sidebar .nav-identity'), mark: await box(page, '.nav-identity-more') };
      says.version = NEXT;
      await look(page);
      await reads(page, 'Update');
      assert.deepEqual({ row: await box(page, '#sidebar .nav-identity'), mark: await box(page, '.nav-identity-more') }, before);
      assert.equal(await page.locator('#sidebar .nav-account-role').isVisible(), false);
      const btn = await box(page, BTN);
      assert.equal(btn.height, 28);
      assert.deepEqual([before.mark.width, before.mark.height], [28, 28], 'the mark keeps the size of the button it replaced');
      assert.equal(await page.locator(BTN).getAttribute('aria-label'), `Update to v${NEXT}`);
      const contrast = await page.locator(BTN).evaluate((n) => {
        const lum = (c) => c.match(/[\d.]+/g).slice(0, 3).map((x) => x / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((t, x, i) => t + x * [0.2126, 0.7152, 0.0722][i], 0);
        const [a, b] = [lum(getComputedStyle(n).color), lum(getComputedStyle(n).backgroundColor)].sort((x, y) => y - x);
        return (a + 0.05) / (b + 0.05);
      });
      assert.ok(contrast >= 4.5, `the label reads on its fill: ${contrast.toFixed(2)}`);
      await close();
    });
  }

  test('a press saves the change that waits, reloads once and says Updated, then goes quiet (Feature #408)', async () => {
    const { page, says, close } = await open({ path: `/#/table/${tasks.id}` });
    says.version = NEXT;
    await look(page);
    await reads(page, 'Update');
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route('**/api/entities/*', async (route) => { if (route.request().method() === 'PATCH') await held; await route.continue(); });
    await page.click(`tr[data-eid="${rows[0]}"] td.name-cell .text-dressed`);
    await page.locator(`tr[data-eid="${rows[0]}"] td.name-cell .inline-edit`).fill('kept');
    await page.locator(BTN).click();
    await reads(page, 'Saving');
    release();
    await page.waitForFunction(() => performance.getEntriesByType('navigation')[0]?.type === 'reload');
    await reads(page, 'Updated');
    assert.equal(await page.evaluate((id) => api('GET', `/entities/${id}`).then((e) => e.name), rows[0]), 'kept');
    await reads(page, null);
    await page.locator('.nav-identity-more').click();
    assert.equal((await page.locator('.wv-menu-row', { hasText: 'What’s new' }).locator('.wv-menu-hint').innerText()).trim(), 'New');
    await close();
  });

  test('an open form holds the button back until it closes, on desktop and phone (Feature #408)', async () => {
    for (const phone of [false, true]) {
      const { page, says, close } = await open({ phone, path: `/#/table/${tasks.id}` });
      await page.waitForSelector('.wv-grid .add-field-btn', { state: 'attached' });
      await page.click(phone ? '.phone-bar .phone-new' : '.add-field-head .add-field-btn');
      await page.waitForSelector('#tray-back');
      says.version = NEXT;
      await page.evaluate(() => { state.updates.ask(); });
      await page.waitForTimeout(900);
      assert.equal(await label(page), null, 'nothing appears behind the form');
      assert.equal(await page.locator('.wv-toast').count(), 0);
      await page.locator('#tray-back button', { hasText: 'Cancel' }).click();
      await page.waitForSelector('#tray-back', { state: 'detached' });
      await reads(page, 'Update');
      await close();
    }
  });

  test('a server that cannot install reports the newer release in the menu alone (Feature #408)', async () => {
    const { page, version, close } = await open({ health: { latestRelease: NEXT, releaseBehind: true } });
    await page.locator('.nav-identity-more').click();
    const rows = await page.locator('.nav-personal-menu [role="menuitem"]').allInnerTexts();
    assert.deepEqual(rows.map((r) => r.replace(/\s+/g, ' ').trim()).slice(0, 3), ['What’s new', `Check for updates v${NEXT} is out`, 'Theme Light']);
    assert.equal(await page.locator('.nav-personal-menu .wv-menu-sep').count(), 2);
    assert.ok(version);
    await close();
  });

  test('an architect on a server that installs gets one press for it; a failure says which version still runs (Feature #408)', async () => {
    const { page, says, version, close } = await open({ health: { latestRelease: NEXT, releaseBehind: true, installs: true } });
    await reads(page, 'Update');
    let asked = 0;
    await page.route('**/api/update', (route) => { asked++; says.updateFailed = { version: NEXT, reason: 'the worker exited' }; return route.fulfill({ status: 202, json: { ok: true } }); });
    await page.locator(BTN).click();
    await reads(page, 'Retry');
    assert.equal(await page.locator('.nav-identity .update-note').innerText(), `Didn’t update. Still on ${version}.`);
    delete says.updateFailed;
    await page.unroute('**/api/update');
    await page.route('**/api/update', (route) => { asked++; says.version = NEXT; says.releaseBehind = false; return route.fulfill({ status: 202, json: { ok: true } }); });
    await page.locator(BTN).click();
    await reads(page, 'Updated');
    assert.equal(asked, 2);
    await close();
  });

  test('a page that gave up on an install stops asking the server about it (Feature #408)', async () => {
    const { page, close } = await open({ health: { latestRelease: NEXT, releaseBehind: true, installs: true } });
    await reads(page, 'Update');
    await page.route('**/api/update', (route) => route.fulfill({ status: 202, json: { ok: true } }));
    let asked = 0;
    page.on('request', (r) => { if (r.url().endsWith('/api/health')) asked++; });
    await page.clock.install();
    await page.locator(BTN).click();
    await reads(page, 'Updating');
    await page.waitForTimeout(500);
    await page.clock.fastForward(130_000);
    await reads(page, 'Retry');
    await page.waitForTimeout(500);
    const before = asked;
    for (let i = 0; i < 4; i++) { await page.clock.fastForward(5000); await page.waitForTimeout(300); }
    assert.equal(asked - before, 0, 'no request follows the answer');
    await close();
  });

  test('a lost connection reads Offline while an update waits, and Update again when it returns (Feature #408)', async () => {
    const { page, says, close } = await open();
    await page.evaluate(() => dispatchEvent(new Event('offline')));
    assert.equal(await label(page), null, 'nothing waits, so nothing shows');
    says.version = NEXT;
    await look(page);
    await reads(page, 'Update');
    await page.evaluate(() => dispatchEvent(new Event('offline')));
    await reads(page, 'Offline');
    assert.equal(await page.locator(BTN).getAttribute('aria-disabled'), 'true');
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await reads(page, 'Update');
    await close();
  });

  test('on a phone the navigation button carries the dot and the button is 44 px in the open navigation (Feature #408)', async () => {
    const { page, says, close } = await open({ phone: true, account: ed });
    const nav = page.locator('.nav-menu:visible').first();
    const dot = () => nav.evaluate((n) => getComputedStyle(n, '::after').content);
    assert.equal(await dot(), 'none');
    says.version = NEXT;
    await look(page);
    await page.waitForFunction(() => document.body.classList.contains('update-waits'));
    assert.notEqual(await dot(), 'none');
    assert.match(await nav.getAttribute('aria-label'), /update ready$/);
    await nav.click();
    await page.locator(BTN).waitFor();
    assert.equal((await box(page, BTN)).height, 44);
    await close();
  });

  test('Check for updates answers once, and with the release check off there is no row and no button (Feature #408)', async () => {
    const { page, version, close } = await open();
    await page.locator('.nav-identity-more').click();
    await page.locator('.wv-menu-row', { hasText: 'Check for updates' }).click();
    await reads(page, 'Up to date');
    await reads(page, null);
    await close();
    const off = await open({ health: { updates: false }, start: false });
    await off.page.locator('.nav-identity-more').click();
    assert.equal(await off.page.locator('.wv-menu-row', { hasText: 'Check for updates' }).count(), 0);
    assert.ok(version);
    await off.close();
  });
}
