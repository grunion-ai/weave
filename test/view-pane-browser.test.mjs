import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, phonePage, phoneBrowser, eventually } from './lib/browser.mjs';
import { seedIssues, combinations, STANDARD_FIELDS, SEVERITY, LAYOUTS, ROLLUP_MODES, GROUPS, FILTERS, SORTS, HIDDEN } from './lib/view-pane-fixture.mjs';
import { openPane, tableDrawn } from './lib/view-pane.mjs';

let issue;
const s = await launch('the View pane over Issue', (weave) => { ({ issue } = seedIssues(weave)); });

const SAMPLE = [];
{
  const all = [...combinations()];
  let i = 0;
  for (const layout of LAYOUTS) for (const [rollups, subtotals] of ROLLUP_MODES) for (const group of GROUPS.slice(1)) {
    const fi = FILTERS[i % FILTERS.length], sort = SORTS[i % SORTS.length], hidden = HIDDEN[i % HIDDEN.length];
    i++;
    SAMPLE.push(all.find((c) => c.layout === layout && c.rollups === rollups && c.subtotals === subtotals && c.group === group && c.filters === fi.filters && c.deleted === fi.deleted && c.sort === sort && c.hidden === hidden));
  }
}
const EVERYTHING = {
  filters: { Severity: ['Low', 'High'] }, deleted: true, layout: 'table', rollups: true, subtotals: 'all', hidden: ['Severity'],
  sort: [{ field: 'Name', dir: 'asc' }, { field: 'Modified At', dir: 'desc' }, { field: 'Created At', dir: 'desc' }],
  group: [{ field: 'Area' }, { field: 'Severity' }, { field: 'Status', dir: 'desc' }, { field: 'Symptom' }, { field: 'Fixed in' }],
};

