import test from 'node:test';
import assert from 'node:assert/strict';
await import('../public/workflow-form-core.js');
const W = globalThis.weaveWorkflowForm;

const states = (list) => list.map(([name, category]) => ({ name, category }));
const TASKS = {
  id: 't1', name: 'Tasks', qualified: 'Backlog/Tasks', term: { singular: 'task', plural: 'tasks' },
  fields: [
    { name: 'Name', type: 'text', role: 'name' },
    { name: 'Due', type: 'date' },
    { name: 'State', type: 'workflow', states: states([['Open', 'not-started'], ['In Progress', 'in-progress'], ['Done', 'done']]) },
    { name: 'Tags', type: 'multiselect', optionsFull: [{ name: 'agent', hue: 'blue' }, { name: 'chore' }] },
    { name: 'Blocked', type: 'toggle', on: 'Yes', off: 'No' },
    { name: 'Billable', type: 'checkbox' },
    { name: 'Points', type: 'number' },
    { name: 'Total', type: 'formula' },
    { name: 'Done on', type: 'date' },
    { name: 'Description', type: 'document', role: 'description' },
  ],
};
const PURCHASES = {
  id: 't2', name: 'Purchases', qualified: 'Purchasing/Purchases', term: { singular: 'purchase', plural: 'purchases' },
  fields: [
    { name: 'Name', type: 'text', role: 'name' },
    { name: 'State', type: 'workflow', states: states([['Asked', 'not-started'], ['Done', 'done']]) },
    { name: 'Approval', type: 'workflow', states: states([['Asked', 'not-started'], ['Approved', 'done']]) },
  ],
};
const TABLES = [TASKS, PURCHASES];
const blank = () => ({ table: 'Backlog/Tasks', trigger: null, actions: [] });
const daily = { type: 'schedule', cron: '0 8 * * 1-5', zone: 'America/Los_Angeles' };
const mail = (...on) => ({ to: ['Kara'], on });

test('a schedule reads as days and a time, and writes back the same cron; any other cron stays custom', () => {
  assert.deepEqual(W.parseSchedule('0 8 * * 1-5'), { days: [1, 2, 3, 4, 5], time: '08:00' });
  assert.deepEqual(W.parseSchedule('30 17 * * *'), { days: [0, 1, 2, 3, 4, 5, 6], time: '17:30' });
  assert.deepEqual(W.parseSchedule('5 9 * * 1,3,7'), { days: [0, 1, 3], time: '09:05' });
  assert.deepEqual(W.parseSchedule('0 8 * *'), { days: [], time: '08:00' }, 'a draft with no day picked keeps its time');
  for (const cron of ['*/15 * * * *', '0 8 1 * *', '0 8,17 * * 1', '0 8 * 6 1', '', null]) assert.equal(W.parseSchedule(cron), null, String(cron));
  for (const cron of ['0 8 * * 1-5', '30 17 * * *', '0 8 * *', '0 9 * * 0,6']) {
    const { days, time } = W.parseSchedule(cron);
    assert.equal(W.cronOf(days, time), cron);
  }
  assert.equal(W.cronOf([5, 1], '08:00'), '0 8 * * 1,5');
});

test('the days and the clock read the way a person says them', () => {
  assert.equal(W.daysSay([1, 2, 3, 4, 5]), 'Weekdays');
  assert.equal(W.daysSay([0, 1, 2, 3, 4, 5, 6]), 'Every day');
  assert.equal(W.daysSay([0, 6]), 'Weekends');
  assert.equal(W.daysSay([1]), 'Mondays');
  assert.equal(W.daysSay([0, 1, 3]), 'Mon, Wed, Sun', 'the week starts on Monday');
  assert.equal(W.daysSay([]), 'No day');
  assert.deepEqual(['08:00', '00:05', '12:30', '17:00'].map(W.clockSay), ['8:00 AM', '12:05 AM', '12:30 PM', '5:00 PM']);
  assert.equal(W.momentSay('2026-12-24T16:00:00Z', 'America/Los_Angeles'), 'Thu, Dec 24, 8:00 AM');
  assert.equal(W.zoneSay('America/Los_Angeles'), 'Los Angeles');
  assert.equal(W.zoneSay('UTC'), 'UTC');
});

