'use strict';

const heldPicks = new Map();
const PAGE_ANSWERS_SHOWN = 4;

function pageAnswerBar({ entity, field, file = null, frame, locked = false }) {
  const Core = globalThis.weavePageAnswers;
  const where = { field: field.name, file: file?.id ?? null };
  const guard = Core.guard();
  let page = null;
  let picks = new Map();
  let answers = [];
  let lastSave = null;
  let note = '';
  let busy = false;
  let drawn = false;
  let open = false;
  const said = el('div', { class: 'page-answers-said', role: 'status' });
  const button = (label, cls = '', attrs = {}) => el('button', { type: 'button', class: `btn ${cls}`, ...attrs }, label);
  const clear = button('Clear', '', { onclick: () => { picks.clear(); note = ''; told(); } });
  const save = button('Save', 'btn-primary page-answers-save');
  const undo = button('Undo', 'page-answers-undo');
  const bar = el('section', { class: 'page-answers', 'aria-label': 'Answers to this page', hidden: '' }, said, el('div', { class: 'page-answers-actions' }, clear, undo, save));
  const saved = () => Core.forPage(answers, where);
  const counted = (n) => `${n} ${n === 1 ? 'answer' : 'answers'}`;

  const lines = (rows) => {
    const by = new Map();
    for (const row of rows) by.set(row.choice, [...(by.get(row.choice) ?? []), row]);
    return [...by].map(([choice, list]) => el('div', { class: 'page-answers-line' },
      el('dt', {}, choice),
      el('dd', {}, ...list.map(({ text, aside }) => el('span', { class: 'page-answers-question' }, text, aside ? el('span', { class: 'page-answers-aside' }, aside) : null)))));
  };
  const list = (rows) => {
    const first = [...rows.filter((r) => r.aside), ...rows.filter((r) => !r.aside)];
    const more = rows.length - PAGE_ANSWERS_SHOWN;
    return [
      el('dl', { class: 'page-answers-list' }, ...lines(open || more < 2 ? rows : first.slice(0, PAGE_ANSWERS_SHOWN))),
      ...(more < 2 ? [] : [button(open ? 'Show fewer' : `Show all ${rows.length}`, 'page-answers-more', { 'aria-expanded': String(open), onclick: () => { open = !open; guard.stir(); paint(); } })]),
    ];
  };

  function paint() {
    if (!page) return;
    const now = saved();
    bar.hidden = false;
    bar.classList.toggle('has-picks', picks.size > 0);
    clear.hidden = save.hidden = !picks.size;
    undo.hidden = picks.size > 0 || !lastSave;
    save.textContent = `Save ${counted(picks.size)}`;
    save.disabled = undo.disabled = clear.disabled = busy;
    const warn = note ? el('p', { class: 'page-answers-note' }, note) : null;
    if (page.problem) {
      said.replaceChildren(el('p', { class: 'page-answers-note' }, `Weave can't read this page's questions: ${page.problem}.`));
      return;
    }
    if (picks.size) {
      said.replaceChildren(el('p', { class: 'page-answers-head' }, 'Not saved yet'),
        ...list([...picks].reverse().map(([ask, { choice, was }]) => ({ choice, text: page.questions.find((q) => q.id === ask).question, aside: was ? `was ${was}` : null }))),
        ...(warn ? [warn] : []));
      return;
    }
    const rows = [...now.values()];
    if (!rows.length) {
      said.replaceChildren(el('p', { class: 'page-answers-head' }, `${page.questions.length} ${page.questions.length === 1 ? 'question' : 'questions'} on this page, none answered`), ...(warn ? [warn] : []));
      return;
    }
    const last = rows.reduce((a, b) => (b.at > a.at ? b : a));
    const people = [...new Set(rows.map((a) => a.by))];
    const old = rows.filter((a) => !a.current);
    const known = new Set(page.questions.map((q) => q.id));
    const done = rows.filter((a) => known.has(a.ask)).length;
    const from = [...new Set(rows.map((a) => (a.copied ? `copied from ${a.copied}` : a.imported ? 'brought in by an import' : null)).filter(Boolean))];
    said.replaceChildren(
      el('p', { class: 'page-answers-head' }, `Saved by ${people.join(' and ')}, `, whenEl(last.at), ` · ${done} of ${page.questions.length} answered`),
      ...(from.length ? [el('p', { class: 'page-answers-aside' }, `Some answers were ${from.join(' and ')}.`)] : []),
      ...list(rows.map((a) => ({ choice: a.choice, text: a.question, aside: !a.current && old.length < rows.length ? 'earlier page' : null }))),
      ...(old.length ? [el('p', { class: 'page-answers-note' }, old.length === rows.length
        ? 'The page changed after these answers were saved. Pick again to answer the new page.'
        : 'The page changed after the answers marked earlier page. Pick again to answer the new page.')] : []),
      ...(warn ? [warn] : []));
  }

  const tell = () => frame.contentWindow?.postMessage({ weave: 'answers', answers: [
    ...[...saved().values()].filter((a) => !picks.has(a.ask)).map((a) => ({ ask: a.ask, choice: a.choice })),
    ...[...picks].map(([ask, { choice }]) => ({ ask, choice })),
  ] }, '*');
  const told = () => { guard.stir(); tell(); paint(); };

  function pick(ask, sent) {
    const q = page?.questions.find((x) => x.id === ask);
    const choice = Core.plain(sent);
    if (!q || !q.options.includes(choice)) return;
    const stands = saved().get(ask);
    const before = picks.get(ask)?.choice ?? stands?.choice;
    if (before === choice && (picks.has(ask) || stands?.current)) return;
    picks.delete(ask);
    if (!stands?.current || stands.choice !== choice) picks.set(ask, { choice, ...(before && before !== choice ? { was: before } : {}) });
    note = '';
    told();
  }

  const heard = (e) => {
    if (frame.isConnected) drawn = true;
    else if (drawn) { removeEventListener('message', heard); return; }
    if (e.source !== frame.contentWindow || !e.data) return;
    if (e.data.weave === 'frame-height') { guard.stir(); return; }
    if (e.data.weave === 'answers-ready') { tell(); return; }
    if (e.data.weave !== 'answer-pick' || locked || busy) return;
    if (navigator.userActivation && !navigator.userActivation.isActive) return;
    pick(e.data.ask, e.data.choice);
  };
  addEventListener('message', heard);
  whileConnected(bar, 'visibilitychange', () => guard.stir());

  const pressed = (node, run) => {
    node.addEventListener('pointerdown', (e) => { if (e.isTrusted) guard.press(); });
    node.addEventListener('click', async (e) => {
      if (busy) return;
      if (!guard.steady({ trusted: e.isTrusted, key: e.detail === 0 })) {
        if (!e.isTrusted) return;
        note = 'The page moved or changed just before your press. Check the answers and press again.';
        paint();
        return;
      }
      busy = true;
      note = '';
      paint();
      try { await run(); } catch (err) { note = err.message; }
      busy = false;
      guard.stir();
      tell();
      paint();
    });
  };
  const keep = (res) => { answers = entity.answers = res.answers; };
  pressed(save, async () => {
    const res = await api('POST', `/entities/${entity.id}/answers`, { ...where, page: page.page, answers: [...picks].map(([ask, { choice }]) => ({ ask, choice })) });
    lastSave = res.save;
    picks.clear();
    keep(res);
  });
  pressed(undo, async () => {
    const res = await api('POST', `/entities/${entity.id}/answers/undo`, { save: lastSave });
    lastSave = null;
    keep(res);
  });

  api('GET', `/entities/${entity.id}/page?field=${encodeURIComponent(field.name)}${file ? `&file=${file.id}` : ''}`).then((read) => {
    if (!read.questions.length && !read.problem) { bar.remove(); removeEventListener('message', heard); return; }
    page = read;
    answers = read.answers;
    const key = `${entity.id}\n${field.name}\n${where.file ?? ''}\n${read.page}`;
    if (!heldPicks.has(key)) heldPicks.set(key, picks);
    picks = heldPicks.get(key);
    told();
  }, () => { bar.remove(); removeEventListener('message', heard); });
  return bar;
}
