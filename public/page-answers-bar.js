'use strict';

const heldPicks = new Map();
const PAGE_ANSWERS_SHOWN = 4;
const PICK_MAX = 200;
const PRESS_REFUSED = {
  back: 'You came back to this window just before your press, so nothing was saved. Check the answers and press again.',
  still: 'The screen stood still just before your press, so nothing was saved. Check the answers and press again.',
  moved: 'The page moved or changed just before your press. Check the answers and press again.',
};
const ANSWERING_CLOSED = {
  reader: 'Your role can read answers here, not give them.',
  'signed-out': 'Sign in to answer.',
  'no-accounts': 'Add an account to this weave and sign in to answer.',
};

function pageAnswerBar({ entity, field, file = null, frame, early = [], locked = false }) {
  const Core = globalThis.weavePageAnswers;
  const where = { field: field.name, file: file?.id ?? null };
  const guard = Core.guard();
  const top = Core.guard();
  const end = Core.guard();
  const stood = (part) => part.steady({ trusted: true, key: true });
  let page = null;
  let picks = new Map();
  let trails = new Map();
  let answers = [];
  let lastSave = null;
  let note = '';
  let busy = false;
  let drawn = false;
  let open = false;
  let listed = '';
  let long = '';
  let unread = false;
  let shown = null;
  let spot = '';
  let watching = false;
  let gone = false;
  let wire = null;
  let lost = false;
  let reads = 0;
  let lift = 0;
  let keyed = false;
  let held = false;
  let settling;
  let rested = 0;
  const height = () => Math.round(bar.getBoundingClientRect().top);
  const LINE_MS = 1000;
  const STEP_BACK_MS = 5000;
  const said = el('div', { class: 'page-answers-said', role: 'status' });
  const button = (label, cls = '', attrs = {}) => el('button', { type: 'button', class: `btn ${cls}`, ...attrs }, label);
  const clear = button('Clear', '', { onclick: () => { picks.clear(); trails.clear(); note = ''; told(); } });
  const save = button('Save', 'btn-primary page-answers-save');
  const undo = button('Undo', 'page-answers-undo');
  const fresh = button('Load the new page', 'btn-primary page-answers-fresh', { onclick: () => saves.flush().finally(() => location.reload()) });
  const bar = el('section', { class: 'page-answers', 'aria-label': 'Answers to this page', hidden: '' }, said, el('div', { class: 'page-answers-actions' }, clear, undo, save, fresh));
  const saved = () => Core.forPage(answers, where);
  const counted = (n) => `${n} ${n === 1 ? 'answer' : 'answers'}`;
  const line = (cls, ...kids) => el('p', { class: `page-answers-${cls}` }, ...kids);
  const closed = () => ANSWERING_CLOSED[locked ? 'reader' : page.answering];
  const changed = () => gone || (page != null && shown != null && shown !== page.page);

  function label() {
    save.textContent = unread ? 'Scroll to read all' : `Save ${counted(picks.size)}`;
    save.disabled = busy || unread;
  }
  function turn() {
    unread = listed !== '';
    said.scrollTop = 0;
    top.stir();
    guard.stir();
    label();
  }
  function reading() {
    const box = said.getBoundingClientRect();
    const rows = listed ? said.querySelector('.page-answers-list').getBoundingClientRect() : box;
    const below = rows.bottom - box.bottom;
    const size = listed && below + said.scrollTop > 1 ? [box.height, rows.height].map(Math.round).join() : '';
    if (size !== long) {
      long = size;
      for (const [name, value] of [['tabindex', 0], ['aria-label', 'Answers not saved yet. Scroll to the end to turn on Save.']]) size ? said.setAttribute(name, value) : said.removeAttribute(name);
      if (size) turn();
    }
    if (!listed || !unread && stood(end)) return;
    const inView = [box.top + 1, box.bottom - 1].every((y) => said.contains(document.elementFromPoint(box.left + box.width / 2, y)));
    const atEnd = inView && below <= 1;
    if (!inView) top.stir();
    if (unread && size && !stood(top)) said.scrollTop = 0;
    else if (unread === atEnd) {
      unread = !atEnd;
      end.stir();
      guard.stir();
      label();
    }
  }
  function look(pressing = false) {
    guard.look(document.hasFocus() && !document.hidden, pressing);
    reading();
    const now = [save, undo].map((n) => { const r = n.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(); }).join(' ');
    const view = ['offsetLeft', 'offsetTop', 'scale'].map((k) => Math.round((visualViewport?.[k] ?? 0) * 100)).join();
    if (`${now} ${view}` !== spot) { spot = `${now} ${view}`; guard.stir(); }
  }
  function watch() {
    watching = bar.isConnected && (picks.size > 0 || lastSave != null);
    if (!watching) return;
    look();
    for (const part of [guard, top, end]) part.drawn();
    requestAnimationFrame(watch);
  }

  const lines = (rows) => {
    const by = new Map();
    for (const row of rows) by.set(row.choice, [...(by.get(row.choice) ?? []), row]);
    return [...by].map(([choice, list]) => el('div', { class: 'page-answers-line' },
      el('dt', {}, choice),
      el('dd', {}, ...list.map(({ text, aside }) => el('span', { class: 'page-answers-question' }, text, aside ? el('span', { class: 'page-answers-aside' }, aside) : null)))));
  };
  const listOf = (rows) => el('dl', { class: 'page-answers-list' }, ...lines(rows));
  const list = (rows) => {
    const first = [...rows.filter((r) => r.aside), ...rows.filter((r) => !r.aside)];
    const more = rows.length - PAGE_ANSWERS_SHOWN;
    return [
      listOf(open || more < 2 ? rows : first.slice(0, PAGE_ANSWERS_SHOWN)),
      ...(more < 2 ? [] : [button(open ? 'Show fewer' : `Show all ${rows.length}`, 'page-answers-more', { 'aria-expanded': String(open), onclick: () => { open = !open; guard.stir(); paint(); } })]),
    ];
  };

  function waiting() {
    const now = saved();
    return [line('head', 'Not saved yet'), listOf([...picks].reverse().map(([ask, choice]) => {
      const was = [...new Set([now.get(ask)?.choice, ...(trails.get(ask) ?? [])])].filter((c) => c && c !== choice);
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
      ...(old.length && !changed() ? [line('note', old.length === rows.length
        ? 'The page changed after these answers were saved. Pick again to answer the new page.'
        : 'The page changed after the answers marked earlier page. Pick again to answer the new page.')] : []),
    ];
  }

  function stepBack() {
    if (held) settling = setTimeout(stepBack, STEP_BACK_MS);
    else if (lift) rest(0);
  }
  function unsaved() {
    if (!lost && !picks.size) return '';
    return saved().size ? ' Your new picks were not saved, and the earlier answers stand.' : ' Your picks were not saved.';
  }
  function rest(px) {
    clearTimeout(settling);
    if (px) settling = setTimeout(stepBack, STEP_BACK_MS);
    lift = px;
    bar.style.marginTop = px ? `calc(var(--wv-space-8) - ${px}px)` : '';
    rested = height();
  }

  function paint() {
    if (!page) return;
    const picking = picks.size > 0 && !changed() && !page.problem;
    bar.hidden = false;
    if (!note || changed()) rest(0);
    bar.classList.toggle('has-picks', picking);
    clear.hidden = save.hidden = !picking;
    undo.hidden = picking || changed() || !lastSave;
    fresh.hidden = !changed();
    undo.disabled = clear.disabled = busy;
    const extra = changed() ? `This page was replaced while you had it open.${unsaved()} Load the new page to read it and answer.` : note;
    said.replaceChildren(...(page.problem
      ? [line('note', `Weave can't read this page's questions: ${page.problem}.`)]
      : [...(picking ? waiting() : standing()), ...(closed() ? [line('aside', closed())] : []), ...(extra ? [line('note', extra)] : [])]));
    const now = picking ? said.querySelector('.page-answers-list').innerHTML : '';
    if (now !== listed) { listed = now; turn(); }
    reading();
    label();
    if (extra && !unread) said.scrollTop = said.scrollHeight;
    if (!watching) { guard.begin(); watch(); }
  }

  const tell = () => frame.contentWindow?.postMessage({ weave: 'answers', answers: page ? page.questions
    .map((q) => ({ ask: q.id, choice: picks.get(q.id) ?? saved().get(q.id)?.choice })).filter((a) => a.choice) : [] }, '*');
  const told = () => { guard.stir(); tell(); paint(); };

  function pick(ask, sent) {
    const q = page?.questions.find((x) => x.id === ask);
    const choice = typeof sent === 'string' && sent.length <= PICK_MAX ? Core.plain(sent) : '';
    if (!q || closed() || changed() || !q.options.includes(choice)) return;
    const stands = saved().get(ask);
    const held = picks.get(ask);
    if (held ? held === choice : stands?.current && stands.choice === choice) return;
    if (held) trails.set(ask, [...new Set([...(trails.get(ask) ?? []), held])]);
    picks.delete(ask);
    if (!stands?.current || stands.choice !== choice) picks.set(ask, choice);
    note = '';
    told();
  }

  const url = `/entities/${entity.id}`;
  function quit() { bar.remove(); removeEventListener('message', heard); }
  async function load() {
    const turn = ++reads;
    const read = await api('GET', `${url}/page?field=${encodeURIComponent(field.name)}${file ? `&file=${file.id}` : ''}`);
    if (turn !== reads) return;
    if (!read.questions.length && !read.problem) return quit();
    lost = lost || picks.size > 0 && read.page !== page.page;
    page = read;
    answers = entity.answers = read.answers;
    const key = `${entity.id}\n${field.name}\n${where.file ?? ''}\n${read.page}`;
    if (!heldPicks.has(key)) heldPicks.set(key, [new Map(), new Map()]);
    [picks, trails] = heldPicks.get(key);
    for (const [ask, a] of saved()) if (a.current && picks.get(ask) === a.choice) picks.delete(ask);
    return told();
  }
  const reload = () => load().catch((err) => { gone = gone || err.code === 'not-found'; paint(); });

  function heard(e) {
    if (frame.isConnected) drawn = true;
    else if (drawn) { removeEventListener('message', heard); return; }
    if (e.source !== frame.contentWindow || !e.data) return;
    if (e.data.weave === 'frame-height') guard.stir();
    else if (e.data.weave === 'answers-ready') tell();
    else if (e.data.weave === 'answers-open') {
      if (wire) gone = true;
      else [wire, shown] = [e.ports[0], e.data.page];
      if (changed()) paint();
    } else if (e.data.weave === 'answer-pick' && !busy && navigator.userActivation?.isActive !== false) pick(e.data.ask, e.data.choice);
  }
  const alive = () => new Promise((done) => {
    const late = setTimeout(done, LINE_MS, false);
    if (!wire) return;
    wire.onmessage = () => { clearTimeout(late); done(true); };
    wire.postMessage(1);
  });
  bar.addEventListener('pointerdown', () => { held = true; });
  for (const type of ['pointerup', 'pointercancel']) whileConnected(bar, type, () => { held = false; });
  whileConnected(bar, 'scroll', (e) => { if (lift && !held && !bar.contains(e.target) && height() !== rested) stepBack(); }, true);
  whileConnected(bar, 'pointerover', (e) => { if (lift && e.pointerType === 'mouse' && !bar.contains(e.target)) rest(0); });
  for (const e of early) heard(e);
  addEventListener('message', heard);
  for (const type of ['focus', 'blur']) whileConnected(bar, type, () => look());
  if (globalThis.visualViewport) for (const type of ['scroll', 'resize']) visualViewport.addEventListener(type, () => { if (watching) look(); });
  whileConnected(bar, 'fullscreenchange', () => guard.leave());
  whileConnected(bar, 'visibilitychange', () => { guard.leave(); if (page && !busy && !document.hidden) reload(); });

  const pressed = (node, run) => {
    node.addEventListener('pointerdown', (e) => { look(true); if (e.isTrusted) guard.press(e.timeStamp); });
    node.addEventListener('keydown', (e) => {
      if (!['Enter', ' '].includes(e.key)) return;
      if (e.repeat) return e.preventDefault();
      look(true);
      keyed = true;
      if (e.isTrusted) guard.press(e.timeStamp);
    });
    node.addEventListener('click', async (e) => {
      const key = e.detail === 0 && !keyed;
      keyed = false;
      if (busy) return;
      look(true);
      if (!guard.steady({ trusted: e.isTrusted, key })) {
        if (!e.isTrusted) return;
        const top = node.getBoundingClientRect().top;
        note = PRESS_REFUSED[guard.refuse(key)];
        paint();
        rest(lift + node.getBoundingClientRect().top - top);
        return;
      }
      busy = true;
      reads++;
      note = '';
      const body = {
        ...where, page: shown, answers: [...picks].map(([ask, choice]) => ({ ask, choice })), seen: Object.fromEntries([...saved()].map(([ask, a]) => [ask, a.save])),
      };
      paint();
      try {
        answers = entity.answers = (await run(body)).answers;
        reads++;
        guard.begin();
      } catch (err) {
        note = err.message;
        if (['conflict', 'stale', 'not-found'].includes(err.code)) await reload();
      }
      busy = false;
      told();
    });
  };
  pressed(save, async (body) => {
    if (!(await alive())) {
      gone = true;
      throw new Error('This page is no longer open here, so nothing was saved. Load it again, then answer');
    }
    const res = await api('POST', `${url}/answers`, body);
    lastSave = res.save;
    picks.clear();
    trails.clear();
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
