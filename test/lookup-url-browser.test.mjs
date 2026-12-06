import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let orders, po, bare;
const s = await launch('lookup url', (weave) => {
  weave.createSpace({ name: 'Ops' });
  weave.createTable({ space: 'Ops', name: 'Vendor' });
  orders = weave.createTable({ space: 'Ops', name: 'Order' });
  weave.addField('Vendor', { name: 'Website', type: 'url' });
  weave.addRelation('Order', { name: 'Vendor', targetDb: 'Vendor', cardinality: 'many-to-one' });
  weave.addRelation('Order', { name: 'Suppliers', targetDb: 'Vendor', cardinality: 'many-to-many', inverseName: 'Buyers' });
  weave.addField('Order', { name: 'Vendor site', type: 'lookup', config: { relationField: 'Vendor', targetField: 'Website' } });
  weave.addField('Order', { name: 'Supplier sites', type: 'lookup', config: { relationField: 'Suppliers', targetField: 'Website' } });
  weave.createEntity('Vendor', { Name: 'Fibery', Website: 'https://fibery.io/docs' });
  weave.createEntity('Vendor', { Name: 'Acme', Website: 'https://acme.test' });
  weave.createEntity('Vendor', { Name: 'Scribble', Website: 'not a url' });
  po = weave.createEntity('Order', { Name: 'PO 1', Vendor: 'Fibery', Suppliers: ['Fibery', 'Acme'] });
  bare = weave.createEntity('Order', { Name: 'PO 2', Vendor: 'Scribble' });
  weave.updateTable(orders.id, { hiddenFields: [] });
});

if (s) {
  const { base, browser } = s;
  const cell = (id, field) => `tr[data-eid="${id}"] td[data-field="${field}"]`;
  const links = (page, sel) => page.$$eval(`${sel} a.url-link`, (ns) => ns.map((a) => ({
    href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel'), text: a.textContent,
  })));

  for (const colorScheme of ['light', 'dark']) {
    test(`a lookup of a url field rests as links with no edit pencil, in ${colorScheme}`, async () => {
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, colorScheme });
      await page.goto(`${base}/#/table/${orders.id}`, { waitUntil: 'load' });
      await page.waitForSelector(`${cell(po.id, 'Vendor site')} a.url-link`);
      assert.deepEqual(await links(page, cell(po.id, 'Vendor site')), [
        { href: 'https://fibery.io/docs', target: '_blank', rel: 'noopener', text: 'fibery.io/docs' },
      ]);
      const many = await links(page, cell(po.id, 'Supplier sites'));
      assert.deepEqual(many.map((l) => l.href), ['https://fibery.io/docs', 'https://acme.test/']);
      assert.equal(await page.locator(`${cell(po.id, 'Vendor site')} .url-edit`).count(), 0, 'a lookup is read-only');
      assert.equal(await page.locator(`${cell(bare.id, 'Vendor site')} a`).count(), 0, 'a value that is not a url stays text');
      assert.match(await page.textContent(cell(bare.id, 'Vendor site')), /not a url/);
      const select = await page.$eval(`${cell(po.id, 'Vendor site')} a.url-link`, (a) => getComputedStyle(a).userSelect);
      assert.notEqual(select, 'none', 'the link text can be selected');
      await page.close();
    });
  }

  test('the entity page draws the url lookup as a link', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`${base}/#/entity/${po.id}`, { waitUntil: 'load' });
    const row = page.locator('.fieldrow', { has: page.locator('.fieldrow-label', { hasText: /^Vendor site/ }) });
    await row.locator('a.url-link').first().waitFor();
    assert.equal(await row.locator('a.url-link').getAttribute('href'), 'https://fibery.io/docs');
    await page.close();
  });
}
