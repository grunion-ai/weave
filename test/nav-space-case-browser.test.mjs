import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

let harness;

const s = await launch('sentence case space names and section heads', (weave) => {
  weave.markOnboarded();
  weave.createSpace({ name: 'Stack', icon: 'lucide:layers' });
  const projects = weave.createTable({ space: 'Stack', name: 'Project' });
  harness = weave.createEntity(projects, { name: 'Harness' });
  const instances = weave.createTable({ space: 'Stack', name: 'Instance' });
  weave.addRelation(instances.id, { name: 'Project', targetDb: projects.id, cardinality: 'many-to-one' });
  weave.createEntity(instances, { name: 'Railway grunion', values: { Project: 'Harness' } });
});

const LABEL = `window.__label = (n) => {
  if (!n) return null;
  const cs = getComputedStyle(n);
  return { text: n.textContent.trim(), transform: cs.textTransform, spacing: cs.letterSpacing, size: parseFloat(cs.fontSize) };
};`;

const sentenceCase = (what, read) => {
  assert.ok(read, `${what} renders`);
  assert.equal(read.transform, 'none', `${what} is sentence case, not uppercased: ${JSON.stringify(read)}`);
  assert.ok(read.spacing === 'normal' || parseFloat(read.spacing) === 0, `${what} carries no tracking: ${JSON.stringify(read)}`);
  assert.ok(read.size >= 13 && read.size <= 14, `${what} is 13 to 14 px: ${JSON.stringify(read)}`);
};

if (s) {
  for (const theme of ['light', 'dark']) {
    test(`${theme}: sidebar space names and the System head are sentence case at 13 to 14 px (Issue #1866)`, async () => {
      const page = await s.browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
        await page.addInitScript(LABEL);
        await page.goto(s.base);
        await page.locator('a.nav-space .nav-space-name').first().waitFor({ state: 'attached' });
        await page.locator('#sidebar button.nav-space').waitFor({ state: 'attached' });
        const read = await page.evaluate(() => ({
          space: window.__label([...document.querySelectorAll('#nav a.nav-space .nav-space-name')].find((n) => n.textContent.trim() === 'Stack')),
          system: window.__label(document.querySelector('#sidebar button.nav-space')),
        }));
        sentenceCase('the space name', read.space);
        sentenceCase('the System head', read.system);
      } finally { await page.close(); }
    });

    test(`${theme}: a record's linked-records head is sentence case at 13 to 14 px (Issue #1866)`, async () => {
      const page = await s.browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await page.addInitScript((t) => localStorage.setItem('weave-theme', t), theme);
        await page.addInitScript(LABEL);
        await page.goto(`${s.base}/#/entity/${harness.id}`, { waitUntil: 'networkidle' });
        await page.locator('#main .related-name').first().waitFor({ state: 'attached' });
        const read = await page.evaluate(() => window.__label(document.querySelector('#main .related-name')));
        sentenceCase('the linked-records head', read);
      } finally { await page.close(); }
    });
  }
}
