'use strict';

const repeatCore = globalThis.weaveRepeatCore;
const repeatDayIn = (zone) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const repeatDaySay = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
const repeatLine = (label, control, note = null) => el('label', { class: 'repeat-line' }, el('span', { class: 'repeat-label' }, label), control, note ? el('small', { class: 'repeat-note' }, note) : null);
const repeatGroup = (label, control, note = null) => el('div', { class: 'repeat-line', role: 'group', 'aria-label': label }, el('span', { class: 'repeat-label', 'aria-hidden': 'true' }, label), control, note ? el('small', { class: 'repeat-note' }, note) : null);

function repeatSeg(options, value, key, onPick) {
  const seg = segCtl(options, value, (id) => { mark(id); onPick(id); });
  const buttons = [...seg.querySelectorAll('.seg-opt')];
  const mark = (id) => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i].id === id)));
  buttons.forEach((b, i) => { b.dataset.k = `${key}:${options[i].id}`; b.disabled = !!options[i].disabled; });
  mark(value);
  return seg;
}

function repeatZones(current) {
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch {}
  return [...new Set([current, LOCAL_ZONE, 'UTC', ...zones])].map((id) => ({ id, label: id.replaceAll('_', ' ') }));
}

function repeatSettingsTray(db) {
  const table = allTables().find((t) => t.id === db.id) ?? db;
  const { plural: many, singular: one } = termOfTable(table.id);
  const dates = repeatDates(table);
  const statuses = repeatStatuses(table);
  const now = table.repeats ?? null;
  const named = (fields) => fields.map((f) => ({ id: f.name, label: f.name }));
  const due = dates.find((f) => /\bdue\b/i.test(f.name)) ?? dates[0];
  const date = pickerSelect({ name: 'date', title: 'Due date', value: now?.date ?? due?.name ?? null, options: named(dates) });
  const status = pickerSelect({ name: 'state', title: 'Status', value: now?.state ?? statuses[0]?.name ?? null, options: named(statuses) });
  const at = el('input', { type: 'time', class: 'form-control', name: 'at', value: now?.at ?? '07:00', required: '' });
  const zone = pickerSelect({ name: 'zone', title: 'Time zone', value: now?.zone ?? LOCAL_ZONE, options: repeatZones(now?.zone ?? LOCAL_ZONE) });
  const more = el('div', { class: 'repeat-form' },
    repeatLine('Due date', date, `The date each new ${one} is due`), repeatLine('Status', status, `Says which ${many} are open and which are done`),
    repeatLine('Time of day', at, `A ${one} appears on its day at this time`), repeatLine('Time zone', zone));
  let on = true;
  const box = switchControl({ key: 'repeats', label: `Repeating ${many}`, class: 'repeat-switch', on, onFlip: (next) => { on = next; more.hidden = !on; at.disabled = !on; off.hidden = on || !now; } }, el('span', {}, `Repeating ${many}`));
  const off = el('p', { class: 'repeat-note', hidden: '' }, `Repeats stop. The ${many} they made stay as they are.`);
  tray(`Repeating ${many}`, [
    el('p', { class: 'modal-note' }, `Open a ${one}, choose Repeat and pick the days. Each date then gets its own ${one}.`),
    box.wrap, off, more,
  ], async () => {
    await api('PATCH', `/tables/${table.id}`, { repeats: on ? { date: date.input.value, state: status.input.value, at: at.value, zone: zone.input.value } : false });
    await loadSchema();
    if (state.route) await route();
    toast(on ? `${table.name} can repeat. Open a ${one} and choose Repeat.` : `Repeats are off for ${table.name}`);
  }, 'Save', { autofocus: false }).classList.add('repeat-tray');
}

