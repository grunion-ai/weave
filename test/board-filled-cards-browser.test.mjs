import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, engineOf, eventually, phonePage, settled } from './lib/browser.mjs';
import { pointer, centre } from './lib/reorder-surfaces.mjs';

const EMPTY = Array.from({ length: 12 }, (_, i) => `Spare ${i + 1}`);
let tasks, jobs, visits, ids, calls;
const s = await launch('board cards with the filled fields', (weave) => {
  weave.createSpace({ name: 'Yard' });
  jobs = weave.createTable({ space: 'Yard', name: 'Job' });
  tasks = weave.createTable({ space: 'Yard', name: 'Task' });
  const select = (name, ...options) => weave.addField(tasks.id, { name, type: 'select', config: { options: options.map((o) => ({ name: o })) } });
  select('State', 'Open', 'Review');
  weave.addField(tasks.id, { name: 'Due', type: 'date' });
  select('Workstream', 'Boats', 'Office');
  for (const name of EMPTY) weave.addField(tasks.id, { name, type: 'text' });
  weave.addField(tasks.id, { name: 'Tags', type: 'multiselect', config: { options: [{ name: 'agent' }] } });
  select('Assignee', 'Sam');
  weave.addRelation(tasks.id, { name: 'Job', targetDb: jobs.id, cardinality: 'many-to-one' });
  weave.addRelation(tasks.id, { name: 'Contact', targetDb: jobs.id, cardinality: 'many-to-one', inverseName: 'Contact of' });
  weave.addField(tasks.id, { name: 'Cost', type: 'number' });
  weave.addField(tasks.id, { name: 'Spec', type: 'document' });
  const petrel = weave.createEntity(jobs.id, { name: 'Petrel' });
  const mk = (name, values, job = true) => {
    const { id } = weave.createEntity(tasks.id, { name, values });
    if (job) weave.link(id, 'Job', petrel.id);
    return id;
  };
  ids = {
    full: mk('Pick a mill', { State: 'Open', Due: '2027-01-12', Workstream: 'Boats', Tags: ['agent'], Assignee: 'Sam', Cost: 40 }),
    part: mk('Rot list', { State: 'Open', Workstream: 'Boats', Tags: ['agent'] }),
    bare: mk('Slip map', { State: 'Review' }, false),
  };
  weave.tableView(`${tasks.id}/Board`, { layout: 'board', groups: 'side', group: ['State'], hide: ['Spec'] });
  weave.tableView(`${tasks.id}/Lanes`, { layout: 'board', groups: 'side', group: ['State', 'Workstream'] });
  weave.tableView(`${tasks.id}/Tight`, { layout: 'board', groups: 'side', group: ['State'], density: 'compact' });
  weave.tableView(`${tasks.id}/Gallery`, { layout: 'board', groups: 'stacked', group: ['State'] });
  weave.tableView(`${tasks.id}/Picked`, { layout: 'board', groups: 'side', group: ['State'], hide: ['Cost'] });
  weave.tableView(`${tasks.id}/Unlinked`, { layout: 'board', groups: 'side', group: ['State'], hide: ['Contact'] });
  const permits = weave.createTable({ space: 'Yard', name: 'Permit' });
  weave.addRelation(permits.id, { name: 'Task', targetDb: tasks.id, cardinality: 'many-to-one', inverseName: 'Permits' });
  visits = weave.createTable({ space: 'Yard', name: 'Visit' });
  const add = (name, type, config) => weave.addField(visits.id, { name, type, ...(config ? { config } : {}) });
  add('Stage', 'select', { options: [{ name: 'Open' }] });
  add('Ready', 'checkbox');
  add('Live', 'toggle', { on: 'Shown', off: 'Held' });
  add('Done', 'checkbox');
  add('Day', 'date');
  add('Month', 'date', { grain: ['year', 'month'] });
  add('Starts', 'date', { time: true });
  add('Crew', 'multiselect', { options: [{ name: 'Ana' }, { name: 'Bo' }] });
  add('Responsibility', 'text');
  const visit = (name, values) => weave.createEntity(visits.id, { name, values: { Stage: 'Open', Day: '2027-12-22', Month: '2027-12', Starts: '2027-12-22T22:30', Crew: ['Ana'], ...values } }).id;
  calls = {
    plain: visit('Plain', { Live: false, Responsibility: 'Yard' }),
    ticked: visit('Ticked', { Ready: true, Live: true }),
    done: visit('Done one', { Done: true }),
  };
  const by = (name, group, more = {}) => weave.tableView(`${visits.id}/${name}`, { layout: 'board', groups: 'side', group: [group], ...more });
  by('Stages', 'Stage', { completedBy: 'Done', collapsed: [] });
  by('Chips', 'Stage', { density: 'compact' });
  by('Months', 'Day');
  by('Days', { field: 'Day', grain: 'day' });
  by('Whole months', 'Month');
  by('Timed', { field: 'Starts', grain: 'day' });
  by('Crews', 'Crew');
});

