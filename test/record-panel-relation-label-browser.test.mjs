import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let instance, identity, vendor, row, railway, github;
const s = await launch('record panel relation label', (weave) => {
  weave.createSpace({ name: 'Stack' });
  vendor = weave.createTable({ space: 'Stack', name: 'Vendor', icon: 'lucide:landmark' });
  identity = weave.createTable({ space: 'Stack', name: 'Identity', icon: 'lucide:user' });
  instance = weave.createTable({ space: 'Stack', name: 'Instance', icon: 'lucide:lock' });
  weave.addField(vendor, { name: 'Kind', type: 'select', config: { options: ['Hosting', 'Email'] } });
  weave.addField(identity, { name: 'Kind', type: 'select', config: { options: ['GitHub', 'Google'] } });
  weave.addField(identity, { name: 'Note', type: 'text' });
  weave.addRelation(instance, { name: 'Vendor', targetDb: vendor.id, cardinality: 'many-to-one', inverseName: 'Instances' });
  weave.addRelation(instance, { name: 'Sign-in', targetDb: identity.id, cardinality: 'many-to-one', inverseName: 'Instances signed in' });
  weave.addRelation(instance, { name: 'Project', targetDb: vendor.id, cardinality: 'many-to-one', inverseName: 'Projects' });
  weave.addRelation(instance, { name: 'Owners', targetDbs: [identity.id, vendor.id], cardinality: 'many-to-many' });
  railway = weave.createEntity(vendor, { name: 'Railway', values: { Kind: 'Hosting' } });
  github = weave.createEntity(identity, { name: 'kyle-undersight (GitHub)', values: { Kind: 'GitHub', Note: 'Owns the fork' } });
  const bare = weave.createEntity(identity, { name: 'A sign-in with a long name that cannot fit in a narrow record panel' });
  row = weave.createEntity(instance, {
    name: 'Railway undersight workspace',
    values: { Vendor: railway.id, 'Sign-in': github.id, Owners: [github.id, bare.id, railway.id] },
  });
});

if (s) {
  const { base, browser } = s;
  async function panel(width, colorScheme = 'light') {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
    await page.addInitScript((t) => localStorage.setItem('weave-theme', t), colorScheme);
    await page.goto(`${base}/#/table/${instance.id}?e=${row.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#dock .entity-values .fieldrow[data-field="Sign-in"]');
    return page;
  }
  const label = (page, name) => page.locator(`#dock .entity-values .fieldrow[data-field="${name}"] .fieldrow-label`);

  test('a relation label in the record panel is the bare field name, with no arrow', async () => {
    const page = await panel(1400);
    try {
      for (const name of ['Vendor', 'Sign-in', 'Project', 'Owners']) {
        assert.equal((await label(page, name).textContent()).trim(), name, `${name} reads as its name`);
        assert.equal(await label(page, name).locator('.field-mark').count(), 0, `${name} wears no route mark`);
      }
      await page.locator('#dock .doc-caret[title="Collapse fields"]').first().click();
      const sum = page.locator('#dock .entity-values-summary .wv-sum[data-field="Vendor"] .wv-sum-label');
      assert.equal((await sum.textContent()).trim(), 'Vendor', 'the folded summary drops the arrow too');
    } finally {
      await page.close();
    }
  });

  test('the grid header keeps its route mark, since a grid cell has no link chip', async () => {
    const page = await panel(1400);
    try {
      const m = page.locator('.wv-grid thead th.col-head[data-col="Vendor"] .col-label .field-mark');
      assert.equal(await m.count(), 1);
      assert.equal(await m.getAttribute('title'), '→ Stack/Vendor');
    } finally {
      await page.close();
    }
  });
}
