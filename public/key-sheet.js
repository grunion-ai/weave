'use strict';

const KEY_SHEET_ANYWHERE = [
  { keys: '⌘K', does: 'search every record, table and document' },
  { keys: '?', does: 'this sheet, from anywhere outside a text field' },
  { keys: '⌘⇧E', does: 'expand the docked record to the page, or dock it again' },
  { keys: 'Esc', does: 'close the dock, a dialog or a menu' },
  { keys: '⌘Z', does: 'undo the last change this tab made; a trash from the selection bar comes back whole' },
  { keys: '⌘Return', does: 'send a problem report from its note' },
];
const KEY_SHEET_TABLE = [
  { keys: '/', does: 'search this table' },
  { keys: '⌘C / ⌘V', does: 'copy or paste the cell or the range' },
];

function keySheet() {
  if ($('#modal.wv-keys')) return;
  const rows = (list) => el('table', { class: 'key-sheet-table' },
    el('tbody', {}, list.map((b) => el('tr', {},
      el('th', { scope: 'row' }, el('kbd', {}, b.keys)),
      el('td', {}, b.does)))));
  const grid = globalThis.WeaveGridKeymap?.bindings ?? [];
  const section = (title, list) => el('section', { class: 'key-sheet-section' }, el('h3', {}, title), rows(list));
  modal('Keyboard shortcuts', [el('div', { class: 'key-sheet' },
    section('Anywhere', KEY_SHEET_ANYWHERE),
    section('On a table, a cell at rest', [...grid.filter((b) => b.mode === 'rest'), ...KEY_SHEET_TABLE]),
    section('In an open cell', grid.filter((b) => b.mode === 'edit')))], null, 'Done');
  $('#modal')?.classList.add('wv-keys');
}