test('picking a trigger sets what it can and leaves the rest to ask', () => {
  const at = { zone: 'America/Los_Angeles' };
  assert.deepEqual(W.pickTrigger(blank(), 'state-changed', TASKS, at).trigger, { type: 'state-changed', field: 'State' }, 'one status needs no question');
  assert.deepEqual(W.pickTrigger(blank(), 'state-changed', PURCHASES, at).trigger, { type: 'state-changed' }, 'two statuses do');
  assert.deepEqual(W.pickTrigger(blank(), 'schedule', TASKS, at).trigger, daily);
  const steps = [{ type: 'set-field', field: 'State', value: 'Done' }, { type: 'http-request', url: 'https://a.example' }, { type: 'webhook', url: 'https://a.example' }];
  assert.deepEqual(W.pickTrigger({ ...blank(), actions: steps }, 'webhook-inbound', TASKS, at).actions, [steps[1]], 'a step that needs a record goes');
  assert.deepEqual(W.pickTrigger({ ...blank(), actions: steps }, 'entity-created', TASKS, at).actions, steps);
  assert.equal(W.pickTrigger({ ...blank(), trigger: { ...daily, where: [['Due', 'in', ['today']]] } }, 'entity-created', TASKS, at).trigger.where, undefined);
});

test('a trigger that takes steps away names them as the page does (Issue #2201)', () => {
  const step = (type) => ({ type });
  const say = (...types) => { const actions = types.map(step); return W.droppedSay(actions, W.pickTrigger({ ...blank(), actions }, 'webhook-inbound', TASKS).actions); };
  assert.equal(say('add-comment'), 'Removed 1 step that needs a record: Add a comment');
  assert.equal(say('set-field', 'http-request', 'append-doc'), 'Removed 2 steps that need a record: Set a field and Append to a document');
  assert.equal(say('http-request', 'upsert-row'), '');
  assert.equal(say(), '');
});

test('a workflow linked to one table starts there; a name two spaces share is asked for', () => {
  assert.equal(W.linkedTable(TABLES, ['Tasks']), 'Backlog/Tasks');
  assert.equal(W.linkedTable(TABLES, []), null);
  assert.equal(W.linkedTable(TABLES, ['Gone']), null);
  assert.equal(W.linkedTable([...TABLES, { name: 'Tasks', qualified: 'Home/Tasks' }], ['Tasks']), null);
  assert.equal(W.linkedTable(TABLES, ['Tasks', 'Purchases']), null);
});

test('conditions read as chips per field; a term the form cannot draw keeps its words and its place', () => {
  const where = [['Due', 'in', ['before today', 'Today']], ['State', '=', 'Open'], ['Points', '>', 3], ['Due', 'not-empty'], ['Blocked', 'in', [true]]];
  assert.deepEqual(W.conditions(where, TASKS), [
    { at: 0, field: 'Due', values: ['before today', 'Today'] },
    { at: 1, field: 'State', values: ['Open'] },
    { at: 2, say: 'Points > 3' },
    { at: 3, say: 'Due not-empty' },
    { at: 4, field: 'Blocked', values: [true] },
  ]);
  assert.deepEqual(W.conditions({ or: [['State', '=', 'Open']] }, TASKS), [{ at: null, say: 'A filter written in the Script' }]);
  assert.deepEqual(W.conditions(undefined, TASKS), []);
  assert.deepEqual(W.conditions(['Due', '=', 'today'], TASKS), [{ at: 0, field: 'Due', values: ['today'] }], 'one condition may stand without a list around it');
  assert.deepEqual(W.setChoice(['Due', '=', 'today'], 'State', 'Open', true), [['Due', '=', 'today'], ['State', 'in', ['Open']]]);
  assert.equal(W.dropTerm(['Points', '>', 3], 0), undefined);
  assert.deepEqual(W.conditions([['Gone', 'in', ['x']]], TASKS), [{ at: 0, say: 'Gone in x' }], 'a field that is not there is still shown');
});

