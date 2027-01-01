'use strict';

const heldPicks = new Map();
const PAGE_ANSWERS_SHOWN = 4;
const PICK_MAX = 200;
const ANSWERING_CLOSED = {
  reader: 'Your role can read answers here, not give them.',
  'signed-out': 'Sign in to answer.',
  'no-accounts': 'Add an account to this weave and sign in to answer.',
};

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
  let shown = null;
  let spot = '';
  let watching = false;
  let gone = false;
  const said = el('div', { class: 'page-answers-said', role: 'status' });
  const button = (label, cls = '', attrs = {}) => el('button', { type: 'button', class: `btn ${cls}`, ...attrs }, label);
  const clear = button('Clear', '', { onclick: () => { picks.clear(); note = ''; told(); } });
  const save = button('Save', 'btn-primary page-answers-save');
  const undo = button('Undo', 'page-answers-undo');
  const bar = el('section', { class: 'page-answers', 'aria-label': 'Answers to this page', hidden: '' }, said, el('div', { class: 'page-answers-actions' }, clear, undo, save));
  const saved = () => Core.forPage(answers, where);
  const counted = (n) => `${n} ${n === 1 ? 'answer' : 'answers'}`;
  const line = (cls, ...kids) => el('p', { class: `page-answers-${cls}` }, ...kids);
  const closed = () => ANSWERING_CLOSED[locked ? 'reader' : page.answering];
  const changed = () => gone || (shown != null && shown !== page.page);

  function look() {
    const now = [save, undo].map((n) => { const r = n.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(); }).join(' ');
    if (now !== spot) { spot = now; guard.stir(); }
  }
  function watch() {
    watching = bar.isConnected && (picks.size > 0 || lastSave != null);
    if (!watching) return;
    look();
    requestAnimationFrame(watch);
  }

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

  function waiting() {
    const now = saved();
    return [line('head', 'Not saved yet'), ...list([...picks].reverse().map(([ask, { choice, trail }]) => {
      const was = [...new Set([now.get(ask)?.choice, ...trail])].filter((c) => c && c !== choice);
      return { choice, text: page.questions.find((q) => q.id === ask).question, aside: was.length ? `was ${was.join(', ')}` : null };
    }))];
  }
  function standing() {
    const rows = [...saved().values()];
    const { length } = page.questions;
    if (!rows.length) return [line('head', `${length} ${length === 1 ? 'question' : 'questions'} on this page, none answered`)];
    const last = rows.reduce((a, b) => (b.at > a.at ? b : a));
    const people = [...new Set(rows.map((a) => a.by))];
    const old = rows.filter((a) => !a.current);
    const known = new Set(page.questions.map((q) => q.id));
    const from = [...new Set(rows.map((a) => (a.copied ? `copied from ${a.copied}` : a.imported ? 'brought in by an import' : null)).filter(Boolean))];
    return [
      line('head', `Saved by ${people.join(' and ')}, `, whenEl(last.at), ` · ${rows.filter((a) => known.has(a.ask)).length} of ${length} answered`),
      ...(from.length ? [line('aside', `Some answers were ${from.join(' and ')}.`)] : []),
      ...list(rows.map((a) => ({ choice: a.choice, text: a.question, aside: !a.current && old.length < rows.length ? 'earlier page' : null }))),
      ...(old.length ? [line('note', old.length === rows.length
        ? 'The page changed after these answers were saved. Pick again to answer the new page.'
        : 'The page changed after the answers marked earlier page. Pick again to answer the new page.')] : []),
    ];
  }

  function paint() {
    if (!page) return;
    const picking = picks.size > 0 && !changed() && !page.problem;
    bar.hidden = false;
    bar.classList.toggle('has-picks', picking);
    clear.hidden = save.hidden = !picking;
    undo.hidden = picking || !lastSave;
    save.textContent = `Save ${counted(picks.size)}`;
    save.disabled = undo.disabled = clear.disabled = busy;
    const extra = changed() ? 'This page changed since you opened it. Reload to answer the new one.' : note;
    said.replaceChildren(...(page.problem
      ? [line('note', `Weave can't read this page's questions: ${page.problem}.`)]
      : [...(picking ? waiting() : standing()), ...(closed() ? [line('aside', closed())] : []), ...(extra ? [line('note', extra)] : [])]));
    if (!watching) watch();
  }

  const tell = () => frame.contentWindow?.postMessage({ weave: 'answers', answers: page ? page.questions
    .map((q) => ({ ask: q.id, choice: picks.get(q.id)?.choice ?? saved().get(q.id)?.choice })).filter((a) => a.choice) : [] }, '*');
  const told = () => { guard.stir(); tell(); paint(); };

  function pick(ask, sent) {
    const q = page?.questions.find((x) => x.id === ask);
    const choice = typeof sent === 'string' && sent.length <= PICK_MAX ? Core.plain(sent) : '';
    if (!q || closed() || changed() || !q.options.includes(choice)) return;
    const stands = saved().get(ask);
    const held = picks.get(ask);
    if (held ? held.choice === choice : stands?.current && stands.choice === choice) return;
    picks.delete(ask);
    if (!stands?.current || stands.choice !== choice) picks.set(ask, { choice, trail: held ? [...held.trail, held.choice] : [] });
    note = '';
    told();
  }

  const url = `/entities/${entity.id}`;
  function quit() { bar.remove(); removeEventListener('message', heard); }
  async function load() {
    const read = await api('GET', `${url}/page?field=${encodeURIComponent(field.name)}${file ? `&file=${file.id}` : ''}`);
    if (!read.questions.length && !read.problem) return quit();
    page = read;
    answers = entity.answers = read.answers;
    const key = `${entity.id}\n${field.name}\n${where.file ?? ''}\n${read.page}`;
    if (!heldPicks.has(key)) heldPicks.set(key, new Map());
    picks = heldPicks.get(key);
    for (const [ask, a] of saved()) if (a.current && picks.get(ask)?.choice === a.choice) picks.delete(ask);
    return told();
  }
  const reload = () => load().catch((err) => { gone = gone || err.code === 'not-found'; paint(); });

  function heard(e) {
    if (frame.isConnected) drawn = true;
    else if (drawn) { removeEventListener('message', heard); return; }
    if (e.source !== frame.contentWindow || !e.data) return;
    if (e.data.weave === 'frame-height') guard.stir();
    else if (e.data.weave === 'answers-ready') tell();
    else if (e.data.weave === 'answers-shown') {
      if (shown === e.data.page || typeof e.data.page !== 'string') return;
      shown = e.data.page;
      if (page && changed()) reload(); else paint();
    } else if (e.data.weave === 'answer-pick' && !busy && navigator.userActivation?.isActive !== false) pick(e.data.ask, e.data.choice);
  }
  addEventListener('message', heard);
  whileConnected(bar, 'visibilitychange', () => { guard.stir(); if (page && !busy && !document.hidden) reload(); });

  const pressed = (node, run) => {
    node.addEventListener('pointerdown', (e) => { look(); if (e.isTrusted) guard.press(e.timeStamp); });
    node.addEventListener('click', async (e) => {
      if (busy) return;
      look();
      if (!guard.steady({ trusted: e.isTrusted, key: e.detail === 0 })) {
        if (!e.isTrusted) return;
        note = 'The page moved or changed just before your press. Check the answers and press again.';
        paint();
        return;
      }
      busy = true;
      note = '';
      paint();
      try {
        answers = entity.answers = (await run()).answers;
      } catch (err) {
        note = err.message;
        if (['conflict', 'stale', 'not-found'].includes(err.code)) await reload();
      }
      busy = false;
      told();
    });
  };
  pressed(save, async () => {
    const res = await api('POST', `${url}/answers`, {
      ...where, page: page.page, answers: [...picks].map(([ask, { choice }]) => ({ ask, choice })), seen: Object.fromEntries([...saved()].map(([ask, a]) => [ask, a.save])),
    });
    lastSave = res.save;
    picks.clear();
    return res;
  });
  pressed(undo, async () => {
    const res = await api('POST', `${url}/answers/undo`, { save: lastSave });
    lastSave = null;
    return res;
  });

  load().catch(quit);
  return bar;
}
