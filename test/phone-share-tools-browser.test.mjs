import test from 'node:test';
import assert from 'node:assert/strict';
import { engineOf, launch, phoneProfile, settled, PHONE } from './lib/browser.mjs';

const IPHONE = phoneProfile()?.page ?? null;

const s = await launch('phone share from tools sheet', (weave) => {
  weave.createSpace({ name: 'Work' });
  const table = weave.createTable({ space: 'Work', name: 'Requests' });
  weave.createEntity(table.id, { name: 'First request' });
  return { list: `#/table/${table.id}` };
});

if (s) {
  const { base, browser, list } = s;
  const engines = [
    [`webkit ${PHONE}`, await engineOf('webkit'), IPHONE],
    ['chromium 390x844 touch', browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
  ];

  const openShare = async (page) => {
    await page.route('**/api/shares**', (route) => route.fulfill({ contentType: 'application/json', body: '[]' }));
    await page.goto(`${base}/${list}`, { waitUntil: 'networkidle' });
    await page.tap('#main .table-tools-btn');
    await settled(page.locator('#main .crumb-actions'));
    await page.tap('#main .crumb-actions .table-share-btn');
    await page.waitForSelector('#share-pane:not([hidden]) .share-add');
  };

  for (const [engine, b, profile] of engines) {
    test(`on a phone one tap on Add link in the Share panel opened from the tools sheet opens the form (${engine}, Issue #2090)`, { skip: !b && 'engine not installed' }, async () => {
      const page = await b.newPage(profile);
      try {
        await openShare(page);
        assert.equal(await page.locator('#main .head-bar.tools-open').count(), 0, 'the tools sheet closes when Share opens its panel');
        await page.tap('#share-pane .share-add');
        await page.getByLabel('Expiration', { exact: true }).waitFor({ timeout: 2000 });
      } finally { await page.close(); }
    });

    test(`on a phone one tap on Close shuts the Share panel opened from the tools sheet (${engine}, Issue #2090)`, { skip: !b && 'engine not installed' }, async () => {
      const page = await b.newPage(profile);
      try {
        await openShare(page);
        await page.tap('#share-pane [aria-label="Close share panel"]');
        await page.waitForSelector('#share-pane', { state: 'hidden', timeout: 2000 });
      } finally { await page.close(); }
    });
  }
}