test('a chip writes one term, the last chip off takes the term out, and other terms never move', () => {
  const start = [['Points', '>', 3]];
  const one = W.setChoice(start, 'Due', 'today', true);
  assert.deepEqual(one, [['Points', '>', 3], ['Due', 'in', ['today']]]);
  const two = W.setChoice(one, 'Due', 'before today', true);
  assert.deepEqual(two[1], ['Due', 'in', ['today', 'before today']]);
  assert.deepEqual(W.setChoice(two, 'Due', 'today', false)[1], ['Due', 'in', ['before today']]);
  assert.deepEqual(W.setChoice(one, 'Due', 'today', false), start);
  assert.equal(W.setChoice([['Due', 'in', ['today']]], 'Due', 'today', false), undefined, 'no condition leaves no where');
  assert.deepEqual(W.setChoice([['State', '=', 'Open']], 'State', 'Done', true), [['State', 'in', ['Open', 'Done']]], 'an equals grows into a list');
  assert.deepEqual(W.setChoice([['Due', 'in', ['Today']]], 'Due', 'today', true), [['Due', 'in', ['Today']]], 'a date word is one word in any case');
  assert.deepEqual(start, [['Points', '>', 3]], 'the rule it was given is not changed');
  assert.deepEqual(W.dropTerm(two, 0), [two[1]]);
  assert.equal(W.dropTerm(start, 0), undefined);
});

test('every field a condition can name offers its own words', () => {
  const field = (name) => TASKS.fields.find((f) => f.name === name);
  assert.deepEqual(W.conditionFields(TASKS).map((f) => f.name), ['Due', 'State', 'Tags', 'Blocked', 'Billable', 'Done on']);
  assert.deepEqual(W.choices(field('Due')).map((c) => [c.name, c.value]), [['Before today', 'before today'], ['Today', 'today'], ['Next 7 days', 'next 7 days'], ['Later', 'later'], ['Over 30 days ago', 'over 30 days ago'], ['No date', 'no date']]);
  assert.deepEqual(W.choices(field('State')).map((c) => [c.name, c.category]), [['Open', 'not-started'], ['In Progress', 'in-progress'], ['Done', 'done']]);
  assert.deepEqual(W.choices(field('Blocked')).map((c) => [c.name, c.value]), [['Yes', true], ['No', false]]);
  assert.deepEqual(W.choices(field('Billable')).map((c) => [c.name, c.value]), [['Checked', true], ['Unchecked', false]]);
  assert.deepEqual(W.choices(field('Tags')).map((c) => c.hue), ['blue', 'slate']);
  assert.deepEqual(W.openGroups(TASKS), ['Due', 'State'], 'a schedule opens with the first date and the first status');
  assert.deepEqual(W.openGroups(PURCHASES), ['State']);
});

test('what is missing is asked in order, and a rule with nothing missing is ready', () => {
  const say = (spec, db = TASKS) => W.missing({ ...blank(), ...spec }, db);
  assert.equal(say({ table: null }, null), 'Pick the table it watches');
  assert.equal(say({}), 'Pick what starts it');
  assert.equal(say({ trigger: { type: 'state-changed' } }, PURCHASES), 'Pick the status to watch');
  assert.equal(say({ trigger: { type: 'field-updated' } }), 'Pick the field to watch');
  assert.equal(say({ trigger: { ...daily, cron: '0 8 * *' } }), 'Pick a day');
  assert.equal(say({ trigger: { type: 'listener-changed' } }), 'Pick the connection to read');
  assert.equal(say({ trigger: { type: 'listener-changed', integration: 'Acme' } }), 'Add the address of the list');
  assert.equal(say({ trigger: { type: 'listener-changed', integration: 'Acme', url: 'https://a.example/v1' } }), 'Name the id in each item');
  assert.equal(say({ trigger: daily }), 'Add a step, or an email on every run');
  assert.equal(W.missing({ ...blank(), trigger: daily }, TASKS, { mail: false }), 'Add a step', 'a server that cannot email does not offer to');
  assert.equal(say({ trigger: daily, email: mail('failed') }), 'Add a step, or an email on every run', 'an email on failure is not a reason to run');
  assert.equal(say({ trigger: daily, email: mail('every-run') }), '');
  assert.equal(say({ trigger: { type: 'webhook-inbound' }, email: mail('every-run') }), 'Add a step', 'with no record to list, an email alone is no reason to run');
  assert.equal(say({ trigger: { type: 'webhook-inbound', record: 'id' }, email: mail('every-run') }), '');
  assert.equal(say({ trigger: daily, actions: [{ type: 'add-comment', text: ' ' }] }), 'Write the text of step 1');
  assert.equal(say({ trigger: daily, actions: [{ type: 'set-field', field: 'State', value: null }, { type: 'webhook', url: 'https://' }] }), 'Add the address of step 2');
  assert.equal(say({ trigger: daily, actions: [{ type: 'upsert-row', table: null }] }), 'Pick the table of step 1');
  assert.equal(say({ trigger: daily, actions: [{ type: 'set-field', field: 'State', value: 'Done' }] }), '');
});

