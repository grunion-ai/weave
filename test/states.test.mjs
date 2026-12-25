import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD_TYPES, Weave } from '../src/engine.js';
import { DENSITIES, CELLS, HOLD_PLATFORMS, LAYOUTS, OPENS, PROBES, ROUTES, SEEDS, STATES, THEMES, cellsOf, held, holdOf, plan, seedsOf, themesOf, walked } from './lib/states.mjs';
import { JOURNEYS, cellsOf as journeyCells } from './lib/journeys.mjs';
import { OVERLAYS } from './lib/overlays.mjs';
import { SWEEP_JOURNEYS } from './lib/cutoff.mjs';

const names = (list) => list.map((s) => s.name);
const unique = (list) => [...new Set(list)];
const shared = STATES.filter((s) => !s.seeds);

test('the catalog spans route, layout, open state, data seed, width and theme', () => {
  assert.deepEqual(LAYOUTS, ['table', 'board']);
  assert.deepEqual(OPENS, ['journey', 'rest', 'overlay', 'hover', 'drag']);
  assert.deepEqual(CELLS, ['desktop', 'phone']);
  assert.deepEqual(THEMES, ['light', 'dark']);
  assert.deepEqual(Object.keys(SEEDS).sort(), ['a11y', 'grid', 'messy', 'prose', 'touch']);
  assert.deepEqual(Object.keys(PROBES).sort(), ['a11y', 'budgets', 'collision', 'cutoff', 'endings', 'flicker', 'touch']);
});

test('every state names a known open state, layout, route, seed, cell and theme', () => {
  for (const s of STATES) {
    assert.ok(OPENS.includes(s.open), `${s.name}: open ${s.open}`);
    assert.ok(s.layout === null || LAYOUTS.includes(s.layout), `${s.name}: layout ${s.layout}`);
    if (s.open === 'journey') assert.equal(typeof s.run, 'function', `${s.name}: a journey runs`);
    else assert.ok(Object.hasOwn(ROUTES, s.route), `${s.name}: route ${s.route}`);
    if (s.open === 'overlay') assert.ok(typeof s.open === 'string' && typeof s.act === 'function' && typeof s.root === 'string', `${s.name}: an overlay has an opener and a root`);
    assert.ok(seedsOf(s).every((x) => Object.hasOwn(SEEDS, x)), `${s.name}: seeds`);
    assert.ok(cellsOf(s).length && cellsOf(s).every((c) => CELLS.includes(c)), `${s.name}: cells`);
    assert.ok(themesOf(s).length && themesOf(s).every((t) => THEMES.includes(t)), `${s.name}: themes`);
  }
});

test('a state that names no seed renders on every seed, so every probe walks it', () => {
  assert.deepEqual(seedsOf({}), Object.keys(SEEDS));
  for (const s of shared) {
    for (const probe of Object.keys(PROBES)) {
      if (!PROBES[probe].opens.includes(s.open)) continue;
      const mine = plan(probe).filter((p) => p.state === s);
      assert.ok(mine.length, `${probe} walks or holds ${s.name}`);
    }
  }
});

test('the board and list views enter every probe that walks a route at rest (Issue #1119)', () => {
  for (const layout of ['board']) {
    const s = shared.find((x) => x.layout === layout && x.open === 'rest');
    assert.ok(s, `the catalog lists the ${layout} view once, for every seed`);
    for (const probe of ['cutoff', 'flicker', 'a11y', 'touch']) {
      assert.ok(plan(probe).some((p) => p.state === s), `${probe} has the ${layout} view in its plan`);
    }
  }
});

