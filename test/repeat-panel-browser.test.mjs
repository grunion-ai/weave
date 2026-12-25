import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, phonePage, settled } from './lib/browser.mjs';
import { STATES } from './lib/repeats.mjs';

const ZONE = 'America/New_York';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date());
const plus = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const s = await launch('repeat panel', (w) => {
  w.createSpace({ name: 'Home' });
  const t = w.createTable({ space: 'Home', name: 'Tasks' });
  w.updateTable('Tasks', { noun: 'task' });
  w.addField('Tasks', { name: 'Due Date', type: 'date' });
  w.addField('Tasks', { name: 'State', type: 'workflow', config: { states: STATES } });
  const bare = w.createTable({ space: 'Home', name: 'Notes' });
  const chores = w.createTable({ space: 'Home', name: 'Chores' });
  w.updateTable('Chores', { noun: 'chore' });
  w.addField('Chores', { name: 'Due Date', type: 'date' });
  w.addField('Chores', { name: 'State', type: 'workflow', config: { states: STATES } });
  w.updateTable('Chores', { repeats: { zone: ZONE } });
  const add = (name, due) => w.createEntity('Chores', { name, values: { 'Due Date': due }, docs: { Description: 'Kitchen first.' } }).id;
  return { w, table: t.id, bare: bare.id, chores: chores.id, plain: w.createEntity('Tasks', { name: 'Plain', values: { 'Due Date': today } }).id, add };
});

const open = async (path, { theme = 'light', phone = false } = {}) => {
  const page = phone ? await phonePage(s.browser, { timezoneId: ZONE }) : await s.browser.newPage({ viewport: { width: 1280, height: 860 }, timezoneId: ZONE });
  page.failures = [];
  page.on('pageerror', (e) => page.failures.push(e.message));
  await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
  await page.goto(`${s.base}/#${path}`, { waitUntil: 'networkidle' });
  return page;
};
const face = (page) => page.locator('.fieldrow-repeat .repeat-face:visible');
const openPanel = async (page, how = (x) => x.click()) => {
  await how(face(page));
  await page.waitForSelector('.repeat-tray .repeat-next .repeat-words');
};
const pick = async (page, name, label) => {
  await page.locator(`.repeat-tray input[name="${name}"] + .picker-face`).click();
  await page.locator('.picker-pop .picker-row', { hasText: label }).first().click();
};
const said = (page) => page.locator('.repeat-next .repeat-words').textContent();
const toastSays = (page, text) => page.locator('.wv-toast', { hasText: text }).last().waitFor();
const repeatOf = (id) => s.w.listRepeats({ record: id })[0] ?? null;