test('an address counts once it has http(s) and a host, and a list needs https (Issue #2142)', () => {
  const say = (trigger, ...actions) => W.missing({ ...blank(), trigger, actions }, TASKS);
  for (const type of ['webhook', 'http-request']) {
    for (const url of ['example.com/hook', 'ftp://example.com/hook', 'https:///hook', 'http://?x=1']) assert.equal(say(daily, { type, url }), 'Add an http(s) address for step 1', `${type} ${url}`);
    for (const url of ['', ' ', 'https://', 'http://', undefined]) assert.equal(say(daily, { type, url }), 'Add the address of step 1', `${type} ${url}`);
    for (const url of ['https://example.com/hook', ' HTTP://example.com ', 'https://example.com/{{Name}}?q={{Name}}']) assert.equal(say(daily, { type, url }), '', `${type} ${url}`);
  }
  for (const url of ['https://{{Host}}/x', 'https://api.{{Host}}']) {
    assert.equal(say(daily, { type: 'http-request', url }), 'Write out the host of step 1', url);
    assert.equal(say(daily, { type: 'webhook', url }), '', 'the server takes a placeholder there');
  }
  const list = (url) => say({ type: 'listener-changed', integration: 'Acme', url, key: 'id' }, { type: 'http-request', url: 'https://a.example' });
  for (const url of ['a.example/v1', 'http://a.example/v1', 'ftp://a.example']) assert.equal(list(url), 'Add an https address for the list', url);
  for (const url of [undefined, 'https://']) assert.equal(list(url), 'Add the address of the list', String(url));
  assert.equal(list('https://a.example/v1'), '');
});

test('each part says itself on one line', () => {
  assert.equal(W.whenSay(null), 'Pick a trigger');
  assert.equal(W.whenSay({ type: 'entity-created' }), 'A record is created');
  assert.equal(W.whenSay({ type: 'field-updated' }), 'A field changes');
  assert.equal(W.whenSay({ type: 'field-updated', field: 'Due' }), 'Due changes');
  assert.equal(W.whenSay({ type: 'state-changed', field: 'State', toState: 'Done' }), 'State moves to Done');
  assert.equal(W.whenSay(daily), 'Weekdays, 8:00 AM');
  assert.equal(W.whenSay({ type: 'schedule', cron: '*/15 * * * *', zone: 'UTC' }), 'Cron */15 * * * *');
  assert.equal(W.recordsSay({ trigger: null }, null), '');
  assert.equal(W.recordsSay({ trigger: { type: 'webhook-inbound' } }, null), 'What it sends');
  assert.equal(W.recordsSay({ trigger: { type: 'entity-created' } }, { matched: 14, total: 14 }), 'Any record');
  assert.equal(W.recordsSay({ trigger: daily }, { matched: 5, total: 14 }), '5 of 14');
  assert.equal(W.recordsSay({ trigger: daily }, null), '');
  assert.equal(W.thenSay([], TASKS), 'No step');
  assert.equal(W.thenSay([{ type: 'webhook' }, { type: 'webhook' }], TASKS), '2 steps');
  const step = (a) => W.stepSay(a, TASKS);
  assert.equal(step({ type: 'set-field', field: 'State', value: 'Done' }), 'Set State to Done');
  assert.equal(step({ type: 'set-field', field: 'Done on', value: '{{Today:iso}}' }), 'Set Done on to today');
  assert.equal(step({ type: 'set-field', field: 'Due', value: null }), 'Set Due to empty');
  assert.equal(step({ type: 'set-field', field: 'Blocked', value: true }), 'Set Blocked to Yes');
  assert.equal(step({ type: 'set-field', field: 'Tags', value: ['agent', 'chore'] }), 'Set Tags to agent, chore');
  assert.equal(step({ type: 'append-doc', text: 'x' }), 'Append to Description');
  assert.equal(step({ type: 'upsert-row', table: 'Backlog/Project' }), 'Create or update in Project');
  assert.equal(step({ type: 'start-run', name: 'Review' }), 'Start a run');
  assert.equal(step({ type: 'made-up' }), 'made-up');
  assert.equal(W.mailSay(undefined), 'Off');
  assert.equal(W.mailSay(mail('failed', 'every-run')), 'Kara, every run');
  assert.equal(W.mailSay(mail('failed')), 'Kara, if it fails');
  assert.equal(W.mailSay({ to: ['Kara', 'Ana'], on: ['turned-off'] }), 'Kara +1, if turned off');
});

