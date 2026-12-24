import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, settled } from './lib/browser.mjs';
import { hold } from './lib/hold.mjs';

const SHOTS = process.env.WEAVE_SHOTS;
const BASE = ['Phone', 'Desktop', 'Scheduled'];
let seq = 0;
const s = await launch('shared fields', (weave) => weave.createSpace({ name: 'Ops' }));

if (s) {
  const { base, browser, weave } = s;
  const pair = (reports = BASE) => {
    const n = ++seq;
    const names = { session: `Session ${n}`, report: `Report ${n}`, field: `Launcher ${n}` };
    for (const [t, options] of [[names.session, BASE], [names.report, reports]]) {
      weave.createTable({ space: 'Ops', name: t });
      weave.addField(`Ops/${t}`, { name: names.field, type: 'select', config: { options: options.map((name, i) => ({ name, hue: ['blue', 'green', 'amber', 'purple'][i] })) } });
    }
    return names;
  };
  const get = (t, f) => weave.getField(`Ops/${t}`, f);
  const joined = (reports) => {
    const n = pair(reports);
    weave.shareField(`Ops/${n.report}`, n.field, { to: `Ops/${n.session}.${n.field}` });
    return n;
  };
  const open = async (table, field, { width = 1280, height = 900, theme = 'light', touch = false } = {}) => {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme, hasTouch: touch, isMobile: touch });
    await page.goto(`${base}/#/table/${weave.getTable(`Ops/${table}`).id}`, { waitUntil: 'networkidle' });
    await page.evaluate((t) => document.documentElement.setAttribute('data-bs-theme', t), theme);
    await page.evaluate(([t, f]) => {
      const db = allTables().find((x) => x.id === t);
      editFieldDialog(db, db.fields.find((x) => x.name === f));
    }, [weave.getTable(`Ops/${table}`).id, field]);
    await page.waitForSelector('#tray .share-field');
    return page;
  };
  const shot = async (page, name) => {
    if (!SHOTS) return;
    await page.locator('#tray .share-field').scrollIntoViewIfNeeded();
    await settled(page.locator('#tray'));
    await page.screenshot({ path: `${SHOTS}/${name}.png` });
  };
  const pick = async (page, face, label) => {
    await face.click();
    await page.waitForSelector('.picker-pop');
    await page.locator('.picker-pop .picker-row', { hasText: label }).first().click();
  };
  const toastSays = (page, words) => page.waitForFunction((w) => [...document.querySelectorAll('#wv-toasts .wv-toast-msg')].some((m) => m.textContent.includes(w)), words, { timeout: 10000 });
  const save = (page) => page.click('#tray .tray-actions .btn-primary');

  test('a field nobody shares shows one quiet button, and a text field shows none', async () => {
    const n = pair();
    weave.addField(`Ops/${n.report}`, { name: 'Note', type: 'text' });
    const page = await open(n.report, n.field);
    try {
      assert.deepEqual(await page.locator('#tray .share-field button').allInnerTexts(), ['Share with another table…']);
      assert.equal(await page.locator('#tray .seg-opt', { hasText: 'Every table' }).count(), 0);
      await page.click('.tray-close');
      await page.evaluate((t) => { const db = allTables().find((x) => x.id === t); editFieldDialog(db, db.fields.find((x) => x.name === 'Note')); }, weave.getTable(`Ops/${n.report}`).id);
      await page.waitForSelector('#tray textarea.field-desc');
      assert.equal(await page.locator('#tray .share-field').count(), 0);
    } finally { await page.close(); }
  });

  test('sharing shows the combined list first, then joins; Undo parts them again', async () => {
    const n = pair(['Phone', 'Laptop', 'Pager']);
    weave.createEntity(`Ops/${n.report}`, { name: 'r', [n.field]: 'Laptop' });
    const page = await open(n.report, n.field);
    try {
      await page.click('#tray .share-field button');
      await pick(page, page.locator('#tray .share-field .picker-face').first(), `${n.session} · ${n.field}`);
      await page.waitForSelector('#tray .share-plan .btn-primary');
      const said = await page.locator('#tray .share-plan').innerText();
      assert.match(said, /no match for these options/);
      assert.match(said, /Laptop\s+1 record/);
      assert.equal(get(n.report, n.field).shared, undefined, 'the plan writes nothing');
      await pick(page, page.locator('#tray .share-plan .target-set-row', { hasText: 'Laptop' }).locator('.picker-face'), 'Change to Desktop');
      await page.click('#tray .share-plan .btn-primary');
      await page.waitForSelector('#tray', { state: 'detached' });
      await toastSays(page, 'is shared with');
      assert.deepEqual(get(n.session, n.field).config.options.map((o) => o.name), [...BASE, 'Pager']);
      assert.equal(weave.query(`Ops/${n.report}`).items[0].fields[n.field], 'Desktop');
      await page.locator('#wv-toasts .wv-toast-action').last().click();
      await toastSays(page, 'restored');
      assert.equal(get(n.report, n.field).shared, undefined);
      assert.equal(weave.query(`Ops/${n.report}`).items[0].fields[n.field], 'Laptop');
      assert.equal(get(n.session, n.field).config.options.length, 3);
    } finally { await page.close(); }
  });

  test('a shared field renames everywhere, or gets a label in this table only', async () => {
    const n = joined();
    const page = await open(n.report, n.field);
    try {
      assert.match(await page.locator('#tray .share-field').innerText(), new RegExp(`Shared with Ops/${n.session}`));
      assert.equal(await page.locator('#tray .type-tile').count(), 1, 'the type is fixed');
      await page.fill('#tray input[name="name"]', `Source ${seq}`);
      await save(page);
      await page.waitForSelector('#tray', { state: 'detached' });
      assert.ok(get(n.session, `Source ${seq}`));
    } finally { await page.close(); }
    const again = await open(n.report, `Source ${seq}`);
    try {
      await again.locator('#tray .seg-opt', { hasText: 'Only this table' }).click();
      await again.fill('#tray input[name="name"]', 'Opened from');
      await save(again);
      await again.waitForSelector('#tray', { state: 'detached' });
      assert.equal(get(n.report, 'Opened from').shared.label, true);
      assert.ok(get(n.session, `Source ${seq}`), 'the other table keeps the shared name');
    } finally { await again.close(); }
  });

  test('removing an option in use asks what takes its place before it saves', async () => {
    const n = joined();
    weave.createEntity(`Ops/${n.session}`, { name: 's', [n.field]: 'Desktop' });
    const page = await open(n.report, n.field);
    try {
      await page.locator('#tray .opt-row').nth(1).locator('.opt-del').click();
      await save(page);
      await page.waitForSelector('#tray .share-replace .picker-face');
      assert.match(await page.locator('#tray .share-replace').innerText(), new RegExp(`Desktop is used by 1 record in Ops/${n.session}`));
      assert.equal(get(n.session, n.field).config.options.length, 3, 'nothing saved yet');
      await pick(page, page.locator('#tray .share-replace .picker-face'), 'Scheduled');
      await save(page);
      await page.waitForSelector('#tray', { state: 'detached' });
      assert.equal(weave.query(`Ops/${n.session}`).items[0].fields[n.field], 'Scheduled');
      assert.equal(get(n.session, n.field).config.options.length, 2);
    } finally { await page.close(); }
  });

  test('stop sharing and delete in every table each act once, and both undo', async () => {
    const n = joined();
    const page = await open(n.report, n.field);
    try {
      await page.locator('#tray .share-field button', { hasText: 'Stop sharing here' }).click();
      await page.waitForSelector('#tray', { state: 'detached' });
      assert.equal(get(n.report, n.field).shared, undefined);
      await page.locator('#wv-toasts .wv-toast-action').last().click();
      await toastSays(page, 'restored');
      assert.ok(get(n.report, n.field).shared);
    } finally { await page.close(); }
    const again = await open(n.report, n.field);
    try {
      await again.locator('#tray .share-field button', { hasText: 'Delete in every table' }).click();
      assert.match(await again.locator('#tray .share-field').innerText(), new RegExp(`Ops/${n.report} and Ops/${n.session} lose the column`));
      assert.ok(get(n.session, n.field), 'the first press only asks');
      await hold(again.locator('#tray .share-field .hold-btn'));
      await again.waitForSelector('#tray', { state: 'detached' });
      assert.equal(weave.findField(weave.getTable(`Ops/${n.session}`), n.field), undefined);
      await again.locator('#wv-toasts .wv-toast-action').last().click();
      await again.waitForFunction((f) => allTables().filter((t) => t.fields.some((x) => x.name === f)).length === 2, n.field);
      assert.ok(get(n.report, n.field).shared);
    } finally { await again.close(); }
  });

  test('a new select column can take a shared field, once the workspace has one', async () => {
    const n = joined();
    const job = weave.createTable({ space: 'Ops', name: `Job ${seq}` });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      await page.goto(`${base}/#/table/${job.id}`, { waitUntil: 'networkidle' });
      await page.click('.add-field-head .add-field-btn');
      await page.waitForSelector('#tray .type-tile');
      await page.click('#tray .type-tile[title="select"]');
      const source = page.locator('#tray .dlg-sec', { hasText: 'Shared field' }).locator('.picker-face');
      await pick(page, source, n.field);
      assert.equal(await page.locator('#tray .opt-row').count(), 0, 'the options are not edited here');
      assert.equal(await page.inputValue('#tray input[name="name"]'), n.field);
      await save(page);
      await page.waitForSelector('#tray', { state: 'detached' });
      assert.equal(weave.getField(job.id, n.field).shared.id, get(n.session, n.field).shared.id);
    } finally { await page.close(); }
  });

  for (const theme of ['light', 'dark']) {
    for (const [size, view] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844, touch: true }]]) {
      test(`the sharing controls read and fit (${theme}, ${size})`, async () => {
        const n = pair(['Phone', 'Laptop', 'Pager']);
        weave.createEntity(`Ops/${n.report}`, { name: 'r', [n.field]: 'Laptop' });
        const page = await open(n.report, n.field, { ...view, theme });
        const sound = (on) => on.evaluate((touch) => {
          const tray = document.querySelector('#tray');
          const box = tray.getBoundingClientRect();
          const bad = [];
          for (const x of tray.querySelectorAll('.share-field *, .share-replace *')) {
            const r = x.getBoundingClientRect();
            if (r.width && (r.right > box.right + 1 || r.left < box.left - 1)) bad.push(`${x.className} leaves the tray`);
            if (touch && x.matches('button') && r.height && r.height < 44) bad.push(`${x.textContent} is ${r.height}px high`);
            const css = getComputedStyle(x);
            if (x.matches('.modal-note, button') && css.color === css.backgroundColor) bad.push(`${x.textContent} cannot be read`);
          }
          return bad;
        }, !!view.touch);
        try {
          await shot(page, `share-start-${size}-${theme}`);
          assert.deepEqual(await sound(page), []);
          await page.click('#tray .share-field button');
          await pick(page, page.locator('#tray .share-field .picker-face').first(), `${n.session} · ${n.field}`);
          await page.waitForSelector('#tray .share-plan .btn-primary');
          await shot(page, `share-plan-${size}-${theme}`);
          assert.deepEqual(await sound(page), []);
          await page.click('#tray .share-plan .btn-primary');
          await page.waitForSelector('#tray', { state: 'detached' });
        } finally { await page.close(); }
        const after = await open(n.report, n.field, { ...view, theme });
        try {
          await shot(after, `share-joined-${size}-${theme}`);
          weave.createEntity(`Ops/${n.report}`, { name: 'd', [n.field]: 'Desktop' });
          await after.locator('#tray .opt-row').nth(1).locator('.opt-del').click();
          await save(after);
          await after.waitForSelector('#tray .share-replace .picker-face');
          if (SHOTS) await after.screenshot({ path: `${SHOTS}/share-replace-${size}-${theme}.png` });
          assert.deepEqual(await sound(after), []);
        } finally { await after.close(); }
      });
    }
  }
}
