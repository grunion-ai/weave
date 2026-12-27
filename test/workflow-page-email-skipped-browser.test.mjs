import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

const ISSUER = 'https://idp.example.com';
const s = await launch('workflow page skipped email', (w) => {
  for (const name of ['Clients', 'Office']) w.createSpace({ name });
  const invoice = w.createTable({ space: 'Clients', name: 'Invoice' });
  w.createEntity(invoice.id, { Name: 'Menu boards' });
  const people = Object.fromEntries([['Maya', 'architect'], ['Theo', 'editor'], ['Priya', 'editor']].map(([name, role]) => {
    const { account } = w.createAccount({ name, role });
    w.redeemIdentityInvite(w.linkIdentity(name, { issuer: ISSUER }).code, { issuer: ISSUER, subject: name });
    w.accountForIdentity({ issuer: ISSUER, subject: name, email: `${name.toLowerCase()}@example.com` });
    return [name, account];
  }));
  w.updateSpace('Clients', { access: 'private' });
  w.setSpaceMember('Clients', 'Priya');
  w.setRequireAuth(true);
  const rule = (name, to) => w.createAutomation(invoice.id, { name, trigger: { type: 'schedule', cron: '0 8 * * 1-5' }, actions: [], email: { to, on: ['every-run'] } });
  return { people, rule };
});

if (s) {
  const { weave, base, browser, people, rule } = s;
  const visit = async (id, who, viewport) => {
    const ctx = await browser.newContext({ viewport });
    await ctx.addCookies([{ name: `wv_session_${weave.state.meta.id}`, value: weave.createSession(people[who].id).token, url: base }]);
    const page = await ctx.newPage();
    await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'networkidle' });
    return { page, close: () => ctx.close() };
  };
  const send = (answer = async () => ({ id: 'x' })) => weave.runMaintenance({ origin: 'https://weave.example.com', mail: answer });
  const said = async (locator) => (await locator.allInnerTexts()).map((x) => x.trim());
  const LINE = 'Theo did not get the last email because they cannot open this table.';

  for (const [size, viewport] of [['desktop', { width: 1440, height: 1200 }], ['phone', { width: 390, height: 844 }]]) {
    test(`the page says who the last email skipped and why, and does not call the run failed (${size})`, async () => {
      const { id } = rule(`Digest ${size}`, ['Maya', 'Theo']);
      weave.runAutomation(id);
      await send();
      const { page, close } = await visit(id, 'Maya', viewport);
      await page.locator('.wf-cards').waitFor();
      assert.deepEqual(await said(page.locator('.wf-note')), [LINE]);
      assert.equal(await page.locator('.wf-note.bad, .wf-card.bad, .wf-run.no').count(), 0);
      assert.match(await page.locator('.wf-say').textContent(), /^On\. Next run /);
      assert.match(await page.locator('.wf-run').textContent(), /Not emailed: Theo$/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the line wraps');
      await page.locator('[data-k="try"]').click();
      await page.locator('.wf-note', { hasText: 'Dry run.' }).waitFor();
      assert.deepEqual(await said(page.locator('.wf-card[data-part="email"] .wf-would')), ['Would send Maya 1 email', 'Theo would get no email because they cannot open this table']);
      await close();
    });
  }

  test('the line goes when the next email reaches everyone, and a mail fault still reads as one', async () => {
    const { id } = rule('Later', ['Maya', 'Theo']);
    weave.runAutomation(id);
    await send();
    weave.setSpaceMember('Clients', 'Theo');
    weave.runAutomation(id);
    await send();
    const { page, close } = await visit(id, 'Maya', { width: 1440, height: 1200 });
    await page.locator('.wf-cards').waitFor();
    assert.equal(await page.locator('.wf-note').count(), 0);
    weave.runAutomation(id);
    await send(async () => { throw Object.assign(new Error('no'), { status: 401 }); });
    await page.reload({ waitUntil: 'networkidle' });
    assert.deepEqual(await said(page.locator('.wf-note.bad')), ['Email: the mail provider answered 401']);
    weave.removeSpaceMember('Clients', 'Theo');
    await close();
  });

  test('a person who cannot open the table cannot open the workflow or its line', async () => {
    const { id } = rule('Hidden digest', ['Maya', 'Theo']);
    weave.runAutomation(id);
    await send();
    const { page, close } = await visit(id, 'Theo', { width: 1440, height: 1200 });
    const text = await page.locator('body').innerText();
    assert.ok(!/Hidden digest|did not get|Invoice/.test(text), text);
    assert.equal(await page.locator('.wf-cards').count(), 0);
    await close();
  });
}