test('the status line says whether it runs, when next, or what stops it', () => {
  const next = '2026-12-24T16:00:00Z';
  const say = (o) => W.statusSay({ enabled: false, missing: '', problem: null, trigger: daily, next, failed: null, ...o });
  assert.equal(say({ missing: 'Pick what starts it' }), 'Off. Pick what starts it.');
  assert.equal(say({}), 'Off. Ready to turn on.');
  assert.equal(say({ problem: "Unknown state 'Gone'" }), "Off. Unknown state 'Gone'.", 'a problem only the server sees is said as it stands');
  assert.equal(say({ enabled: true }), 'On. Next run Thu, Dec 24, 8:00 AM.');
  assert.equal(say({ enabled: true, trigger: { type: 'entity-created' }, next: null }), 'On.');
  assert.equal(say({ enabled: true, failed: { step: 2, type: 'webhook' } }), 'On. The last run failed at step 2.');
  assert.equal(say({ enabled: true, failed: { step: null, type: 'email' } }), 'On. The last run failed at Email.');
  assert.equal(say({ enabled: true, missing: 'Pick the status to watch' }), 'On with the last complete rule. Pick the status to watch.');
  const gone = "Field 'Notes' not found in table 'Tasks'";
  assert.equal(say({ enabled: true, problem: gone }), `On, but not running. ${gone}.`, 'a saved rule that broke does not run (Issue #2202)');
  assert.equal(say({ enabled: true, problem: gone, missing: 'Add a step' }), 'On, but not running. Add a step.', 'while it is being mended the next thing to do is said');
});

test('a new step comes filled in as far as the table allows', () => {
  assert.deepEqual(W.newStep('set-field', TASKS, TABLES), { type: 'set-field', field: 'State', value: 'In Progress' });
  assert.deepEqual(W.newStep('set-field', { ...TASKS, fields: TASKS.fields.slice(0, 2) }, TABLES), { type: 'set-field', field: 'Name', value: '' });
  assert.deepEqual(W.newStep('add-comment', TASKS, TABLES), { type: 'add-comment', text: '' });
  assert.deepEqual(W.newStep('upsert-row', TASKS, TABLES), { type: 'upsert-row', table: 'Purchasing/Purchases', key: 'Name', fields: { Name: 'row.Name' } });
  assert.deepEqual(W.newStep('http-request', TASKS, TABLES), { type: 'http-request', method: 'POST', url: 'https://' });
  assert.deepEqual(W.newStep('webhook', TASKS, TABLES), { type: 'webhook', url: 'https://' });
  assert.deepEqual(W.settable(TASKS).map((f) => f.name), ['Name', 'Due', 'State', 'Tags', 'Blocked', 'Billable', 'Points', 'Done on'], 'no computed field, no document');
  assert.deepEqual(W.tokens(TASKS), ['Name', 'Due', 'State', 'Today']);
});

test('a trigger with no record takes only the steps that need none', () => {
  const off = (trigger) => W.STEPS.flatMap(([, list]) => list).map(([type]) => type).filter((type) => W.needsRecord(trigger, type));
  assert.deepEqual(off({ type: 'schedule' }), []);
  assert.deepEqual(off({ type: 'listener-changed' }), ['set-field', 'add-comment', 'append-doc', 'webhook']);
  assert.deepEqual(off({ type: 'webhook-inbound' }), ['set-field', 'add-comment', 'append-doc', 'webhook']);
  assert.deepEqual(off({ type: 'webhook-inbound', record: 'id' }), ['append-doc', 'webhook'], 'a hook that names a record can change it');
  assert.deepEqual(W.newStep('upsert-row', TASKS, TABLES, { type: 'listener-changed' }).fields, { Name: 'trigger.item.id' });
  assert.deepEqual(W.newStep('upsert-row', TASKS, TABLES, { type: 'webhook-inbound' }).fields, { Name: 'trigger.body.id' });
  assert.deepEqual(W.newStep('upsert-row', TASKS, TABLES, { type: 'webhook-inbound', items: 'data' }).fields, { Name: 'trigger.item.id' });
});

