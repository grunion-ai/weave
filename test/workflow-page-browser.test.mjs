import test from 'node:test';
import assert from 'node:assert/strict';
import { endpoint } from './lib/receiver.mjs';
import { eventually, launch, phoneBrowser, phonePage } from './lib/browser.mjs';

process.env.WEAVE_WEBHOOK_ALLOW_PRIVATE = '1';
const ZONE = 'America/Los_Angeles';
const dayIn = (timeZone, n = 0) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(Date.now() + n * 86_400_000));

const s = await launch('workflow page', (w) => {
  w.createSpace({ name: 'Work' });
  const tasks = w.createTable({ space: 'Work', name: 'Tasks' });
  w.addField(tasks.id, { name: 'State', type: 'workflow', config: { states: [{ name: 'Open', category: 'not-started', default: true }, { name: 'Review', category: 'in-progress' }, { name: 'Done', category: 'done' }] } });
  w.addField(tasks.id, { name: 'Due', type: 'date' });
  w.addField(tasks.id, { name: 'Done on', type: 'date' });
  w.addField(tasks.id, { name: 'Points', type: 'number' });
  const buys = w.createTable({ space: 'Work', name: 'Purchases' });
  for (const name of ['Approval', 'Delivery']) w.addField(buys.id, { name, type: 'workflow', config: { states: [{ name: 'Asked', default: true }, { name: 'Yes', category: 'done' }] } });
  for (const [Name, n] of [['Late', -3], ['Now', 0], ['Soon', 5], ['Whenever', null]]) w.createEntity(tasks.id, { Name, ...(n == null ? {} : { Due: dayIn(ZONE, n) }) });
  const workflows = w.getTable('System/Workflows');
  const row = (name, table) => w.createEntity(workflows.id, { Name: name, ...(table ? { Tables: [w.query('System/Tables', { where: [['Name', '=', table]] }).items[0].id] } : {}) });
  return { tasks, buys, workflows, row };
});