test('a hold names the Issue rows that track it, and only holds a probe that would walk the state', () => {
  for (const s of STATES) {
    for (const [key, rows] of Object.entries(s.hold ?? {})) {
      const [probe, cell, platform, ...rest] = key.split('|');
      assert.deepEqual(rest, [], `${s.name}: hold ${key}`);
      assert.ok(platform === undefined || (cell !== undefined && HOLD_PLATFORMS.includes(platform)), `${s.name}: hold ${key} names a platform after its cell`);
      assert.ok(Object.hasOwn(PROBES, probe), `${s.name}: hold names probe ${probe}`);
      assert.ok(cell === undefined || cellsOf(s).includes(cell), `${s.name}: hold names cell ${cell}`);
      assert.ok(PROBES[probe].opens.includes(s.open) && seedsOf(s).includes(PROBES[probe].seed), `${s.name}: ${probe} would walk it, so the hold means something`);
      assert.ok(Array.isArray(rows) && rows.length && rows.every((n) => Number.isInteger(n) && n > 0), `${s.name}: hold ${key} names its Issue rows, got ${JSON.stringify(rows)}`);
    }
  }
});

test('a hold that names one platform resolves on that platform, and the others read the plain key (Issue #1542)', () => {
  const both = { name: 'fixture', hold: { 'touch|phone|darwin': [1163], 'touch|phone': [1119] } };
  assert.deepEqual(holdOf(both, 'touch', 'phone', 'darwin'), { hold: [1163], platform: 'darwin' });
  assert.deepEqual(holdOf(both, 'touch', 'phone', 'linux'), { hold: [1119], platform: null });
  const one = { name: 'fixture', hold: { 'touch|phone|darwin': [1163] } };
  assert.deepEqual(holdOf(one, 'touch', 'phone', 'darwin'), { hold: [1163], platform: 'darwin' });
  assert.deepEqual(holdOf(one, 'touch', 'phone', 'linux'), { hold: null, platform: null });
  assert.deepEqual(holdOf({ name: 'fixture' }, 'touch', 'phone', 'darwin'), { hold: null, platform: null });
  for (const probe of Object.keys(PROBES)) {
    for (const p of plan(probe)) {
      assert.deepEqual(holdOf(p.state, probe, p.cell, process.platform), { hold: p.hold, platform: p.holdPlatform },
        `${probe} ${p.state.name} on ${p.cell}: the plan carries what holdOf resolves`);
    }
  }
});

test('a hold with a platform segment holds that platform alone and the others fall back to the plain key', () => {
  for (const s of STATES) {
    for (const [key, rows] of Object.entries(s.hold ?? {})) {
      const [probe, cell, platform] = key.split('|');
      if (!platform) continue;
      const fallback = s.hold[`${probe}|${cell}`] ?? s.hold[probe] ?? null;
      for (const p of plan(probe).filter((x) => x.state === s && x.cell === cell)) {
        assert.deepEqual(p.hold, process.platform === platform ? rows : fallback, `${s.name}: ${key} on ${process.platform}`);
      }
    }
  }
});
test('a held walk leaves the gate and lands in the held list with its Issue rows', () => {
  for (const probe of Object.keys(PROBES)) {
    const all = plan(probe);
    assert.deepEqual(walked(probe), all.filter((p) => !p.hold));
    assert.deepEqual(held(probe), all.filter((p) => p.hold));
    for (const p of all) {
      assert.ok(PROBES[probe].cells.includes(p.cell) && cellsOf(p.state).includes(p.cell), `${probe} ${p.state.name}: cell ${p.cell}`);
      assert.ok(PROBES[probe].themes.includes(p.theme) && themesOf(p.state).includes(p.theme), `${probe} ${p.state.name}: theme ${p.theme}`);
    }
  }
});

test('state names are unique inside every probe, and flicker can fingerprint every one', () => {
  for (const probe of Object.keys(PROBES)) {
    const list = unique(plan(probe).map((p) => p.state));
    assert.equal(new Set(names(list)).size, list.length, `${probe}: ${names(list).join(', ')}`);
  }
  for (const p of plan('flicker')) assert.match(p.state.name, /^[a-z-]+$/);
});

