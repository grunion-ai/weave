import test from 'node:test';
import assert from 'node:assert/strict';
import { APP, HTML, CSS, fnBody, read } from './lib/source.mjs';
import { touchFloor } from './lib/touch.mjs';

test('the retired menu markup is gone from app.js (Feature #296, Issue #762)', () => {
  for (const gone of ['dl-menu', 'tools-row', 'tools-group', 'tableSheetGroup', 'contextMenu(', 'dropdown-divider']) {
    assert.equal(APP.includes(gone), false, `app.js still carries ${gone}`);
  }
  for (const fn of ['menu', 'menuRow', 'dotsMenu', 'kindDots', 'kindContext']) {
    assert.doesNotMatch(fnBody(fn), /phone-only|phone: true/, `${fn} draws no phone-only menu row`);
  }
});

await import('../public/menu-core.js');
const ROWS_SRC = APP.slice(APP.indexOf('const MENU_ROWS = {'), APP.indexOf('\n};\n', APP.indexOf('const MENU_ROWS = {')));

test('every kind in the registry has exactly one row builder in app.js (Feature #296)', () => {
  const keys = [...ROWS_SRC.matchAll(/^  (?:'([a-z-]+)'|([a-z]+)): \(/gm)].map((m) => m[1] ?? m[2]);
  assert.deepEqual(keys, globalThis.menuCore.kinds(), 'MENU_ROWS names every kind once, in registry order');
  assert.match(fnBody('menuFor'), /globalThis\.menuCore\.assemble\(kind, MENU_ROWS\[kind\]\(obj, ctx\)\)/, 'rows are laid out by the pure registry');
});

test('every trigger opens a kind\'s menu through menuFor (Feature #296)', () => {
  assert.match(fnBody('kindDots'), /menuFor\(kind, /, 'the ⋮ button');
  assert.match(fnBody('kindContext'), /addEventListener\('contextmenu'[\s\S]*menuFor\(kind, /, 'right-click');
  assert.match(fnBody('fieldMenuButton'), /menuFor\('field', /, 'the column ⋮');
  assert.match(fnBody('buildWsRail'), /menuFor\('workspace', /, 'the tray chip, click and right-click');
  for (const [fn, kind] of [['navTableMenu', 'table'], ['tableChrome', 'table'], ['showSpace', 'space'], ['showView', 'share-page'], ['showHome', 'workspace'], ['renderEntityView', 'record']]) {
    assert.match(fnBody(fn), new RegExp(`kind(?:Dots|Context)\\([^,]*'${kind}'|kind(?:Dots|Context)\\('${kind}'`), `${fn} opens the ${kind} definition`);
  }
  assert.match(fnBody('renderEntityView'), /kindDots\('doc', f, /, 'the document section ⋮');
  assert.match(fnBody('renderEntityView'), /'doc', f, \(\) => \(\{ entity \}\)\)/, 'and its right-click');
});

test('rows that left the menus stay out of app.js menus (Feature #296)', () => {
  for (const gone of ['Column stats…', 'Export CSV', 'Rename table…', 'Change icon…', 'Update logo…', 'Row term (', 'Edit field…', 'Open the composed model (.json)', 'Clear sort', 'Duplicate table']) {
    assert.equal(ROWS_SRC.includes(gone), false, `the registry still carries ${gone}`);
    assert.equal(APP.includes(`label: '${gone}'`), false, `a menu row still says ${gone}`);
  }
  assert.doesNotMatch(fnBody('fieldMenuButton'), /onSort|sortLabelsFor/, 'the column menu holds no sort rows');
});

test('one share pane: every shareable header opens it, and no menu row or modal shares (Issue #765)', () => {
  for (const fn of ['showHome', 'showSpace', 'tableChrome', 'renderEntityView', 'showView']) {
    assert.match(fnBody(fn), /sharePanelButton\(\(\) => \(\{ kind: '(workspace|space|table|entity|view)'/, `${fn} puts the share button in its header`);
  }
  assert.equal(APP.includes('shareDialog'), false, 'the legacy share modal is gone');
  assert.equal(APP.includes("label: 'Share…'"), false, 'no menu row says Share…');
  assert.equal(ROWS_SRC.includes('share: {'), false, 'the registry builds no share row');
  assert.deepEqual(globalThis.menuCore.definition('table').share, ['share-page', 'forms', 'create-link']);
  assert.equal(globalThis.menuCore.definition('record').share, undefined, 'the record menu has no share section');
  for (const gone of ['share-row', 'share-mode', 'share-url', 'share-chip', 'share-revoke', 'share-private', 'share-list', 'share-hint']) {
    assert.doesNotMatch(CSS, new RegExp(`\\.${gone}\\b`), `style.css still styles .${gone}`);
  }
  assert.doesNotMatch(CSS, /(^|[^\w-])\.share-btn\b/m, 'the retired text button keeps no rule');
  assert.match(fnBody('sharePanelButton'), /class: 'btn btn-sm btn-icon btn-ghost-secondary table-share-btn'/, 'the share button wears the ⋮ ghost style');
});

test('every delete row but the workspace\'s is the one trash row: a hold, "Moved to trash", Undo through the restore route (Feature #296, Feature #346, Feature #347)', () => {
  const kinds = globalThis.menuCore.kinds().filter((k) => globalThis.menuCore.definition(k).delete);
  assert.deepEqual(kinds, ['table', 'record', 'space', 'share-page', 'workspace', 'field']);
  assert.doesNotMatch(ROWS_SRC, /hold: true|holdingLabel/, 'no kind spells its own hold: trashRow carries it for all of them');
  const deletes = ROWS_SRC.match(/^    delete: /gm) ?? [];
  assert.equal(deletes.length, kinds.length, 'one delete row per kind');
  assert.equal((ROWS_SRC.match(/trashRow\(\{/g) ?? []).length, kinds.length - 1, 'every one but the workspace row is built by trashRow');
  for (const [route, restore] of [
    ["api('DELETE', `/tables/${db.id}`)", "api('POST', `/tables/${db.id}/restore`)"],
    ["api('DELETE', `/entities/${entity.id}`)", "api('POST', `/entities/${entity.id}/restore`)"],
    ["api('DELETE', `/spaces/${space.spaceId}`)", "api('POST', `/spaces/${space.spaceId}/restore`)"],
    ["api('DELETE', `/views/${v.id}`)", "api('POST', `/views/${v.id}/restore`)"],
    ["api('DELETE', `/tables/${db.id}/fields/${encodeURIComponent(f.id)}`)", "api('POST', `/tables/${db.id}/fields/${encodeURIComponent(f.id)}/restore`)"],
  ]) {
    assert.ok(ROWS_SRC.includes(route), `the registry trashes through ${route}`);
    assert.ok(ROWS_SRC.includes(restore), `and Undo restores through ${restore}`);
  }
  assert.doesNotMatch(ROWS_SRC, /\?hard=1/, 'no menu row purges');
  const row = fnBody('trashRow');
  assert.match(row, /label: 'Move to trash', danger: true/);
  assert.match(row, /toast\(TRASHED, false, \{\s*label: 'Undo'/, 'the toast says Moved to trash and carries Undo');
  assert.match(row, /hold: true, holdingLabel: 'Hold to delete…', hint: 'hold'/, 'every trash row is a hold and says so');
  assert.match(APP, /const TRASHED = 'Moved to trash';/);
});

test('the multi-select trash speaks the record menu\'s words (Feature #296, Feature #346)', () => {
  const body = APP.slice(APP.indexOf('const trashChosen = '), APP.indexOf('const runBulk = async'));
  assert.match(body, /toast\(`\$\{TRASHED\} \$\{SEL\(\)\.countLabel\(/, 'the toolbar trash toasts the same verb');
  assert.match(body, /label: 'Undo'/, 'and offers the same Undo');
});

test('every DELETE the app sends waits for a hold (Feature #346)', () => {
  const sites = (src) => src.split("'DELETE'").length - 1;
  assert.equal(sites(APP), 13, 'a new DELETE call site in app.js gets a hold and a line in this test');
  assert.equal(sites(ROWS_SRC), 5, 'the five menu kinds');
  assert.match(fnBody('trashRow'), /hold: true/, 'hold through trashRow');
  assert.match(fnBody('showSettings'), /label: 'Delete forever', hold: true/, 'Delete forever in Settings');
  for (const fn of ['deleteWorkspaceDialog', 'viewStrip', 'inviteDialog', 'wsLogoButton']) {
    assert.equal(sites(fnBody(fn)) + (fn === 'wsLogoButton' ? sites(fnBody('removeWorkspaceLogo')) : 0), 1, `${fn} sends one DELETE`);
    assert.match(fnBody(fn), /holdToConfirm\(|holdIcon\(/, `${fn} sends it from a hold`);
  }
  assert.match(fnBody('wsLogoButton'), /holdIcon\([\s\S]{0,120}removeWorkspaceLogo\(w, after\)/, 'Remove logo is the hold');
  const puck = APP.slice(APP.indexOf('const holdAct = '), APP.indexOf("addEventListener('keydown', function esc(e)", APP.indexOf('const holdAct = ')));
  assert.match(puck, /const holdAct = \(c\) => \{\s*const btn = holdIcon\(/, 'the selection bar builds its destructive command as a hold');
  assert.match(puck, /c\.danger \? holdAct\(c\)/, 'and the trash is that command');
  assert.equal(sites(fnBody('footRollupWrite')), 1, 'the one exemption: the rollup eye checkbox drops the Spaces rollup column it added');
  assert.equal(sites(fnBody('ungroupSpaces')), 1, 'the second exemption: Ungroup deletes a group and never a space, as the approved navigation draws it');
  assert.match(fnBody('ungroupSpaces'), /Its spaces stay in the list\.`, false, \{\s*label: 'Undo'/, 'and its notice carries Undo');
  const share = read('public/share-panel.js');
  assert.equal(sites(share), 1);
  assert.match(share, /hold\('Delete link', 'trash-2', /, 'Delete link in the Share panel is a hold');
  assert.doesNotMatch(share, /confirm\('Delete link\?'/, 'with no confirm in front of it');
});

test('workspace delete runs through one typed dialog, from the workspace menu row and from Settings, and the app offers no way back (Feature #347, Issue #1171)', () => {
  const dialog = fnBody('deleteWorkspaceDialog');
  assert.equal(APP.split('Delete workspace').length - 1, dialog.split('Delete workspace').length - 1 + 1, 'outside the dialog only the menu row names Delete workspace');
  assert.match(ROWS_SRC, /delete: w\.deletable \? \{ label: 'Delete workspace…', danger: true, run: \(\) => openDeleteWorkspace\(w, after\) \} : null/, 'the workspace menu row opens the dialog, and only where the workspace is deletable');
  assert.equal(APP.split('deleteWorkspaceDialog(').length - 1, 3, 'the dialog has two callers');
  assert.match(APP, /const openDeleteWorkspace = \(w, after\) => settingsView\(\(\) => deleteWorkspaceDialog\(w, after\)\)/, 'the menu row loads settings-view.js first');
  assert.match(fnBody('showSettings'), /deleteWorkspaceDialog\(w\)/, 'Settings is the other');
  for (const fn of ['menu', 'dotsMenu', 'buildWsRail', 'personalMenu']) assert.doesNotMatch(fnBody(fn), /deleteWorkspaceDialog|Delete workspace/, `${fn} reaches workspace delete only through the menu definition`);
  assert.doesNotMatch(dialog, /\?hard=1/, 'the dialog trashes, never purges');
  assert.equal(APP.includes('confirmDeleteWorkspace'), false, 'no dialog entry point');
  assert.doesNotMatch(APP, /\/workspaces\/[^`]*\/restore/, 'the app restores no workspace: deleting is permanent from the user\'s side');
  assert.doesNotMatch(APP, /trashed=|trashedArrival|trashedWorkspaces/, 'no Undo marker and no workspace list in Trash');
});

test('no menu row is a Bootstrap dropdown-item; only the menu-less hold button keeps that default', () => {
  assert.equal((APP.match(/dropdown-item/g) ?? []).length, 1, 'one dropdown-item left in app.js');
  assert.match(fnBody('holdToConfirm'), /rowClass = 'dropdown-item'/, 'and it is the hold button default for the Trash page and the field dialog');
  for (const fn of ['menu', 'menuRow', 'dotsMenu']) assert.doesNotMatch(fnBody(fn), /dropdown-item/, `${fn} draws no dropdown-item`);
});

test('one function builds a role="menu" panel, and every action menu goes through it', () => {
  assert.equal((APP.match(/role: 'menu'/g) ?? []).length, 1, 'one role: menu in app.js');
  assert.doesNotMatch(APP, /role="menu"'|setAttribute\('role', 'menu'\)/, 'no second spelling of it');
  assert.match(fnBody('menu'), /role: 'menu'/, 'and it is the builder');
  for (const fn of ['dotsMenu', 'crumbFoldMenu', 'personalMenu', 'fieldMenuButton', 'buildWsRail']) {
    assert.match(fnBody(fn), /\bmenu\(/, `${fn} opens through menu()`);
  }
  assert.doesNotMatch(fnBody('fieldMenuButton'), /showPopover/, 'the column menu is a menu, not a panel');
});

test('the builder orders and validates through menu-core, loaded before app.js', () => {
  const body = fnBody('menu');
  assert.match(body, /globalThis\.menuCore\.plan\(items, \{ sheet \}\)/, 'every menu is planned by the pure core');
  assert.match(body, /globalThis\.menuCore\.move\(/, 'the arrow keys come from the core');
  assert.match(body, /globalThis\.menuCore\.typeahead\(/, 'and so does typeahead');
  assert.ok(HTML.includes('<script src="/menu-core.js" defer></script>'), 'index.html loads menu-core.js');
  assert.ok(HTML.indexOf('menu-core.js') < HTML.indexOf('"/app.js"'), 'before app.js');
});

test('rows carry menu roles and the trigger reports its state', () => {
  const row = fnBody('menuRow');
  assert.match(row, /role: checkable \? 'menuitemcheckbox' : 'menuitem'/);
  assert.match(fnBody('dotsMenu'), /'aria-haspopup': 'menu', 'aria-expanded': 'false'/);
  assert.match(fnBody('menu'), /setAttribute\?\.\('aria-expanded', 'true'\)/);
});

test('the phone sheet reuses the picker sheet rules and gives rows 44px', () => {
  assert.match(CSS, /\.chip-pop\.picker-pop, \.chip-pop\.wv-menu-sheet, \.chip-pop\.table-group-popover \{ position: fixed;/, 'one sheet rule for pickers, menus and the group levels (Issue #809)');
  assert.ok(touchFloor(CSS).targets.includes('.wv-menu-row'), 'a menu row, sheet or popover, takes the --wv-hit floor on a coarse pointer (Issue #1712)');
  assert.match(fnBody('menu'), /sheet = dockCoversScreen\.matches/, 'the sheet is the default under the phone breakpoint');
  assert.match(APP, /const dockCoversScreen = matchMedia\('\(max-width: 719px\)'\)/);
});

test('the retired menu styles are gone from the stylesheet', () => {
  for (const gone of ['.dl-menu', '.tools-row', '.tools-group', '.dropdown-divider']) {
    assert.equal(CSS.includes(gone), false, `style.css still styles ${gone}`);
  }
});

test('the table and space menu docs name every row the menu draws (Issue #2006)', () => {
  const pinned = read('test/menu-triggers-browser.test.mjs');
  const rows = (kind) => JSON.parse(pinned.match(new RegExp(`^  ${kind}: (\\[.*\\]),$`, 'm'))[1].replace(/'/g, '"'));
  const table = [...rows('table'), 'Add icon…'];
  const space = rows('space');
  const guide = read('src/handbook/guides/table-views.md').split('\n').find((l) => l.includes('The three-dot menu is the table menu'));
  const contract = read('docs/menu-contract.md').split('\n');
  const contractRow = (name) => contract.find((l) => l.startsWith(`| ${name} |`));
  for (const label of table) {
    assert.ok(guide.includes(`**${label}**`), `table-views.md table menu omits ${label}`);
    assert.ok(contractRow('Table').includes(label), `menu-contract.md Table row omits ${label}`);
  }
  for (const label of space) assert.ok(contractRow('Space').includes(label), `menu-contract.md Space row omits ${label}`);
});
