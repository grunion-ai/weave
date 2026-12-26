import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually } from './lib/browser.mjs';

let tasks;

const s = await launch('picker', (weave) => {
  weave.createSpace({ name: 'Product' });
  tasks = weave.createTable({ space: 'Product', name: 'Task' });
  weave.tableView('Task/Standard', { showEmptyFields: true });
  weave.addField(tasks, { name: 'Tags', type: 'multiselect', config: { options: ['bug', 'feature', 'chore', 'design'] } });
  weave.addField(tasks, { name: 'Priority', type: 'select', config: { options: ['P0', 'P1', 'P2'] } });
  weave.addField(tasks, {
    name: 'State', type: 'workflow', config: {
      states: [
        { name: 'Open', category: 'not-started', default: true },
        { name: 'In Progress', category: 'in-progress' },
        { name: 'Done', category: 'done' },
      ],
    },
  });
  weave.addField(tasks, {
    name: 'Stage', type: 'workflow', config: {
      states: [
        { name: 'Queued', category: 'not-started', default: true },
        { name: 'Working', category: 'in-progress' },
        { name: 'Review', category: 'in-progress' },
        { name: 'Shipped', category: 'done' },
        { name: 'Dropped', category: 'canceled' },
      ],
    },
  });
  weave.addField(tasks, { name: 'Vendor', type: 'select', config: { options: Array.from({ length: 30 }, (_, i) => `Vendor ${i + 1}`) } });
});
if (s) {
  const { base, browser, weave } = s;
  const freshTask = (values) => weave.createEntity(tasks, { name: 'Picker case', values }).id;

  async function openPicker(id, label, viewport = { width: 1280, height: 720 }) {
    const page = await browser.newPage({ viewport });
    await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.entity-fields .fieldrow');
    await page.evaluate((name) => {
      const row = [...document.querySelectorAll('.entity-fields .fieldrow')]
        .find((r) => r.querySelector('.fieldrow-label')?.textContent.trim() === name);
      (row.querySelector('.ms-box') ?? row.querySelector('.chip-trigger') ?? row.querySelector('.cell-pick')).click();
    }, label);
    await page.waitForSelector('.picker-pop .picker-search');
    return page;
  }

  const NAME = '.picker-label, .k';
  const rows = (page) => page.$$eval(`.picker-row :is(${NAME})`, (ns) => ns.map((n) => n.textContent.trim()));
  const armed = (page) => page.$$eval(`.picker-row.active :is(${NAME})`, (ns) => ns.map((n) => n.textContent.trim()));
  const chips = (page) => page.$$eval('.picker-chip', (ns) => ns.map((n) => n.textContent.replace('×', '').trim()));
  const valueOf = (id, field) => weave.resolveField(weave.getEntity(id), field);

  test('every chip in a picker wears the k base class, in the box and in the rows', async () => {
    const dressed = (page) => page.$$eval('.picker-pop :is(.k-state, .k-select, .k-multi)', (ns) => ns.map((n) => ({
      text: n.textContent.replace('×', '').trim(),
      k: n.classList.contains('k'),
      hue: [...n.classList].find((c) => c.startsWith('hue-')) ?? null,
      pad: getComputedStyle(n).paddingLeft,
      radius: getComputedStyle(n).borderRadius,
    })));
    let page = await openPicker(freshTask({ State: 'Done' }), 'State');
    try {
      const chips = await dressed(page);
      assert.deepEqual(chips.map((c) => c.text), ['Done', 'Open', 'In Progress', 'Done'], 'the staged chip, then every real state as a row (Issue #797 dropped the clear row)');
      assert.ok(chips.every((c) => c.k), 'each one carries the k base');
      assert.ok(chips.every((c) => c.pad === '8px' && c.radius === '6px'), 'so each one has a chip’s padding and corners');
      assert.deepEqual(chips.map((c) => c.hue), ['hue-green', 'hue-slate', 'hue-blue', 'hue-green'], 'and the hue its category wears in the cell');
    } finally { await page.close(); }
    page = await openPicker(freshTask({ Priority: 'P1' }), 'Priority');
    try {
      const chips = await dressed(page);
      assert.deepEqual(chips.map((c) => c.text), ['P1', 'P0', 'P1', 'P2'],
        'a select stages its value and lists every real option as a chip; clearing is the chip’s ✕ and ⌫, never a row (Issue #797)');
      assert.ok(chips.every((c) => c.k && c.pad === '8px'), 'dressed the same way');
    } finally { await page.close(); }
    page = await openPicker(freshTask({ Tags: ['bug'] }), 'Tags');
    try {
      const chips = await dressed(page);
      assert.deepEqual(chips.map((c) => c.text), ['bug', 'feature', 'chore', 'design']);
      assert.ok(chips.every((c) => c.k && c.hue), 'multiselect chips are dressed and hued too');
    } finally { await page.close(); }
  });

  test('a chosen option is a chip in the box and not a row in the list', async () => {
    const page = await openPicker(freshTask({ Tags: ['bug'] }), 'Tags');
    try {
      assert.deepEqual(await chips(page), ['bug']);
      assert.deepEqual(await rows(page), ['feature', 'chore', 'design'], 'bug is not listed under its own chip');
      assert.equal(await page.locator('.picker-row .chip-pop-check').count(), 0, 'and no row wears a ✓');
    } finally { await page.close(); }
  });

  test('↓ then Enter adds a tag, and never takes the arrowed row back out', async () => {
    const page = await openPicker(freshTask({ Tags: ['bug'] }), 'Tags');
    try {
      await page.keyboard.press('ArrowDown');
      assert.deepEqual(await armed(page), ['feature'], '↓ arms the first row you can add');
      await page.keyboard.press('Enter');
      assert.deepEqual(await chips(page), ['bug', 'feature'], 'Enter adds it');
      assert.deepEqual(await rows(page), ['chore', 'design'], 'and it leaves the list on the way into the box');
      assert.equal(await page.locator('.picker-row.active').count(), 0, 'a pick disarms the list');
    } finally { await page.close(); }
  });

  test('the Enter after a pick saves the set to the record', async () => {
    const id = freshTask({ Tags: ['bug'] });
    const page = await openPicker(id, 'Tags');
    try {
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.picker-pop', { state: 'detached' });
      assert.deepEqual(await eventually(() => valueOf(id, 'Tags'), ['bug', 'feature']), ['bug', 'feature'], 'the record carries what the box held');
    } finally { await page.close(); }
  });

  test('the rows are numbered and ⌥2 takes the second one', async () => {
    const page = await openPicker(freshTask({ Tags: [] }), 'Tags');
    try {
      assert.deepEqual(await page.$$eval('.picker-num', (ns) => ns.map((n) => n.textContent)), ['1', '2', '3', '4'],
        'every row carries the number that picks it');
      await page.keyboard.press('Alt+Digit2');
      assert.deepEqual(await chips(page), ['feature'], '⌥2 picks the second row without arrowing');
      assert.deepEqual(await page.$$eval('.picker-num', (ns) => ns.map((n) => n.textContent)), ['1', '2', '3'],
        'and the numbers renumber what is left');
    } finally { await page.close(); }
  });

  test('a bare digit still types into the search box', async () => {
    const page = await openPicker(freshTask({ Tags: [] }), 'Tags');
    try {
      await page.keyboard.press('Digit2');
      assert.equal(await page.inputValue('.picker-search'), '2', 'the number is text, not a chord');
      assert.deepEqual(await chips(page), [], 'and picks nothing');
    } finally { await page.close(); }
  });

  const fitOf = (page, label) => page.evaluate((name) => {
    const list = document.querySelector('.picker-pop .picker-list');
    const pop = document.querySelector('.picker-pop').getBoundingClientRect();
    const value = document.querySelector(`.entity-fields .fieldrow[data-field="${name}"] > :nth-child(3)`).getBoundingClientRect();
    return { cut: list.scrollHeight - list.clientHeight, tall: list.clientHeight, top: pop.top, bottom: pop.bottom, clear: pop.top >= value.bottom || pop.bottom <= value.top };
  }, label);

  test('a five state picker shows every state at once (Feature #411)', async () => {
    const page = await openPicker(freshTask({ Stage: 'Review' }), 'Stage');
    try {
      const at = await fitOf(page, 'Stage');
      assert.equal(at.cut, 0, `no state is cut off (${at.cut}px hidden)`);
      assert.ok(at.top >= 0 && at.bottom <= 720, `inside the window (${at.top} to ${at.bottom})`);
    } finally { await page.close(); }
  });

  test('a long list still scrolls, stays inside the window and leaves its own value in sight (Feature #411)', async () => {
    const id = freshTask({ Vendor: 'Vendor 2' });
    for (const height of [900, 720, 420]) {
      const page = await openPicker(id, 'Vendor', { width: 1280, height });
      try {
        const at = await fitOf(page, 'Vendor');
        assert.ok(at.cut > 0, `${height}px: thirty options scroll`);
        assert.ok(at.tall <= 340, `${height}px: the list stops at 340px (${at.tall})`);
        assert.ok(at.top >= 0 && at.bottom <= height, `${height}px: inside the window (${at.top} to ${at.bottom})`);
        if (height > 420) assert.ok(at.clear, `${height}px: the picker does not cover the value it sets`);
      } finally { await page.close(); }
    }
  });

  test('a select keeps its current value listed and ticked', async () => {
    const page = await openPicker(freshTask({ Priority: 'P1' }), 'Priority');
    try {
      assert.deepEqual(await rows(page), ['P0', 'P1', 'P2'], 'nothing is filtered out of a single picker, and no empty row is added to it (Issue #797)');
      assert.equal(await page.locator('.picker-row .chip-pop-check').count(), 1, 'the current value keeps its ✓');
    } finally { await page.close(); }
  });
  test('a field picker names its field and hints from it, with or without a value (Issue #799)', async () => {
    const seen = async (field, values) => {
      const page = await openPicker(freshTask(values), field);
      try {
        return {
          title: (await page.locator('.picker-pop .picker-title').textContent())?.trim(),
          hint: await page.getAttribute('.picker-search', 'placeholder'),
        };
      } finally { await page.close(); }
    };
    assert.deepEqual(await seen('Priority', { Priority: 'P1' }), { title: 'Priority', hint: 'Search priority…' }, 'a set select keeps its hint');
    assert.deepEqual(await seen('Priority', {}), { title: 'Priority', hint: 'Search priority…' });
    assert.deepEqual(await seen('Tags', { Tags: ['bug'] }), { title: 'Tags', hint: 'Search tags…' }, 'a multiselect is titled too');
  });
}