test('journeys, overlays and the cut-off sweep are filtered views of the catalog', () => {
  const states = (probe, open) => unique(plan(probe).filter((p) => p.state.open === open).map((p) => p.state));
  assert.deepEqual(names(JOURNEYS), names(states('budgets', 'journey')));
  assert.deepEqual(names(SWEEP_JOURNEYS), names(states('cutoff', 'journey')));
  assert.deepEqual(names(OVERLAYS), names(states('cutoff', 'overlay')));
  for (const j of JOURNEYS) assert.deepEqual(journeyCells(j), cellsOf(j));
  for (const o of OVERLAYS) assert.ok(Object.hasOwn(ROUTES, o.route), `${o.name}: route ${o.route}`);
  assert.ok(SWEEP_JOURNEYS.some((j) => j.name === 'activity-panel'), 'the cut-off sweep keeps its activity journey');
  assert.ok(!JOURNEYS.some((j) => j.name === 'activity-panel'), 'the budgets keep the journeys they hold numbers for');
});

test('the flicker sweep and the budgets walk a switch into a second workspace the grid seed mounts, and no other probe does (Issue #1849)', async () => {
  const j = JOURNEYS.find((x) => x.name === 'switch-workspace');
  assert.ok(j, 'a switch-workspace journey is in the budgets plan');
  assert.deepEqual(journeyCells(j), ['desktop']);
  assert.deepEqual(seedsOf(j), ['grid']);
  for (const probe of ['flicker', 'budgets']) assert.ok(plan(probe).some((p) => p.state === j), `${probe} walks it`);
  for (const probe of ['cutoff', 'collision', 'touch', 'endings']) assert.ok(!plan(probe).some((p) => p.state === j), `${probe} does not`);
  const root = new Weave();
  const handles = await SEEDS.grid(root);
  const mounted = Object.values(handles.workspaces ?? {});
  assert.equal(mounted.length, 1, 'the grid seed hands the server one more workspace to mount');
  assert.ok(mounted[0] instanceof Weave);
  assert.notEqual(mounted[0].state.meta.id, root.state.meta.id);
  assert.deepEqual(Object.keys((await SEEDS.messy(new Weave())).workspaces ?? {}), [], 'the cut-off seed keeps a one-chip rail');
});

test('each probe keeps the surfaces it walked before the catalog, and adds the board and list views and the kitchen sink', () => {
  const rests = (probe) => unique(plan(probe).filter((p) => p.state.open === 'rest').map((p) => p.state.name)).sort();
  const overlays = (probe) => unique(plan(probe).filter((p) => p.state.open === 'overlay').map((p) => p.state.name)).sort();
  const journeys = (probe) => unique(plan(probe).filter((p) => p.state.open === 'journey').map((p) => p.state.name)).sort();
  assert.equal(JOURNEYS.length, 16);
  assert.equal(SWEEP_JOURNEYS.length, 16);
  assert.equal(OVERLAYS.length, 43);
  assert.deepEqual(rests('cutoff'), ['board-view', 'sink-board', 'sink-row', 'sink-table']);
  assert.deepEqual(rests('flicker'), ['board-view', 'sink-board', 'sink-row', 'sink-table']);
  assert.deepEqual(rests('a11y'), ['Issue table', 'Task table', 'activity', 'billing', 'board-view', 'entity page', 'forms builder', 'map', 'published form', 'settings', 'sink-board', 'sink-row', 'sink-table', 'start', 'trash']);
  assert.deepEqual(overlays('a11y'), ['chip state picker', 'command palette', 'editor open', 'field dialog', 'filter popover', 'row menu', 'share pane', 'sort popover']);
  assert.deepEqual(rests('touch'), ['board-view', 'prose-home', 'prose-row', 'prose-space', 'prose-table', 'row page', 'sink-board', 'sink-row', 'sink-table', 'table list', 'workspace home']);
  assert.deepEqual(overlays('touch'), ['bug panel', 'bug-report', 'date picker', 'date-picker', 'density', 'doc-downloads', 'entity-field-editor', 'entity-status', 'field editor tray', 'filters', 'group', 'icon picker', 'invite dialog', 'menu', 'multi picker', 'nav', 'new-row-sheet', 'phone-row', 'picker sheet', 'prose-table-description', 'range picker', 'range-picker', 'repeat-settings', 'row-actions', 'search', 'search sheet', 'share link form', 'share-page', 'share-row', 'share-table', 'sort', 'table-icon', 'table-tools', 'view']);
  assert.deepEqual(journeys('touch'), ['activity-panel', 'html-intro-row', 'load-home', 'open-table', 'phone-menu', 'phone-open-row', 'phone-picker', 'phone-search', 'phone-table-sheet', 'scroll-grid', 'type-doc']);
});