function repeatPanel(entity, db, { pattern = null, changed = () => {} } = {}) {
  const table = allTables().find((t) => t.id === db.id) ?? db;
  const W = globalThis.weaveWorkflowForm;
  const { plural: many, singular: one } = termOfTable(table.id);
  const { zone, at: hour } = table.repeats;
  const held = pattern?.on ? pattern : null;
  const today = repeatDayIn(zone);
  const dueField = table.fields.find((f) => f.name === table.repeats.date);
  const rawDue = entity.raw?.[table.repeats.date];
  const due = !rawDue ? null : dueField?.zone === 'instant' ? new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(rawDue)) : String(rawDue).slice(0, 10);
  const stateField = table.fields.find((f) => f.name === table.repeats.state);
  const cancels = !!stateField?.states?.some((s) => s.category === 'canceled');
  const start = held?.start ?? (due && due >= repeatCore.addDays(today, -366) ? due : today);
  let touched = !held;
  const S = {
    start, lead: held?.lead ?? 0, anchor: held?.anchor ?? 'date', missed: held?.missed ?? 'stack', notes: false,
    form: held ? repeatCore.formOf(held.rule, held.start) : { unit: 'week', every: 1, days: repeatCore.formOf('FREQ=WEEKLY', start).days, on: 'date' },
  };
  const body = el('div', { class: 'repeat-form' });
  const rules = el('div', { class: 'repeat-rules' });
  const whole = (input, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(input.value)) || lo));
  const preview = el('div', { class: 'repeat-next', role: 'status', 'aria-live': 'polite' });
  const ruleNow = () => (S.form && touched ? repeatCore.ruleOf(S.form, S.start, { anchor: S.anchor }) : held.rule);
  const change = (patch) => { Object.assign(S, patch); draw(); };
  const setForm = (patch) => { touched = true; change({ form: { ...S.form, ...patch } }); };

  function drawPreview() {
    const rule = ruleNow();
    if (S.anchor === 'done') {
      preview.replaceChildren(el('p', { class: 'repeat-words' }, repeatCore.words(rule, S.start, { anchor: 'done' })),
        el('p', { class: 'repeat-note' }, `The next ${one} appears that long after you finish this one.`));
      return;
    }
    const yesterday = repeatCore.addDays(today, -1);
    const reset = held?.through && (held.rule !== rule || held.anchor !== 'date');
    const after = reset ? [held.through, yesterday].sort()[1] : held ? held.through : due === S.start ? due : null;
    const missed = repeatCore.dates(rule, { start: S.start, after, until: yesterday, limit: 400 }).length;
    const now = repeatCore.dates(rule, { start: S.start, after: [after, yesterday].filter(Boolean).sort().at(-1), until: today }).length;
    const next = repeatCore.upcoming(rule, { start: S.start, after: [after, yesterday].filter(Boolean).sort().at(-1), count: 5 });
    const catchUp = !missed ? null : S.missed !== 'latest' ? `${missed} missed date${missed === 1 ? ' is' : 's are'} added too.` : now ? null : 'The newest missed date is added too.';
    preview.replaceChildren(...[el('p', { class: 'repeat-words' }, repeatCore.words(rule, S.start)),
      next.length ? el('ul', { class: 'repeat-dates', 'aria-label': 'Next dates' }, ...next.map((day) => el('li', {}, repeatDaySay(day)))) : el('p', { class: 'repeat-note' }, 'No more dates after this one.'),
      next.length ? el('p', { class: 'repeat-note' }, `At ${W.clockSay(hour)}, ${W.zoneSay(zone)} time${S.lead ? `, ${S.lead} day${S.lead === 1 ? '' : 's'} before` : ''}`) : null,
      catchUp ? el('p', { class: 'repeat-note' }, catchUp) : null].filter(Boolean));
  }

  function ruleRows() {
    if (!S.form) {
      return [el('p', { class: 'repeat-note' }, 'This rule was written outside this panel.'),
        el('button', { type: 'button', class: 'btn btn-sm', dataset: { k: 'replace' }, onclick: () => { touched = true; change({ form: { unit: 'week', every: 1, days: repeatCore.formOf('FREQ=WEEKLY', S.start).days, on: 'date' } }); } }, 'Pick days instead')];
    }
    const f = S.form;
    const done = S.anchor === 'done';
    const every = el('input', { type: 'number', class: 'form-control repeat-every', min: '1', max: '1000', step: '1', inputmode: 'numeric', value: String(f.every), 'aria-label': 'Every', dataset: { k: 'every' }, onblur: () => { every.value = String(f.every); }, oninput: () => {
      touched = true;
      f.every = whole(every, 1, 1000);
      for (const u of units) u.label = unitSay(u.id);
      unit.face.textContent = unitSay(f.unit);
      drawPreview();
    } });
    const unitSay = (id) => (id === 'once' ? 'Once' : f.every > 1 ? `${id}s` : id);
    const units = [...(done ? [] : ['once']), 'day', 'week', 'month', 'year'].map((id) => ({ id, label: unitSay(id) }));
    const unit = pickerSelect({ name: 'unit', title: 'Every', value: f.unit, options: units });
    unit.face.dataset.k = 'unit';
    unit.face.setAttribute('aria-label', 'Unit');
    unit.input.addEventListener('change', () => setForm({ unit: unit.input.value, ...(unit.input.value === 'once' ? { every: 1 } : {}) }));
    const out = [repeatGroup(f.unit === 'once' ? 'Repeat' : done ? 'Wait' : 'Every', el('div', { class: 'repeat-pair' }, f.unit === 'once' ? null : every, unit))];
    if (!done && f.unit === 'week') {
      out.push(el('div', { class: 'wf-days', role: 'group', 'aria-label': 'Days' }, ...repeatCore.DAYS.map((_, day) => {
        const name = W.DAY[W.WEEK[day]];
        const on = f.days.includes(day);
        return el('button', { type: 'button', 'aria-pressed': String(on), 'aria-label': name, dataset: { k: `day:${day}` }, onclick: () => { if (!on || f.days.length > 1) setForm({ days: on ? f.days.filter((x) => x !== day) : [...f.days, day] }); } }, name.slice(0, 2));
      })));
    }
    if (!done && f.unit === 'month') {
      const choices = repeatCore.monthChoices(S.start);
      const on = pickerSelect({ name: 'on', title: 'On', value: choices.some((c) => c.id === f.on) ? f.on : 'date', options: choices.map((c) => ({ id: c.id, label: WeaveTerm.cap(c.words) })) });
      on.face.dataset.k = 'on';
      on.input.addEventListener('change', () => setForm({ on: on.input.value }));
      out.push(repeatLine('On', on));
    }
    return out;
  }

  function draw() {
    const at = body.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    const first = el('input', { type: 'date', class: 'form-control', value: S.start, required: '', dataset: { k: 'start' }, oninput: () => {
      if (!repeatCore.isDay(first.value)) return;
      touched = true;
      S.start = first.value;
      rules.replaceChildren(...ruleRows());
      drawPreview();
    } });
    const ahead = () => `day${S.lead === 1 ? '' : 's'} before it is due`;
    const aheadSay = el('span', {}, ahead());
    const lead = el('input', { type: 'number', class: 'form-control repeat-every', min: '0', max: '365', step: '1', inputmode: 'numeric', value: String(S.lead), 'aria-label': 'Days early', dataset: { k: 'lead' }, onblur: () => { lead.value = String(S.lead); }, oninput: () => {
      S.lead = whole(lead, 0, 365);
      aheadSay.textContent = ahead();
      drawPreview();
    } });
    rules.replaceChildren(...ruleRows());
    body.replaceChildren(...[
      held?.health === 'Failed' ? el('p', { class: 'repeat-failed', role: 'alert' }, held.reason) : null,
      repeatGroup('Schedule', repeatSeg([{ id: 'date', label: 'Fixed dates' }, { id: 'done', label: 'After I finish' }], S.anchor, 'anchor', (anchor) => { touched = true; change({ anchor, ...(anchor === 'done' && S.form?.unit === 'once' ? { form: { ...S.form, unit: 'week' } } : {}), ...(S.form ? {} : { form: { unit: 'week', every: 1, days: repeatCore.formOf('FREQ=WEEKLY', S.start).days, on: 'date' } }) }); })),
      rules,
      S.anchor === 'done' ? null : repeatLine('First date', first),
      repeatGroup('Show it early', el('div', { class: 'repeat-pair' }, lead, aheadSay)),
      S.anchor === 'done' || S.form?.unit === 'once' ? null : repeatGroup('When I miss one', repeatSeg([{ id: 'stack', label: 'Stack them' }, { id: 'latest', label: 'Only the latest', disabled: !cancels }], S.missed, 'missed', (missed) => change({ missed })),
        cancels ? (S.missed === 'latest' ? 'Only the newest date that has come stays open. Older ones are marked canceled' : 'Every missed date stays open until you finish or skip it') : `Only the latest needs a canceled state on ${stateField?.name ?? 'the status field'}`),
      preview,
      held ? el('div', { class: 'repeat-held' },
        switchControl({ key: 'repeat-notes', label: `Use this ${one}'s notes from now on`, class: 'repeat-switch', on: S.notes, onFlip: (notes) => { S.notes = notes; } },
          el('span', {}, `Use this ${one}'s notes from now on`, el('small', { class: 'repeat-note' }, `Each new ${one} also takes its name and its other fields`))).wrap,
        el('button', { type: 'button', class: 'btn btn-sm btn-ghost-danger repeat-stop', dataset: { k: 'stop' }, onclick: stop }, 'Stop repeating')) : null,
    ].filter(Boolean));
    drawPreview();
    if (at) body.querySelector(`[data-k="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
  }

  async function stop(e) {
    const button = e.currentTarget;
    button.disabled = true;
    try {
      await api('POST', `/repeats/${held.id}/stop`, {});
      back.querySelector('.tray-close').click();
      toast(`Stopped. The ${many} it made stay as they are.`);
      await changed();
    } catch (err) { button.disabled = false; toast(err.message, true); }
  }

  draw();
  const back = tray('Repeat', [body], async () => {
    const want = { rule: ruleNow(), ...(S.anchor === 'done' && !held ? {} : { start: S.start }), lead: S.lead, anchor: S.anchor, missed: S.missed };
    const made = held ? await api('PATCH', `/repeats/${held.id}`, { ...want, ...(S.notes ? { template: entity.id } : {}) })
      : await api('POST', '/repeats', { record: entity.id, ...want });
    toast(`Repeats: ${made.words}`);
    await changed();
  }, held ? 'Save' : 'Repeat', { autofocus: false });
  back.classList.add('repeat-tray');
}