test('a field can only be watched when a write to it starts a rule', () => {
  const db = { fields: [...TASKS.fields, { name: 'Project', type: 'relation' }, { name: 'Shot', type: 'attachments' }] };
  assert.deepEqual(W.watchable(db).map((f) => f.name), ['Name', 'Due', 'Tags', 'Blocked', 'Billable', 'Points', 'Done on']);
});

test('moving a rule to another table keeps what the table still has and drops the rest', () => {
  const spec = {
    table: 'Backlog/Tasks',
    trigger: { type: 'state-changed', field: 'State', toState: 'In Progress', where: [['Due', 'in', ['today']], ['State', 'in', ['Open', 'Done']]] },
    actions: [{ type: 'set-field', field: 'Done on', value: '{{Today:iso}}' }, { type: 'set-field', field: 'State', value: 'Done' }, { type: 'add-comment', text: 'x' }],
    email: mail('failed'),
  };
  assert.deepEqual(W.moveTable(spec, PURCHASES), {
    table: 'Purchasing/Purchases',
    trigger: { type: 'state-changed', field: 'State', where: [['State', 'in', ['Done']]] },
    actions: [spec.actions[1], spec.actions[2]],
    email: mail('failed'),
  });
});

test('the email part comes and goes with its boxes and never loses its people', () => {
  const on = W.setMail({ ...blank() }, 'every-run', true, ['Kara']);
  assert.deepEqual(on.email, mail('every-run'));
  assert.deepEqual(W.setMail(on, 'failed', true, ['Kara']).email.on, ['every-run', 'failed']);
  assert.equal(W.setMail(on, 'every-run', false, ['Kara']).email, undefined);
  assert.deepEqual(W.setMail({ ...blank(), email: { to: ['Ana'], on: ['failed'] } }, 'turned-off', true, ['Kara']).email.to, ['Ana']);
});

test('a workflow runs by hand on a record trigger or a schedule, and on nothing another tool starts (Issue #2200)', () => {
  assert.deepEqual(W.TRIGGERS.map(([type]) => type).filter((type) => W.byHand({ type })), ['entity-created', 'field-updated', 'state-changed', 'schedule']);
  assert.equal(W.byHand(null), false);
});

test('a run says when it was, what it touched and what stopped it', () => {
  const now = new Date('2026-12-23T22:30:00Z');
  const run = { at: '2026-12-23T15:26:00Z', outcome: 'succeeded', records: { count: 1, sample: [{ id: 'a', publicId: 13, name: 'Agent fish' }] }, failed: null, email: null };
  const say = (r, z = 'America/Los_Angeles') => W.runSay({ ...run, ...r }, TASKS, { now, zone: z });
  assert.deepEqual(say({}), { icon: 'check', at: 'Today, 7:26 AM', what: '#13 Agent fish', more: '' });
  assert.deepEqual(say({ at: '2026-12-21T23:12:00Z', records: { count: 5, sample: [] }, email: 'sent' }), { icon: 'check', at: 'Mon, Dec 21, 3:12 PM', what: '5 tasks matched', more: 'Email sent' });
  assert.equal(say({ at: '2026-12-23T22:29:40Z' }).at, 'Just now');
  assert.equal(say({ records: { count: 0, sample: [] } }).what, 'No task matched');
  assert.deepEqual(say({ outcome: 'failed', failed: { step: 2, type: 'webhook', error: 'POST a.example: HTTP 404' } }).more, 'Step 2: POST a.example: HTTP 404');
  assert.equal(say({ outcome: 'failed', failed: { step: null, type: 'email', error: 'the mail provider answered 401' } }).more, 'Email: the mail provider answered 401');
  assert.deepEqual([say({ outcome: 'waiting' }).icon, say({ outcome: 'waiting' }).more], ['clock', 'Waiting to send again']);
  assert.deepEqual([say({ email: 'failed' }).icon, say({ email: 'failed' }).more], ['circle-alert', 'Email not sent']);
  assert.equal(say({ outcome: 'failed', failed: { step: null, type: null, error: 'The filter broke' } }).more, 'Not started: The filter broke');
});

