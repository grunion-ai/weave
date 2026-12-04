import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

const ROWS = 60;
const TAGS = ['alpha', 'beta', 'gamma', 'delta'];
let tasks, first;

const s = await launch('phone chip fit reads before it writes', (weave) => {
  weave.createSpace({ name: 'Ops' });
  tasks = weave.createTable({ space: 'Ops', name: 'Task' });
  weave.addField(tasks, { name: 'Severity', type: 'select', config: { options: ['Low', 'Medium', 'High'] } });
  weave.addField(tasks, { name: 'Area', type: 'select', config: { options: ['Grid', 'Document editor', 'Phone shell'] } });
  weave.addField(tasks, { name: 'Tags', type: 'multiselect', config: { options: TAGS } });
  weave.addField(tasks, { name: 'Estimate', type: 'number' });
  weave.addField(tasks, { name: 'Due', type: 'date' });
  weave.addField(tasks, { name: 'Release', type: 'text' });
  weave.addField(tasks, { name: 'Owner', type: 'text' });
  weave.addField(tasks, { name: 'Notes', type: 'text' });
  for (let i = 0; i < ROWS; i++) {
    const row = weave.createEntity(tasks, { name: `Row ${i}`, values: {
      Severity: 'Medium', Area: 'Document editor', Tags: TAGS, Estimate: i, Due: '2026-11-20',
      Release: 'v0.4.82 and later', Owner: 'someone with a long name', Notes: 'a note that runs on' } });
    first ??= row;
  }
});

if (s) {
  const { base, browser } = s;

  const spy = () => {
    const log = [];
    const inPass = () => {
      const stack = new Error().stack ?? '';
      return stack.includes('fitPhoneChipLines') && !stack.includes('fitChips');
    };
    const read = (proto, key) => {
      const orig = proto[key];
      proto[key] = function (...args) { if (inPass()) log.push('r'); return orig.apply(this, args); };
    };
    const readGet = (proto, key) => {
      const d = Object.getOwnPropertyDescriptor(proto, key);
      Object.defineProperty(proto, key, { configurable: true, get() { if (inPass()) log.push('r'); return d.get.call(this); } });
    };
    const write = (proto, key) => {
      const orig = proto[key];
      proto[key] = function (...args) { if (inPass()) log.push('w'); return orig.apply(this, args); };
    };
    read(Element.prototype, 'getBoundingClientRect');
    read(Element.prototype, 'getClientRects');
    read(window, 'getComputedStyle');
    for (const k of ['scrollWidth', 'scrollHeight', 'clientWidth', 'clientHeight']) readGet(Element.prototype, k);
    for (const k of ['add', 'remove', 'replace', 'toggle']) write(DOMTokenList.prototype, k);
    const hid = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'hidden');
    Object.defineProperty(HTMLElement.prototype, 'hidden', { configurable: true, get: hid.get, set(v) { if (inPass()) log.push('w'); hid.set.call(this, v); } });
    window.__fitLog = log;
  };

  test('the phone chip fit on open reads every box before it hides a cell, so it forces no layout per hidden cell (Issue #1710)', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    try {
      await page.addInitScript(spy);
      await page.goto(`${base}/#/table/${tasks.id}`, { waitUntil: 'networkidle' });
      await page.waitForSelector(`#main .wv-grid tbody tr.entity-row[data-eid="${first.id}"]`);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const { log, rows, hidden } = await page.evaluate(() => ({
        log: window.__fitLog.join(''),
        rows: document.querySelectorAll('#main .wv-grid tbody tr.entity-row').length,
        hidden: document.querySelectorAll('#main .wv-grid tbody tr.entity-row > td.list-hide').length,
      }));
      assert.ok(rows > 5, `the phone list drew rows, got ${rows}`);
      assert.ok(hidden > rows, `the fit hid more than one cell a row, got ${hidden} on ${rows} rows`);
      const forced = (log.match(/w+r/g) ?? []).length;
      assert.ok(log.includes('r'), 'the probe saw the fit pass');
      assert.ok(forced * 4 <= rows, `the fit forced ${forced} layouts on ${rows} rows with ${hidden} hidden cells; reads must come before writes`);
    } finally { await page.close(); }
  });
}
