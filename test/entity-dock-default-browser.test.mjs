import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, atRest } from './lib/browser.mjs';

let deals, contacts, acme, bluefin, jane;
const s = await launch('entity dock default', (weave) => {
  weave.createSpace({ name: 'Sales' });
  deals = weave.createTable({ space: 'Sales', name: 'Deals' });
  contacts = weave.createTable({ space: 'Sales', name: 'Contacts' });
  weave.addRelation(deals, { name: 'Contact', targetDb: contacts.id, cardinality: 'many-to-one', inverseName: 'Deals' });
  jane = weave.createEntity(contacts, { name: 'Jane Rivera' });
  acme = weave.createEntity(deals, { name: 'Acme Working Capital', Contact: jane.id });
  bluefin = weave.createEntity(deals, { name: 'Bluefin Renewal' });
});

if (s) {
  const { base, browser } = s;
  const docked = async (page, name) => {
    await page.waitForFunction((n) => document.querySelector('#dock:not([hidden]) .name-edit')?.value === n, name);
    assert.equal(await page.inputValue('#dock .name-edit'), name, 'the dock holds the entity');
    assert.ok(await page.locator('#main .wv-grid').isVisible(), 'the table stays beside it');
    const glyph = await page.locator('#dock .pose-btn svg path').first().getAttribute('d');
    assert.equal(glyph, 'M16 4h4v4', 'the outward arrows (expand) are on the dock');
  };

  {
    const colorScheme = 'light';
    test(`a relation chip docks its entity beside the table under the reader, in ${colorScheme}`, async () => {
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, colorScheme });
      await page.goto(`${base}/#/table/${deals.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector(`tr[data-eid="${acme.id}"] td[data-ftype="relation"] a[href="#/entity/${jane.id}"]`);
      await page.click(`tr[data-eid="${acme.id}"] td[data-ftype="relation"] a[href="#/entity/${jane.id}"]`);
      await docked(page, 'Jane Rivera');
      assert.equal(await page.$eval('html', (h) => h.dataset.bsTheme), colorScheme);
      assert.equal(await page.evaluate(() => location.hash), `#/table/${deals.id}?e=${jane.id}`,
        'the page stays on Deals; the foreign row rides its hash, not the history (Issue #276)');
      assert.equal(await page.locator(`#main .wv-grid tr[data-eid="${acme.id}"]`).count(), 1, 'the Deals grid is still the page');
      assert.equal(await page.locator('tr.row-docked').count(), 0, 'no Deals row is the docked entity');
      await page.close();
    });
  }

  test('a ⌘K hit docks beside the table the reader is on', async () => {
    const page = await browser.newPage();
    await page.goto(`${base}/#/table/${contacts.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.wv-grid tbody tr.entity-row');
    await page.click('#search-btn');
    await page.fill('#cmdk-input', 'Bluefin');
    await page.waitForSelector('#cmdk-results[data-query="Bluefin"] .result.active');
    await page.keyboard.press('Enter');
    await docked(page, 'Bluefin Renewal');
    assert.equal(await page.evaluate(() => location.hash), `#/table/${contacts.id}?e=${bluefin.id}`);
    await page.close();
  });

  test('a ⌘K hit from a page with no table under it travels to the entity\'s table', async () => {
    const page = await browser.newPage();
    await page.goto(`${base}/#/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#search-btn');
    const before = await page.evaluate(() => history.length);
    await page.click('#search-btn');
    await page.fill('#cmdk-input', 'Bluefin');
    await page.waitForSelector('#cmdk-results[data-query="Bluefin"] .result.active');
    await page.keyboard.press('Enter');
    await docked(page, 'Bluefin Renewal');
    assert.equal(await page.evaluate(() => location.hash), `#/table/${deals.id}?e=${bluefin.id}`);
    assert.equal(await page.evaluate(() => history.length), before + 1, 'the table is a new place: one history entry');
    await page.close();
  });

  test('expand goes to the page; ✕ returns to the table; the next row docks again', async () => {
    const page = await browser.newPage();
    await page.goto(`${base}/#/table/${deals.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(`tr[data-eid="${acme.id}"] td[data-ftype="relation"] a`);
    await page.click(`tr[data-eid="${acme.id}"] td[data-ftype="relation"] a[href="#/entity/${jane.id}"]`);
    await docked(page, 'Jane Rivera');
    await page.click('#dock .pose-btn');
    await page.waitForSelector('#main .name-edit');
    assert.equal(await page.evaluate(() => location.hash), `#/entity/${jane.id}`, 'the expanded pose is the classic page');
    await page.click('#main button[title="Close"]');
    await page.waitForSelector('#main .wv-grid');
    assert.equal(await page.locator('#dock').isVisible(), false);
    await page.click(`tr[data-eid="${jane.id}"] .open-link`);
    await docked(page, 'Jane Rivera');
    await page.close();
  });

  test('a relation chip inside the dock docks the far entity beside the same table', async () => {
    const page = await browser.newPage();
    await page.goto(`${base}/#/table/${deals.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(`tr[data-eid="${acme.id}"] .open-link`);
    await page.click(`tr[data-eid="${acme.id}"] .open-link`);
    await docked(page, 'Acme Working Capital');
    await page.click(`#dock a[href="#/entity/${jane.id}"]`);
    await docked(page, 'Jane Rivera');
    assert.equal(await page.evaluate(() => location.hash), `#/table/${deals.id}?e=${jane.id}`);
    await page.close();
  });

  const newTab = async (page, sel) => {
    await atRest(page.locator(sel).locator('xpath=ancestor::td[1]'));
    const anchor = await page.$(sel);
    const [popup] = await Promise.all([
      page.context().waitForEvent('page').catch(async (err) => {
        const left = await anchor.evaluate((a) => ({ attached: a.isConnected, href: a.getAttribute('href') })).catch((gone) => ({ unreadable: String(gone) }));
        err.message += `\nno tab opened; the clicked anchor reads ${JSON.stringify(left)}`;
        throw err;
      }),
      page.click(sel, { modifiers: ['ControlOrMeta'] }),
    ]);
    await popup.waitForURL((u) => u.hash.startsWith('#/entity/'), { waitUntil: 'commit' });
    return popup;
  };

  test('the new-tab helper hands back the tab only once it is on the entity page', async () => {
    const page = await browser.newPage();
    let free;
    const held = new Promise((r) => { free = r; });
    try {
      await page.goto(`${base}/#/table/${deals.id}`, { waitUntil: 'networkidle' });
      const sel = `tr[data-eid="${acme.id}"] td[data-ftype="relation"] a[href="#/entity/${jane.id}"]`;
      await page.waitForSelector(sel);
      await page.context().route('**/*', async (route) => {
        const opener = (() => { try { return route.request().frame().page() === page; } catch { return false; } })();
        if (route.request().isNavigationRequest() && !opener) await held;
        await route.fallback();
      });
      const seen = page.context().waitForEvent('page');
      const opening = newTab(page, sel);
      await seen;
      const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const early = await Promise.race([opening.then(() => true), frames().then(frames).then(() => false)]);
      assert.equal(early, false, 'the helper returned the tab before its navigation committed, so its URL still read about:blank');
      free();
      const popup = await opening;
      assert.ok(popup.url().endsWith(`#/entity/${jane.id}`), 'a new tab on the entity page');
      await popup.close();
    } finally { free(); await page.close(); }
  });

  test('a modifier click on an entity link still belongs to the browser', async () => {
    const page = await browser.newPage();
    await page.goto(`${base}/#/table/${deals.id}`, { waitUntil: 'networkidle' });
    const sel = `tr[data-eid="${acme.id}"] td[data-ftype="relation"] a[href="#/entity/${jane.id}"]`;
    await page.waitForSelector(sel);
    const popup = await newTab(page, sel);
    assert.ok(popup.url().endsWith(`#/entity/${jane.id}`), 'a new tab on the entity page');
    assert.equal(await page.locator('#dock').isVisible(), false, 'nothing docked here');
    await popup.close();
    await page.close();
  });
}