if (s) {
  const { base, browser, weave } = s;
  const write = (c) => {
    weave.tableView(`${issue.id}/Standard`, { group: null, sort: [] });
    return weave.tableView(`${issue.id}/Standard`, {
      fields: STANDARD_FIELDS.filter((n) => !c.hidden.includes(n)), filters: c.filters, deleted: c.deleted, group: c.group, sort: c.sort,
      layout: c.layout === 'board' ? 'board' : null, rollups: c.rollups, subtotals: c.subtotals, collapsed: null, density: 'compact',
    });
  };
  const open = async (theme = 'light', { height = 5000 } = {}) => {
    const page = await browser.newPage({ viewport: { width: 1440, height }, colorScheme: theme });
    await page.goto(`${base}/#/table/${issue.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#main .wv-grid');
    return page;
  };
  const api = (view) => weave.query(issue.id, { view: view.id, relations: 'chip', ...(view.group?.length ? {} : { includeDeleted: !!view.deleted }) });

  test('desktop toolbar: Search, View with its filter badge, the table menu; View opens a pane beside the table', async () => {
    write({ filters: { Severity: ['High'], Area: ['Grid', 'Nav'] }, deleted: true, sort: [], group: [], layout: 'table', rollups: false, subtotals: 'all', hidden: [] });
    const page = await open('light', { height: 900 });
    try {
      const shown = await page.$$eval('#main .crumb-actions > *', (ns) => ns.filter((n) => n.offsetParent).map((n) => n.className));
      assert.equal(shown.length, 3, `Search, View and Share show beside the crumbs: ${shown}`);
      assert.match(shown[0], /table-search/);
      assert.match(shown[1], /table-view-btn/);
      assert.equal(await page.locator('#main .head-bar .dots-btn[title="Table actions"]').isVisible(), true, 'and the table menu');
      for (const gone of ['table-density-btn', 'eye-btn', 'table-filter-btn', 'table-sort-btn', 'table-group-btn']) assert.ok(!shown.some((c) => c.includes(gone)), gone);
      const badge = await page.textContent('#main .table-view-btn .view-count');
      assert.equal(await page.locator('#main .filter-pill, #main .view-pills').count(), 0, 'no filter pills under the title');
      const wide = await page.$eval('#main', (n) => n.getBoundingClientRect().width);
      await page.click('#main .table-view-btn');
      await page.waitForSelector('#view-pane:not([hidden]) .vp-acc');
      assert.equal(badge, String(await page.locator('#view-pane .vp-acc.changed').count()), 'the badge counts the blue section headers (Issue #1924)');
      assert.equal(await page.getAttribute('#main .table-view-btn', 'aria-expanded'), 'true');
      const narrow = await page.$eval('#main', (n) => n.getBoundingClientRect().width);
      assert.ok(narrow < wide - 250, `the pane takes room beside the table (${wide} → ${narrow})`);
      const [main, pane] = await page.$$eval('#main, #view-pane', (ns) => ns.map((n) => getComputedStyle(n).backgroundColor));
      assert.equal(pane, main, 'the pane wears the panel surface');
      const heads = await page.$$eval('#view-pane .vp-acc', (bs) => bs.map((b) => [b.dataset.section, b.querySelector('.vp-name').textContent, b.getAttribute('aria-expanded')]));
      assert.deepEqual(heads.map((h) => h[1]), ['Filters', 'Sort', 'Group', 'Fields', 'Display']);
      assert.equal(heads.filter((h) => h[2] === 'true').length, 1, 'one section open at a time');
      assert.equal(await page.locator('#view-pane .vp-acc[data-section="filters"].changed').count(), 1, 'Filters turns blue: it differs from the default');
      assert.equal(await page.locator('#view-pane .vp-acc[data-section="group"].changed').count(), 0);
      assert.ok(await page.locator('#view-pane [data-deleted] input[role="switch"]').isChecked(), 'Include deleted is a switch in Filters');
      await page.click('#view-pane .vp-acc[data-section="group"]');
      assert.equal(await page.getAttribute('#view-pane .vp-acc[data-section="filters"]', 'aria-expanded'), 'false');
      assert.equal(await page.locator('#view-pane select').count(), 0, 'no native selects');
      await page.click('#view-pane .vp-close');
      await page.waitForSelector('#view-pane', { state: 'hidden' });
      assert.equal(await eventually(() => page.$eval('#main', (n) => Math.round(n.getBoundingClientRect().width)), Math.round(wide)), Math.round(wide), 'closing gives the table the full width');
    } finally { await page.close(); }
  });

  test('the View button counts every changed section, so sort, group, hidden fields and Board mark it with no filter (Issue #1924)', async () => {
    write({ filters: {}, deleted: false, sort: [{ field: 'Name', dir: 'asc' }], group: [{ field: 'Area' }], layout: 'board', rollups: false, subtotals: 'all', hidden: ['Severity'] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.goto(`${base}/#/table/${issue.id}`, { waitUntil: 'networkidle' });
      await tableDrawn(page);
      const btn = page.locator('#main .table-view-btn');
      assert.equal(await btn.evaluate((n) => n.querySelector('.view-count')?.textContent ?? null), '4', 'Sort, Group, Fields and Display changed');
      assert.match(await btn.getAttribute('aria-label'), /, 4 sections changed$/);
      await page.click('#main .table-view-btn');
      await page.waitForSelector('#view-pane:not([hidden]) .vp-acc');
      assert.equal(await page.locator('#view-pane .vp-acc.changed').count(), 4, 'the count matches the blue section headers');
      await openPane(page, 'filters');
      await page.locator('#view-pane .filter-chip-label:text-is("High")').first().click();
      await page.waitForFunction(() => document.querySelector('#main .table-view-btn .view-count')?.textContent === '5');
      assert.match(await btn.getAttribute('aria-label'), /, 5 sections changed$/);
    } finally { await page.close(); }
  });

  test('the View button count shows in the dark theme and on a phone, and Reset view clears it (Issue #1924)', async () => {
    const changed = () => write({ filters: {}, deleted: false, sort: [{ field: 'Name', dir: 'asc' }], group: [{ field: 'Area' }], layout: 'table', rollups: false, subtotals: 'all', hidden: ['Severity'] });
    changed();
    const shown = (page) => page.locator('#main .table-view-btn .view-count').evaluate((n) => {
      const cs = getComputedStyle(n);
      return { text: n.textContent, visible: n.offsetWidth >= 16 && n.offsetHeight >= 16 && cs.visibility === 'visible', distinct: cs.color !== cs.backgroundColor };
    });
    const dark = await open('dark', { height: 900 });
    try {
      assert.deepEqual(await shown(dark), { text: '4', visible: true, distinct: true }, 'dark theme');
      await dark.click('#main .table-view-btn');
      await dark.click('#view-pane .view-reset');
      await dark.waitForFunction(() => document.querySelector('#main .table-view-btn')?.getAttribute('aria-label') === 'View: Standard' && !document.querySelector('#view-pane .vp-acc.changed'));
      assert.equal(await dark.locator('#main .table-view-btn .view-count').isVisible(), false, 'Reset view leaves no count and no blue section header');
      const label = (want) => dark.waitForFunction((w) => document.querySelector('#main .table-view-btn')?.getAttribute('aria-label') === w, want);
      await openPane(dark, 'display');
      await dark.click('#view-pane [data-vp-key="density:Compact"]');
      await label('View: Standard, 1 section changed');
      assert.equal(await dark.textContent('#main .table-view-btn .view-count'), '1', 'a density pick counts at once');
      await dark.click('#view-pane [data-vp-key="density:Comfortable"]');
      await label('View: Standard');
    } finally { await dark.close(); }
    const pb = await phoneBrowser();
    if (!pb) return;
    changed();
    const page = await phonePage(pb);
    try {
      await page.goto(`${base}/#/table/${issue.id}`, { waitUntil: 'networkidle' });
      await page.click('#main .table-tools-btn');
      await page.waitForSelector('#main .tools-open .table-view-btn');
      assert.deepEqual(await shown(page), { text: '4', visible: true, distinct: true }, 'phone');
    } finally { await page.close(); }
  });

  test('the pane writes the rules: grouping a sorted field moves it out of Sort and the Sort section says so', async () => {
    write({ filters: {}, deleted: false, sort: [{ field: 'Severity', dir: 'desc' }, { field: 'Name', dir: 'asc' }], group: [], layout: 'table', rollups: false, subtotals: 'all', hidden: [] });
    const page = await open('light', { height: 900 });
    try {
      await page.click('#main .table-view-btn');
      await page.click('#view-pane .vp-acc[data-section="group"]');
      await page.click('#view-pane .group-add');
      await page.locator('.picker-pop .picker-row').filter({ has: page.locator('.picker-label', { hasText: /^Severity$/ }) }).first().click();
      await page.waitForSelector('#main tr.group-head');
      await page.waitForSelector('#view-pane .vp-note');
      assert.match(await page.textContent('#view-pane .vp-note'), /Severity now orders the groups, so it left Sort/);
      assert.deepEqual(weave.tableView(`${issue.id}/Standard`).sort, [{ field: 'Name', dir: 'asc' }]);
      await page.click('#view-pane .vp-acc[data-section="fields"]');
      assert.equal(await page.textContent('#view-pane .table-field-row[data-field="Severity"] .vp-tag'), 'Group 1');
      assert.equal(await page.textContent('#view-pane .table-field-row[data-field="Name"] .vp-tag'), 'Sort 1');
    } finally { await page.close(); }
  });

  test('Fields tags a filtered field, so hiding it does not hide that it still filters', async () => {
    write({ filters: { Severity: ['Low', 'High'], Area: ['Grid'] }, deleted: false, sort: [], group: [], layout: 'table', rollups: false, subtotals: 'all', hidden: ['Severity'] });
    const page = await open('light', { height: 900 });
    try {
      await page.click('#main .table-view-btn');
      await page.waitForSelector('#view-pane:not([hidden]) .vp-acc');
      await page.click('#view-pane .vp-acc[data-section="fields"]');
      await page.waitForSelector('#view-pane .table-field-row[data-field="Severity"]');
      assert.equal(await page.locator('#view-pane .table-field-row[data-field="Severity"] input').isChecked(), false, 'Severity is hidden');
      assert.equal(await page.textContent('#view-pane .table-field-row[data-field="Severity"] .vp-tag'), 'Filter', 'the hidden field still filters, and says so');
      assert.equal(await page.textContent('#view-pane .table-field-row[data-field="Area"] .vp-tag'), 'Filter', 'a shown filtered field carries it too');
      assert.equal(await page.locator('#view-pane .table-field-row[data-field="Status"] .vp-tag').count(), 0, 'an unfiltered field carries no tag');
    } finally { await page.close(); }
  });

  {
    const theme = 'light';
    test(`everything at once (${theme}): 5-level group, 3-level sort, filters and deleted rows; every Σ cell is the API's`, async () => {
      const view = write(EVERYTHING);
      const q = api(view);
      const page = await open(theme);
      try {
        await page.waitForSelector('#main tr.group-sum.grand');
        const dom = await page.$$eval('#main tbody tr', (trs) => trs.map((t) => ({
          kind: t.classList.contains('group-head') ? 'head' : t.classList.contains('group-sum') ? 'sum' : t.classList.contains('entity-row') ? 'row' : 'other',
          key: t.dataset.key ?? t.dataset.sum ?? null, deleted: t.classList.contains('row-deleted'),
          strike: t.classList.contains('row-deleted') ? getComputedStyle(t.querySelector('td .wv-cb')).textDecorationLine : null,
          cells: Object.fromEntries([...t.querySelectorAll('td.group-sum-cell')].map((td) => [td.dataset.col, [...td.querySelectorAll('.foot-val')].map((v) => v.textContent)])),
          text: t.textContent,
        })));
        const heads = dom.filter((d) => d.kind === 'head');
        assert.equal(heads.length, q.groups.length, 'one header per group the API returns');
        assert.deepEqual(heads.map((h) => h.key), q.groups.map((g) => g.path.map((p) => p.value).join(' › ')), 'in display order');
        const sums = dom.filter((d) => d.kind === 'sum' && d.key !== 'all');
        assert.equal(sums.length, q.groups.length, 'Every level: one subtotal per group');
        for (const row of [...sums, dom.find((d) => d.key === 'all')]) {
          const g = row.key === 'all' ? q.groupTotal : q.groups.find((x) => x.path.map((p) => p.value).join(' › ') === row.key);
          for (const r of g.rollups) {
            if (!view.fields.includes(r.field) || r.aggregate === 'count') continue;
            assert.ok(row.cells[r.field]?.includes(r.display ?? '—'), `${row.key} ${r.field} ${r.aggregate}: grid ${row.cells[r.field]} vs API ${r.display}`);
          }
          if (row.key !== 'all') assert.doesNotMatch(row.text, /· \d+ issues?/, 'the head above states the count; the subtotal does not repeat it (Issue #1932)');
        }
        assert.equal(dom.find((d) => d.key === 'all').text.includes(`All · ${q.groupTotal.count} issue`), true);
        const deleted = dom.filter((d) => d.kind === 'row' && d.deleted);
        assert.ok(deleted.length > 0 && deleted.every((d) => d.strike === 'line-through'), 'deleted rows show struck through');
        assert.ok(heads.some((h) => h.text.includes('Severity')), 'the hidden grouped field keeps its headers');
        assert.match(await page.textContent('#main thead'), /Name.*1/, 'the sort levels mark their columns');
      } finally { await page.close(); }
    });
  }

  test('picking a view in the pane closes the view list (Issue #1931)', async () => {
    write({ filters: {}, deleted: false, sort: [], group: [], layout: 'table', rollups: false, subtotals: 'all', hidden: [] });
    weave.tableView(`${issue.id}/Picked 1931`, { fields: STANDARD_FIELDS });
    const page = await open('light', { height: 900 });
    try {
      await page.click('#main .table-view-btn');
      await page.click('#view-pane .vp-view-pick');
      await page.waitForSelector('#view-pane .vp-views .view-strip');
      await page.locator('#view-pane .view-strip .view-row').filter({ has: page.locator('.view-name', { hasText: /^Picked 1931$/ }) }).locator('.view-name').click();
      await page.waitForFunction(() => document.querySelector('#view-pane .vp-view-name')?.textContent === 'Picked 1931');
      assert.equal(await page.locator('#view-pane .vp-views').count(), 0, 'the list closed on the pick');
      assert.equal(await page.getAttribute('#view-pane .vp-view-pick', 'aria-expanded'), 'false');
    } finally {
      await page.close();
      weave.tableView(`${issue.id}/Picked 1931`, { delete: true });
    }
  });

  test('collapsing keeps the header and its subtotal; Collapse all gives a summary table; new group fields expand again', async () => {
    write({ ...EVERYTHING, group: [{ field: 'Area' }, { field: 'Severity' }], filters: {}, deleted: false, hidden: [] });
    const page = await open('light');
    try {
      const first = await page.$eval('#main tr.group-head', (t) => t.dataset.key);
      const before = await page.locator('#main tr.entity-row').count();
      await page.click(`#main tr.group-head[data-key="${first}"] .group-fold`);
      await page.waitForFunction((n) => document.querySelectorAll('#main tr.entity-row').length < n, before);
      assert.equal(await page.locator(`#main tr.group-sum[data-sum="${first}"]`).count(), 1, 'the collapsed group keeps its subtotal');
      await eventually(() => weave.tableView(`${issue.id}/Standard`).collapsed ?? [], [first]);
      await page.click('#main .table-view-btn');
      await page.click('#view-pane .vp-acc[data-section="group"]');
      await page.click('#view-pane .vp-collapse-all');
      await page.waitForFunction(() => !document.querySelector('#main tr.entity-row'));
      assert.equal(await page.locator('#main tr.group-head.lv-0').count(), await page.locator('#main tr.group-sum.lv-0').count(), 'a summary table');
      weave.tableView(`${issue.id}/Standard`, { group: ['Status'] });
      assert.equal(weave.tableView(`${issue.id}/Standard`).collapsed, undefined, 'new group fields expand every group');
    } finally { await page.close(); }
  });

  test('Collapse all folds every group a grouped board draws, the empty option groups with it', async () => {
    weave.updateField(issue.id, 'Severity', { config: { options: [...SEVERITY, 'Critical'] } });
    try {
      write({ filters: {}, deleted: false, layout: 'board', rollups: false, subtotals: 'all', hidden: [], sort: [], group: [{ field: 'Severity' }] });
      const page = await browser.newPage({ viewport: { width: 1440, height: 5000 }, colorScheme: 'light' });
      await page.goto(`${base}/#/table/${issue.id}`, { waitUntil: 'networkidle' });
      try {
        const drawn = () => page.$$eval('#main .wv-board .board-group-head:not(.board-completed > .board-group-head) > .list-fold', (ns) => ns.map((n) => `${n.closest('[data-key]')?.dataset.key}:${n.getAttribute('aria-expanded') === 'false' ? 'shut' : 'open'}`));
        await page.waitForSelector('#main .wv-board .board-group-head .list-fold');
        const open0 = await drawn();
        assert.ok(open0.includes('Critical:open'), `the board draws the option with no rows: ${open0}`);
        await page.click('#main .table-view-btn');
        await page.waitForSelector('#view-pane:not([hidden]) .vp-acc');
        if (!await page.locator('#view-pane .vp-collapse-all').count()) {
          await page.locator('#view-pane .vp-acc', { hasText: 'Group' }).first().click();
        }
        await page.waitForSelector('#view-pane .vp-collapse-all');
        await page.click('#view-pane .vp-collapse-all');
        const shut = await eventually(
          async () => (await drawn()).every((d) => d.endsWith(':shut')),
          true,
        );
        assert.equal(shut, true, `every drawn group folds: ${await drawn()}`);
        assert.deepEqual(
          weave.tableView(`${issue.id}/Standard`).collapsed,
          [...SEVERITY, 'Critical'],
          'the view keeps a key for every group the board drew',
        );
      } finally { await page.close(); }
    } finally {
      weave.tableView(`${issue.id}/Standard`, { layout: 'table' });
      weave.updateField(issue.id, 'Severity', { config: { options: SEVERITY } });
    }
  });

  test(`the combination sample draws what the API returns (${SAMPLE.length} setups)`, async () => {
    const page = await open('light');
    try {
      for (const c of SAMPLE) {
        const view = write(c);
        const q = api(view);
        await page.reload({ waitUntil: 'networkidle' });
        await page.waitForSelector('#main .wv-grid', { state: 'attached' });
        const ctx = JSON.stringify({ f: c.filters, d: c.deleted, g: c.group.map((x) => x.field), la: c.layout, ro: c.rollups, su: c.subtotals });
        const got = await page.$$eval('#main tbody', ([tb]) => ({
          heads: tb.querySelectorAll('tr.group-head').length, sums: tb.querySelectorAll('tr.group-sum:not(.grand)').length,
          grand: tb.querySelectorAll('tr.group-sum.grand').length,
        }));
        assert.equal(got.heads, q.groups.length, `table headers ${ctx}`);
        const want = c.rollups ? q.groups.filter((g) => c.subtotals === 'all' || (c.subtotals === 'top' && g.path.length === 1)).length : 0;
        assert.equal(got.sums, want, `table subtotals ${ctx}`);
        assert.equal(got.grand, c.rollups ? 1 : 0, ctx);
      }
    } finally { await page.close(); }
  });

  test('phone keeps its one table menu and gains the Sort and Group levels', async () => {
    write({ ...EVERYTHING, filters: {}, deleted: false, hidden: [] });
    const pb = await phoneBrowser();
    if (!pb) return;
    const page = await phonePage(pb);
    try {
      await page.goto(`${base}/#/table/${issue.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#main .table-tools-btn');
      assert.equal(await page.locator('#view-pane').isVisible(), false, 'no pane on a phone');
      await page.click('#main .table-tools-btn');
      await page.click('#main .crumb-actions .table-sort-btn');
      await page.waitForSelector('.table-sort-popover .sort-level');
      assert.equal(await page.locator('.table-sort-popover .sort-level').count(), 3);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.table-sort-popover', { state: 'detached' });
      if (!await page.locator('#main .crumb-actions .table-group-btn').isVisible()) await page.click('#main .table-tools-btn');
      await page.click('#main .crumb-actions .table-group-btn');
      await page.waitForSelector('.table-group-popover .group-level');
      assert.equal(await page.locator('.table-group-popover .group-level').count(), 5);
      assert.equal(await page.locator('.table-group-popover .vp-limit').textContent(), '5 of 5 group levels in use.');
    } finally { await page.close(); }
  });
}
