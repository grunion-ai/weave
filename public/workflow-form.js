'use strict';

const workflowPage = (() => {
  let W = null;
  const SAVE_WAIT = 500;
  const TRY_WAIT = 250;
  const RUNS_SHOWN = 10;
  const MAIL_LINES = 5;
  const COVERED = ['On', 'State', 'When', 'Then', 'Health', 'Health Reason', 'Last Run', 'Script'];
  const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1);

  function mount({ entity, later, nameOf, changed }) {
    W = globalThis.weaveWorkflowForm;
    const id = entity.id;
    let locked = !!entity.readOnly;
    const page = el('div', { class: 'wf-page' });
    const side = el('div', { class: 'wf-side' });
    const S = { rule: null, spec: {}, open: new Set(), picking: false, adding: false, more: false, tried: false, count: null, runs: null, secret: null, source: false, people: [], links: [] };
    const ui = {};
    let saveTimer = 0;
    let tryTimer = 0;
    let trySeq = 0;
    let edits = 0;
    let writes = Promise.resolve();

    const table = () => allTables().find((t) => t.qualified === S.spec.table || t.id === S.spec.table) ?? null;
    const tables = () => allTables().filter((t) => !t.system);
    const mailPart = () => 'email' in S.rule;
    const mails = () => mailPart() && W.mailAlone(S.spec.trigger) && (S.people.some((p) => p.email) || recipients().length > 0);
    const gap = () => W.missing(S.spec, table(), { mail: mails() });
    const blocked = () => gap() || (S.count ? S.count.problem ?? '' : S.saved === edits ? S.rule.problem ?? '' : '');
    const recipients = () => S.spec.email?.to ?? S.people.filter((p) => p.me && p.email).map((p) => p.name);
    const title = () => nameOf() || 'Workflow';

    function change(spec, { typed = false } = {}) {
      S.spec = spec;
      S.tried = false;
      edits += 1;
      if (typed) refresh(); else draw();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, typed ? SAVE_WAIT : 0);
      clearTimeout(tryTimer);
      tryTimer = setTimeout(measure, TRY_WAIT);
      for (const node of [ui.next, ui.total]) node?.classList.add('stale');
    }
    const trigger = (patch) => ({ ...S.spec, trigger: { ...S.spec.trigger, ...patch } });
    const step = (i, patch) => ({ ...S.spec, actions: S.spec.actions.map((a, n) => (n === i ? { ...a, ...patch } : a)) });

    function take(rule, { keep = false } = {}) {
      S.rule = rule;
      if (keep) return;
      S.spec = { ...W.partsOf(rule), actions: rule.actions ?? [] };
    }
    function save() {
      clearTimeout(saveTimer);
      saveTimer = 0;
      if (locked || !S.rule) return writes;
      writes = writes.then(async () => {
        const at = edits;
        if (S.saved === at) return;
        if (S.rule.enabled && gap()) return;
        const part = (k) => S.spec[k] ?? null;
        const body = { table: part('table'), trigger: part('trigger'), actions: S.spec.actions, ...(mailPart() ? { email: part('email') } : {}), base: S.rule.base, ...(S.rule.enabled ? {} : { draft: true }) };
        try {
          const rule = await api('PATCH', `/automations/${id}`, body);
          const addressed = !!rule.hook !== !!S.rule.hook || W.byHand(rule.trigger) !== W.byHand(S.rule.trigger);
          S.saved = at;
          take(rule, { keep: edits !== at });
          changed();
          if (addressed) { draw(); return; }
        } catch (err) {
          if (err.status === 412) {
            await load();
            toast('This workflow was changed somewhere else, so your last pick was not saved. Here is how it stands now.', true);
            return;
          }
          if (!S.rule.enabled || err.code === 'offline' || !blocked()) toast(err.message, true);
        }
        refresh();
      });
      return writes;
    }

    async function measure() {
      clearTimeout(tryTimer);
      tryTimer = 0;
      const seq = ++trySeq;
      if (!S.spec.table || !S.spec.trigger?.type) { S.count = null; refresh(); return null; }
      const { email, ...rest } = W.partsOf(S.spec);
      const spec = { ...rest, actions: S.spec.actions, ...(email ? { email, name: title() } : {}) };
      const held = S.saved === edits && S.rule.state === 'Ready';
      const got = await api('POST', held ? `/automations/${id}/try` : '/automations/try', held ? {} : { spec }, { quiet: true, gesture: false }).catch(() => null);
      if (seq !== trySeq || !page.isConnected) return null;
      S.count = got;
      refresh();
      for (const node of [ui.next, ui.total]) node?.classList.remove('stale');
      return got;
    }
    async function loadRuns() {
      const got = await api('GET', `/automations/${id}/runs?limit=${RUNS_SHOWN}`).catch(() => null);
      S.runs = got?.runs ?? got ?? [];
      return S.runs;
    }
    async function load() {
      const [rule] = await Promise.all([api('GET', `/automations/${id}`), loadRuns()]);
      take(rule);
      S.saved = edits;
      if (!S.spec.table) {
        await later?.catch(() => {});
        S.spec.table = W.linkedTable(tables(), (entity.fields?.Tables ?? []).map((t) => t.name));
      }
      draw();
      await measure();
      if (S.tried) draw();
    }

    const byKey = (k) => `[data-k="${CSS.escape(k)}"]`;
    function land(...spots) {
      const act = document.activeElement;
      if (act && act !== document.body) return;
      spots.map((s) => page.querySelector(s)).find(Boolean)?.focus({ preventScroll: true });
    }
    const line = (...kids) => el('div', { class: 'wf-line' }, ...kids);
    const label = (text, attrs = {}) => el('span', { class: 'wf-label', ...attrs }, text);
    const hint = (text) => el('p', { class: 'wf-hint' }, text);
    const row = (icon, words, note, attrs) => el('button', { type: 'button', class: 'chip-pop-row wf-pick', disabled: locked || note ? '' : null, ...attrs },
      lucideEl(icon), el('span', {}, words), note ? el('small', {}, note) : null);
    function choose({ name, options, value = null, placeholder, multi = false, key, pick }) {
      const labelOf = (v) => options.find((o) => o.id === v)?.label ?? null;
      const said = multi ? value.map(labelOf).filter(Boolean).join(', ') : labelOf(value);
      const face = el('button', { type: 'button', class: 'form-select picker-face', 'aria-label': `${name}: ${said || placeholder}`, disabled: locked ? '' : null, dataset: { k: key } }, said || placeholder);
      face.addEventListener('click', (e) => {
        e.stopPropagation();
        searchPicker({
          anchor: face, title: name, options, currentId: multi ? null : value, onPick: (o) => { pick(o.id); land(byKey(key)); },
          multi: multi ? { selected: value.map((v) => ({ id: v, label: labelOf(v) })), onCommit: (ids) => { pick(ids); land(byKey(key)); } } : null,
        });
      });
      return el('span', { class: 'picker-wrap' }, face);
    }
    const named = (names) => names.map((n) => ({ id: n, label: n }));
    function chipBox(c, { on, type, group, key, pick }) {
      const hue = c.category ? chipCore.stateHue(c, c.category) : c.hue ?? 'slate';
      const input = el('input', { type, name: group ?? null, class: 'form-check-input', checked: on ? '' : null, disabled: locked ? '' : null, dataset: { k: key }, onchange: () => pick(input.checked) });
      return el('label', { class: `k ${c.category ? `k-state cat-${c.category}` : 'k-select'} filter-chip hue-${hue}` }, input, el('span', { class: 'filter-chip-label' }, c.name));
    }
    const group = (head, list, attrs = {}) => el('div', { class: 'filter-group', ...attrs }, el('div', { class: 'filter-label' }, ...[].concat(head)), el('div', { class: 'filter-values' }, ...list));
    const radios = (head, list, value, key, pick) => group(head, list.map((c) => chipBox(c, { on: c.name === value, type: 'radio', group: `wf-${key}-${id}`, key: `${key}:${c.name}`, pick: () => pick(c.name) })), { role: 'radiogroup', 'aria-label': head });

    function whenBody() {
      const t = S.spec.trigger;
      const at = table();
      const home = line(label('Table'), choose({
        name: 'Table', key: 'table', value: at?.id ?? null, placeholder: S.spec.table ?? 'Pick a table', options: tablePickOptions(tables()),
        pick: (to) => change(W.moveTable({ ...S.spec, trigger: S.spec.trigger ?? null }, tables().find((x) => x.id === to))),
      }));
      if (!t?.type || S.picking) {
        return [home, el('div', { class: 'wf-picks' }, ...W.TRIGGERS.map(([type, icon, words]) => row(icon, words, at ? null : 'pick the table first', {
          'aria-current': type === t?.type ? 'true' : null, dataset: { k: `when:${type}` }, onclick: () => { pickTrigger(type); land(byKey('when-face')); },
        })))];
      }
      const [, icon, words] = W.triggerOf(t.type) ?? [null, 'play', t.type];
      const face = el('button', { type: 'button', class: 'wf-face', title: 'Change the trigger', dataset: { k: 'when-face' }, disabled: locked ? '' : null, onclick: () => { S.picking = true; draw(); land('.wf-picks [aria-current]', '.wf-picks button'); } }, lucideEl(icon), el('span', {}, words), lucideEl('chevron-down'));
      return [home, face, ...whenMore(t, at)];
    }
    function pickTrigger(type) {
      S.picking = false;
      if (type === S.spec.trigger?.type) { draw(); return; }
      const at = table();
      const first = mailPart() && !S.rule.script.trim() && !S.spec.email && recipients().length;
      const next = W.pickTrigger(S.spec, type, at, { zone: LOCAL_ZONE });
      const dropped = W.droppedSay(S.spec.actions, next.actions);
      if (dropped) toast(dropped);
      S.open = new Set(type === 'schedule' ? W.openGroups(at) : []);
      change(first ? W.setMail(next, 'failed', true, recipients()) : next);
    }
    function whenMore(t, at) {
      if (t.type === 'entity-created') return [hint(`Runs once for each new record in ${at?.name ?? S.spec.table}.`)];
      if (t.type === 'field-updated') return [radios('Which field', W.watchable(at).map((f) => ({ name: f.name })), t.field, 'field', (field) => change(trigger({ field })))];
      if (t.type === 'state-changed') {
        const status = W.statuses(at);
        const f = W.fieldOf(at, t.field);
        return [
          status.length > 1 ? radios('Which status', status.map((x) => ({ name: x.name })), t.field, 'status', (field) => change({ ...S.spec, trigger: { type: t.type, field, ...(t.where ? { where: t.where } : {}) } })) : null,
          f ? radios(`${f.name} moves to`, W.choices(f), t.toState, 'to', (toState) => change(trigger({ toState }))) : null,
          status.length ? null : hint(`${at?.name ?? 'This table'} has no status field.`),
        ];
      }
      if (t.type === 'schedule') return scheduleMore(t);
      const last = S.rule.health === 'Healthy' && S.rule.healthReason ? hint(S.rule.healthReason) : null;
      return [...(t.type === 'webhook-inbound' ? hookMore() : listenerMore(t)), last];
    }
    function scheduleMore(t) {
      const at = W.parseSchedule(t.cron);
      ui.next = el('div', { class: 'wf-next' }, lucideEl('clock'), el('span', {}));
      if (!at) {
        return [hint(`Runs on the cron ${t.cron}, ${W.zoneSay(t.zone)} time.`), ui.next,
          el('button', { type: 'button', class: 'btn btn-sm btn-ghost-primary tiny', disabled: locked ? '' : null, dataset: { k: 'plain-days' }, onclick: () => { change(trigger({ cron: '0 8 * * 1-5' })); land('.wf-days button'); } }, 'Pick days and a time instead')];
      }
      const set = (days, time) => change(trigger({ cron: W.cronOf(days, time) }));
      const time = el('input', { type: 'time', class: 'form-control', value: at.time, 'aria-label': 'Time', disabled: locked ? '' : null, dataset: { k: 'time' }, onchange: () => { if (time.value) set(at.days, time.value); } });
      return [
        el('div', { class: 'wf-days', role: 'group', 'aria-label': 'Days' }, ...W.WEEK.map((d) => el('button', {
          type: 'button', 'aria-pressed': String(at.days.includes(d)), 'aria-label': W.DAY[d], disabled: locked ? '' : null, dataset: { k: `day:${d}` },
          onclick: () => set(at.days.includes(d) ? at.days.filter((x) => x !== d) : [...at.days, d], at.time),
        }, W.DAY[d].slice(0, 2)))),
        line(label('At'), time, label(W.zoneSay(t.zone), { title: t.zone })),
        ui.next,
      ];
    }
    function hookMore() {
      const hook = S.rule.hook;
      const address = hook ? `${location.origin}${hook.path}` : null;
      const secret = S.secret ? [
        el('div', { class: 'wf-note' }, lucideEl('key-round'), el('span', {}, 'Copy the secret now. It will not show again.')),
        codeLine(S.secret, 'Copy the secret', 'Secret copied'),
      ] : [];
      return [
        address ? codeLine(`POST ${address}`, 'Copy the address', 'Address copied', address) : hint('The address shows here once this is saved.'),
        ...secret,
        hook?.revealed && !S.secret
          ? line(label('The secret was shown once.'), el('button', { type: 'button', class: 'btn btn-sm', disabled: locked ? '' : null, dataset: { k: 'rotate' }, onclick: () => reveal(true) }, 'Make a new secret'))
          : S.secret ? null : hint('The secret shows once, when you turn it on.'),
      ];
    }
    const codeLine = (text, words, done, copy = text) => el('div', { class: 'wf-code one' }, el('code', {}, text),
      el('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost-secondary', title: words, 'aria-label': words, onclick: () => copyText(copy, done) }, lucideEl('copy')));
    function listenerMore(t) {
      if (!S.links.length && !t.integration) return [hint('Reads a list from a connected service. Integrations has no connection yet.')];
      const text = (k, words, placeholder) => {
        const input = el('input', { class: 'form-control', type: 'text', value: t[k] ?? '', placeholder, 'aria-label': words, disabled: locked ? '' : null, dataset: { k: `list:${k}` }, oninput: () => change({ ...S.spec, trigger: { ...S.spec.trigger, [k]: input.value.trim() || undefined } }, { typed: true }) });
        return line(label(words), input);
      };
      return [
        line(label('From'), choose({ name: 'Connection', key: 'list:integration', value: t.integration ?? null, placeholder: 'Pick a connection', options: named(S.links), pick: (integration) => change(trigger({ integration })) })),
        text('url', 'Address', 'https://api.example.com/v1/tasks'), text('items', 'List at', 'data'), text('key', 'Id at', 'id'),
      ];
    }

    function recordsBody() {
      const t = S.spec.trigger;
      if (!t?.type) return [hint('Pick a trigger first.')];
      if (W.outside(t)) return [hint('This trigger brings its own data. A step can write it to a record.')];
      const at = table();
      const terms = W.conditions(t.where, at);
      const picked = new Map(terms.filter((c) => c.field).map((c) => [c.field, c.values]));
      const where = (next) => { const { where: _, ...rest } = S.spec.trigger; change({ ...S.spec, trigger: next ? { ...rest, where: next } : rest }); };
      for (const name of picked.keys()) S.open.add(name);
      const all = W.conditionFields(at);
      const shown = [...S.open].map((name) => all.find((f) => f.name === name)).filter(Boolean);
      const rest = all.filter((f) => !shown.includes(f));
      const drop = (next) => { where(next); land(byKey('more'), '[data-k^="cond:"]'); };
      const groups = shown.map((f) => {
        const values = picked.get(f.name) ?? [];
        const list = W.choices(f);
        const strays = values.filter((v) => !list.some((c) => W.same(c.value, v))).map((v) => ({ name: String(v), value: v, hue: 'slate' }));
        return group([lucideEl(W.KINDS[f.type].icon), f.name, el('span', { class: 'filter-type' }, W.KINDS[f.type].label)],
          [...list, ...strays].map((c) => chipBox(c, {
            on: values.some((v) => W.same(v, c.value)), type: 'checkbox', key: `cond:${f.name}:${c.name}`,
            pick: (on) => { where(W.setChoice(S.spec.trigger.where, f.name, c.value, on)); },
          })), { role: 'group', 'aria-label': f.name });
      });
      const others = terms.filter((c) => !c.field).map((c) => el('div', { class: 'wf-term' }, el('span', {}, c.say),
        el('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost-secondary', title: 'Remove this condition', 'aria-label': `Remove the condition ${c.say}`, disabled: locked ? '' : null, onclick: () => drop(c.at == null ? undefined : W.dropTerm(S.spec.trigger.where, c.at)) }, lucideEl('x'))));
      const add = S.more
        ? [el('div', { class: 'wf-group' }, 'Condition on'), ...rest.map((f) => row(W.KINDS[f.type].icon, f.name, null, { dataset: { k: `add:${f.name}` }, onclick: () => { S.open.add(f.name); S.more = false; draw(); land(`[data-k^="cond:${CSS.escape(f.name)}:"]`, byKey('more')); } }))]
        : rest.length && !locked && (t.where == null || Array.isArray(t.where)) ? [el('button', { type: 'button', class: 'vp-add-level', dataset: { k: 'more' }, onclick: () => { S.more = true; draw(); land('[data-k^="add:"]'); } }, lucideEl('plus'), 'Add a condition')] : [];
      const any = W.perRecord(t) && t.where == null;
      ui.total = el('span', { class: 'filter-total', role: 'status', 'aria-live': 'polite' });
      const foot = any ? null : el('div', { class: 'filter-footer' }, ui.total,
        el('button', { type: 'button', class: 'btn btn-sm btn-ghost-primary tiny', disabled: locked || t.where == null ? '' : null, dataset: { k: 'clear' }, onclick: () => drop(undefined) }, 'Clear all'));
      return [...groups, ...others, any ? hint('Every record that sets it off. Add a condition to narrow it.') : null, ...add, foot];
    }

    function textStep(a, i) {
      const at = table();
      const doc = a.type === 'append-doc';
      const field = doc ? a.field ?? W.docField(at)?.name ?? 'the document' : null;
      const box = el('textarea', { class: 'form-control', 'aria-label': doc ? `Text for ${field}` : 'Comment', placeholder: doc ? `Added at the end of ${field}` : 'Comment on the record', disabled: locked ? '' : null, dataset: { k: `text:${i}` }, oninput: () => change(step(i, { text: box.value }), { typed: true }) });
      box.value = a.text ?? '';
      const drop = (name) => {
        const gapBefore = box.selectionStart > 0 && !/\s$/.test(box.value.slice(0, box.selectionStart)) ? ' ' : '';
        box.setRangeText(`${gapBefore}{{${name}}}`, box.selectionStart, box.selectionEnd, 'end');
        box.focus();
        change(step(i, { text: box.value }), { typed: true });
      };
      return [
        doc && W.docFields(at).length > 1 ? line(label('To'), choose({ name: 'Document', key: `doc:${i}`, value: field, options: named(W.docFields(at).map((f) => f.name)), pick: (to) => change(step(i, { field: to })) })) : null,
        box,
        locked ? null : el('div', { class: 'wf-tokens' }, ...W.tokens(at).map((name) => el('button', { type: 'button', class: 'k k-select hue-blue', title: `Insert ${name}`, dataset: { k: `token:${i}:${name}` }, onclick: () => drop(name) }, `+ ${name}`))),
      ];
    }
    function fieldStep(a, i) {
      const at = table();
      const f = W.fieldOf(at, a.field);
      const set = (value) => change(step(i, { value }));
      const field = choose({ name: 'Field', key: `field:${i}`, value: a.field ?? null, placeholder: 'Pick a field', options: named(W.settable(at).map((x) => x.name)), pick: (name) => change(step(i, { field: name, value: W.startValue(W.fieldOf(at, name)) })) });
      let value;
      if (f && W.KINDS[f.type]) {
        const many = f.type === 'multiselect';
        const fixed = f.type === 'toggle' || f.type === 'checkbox';
        const list = W.isDate(f) ? [{ name: 'Today', value: '{{Today:iso}}' }] : W.choices(f);
        const held = many ? [].concat(a.value ?? []) : [a.value].filter((v) => v != null && v !== '');
        const strays = held.filter((v) => !list.some((c) => W.same(c.value, v))).map((v) => ({ name: W.valueSay(v, f), value: v }));
        const all = [...list, ...strays, ...(many || fixed ? [] : [{ name: 'Empty', value: null }])];
        const at2 = (v) => String(all.findIndex((c) => (v == null || v === '' ? c.value === null : W.same(c.value, v))));
        value = choose({
          name: 'Value', key: `value:${i}`, multi: many, placeholder: 'Empty', value: many ? held.map(at2) : at2(a.value),
          options: all.map((c, n) => ({ id: String(n), label: c.name })), pick: (got) => set(many ? got.map((n) => all[n].value) : all[got].value),
        });
      } else {
        const number = f?.type === 'number';
        value = el('input', {
          class: 'form-control', type: 'text', inputmode: number ? 'decimal' : null, value: a.value == null ? '' : typeof a.value === 'object' ? JSON.stringify(a.value) : a.value, 'aria-label': 'Value',
          placeholder: f?.type === 'relation' ? `Name in ${String(f.targetDb ?? 'the other table').split('/').pop()}` : 'Empty', disabled: locked ? '' : null, dataset: { k: `value:${i}` },
          oninput: () => {
            const text = value.value;
            change(step(i, { value: number && text.trim() && Number.isFinite(Number(text)) ? Number(text) : text || null }), { typed: true });
          },
        });
      }
      return [line(field, label('to'), value)];
    }
    function tableStep(a, i) {
      const at = table();
      const target = allTables().find((x) => x.qualified === a.table) ?? null;
      const path = String(a.fields?.[a.key] ?? '');
      const from = /^(?:row|record)\.(.+)$/.exec(path)?.[1] ?? null;
      const also = Object.keys(a.fields ?? {}).filter((k) => k !== a.key);
      const fill = (to) => step(i, { fields: { ...a.fields, [a.key]: to } });
      const sent = el('input', { class: 'form-control', type: 'text', value: path, placeholder: 'trigger.body.id', 'aria-label': 'From', disabled: locked ? '' : null, dataset: { k: `from:${i}` }, oninput: () => change(fill(sent.value.trim()), { typed: true }) });
      const source = W.outside(S.spec.trigger) ? sent : choose({ name: 'From', key: `from:${i}`, value: from, placeholder: path || 'Pick a field', options: named(W.settable(at).map((x) => x.name)), pick: (name) => change(fill(`row.${name}`)) });
      return [
        line(label('In'), choose({ name: 'Table', key: `into:${i}`, value: target?.id ?? null, placeholder: a.table ?? 'Pick a table', options: tablePickOptions(tables()), pick: (to) => change(step(i, W.upsertInto(tables().find((x) => x.id === to), at, S.spec.trigger))) })),
        target ? line(label('Match on'), choose({ name: 'Match on', key: `key:${i}`, value: a.key ?? null, placeholder: 'Pick a field', options: named(W.keyFields(target).map((x) => x.name)), pick: (key) => change(step(i, W.upsertInto(target, at, S.spec.trigger, key))) }), label('from'), source) : null,
        also.length ? hint(`Also fills ${also.join(', ')}, as the Script says.`) : null,
      ];
    }
    function webStep(a, i) {
      const input = el('input', { class: 'form-control', type: 'url', value: a.url ?? '', 'aria-label': 'Address', disabled: locked ? '' : null, dataset: { k: `url:${i}` }, oninput: () => change(step(i, { url: input.value.trim() }), { typed: true }) });
      const api = a.type === 'http-request';
      const kept = ['headers', 'body', 'response', 'signWith'].filter((k) => a[k] != null);
      return [
        line(label(api ? a.method ?? 'POST' : 'POST'), input),
        api && (S.links.length || a.integration) ? line(label('Key from'), choose({ name: 'Integration', key: `link:${i}`, value: a.integration ?? '', options: [{ id: '', label: 'No key' }, ...named(S.links)], pick: (name) => change(step(i, { integration: name || undefined })) })) : null,
        api ? hint('The key comes from Integrations, by name.') : null,
        kept.length ? hint(`Also sends ${kept.join(', ')}, as the Script says.`) : null,
      ];
    }
    function runStep(a) {
      return [hint(a.type === 'start-run' ? `Starts the run ${a.name}. Its details are in the Script.` : 'Reports on a run. Its details are in the Script.')];
    }
    const BODY = { 'set-field': fieldStep, 'add-comment': textStep, 'append-doc': textStep, 'upsert-row': tableStep, 'http-request': webStep, webhook: webStep, 'start-run': runStep, 'update-run': runStep };
    function thenBody() {
      const { trigger: t, actions } = S.spec;
      const list = actions.map((a, i) => el('div', { class: 'vp-level wf-step', role: 'group', 'aria-label': `Step ${i + 1}`, tabindex: '-1', dataset: { step: String(i + 1) } },
        el('div', { class: 'vp-level-top' }, el('span', { class: 'vp-level-n' }, String(i + 1)), W.stepOf(a.type)?.[2] ?? W.stepSay(a, table()),
          locked ? null : el('span', { class: 'vp-level-acts' }, el('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost-secondary vp-act', title: 'Remove this step', 'aria-label': `Remove step ${i + 1}`, onclick: () => { change({ ...S.spec, actions: actions.filter((_, n) => n !== i) }); land(byKey('adding')); } }, lucideEl('x')))),
        el('div', { class: 'vp-level-bot' }, ...(BODY[a.type]?.(a, i) ?? [hint('Written in the Script.')]))));
      const add = locked ? [] : S.adding
        ? W.STEPS.flatMap(([head, steps]) => [el('div', { class: 'wf-group' }, head), ...steps.map(([type, icon, words]) => row(icon, words, W.needsRecord(t, type) ? 'needs a record' : null, {
          dataset: { k: `step:${type}` }, onclick: () => { S.adding = false; change({ ...S.spec, actions: [...actions, W.newStep(type, table(), tables(), t)] }); land(`[data-step="${actions.length + 1}"]`); },
        }))])
        : [el('button', { type: 'button', class: 'vp-add-level', dataset: { k: 'adding' }, disabled: table() ? null : '', onclick: () => { S.adding = true; draw(); land('[data-k^="step:"]:enabled'); } }, lucideEl('plus'), 'Add a step')];
      return [...list, ...add, !actions.length && !S.adding && mails() ? hint('A reminder needs no step. The email below is enough.') : null];
    }

    function emailBody() {
      const to = recipients();
      const reach = S.people.filter((p) => p.email);
      if (!to.length && S.unread) return [hint('This workflow emails no one.')];
      if (!reach.length && !to.length) return [hint('No account here has an email address yet. To add one, open Users under System and invite a person by email. weave keeps the address once they sign in.')];
      const people = el('button', {
        type: 'button', class: 'wf-people', title: 'Choose who gets it', disabled: locked ? '' : null, dataset: { k: 'people' },
        onclick: () => searchPicker({
          anchor: people, title: 'Email to', options: reach.map((p) => ({ id: p.name, label: p.name, hint: p.email })),
          multi: { selected: to.map((n) => ({ id: n, label: n })), onCommit: (ids) => { if (ids.length) change({ ...S.spec, email: { to: ids, on: S.spec.email?.on ?? ['failed'] } }); land(byKey('people')); } },
        }),
      }, ...to.map((n) => el('span', { class: 'k k-select hue-blue' }, n)));
      ui.mail = el('div', { class: 'wf-mail', hidden: '' });
      return [
        line(label('To'), people),
        ...W.MAILS.map(([key, words, more]) => {
          const box = el('input', { type: 'checkbox', class: 'form-check-input', checked: S.spec.email?.on.includes(key) ? '' : null, disabled: locked ? '' : null, dataset: { k: `mail:${key}` }, onchange: () => change(W.setMail(S.spec, key, box.checked, to)) });
          return el('label', { class: 'wf-check' }, box, el('span', {}, words, more ? el('small', {}, more) : null));
        }),
        ui.mail,
      ];
    }

    const would = (icon, text, cls = '') => el('div', { class: `wf-would ${cls}`.trim() }, lucideEl(icon), el('div', {}, ...[].concat(text)));
    function wouldLines(part) {
      const got = S.count;
      const t = S.spec.trigger;
      const recs = got?.records?.sample ?? [];
      const chips = el('div', { class: 'wf-recs' }, ...recs.map((r) => el('a', { class: 'k k-select hue-slate', href: `#/entity/${r.id}`, title: r.name }, `#${r.publicId}`)));
      if (part === 'when') return [t.type === 'schedule' ? would('check', got?.trigger?.next ? `Would run ${W.momentSay(got.trigger.next, t.zone)}` : 'Would run on its schedule') : W.outside(t) ? would('check', 'Waits for the first delivery') : recs[0] ? would('check', `Tried on #${recs[0].publicId} ${recs[0].name}`) : would('chevron-right', 'No record to try it on yet', 'off')];
      if (part === 'records') return [W.outside(t) ? would('check', 'No record to match') : would('check', [`Would match ${W.perRecord(t) ? recs.length : got?.records?.matched ?? 0}`, chips])];
      if (part === 'then') {
        if (got?.problem && S.spec.actions.length) return [would('circle-alert', got.problem, 'no')];
        if (!got?.steps?.length) return [would('chevron-right', 'No step to run', 'off')];
        const stop = got.failed;
        return got.steps.filter((x) => !stop || x.step <= stop.step).map((x) => (x.step === stop?.step ? would('circle-alert', `Step ${x.step} would fail: ${stop.error}`, 'no') : would('check', `Would ${lower(x.say)}`)));
      }
      if (got?.email?.unsent) return [got.email.to.length ? would('check', `Would send ${got.email.to.join(', ')} 1 email`) : null, would('info', W.unsentSay(got.email.unsent, { would: true }), 'off')].filter(Boolean);
      return [got?.email ? would('check', `Would send ${got.email.to.join(', ')} 1 email`) : would('chevron-right', S.spec.email?.on.includes('failed') ? 'No email unless it fails' : 'No email', 'off')];
    }

    const lastFailed = () => (S.runs?.[0]?.outcome === 'failed' || (S.runs?.[0]?.email === 'failed' && !W.skippedOnly(S.runs[0])) ? S.runs[0].failed ?? { step: null, type: 'email', error: 'Not sent' } : null);
    function card(part, icon, name, say, kids) {
      const failed = lastFailed();
      const bad = failed && (part === 'email' ? failed.type === 'email' : part === 'then' ? !!failed.step : false);
      const set = { when: !!S.spec.trigger?.type, records: !!S.spec.trigger?.type, then: S.spec.actions.length > 0, email: !!S.spec.email?.on.includes('every-run') }[part];
      const value = el('span', { class: 'wf-value' }, say);
      ui[`${part}Value`] = value;
      return el('section', { class: `wf-card${set ? ' set' : ''}${bad ? ' bad' : ''}`, dataset: { part }, 'aria-label': name },
        el('div', { class: 'wf-head' }, el('span', { class: 'wf-icon' }, lucideEl(icon)), el('h3', { class: 'wf-name' }, name), value),
        el('div', { class: 'wf-body' }, ...(S.tried && S.spec.trigger?.type ? wouldLines(part) : []), ...kids));
    }
    const says = () => ({
      when: W.whenSay(S.spec.trigger), records: W.recordsSay(S.spec, S.count?.records), then: W.thenSay(S.spec.actions, table()), email: W.mailSay(S.spec.email),
    });

    function bar() {
      const on = S.rule.enabled;
      ui.toggle = toggleSwitch({ name: title(), on: 'On', off: 'Off' }, on, (next) => power(next));
      ui.toggle.querySelector('input').dataset.k = 'power';
      ui.say = el('span', { class: 'wf-say', role: 'status' });
      ui.try = el('button', { type: 'button', class: 'btn btn-sm', dataset: { k: 'try' }, onclick: tryIt }, lucideEl('play'), 'Try it');
      ui.power = el('button', { type: 'button', class: `btn btn-sm${on ? '' : ' btn-primary'}`, dataset: { k: 'powerbtn' }, onclick: () => power(!S.rule.enabled) }, on ? 'Turn off' : 'Turn on');
      return el('div', { class: 'wf-bar' }, ui.toggle, ui.say, ui.try, locked ? null : ui.power);
    }
    function notes() {
      if (S.tried) return [el('div', { class: 'wf-note' }, lucideEl('info'), el('span', {}, 'Dry run. Nothing saved, nothing sent.'), el('button', { type: 'button', class: 'btn btn-sm btn-ghost-primary tiny', dataset: { k: 'untry' }, onclick: () => { S.tried = false; draw(); } }, 'Clear'))];
      const running = S.runs?.[0]?.outcome === 'waiting' && S.rule.health === 'Failed';
      const ill = S.rule.state === 'Ready' && !running && ['Failed', 'Warning'].includes(S.rule.health) ? S.rule.healthReason : null;
      const health = W.healthSay(ill);
      const failed = lastFailed();
      const skipped = failed?.type === 'email' ? '' : W.unsentSay(health.unsent ?? S.runs?.[0]?.unsent);
      const why = failed ? W.runSay(S.runs[0], table(), { zone: LOCAL_ZONE }).more : health.fault;
      return [
        why ? el('div', { class: 'wf-note bad' }, lucideEl('circle-alert'), el('span', {}, why)) : null,
        skipped ? el('div', { class: 'wf-note' }, lucideEl('info'), el('span', {}, skipped)) : null,
      ];
    }
    function runsBody() {
      if (!S.runs?.length) return [ui.first = hint('Nothing has run yet.')];
      return S.runs.map((r) => {
        const s = W.runSay(r, table(), { zone: LOCAL_ZONE });
        const one = r.records?.count === 1 ? r.records.sample?.[0] : null;
        const bad = s.icon === 'circle-alert';
        return el('div', { class: `wf-run ${bad ? 'no' : s.icon === 'clock' ? 'wait' : ''}`.trim() }, lucideEl(s.icon), el('span', {}, s.at),
          one ? el('a', { class: 'wf-run-what', href: `#/entity/${one.id}` }, s.what) : el('small', {}, s.what), s.more ? el('small', {}, s.more) : null,
          !bad || locked || !W.byHand(S.rule.trigger) ? null : el('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => again(r, e.currentTarget) }, 'Run again'));
      });
    }
    function scriptBody() {
      if (S.source) {
        const box = el('textarea', { class: 'form-control wf-source', spellcheck: 'false', 'aria-label': 'Script', dataset: { k: 'source' } });
        box.value = S.rule.script.trim() || W.scriptText(S.spec);
        const put = async () => {
          try {
            take(await api('PATCH', `/automations/${id}`, { script: box.value, base: S.rule.base, ...(S.rule.enabled ? {} : { draft: true }) }));
            S.source = false;
            edits += 1;
            S.saved = edits;
            changed();
            draw();
            measure();
          } catch (err) { toast(err.message, true); }
        };
        return [box, line(el('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: put }, 'Save'), el('button', { type: 'button', class: 'btn btn-sm', onclick: () => { S.source = false; draw(); } }, 'Cancel'))];
      }
      if (!S.spec.trigger?.type && !S.rule.script.trim()) return [hint('Fills in as you pick.')];
      ui.script = el('code', { class: 'wf-code' });
      return [ui.script, hint('weave writes this as you pick. An agent writes the same rule over MCP.')];
    }

    function refresh() {
      if (!S.rule) return;
      const on = S.rule.enabled;
      const missing = gap();
      const stop = blocked();
      const next = S.count?.trigger?.next ?? null;
      const broken = on ? S.rule.problem : null;
      for (const [part, say] of Object.entries(says())) if (ui[`${part}Value`]) ui[`${part}Value`].textContent = say;
      if (ui.say) ui.say.textContent = W.statusSay({ enabled: on, missing: broken && S.saved === edits ? '' : stop, problem: broken, trigger: S.spec.trigger, next, failed: lastFailed() });
      if (ui.try) ui.try.disabled = !!missing;
      if (ui.power) ui.power.disabled = !on && !!stop;
      if (ui.toggle) {
        ui.toggle.querySelector('input').disabled = locked || (!on && !!stop);
        ui.toggle.classList.toggle('is-locked', !on && !!stop);
        ui.toggle.title = !on && stop ? stop : on ? 'On' : 'Off';
      }
      if (ui.first?.isConnected) ui.first.textContent = on && next ? `First run ${W.momentSay(next, S.spec.trigger.zone)}.` : 'Nothing has run yet.';
      if (ui.next?.isConnected) {
        ui.next.lastElementChild.textContent = next ? `Next run ${W.momentSay(next, S.spec.trigger.zone)}` : W.parseSchedule(S.spec.trigger?.cron)?.days.length === 0 ? 'No day picked' : '';
        ui.next.hidden = !ui.next.lastElementChild.textContent;
      }
      const recs = S.count?.records;
      if (ui.total?.isConnected) ui.total.textContent = recs?.matched == null ? '' : `${recs.matched} of ${recs.total} records now`;
      if (ui.mail?.isConnected) {
        const mail = S.spec.email?.on.includes('every-run') ? S.count?.email : null;
        ui.mail.hidden = !mail;
        if (mail) {
          const shown = mail.lines.slice(0, MAIL_LINES);
          ui.mail.replaceChildren(...[
            el('b', {}, mail.heading), el('span', {}, mail.summary),
            ...shown.map((x) => el('span', { class: 'wf-mail-line' }, el('span', {}, `#${x.publicId} ${x.name}`), x.detail ? el('small', {}, x.detail) : null)),
            mail.count > shown.length ? el('small', {}, `and ${mail.count - shown.length} more`) : null,
          ].filter(Boolean));
        }
      }
      if (ui.script?.isConnected) ui.script.textContent = W.scriptText(S.spec);
    }

    function draw() {
      if (!S.rule) return;
      const act = document.activeElement;
      const held = page.contains(act) || side.contains(act) ? { key: act.dataset?.k, from: act.selectionStart, to: act.selectionEnd } : null;
      const say = says();
      const icons = { when: W.triggerOf(S.spec.trigger?.type)?.[1] ?? 'play', then: W.stepOf(S.spec.actions[0]?.type)?.[1] ?? 'square-check' };
      page.replaceChildren(...[
        bar(), ...notes(),
        el('div', { class: 'wf-cards' },
          card('when', icons.when, 'When', say.when, whenBody()),
          card('records', 'list-filter', 'Records', say.records, recordsBody()),
          card('then', icons.then, 'Then', say.then, thenBody()),
          mailPart() ? card('email', 'mail', 'Email', say.email, emailBody()) : null),
      ].filter(Boolean));
      side.replaceChildren(
        el('section', { class: 'wf-runs', 'aria-label': 'Runs' }, el('h3', {}, 'Runs'), ...runsBody()),
        el('section', { class: 'wf-script', 'aria-label': 'Script' },
          el('h3', {}, 'Script', locked || S.source ? null : el('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost-secondary', title: 'Edit the Script', 'aria-label': 'Edit the Script', dataset: { k: 'edit-source' }, onclick: async () => { await save(); S.source = true; draw(); side.querySelector('.wf-source')?.focus(); } }, lucideEl('code-xml'))),
          ...scriptBody()));
      refresh();
      if (!held?.key) return;
      const back = [page, side].map((n) => n.querySelector(byKey(held.key))).find(Boolean);
      back?.focus({ preventScroll: true });
      if (held.from != null && back?.setSelectionRange && back.type !== 'time') try { back.setSelectionRange(held.from, held.to); } catch {}
    }

    async function tryIt() {
      ui.try.disabled = true;
      const got = await measure();
      if (!got) { toast('The dry run did not finish. Try again.', true); refresh(); return; }
      S.tried = true;
      S.adding = false;
      S.more = false;
      draw();
    }
    async function power(on) {
      await save();
      if (on && S.saved !== edits) { draw(); return; }
      try {
        take(await api('PATCH', `/automations/${id}`, { enabled: on }), { keep: S.saved !== edits });
      } catch (err) { toast(err.message, true); draw(); return; }
      if (S.saved !== edits) save();
      S.tried = false;
      changed();
      const next = on ? (S.count ?? await measure())?.trigger?.next : null;
      toast(on ? `${title()} is on${next ? `. Next run ${W.momentSay(next, S.spec.trigger.zone)}` : ''}` : `${title()} is off`);
      if (on && S.rule.hook && !S.rule.hook.revealed && !S.rule.trigger.secret) await reveal(false);
      draw();
    }
    async function reveal(rotate) {
      try {
        const got = await api('POST', `/automations/${id}/secret`, { rotate });
        S.secret = got.secret;
        S.rule = { ...S.rule, hook: { ...S.rule.hook, revealed: true } };
      } catch (err) { toast(err.message, true); }
      draw();
    }
    async function again(run, btn) {
      btn.disabled = true;
      const one = W.perRecord(S.rule.trigger) ? run.records?.sample?.[0]?.id : null;
      try {
        await api('POST', `/automations/${id}/run`, one ? { record: one } : {});
        await loadRuns();
        const { health, healthReason } = await api('GET', `/automations/${id}`);
        S.rule = { ...S.rule, health, healthReason };
        const s = W.runSay(S.runs[0], table(), { zone: LOCAL_ZONE });
        const bad = s.icon === 'circle-alert';
        toast(bad ? s.more : `${title()} ran again. ${s.more || s.what}`, bad);
        changed();
      } catch (err) { toast(err.message, true); }
      draw();
    }

    page.append(el('div', { class: 'wf-bar' }, el('span', { class: 'wf-say', role: 'status' }, 'Opening the workflow…')));
    const links = allTables().find((t) => t.system === 'integrations');
    const around = Promise.all([
      accountNow().catch(() => null),
      locked ? null : api('GET', '/accounts', undefined, { quiet: true }).catch(() => null),
      links ? api('POST', `/tables/${links.id}/query`, { limit: 200, fields: ['Name'] }).catch(() => ({ items: [] })) : { items: [] },
    ]).then(([me, accounts, found]) => {
      locked ||= !!me && !['architect', 'admin'].includes(me.role);
      S.unread = !accounts;
      S.people = (accounts ?? []).map((a) => ({ name: a.name, email: (a.identities ?? []).map((i) => i.verifiedEmail).find(Boolean) ?? null, me: me?.account?.id === a.id }));
      S.links = found.items.map((x) => x.name).filter(Boolean);
    });
    around.then(load).catch((err) => { page.replaceChildren(hint(entity.deletedAt ? 'This workflow is in the trash. Restore it to change it or turn it on.' : err.message)); });
    whileConnected(page, 'focus', () => { if (!saveTimer && S.saved === edits && !S.source && !document.querySelector('.chip-pop')) load().catch(() => {}); });
    whileConnected(page, 'online', save);
    whileConnected(page, 'visibilitychange', () => { if (document.visibilityState === 'hidden' && saveTimer) save(); });
    return { page, side };
  }

  return { mount, COVERED };
})();
