import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './lib/browser.mjs';

const s = await launch('workflow page viewer', (w) => {
  w.createSpace({ name: 'Work' });
  const t = w.createTable({ space: 'Work', name: 'Tasks' });
  w.addField(t.id, { name: 'State', type: 'workflow', config: { states: [{ name: 'Open', default: true }, { name: 'Done', category: 'done' }] } });
  const auto = w.createAutomation(t.id, { name: 'Stamp', trigger: { type: 'state-changed', field: 'State', toState: 'Done' }, actions: [{ type: 'add-comment', text: 'Closed.' }] });
  w.createEntity(t.id, { Name: 'One' });
  const people = Object.fromEntries(['architect', 'editor'].map((role) => [role, w.createAccount({ name: `The ${role}`, role }).account]));
  return { auto, people };
});

if (s) {
  const { weave, base, browser, auto, people } = s;
  const visit = async (account) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await ctx.addCookies([{ name: `wv_session_${weave.state.meta.id}`, value: weave.createSession(account.id).token, url: base }]);
    const page = await ctx.newPage();
    await page.goto(`${base}/#/entity/${auto.id}`);
    await page.locator('.wf-cards').waitFor();
    return { page, close: () => ctx.close() };
  };

  test('a person who may not change a workflow reads all of it, tries it, and finds every control at rest (Feature #409)', async () => {
    const { page, close } = await visit(people.editor);
    assert.match(await page.locator('.wf-card[data-part="when"] .wf-value').textContent(), /State moves to Done/);
    const live = await page.locator('.wf-page :is(button, input, textarea), .wf-side :is(button, input, textarea)').evaluateAll((l) => l.filter((n) => !n.disabled && n.type !== 'hidden').map((n) => n.dataset.k ?? n.textContent));
    assert.deepEqual(live, ['try'], 'only the dry run answers');
    await page.locator('[data-k="try"]').click();
    await page.locator('.wf-would', { hasText: 'Would add a comment' }).waitFor();
    await close();
  });

  test('an architect finds the same page live (Feature #409)', async () => {
    const { page, close } = await visit(people.architect);
    assert.equal(await page.locator('[data-k="powerbtn"]').isEnabled(), true);
    assert.equal(await page.locator('[data-k="to:Done"]').isEnabled(), true);
    await close();
  });
}
