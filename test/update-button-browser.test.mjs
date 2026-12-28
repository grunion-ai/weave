import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, phoneBrowser, phonePage, whileOpen } from './lib/browser.mjs';

let ada, ed, chris, robin, tasks;
const rows = [];
const s = await launch('update button', (root) => {
  root.updateWorkspace({ name: 'root' });
  root.createSpace({ name: 'Work' });
  tasks = root.createTable({ space: 'Work', name: 'Tasks' });
  for (let i = 0; i < 3; i++) rows.push(root.createEntity(tasks.id, { Name: `task ${i}` }).id);
  ada = root.createAccount({ name: 'Ada Lovelace', role: 'architect' }).account;
  ed = root.createAccount({ name: 'Ed Editor', role: 'editor' }).account;
  chris = root.createAccount({ name: 'Christopher Johnson', role: 'architect' }).account;
  robin = root.createAccount({ name: 'robin.adler', role: 'architect' }).account;
});

if (s) {
  const { base, browser, weave: root } = s;
  const NEXT = '99.0.0';
  const BTN = '#sidebar .nav-identity .update-btn';

  async function open({ account = ada, phone = false, theme = 'light', health = {}, path = '/', start = true, clock = false, nav } = {}) {
    const says = { ...health };
    const page = phone ? await phonePage(await phoneBrowser()) : await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    if (account) await page.context().addCookies([{ name: `wv_session_${root.state.meta.id}`, value: root.createSession(account.id).token, url: base }]);
    await page.addInitScript(([t, px]) => { try { localStorage.setItem('weave-theme', t); if (px) localStorage.setItem('weave-nav-width', px); } catch {} }, [theme, nav && String(nav)]);
    let answered = 0;
    await page.route('**/api/health', whileOpen(async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), ...says } });
      answered++;
    }));
    if (clock) await page.clock.install();
    await page.goto(`${base}${path}`, { waitUntil: 'load' });
    await page.waitForSelector('#sidebar .nav-identity .nav-account[data-state]', { state: 'attached' });
    await page.waitForFunction(() => !!state.health);
    if (start) {
      await page.evaluate(() => startUpdates());
      for (let n = 0; n < 200 && answered < 2; n++) await page.waitForTimeout(25);
      assert.ok(answered >= 2, 'the first check has its answer');
      await page.waitForTimeout(100);
    }
    return { page, says, version: await page.evaluate(() => `v${state.health.version}`), close: async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); await page.context().close(); } };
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
    test(`Update sits between the name and the menu and nothing else in the row moves (${theme}) (Features #408, #414)`, async () => {
      const { page, says, close } = await open({ theme });
      const before = { row: await box(page, '#sidebar .nav-identity'), mark: await box(page, '.nav-identity-more') };
      says.version = NEXT;
      await look(page);
      await reads(page, 'Update');
      assert.deepEqual({ row: await box(page, '#sidebar .nav-identity'), mark: await box(page, '.nav-identity-more') }, before);
      assert.equal(await page.locator('#sidebar .nav-account-role').isVisible(), true, 'the role stays under the name');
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

  test("in a sidebar narrower than its default Update takes the role's place under the name, so the name reads in full and nothing moves (Feature #414)", async () => {
    for (const [nav, narrow] of [[200, true], [260, true], [264, false], [320, false]]) {
      const { page, says, close } = await open({ account: robin, nav });
      const boxes = async () => ({ system: await box(page, '#sidebar .nav-system'), row: await box(page, '#sidebar .nav-identity'), mark: await box(page, '.nav-identity-more'), name: (await box(page, '#sidebar .nav-account-name')).y });
      const before = await boxes();
      const role = await box(page, '#sidebar .nav-account-role');
      says.version = NEXT;
      await look(page);
      await reads(page, 'Update');
      assert.deepEqual(await boxes(), before, `${nav} px: nothing moves`);
      const name = await page.locator('#sidebar .nav-account-name').evaluate((n) => ({ cut: n.scrollWidth > n.clientWidth, bottom: n.getBoundingClientRect().bottom }));
      assert.equal(name.cut, false, `${nav} px: the name reads in full`);
      assert.equal(await page.locator('#sidebar .nav-account-role').isVisible(), !narrow, `${nav} px: the role ${narrow ? 'gives its place' : 'stays'}`);
      const btn = await box(page, BTN);
      if (narrow) {
        assert.equal(btn.height, 24);
        assert.ok(btn.y >= name.bottom && btn.y < role.y + role.height, `${nav} px: Update stands where the role was, clear of the name: ${JSON.stringify({ btn, role, name })}`);
        assert.ok(Math.abs(btn.x - role.x) < 1, 'and starts at the same edge');
        assert.ok(btn.x + btn.width <= before.mark.x, 'clear of the menu');
      } else {
        assert.equal(btn.height, 28);
        assert.ok(btn.x > role.x + 20 && btn.y < name.bottom, `${nav} px: Update shares the line`);
      }
      await close();
    }
  });

  test('every word of the button fits a 200 px sidebar beside the menu (Feature #414)', async () => {
    const { page, says, close } = await open({ account: robin, nav: 200 });
    says.version = NEXT;
    await look(page);
    await reads(page, 'Update');
    const words = ['Checking', 'Up to date', 'Update', 'Saving', 'Updating', 'Updated', 'Offline', 'Retry'];
    const room = await page.evaluate(([q, list]) => {
      const btn = document.querySelector(q);
      const label = [...btn.childNodes].at(-1);
      const mark = document.querySelector('.nav-identity-more').getBoundingClientRect().left;
      return list.map((w) => { label.textContent = w; return [w, Math.floor(mark - btn.getBoundingClientRect().right)]; });
    }, [BTN, words]);
    assert.deepEqual(room.filter(([, px]) => px < 0), []);
    await close();
  });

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

  const note = (page) => page.locator('.nav-identity .update-note').innerText();
  const loaded = (page) => page.evaluate(() => performance.getEntriesByType('navigation')[0]?.type);
  const named = (page, id) => page.evaluate((i) => api('GET', `/entities/${i}`).then((e) => e.name), id);
  const ready = async (o = {}) => { const got = await open({ path: `/#/table/${tasks.id}`, ...o }); got.says.version = NEXT; await look(got.page); await reads(got.page, 'Update'); return got; };
  const type = async (page, id, text) => { await page.click(`tr[data-eid="${id}"] td.name-cell .text-dressed`); await page.locator(`tr[data-eid="${id}"] td.name-cell .inline-edit`).fill(text); };
  const patches = (page, answer) => page.route('**/api/entities/*', (route) => (route.request().method() === 'PATCH' ? answer(route) : route.continue()));

  test('a change the server refuses stops the update and keeps its notice; Retry goes on once it is settled (Feature #408)', async () => {
    const { page, close } = await ready();
    const theirs = await page.evaluate((id) => api('GET', `/entities/${id}`), rows[1]);
    await patches(page, (route) => route.fulfill({ status: 412, json: { error: 'Changed since you read it', code: 'stale', entity: theirs } }));
    await type(page, rows[1], 'mine');
    await page.locator(BTN).click();
    await reads(page, 'Retry');
    assert.equal(await note(page), '1 change isn’t saved. Nothing was updated.');
    const mine = page.locator('.wv-toast-action', { hasText: 'Use mine' });
    assert.deepEqual([await loaded(page), await mine.count()], ['navigate', 1]);
    await page.locator(BTN).click();
    await page.waitForTimeout(600);
    assert.deepEqual([await loaded(page), await label(page)], ['navigate', 'Retry'], 'the notice is still open, so the words are still at stake');
    await page.unroute('**/api/entities/*');
    await mine.click();
    await page.locator(BTN).click();
    await reads(page, 'Updated');
    assert.equal(await named(page, rows[1]), 'mine');
    await close();
  });

  test('a save that keeps failing is sent twice, then the update stops (Feature #408)', async () => {
    const { page, close } = await ready();
    let sent = 0;
    await patches(page, (route) => { sent++; return route.fulfill({ status: 500, json: { error: 'broken' } }); });
    await type(page, rows[1], 'never lands');
    await page.locator(BTN).click();
    await reads(page, 'Retry');
    assert.deepEqual([sent, await note(page), await loaded(page)], [2, '1 change isn’t saved. Nothing was updated.', 'navigate']);
    await close();
  });

  test('a write still on its way holds the update until it lands (Feature #408)', async () => {
    const { page, close } = await ready();
    let go;
    const held = new Promise((r) => { go = r; });
    await patches(page, async (route) => { await held; await route.continue(); });
    await page.evaluate((id) => { api('PATCH', `/entities/${id}`, { values: { Name: 'direct' } }).catch(() => {}); }, rows[2]);
    await page.locator(BTN).click();
    await reads(page, 'Saving');
    await page.waitForTimeout(700);
    assert.equal(await loaded(page), 'navigate');
    go();
    await reads(page, 'Updated');
    assert.equal(await named(page, rows[2]), 'direct');
    await close();
  });

  test('an upload that failed and can be tried again stops the update (Feature #408)', async () => {
    const { page, close } = await ready();
    await page.evaluate(() => { uploadState('test').jobs.push({ state: 'failed', failure: { retry: true }, file: { name: 'plan.pdf' } }); });
    await page.locator(BTN).click();
    await page.waitForFunction((q) => document.querySelector(q)?.textContent === 'Retry', BTN, { timeout: 5000 });
    assert.deepEqual([await note(page), await loaded(page)], ['1 change isn’t saved. Nothing was updated.', 'navigate']);
    await close();
  });

  test('an open picker holds the reload like an open form does (Feature #408)', async () => {
    const { page, close } = await ready();
    await page.evaluate((q) => { document.querySelector(q).click(); document.body.append(Object.assign(document.createElement('div'), { className: 'date-pop', id: 'open-pop' })); }, BTN);
    await page.waitForTimeout(1200);
    assert.deepEqual([await loaded(page), await label(page)], ['navigate', 'Updating']);
    await page.evaluate(() => document.querySelector('#open-pop').remove());
    await reads(page, 'Updated');
    await close();
  });

  test('a page whose update code did not load tries again 15 minutes later (Feature #408)', async () => {
    const { page, close } = await open({ start: false, clock: true });
    await page.route('**/vendor/update/rules.js*', (route) => route.abort());
    await page.clock.fastForward(15 * 60_000 + 1000);
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => !!state.updates), false);
    await page.unroute('**/vendor/update/rules.js*');
    await page.clock.fastForward(15 * 60_000 + 1000);
    await page.waitForFunction(() => !!state.updates, null, { timeout: 5000 });
    await close();
  });

  test('the row that names a release this server cannot install opens its notes (Feature #408)', async () => {
    const { page, version, close } = await open({ health: { latestRelease: NEXT, releaseBehind: true } });
    await page.evaluate(() => { window.went = []; window.open = (url) => { window.went.push(url); return null; }; });
    for (const row of ['Check for updates', 'What’s new']) {
      await page.locator('.nav-identity-more').click();
      await page.locator('.wv-menu-row', { hasText: row }).click();
    }
    const notes = 'https://github.com/grunion-ai/weave/releases/tag/';
    assert.deepEqual([await page.evaluate(() => window.went), await label(page)], [[`${notes}v${NEXT}`, `${notes}${version}`], null]);
    await close();
  });

  test('a failed update keeps a long name, Retry and the menu on one line (Feature #408)', async () => {
    const { page, says, close } = await open({ account: chris, health: { latestRelease: NEXT, releaseBehind: true, installs: true } });
    await reads(page, 'Update');
    await page.route('**/api/update', (route) => { says.updateFailed = { version: NEXT, reason: 'the worker exited' }; return route.fulfill({ status: 202, json: { ok: true } }); });
    await page.locator(BTN).click();
    await reads(page, 'Retry');
    const mid = async (sel) => { const b = await box(page, sel); return Math.round(b.y + b.height / 2); };
    const [name, btn, mark] = [await mid('#sidebar .nav-account-text'), await mid(BTN), await mid('.nav-identity-more')];
    assert.ok(Math.abs(name - btn) <= 2 && Math.abs(btn - mark) <= 2, `name and role ${name}, button ${btn}, menu ${mark}`);
    await close();
  });
}