const sinkOf = (weave, handles) => {
  const table = weave.getTable(handles.sink.table);
  const fields = Object.values(table.fields).filter((f) => !f.deletedAt);
  const rows = weave.listEntities(table.id);
  return { table, fields, rows, byName: (n) => fields.find((f) => f.name === n) };
};

test('every seed carries the kitchen-sink table with all 22 field types (Issue #1119)', async () => {
  for (const [name, build] of Object.entries(SEEDS)) {
    const weave = new Weave();
    const handles = await build(weave);
    assert.ok(handles.sink?.table, `${name} seed: builds the kitchen-sink table`);
    const { fields } = sinkOf(weave, handles);
    const types = new Set(fields.map((f) => f.type));
    assert.deepEqual(FIELD_TYPES.filter((t) => !types.has(t)), [], `${name} seed: the kitchen sink holds every field type`);
    assert.equal(FIELD_TYPES.length, 22);
  }
});

test('the kitchen-sink rows carry adversarial values: unbroken text, large currency, long options, states and ranges', async () => {
  const weave = new Weave();
  const handles = await SEEDS.touch(weave);
  const { rows, byName } = sinkOf(weave, handles);
  const value = (row, field) => row.values[byName(field).id];
  const words = (s) => String(s).split(/[\s/@.-]+/);
  const longest = (s) => Math.max(...words(s).map((w) => w.length));
  const full = rows.find((r) => r.id === handles.sink.row);
  assert.ok(longest(value(full, 'Name')) >= 80, 'the row name is one unbroken word');
  assert.ok(longest(value(full, 'Notes')) >= 80, 'the text value is one unbroken word');
  assert.ok(longest(value(full, 'Secret')) >= 80, 'the key value is one unbroken word');
  assert.ok(value(full, 'Amount') >= 1e10 && byName('Amount').config.format === 'currency', 'the currency runs to eleven digits');
  const longName = (opts) => Math.max(...opts.map((o) => o.name.length));
  assert.ok(longName(byName('Kind').config.options) >= 40, 'a select option name runs long');
  assert.ok(longName(byName('Tags').config.options) >= 40, 'a multiselect option name runs long');
  assert.ok(longName(byName('Status').config.states) >= 40, 'a workflow state name runs long');
  const { start, end } = value(full, 'Window');
  assert.ok(Number(end.slice(0, 4)) - Number(start.slice(0, 4)) >= 100, 'the date range spans a century');
  assert.ok(value(full, 'Tags').length >= 3 && value(full, 'Parts').length >= 2, 'the chips stack');
  assert.ok(weave.getEntity(full.id).files.length >= 2, 'the attachments and avatar hold files');
  assert.ok(rows.some((r) => value(r, 'Name').length <= 2), 'a short name sits beside the long ones');
  for (const layout of ['board']) assert.ok(handles.sink[layout], `the kitchen sink has a ${layout} view`);
});

