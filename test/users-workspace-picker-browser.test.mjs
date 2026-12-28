import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
import { launch } from './lib/browser.mjs';

const MEMBERS = 201;

const s = await launch('the New user dialog lists every workspace in the registry', (weave) => {
  weave.updateWorkspace({ name: 'loft' });
  weave.markOnboarded();
  for (let i = 1; i <= MEMBERS; i += 1) {
    const name = `ws-${String(i).padStart(3, '0')}`;
    const m = new Weave();
    m.joinRegistry(weave);
    m.updateWorkspace({ name });
  }
  return { usersId: weave.listTables().find((t) => t.system === 'users').id };
});

if (s) {
  const { base, browser, usersId, weave } = s;

  test(`the Workspace picker offers all ${MEMBERS + 1} registry rows, past the default page`, async () => {
    const wsTable = weave.listTables().find((t) => t.system === 'workspaces');
    const registry = weave.listEntities(wsTable.id).map((e) => weave.entityName(e));
    assert.equal(registry.length, MEMBERS + 1, 'the hub registered every member');
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(`${base}/#/table/${usersId}`, { waitUntil: 'networkidle' });
    await page.locator('.wv-grid').waitFor();
    await page.keyboard.press('Shift+Enter');
    await page.locator('#modal h2', { hasText: 'New user' }).waitFor();
    await page.click('#modal .wv-user-workspace .picker-face');
    await page.locator('.picker-pop .picker-row').first().waitFor();
    const offered = await page.locator('.picker-pop .picker-row').allInnerTexts();
    const names = new Set(offered.map((t) => t.trim()));
    assert.equal(names.size, MEMBERS + 1);
    assert.ok(names.has(`ws-${MEMBERS}`), 'the last workspace is offered');
    await page.close();
  });
}
