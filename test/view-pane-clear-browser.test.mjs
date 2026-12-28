import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually } from './lib/browser.mjs';
import { seedTasks, resetTasks } from './lib/view-pane-tasks.mjs';
import { paneOnLoad, tableDrawn } from './lib/view-pane.mjs';

const s = await launch('the View panel clears one section at a time', (w) => seedTasks(w));

if (s) {
  const { base, browser, weave, tasks } = s;
  const SECTIONS = ['filters', 'sort', 'group', 'fields', 'display'];
  const stored = (name) => {
    const { name: _n, id: _i, ...rest } = weave.tableView(tasks.id).views.find((v) => v.name === name);
    return rest;
  };
  const open = async (name, section = 'filters', patch = null) => {
    resetTasks(weave, tasks.id);
    if (patch) weave.tableView(`${tasks.id}/${name}`, patch);
    const { id } = weave.tableView(tasks.id).views.find((v) => v.name === name);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await paneOnLoad(page, section);
    await page.goto(`${base}/#/table/${tasks.id}/view/${id}`, { waitUntil: 'networkidle' });
    await tableDrawn(page);
    return page;
  };
  const clear = (section) => `#view-pane [data-vp-key="clear:${section}"]`;
  const undo = (page) => page.locator('.wv-toast button', { hasText: 'Undo' }).last().click();
  const same = async (name, want) => assert.deepEqual(await eventually(() => JSON.stringify(stored(name)), JSON.stringify(want)), JSON.stringify(want));

  for (const name of ['Work', 'Kanban']) {
    for (const section of SECTIONS) {
      test(`${name}: the ${section} header clears that section in one click, and Undo puts it back`, async () => {
        const page = await open(name, 'none', { density: 'compact' });
        try {
          const before = stored(name);
          await page.click(clear(section));
          await page.waitForSelector(clear(section), { state: 'detached' });
          assert.equal(await page.locator(`#view-pane .vp-acc[data-section="${section}"].changed`).count(), 0, 'the header is back to its default');
          for (const other of SECTIONS.filter((k) => k !== section)) assert.equal(await page.locator(clear(other)).count(), 1, `${other} still differs`);
          assert.equal(await page.evaluate(() => document.activeElement?.dataset.section), section, 'focus lands on the section it cleared');
          await undo(page);
          await page.waitForSelector(clear(section));
          await same(name, before);
        } finally { await page.close(); }
      });
    }

    test(`${name}: Reset view offers Undo, which restores every setting`, async () => {
      const page = await open(name);
      try {
        const before = stored(name);
        await page.click('#view-pane .view-reset');
        await page.waitForFunction(() => !document.querySelector('#view-pane .vp-clear'));
        assert.equal(await page.locator('#view-pane .vp-layout .seg-opt.on').textContent(), 'Table');
        await undo(page);
        await page.waitForSelector(clear('filters'));
        await same(name, before);
      } finally { await page.close(); }
    });
  }

  test('Undo after moving to another view restores the cleared view and leaves the screen alone', async () => {
    const page = await open('Work');
    try {
      const work = stored('Work'), triage = stored('Triage');
      await page.click(clear('sort'));
      await page.waitForSelector(clear('sort'), { state: 'detached' });
      await page.click('#view-pane .vp-view-pick');
      await page.locator('#view-pane .view-name', { hasText: /^Triage$/ }).click();
      await page.waitForFunction(() => document.querySelector('#view-pane .vp-view-name')?.textContent === 'Triage');
      await undo(page);
      await same('Work', work);
      assert.deepEqual(stored('Triage'), triage);
      assert.equal(await page.textContent('#view-pane .vp-view-name'), 'Triage');
    } finally { await page.close(); }
  });

  for (const [what, press] of [['the × on Fields', clear('fields')], ['Reset view', '#view-pane .view-reset']]) {
    test(`${what} leaves a link that waits as a New link waiting, and Undo leaves its tag in place`, async () => {
      const page = await open('Work', 'fields');
      const visits = weave.createTable({ space: weave.getTable(tasks.id).spaceId, name: 'Visit' });
      try {
        weave.addRelation(visits, { name: 'Jobs', targetDb: tasks.id, cardinality: 'many-to-many', inverseName: 'Visits' });
        await page.reload({ waitUntil: 'networkidle' });
        await tableDrawn(page);
        const before = stored('Work');
        const tag = page.locator('#view-pane .table-field-row[data-field="Visits"] .new-link');
        assert.equal(await tag.count(), 1);
        await page.click(press);
        await page.waitForSelector(clear('fields'), { state: 'detached' });
        assert.ok(!stored('Work').fields.includes('Visits'), 'the waiting link stays off the table');
        assert.equal(await tag.count(), 1);
        await undo(page);
        await page.waitForSelector(clear('fields'));
        await same('Work', before);
        assert.equal(await tag.count(), 1);
      } finally {
        await page.close();
        weave.deleteTable(visits.id, { hard: true });
      }
    });
  }

  const chip = (page, name) => page.locator('#view-pane .filter-chip', { hasText: name });
  for (const [what, press, first] of [['the × on Filters', clear('filters')], ['the × pressed right after another tick', clear('filters'), 'Done'], ['Reset view', '#view-pane .view-reset']]) {
    test(`${what}: a chip ticked while the clear is saving is the one filter left, and the cleared ones stay gone`, async () => {
      const page = await open('Work', 'filters');
      try {
        await page.route('**/api/tables/*/views/*', async (route) => {
          if (route.request().method() === 'PATCH') await new Promise((go) => setTimeout(go, 400));
          await route.continue();
        });
        if (first) await chip(page, first).click();
        await page.click(press);
        await chip(page, 'Canceled').click();
        const want = JSON.stringify({ State: ['Canceled'] });
        const got = () => JSON.stringify(stored('Work').filters ?? {});
        assert.equal(await eventually(got, want), want);
        await page.waitForLoadState('networkidle');
        await page.waitForFunction(() => !viewPane.strip.busy());
        assert.equal(got(), want);
        assert.deepEqual(await page.locator('#view-pane .filter-chip.on').allTextContents(), ['Canceled']);
      } finally { await page.close(); }
    });
  }

  for (const [what, press] of [['the × on Sort', clear('sort')], ['the × on Filters', clear('filters')], ['Reset view', '#view-pane .view-reset']]) {
    test(`${what}: a refused write shows the error alone, and the panel still shows what the view holds`, async () => {
      const page = await open('Work', 'filters');
      try {
        const before = stored('Work');
        const on = () => page.locator('#view-pane .filter-chip.on').allTextContents();
        const ticks = await on();
        assert.equal(ticks.length, 3);
        await page.route('**/api/tables/*/views/*', (route) => (route.request().method() === 'PATCH'
          ? route.fulfill({ status: 507, contentType: 'application/json', body: JSON.stringify({ error: 'The disk is full' }) }) : route.continue()));
        await page.click(press);
        await page.waitForSelector('.wv-toast.err');
        await page.evaluate(() => new Promise((go) => requestAnimationFrame(() => setTimeout(go, 50))));
        assert.equal(await page.locator('.wv-toast:not(.err)').count(), 0, 'nothing says it was cleared');
        assert.deepEqual(await on(), ticks);
        assert.equal(await page.locator(press).count(), 1);
        assert.deepEqual(stored('Work'), before);
      } finally { await page.close(); }
    });
  }

  test('one level shows no reorder control; two show a grip each, and the arrow keys move a level', async () => {
    const page = await open('Work', 'group');
    try {
      assert.equal(await page.locator('#view-pane .group-level').count(), 1);
      assert.equal(await page.locator('#view-pane .group-level :is(.vp-grip, .vp-level-n)').count(), 0);
      await page.click('#view-pane .vp-acc[data-section="sort"]');
      assert.equal(await page.locator('#view-pane .sort-level .vp-grip').count(), 2);
      await page.focus('#view-pane [data-vp-key="sort:grip:Name"]');
      await page.keyboard.press('ArrowUp');
      await eventually(() => stored('Work').sort.map((x) => x.field).join(), 'Name,Due');
      await page.waitForFunction(() => document.querySelector('#view-pane .sort-level')?.dataset.level === 'Name');
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.vpKey), 'sort:grip:Name', 'the grip keeps focus, so a second press moves it again');
      await page.keyboard.press('ArrowUp');
      assert.equal(stored('Work').sort.map((x) => x.field).join(), 'Name,Due', 'the first level has nowhere higher to go');
    } finally { await page.close(); }
  });

  test('no setting has two controls: Layout once, one clear per changed section, one reset', async () => {
    const page = await open('Kanban', 'display');
    try {
      const got = await page.evaluate(() => ({
        layout: document.querySelectorAll('#view-pane [data-vp-key^="layout:"]').length,
        inPicker: !!document.querySelector('#view-pane .vp-picker .vp-layout'),
        clears: document.querySelectorAll('#view-pane .vp-clear').length,
        changed: document.querySelectorAll('#view-pane .vp-acc.changed').length,
        foot: [...document.querySelectorAll('#view-pane .vp-foot button')].map((b) => b.textContent),
        rows: [...document.querySelectorAll('#vp-body-display .view-layout-label')].map((n) => n.textContent),
        lefts: [...new Set([...document.querySelectorAll('#vp-body-display .view-layout-label')].map((n) => Math.round(n.getBoundingClientRect().left)))].length,
      }));
      assert.deepEqual(got, { layout: 2, inPicker: true, clears: got.changed, changed: got.changed, foot: ['Reset view'], rows: ['Density', 'Cards in', 'Picture'], lefts: 1 });
    } finally { await page.close(); }
  });
}
