import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { launch } from './lib/browser.mjs';

let studio, sessions;
const s = await launch('workspace registry', (root) => {
  root.updateWorkspace({ name: 'root' });
  root.createSpace({ name: 'Docs' });
  root.createTable({ space: 'Docs', name: 'Guide' });
  studio = new Weave();
  studio.updateWorkspace({ name: 'studio' });
  studio.createSpace({ name: 'Agent' });
  sessions = studio.createTable({ space: 'Agent', name: 'Sessions' });
  studio.addField(sessions, { name: 'Cost', type: 'number' });
  for (const [n, c] of [['a', 1.5], ['b', 2.5]]) studio.createEntity('Sessions', { name: n, values: { Cost: c } });
  studio.updateTable(sessions.id, { hideRollups: false });
}, { nav: 'open', server: () => ({ workspaces: { studio } }) });

if (s) {
  const { base, browser, weave: root } = s;
  const open = async (url) => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(url, { waitUntil: 'load' });
    return page;
  };
  const studioBase = () => `${base}/w/${studio.state.meta.id}`;

  test('a member sidebar has no Workspace space', async () => {
    const page = await open(`${studioBase()}/#/table/${sessions.id}`);
    await page.waitForSelector('#nav .nav-db');
    const spaces = await page.locator('#nav .nav-space').allInnerTexts();
    assert.deepEqual(spaces.map((x) => x.trim().toUpperCase()), ['AGENT']);
    await page.close();
  });

  test('a workspace grid draws the Σ row and stores its rollup locally', async () => {
    const page = await open(`${studioBase()}/#/table/${sessions.id}`);
    await page.waitForSelector('thead tr.wv-foot');
    const cell = page.locator('thead tr.wv-foot td.foot-cell[data-col="Cost"]');
    await cell.click();
    await page.waitForSelector('.chip-pop .foot-row[data-agg="sum"]');
    await page.click('.chip-pop .foot-row[data-agg="sum"]');
    await page.waitForSelector('thead tr.wv-foot td.foot-cell.has-stats');
    assert.equal(await cell.locator('.foot-val').innerText(), '4');
    const spacesT = studio.getTable('System/Spaces');
    const made = Object.values(spacesT.fields).find((f) => f.type === 'rollup' && f.config.via === sessions.id);
    assert.ok(made, 'the rollup field landed on the local Spaces table');
    assert.equal(Object.values(root.getTable('System/Spaces').fields).some(f => f.type === 'rollup' && f.config.via === sessions.id), false);
    await page.close();
  });

  test('the local Tables grid links its own tables without an owning workspace', async () => {
    const tablesT = studio.getTable('System/Tables');
    const page = await open(`${studioBase()}/#/table/${tablesT.id}`);
    await page.waitForSelector('tbody tr');
    const row = page.locator('tbody tr').filter({ has: page.locator('td[data-field="Name"] .text-dressed', { hasText: /^Sessions$/ }) }).first();
    assert.equal(await row.locator('a.open-link').getAttribute('href'), `#/table/${sessions.id}`);
    assert.doesNotMatch(await page.locator('#main').innerText(), /Guide/);
    await page.close();
  });

  {
    const theme = 'light';
    test(`Users opens the workspace's own accounts (${theme})`, async () => {
      if (!studio.listAccounts().length) studio.createAccount({ name: 'member-person' });
      if (!root.listAccounts().length) root.createAccount({ name: 'root-person' });
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      await page.addInitScript(t => localStorage.setItem('weave-theme', t), theme);
      await page.goto(`${studioBase()}/`, { waitUntil: 'networkidle' });
      const users = studio.getTable('System/Users');
      await page.click(`#sidebar .nav-system a[href="#/table/${users.id}"]`);
      const member = studio.findEntity(users.id, 'member-person');
      const name = page.locator(`#main .wv-grid tr[data-eid="${member.id}"] td[data-field="Name"] .text-dressed`);
      await name.waitFor();
      assert.equal(await name.textContent(), 'member-person');
      const names = await page.locator('#main .wv-grid tbody td[data-field="Name"] .text-dressed').evaluateAll(faces => faces.map(face => face.textContent));
      assert.deepEqual(names, ['member-person']);
      assert.equal(new URL(page.url()).pathname, `/w/${studio.state.meta.id}/`);
      await page.close();
    });
  }
}
