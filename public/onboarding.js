'use strict';
function onboard(defaultName) {
  const STEPS = [
    { icon: 'lucide:sparkles', title: 'Welcome to weave' },
    { icon: 'lucide:house', title: 'Your workspace', line: 'Rename it anytime from the sidebar.' },
    { icon: 'lucide:layout-grid', title: 'Your first space' },
  ];
  const back = el('div', { id: 'modal-back', class: 'wv-onboard-back' });
  const dots = el('div', { class: 'wv-onboard-dots', 'aria-hidden': 'true' }, ...STEPS.map(() => el('span')));
  const marker = el('span', { class: 'visually-hidden' });
  const iconSlot = el('div', { class: 'wv-onboard-icon' });
  const heading = el('h2', {});
  const line = el('p', { class: 'wv-onboard-line' });
  const body = el('div', { class: 'wv-onboard-body' });
  const skip = el('button', { class: 'btn wv-onboard-skip', type: 'button', onclick: () => leave() }, 'Skip setup');
  const actions = el('div', { class: 'actions' }, skip);
  const box = el('div', { id: 'modal', class: 'wv-onboard' }, dots, marker, iconSlot, heading, line, body, actions);
  back.append(box);
  holdPage(back, box);
  let name = defaultName;
  let busy = false;
  const leave = () => finish(box.dataset.step === '3' ? { name } : {});

  const primary = (label, run) => el('button', { class: 'btn btn-primary wv-onboard-next', type: 'button', onclick: run }, label);
  function show(i) {
    const step = STEPS[i];
    box.dataset.step = String(i + 1);
    [...dots.children].forEach((d, k) => { d.classList.toggle('on', k <= i); d.classList.toggle('done', k < i); });
    marker.textContent = `Step ${i + 1} of ${STEPS.length}`;
    const icon = iconEl(step.icon, 'wv-icon wv-onboard-glyph');
    iconSlot.replaceChildren(icon);
    heading.textContent = step.title;
    line.textContent = step.line ?? '';
    line.hidden = !step.line;
    actions.querySelector('.wv-onboard-next')?.remove();
    let focus;
    if (i === 0) {
      body.replaceChildren();
      actions.append(focus = primary('Get started', () => show(1)));
    } else if (i === 1) {
      const input = el('input', { name: 'name', value: name, class: 'form-control', 'aria-label': 'Workspace name', autocomplete: 'off', spellcheck: 'false' });
      input.addEventListener('input', () => { name = input.value; });
      const form = el('form', { class: 'wv-onboard-form' }, input);
      form.addEventListener('submit', (e) => { e.preventDefault(); name = input.value; show(2); });
      body.replaceChildren(form);
      actions.append(primary('Continue', () => form.requestSubmit()));
      focus = input;
    } else {
      body.replaceChildren(el('div', { class: 'wv-start-templates' },
        ...WeaveStarters.TEMPLATES.filter((t) => t.featured).map((t) => el('button', {
          class: 'wv-start-template', type: 'button', dataset: { template: t.id },
          onclick: () => finish({ name, template: t }),
        },
        el('span', { class: 'wv-start-title' }, t.title),
        el('span', { class: 'wv-start-blurb' }, t.blurb)))));
      actions.append(focus = primary('Start with your empty workspace', () => finish({ name })));
    }
    focus.focus();
    if (i === 1) focus.select();
    if (icon?.classList.contains('mi')) playIcon(icon);
  }

  async function finish(choice = {}) {
    if (busy) return;
    busy = true;
    const controls = [...box.querySelectorAll('button, input')];
    for (const c of controls) c.disabled = true;
    if (choice.template) toast(`Setting up ${choice.template.title}…`);
    try {
      const done = await api('POST', '/onboarding', { ...(choice.name != null ? { name: choice.name } : {}), ...(choice.template ? { template: choice.template.id } : {}) });
      const base = WS_PREFIX ? done.url : '/';
      location.href = base + (done.table ? `#/table/${done.table}` : '#/');
      if (location.pathname === base) location.reload();
    } catch (err) {
      busy = false;
      for (const c of controls) c.disabled = false;
      toast(err.message, true);
      if (choice.name != null) show(1);
    }
  }

  whileConnected(back, 'keydown', (e) => { if (e.key === 'Escape' && !e.target.closest?.('#wv-toasts')) { e.preventDefault(); leave(); } });
  show(0);
}
