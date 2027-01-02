'use strict';
(function (root) {
  const TRIGGERS = [
    ['entity-created', 'plus', 'A record is created'],
    ['field-updated', 'square-pen', 'A field changes'],
    ['state-changed', 'refresh-cw', 'A status moves'],
    ['schedule', 'clock', 'On a schedule'],
    ['webhook-inbound', 'link', 'Another tool posts here'],
    ['listener-changed', 'activity', 'A list elsewhere changes'],
  ];
  const STEPS = [
    ['This record', [['set-field', 'square-pen', 'Set a field'], ['add-comment', 'message-square', 'Add a comment'], ['append-doc', 'file-text', 'Append to a document']]],
    ['Another table', [['upsert-row', 'table', 'Create or update a record']]],
    ['Outside weave', [['http-request', 'send', 'Call an API'], ['webhook', 'link', 'Post to a webhook']]],
  ];
  const MAILS = [
    ['every-run', 'Every run', 'One email for the whole run, never one per record'],
    ['failed', 'When it fails', ''],
    ['turned-off', 'When it is turned off', ''],
  ];
  const KINDS = {
    date: { icon: 'calendar', label: 'Date' },
    daterange: { icon: 'calendar', label: 'Date range' },
    workflow: { icon: 'refresh-cw', label: 'Workflow' },
    select: { icon: 'list', label: 'Single select' },
    multiselect: { icon: 'list-checks', label: 'Multi select' },
    toggle: { icon: 'square-check', label: 'Toggle' },
    checkbox: { icon: 'square-check', label: 'Checkbox' },
  };
  const DATE_WORDS = ['Before today', 'Today', 'Next 7 days', 'Later', 'Over 30 days ago', 'No date'];
  const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
  const WEEK = [1, 2, 3, 4, 5, 6, 0];
  const WEEKDAYS = '1,2,3,4,5';
  const EVERY_DAY = '0,1,2,3,4,5,6';
  const RECORD_TRIGGERS = ['entity-created', 'field-updated', 'state-changed'];
  const OUTSIDE = ['webhook-inbound', 'listener-changed'];
  const RECORD_STEPS = ['set-field', 'add-comment', 'append-doc', 'webhook'];
  const NAMED_RECORD_STEPS = ['set-field', 'add-comment'];
  const UNSET = new Set(['formula', 'rollup', 'lookup', 'view', 'document', 'attachments', 'avatar', 'key']);
  const IN_SCRIPT = 'A filter written in the Script';

  const fieldOf = (db, name) => (db?.fields ?? []).find((f) => f.name === name) ?? null;
  const isDate = (f) => f?.type === 'date' || f?.type === 'daterange';
  const statuses = (db) => (db?.fields ?? []).filter((f) => f.type === 'workflow');
  const outside = (trigger) => OUTSIDE.includes(trigger?.type);
  const perRecord = (trigger) => RECORD_TRIGGERS.includes(trigger?.type);
  const byHand = (trigger) => perRecord(trigger) || trigger?.type === 'schedule';
  const fold = (v) => (typeof v === 'string' ? v.toLowerCase() : v);
  const same = (a, b) => fold(a) === fold(b);
  const blankText = (v) => !String(v ?? '').trim();
  const noAddress = (url, form = /^https?:\/\/[^/?#]+/i) => !form.test(String(url ?? '').trim());
  const blankAddress = (url) => !noAddress(url, /^(https?:\/\/)?$/i);

  const needsRecord = (trigger, type) => outside(trigger) && RECORD_STEPS.includes(type) && !(trigger.record && NAMED_RECORD_STEPS.includes(type));

  const mailAlone = (trigger) => !outside(trigger) || !!trigger.record;

  function linkedTable(tables, names) {
    const hits = tables.filter((t) => names.includes(t.name));
    return hits.length === 1 ? hits[0].qualified : null;
  }

  function parseSchedule(cron) {
    const m = /^(\d{1,2}) (\d{1,2}) \* \*(?: (\S+))?$/.exec(String(cron ?? '').trim());
    if (!m || +m[1] > 59 || +m[2] > 23) return null;
    const days = new Set();
    for (const part of m[3] === undefined ? [] : m[3] === '*' ? ['0-6'] : m[3].split(',')) {
      const r = /^([0-7])(?:-([0-7]))?$/.exec(part);
      if (!r) return null;
      for (let d = +r[1]; d <= +(r[2] ?? r[1]); d++) days.add(d % 7);
    }
    return { days: [...days].sort(), time: `${m[2].padStart(2, '0')}:${m[1].padStart(2, '0')}` };
  }
  function cronOf(days, time) {
    const [h, m] = time.split(':').map(Number);
    const list = [...days].sort().join(',');
    return `${m} ${h} * * ${list === WEEKDAYS ? '1-5' : list === EVERY_DAY ? '*' : list}`.trim();
  }
  function daysSay(days) {
    const list = [...days].sort().join(',');
    if (list === WEEKDAYS) return 'Weekdays';
    if (list === EVERY_DAY) return 'Every day';
    if (list === '0,6') return 'Weekends';
    if (days.length === 1) return DAYS[days[0]];
    return WEEK.filter((d) => days.includes(d)).map((d) => DAY[d]).join(', ') || 'No day';
  }
  function clockSay(time) {
    const [h, m] = time.split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  }
  const zoneSay = (zone) => String(zone ?? 'UTC').split('/').pop().replace(/_/g, ' ');
  const inZone = (at, zone, parts) => new Intl.DateTimeFormat('en-US', { timeZone: zone ?? undefined, ...parts }).format(new Date(at)).replace(/\u202f/g, ' ');
  const CLOCK = { hour: 'numeric', minute: '2-digit' };
  const momentSay = (at, zone) => inZone(at, zone, { weekday: 'short', month: 'short', day: 'numeric', ...CLOCK });

  function choices(f) {
    if (isDate(f)) return DATE_WORDS.map((name) => ({ name, value: name.toLowerCase(), hue: 'slate' }));
    if (f.type === 'toggle') return [{ name: f.on ?? 'On', value: true, category: 'done' }, { name: f.off ?? 'Off', value: false, category: 'not-started' }];
    if (f.type === 'checkbox') return [{ name: 'Checked', value: true, hue: 'slate' }, { name: 'Unchecked', value: false, hue: 'slate' }];
    if (f.type === 'workflow') return (f.states ?? []).map((s) => ({ ...s, value: s.name }));
    return (f.optionsFull ?? (f.options ?? []).map((name) => ({ name }))).map((o) => ({ ...o, hue: o.hue || 'slate', value: o.name }));
  }
  const conditionFields = (db) => (db?.fields ?? []).filter((f) => Object.hasOwn(KINDS, f.type));
  const openGroups = (db) => [conditionFields(db).find(isDate), statuses(db)[0]].filter(Boolean).map((f) => f.name);

  const termsOf = (where) => (!Array.isArray(where) ? [] : typeof where[0] === 'string' ? [where] : where);
  function conditions(where, db) {
    if (where == null) return [];
    if (!Array.isArray(where)) return [{ at: null, say: IN_SCRIPT }];
    const seen = new Set();
    return termsOf(where).map((term, at) => {
      if (!Array.isArray(term) || typeof term[0] !== 'string') return { at, say: IN_SCRIPT };
      const [field, op, value] = term;
      const f = fieldOf(db, field);
      if (f && Object.hasOwn(KINDS, f.type) && !seen.has(field) && (op === 'in' || op === '=')) {
        seen.add(field);
        return { at, field, values: [].concat(value) };
      }
      return { at, say: [field, op, ...(value === undefined ? [] : [[].concat(value).join(', ')])].join(' ') };
    });
  }
  function setChoice(where, field, value, on) {
    const list = termsOf(where);
    const at = list.findIndex((t) => Array.isArray(t) && t[0] === field && (t[1] === 'in' || t[1] === '='));
    const held = at < 0 ? [] : [].concat(list[at][2]);
    const kept = held.filter((v) => !same(v, value));
    const values = !on ? kept : kept.length === held.length ? [...held, value] : held;
    const next = at < 0 ? [...list, [field, 'in', values]] : list.map((t, i) => (i === at ? [field, 'in', values] : t));
    const left = next.filter((t) => !(Array.isArray(t) && t[0] === field && t[1] === 'in' && !t[2].length));
    return left.length ? left : undefined;
  }
  function dropTerm(where, at) {
    const left = termsOf(where).filter((_, i) => i !== at);
    return left.length ? left : undefined;
  }

  const settable = (db) => (db?.fields ?? []).filter((f) => !UNSET.has(f.type) && !f.computed && !f.readOnly);
  const watchable = (db) => settable(db).filter((f) => f.type !== 'relation' && f.type !== 'workflow');
  const tokens = (db) => ['Name', conditionFields(db).find(isDate)?.name, statuses(db)[0]?.name, 'Today'].filter(Boolean);
  function startValue(f) {
    if (isDate(f)) return '{{Today:iso}}';
    if (!Object.hasOwn(KINDS, f.type)) return '';
    const list = choices(f);
    const first = (f.type === 'workflow' ? list[1] ?? list[0] : list[0])?.value ?? null;
    return f.type === 'multiselect' && first != null ? [first] : first;
  }
  function newStep(type, db, tables, trigger = null) {
    if (type === 'set-field') {
      const f = statuses(db)[0] ?? settable(db)[0];
      return { type, field: f?.name ?? null, value: f ? startValue(f) : null };
    }
    if (type === 'add-comment' || type === 'append-doc') return { type, text: '' };
    if (type === 'upsert-row') return upsertInto((tables ?? []).find((t) => t.id !== db?.id && !t.system) ?? null, db, trigger);
    if (type === 'http-request') return { type, method: 'POST', url: 'https://' };
    return { type, url: 'https://' };
  }
  const KEYS = ['text', 'number', 'url', 'email'];
  const nameOf = (db) => (db?.fields ?? []).find((f) => f.role === 'name') ?? null;
  const keyFields = (db) => (db?.fields ?? []).filter((f) => KEYS.includes(f.type));
  function upsertInto(target, db, trigger, key = nameOf(target)?.name ?? null) {
    const sent = trigger?.type === 'webhook-inbound' && !trigger.items ? 'trigger.body.id' : 'trigger.item.id';
    const from = outside(trigger) ? sent : `row.${fieldOf(db, key)?.name ?? nameOf(db)?.name ?? 'Name'}`;
    return { type: 'upsert-row', table: target?.qualified ?? null, key, fields: key ? { [key]: from } : {} };
  }

  function pickTrigger(spec, type, db, { zone = 'UTC' } = {}) {
    const trigger = { type };
    const status = statuses(db);
    if (type === 'state-changed' && status.length === 1) trigger.field = status[0].name;
    if (type === 'schedule') Object.assign(trigger, { cron: '0 8 * * 1-5', zone });
    const actions = (spec.actions ?? []).filter((a) => !needsRecord(trigger, a.type));
    return { ...spec, trigger, actions };
  }
  function moveTable(spec, db) {
    const has = (name) => fieldOf(db, name);
    const trigger = spec.trigger ? { ...spec.trigger } : null;
    if (trigger?.field && !has(trigger.field)) { delete trigger.field; delete trigger.toState; }
    if (trigger?.toState && !has(trigger.field)?.states?.some((s) => s.name === trigger.toState)) delete trigger.toState;
    if (Array.isArray(trigger?.where)) {
      const left = termsOf(trigger.where).map((term) => {
        const f = has(term?.[0]);
        if (!f) return null;
        if (!Object.hasOwn(KINDS, f.type) || isDate(f) || !['in', '='].includes(term[1])) return term;
        const values = [].concat(term[2]).filter((v) => choices(f).some((c) => same(c.value, v)));
        return values.length ? [f.name, 'in', values] : null;
      }).filter(Boolean);
      if (left.length) trigger.where = left; else delete trigger.where;
    }
    const actions = (spec.actions ?? []).filter((a) => a.type !== 'set-field' || has(a.field));
    return { ...spec, table: db.qualified, trigger, actions };
  }
  function setMail(spec, key, on, to) {
    const held = spec.email?.on ?? [];
    const list = MAILS.map(([k]) => k).filter((k) => (k === key ? on : held.includes(k)));
    const { email, ...rest } = spec;
    return list.length ? { ...rest, email: { to: email?.to?.length ? email.to : to, on: list } } : rest;
  }

  function stepGap(a, n) {
    if (a.type === 'add-comment' || a.type === 'append-doc') return blankText(a.text) ? `Write the text of step ${n}` : '';
    if (a.type === 'webhook' || a.type === 'http-request') {
      if (noAddress(a.url)) return blankAddress(a.url) ? `Add the address of step ${n}` : `Add an http(s) address for step ${n}`;
      return a.type === 'http-request' && /^[^/]*\/\/[^/?#]*\{\{/.test(a.url) ? `Write out the host of step ${n}` : '';
    }
    if (a.type === 'upsert-row') return !a.table ? `Pick the table of step ${n}` : !a.key ? `Pick what step ${n} matches on` : '';
    if (a.type === 'set-field') return a.field ? '' : `Pick the field of step ${n}`;
    return '';
  }
  function missing(spec, db, { mail = true } = {}) {
    const t = spec.trigger;
    if (!spec.table) return 'Pick the table it watches';
    if (!t?.type) return 'Pick what starts it';
    if (t.type === 'state-changed' && !t.field) return 'Pick the status to watch';
    if (t.type === 'field-updated' && !t.field) return 'Pick the field to watch';
    if (t.type === 'schedule' && parseSchedule(t.cron)?.days.length === 0) return 'Pick a day';
    if (t.type === 'listener-changed') {
      if (!t.integration) return 'Pick the connection to read';
      if (noAddress(t.url, /^https:\/\/[^/?#{]+([/?#]|$)/i)) return blankAddress(t.url) ? 'Add the address of the list' : 'Add an https address for the list';
      if (blankText(t.key)) return 'Name the id in each item';
    }
    const actions = spec.actions ?? [];
    const alone = mail && mailAlone(t);
    if (!actions.length && !(alone && spec.email?.on?.includes('every-run'))) return alone ? 'Add a step, or an email on every run' : 'Add a step';
    return actions.map((a, i) => stepGap(a, i + 1)).find(Boolean) ?? '';
  }

  const triggerOf = (type) => TRIGGERS.find(([k]) => k === type) ?? null;
  const stepOf = (type) => STEPS.flatMap(([, list]) => list).find(([k]) => k === type) ?? null;
  function whenSay(t) {
    if (!t?.type) return 'Pick a trigger';
    if (t.type === 'field-updated' && t.field) return `${t.field} changes`;
    if (t.type === 'state-changed' && t.field) return `${t.field} moves${t.toState ? ` to ${t.toState}` : ''}`;
    if (t.type === 'schedule') {
      const at = parseSchedule(t.cron);
      return at ? `${daysSay(at.days)}, ${clockSay(at.time)}` : `Cron ${t.cron}`;
    }
    return triggerOf(t.type)?.[2] ?? t.type;
  }
  function recordsSay({ trigger }, count) {
    if (!trigger?.type) return '';
    if (outside(trigger)) return 'What it sends';
    if (perRecord(trigger) && trigger.where == null) return 'Any record';
    return count?.matched == null ? '' : `${count.matched} of ${count.total}`;
  }
  function valueSay(value, f) {
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) return 'empty';
    if (/^\{\{Today(:iso)?\}\}$/.test(value)) return 'today';
    if (typeof value === 'boolean') return f && Object.hasOwn(KINDS, f.type) ? choices(f).find((c) => c.value === value)?.name ?? String(value) : String(value);
    if (Array.isArray(value)) return value.join(', ');
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
  function stepSay(a, db) {
    if (a.type === 'set-field') return `Set ${a.field ?? 'a field'} to ${valueSay(a.value, fieldOf(db, a.field))}`;
    if (a.type === 'append-doc') return `Append to ${a.field ?? docField(db)?.name ?? 'the document'}`;
    if (a.type === 'upsert-row') return a.table ? `Create or update in ${a.table.split('/').pop()}` : 'Create or update a record';
    if (a.type === 'start-run') return 'Start a run';
    if (a.type === 'update-run') return 'Update a run';
    return stepOf(a.type)?.[2] ?? a.type;
  }
  const docFields = (db) => (db?.fields ?? []).filter((f) => f.type === 'document');
  const docField = (db) => docFields(db).find((f) => f.role === 'description') ?? docFields(db)[0] ?? null;
  const thenSay = (actions, db) => (actions.length > 1 ? `${actions.length} steps` : actions.length ? stepSay(actions[0], db) : 'No step');
  function mailSay(email) {
    const on = email?.on ?? [];
    if (!on.length) return 'Off';
    const [first = 'No one', ...more] = email.to ?? [];
    const when = on.includes('every-run') ? 'every run' : on.includes('failed') ? 'if it fails' : 'if turned off';
    return `${first}${more.length ? ` +${more.length}` : ''}, ${when}`;
  }
  const WHY = { 'no-access': 'they cannot open this table', 'no-address': 'they have no email address here', 'no-account': 'they have no account here any more' };
  const NAMES_SHOWN = 3;
  function namesSay(names) {
    const more = names.length - NAMES_SHOWN;
    const list = more > 1 ? [...names.slice(0, NAMES_SHOWN), `${more} others`] : names;
    return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] ?? '';
  }
  const skippedOnly = (run) => !!run?.unsent?.length && run.unsent.every((x) => Object.hasOwn(WHY, x.why));
  function droppedSay(before, after) {
    const gone = before.filter((a) => !after.includes(a));
    const one = gone.length === 1;
    return gone.length ? `Removed ${gone.length} ${one ? 'step that needs' : 'steps that need'} a record: ${namesSay(gone.map((a) => stepOf(a.type)?.[2] ?? a.type))}` : '';
  }
  function unsentSay(unsent, { would = false } = {}) {
    return Object.entries(WHY).map(([why, words]) => {
      const names = (unsent ?? []).filter((x) => x.why === why).map((x) => x.name);
      return names.length ? `${namesSay(names)} ${would ? 'would get no email' : 'did not get the last email'} because ${words}${would ? '' : '.'}` : '';
    }).filter(Boolean).join(' ');
  }
  const SKIPS = { 'cannot open the table this workflow runs on': 'no-access', 'has no email address in weave': 'no-address', 'has no account in this workspace any more': 'no-account' };
  function healthSay(reason) {
    const [, before = '', mail = ''] = /^(?:(.*)\. )?Email was not sent: (.*)$/s.exec(reason ?? '') ?? [];
    const unsent = mail.split('; ').map((said) => {
      const words = Object.keys(SKIPS).find((x) => said.endsWith(` ${x}`));
      return words ? { name: said.slice(0, -words.length - 1), why: SKIPS[words] } : null;
    });
    return unsent.every(Boolean) ? { fault: before, unsent } : { fault: reason ?? '', unsent: null };
  }
  const ended = (text) => (/[.!?]$/.test(text) ? text : `${text}.`);
  const failedAt = (failed) => (failed.step ? `step ${failed.step}` : failed.type === 'email' ? 'Email' : 'the start');
  function statusSay({ enabled, missing: gap, problem, trigger, next, failed }) {
    if (!enabled) return gap ? `Off. ${ended(gap)}` : problem ? `Off. ${ended(problem)}` : 'Off. Ready to turn on.';
    if (problem) return `On, but not running. ${ended(gap || problem)}`;
    if (gap) return `On with the last complete rule. ${ended(gap)}`;
    if (failed) return `On. The last run failed at ${failedAt(failed)}.`;
    return next ? `On. Next run ${momentSay(next, trigger?.zone)}.` : 'On.';
  }

  function runSay(run, db, { now = new Date(), zone = null } = {}) {
    const at = new Date(run.at);
    const day = (d) => inZone(d, zone, { year: 'numeric', month: 'numeric', day: 'numeric' });
    const when = Math.abs(now - at) < 60_000 ? 'Just now' : day(at) === day(now) ? `Today, ${inZone(at, zone, CLOCK)}` : momentSay(at, zone);
    const { count = 0, sample = [] } = run.records ?? {};
    const term = db?.term ?? { singular: 'record', plural: 'records' };
    const what = count === 1 && sample[0] ? `#${sample[0].publicId} ${sample[0].name}` : count ? `${count} ${count === 1 ? term.singular : term.plural} matched` : `No ${term.singular} matched`;
    const failure = run.failed && (run.outcome === 'failed' || !skippedOnly(run)) ? `${run.failed.step ? `Step ${run.failed.step}` : run.failed.type === 'email' ? 'Email' : 'Not started'}: ${run.failed.error}` : '';
    const skipped = run.outcome !== 'failed' && skippedOnly(run);
    const mail = { sent: 'Email sent', failed: skipped ? `Not emailed: ${namesSay(run.unsent.map((x) => x.name))}` : 'Email not sent', pending: 'Email on its way' }[run.email] ?? '';
    const icon = run.outcome === 'failed' || (run.email === 'failed' && !skipped) ? 'circle-alert' : run.outcome === 'waiting' ? 'clock' : 'check';
    return { icon, at: when, what, more: failure || (run.outcome === 'waiting' ? 'Waiting to send again' : mail) };
  }

  const PARTS = ['table', 'trigger', 'actions', 'email'];
  const partsOf = (spec) => Object.fromEntries(PARTS.filter((k) => spec?.[k] != null).map((k) => [k, spec[k]]));
  const scriptText = (spec) => JSON.stringify(partsOf(spec), null, 2);

  root.weaveWorkflowForm = {
    TRIGGERS, STEPS, MAILS, KINDS, DAY, WEEK,
    fieldOf, isDate, statuses, outside, perRecord, byHand, needsRecord, watchable, same, triggerOf, stepOf, docField, docFields, keyFields, upsertInto, linkedTable,
    parseSchedule, cronOf, daysSay, clockSay, zoneSay, momentSay,
    choices, conditionFields, openGroups, conditions, setChoice, dropTerm, mailAlone,
    settable, tokens, startValue, newStep, pickTrigger, moveTable, setMail,
    missing, whenSay, recordsSay, valueSay, stepSay, thenSay, mailSay, droppedSay, unsentSay, skippedOnly, healthSay, statusSay, runSay, partsOf, scriptText,
  };
})(globalThis);
