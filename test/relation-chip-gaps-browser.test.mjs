import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';
import { seedDemo, openRecord } from './lib/phone-matrix.mjs';

const s = await launch('relation chip gaps', (weave) => {
  const made = seedDemo(weave);
  const projects = weave.getTable('Project');
  weave.addRelation(made.tasks, { name: 'Links', targetDbs: [made.tasks, projects.id], cardinality: 'many-to-many' });
  const project = weave.listEntities(projects.id)[0];
  weave.link(made.t4, 'Links', [made.t2, project.id]);
  return made;
});

if (s) {
  const { base, browser, tasks, t4 } = s;
  const ROW = '#dock .fieldrow[data-field="Links"]';
  const gaps = (page) => page.evaluate((row) => {
    const chip = document.querySelector(`${row} .k-link`);
    const parts = [...chip.querySelectorAll(':scope > a > *, :scope > .x')]
      .map((n) => ({ cls: String(n.className).split(' ').at(-1), r: n.getBoundingClientRect() }))
      .filter((p) => p.r.width > 0 && p.r.height > 0)
      .sort((a, b) => a.r.left - b.r.left);
    return parts.slice(1).map((p, i) => ({ between: `${parts[i].cls} and ${p.cls}`, gap: Math.round(p.r.left - parts[i].r.right) }));
  }, ROW);

  for (const width of [1400, 700]) {
    test(`a relation link chip spaces its table icon, name and open arrow with one gap at ${width} px (Issue #1392, Feature #398)`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await openRecord(page, base, tasks, t4);
        const g = await gaps(page);
        assert.ok(g.length >= 2, `the chip draws its icon, name and arrow: ${JSON.stringify(g)}`);
        const spread = Math.max(...g.map((x) => x.gap)) - Math.min(...g.map((x) => x.gap));
        assert.ok(spread <= 1, `the chip's gaps differ by ${spread} px: ${g.map((x) => `${x.between} ${x.gap}`).join(', ')}`);
      } finally { await page.close(); }
    });

    test(`+ link sits at the relation link chip's height and top at ${width} px (Issue #1392, Feature #398)`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await openRecord(page, base, tasks, t4);
        const v = await page.evaluate((row) => {
          const box = (n) => n.getBoundingClientRect();
          const chips = [...document.querySelectorAll(`${row} .k-link`)];
          const add = box(document.querySelector(`${row} .ms-box > .btn.tiny`));
          const beside = chips.map(box).find((c) => Math.abs(c.top - add.top) < c.height);
          const near = beside ?? box(chips.at(-1));
          return { beside: !!beside, chip: [Math.round(near.top), Math.round(near.height)], add: [Math.round(add.top), Math.round(add.height)] };
        }, ROW);
        assert.equal(v.add[1], v.chip[1], `+ link height ${v.add[1]} against the chip's ${v.chip[1]}`);
        if (v.beside) assert.equal(v.add[0], v.chip[0], `+ link top ${v.add[0]} against the chip beside it at ${v.chip[0]}`);
      } finally { await page.close(); }
    });
  }
}