if (s) {
  const { base, browser, weave } = s;
  const FIVE = ['Due', 'Workstream', 'Tags', 'Assignee', 'Job'];
  const tile = (id) => `.wv-board .tile[data-eid="${id}"]`;
  const viewId = (name, table) => weave.tableView(table.id).views.find((v) => v.name === name).id;
  const open = async (name, page, table = tasks, first = ids.full) => {
    page ??= await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    await page.goto(`${base}/#/table/${table.id}/view/${viewId(name, table)}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(tile(first));
    await settled(page.locator('.wv-board'));
    return page;
  };
  const drawn = (page, id) => page.$$eval(`${tile(id)} .tile-field`, (fs) => fs.filter((f) => f.querySelector('dd').getBoundingClientRect().height > 0).map((f) => f.dataset.field));
  const phone = async () => phonePage(await engineOf('webkit'), { viewport: { width: 390, height: 844 } });

  for (const [where, make] of [['desktop', async () => undefined], ['phone', phone]]) {
    test(`${where}: a default card shows up to five filled fields, without the group field, an empty field or a link row`, async () => {
      const page = await open('Board', await make());
      try {
        assert.deepEqual(await drawn(page, ids.full), FIVE);
        assert.deepEqual(await drawn(page, ids.part), ['Workstream', 'Tags', 'Job']);
        assert.deepEqual(await drawn(page, ids.bare), []);
        assert.equal(await page.locator('.wv-board .tile-field button:visible', { hasText: '+ link' }).count(), 0);
        const due = await page.locator(`${tile(ids.full)} .tile-field[data-field="Due"] input`).evaluate((n) => ({ text: n.value, over: n.scrollWidth - n.clientWidth, size: getComputedStyle(n).fontSize, label: getComputedStyle(n.closest('.tile-field').querySelector('dt')).fontSize }));
        assert.match(due.text, /2027/);
        assert.ok(due.over <= 0, `the date reads in full: ${due.over}px hidden`);
        assert.equal(due.size, due.label, 'the date reads at the size of its label');
        assert.deepEqual(page.errors, []);
      } finally { await page.close(); }
    });
  }

  test('a hidden document and a relation another table added do not count as a choice of card fields', () => {
    const { fields } = weave.tableView(tasks.id).views.find((v) => v.name === 'Board');
    assert.ok(!fields.includes('Spec') && !fields.includes('Permits'), `the default board hides both: ${fields.join(', ')}`);
  });

  test('a view that hides a field keeps every field it shows, empty ones and the group field included', async () => {
    const page = await open('Picked');
    try {
      assert.deepEqual(await drawn(page, ids.part), ['State', 'Due', 'Workstream', ...EMPTY, 'Tags', 'Assignee', 'Job', 'Contact']);
      assert.ok(await page.locator(`${tile(ids.part)} button:visible`, { hasText: '+ link' }).count() > 0, 'its link rows stay');
    } finally { await page.close(); }
  });

  test('a view that hides only a link somebody took off it keeps every field it shows', async () => {
    const page = await open('Unlinked');
    try {
      assert.deepEqual(await drawn(page, ids.bare), ['State', 'Due', 'Workstream', ...EMPTY, 'Tags', 'Assignee', 'Job', 'Cost']);
    } finally { await page.close(); }
  });

  test('a default board stays a default board after somebody adds another view', async () => {
    const mark = () => weave.describeSchema().flatMap((sp) => sp.tables).find((t) => t.id === tasks.id).fields.find((f) => f.name === 'Permits').newLink;
    assert.equal(mark(), true);
    weave.tableView(`${tasks.id}/Plain table`, { from: 'blank' });
    assert.equal(mark(), undefined, 'the other view shows the link, so the table no longer calls it new');
    const page = await open('Board');
    try {
      assert.deepEqual(await drawn(page, ids.full), FIVE);
      assert.deepEqual(await drawn(page, ids.bare), []);
    } finally { await page.close(); }
  });

  for (const [where, make] of [['desktop', async () => undefined], ['phone', phone]]) {
    test(`${where}: a date with a time reads in full at the default column width, in Comfortable and in Compact`, async () => {
      for (const name of ['Stages', 'Chips']) {
        const page = await open(name, await make(), visits, calls.plain);
        try {
          const at = await page.locator(`${tile(calls.plain)} .tile-field[data-field="Starts"] input`).evaluate((n) => {
            const dd = n.closest('dd').getBoundingClientRect();
            const box = n.getBoundingClientRect();
            return { text: n.value, over: n.scrollWidth - n.clientWidth, out: box.right - dd.right, card: dd.right - n.closest('.tile').getBoundingClientRect().right };
          });
          assert.match(at.text, /2027.*10:30 PM/);
          assert.ok(at.over <= 0 && at.out <= 0.5 && at.card <= 0, `${name}: ${JSON.stringify(at)}`);
        } finally { await page.close(); }
      }
    });
  }

  test('a box or toggle takes a place on the card only while it is ticked', async () => {
    const page = await open('Stages', undefined, visits, calls.plain);
    try {
      assert.deepEqual(await drawn(page, calls.plain), ['Day', 'Month', 'Starts', 'Crew', 'Responsibility']);
      assert.deepEqual(await drawn(page, calls.ticked), ['Ready', 'Live', 'Day', 'Month', 'Starts']);
    } finally { await page.close(); }
  });

  test('the group field stays on the card where the heading does not give its value', async () => {
    const cases = [
      ['Months', ['Stage', 'Day', 'Month', 'Starts', 'Crew']],
      ['Days', ['Stage', 'Month', 'Starts', 'Crew', 'Responsibility']],
      ['Whole months', ['Stage', 'Day', 'Starts', 'Crew', 'Responsibility']],
      ['Timed', ['Stage', 'Day', 'Month', 'Starts', 'Crew']],
      ['Crews', ['Stage', 'Day', 'Month', 'Starts', 'Crew']],
    ];
    for (const [name, want] of cases) {
      const page = await open(name, undefined, visits, calls.plain);
      try { assert.deepEqual(await drawn(page, calls.plain), want, name); } finally { await page.close(); }
    }
    const page = await open('Stages', undefined, visits, calls.done);
    try {
      assert.deepEqual(await drawn(page, calls.done), ['Stage', 'Done', 'Day', 'Month', 'Starts'], 'Completed names no stage');
    } finally { await page.close(); }
  });

  test('lanes leave both group fields off, and Compact takes the first three filled fields', async () => {
    const page = await open('Lanes');
    try {
      assert.deepEqual(await drawn(page, ids.full), ['Due', 'Tags', 'Assignee', 'Job', 'Cost']);
    } finally { await page.close(); }
    const tight = await open('Tight');
    try {
      assert.deepEqual(await drawn(tight, ids.full), FIVE.slice(0, 3));
    } finally { await tight.close(); }
  });

  test('a stacked board follows the same default', async () => {
    const page = await open('Gallery');
    try {
      assert.deepEqual(await drawn(page, ids.full), FIVE);
    } finally { await page.close(); }
  });

  test('a field edits on the card, the calendar opens from it, and a cleared field gives its place to the next', async () => {
    const page = await open('Board');
    try {
      const due = page.locator(`${tile(ids.full)} .tile-field[data-field="Due"]`);
      const pick = due.locator('.date-pick-btn');
      await page.mouse.move(1, 1);
      assert.equal(await pick.evaluate((n) => getComputedStyle(n).opacity), '0', 'the calendar button rests out of sight');
      await page.locator(tile(ids.full)).hover();
      assert.equal(await eventually(() => pick.evaluate((n) => getComputedStyle(n).opacity), '1'), '1', 'the pointer brings it in');
      await pick.click();
      await page.waitForSelector('.date-pop');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.date-pop', { state: 'detached' });
      await due.locator('input').fill('2027-01-20');
      await page.keyboard.press('Enter');
      assert.equal(await eventually(() => weave.readEntity(ids.full).fields.Due, 'Jan 20, 2027'), 'Jan 20, 2027');
      await due.locator('input').fill('');
      await page.keyboard.press('Enter');
      const next = ['Workstream', 'Tags', 'Assignee', 'Job', 'Cost'];
      assert.deepEqual(await eventually(() => drawn(page, ids.full), next), next);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
      weave.updateEntity(ids.full, { Due: '2027-01-12' });
    }
  });

  test('a dragged card changes its group field, which stays off the card', async () => {
    const page = await open('Board');
    try {
      const hand = pointer(page);
      await hand.press(await centre(page.locator(`${tile(ids.part)} .tile-head`)));
      await hand.to(await centre(page.locator(tile(ids.bare))), 8);
      await hand.release();
      assert.equal(await eventually(() => weave.readEntity(ids.part).fields.State, 'Review'), 'Review');
      await page.waitForSelector(`.board-group[data-key="Review"] .tile[data-eid="${ids.part}"]`);
      const kept = ['Workstream', 'Tags', 'Job'];
      assert.deepEqual(await eventually(() => drawn(page, ids.part), kept), kept);
    } finally { await page.close(); }
  });
}