test('people an email skipped are named with the reason, in one sentence for each reason', () => {
  const say = (unsent, o) => W.unsentSay(unsent, o);
  const who = (why, ...names) => names.map((name) => ({ name, why }));
  assert.equal(say(who('no-access', 'Theo')), 'Theo did not get the last email because they cannot open this table.');
  assert.equal(say(who('no-access', 'Theo', 'Jonas', 'Lena')), 'Theo, Jonas and Lena did not get the last email because they cannot open this table.');
  assert.equal(say(who('no-access', 'A', 'B', 'C', 'D', 'E')), 'A, B, C and 2 others did not get the last email because they cannot open this table.');
  assert.equal(say([...who('no-access', 'Theo'), ...who('no-address', 'Lena')]), 'Theo did not get the last email because they cannot open this table. Lena did not get the last email because they have no email address here.');
  assert.equal(say(who('no-account', 'Ana')), 'Ana did not get the last email because they have no account here any more.');
  assert.equal(say(who('no-access', 'Theo'), { would: true }), 'Theo would get no email because they cannot open this table');
  assert.equal(say([]), '');
  const run = { at: '2026-12-23T15:26:00Z', outcome: 'succeeded', records: { count: 1, sample: [{ id: 'a', publicId: 13, name: 'Agent fish' }] }, failed: { step: null, type: 'email', error: 'x' }, email: 'failed' };
  const seen = (r) => { const { icon, more } = W.runSay({ ...run, ...r }, TASKS, { now: new Date('2026-12-23T22:30:00Z'), zone: 'UTC' }); return [icon, more]; };
  assert.deepEqual(seen({ unsent: who('no-access', 'Theo', 'Jonas') }), ['check', 'Not emailed: Theo and Jonas']);
  assert.deepEqual(seen({ unsent: [...who('no-access', 'Theo'), ...who('error', 'Maya')] }), ['circle-alert', 'Email: x'], 'an email that could not be sent is still a fault');
  assert.deepEqual(seen({ outcome: 'failed', failed: { step: 2, type: 'webhook', error: 'HTTP 404' }, unsent: who('no-access', 'Theo') }), ['circle-alert', 'Step 2: HTTP 404']);
  assert.deepEqual([W.skippedOnly({ unsent: who('no-access', 'Theo') }), W.skippedOnly({ unsent: who('error', 'Theo') }), W.skippedOnly({})], [true, false, false]);
});

test('a Health Reason gives up the people an email skipped and keeps every other fault', () => {
  const said = (reason) => { const { fault, unsent } = W.healthSay(reason); return [fault, unsent]; };
  const theo = [{ name: 'Theo', why: 'no-access' }];
  const skip = 'Email was not sent: Theo cannot open the table this workflow runs on';
  assert.deepEqual(said(skip), ['', theo]);
  assert.deepEqual(said(`${skip}; Lena has no email address in weave; Ana has no account in this workspace any more`), ['', [...theo, { name: 'Lena', why: 'no-address' }, { name: 'Ana', why: 'no-account' }]]);
  assert.deepEqual(said(`POST a.example: HTTP 404. ${skip}`), ['POST a.example: HTTP 404', theo]);
  for (const fault of ['refused: bad signature', 'Email was not sent: the mail provider answered 401', `${skip}; Maya: the mail provider answered 401`]) assert.deepEqual(said(fault), [fault, null], fault);
  assert.deepEqual(said(null), ['', null]);
});

test('the Script shown is the rule with its parts in order and no empty ones', () => {
  assert.equal(W.scriptText({ actions: [], email: undefined, trigger: { type: 'entity-created' }, table: 'Backlog/Tasks' }), JSON.stringify({ table: 'Backlog/Tasks', trigger: { type: 'entity-created' }, actions: [] }, null, 2));
});

test('an email alone is enough for a record trigger, a schedule, or a post that names a record (Issue #2145)', () => {
  assert.deepEqual(W.TRIGGERS.map(([type]) => type).filter((type) => W.mailAlone({ type })), ['entity-created', 'field-updated', 'state-changed', 'schedule']);
  assert.equal(W.mailAlone({ type: 'webhook-inbound', record: 'id' }), true);
});
