(function (root) {
  const ICON = {
    up: '<circle cx="12" cy="12" r="10"/><path d="m16 12-4-4-4 4"/><path d="M12 16V8"/>',
    turn: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    off: '<path d="m2 2 20 20"/><path d="M5.782 5.782A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.307-.193"/><path d="M21.532 16.5A4.5 4.5 0 0 0 17.5 10h-1.79A7.008 7.008 0 0 0 10 5.07"/>',
  };
  const make = (tag, cls) => Object.assign(document.createElement(tag), {className: cls});
  const put = (n, text) => { if (n.textContent !== text) n.textContent = text; };

  function draw(slot, v, press) {
    let b = slot.querySelector('.update-btn'), note = slot.querySelector('.update-note'), say = slot.querySelector('.update-say');
    if (!say) { say = make('span', 'update-say'); say.setAttribute('role', 'status'); slot.append(say); }
    if (!v) { put(say, ''); b?.remove(); note?.remove(); return; }
    if (!b) {
      b = make('button', 'update-btn');
      b.type = 'button';
      b.append(make('i', ''), make('span', ''));
      slot.prepend(b);
    }
    if (b.dataset.icon !== v.icon) {
      b.dataset.icon = v.icon;
      b.firstChild.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[v.icon]}</svg>`;
    }
    put(b.lastChild, v.label);
    b.dataset.tone = v.tone ?? 'work';
    b.setAttribute('aria-label', v.name);
    b.setAttribute(slot.dataset.hint || 'title', v.note ? `${v.note} ${v.name}.` : v.name);
    b.setAttribute('aria-busy', String(!!v.busy));
    b.setAttribute('aria-disabled', String(!v.press));
    b.onclick = e => { e.stopPropagation(); if (v.press) press(); };
    if (v.note) {
      if (!note) { note = make('span', 'update-note'); slot.prepend(note); }
      put(note, v.note);
    } else note?.remove();
    put(say, v.say || '');
  }

  root.UpdateButton = {draw};
})(globalThis);
