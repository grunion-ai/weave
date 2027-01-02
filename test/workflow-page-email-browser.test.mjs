import test from 'node:test';
import assert from 'node:assert/strict';
import { eventually, launch } from './lib/browser.mjs';

const ZONE = 'America/Los_Angeles';
const day = (n) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date(Date.now() + n * 86_400_000));

const s = await launch('workflow page email', (w) => {
  w.createSpace({ name: 'Work' });
  const tasks = w.createTable({ space: 'Work', name: 'Tasks' });
  w.addField(tasks.id, { name: 'Due', type: 'date' });
  for (const [Name, n] of [['Late', -3], ['Now', 0], ['Soon', 5]]) w.createEntity(tasks.id, { Name, Due: day(n) });
  const kara = w.createAccount({ name: 'Kara', role: 'architect' }).account;
  const bot = w.createAccount({ name: 'Bot', role: 'editor' }).account;
  w.state.meta.accounts[kara.id].identities = [{ issuer: 'https://idp.example.com', subject: 'kara', verifiedEmail: 'kara@example.com' }];
  const row = (name) => w.createEntity(w.getTable('System/Workflows').id, { Name: name, Tables: [w.query('System/Tables', { where: [['Name', '=', 'Tasks']] }).items[0].id] });
  return { tasks, kara, bot, row };
});

if (s) {
  const { weave, base, browser, kara, bot, row } = s;
  const visit = async (id, who = kara) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1500 }, timezoneId: ZONE });
    await ctx.addCookies([{ name: `wv_session_${weave.state.meta.id}`, value: weave.createSession(who.id).token, url: base }]);
    const page = await ctx.newPage();
    await page.goto(`${base}/#/entity/${id}`);
    await page.locator('.wf-cards').waitFor();
    return { page, close: () => ctx.close() };
  };
  const key = (page, k) => page.locator(`[data-k="${k}"]`);
  const say = (page) => page.locator('.wf-say').textContent();

  test('a reminder is an email on every run with no step: the card names who gets it and shows the email itself (Feature #409)', async () => {
    const { id } = row('Deadline reminder');
    const { page, close } = await visit(id);
    await key(page, 'when:schedule').click();
    assert.equal(await key(page, 'mail:failed').isChecked(), true, 'a new workflow says when it fails, unless told otherwise');
    assert.equal(await page.locator('.wf-people').textContent(), 'Kara');
    await key(page, 'cond:Due:Before today').click();
    await key(page, 'cond:Due:Today').click();
    assert.equal(await say(page), 'Off. Add a step, or an email on every run.');
    await key(page, 'mail:every-run').click();
    assert.equal(await eventually(() => say(page), 'Off. Ready to turn on.'), 'Off. Ready to turn on.');
    const card = page.locator('.wf-mail');
    await card.waitFor();
    assert.equal(await card.locator('b').textContent(), 'Deadline reminder');
    assert.deepEqual(await card.locator('.wf-mail-line > span').allTextContents(), ['#1 Late', '#2 Now']);
    assert.match(await card.textContent(), /2 records matched/);
    await key(page, 'try').click();
    await page.locator('.wf-note').waitFor();
    const lines = await page.locator('.wf-would').allTextContents();
    assert.deepEqual(lines.slice(-2), ['No step to run', 'Would send Kara 1 email']);
    await key(page, 'powerbtn').click();
    assert.equal(await eventually(() => weave.readAutomation(id).enabled, true), true);
    const rule = weave.readAutomation(id);
    assert.deepEqual([rule.actions, rule.email], [[], { to: ['Kara'], on: ['every-run', 'failed'] }]);
    await close();
  });

  test('only people weave can email are offered, and clearing every box takes the email off the rule (Feature #409)', async () => {
    const { id } = row('Quiet one');
    const { page, close } = await visit(id);
    await key(page, 'when:entity-created').click();
    await key(page, 'people').click();
    assert.deepEqual((await page.locator('.picker-pop .picker-row').allTextContents()).map((x) => x.trim()).filter((x) => /Bot/.test(x)), []);
    await page.keyboard.press('Escape');
    const hand = () => page.evaluate(() => document.activeElement.dataset.k ?? document.activeElement.tagName);
    assert.equal(await hand(), 'people', 'Escape goes back to the people on the card (Issue #2143)');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.locator('.picker-pop').waitFor({ state: 'detached' });
    assert.equal(await hand(), 'people', 'Enter goes back to the people on the card (Issue #2143)');
    await key(page, 'mail:failed').click();
    assert.equal(await eventually(() => weave.readAutomation(id).email, null), null);
    assert.equal(await page.locator('.wf-card[data-part="email"] .wf-value').textContent(), 'Off');
    await close();
  });

  test('with no one to email, the page asks for a step, offers no email and says where an address comes from (Issue #2145)', async () => {
    const { id } = row('Nobody to tell');
    const { accounts } = weave.state.meta;
    const held = accounts[kara.id].identities;
    const hint = (page) => page.locator('.wf-hint', { hasText: 'A reminder needs no step. The email below is enough.' });
    accounts[kara.id].identities = held.map(({ verifiedEmail, ...rest }) => rest);
    const { page, close } = await visit(id);
    await key(page, 'when:entity-created').click();
    assert.equal(await eventually(() => say(page), 'Off. Add a step.'), 'Off. Add a step.');
    assert.equal(await hint(page).count(), 0);
    assert.equal(await page.locator('.wf-card[data-part="email"] .wf-hint').textContent(), 'No account here has an email address yet. To add one, open Users under System and invite a person by email. weave keeps the address once they sign in.');
    accounts[kara.id].identities = held;
    await page.reload();
    await hint(page).waitFor();
    assert.equal(await say(page), 'Off. Add a step, or an email on every run.');
    await close();
  });

  test('the hint that an email is enough shows only for a trigger that can run on an email alone (Issue #2145)', async () => {
    const { id } = row('Needs a step');
    const { page, close } = await visit(id);
    const hint = page.locator('.wf-hint', { hasText: 'A reminder needs no step. The email below is enough.' });
    for (const [type, shown, words] of [['schedule', 1, 'Off. Add a step, or an email on every run.'], ['webhook-inbound', 0, 'Off. Add a step.'], ['entity-created', 1, 'Off. Add a step, or an email on every run.'], ['listener-changed', 0, 'Off. Pick the connection to read.']]) {
      if (await key(page, 'when-face').count()) await key(page, 'when-face').click();
      await key(page, `when:${type}`).click();
      assert.equal(await eventually(() => say(page), words), words, type);
      assert.equal(await hint.count(), shown, type);
    }
    await close();
  });

  test('an editor, who cannot read addresses, is not told that no account has one (Issue #2145)', async () => {
    const { id } = row('Seen by an editor');
    const { page, close } = await visit(id, bot);
    assert.equal(await page.locator('.wf-card[data-part="email"] .wf-hint').textContent(), 'This workflow emails no one.');
    await close();
  });
}
