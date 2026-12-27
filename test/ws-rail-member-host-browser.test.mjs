import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { launch } from './lib/browser.mjs';
import { hold } from './lib/hold.mjs';

const svg = (fill) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="${fill}"/></svg>`);

let member;
const s = await launch('workspace rail on a member-workspace host', (weave) => {
  weave.markOnboarded();
  weave.state.meta.name = 'loft';
  weave.setWorkspaceLogo({ name: 'loft.svg', mime: 'image/svg+xml', bytes: svg('navy') });
  member = new Weave();
  member.markOnboarded();
  member.state.meta.name = 'scratch';
}, { server: () => ({ workspaces: { scratch: member }, baseDomain: 'localhost' }) });

if (s) {
  const { weave: loft, base, browser } = s;
  const port = new URL(base).port;
  const memberBase = `http://scratch.localhost:${port}`;
  const chip = (page, name) => page.locator(`#ws-list .ws-icon[title^="${name} "]`);

  async function open(theme) {
    const page = await browser.newPage();
    await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
    await page.goto(`${memberBase}/`);
    await page.waitForSelector('#ws-list .ws-icon');
    await page.waitForLoadState('networkidle');
    return page;
  }

  for (const theme of ['light', 'dark']) {
    test(`${theme}: the default workspace's tile on another workspace's host shows its logo and links home (Issue #907)`, async () => {
      const page = await open(theme);
      try {
        assert.equal(await page.evaluate(() => document.documentElement.dataset.bsTheme), theme);
        const img = chip(page, 'loft').locator('img');
        assert.equal(await img.count(), 1, 'the loft tile keeps its logo image, no letter fallback');
        assert.ok(await img.evaluate((n) => n.complete && n.naturalWidth > 0), `the logo loads from ${await img.getAttribute('src')}`);
        assert.equal(await chip(page, 'loft').evaluate((n) => n.classList.contains('ws-letter')), false);
        const href = await chip(page, 'loft').evaluate((n) => new URL(n.href).pathname);
        assert.equal(href, '/api/auth/open/loft', 'the loft tile hops to the loft host, not the host workspace (Issue #1263)');
        assert.equal((await page.locator('#ws-name').textContent()).trim(), 'scratch', 'the wordmark names the host workspace');
        assert.ok(await chip(page, 'scratch').evaluate((n) => n.classList.contains('active')), 'the host workspace tile is the active one');
        assert.equal(await chip(page, 'loft').evaluate((n) => n.classList.contains('active')), false);
      } finally { await page.close(); }
    });
  }

  test('deleting the host workspace from its rail chip hops to the next workspace\'s host, with no Undo (Feature #347)', async () => {
    const page = await open('light');
    try {
      await chip(page, 'loft').click({ button: 'right' });
      await chip(page, 'scratch').click({ button: 'right' });
      await page.waitForSelector('.ws-ctx .wv-menu-row');
      assert.match(await page.locator('.ws-ctx').textContent(), /scratch/, 'the default loft chip opens no menu; the host chip does');
      await page.locator('.ws-ctx .wv-menu-row', { hasText: 'Delete workspace…' }).click();
      await page.fill('#modal input[name="confirm"]', 'scratch');
      const hop = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/auth/open/loft');
      await hold(page.locator('#modal .ws-delete-go'));
      assert.equal(new URL((await hop).url()).search, '', 'the hop to the next host carries nothing back');
      assert.ok(member.state.meta.deletedAt, 'scratch is deleted');
    } finally {
      if (member.state.meta.deletedAt) await fetch(`${base}/api/workspaces/scratch/restore`, { method: 'POST' });
      await page.close();
    }
  });
}