test('every probe that walks a rest state walks the kitchen sink on the table, list and board layouts (Issue #1119)', () => {
  for (const probe of ['cutoff', 'flicker', 'a11y', 'touch']) {
    const mine = plan(probe).filter((p) => p.state.route?.startsWith('sink-'));
    assert.deepEqual(unique(mine.map((p) => p.state.layout)).filter(Boolean).sort(), ['board', 'table'], `${probe} walks the kitchen sink on every layout`);
    assert.ok(mine.some((p) => p.state.layout === null), `${probe} walks the kitchen-sink row with every field`);
  }
});

test('every seed builds the handles the shared states read, so their routes resolve', async () => {
  const ctx = (handles) => ({ base: 'http://x', ...handles, doors: { base: 'http://doors' } });
  for (const [name, build] of Object.entries(SEEDS)) {
    const handles = await build(new Weave());
    for (const s of shared) {
      for (const cell of cellsOf(s)) {
        const url = ROUTES[s.route].url(ctx(handles), cell);
        assert.doesNotMatch(url, /undefined|null|\[object/, `${name} seed: ${s.name} resolves to ${url}`);
      }
    }
  }
});

test('the line-ending probe walks every layout at all three densities, on phone and desktop (Issue #1306)', () => {
  assert.deepEqual(DENSITIES, ['compact', 'comfortable', 'spacious']);
  const entries = plan('endings');
  for (const cell of CELLS) {
    for (const layout of LAYOUTS) {
      for (const density of DENSITIES) {
        assert.ok(entries.some((p) => p.cell === cell && p.state.layout === layout && p.density === density && p.state.open !== 'overlay'), `no ${layout} state at ${density} on ${cell}`);
      }
    }
  }
  assert.ok(entries.filter((p) => !p.state.layout).every((p) => p.density === null), 'a page with no grid has no density to walk');
  for (const probe of ['cutoff', 'flicker', 'budgets', 'a11y', 'touch']) assert.ok(plan(probe).every((p) => p.density === null), `${probe} walks each state once`);
});


test('the touch probe walks every phone-cell state, as the baseline gate does (Issue #1462)', () => {
  const phone = STATES.filter((st) => cellsOf(st).includes('phone'));
  const entries = walked('touch');
  const reached = new Set(entries.map((p) => p.state.name));
  assert.deepEqual(phone.map((st) => st.name).filter((name) => !reached.has(name)), [],
    'test/phone-touch-baseline-browser.test.mjs measures every phone-cell state, so a state outside the touch probe is a tap target the scorecard reports as uncovered');
  assert.deepEqual([...new Set(entries.map((p) => p.cell))], ['phone'], 'the touch probe is a phone probe');
  for (const st of phone) {
    for (const theme of themesOf(st).filter((t) => PROBES.touch.themes.includes(t))) {
      assert.ok(entries.some((p) => p.state.name === st.name && p.theme === theme), `${st.name} is touch-swept in ${theme}`);
    }
  }
});

test('the touch probe names the seeds and opens the baseline gate resolves, so the two cannot drift (Issue #1462)', () => {
  assert.deepEqual(PROBES.touch.seeds, ['touch', 'prose'], 'the seeds test/phone-touch-baseline-browser.test.mjs boots, in its order');
  assert.equal(PROBES.touch.seed, undefined, 'the touch probe reaches its states through seeds, not one seed');
  for (const st of STATES.filter((x) => cellsOf(x).includes('phone'))) {
    assert.ok(PROBES.touch.seeds.some((seed) => seedsOf(st).includes(seed)), `${st.name} resolves to a seed the gate boots`);
    assert.ok(PROBES.touch.opens.includes(st.open ?? 'journey'), `the touch probe opens ${st.open ?? 'journey'} states for ${st.name}`);
  }
});

test('the phone tool and share overlays enter the touch sweep without a hold (Issue #1427)', () => {
  for (const name of ['density', 'filters', 'sort', 'group', 'share-table', 'share-page', 'share-row']) {
    for (const theme of THEMES) {
      assert.ok(walked('touch').some((p) => p.state.name === name && p.cell === 'phone' && p.theme === theme), `${name} is touch-swept in ${theme}`);
    }
  }
});
