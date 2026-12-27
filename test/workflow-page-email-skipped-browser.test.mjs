import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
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
  return { people, rule, invoice };
});

if (s) {
  const { weave, base, browser, people, rule, invoice } = s;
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

  test('a fault that is not about the email stays on the page, above the people skipped', async () => {
    const auto = weave.createAutomation(invoice.id, { name: 'Intake', trigger: { type: 'webhook-inbound', key: 'id' }, actions: [{ type: 'upsert-row', table: 'Clients/Invoice', key: 'Name', fields: { Name: 'trigger.body.title' } }], email: { to: ['Maya', 'Theo'], on: ['every-run'] } });
    const { secret, endpoint } = weave.revealHookSecret(auto.id);
    const post = async (key, id) => {
      const bytes = Buffer.from(JSON.stringify({ id, title: `Intake ${id}` }));
      const stamp = String(Math.floor(Date.now() / 1000));
      const headers = { 'x-weave-timestamp': stamp, 'x-weave-signature': `sha256=${createHmac('sha256', key).update(`${stamp}.${bytes}`).digest('hex')}` };
      try { await weave.receiveHook(endpoint.split('/').at(-1), { bytes, header: (name) => headers[name.toLowerCase()], size: bytes.length }); } catch {}
      await weave.automationsSettled();
    };
    await post(secret, 'one');
    await send();
    await post('wrong', 'two');
    for (const viewport of [{ width: 1440, height: 1200 }, { width: 390, height: 844 }]) {
      const { page, close } = await visit(auto.id, 'Maya', viewport);
      await page.locator('.wf-cards').waitFor();
      const notes = await said(page.locator('.wf-note'));
      assert.match(notes[0], /refused: .*signature/);
      assert.deepEqual([notes.length, notes[1]], [2, LINE]);
      assert.deepEqual([await page.locator('.wf-note.bad').count(), await page.locator('.wf-note').first().evaluate((n) => n.classList.contains('bad'))], [1, true]);
      await close();
    }
  });

  test('a person skipped by the email about turning it off reads in the same calm words', async () => {
    const { id } = weave.createAutomation(invoice.id, { name: 'Switched', trigger: { type: 'schedule', cron: '0 8 * * 1-5' }, actions: [{ type: 'add-comment', text: 'x' }], email: { to: ['Maya', 'Theo'], on: ['turned-off'] } });
    weave.updateAutomation(id, { enabled: false });
    await send();
    const { page, close } = await visit(id, 'Maya', { width: 1440, height: 1200 });
    await page.locator('.wf-cards').waitFor();
    assert.deepEqual([await said(page.locator('.wf-note')), await page.locator('.wf-note.bad').count()], [[LINE], 0]);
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