if (s) {
  const { weave, base, browser, tasks, row } = s;
  const open = async (id, options = {}) => {
    const page = options.page ?? await browser.newPage({ viewport: { width: 1440, height: 1000 }, timezoneId: ZONE, ...options });
    page.faults = [];
    page.on('pageerror', (e) => page.faults.push(e.message));
    await page.goto(`${base}/#/entity/${id}`);
    await page.locator('.wf-cards').waitFor();
    return page;
  };
  const key = (page, k) => page.locator(`[data-k="${k}"]`);
  const say = (page) => page.locator('.wf-say').textContent();
  const value = (page, part) => page.locator(`.wf-card[data-part="${part}"] .wf-value`).textContent();
  const pick = async (page, k, label) => {
    await key(page, k).click();
    await page.locator('.picker-pop .picker-row', { hasText: label }).first().click();
  };
  const rule = (id) => weave.readAutomation(id);

  test('a blank workflow becomes a schedule on picked records, saved as it is picked and turned on (Feature #409)', async () => {
    const { id } = row('Chase it', 'Tasks');
    const page = await open(id);
    assert.equal(await say(page), 'Off. Pick what starts it.');
    assert.match(await key(page, 'table').textContent(), /Tasks/, 'the table the record is linked to is picked already');
    assert.equal(await key(page, 'powerbtn').isDisabled(), true);
    await key(page, 'when:schedule').click();
    await key(page, 'cond:Due:Before today').check();
    await key(page, 'cond:Due:Today').check();
    assert.equal(await eventually(() => page.locator('.filter-total').textContent(), '2 of 4 records now'), '2 of 4 records now');
    assert.equal(await value(page, 'when'), 'Weekdays, 8:00 AM');
    await key(page, 'day:5').click();
    await key(page, 'time').fill('09:30');
    assert.equal(await eventually(() => value(page, 'when'), 'Mon, Tue, Wed, Thu, 9:30 AM'), 'Mon, Tue, Wed, Thu, 9:30 AM');
    const nine = () => page.locator('.wf-next').textContent().then((x) => /^Next run \w{3}, \w{3} \d+, 9:30 AM$/.test(x));
    assert.equal(await eventually(nine, true), true, 'the next run follows the time');
    assert.match(await say(page), /^Off\. Add a step/);
    const draft = await eventually(() => rule(id).trigger, { type: 'schedule', cron: '30 9 * * 1,2,3,4', zone: ZONE, where: [['Due', 'in', ['before today', 'today']]] });
    assert.deepEqual(draft, { type: 'schedule', cron: '30 9 * * 1,2,3,4', zone: ZONE, where: [['Due', 'in', ['before today', 'today']]] }, 'an agent reads the draft while it is being picked');

    await key(page, 'adding').click();
    await key(page, 'step:add-comment').click();
    await key(page, 'text:0').fill('Still open.');
    assert.equal(await eventually(() => say(page), 'Off. Ready to turn on.'), 'Off. Ready to turn on.');
    await key(page, 'powerbtn').click();
    assert.match(await eventually(() => say(page).then((t) => t.slice(0, 13)), 'On. Next run '), /^On\. Next run /);
    const whole = rule(id);
    assert.deepEqual([whole.enabled, whole.state, whole.actions], [true, 'Ready', [{ type: 'add-comment', text: 'Still open.' }]]);
    assert.equal(await page.locator('.wf-script .wf-code').textContent(), whole.script.trim(), 'the Script on the page is the Script an agent reads');
    assert.deepEqual(page.faults, []);
    await page.close();
  });

  test('a status that moves asks which one only when the table has two, and the rule then runs (Feature #409)', async () => {
    const { id } = row('Stamp it');
    const page = await open(id);
    assert.equal(await say(page), 'Off. Pick the table it watches.');
    assert.equal(await key(page, 'when:schedule').isDisabled(), true, 'a trigger waits for its table');
    await pick(page, 'table', 'Purchases');
    await key(page, 'when:state-changed').click();
    assert.equal(await eventually(() => say(page), 'Off. Pick the status to watch.'), 'Off. Pick the status to watch.');
    await key(page, 'status:Approval').check();
    await key(page, 'to:Yes').check();
    assert.equal(await value(page, 'when'), 'Approval moves to Yes');
    await pick(page, 'table', 'Tasks');
    assert.equal(await eventually(() => value(page, 'when'), 'A status moves'), 'A status moves', 'the other table has no Approval');
    await key(page, 'when-face').click();
    await key(page, 'when:entity-created').click();
    await key(page, 'when-face').click();
    await key(page, 'when:state-changed').click();
    await key(page, 'to:Done').check();
    await key(page, 'adding').click();
    await key(page, 'step:set-field').click();
    await pick(page, 'field:0', 'Done on');
    assert.equal(await eventually(() => value(page, 'then'), 'Set Done on to today'), 'Set Done on to today');
    await eventually(() => say(page), 'Off. Ready to turn on.');
    await page.locator('.wf-bar .wv-toggle').click();
    assert.equal(await eventually(() => rule(id).enabled, true), true, 'the switch turns it on as the button does');
    const e = weave.createEntity(tasks.id, { Name: 'Finish me' });
    weave.setState(e.id, 'State', 'Done');
    assert.equal(weave.readEntity(e.id).raw['Done on'], dayIn('UTC'), 'a write with no zone of its own stamps the UTC day');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    assert.match(await eventually(() => page.locator('.wf-run').first().textContent().then((t) => t.includes('Finish me')), true) && await page.locator('.wf-run').first().textContent(), /Just now#\d+ Finish me/);
    assert.deepEqual(page.faults, []);
    await page.close();
  });

  test('picking a trigger that cannot run a step says which step it took away (Issue #2201)', async () => {
    const auto = weave.createAutomation(tasks.id, { name: 'Loses a step', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'Seen' }, { type: 'upsert-row', table: 'Work/Purchases', key: 'Name', fields: { Name: 'row.Name' } }], enabled: false });
    const page = await open(auto.id);
    await key(page, 'when-face').click();
    await key(page, 'when:field-updated').click();
    assert.equal(await page.locator('.wv-toast').count(), 0, 'nothing went, so nothing is said');
    await key(page, 'when-face').click();
    await key(page, 'when:webhook-inbound').click();
    await page.locator('.wv-toast', { hasText: 'Removed 1 step that needs a record: Add a comment' }).waitFor();
    assert.equal(await page.locator('.wf-step').count(), 1);
    await page.close();
    weave.deleteAutomation(auto.id);
  });

  test('a rule that is On runs its last complete version while the next one is half picked (Feature #409)', async () => {
    const auto = weave.createAutomation(tasks.id, { name: 'Keep going', trigger: { type: 'entity-created' }, actions: [{ type: 'set-field', field: 'Points', value: 1 }] });
    const page = await open(auto.id);
    await key(page, 'when-face').click();
    await key(page, 'when:field-updated').click();
    assert.equal(await eventually(() => say(page), 'On with the last complete rule. Pick the field to watch.'), 'On with the last complete rule. Pick the field to watch.');
    assert.equal(weave.readEntity(weave.createEntity(tasks.id, { Name: 'Meanwhile' }).id).fields.Points, 1, 'the old trigger still fires');
    assert.deepEqual(rule(auto.id).trigger, { type: 'entity-created' });
    await key(page, 'field:Due').check();
    assert.deepEqual(await eventually(() => rule(auto.id).trigger, { type: 'field-updated', field: 'Due' }), { type: 'field-updated', field: 'Due' });
    assert.equal(rule(auto.id).enabled, true);
    weave.deleteAutomation(auto.id);
    await page.close();
  });

  test('an agent\'s edit reaches the open page, and a pick made on the older version is not written over it (Feature #409)', async () => {
    const auto = weave.createAutomation(tasks.id, { name: 'Two hands', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'One' }], enabled: false });
    const page = await open(auto.id);
    weave.updateAutomation(auto.id, { actions: [{ type: 'add-comment', text: 'From the agent' }] });
    await key(page, 'more').click();
    await key(page, 'add:State').click();
    await key(page, 'cond:State:Open').click();
    await page.locator('.wv-toast', { hasText: 'changed somewhere else' }).waitFor();
    assert.equal(await eventually(() => key(page, 'text:0').inputValue(), 'From the agent'), 'From the agent');
    assert.equal(rule(auto.id).trigger.where, undefined, 'nothing was written over the agent');
    weave.updateAutomation(auto.id, { actions: [{ type: 'add-comment', text: 'Again' }] });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    assert.equal(await eventually(() => key(page, 'text:0').inputValue(), 'Again'), 'Again', 'coming back to the tab reads it again');
    await page.close();
  });

  test('a rule that broke while On says it is not running and why, and runs again once mended (Issue #2202)', async () => {
    weave.addField(tasks.id, { name: 'Passing', type: 'text' });
    const auto = weave.createAutomation(tasks.id, { name: 'Lost its field', trigger: { type: 'entity-created' }, actions: [{ type: 'set-field', field: 'Passing', value: 'x' }] });
    weave.deleteField(tasks.id, 'Passing');
    const page = await open(auto.id);
    assert.match(await say(page), /^On, but not running\. Field 'Passing' not found in table 'Tasks'.*\.$/);
    await page.locator('.wf-step .vp-act').click();
    assert.equal(await eventually(() => say(page).then((t) => t.startsWith('On, but not running. Add a step')), true), true);
    await key(page, 'adding').click();
    await key(page, 'step:add-comment').click();
    await key(page, 'text:0').fill('Mended');
    assert.equal(await eventually(() => say(page), 'On.'), 'On.');
    assert.equal(rule(auto.id).state, 'Ready');
    await page.close();
    weave.deleteAutomation(auto.id);
  });
  test('a Script that is not JSON while On is named as the reason, before anything is edited (Issue #2202)', async () => {
    const auto = weave.createAutomation(tasks.id, { name: 'Broken text', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'x' }] });
    weave.updateEntity(auto.id, { Script: 'not a rule' });
    const { enabled, problem } = rule(auto.id);
    assert.deepEqual([enabled, !!problem], [true, true]);
    const page = await open(auto.id);
    const words = `On, but not running. ${problem.replace(/\.$/, '')}.`;
    assert.equal(await eventually(() => say(page), words), words);
    await page.close();
    weave.deleteAutomation(auto.id);
  });
  test('what an agent wrote beyond the form is shown in words and survives a pick (Feature #409)', async () => {
    const where = [['Points', '>', 3], ['Due', 'in', ['today']]];
    const step = { type: 'http-request', method: 'PUT', url: 'https://api.example.com/v1', headers: { 'X-Team': 'ops' }, body: { name: '{{Name}}' } };
    const auto = weave.createAutomation(tasks.id, { name: 'By an agent', trigger: { type: 'schedule', cron: '*/15 9-17 * * 1-5', zone: 'UTC', where }, actions: [step], enabled: false });
    const page = await open(auto.id);
    assert.equal(await value(page, 'when'), 'Cron */15 9-17 * * 1-5');
    assert.equal(await page.locator('.wf-term > span').textContent(), 'Points > 3');
    assert.match(await page.locator('.wf-step').textContent(), /PUT.*Also sends headers, body, as the Script says\./);
    await key(page, 'cond:Due:No date').check();
    const want = [['Points', '>', 3], ['Due', 'in', ['today', 'no date']]];
    assert.deepEqual(await eventually(() => rule(auto.id).trigger.where, want), want);
    assert.deepEqual([rule(auto.id).trigger.cron, rule(auto.id).actions], ['*/15 9-17 * * 1-5', [step]]);
    await page.close();
  });

  test('Try it says what each part would do and writes nothing (Feature #409)', async () => {
    const auto = weave.createAutomation(tasks.id, { name: 'Dry', trigger: { type: 'schedule', cron: '0 8 * * *', zone: ZONE, where: [['Due', 'in', ['before today', 'today']]] }, actions: [{ type: 'set-field', field: 'Points', value: 9 }], enabled: false });
    const before = JSON.stringify(weave.listEntities(tasks.id).map((e) => weave.readEntity(e.id).fields));
    const page = await open(auto.id);
    await key(page, 'try').click();
    await page.locator('.wf-note', { hasText: 'Dry run. Nothing saved, nothing sent.' }).waitFor();
    const lines = await page.locator('.wf-would').allTextContents();
    assert.match(lines[0], /^Would run \w{3}, \w{3} \d+, 8:00 AM$/);
    assert.match(lines[1], /^Would match 2#1#2$/);
    assert.match(lines[2], /^Would set Points to 9/);
    assert.equal(JSON.stringify(weave.listEntities(tasks.id).map((e) => weave.readEntity(e.id).fields)), before);
    assert.deepEqual([rule(auto.id).lastRun, weave.automationRuns(auto.id)], [null, []]);
    await key(page, 'untry').click();
    assert.equal(await page.locator('.wf-would').count(), 0);
    await page.close();
  });

  test('Try it names the step that would fail and stops there, as the run would (Feature #409)', async () => {
    const auto = weave.createAutomation(tasks.id, { name: 'Trips', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'Seen' }, { type: 'set-field', field: 'Points', value: '{{Name}}' }, { type: 'add-comment', text: 'Never' }], enabled: false });
    const page = await open(auto.id);
    await key(page, 'try').click();
    await page.locator('.wf-would.no').waitFor();
    const lines = await page.locator('.wf-card[data-part="then"] .wf-would').allTextContents();
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^Would add a comment: Seen$/);
    assert.match(lines[1], /^Step 2 would fail: /);
    await page.close();
  });

  test('Try it shows the problem that stopped it under Then, and says no step only when there is none (Issue #2203)', async () => {
    weave.addField(tasks.id, { name: 'Fleeting', type: 'text' });
    const auto = weave.createAutomation(tasks.id, { name: 'Cannot be tried', trigger: { type: 'entity-created' }, actions: [{ type: 'set-field', field: 'Fleeting', value: 'x' }], enabled: false });
    weave.deleteField(tasks.id, 'Fleeting');
    const page = await open(auto.id);
    await key(page, 'try').click();
    await page.locator('.wf-note', { hasText: 'Dry run.' }).waitFor();
    const lines = page.locator('.wf-card[data-part="then"] .wf-would');
    assert.equal(await lines.count(), 1);
    assert.match(await lines.textContent(), /^Field 'Fleeting' not found in table 'Tasks'/);
    assert.equal(await lines.evaluate((n) => n.classList.contains('no')), true);
    await page.close();
    weave.deleteAutomation(auto.id);
  });

  test('a failed run names the step and the reason, and Run again runs it (Feature #409)', async () => {
    const hook = await endpoint();
    try {
      hook.fail(404);
      const auto = weave.createAutomation(tasks.id, { name: 'Tell them', trigger: { type: 'entity-created' }, actions: [{ type: 'set-field', field: 'Points', value: 2 }, { type: 'webhook', url: hook.url }] });
      weave.createEntity(tasks.id, { Name: 'Sent' });
      await weave.automationsSettled();
      const page = await open(auto.id);
      assert.equal(await say(page), 'On. The last run failed at step 2.');
      assert.match(await page.locator('.wf-note.bad').textContent(), /^Step 2: POST .*HTTP 404/);
      assert.equal(await page.locator('.wf-card[data-part="then"]').evaluate((n) => n.classList.contains('bad')), true);
      await page.locator('.wf-run .btn', { hasText: 'Run again' }).click();
      await weave.automationsSettled();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      assert.equal(await eventually(() => say(page), 'On.'), 'On.');
      assert.deepEqual(weave.automationRuns(auto.id).map((r) => [r.by, r.outcome]), [['manual', 'succeeded'], ['record', 'failed']]);
      weave.deleteAutomation(auto.id);
      await page.close();
    } finally { await hook.close(); }
  });

  test('the note at the top follows the newest run: a Run again that works, or is still on its way, takes the old failure away (Issue #2200)', async () => {
    const hook = await endpoint();
    try {
      for (const next of [200, 'hang']) {
        hook.fail(404, next);
        const auto = weave.createAutomation(tasks.id, { name: `Second go ${next}`, trigger: { type: 'entity-created' }, actions: [{ type: 'webhook', url: hook.url }] });
        weave.createEntity(tasks.id, { Name: 'Sent again' });
        await weave.automationsSettled();
        const page = await open(auto.id);
        assert.match(await page.locator('.wf-note.bad').textContent(), /HTTP 404/);
        await page.locator('.wf-run .btn', { hasText: 'Run again' }).click();
        await page.locator('.wv-toast', { hasText: 'ran again' }).waitFor();
        assert.equal(await eventually(() => page.locator('.wf-run').count(), 2), 2);
        assert.equal(await eventually(() => page.locator('.wf-note.bad').count(), 0), 0, `no reload was needed (${next})`);
        weave.deleteAutomation(auto.id);
        await page.close();
      }
    } finally { await hook.close(); }
  });

  test('a failed run another tool set off shows its reason and no Run again, which the server always refuses (Issue #2200)', async () => {
    const hook = await endpoint();
    try {
      hook.fail(404);
      const auto = weave.createAutomation(tasks.id, { name: 'Posted in', trigger: { type: 'webhook-inbound' }, actions: [{ type: 'http-request', method: 'POST', url: hook.url }] });
      const { secret } = weave.revealHookSecret(auto.id);
      await fetch(`${base}${rule(auto.id).hook.path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Weave-Secret': secret }, body: JSON.stringify({ id: 'x9' }) });
      await weave.automationsSettled();
      assert.throws(() => weave.runAutomation(auto.id), /cannot be run by hand/);
      const page = await open(auto.id);
      assert.match(await page.locator('.wf-run.no').textContent(), /HTTP 404/);
      assert.equal(await page.locator('.wf-run .btn').count(), 0);
      await key(page, 'when-face').click();
      await key(page, 'when:field-updated').click();
      assert.match(await eventually(() => say(page).then((t) => t.slice(0, 31)), 'On with the last complete rule.'), /^On with the last complete rule\.$/);
      assert.equal(await page.locator('.wf-run .btn').count(), 0, 'the server runs the saved rule, not the one being picked');
      weave.deleteAutomation(auto.id);
      await page.close();
    } finally { await hook.close(); }
  });

  test('a hook shows its address when picked and its secret once, when it is turned on (Feature #409)', async () => {
    const { id } = row('From outside', 'Tasks');
    const page = await open(id);
    await key(page, 'when:webhook-inbound').click();
    await page.locator('.wf-code.one code').waitFor();
    const { hook } = rule(id);
    assert.equal(await page.locator('.wf-code.one code').textContent(), `POST ${base}${hook.path}`);
    assert.match(await page.locator('.wf-card[data-part="when"]').textContent(), /The secret shows once, when you turn it on\./);
    await key(page, 'adding').click();
    assert.deepEqual(await page.locator('.wf-pick:disabled span:not(.wv-icon)').allTextContents(), ['Set a field', 'Add a comment', 'Append to a document', 'Post to a webhook']);
    await key(page, 'step:upsert-row').click();
    await eventually(() => say(page), 'Off. Ready to turn on.');
    await key(page, 'powerbtn').click();
    const shown = page.locator('.wf-code.one code').nth(1);
    await shown.waitFor();
    assert.match(await shown.textContent(), /^whsec_/);
    await page.reload();
    await page.locator('.wf-cards').waitFor();
    assert.equal(await page.locator('.wf-code.one').count(), 1, 'the secret is gone after that');
    await key(page, 'rotate').waitFor();
    await page.close();
  });

  test('a list elsewhere is read through a connection, and its items fill another table (Feature #409)', async () => {
    const { id } = row('Mirror', 'Tasks');
    let page = await open(id);
    await key(page, 'when:listener-changed').click();
    assert.match(await page.locator('.wf-card[data-part="when"]').textContent(), /Integrations has no connection yet\./);
    assert.equal(await eventually(() => rule(id).trigger?.type, 'listener-changed'), 'listener-changed');
    await page.close();
    weave.createEntity(weave.getTable('System/Integrations').id, { name: 'Acme', values: { Provider: 'Generic API key', Host: 'api.example.com' } });
    page = await open(id);
    assert.equal(await say(page), 'Off. Pick the connection to read.');
    await pick(page, 'list:integration', 'Acme');
    await key(page, 'list:url').fill('https://api.example.com/v1/tasks');
    await key(page, 'list:items').fill('data');
    await key(page, 'list:key').fill('id');
    await key(page, 'adding').click();
    await key(page, 'step:upsert-row').click();
    assert.equal(await key(page, 'from:0').inputValue(), 'trigger.item.id');
    await key(page, 'from:0').fill('trigger.item.title');
    const filled = [{ type: 'upsert-row', table: 'Work/Purchases', key: 'Name', fields: { Name: 'trigger.item.title' } }];
    assert.deepEqual(await eventually(() => rule(id).actions, filled), filled);
    const { state, trigger } = rule(id);
    assert.deepEqual([state, trigger.integration, trigger.url, trigger.items, trigger.key], ['Ready', 'Acme', 'https://api.example.com/v1/tasks', 'data', 'id']);
    await page.close();
  });

  test('the Script is edited as text on the page, and a broken one is refused while the rule is On (Feature #409)', async () => {
    const auto = weave.createAutomation(tasks.id, { name: 'As text', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'x' }] });
    const page = await open(auto.id);
    await key(page, 'edit-source').click();
    await key(page, 'source').fill(JSON.stringify({ table: 'Work/Tasks', trigger: { type: 'entity-created' }, actions: [] }));
    await page.locator('.wf-script .btn-primary').click();
    await page.locator('.wv-toast', { hasText: 'at least one action' }).waitFor();
    assert.equal(rule(auto.id).actions.length, 1);
    await key(page, 'source').fill(JSON.stringify({ table: 'Work/Tasks', trigger: { type: 'field-updated', field: 'Due' }, actions: [{ type: 'add-comment', text: 'y' }] }));
    await page.locator('.wf-script .btn-primary').click();
    assert.equal(await eventually(() => value(page, 'when'), 'Due changes'), 'Due changes');
    assert.equal(rule(auto.id).actions[0].text, 'y');
    weave.deleteAutomation(auto.id);
    await page.close();
  });

  test('the page takes the place of the fields it draws; a field a person chose to show stays, and no button claims to move the State (Issue #2050, Feature #409)', async () => {
    const { id } = row('With notes', 'Tasks');
    weave.updateEntity(id, { Description: 'Ask Sam before turning this on.' });
    let page = await open(id);
    assert.equal(await page.locator('#main .entity-values').count(), 0);
    await page.close();
    weave.tableView('System/Workflows/Standard', { show: ['Description'] });
    try {
      page = await open(id);
      assert.deepEqual(await page.locator('#main .entity-values .fieldrow[data-field]').evaluateAll((l) => l.map((n) => n.dataset.field)), ['Description']);
      await page.close();
    } finally { weave.tableView('System/Workflows/Standard', { hide: ['Description'] }); }
    const phone = await open(id, { page: await phonePage(await phoneBrowser()) });
    assert.equal(await phone.locator('.next-state-fab').count(), 0);
    await phone.close();
  });

  test('a workflow saved before weave checked its steps reads Ready on the page and can be switched on (Issue #2197)', async () => {
    const auto = weave.createAutomation(tasks.id, { name: 'From before', trigger: { type: 'entity-created' }, actions: [{ type: 'set-field', field: 'Points', value: 2 }, { type: 'webhook', url: 'https://example.com/PublicId' }], enabled: false });
    const held = weave.state.entities[auto.id];
    const script = weave.findField(weave.getTable('System/Workflows'), 'Script').id;
    const older = (text) => text.replace('example.com/PublicId', 'example.com/{{PublicId}}');
    held.docs[script] = older(held.docs[script]);
    held.rule = { ...JSON.parse(older(JSON.stringify(held.rule))), text: held.docs[script] };
    weave.createEntity(weave.getTable('System/Workflows').id, { Name: 'Another' });
    const page = await open(auto.id);
    assert.equal(await eventually(() => say(page), 'Off. Ready to turn on.'), 'Off. Ready to turn on.');
    await key(page, 'powerbtn').click();
    assert.equal(await eventually(() => say(page), 'On.'), 'On.');
    assert.equal(rule(auto.id).enabled, true);
    await key(page, 'url:1').fill('https://example.com/x/{{PublicId}}');
    assert.equal(await eventually(() => say(page).then((t) => t.startsWith('On with the last complete rule. A webhook posts')), true), true, 'an edit is checked');
    weave.deleteAutomation(auto.id);
    await page.close();
  });
  test('beside its table the page saves into the row, focus stays where the hand is, and a workflow in the trash says so (Feature #409)', async () => {
    const auto = weave.createAutomation(tasks.id, { name: 'Docked', trigger: { type: 'entity-created' }, actions: [{ type: 'add-comment', text: 'x' }], enabled: false });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.goto(`${base}/#/table/${s.workflows.id}?e=${auto.id}`);
    await page.locator('#dock .wf-cards').waitFor();
    await key(page, 'when-face').click();
    await key(page, 'when:schedule').click();
    await key(page, 'day:6').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.k), 'day:6');
    const when = page.locator(`tr[data-eid="${auto.id}"] td[data-field="When"]`);
    assert.equal(await eventually(() => when.textContent().then((x) => /Schedule 0 8 \* \* 1,2,3,4,5,6/.test(x)), true), true, 'the row behind reads the new trigger');
    await page.close();
    weave.deleteAutomation(auto.id);
    const gone = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await gone.goto(`${base}/#/entity/${auto.id}`);
    await gone.locator('.wf-hint', { hasText: 'in the trash' }).waitFor();
    await gone.close();
  });

  const hand = (page) => page.evaluate(() => {
    const at = document.activeElement;
    return at.dataset.k ?? (at.dataset.step ? `step ${at.dataset.step}` : at.tagName);
  });
  const press = async (page, k) => { await key(page, k).focus(); await page.keyboard.press('Enter'); };
  const typed = async (page, k, text) => {
    await press(page, k);
    await page.locator('.picker-search').waitFor();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
    await page.locator('.picker-pop').waitFor({ state: 'detached' });
  };

  test('a keyboard pick leaves focus on what was picked, from the table to the last step (Issue #2143)', async () => {
    const { id } = row('By hand');
    const page = await open(id);
    await typed(page, 'table', 'Tasks');
    assert.match(await key(page, 'table').textContent(), /Tasks/);
    assert.equal(await hand(page), 'table');
    await page.keyboard.press('Tab');
    assert.equal(await hand(page), 'when:entity-created', 'the next Tab reaches the next step');
    await page.keyboard.press('Enter');
    assert.equal(await hand(page), 'when-face');
    await page.keyboard.press('Enter');
    assert.equal(await hand(page), 'when:entity-created', 'the open list starts at the trigger in use');
    await page.keyboard.press('Enter');
    assert.equal(await hand(page), 'when-face', 'the same trigger picked again closes the list on its face');

    await press(page, 'more');
    assert.match(await hand(page), /^add:/);
    await press(page, 'add:State');
    assert.equal(await hand(page), 'cond:State:Open');
    await page.keyboard.press('Space');
    assert.equal(await hand(page), 'cond:State:Open');
    await press(page, 'clear');
    assert.equal(await hand(page), 'more');

    await press(page, 'adding');
    assert.match(await hand(page), /^step:/);
    await press(page, 'step:set-field');
    assert.equal(await hand(page), 'step 1');
    await typed(page, 'field:0', 'State');
    assert.equal(await hand(page), 'field:0');
    await typed(page, 'value:0', 'Done');
    assert.equal(await hand(page), 'value:0');
    await press(page, 'value:0');
    await page.keyboard.press('Escape');
    await page.locator('.picker-pop').waitFor({ state: 'detached' });
    assert.equal(await hand(page), 'value:0', 'Escape without a pick goes back to the face');
    await page.locator('[aria-label="Remove step 1"]').focus();
    await page.keyboard.press('Enter');
    assert.equal(await hand(page), 'adding');
    assert.deepEqual(page.faults, []);
    await page.close();
  });

  test('taking away what an agent wrote leaves focus beside it (Issue #2143)', async () => {
    const auto = weave.createAutomation(tasks.id, { name: 'Monthly', trigger: { type: 'schedule', cron: '0 8 1 * *', where: [['Points', '>', 3]] }, actions: [{ type: 'add-comment', text: 'x' }], enabled: false });
    const page = await open(auto.id);
    await page.locator('.wf-term button').focus();
    await page.keyboard.press('Enter');
    assert.equal(await hand(page), 'more');
    await press(page, 'plain-days');
    assert.match(await hand(page), /^day:/);
    await page.close();
  });

  test('a mouse pick does not move the page, and focus follows it (Issue #2143)', async () => {
    const { id } = row('By mouse', 'Tasks');
    const page = await open(id, { viewport: { width: 1000, height: 420 } });
    await key(page, 'when:entity-created').click();
    await key(page, 'adding').click();
    await key(page, 'step:set-field').click();
    assert.equal(await hand(page), 'step 1');
    await key(page, 'field:0').scrollIntoViewIfNeeded();
    const top = () => key(page, 'field:0').evaluate((n) => Math.round(n.getBoundingClientRect().top));
    const before = await top();
    await pick(page, 'field:0', 'Points');
    assert.equal(await hand(page), 'field:0');
    assert.equal(await top(), before);
    await page.close();
  });

  test('a step keeps its remove button at the right edge and its picker bold across the line (Feature #409)', async () => {
    const auto = weave.createAutomation(tasks.id, { name: 'Edges', trigger: { type: 'entity-created' }, actions: [{ type: 'set-field', field: 'Points', value: 1 }], enabled: false });
    const page = await open(auto.id);
    const got = await page.locator('.wf-step').evaluate((step) => {
      const css = getComputedStyle(step), top = step.querySelector('.vp-level-top'), face = getComputedStyle(step.querySelector('.picker-face')), wrap = step.querySelector('.picker-wrap');
      const inner = step.getBoundingClientRect().right - parseFloat(css.paddingRight) - parseFloat(css.borderRightWidth);
      const act = step.querySelector('.vp-act').getBoundingClientRect();
      return { off: Math.round(inner - act.right), act: [act.width, act.height], gap: getComputedStyle(top).columnGap, basis: getComputedStyle(wrap).flexBasis, weight: face.fontWeight, inside: wrap.getBoundingClientRect().right <= inner + 1 };
    });
    assert.deepEqual(got, { off: 0, act: [28, 28], gap: '8px', basis: '100%', weight: '600', inside: true });
    await page.close();
  });

  for (const colorScheme of ['light', 'dark']) {
    test(`on a phone the page is one column with full-size targets and no sideways scroll (${colorScheme}) (Feature #409)`, async () => {
      const { id } = row(`Pocket ${colorScheme}`, 'Tasks');
      const page = await open(id, { page: await phonePage(await phoneBrowser(), { colorScheme }) });
      const small = () => page.locator('.wf-page :is(button, .filter-chip, .wf-check, input[type="time"]), .wf-side button').evaluateAll((list) => list.filter((n) => n.offsetParent && n.getBoundingClientRect().height < 43.5).map((n) => `${n.className} ${n.textContent.trim()} ${Math.round(n.getBoundingClientRect().height)}`));
      assert.deepEqual(await small(), []);
      await key(page, 'when:schedule').tap();
      await key(page, 'adding').tap();
      await key(page, 'step:set-field').tap();
      const writes = () => page.evaluate(() => document.activeElement.matches('input:not([type="checkbox"]):not([type="radio"]), textarea'));
      assert.equal(await writes(), false, 'a new step opens no keyboard (Issue #2143)');
      await key(page, 'field:0').tap();
      await page.locator('.picker-pop .picker-row', { hasText: 'Points' }).tap();
      assert.deepEqual([await hand(page), await writes()], ['field:0', false], 'a pick rests on its face and opens no keyboard (Issue #2143)');
      assert.deepEqual(await small(), []);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const [cards, side] = await Promise.all([page.locator('.wf-cards').boundingBox(), page.locator('.wf-side').boundingBox()]);
      assert.ok(side.y > cards.y + cards.height, 'Runs and Script follow the cards');
      const step = await page.locator('.wf-step').boundingBox();
      for (const face of await page.locator('.wf-step .picker-face').all()) {
        const b = await face.boundingBox();
        assert.ok(b.x >= step.x && b.x + b.width <= step.x + step.width, 'a picker stays inside its step');
      }
      const paint = await page.locator('.wf-say').evaluate((n) => [getComputedStyle(n).color, getComputedStyle(document.body).backgroundColor]);
      assert.notEqual(paint[0], paint[1]);
      await page.close();
    });
  }
}
