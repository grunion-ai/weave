'use strict';

function emptyState({ title, line, actions = [] }) {
  return el('div', { class: 'empty-state' },
    el('h2', {}, title),
    el('p', { class: 'wv-start-lead desc-clamp clamped' }, line),
    actions.length ? el('div', { class: 'flex-wrap' },
      ...actions.map(({ label, run }, i) => el('button', { class: `btn${i ? '' : ' btn-primary'}`, type: 'button', onclick: run }, label))) : null);
}

function emptyTable(db, { readOnly }) {
  const noun = rowNoun(db);
  return emptyState({
    title: `No ${db.term?.set ? db.term.plural : WeaveTerm.pluralize(noun)} yet`,
    line: weavePalette.plainText(db.description) || `Each ${noun} gets its own row and page.`,
    actions: readOnly || state.visitor ? [] : [{ label: `New ${noun}`, run: () => addRecord(db) }],
  });
}