if (s) {
  test('a table with repeats off shows no Repeat line and loads none of its scripts', async () => {
    const page = await s.browser.newPage({ viewport: { width: 1280, height: 860 } });
    const seen = [];
    page.on('request', (r) => { if (/repeat/.test(r.url())) seen.push(r.url()); });
    await page.goto(`${s.base}/#/entity/${s.plain}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.fieldrow[data-field="Due Date"]');
    assert.equal(await page.locator('.fieldrow-repeat').count(), 0);
    assert.deepEqual(seen, []);
    await page.close();
  });

  test('the table menu turns repeats on and off, with the fields already picked', async () => {
    const page = await open(`/table/${s.table}`);
    const menu = async () => {
      await page.locator('#main .dots-btn[title="Table actions"]').click();
      await page.getByRole('menuitem', { name: 'Repeating tasks…', exact: true }).click();
      await page.waitForSelector('.repeat-tray');
    };
    await menu();
    assert.equal(await page.locator('.repeat-tray input[name="date"]').inputValue(), 'Due Date');
    assert.equal(await page.locator('.repeat-tray input[name="state"]').inputValue(), 'State');
    assert.equal(await page.locator('.repeat-tray input[name="at"]').inputValue(), '07:00');
    assert.equal(await page.locator('.repeat-tray input[name="zone"]').inputValue(), ZONE);
    assert.equal(s.w.getTable('Tasks').repeats, undefined, 'nothing is written before Save');
    await page.locator('.repeat-tray input[name="at"]').fill('06:30');
    await page.locator('.repeat-tray button[type=submit]').click();
    await toastSays(page, 'Tasks can repeat');
    assert.equal(s.w.getTable('Tasks').repeats.at, '06:30');
    assert.equal(s.w.getTable('Tasks').repeats.zone, ZONE);
    await menu();
    await page.locator('.repeat-tray input[name="at"]').fill('');
    await page.locator('.repeat-tray .repeat-switch').first().click();
    assert.equal(await page.locator('.repeat-tray input[name="at"]').isVisible(), false);
    await page.locator('.repeat-tray button[type=submit]').click();
    await toastSays(page, 'Repeats are off for Tasks');
    assert.equal(s.w.getTable('Tasks').repeats, undefined);
    assert.deepEqual(page.failures, []);
    await page.close();
  });

  test('a table with no date or no status field has no Repeating row in its menu', async () => {
    const page = await open(`/table/${s.bare}`);
    await page.locator('#main .dots-btn[title="Table actions"]').click();
    await page.getByRole('menuitem', { name: 'Duplicate', exact: true }).waitFor();
    assert.equal(await page.getByRole('menuitem', { name: /^Repeating / }).count(), 0);
    await page.close();
  });

  test('set, change and stop a repeat by mouse', async () => {
    const id = s.add('Water the plants', today);
    const page = await open(`/entity/${id}`);
    assert.equal((await face(page).textContent()).trim(), 'Does not repeat');
    await openPanel(page);
    await page.locator('.repeat-tray .wf-days button[aria-pressed="false"]').first().click();
    assert.equal(await page.locator('.repeat-tray .wf-days button[aria-pressed="true"]').count(), 2);
    await page.locator('.repeat-tray .seg-opt', { hasText: 'Only the latest' }).click();
    assert.equal(await page.locator('.repeat-next li').count(), 5);
    const words = await said(page);
    await page.locator('.repeat-tray button[type=submit]').click();
    await toastSays(page, words);
    await page.waitForFunction((w) => document.querySelector('.repeat-face-words')?.textContent === w, words);
    let r = repeatOf(id);
    assert.equal(r.words, words);
    assert.equal(r.missed, 'latest');
    assert.equal(r.start, today);
    await openPanel(page);
    assert.equal(await said(page), words, 'the panel opens on what is set');
    await pick(page, 'unit', 'month');
    await pick(page, 'on', 'The ');
    await page.locator('.repeat-tray input[aria-label="Every"]').fill('3');
    await page.locator('.repeat-tray input[aria-label="Days early"]').fill('2');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => /^Every 3 months/.test(document.querySelector('.repeat-next .repeat-words')?.textContent));
    await page.locator('.repeat-held .repeat-switch').click();
    s.w.setDoc(id, 'Balcony first.');
    await page.locator('.repeat-tray button[type=submit]').click();
    await toastSays(page, 'Every 3 months');
    r = repeatOf(id);
    assert.match(r.rule, /^FREQ=MONTHLY;INTERVAL=3/);
    assert.equal(r.lead, 2);
    assert.ok(Object.values(s.w.getEntity(r.id).repeat.template.docs).includes('Balcony first.'), 'the notes were taken again');
    await openPanel(page);
    await page.locator('.repeat-stop').click();
    await toastSays(page, 'Stopped');
    await page.waitForFunction(() => document.querySelector('.repeat-face-words')?.textContent === 'Does not repeat');
    assert.equal(repeatOf(id).on, false);
    assert.deepEqual(page.failures, []);
    await page.close();
  });

  test('set a repeat with the keyboard alone, and Escape leaves everything as it was', async () => {
    const id = s.add('Log expenses', plus(-3));
    const page = await open(`/entity/${id}`);
    const byKey = async (x) => { await x.focus(); await page.keyboard.press('Enter'); };
    await openPanel(page, byKey);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.repeat-tray', { state: 'detached' });
    assert.equal(s.w.getEntity(id).series, undefined);
    assert.equal(await face(page).evaluate((n) => n === document.activeElement), true, 'focus goes back to the Repeat line');
    await openPanel(page, byKey);
    await page.locator('.repeat-tray input[name="unit"] + .picker-face').focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.picker-pop .picker-row');
    await page.keyboard.type('day');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.repeat-next .repeat-words')?.textContent === 'Every day');
    assert.match(await page.locator('.repeat-next').textContent(), /2 missed dates are added too/);
    await page.locator('.repeat-tray button[type=submit]').focus();
    await page.keyboard.press('Enter');
    await toastSays(page, 'Every day');
    assert.equal(repeatOf(id).rule, 'FREQ=DAILY');
    assert.equal(repeatOf(id).start, plus(-3));
    await page.close();
  });

  test('after I finish, and once, show only what they need', async () => {
    const id = s.add('Descale the kettle', today);
    const page = await open(`/entity/${id}`);
    await openPanel(page);
    await page.locator('.repeat-tray .seg-opt', { hasText: 'After I finish' }).click();
    assert.equal(await page.locator('.repeat-tray .wf-days, .repeat-tray input[type=date]').count(), 0);
    assert.equal(await said(page), '1 week after I finish');
    await page.locator('.repeat-tray .seg-opt', { hasText: 'Fixed dates' }).click();
    await pick(page, 'unit', 'Once');
    assert.equal(await page.locator('.repeat-tray input[aria-label="Every"]').count(), 0);
    await page.locator('.repeat-tray input[type=date]').fill(plus(20));
    await page.waitForFunction(() => /^Once, on /.test(document.querySelector('.repeat-next .repeat-words')?.textContent));
    assert.equal(await page.locator('.repeat-next li').count(), 1);
    await page.locator('.repeat-tray button[type=submit]').click();
    await toastSays(page, 'Once, on');
    assert.equal(repeatOf(id).rule, 'FREQ=DAILY;COUNT=1');
    assert.equal(repeatOf(id).start, plus(20));
    await page.close();
  });

  test('a rule written elsewhere is shown in words and kept until something else is picked', async () => {
    const id = s.add('Pay the rent', today);
    const r = s.w.setRepeat({ record: id, rule: 'FREQ=MONTHLY;BYDAY=1MO,3MO' });
    const page = await open(`/entity/${id}`);
    await openPanel(page);
    await page.locator('.repeat-tray', { hasText: 'written outside this panel' }).waitFor();
    await page.locator('.repeat-tray input[aria-label="Days early"]').fill('1');
    await page.keyboard.press('Tab');
    await page.locator('.repeat-tray button[type=submit]').click();
    await toastSays(page, 'Every month on the first Monday and the third Monday');
    assert.equal(s.w.listRepeats({ record: id })[0].rule, r.rule);
    assert.equal(s.w.listRepeats({ record: id })[0].lead, 1);
    await page.close();
  });

  test('saving another change leaves the rule and its dates as they were', async () => {
    const id = s.add('Month end', plus(0));
    const r = s.w.setRepeat({ record: id, rule: 'FREQ=MONTHLY', start: plus(3) });
    const page = await open(`/entity/${id}`);
    await openPanel(page);
    await page.locator('.repeat-tray input[aria-label="Days early"]').fill('4');
    await page.locator('.repeat-tray button[type=submit]').click();
    await toastSays(page, 'Every month');
    assert.equal(repeatOf(id).rule, r.rule);
    assert.equal(repeatOf(id).lead, 4);
    await page.close();
  });

  test('moving the first date back says how many dates it adds before anything is saved', async () => {
    const id = s.add('Backdated', plus(5));
    s.w.setRepeat({ record: id, rule: 'FREQ=DAILY', start: plus(5) });
    const page = await open(`/entity/${id}`);
    await openPanel(page);
    await page.locator('.repeat-tray input[type=date]').fill(plus(-4));
    await page.waitForFunction(() => /4 missed dates are added too/.test(document.querySelector('.repeat-next')?.textContent));
    await page.keyboard.press('Escape');
    await page.close();
  });

  test('a repeat that cannot be read says so instead of offering a new one', async () => {
    const id = s.add('Unread', today);
    s.w.setRepeat({ record: id, rule: 'FREQ=DAILY' });
    const page = await open(`/entity/${id}`);
    await page.waitForFunction(() => document.querySelector('.repeat-face-words')?.textContent === 'Every day');
    await page.route('**/api/repeats?**', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"no answer"}' }));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('.repeat-face-words')?.textContent === 'Could not read the repeat');
    await face(page).click();
    await toastSays(page, 'no answer');
    assert.equal(await page.locator('.repeat-tray').count(), 0);
    await page.close();
  });

  test('a refusal keeps the panel open and says why', async () => {
    const id = s.add('Refused', today);
    const page = await open(`/entity/${id}`);
    await openPanel(page);
    await page.locator('.repeat-tray input[type=date]').fill(plus(-900));
    await page.keyboard.press('Tab');
    await page.locator('.repeat-tray button[type=submit]').click();
    await toastSays(page, 'more than 366 days ago');
    assert.equal(await page.locator('.repeat-tray').count(), 1);
    assert.equal(s.w.getEntity(id).series, undefined);
    await page.close();
  });

  for (const theme of ['light', 'dark']) {
    test(`on a phone the panel fills the screen with 44 px controls, readable in ${theme}`, async () => {
      const id = s.add(`Phone ${theme}`, today);
      const page = await open(`/entity/${id}`, { theme, phone: true });
      await openPanel(page, (x) => x.tap());
      await settled(page.locator('#tray'));
      const small = await page.$$eval('.repeat-tray :is(.seg-opt, .wf-days button, .form-control, .picker-face, .tray-actions .btn)', (nodes) => nodes.filter((n) => n.getClientRects().length && n.getBoundingClientRect().height < 43.5).map((n) => `${n.className} ${n.textContent}`));
      assert.deepEqual(small, []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off the side');
      const [ink, paper] = await page.$eval('.repeat-next .repeat-words', (n) => [getComputedStyle(n).color, getComputedStyle(document.querySelector('#tray')).backgroundColor]);
      assert.notEqual(ink, paper);
      if (process.env.WEAVE_SHOTS) await page.screenshot({ path: `${process.env.WEAVE_SHOTS}/repeat-panel-phone-${theme}.png` });
      await page.locator('.repeat-tray button[type=submit]').tap();
      await toastSays(page, 'Repeats:');
      assert.equal(repeatOf(id).on, true);
      assert.deepEqual(page.failures, []);
      await page.close();
    });
  }
}
