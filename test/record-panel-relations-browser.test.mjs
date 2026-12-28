import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let instance, identity, vendor, row, railway, github;
const s = await launch('record panel relations', (weave) => {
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
  const team = weave.createTable({ space: 'Stack', name: 'Team', icon: 'lucide:user' });
  weave.addRelation(team, { name: 'Members', targetDb: identity.id, cardinality: 'many-to-many', inverseName: 'Teams' });
  weave.addField(team, { name: 'Region', type: 'select', config: { options: ['West', 'East'] } });
  weave.addRelation(instance, { name: 'Team', targetDb: team.id, cardinality: 'many-to-one', inverseName: 'Instances owned' });
  railway = weave.createEntity(vendor, { name: 'Railway', values: { Kind: 'Hosting' } });
  github = weave.createEntity(identity, { name: 'kara-lighthouse (GitHub)', values: { Kind: 'GitHub', Note: 'Owns the fork' } });
  const bare = weave.createEntity(identity, { name: 'A sign-in with a long name that cannot fit in a narrow record panel' });
  const west = weave.createEntity(team, { name: 'Platform', values: { Region: 'West' } });
  weave.link(west.id, 'Members', [github.id]);
  row = weave.createEntity(instance, {
    name: 'Railway lighthouse workspace',
    values: { Vendor: railway.id, 'Sign-in': github.id, Owners: [github.id, bare.id, railway.id], Team: west.id },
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

  for (const colorScheme of ['light', 'dark']) {
    test(`a multi-value relation shows link chips: table icon, name in link blue on a tint, an up-right arrow that opens the row (${colorScheme})`, async () => {
      const page = await panel(1400, colorScheme);
      try {
        const chips = page.locator('#dock .fieldrow[data-field="Owners"] .k-link');
        assert.equal(await chips.count(), 3);
        const first = chips.first();
        assert.equal(await first.locator('.mention').count(), 1);
        assert.equal(await first.locator('.wv-chip-id').count(), 0, 'no hash id');
        const facts = await first.evaluate((c) => {
          const a = c.querySelector('a.k-link-open');
          const name = c.querySelector('.k-label');
          const cs = getComputedStyle(c);
          const before = getComputedStyle(c.querySelector('.mention'), '::before').content;
          return {
            href: a?.getAttribute('href'),
            hasTableIcon: !!c.querySelector('.k-link-table .wv-icon, .k-link-table svg'),
            hasArrow: !!a?.querySelector('.mi-arrow-up-right, svg'),
            color: getComputedStyle(name).color,
            link: getComputedStyle(document.body).getPropertyValue('--tblr-link-color').trim() || getComputedStyle(document.querySelector('a[href]')).color,
            bg: cs.backgroundColor,
            border: cs.borderTopWidth,
            ring: getComputedStyle(a).boxShadow,
            aBg: getComputedStyle(a).backgroundColor,
            before,
            title: c.querySelector('.mention').getAttribute('title'),
          };
        });
        assert.equal(facts.href, `#/entity/${github.id}`, 'the arrow opens the row');
        assert.ok(facts.hasTableIcon, 'the chip leads with the target table icon');
        assert.ok(facts.hasArrow, 'the chip ends in an up-right arrow');
        assert.notEqual(facts.bg, 'rgba(0, 0, 0, 0)', 'the chip sits on a tint');
        assert.equal(facts.border, '0px', 'no input-style border');
        assert.equal(facts.ring, 'none', 'no inset ring either');
        assert.equal(facts.aBg, 'rgba(0, 0, 0, 0)', 'the tint shows through the link');
        assert.ok(facts.before === 'none' || facts.before === 'normal', `no hash prefix (${facts.before})`);
        assert.equal(facts.title, 'kara-lighthouse (GitHub)', 'hover shows the full name');
        const blue = facts.color.match(/\d+/g).map(Number);
        assert.ok(blue[2] > blue[0] + 40, `the name is link blue (${facts.color})`);
      } finally {
        await page.close();
      }
    });
  }

  test('a long chip name ends in an ellipsis inside a 272 px panel', async () => {
    const page = await panel(390);
    try {
      const chip = page.locator('#dock .fieldrow[data-field="Owners"] .k-link').nth(1);
      const m = await chip.evaluate((c) => {
        const n = c.querySelector('.k-label');
        const cs = getComputedStyle(n);
        const row = c.closest('.fieldrow').getBoundingClientRect();
        const r = c.getBoundingClientRect();
        return { overflow: cs.textOverflow, clipped: n.scrollWidth > n.clientWidth, inside: r.right <= row.right + 1 };
      });
      assert.equal(m.overflow, 'ellipsis');
      assert.ok(m.clipped, 'the long name is cut');
      assert.ok(m.inside, 'the chip stays inside its row');
    } finally {
      await page.close();
    }
  });

  for (const colorScheme of ['light', 'dark']) {
    test(`a single-value relation shows a two-line preview card under the field name (${colorScheme})`, async () => {
      const page = await panel(1400, colorScheme);
      try {
        const rowEl = page.locator('#dock .entity-values .fieldrow[data-field="Sign-in"]');
        const card = rowEl.locator('.wv-rel-preview');
        assert.equal(await card.count(), 1);
        assert.equal((await card.locator('.wv-rel-preview-name').textContent()).trim(), 'kara-lighthouse (GitHub)', 'line one is the full name');
        assert.equal((await card.locator('.wv-rel-preview-meta').textContent()).trim(), 'Identity · GitHub', 'line two is table · identifying field');
        assert.equal(await card.locator('.wv-rel-preview-name .wv-icon, .wv-rel-preview-name svg').count() > 0, true, 'line one leads with the table icon');
        assert.equal(await card.locator('a[href]').first().getAttribute('href'), `#/entity/${github.id}`);
        const geo = await rowEl.evaluate((r) => {
          const l = r.querySelector('.fieldrow-label').getBoundingClientRect();
          const c = r.querySelector('.wv-rel-preview').getBoundingClientRect();
          const cs = getComputedStyle(r.querySelector('.wv-rel-preview'));
          return { under: c.top >= l.bottom - 1, border: cs.borderTopWidth, radius: cs.borderTopLeftRadius };
        });
        assert.ok(geo.under, 'the card sits under the field name');
        assert.equal(geo.border, '1px');
        assert.equal(geo.radius, '12px', 'the card takes the surface step, 12px as a squircle (Feature #385, Feature #392)');
        assert.equal((await rowEl.locator('.wv-rel-preview-meta').evaluate((m) => getComputedStyle(m).color)) !== (await rowEl.locator('.wv-rel-preview-name .k-label').evaluate((m) => getComputedStyle(m).color)), true, 'line two is secondary text');
        const vendorMeta = page.locator('#dock .fieldrow[data-field="Vendor"] .wv-rel-preview-meta');
        assert.equal((await vendorMeta.textContent()).trim(), 'Vendor · Hosting');
        assert.equal((await page.locator('#dock .fieldrow[data-field="Team"] .wv-rel-preview-meta').textContent()).trim(), 'Team · West', 'line two skips a relation the Chip view leads with (Issue #1961)');
        assert.equal(await page.locator('#dock .fieldrow[data-field="Project"] .wv-rel-preview').count(), 0, 'an empty relation keeps its empty look');
        assert.equal(await page.locator('#dock .fieldrow[data-field="Owners"] .wv-rel-preview').count(), 0, 'a multi-value relation keeps chips');
      } finally {
        await page.close();
      }
    });
  }

  test('the preview card fits a 272 px panel and keeps the full name readable', async () => {
    const page = await panel(390);
    try {
      const m = await page.locator('#dock .fieldrow[data-field="Sign-in"]').evaluate((r) => {
        const c = r.querySelector('.wv-rel-preview').getBoundingClientRect();
        const rr = r.getBoundingClientRect();
        const n = r.querySelector('.wv-rel-preview-name .k-label');
        return { inside: c.right <= rr.right + 1 && c.left >= rr.left - 1, full: n.scrollWidth <= n.clientWidth + 1, scroll: document.documentElement.scrollWidth <= innerWidth };
      });
      assert.ok(m.inside, 'the card stays inside its row');
      assert.ok(m.full, 'the name is not cut');
      assert.ok(m.scroll, 'no sideways scroll');
    } finally {
      await page.close();
    }
  });
}
