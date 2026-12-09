(function (root) {
  const DAY = 86400000;
  const PRICE = /^(\D*?)(\d+(?:\.\d+)?)$/;

  const parse = (price) => {
    const m = String(price ?? '').trim().match(PRICE);
    return m ? { sign: m[1], amount: Number(m[2]) } : null;
  };
  const perDay = (price) => {
    const p = parse(price);
    return p ? `${p.sign}${(p.amount / 30).toFixed(2)}` : null;
  };
  const monthly = (price, seats) => {
    const p = parse(price);
    return p ? `${p.sign}${(p.amount * seats).toFixed(2)}` : null;
  };
  const longDate = (at) => new Date(at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
  const count = (n) => Number(n ?? 0).toLocaleString('en-US');

  const seatRow = (price, label) => (price
    ? { label, value: `${price} a month`, note: `${perDay(price)} a day` }
    : { label, value: 'Priced at checkout', note: 'Shown before you pay' });
  const observerRow = { label: 'Each Observer', value: 'Free', note: 'Reads and comments' };
  const seatAnswer = { q: 'Who needs a seat?', a: 'Each Editor and Architect takes one seat. Observers read and comment for free.' };
  const cancelAnswer = { q: 'Can I stop paying later?', a: 'Yes. Cancel on the billing page. A canceled seat keeps working until the end of the month you paid for.' };

  function pre({ days, seatPrice = null, reminders = false, now = Date.now() }) {
    const ends = longDate(now + days * DAY);
    return {
      kind: 'pre',
      headline: `Build your workspace free until ${ends}`,
      lead: `For ${days} days you, your team and your AI app create and edit the same records.`,
      sections: [
        { id: 'outcome', title: 'Workspace features', items: [
          'Records, documents and automations in one workspace',
          'Your AI app reads and edits what your team sees',
        ] },
        { id: 'price', title: 'Pricing', rows: [
          seatRow(seatPrice, 'Each Editor or Architect, after the trial'),
          observerRow,
          { label: 'Free trial', value: `${days} days`, note: 'Every role, every feature' },
        ] },
        { id: 'faq', title: 'Questions', items: [
          { q: 'Do I need a card to start?', a: 'No. The trial starts when you create the workspace, and weave asks for no payment details.' },
          { q: 'What if I forget the trial is running?', a: reminders
            ? 'weave emails every Architect three days before the trial ends and again on its last day.'
            : 'The sidebar counts down the last three days and links to the billing page.' },
          { q: 'What happens when the trial ends?', a: 'Nothing is deleted. Editors and Architects read and comment until the workspace has a paid seat.' },
          seatAnswer,
          cancelAnswer,
        ] },
      ],
      fine: `Free until ${ends}. No card needed.`,
      cta: 'Start free trial',
    };
  }

  function post({ workspace, seatPrice = null, endedAt, usage = {}, seats = 0, architect = false }) {
    const need = Math.max(1, seats);
    const total = monthly(seatPrice, need);
    return {
      kind: 'post',
      headline: `Keep building ${workspace}`,
      lead: `The free trial ended on ${longDate(endedAt)}. Nothing was deleted, and Editors and Architects read and comment until the workspace has a paid seat.`,
      sections: [
        { id: 'proof', title: 'Your workspace', stats: [
          { label: usage.records === 1 ? 'record' : 'records', value: count(usage.records) },
          { label: usage.tables === 1 ? 'table' : 'tables', value: count(usage.tables) },
          { label: usage.people === 1 ? 'member' : 'members', value: count(usage.people) },
        ] },
        { id: 'price', title: 'Pricing', rows: [
          seatRow(seatPrice, 'Each Editor or Architect'),
          observerRow,
          total
            ? { label: `${need} ${need === 1 ? 'seat' : 'seats'} for this workspace`, value: `${total} a month`, note: `${perDay(total)} a day` }
            : { label: `${need} ${need === 1 ? 'seat' : 'seats'} for this workspace`, value: 'Priced at checkout', note: 'Shown before you pay' },
        ] },
        { id: 'faq', title: 'Questions', items: [
          { q: 'Was anything deleted?', a: 'No. Every table, record and document from the trial is still in the workspace.' },
          { q: 'Can I buy fewer seats?', a: 'Yes. Anyone without a seat can read and comment. An Architect changes roles on the Members page.' },
          seatAnswer,
          cancelAnswer,
        ] },
      ],
      fine: architect ? 'Observers stay free. Cancel any time on this page.' : 'Ask an Architect of this workspace to buy seats.',
      cta: architect ? 'Buy seats' : null,
    };
  }

  const model = (kind, data) => (kind === 'pre' ? pre(data) : post(data));

  function render(m, { onAction, doc = root.document } = {}) {
    const make = (tag, attrs = {}, ...kids) => {
      const n = doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) n.setAttribute(k, v === true ? '' : v);
      n.append(...kids.flat().filter((k) => k != null && k !== false));
      return n;
    };
    const button = (where) => {
      if (!m.cta) return null;
      const b = make('button', { type: 'button', class: `paywall-cta ${where === 'dock' ? 'paywall-cta-float' : 'paywall-cta-section'}`, 'data-cta': where }, m.cta);
      b.addEventListener('click', () => onAction?.(b));
      return b;
    };
    const body = (s) => {
      if (s.items && s.id === 'faq') return make('div', { class: 'paywall-faq' }, s.items.map((i) => make('details', {}, make('summary', {}, i.q), make('p', {}, i.a))));
      if (s.items) return make('ul', { class: 'paywall-list' }, s.items.map((i) => make('li', {}, i)));
      if (s.rows) return make('dl', { class: 'paywall-rows' }, s.rows.map((r) => make('div', { class: 'paywall-row' }, make('dt', {}, r.label), make('dd', {}, make('strong', {}, r.value), make('small', {}, r.note)))));
      if (s.stats) return make('div', { class: 'paywall-stats' }, s.stats.map((x) => make('div', { class: 'paywall-stat' }, make('strong', {}, x.value), make('span', {}, x.label))));
      return null;
    };
    return make('section', { class: 'paywall', 'data-kind': m.kind, 'aria-labelledby': `paywall-${m.kind}-h` },
      make('div', { class: 'paywall-intro' }, make('h1', { class: 'paywall-head', id: `paywall-${m.kind}-h` }, m.headline), make('p', { class: 'paywall-lead' }, m.lead)),
      m.sections.map((s) => make('div', { class: 'paywall-section', 'data-section': s.id }, make('h2', {}, s.title), body(s), button(s.id))),
      make('div', { class: 'paywall-dock' }, make('p', { class: 'paywall-fine' }, m.fine), button('dock')));
  }

  root.WeavePaywall = { perDay, monthly, model, render };
})(globalThis);
