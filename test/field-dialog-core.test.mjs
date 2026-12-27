import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

await import('../public/date-grain.js');
await import('../public/field-dialog-core.js');
const core = globalThis.fieldDialogCore;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = readFileSync(join(ROOT, 'src/engine.js'), 'utf8');
const FORMULA = readFileSync(join(ROOT, 'src/formula.js'), 'utf8');
const DIALOG = readFileSync(join(ROOT, 'public/field-dialog.js'), 'utf8');

test('type catalog matches the engine DEFINABLE_TYPES exactly', () => {
  const literal = ENGINE.match(/export const DEFINABLE_TYPES = \[([\s\S]*?)\];/)[1];
  const engineTypes = [...literal.matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
  const gridTypes = core.FIELD_TYPES.filter((t) => !t.computed && t.id !== 'relation').map((t) => t.id);
  assert.deepEqual(gridTypes.sort(), [...engineTypes].sort());
  assert.ok(core.FIELD_TYPES.some((t) => t.id === 'relation'), 'relation is a type of field');
});

test('computed catalog entries are lookup, rollup and the minted view (formula is the toggle)', () => {
  const computed = core.FIELD_TYPES.filter((t) => t.computed).map((t) => t.id);
  assert.deepEqual(computed.sort(), ['lookup', 'rollup', 'view']);
});

test('formula function list matches FUNCS keys in src/formula.js', () => {
  const body = FORMULA.match(/const FUNCS = \{([\s\S]*?)\n\};/)[1];
  const keys = [...body.matchAll(/^  ([a-z][a-z0-9]*):/gm)].map((m) => m[1]);
  assert.deepEqual(core.FORMULA_FUNCTIONS.map((f) => f.name).sort(), [...keys].sort());
});

test('aggregates match the engine', () => {
  const literal = ENGINE.match(/const AGGREGATES = \[([\s\S]*?)\];/)[1];
  const aggs = [...literal.matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
  assert.deepEqual(core.AGGREGATES, aggs);
});

test('select state produces options config, colors kept', () => {
  const def = core.definitionFromState({
    type: 'select',
    options: [{ name: 'Low', color: '#2ea043' }, { name: 'High', color: '' }],
  });
  assert.deepEqual(def, {
    type: 'select',
    config: { options: [{ name: 'Low', color: '#2ea043' }, { name: 'High', color: '' }] },
  });
});

test('workflow state produces states config with categories, in list order, no default flag', () => {
  const def = core.definitionFromState({
    type: 'workflow',
    states: [
      { name: 'Open', category: 'not-started' },
      { name: 'Doing', category: 'in-progress' },
    ],
  });
  assert.deepEqual(def.config.states, [{ name: 'Open', category: 'not-started' }, { name: 'Doing', category: 'in-progress' }]);
});

test('number config is canonical-minimal, like the engine normaliser output', () => {
  const plain = core.definitionFromState({ type: 'number', number: { format: 'number', unit: '', decimals: null, separator: false } });
  assert.deepEqual(plain, { type: 'number', config: {} });
  const rich = core.definitionFromState({ type: 'number', number: { format: 'currency', currency: 'USD', decimals: 2, separator: true } });
  assert.deepEqual(rich.config, { format: 'currency', currency: 'USD', decimals: 2, separator: true });
});

test('date config drops the long format and the 12h clock (the defaults), keeps time only when true', () => {
  assert.deepEqual(core.definitionFromState({ type: 'date', date: { format: 'long', time: false } }).config, {});
  assert.deepEqual(core.definitionFromState({ type: 'date', date: { format: 'iso', time: true, clock: '24h' } }).config, { format: 'iso', time: true, clock: '24h' });
  assert.deepEqual(core.definitionFromState({ type: 'date', date: { format: 'long', time: true, clock: '12h' } }).config, { time: true });
  const blank = core.blankState('date').date;
  assert.equal(blank.format, 'long', 'a new date field starts on the default');
  assert.equal(blank.clock, '12h');
  const back = core.stateFromDefinition({ type: 'date', config: { time: true } }).date;
  assert.equal(back.format, 'long', 'a stored field that says nothing reads back as the default');
  assert.equal(back.clock, '12h');
});

test('a daterange default round-trips as a range: JSON text in state, an object in the definition', () => {
  const def = core.definitionFromState({ ...core.blankState('daterange'), default: '{"start":"2026-10-01","end":"2026-10-05"}' });
  assert.deepEqual(def.config.default, { start: '2026-10-01', end: '2026-10-05' });
  const state = core.stateFromDefinition({ type: 'daterange', config: { default: { start: '2026-10-01', end: '2026-10-05' } } });
  assert.equal(state.default, '{"start":"2026-10-01","end":"2026-10-05"}', 'the stored range comes back as text the control can read');
  assert.deepEqual(core.rangeDefault(state.default), { start: '2026-10-01', end: '2026-10-05' });
  assert.equal(core.rangeDefault('2026-10-01'), null, 'half a range is no default');
  assert.equal(core.rangeDefault(''), null);
  assert.equal(core.definitionFromState({ ...core.blankState('daterange'), default: 'october' }).config.default, undefined, 'free text is not a range default');
});

test('field type carries depth', () => {
  assert.deepEqual(core.definitionFromState({ type: 'field', depth: 3 }).config, { depth: 3 });
});

test('formula toggle wins over the grid type', () => {
  const def = core.definitionFromState({
    type: 'number', computed: 'formula', expression: 'if(Estimate > 5, "big", "small")',
  });
  assert.deepEqual(def, { type: 'formula', config: { expression: 'if(Estimate > 5, "big", "small")' } });
});

test('a formula over the Date tile carries its grain and style, and reopens on the Date tile', () => {
  const month = core.definitionFromState({
    ...core.blankState('date'), computed: 'formula', expression: '[Date]',
    date: { ...core.blankState('date').date, grain: { year: false, month: true, day: false } },
  });
  assert.deepEqual(month, { type: 'formula', config: { expression: '[Date]', grain: ['month'] } });
  const full = core.definitionFromState({ ...core.blankState('date'), computed: 'formula', expression: '[Date]', date: { ...core.blankState('date').date, format: 'us' } });
  assert.deepEqual(full.config, { expression: '[Date]', format: 'us', grain: ['year', 'month', 'day'] });
  const back = core.stateFromDefinition(month);
  assert.equal(back.type, 'date');
  assert.equal(back.computed, 'formula');
  assert.deepEqual(back.date.grain, { year: false, month: true, day: false });
  assert.deepEqual(core.definitionFromState(back), month, 'the definition round-trips');
  const view = core.definitionFromFieldView({ type: 'formula', expression: '[Date]', grain: ['month'], format: 'short' });
  assert.deepEqual(view.config, { format: 'short', expression: '[Date]', grain: ['month'] });
  const patch = core.editPatchConfig({ type: 'formula' }, month, back);
  assert.deepEqual(patch.grain, ['month']);
  for (const k of ['currency', 'time', 'clock', 'zone']) assert.equal(patch[k], null, `${k} clears`);
  assert.equal(core.editPatchConfig({ type: 'formula' }, { type: 'formula', config: { expression: '1' } }, {}).grain, null);
});

test('rollup includes targetField only when aggregate needs one', () => {
  const count = core.definitionFromState({ type: 'rollup', relationField: 'Tasks', aggregate: 'count', targetField: 'Estimate' });
  assert.deepEqual(count.config, { relationField: 'Tasks', aggregate: 'count' });
  const sum = core.definitionFromState({ type: 'rollup', relationField: 'Tasks', aggregate: 'sum', targetField: 'Estimate' });
  assert.deepEqual(sum.config, { relationField: 'Tasks', aggregate: 'sum', targetField: 'Estimate' });
});

test('a rollup over a whole table names the table, not a relation', () => {
  const count = core.definitionFromState({ type: 'rollup', via: 'Agent/Sessions', relationField: 'Tables', aggregate: 'count', targetField: 'Cost' });
  assert.deepEqual(count, { type: 'rollup', config: { via: 'Agent/Sessions', aggregate: 'count' } });
  const sum = core.definitionFromState({ type: 'rollup', via: 'Agent/Sessions', aggregate: 'sum', targetField: 'Cost' });
  assert.deepEqual(sum.config, { via: 'Agent/Sessions', aggregate: 'sum', targetField: 'Cost' });
  assert.equal(core.blankState('rollup').via, '', 'a fresh rollup rolls up through a relation');
});

test('a space rollup column reopens on its table, filter and all', () => {
  const view = {
    id: 'f1', name: 'Sessions · Cost · sum', type: 'rollup',
    viaTable: 'Agent/Sessions', viaTableId: 't1', targetField: 'Cost', aggregate: 'sum',
    where: [['Kind', '=', 'scheduled']],
  };
  const def = core.definitionFromFieldView(view);
  assert.deepEqual(def, { type: 'rollup', config: { via: 'Agent/Sessions', targetField: 'Cost', aggregate: 'sum', where: [['Kind', '=', 'scheduled']] } });
  assert.deepEqual(core.definitionFromFieldView({ type: 'rollup', via: 'Tasks', targetField: 'Estimate', aggregate: 'sum' }).config,
    { relationField: 'Tasks', targetField: 'Estimate', aggregate: 'sum' });
});

test('default value is typed per field type, empty means absent', () => {
  assert.equal(core.definitionFromState({ type: 'text', default: '' }).config.default, undefined);
  assert.equal(core.definitionFromState({ type: 'checkbox', default: 'true' }).config.default, true);
  assert.equal(core.definitionFromState({ type: 'number', default: '5' }).config.default, 5);
  assert.deepEqual(core.definitionFromState({ type: 'multiselect', options: [{ name: 'a', default: true }, { name: 'b', default: true }, { name: 'c' }], default: '' }).config.default, ['a', 'b']);
});

test('a toggle definition carries its two labels; blank labels fall back; the default is typed', () => {
  const def = core.definitionFromState({ type: 'toggle', toggle: { on: ' Live ', off: 'Paused' }, default: 'true' });
  assert.deepEqual(def, { type: 'toggle', config: { on: 'Live', off: 'Paused', default: true } });
  assert.deepEqual(core.definitionFromState({ type: 'toggle', toggle: { on: '', off: '' }, default: '' }).config, { on: 'On', off: 'Off' });
  assert.deepEqual(core.blankState('toggle').toggle, { on: 'On', off: 'Off' });
  const back = core.stateFromDefinition(def);
  assert.deepEqual(back.toggle, { on: 'Live', off: 'Paused' });
  assert.equal(back.default, 'true');
  assert.deepEqual(core.definitionFromState(back), def, 'state → definition → state → definition is a fixed point');
});

test('a toggle column reopens on its stored labels and patches both lanes', () => {
  const view = { id: 'f1', name: 'Active', type: 'toggle', on: 'Live', off: 'Paused', default: false };
  const def = core.definitionFromFieldView(view);
  assert.deepEqual(def, { type: 'toggle', config: { on: 'Live', off: 'Paused', default: false } });
  const state = core.stateFromDefinition(def);
  state.toggle.on = 'Enabled';
  const patch = core.editPatchConfig(view, core.definitionFromState(state), state);
  assert.deepEqual(patch, { on: 'Enabled', off: 'Paused', default: false });
  assert.deepEqual(core.typeChoices('checkbox').map((t) => t.id), ['checkbox', 'toggle', 'text']);
  assert.deepEqual(core.typeChoices('toggle').map((t) => t.id), ['toggle', 'checkbox', 'text']);
});

test('definition -> state -> definition round-trips for every shape', () => {
  const defs = [
    { type: 'text', config: {} },
    { type: 'select', config: { options: [{ name: 'A', color: '' }, { name: 'B', color: '#e5484d' }] } },
    { type: 'workflow', config: { states: [{ name: 'Open', category: 'not-started' }] } },
    { type: 'number', config: { format: 'percent', decimals: 1 } },
    { type: 'date', config: { format: 'us', time: true } },
    { type: 'field', config: { depth: 2 } },
    { type: 'formula', config: { expression: 'len(Name)' } },
    { type: 'rollup', config: { relationField: 'Tasks', aggregate: 'sum', targetField: 'Estimate' } },
    { type: 'rollup', config: { via: 'Agent/Sessions', aggregate: 'count' } },
    { type: 'rollup', config: { via: 'Agent/Sessions', aggregate: 'sum', targetField: 'Cost', where: [['Kind', '=', 'scheduled']] } },
    { type: 'lookup', config: { relationField: 'Project', targetField: 'Owner' } },
  ];
  for (const def of defs) {
    const state = core.stateFromDefinition(def);
    assert.deepEqual(core.definitionFromState(state), def, `round trip failed for ${def.type}`);
  }
});

test('string options normalise into {name, color} state rows', () => {
  const state = core.stateFromDefinition({ type: 'select', config: { options: ['A', 'B'] } });
  assert.deepEqual(state.options, [{ name: 'A', color: '' }, { name: 'B', color: '' }]);
});

test('option and state ids survive the round trip when present', () => {
  const def = {
    type: 'select',
    config: { options: [{ id: 'low', name: 'Renamed', color: '' }] },
  };
  const back = core.definitionFromState(core.stateFromDefinition(def));
  assert.equal(back.config.options[0].id, 'low');
  const wf = {
    type: 'workflow',
    config: { states: [{ id: 'open', name: 'Opened', category: 'not-started', default: true }] },
  };
  const wfBack = core.definitionFromState(core.stateFromDefinition(wf));
  assert.equal(wfBack.config.states[0].id, 'open');
});

test('TYPE_MIGRATIONS mirrors the engine export exactly', async () => {
  const { TYPE_MIGRATIONS } = await import('../src/engine.js');
  assert.deepEqual(core.TYPE_MIGRATIONS, TYPE_MIGRATIONS);
});

test('the credential sets mirror the engine, so the tray cannot offer a refused kind', async () => {
  const { CREDENTIAL_KINDS, KEYSTORES } = await import('../src/engine.js');
  assert.deepEqual(core.CREDENTIAL_KINDS, CREDENTIAL_KINDS);
  assert.deepEqual(core.KEYSTORES, KEYSTORES);
});

test('a credential column always states its kind and its keystore', () => {
  const blank = core.blankState('key');
  assert.deepEqual(core.definitionFromState({ ...blank, type: 'key' }).config,
    { kind: 'apikey', keystore: 'local' }, 'the defaults are written down, never implied');

  const ssn = core.stateFromDefinition({ type: 'key', config: { kind: 'id', keystore: 'local' } });
  assert.equal(ssn.credential.kind, 'id');
  assert.deepEqual(core.definitionFromState({ ...ssn, type: 'key' }).config, { kind: 'id', keystore: 'local' },
    'a definition round-trips through the form unchanged');
});

test('typeChoices: a new field sees the whole grid; an existing one sees itself plus compatible moves', () => {
  assert.deepEqual(core.typeChoices(null).map((t) => t.id), core.FIELD_TYPES.filter((t) => !t.minted).map((t) => t.id), 'the minted view is never a tile');
  assert.deepEqual(core.typeChoices('select').map((t) => t.id), ['select', 'multiselect', 'workflow', 'text']);
  assert.deepEqual(core.typeChoices('formula').map((t) => t.id), []);
  assert.deepEqual(core.typeChoices('document').map((t) => t.id), ['document']);
  assert.deepEqual(core.typeChoices('relation').map((t) => t.id), ['relation'], 'a relation keeps its type');
});

test('migrateState carries config across a compatible move so the form can be adjusted before saving', () => {
  const sel = core.stateFromDefinition({ type: 'select', config: { options: [{ id: 'lo', name: 'Low', color: '#2ea043' }, { id: 'hi', name: 'High', color: '' }] } });
  const wf = core.migrateState(sel, 'workflow');
  assert.equal(wf.type, 'workflow');
  assert.deepEqual(wf.states.map((s) => [s.id, s.name, s.category]), [['lo', 'Low', 'in-progress'], ['hi', 'High', 'in-progress']]);
  const multi = core.migrateState(sel, 'multiselect');
  assert.deepEqual(multi.options, sel.options);
  const back = core.migrateState(wf, 'select');
  assert.deepEqual(back.options.map((o) => o.name), ['Low', 'High']);
  const num = core.migrateState(core.stateFromDefinition({ type: 'text', config: { default: 'x' } }), 'number');
  assert.equal(num.type, 'number');
  assert.equal(num.default, '', 'a default of the old type does not survive');
});

test('number state: currency code rides `currency`, free text rides `unit`, never both', () => {
  const cur = core.definitionFromState({ type: 'number', number: { format: 'currency', currency: 'EUR', unit: 'days', decimals: 2, separator: false } });
  assert.deepEqual(cur.config, { format: 'currency', currency: 'EUR', decimals: 2 });
  const unit = core.definitionFromState({ type: 'number', number: { format: 'number', currency: 'EUR', unit: 'days', decimals: null, separator: false } });
  assert.deepEqual(unit.config, { unit: 'days' });
});

test('a formula carries the number costume and round-trips it', () => {
  const def = { type: 'formula', config: { expression: 'Price * Count', format: 'currency', currency: 'USD', decimals: 0 } };
  const state = core.stateFromDefinition(def);
  assert.equal(state.number.currency, 'USD');
  assert.deepEqual(core.definitionFromState(state), def);
  const plain = core.definitionFromState({ type: 'text', computed: 'formula', expression: 'len(Name)', number: core.blankState().number });
  assert.deepEqual(plain, { type: 'formula', config: { expression: 'len(Name)' } });
});

test('CURRENCIES lists ISO codes the engine will accept, USD first', () => {
  assert.equal(core.CURRENCIES[0].id, 'USD');
  assert.ok(core.CURRENCIES.length >= 12);
  for (const c of core.CURRENCIES) assert.match(c.id, /^[A-Z]{3}$/);
});

test('the currency list leads with USD, EUR, MXN, CNY, JPY, RUB, CAD (Kyle, 2026-08-23)', () => {
  assert.deepEqual(core.CURRENCIES.slice(0, 7).map((c) => c.id), ['USD', 'EUR', 'MXN', 'CNY', 'JPY', 'RUB', 'CAD']);
});


test('relation state produces the addRelation payload; files carry multiple; documents carry kind', () => {
  const rel = core.definitionFromState({ type: 'relation', relation: { targetDb: 'tbl-1', cardinality: 'many-to-many', inverseName: 'Tasks' } });
  assert.deepEqual(rel, { type: 'relation', config: { targetDb: 'tbl-1', cardinality: 'many-to-many', inverseName: 'Tasks' } });
  assert.deepEqual(core.definitionFromState({ type: 'attachments', multiple: false }).config, { multiple: false });
  assert.deepEqual(core.definitionFromState({ type: 'attachments', multiple: true }).config, {});
  assert.deepEqual(core.definitionFromState({ type: 'document', kind: 'html' }).config, { kind: 'html' });
  assert.deepEqual(core.definitionFromState({ type: 'document', kind: 'markdown' }).config, {});
  const back = core.stateFromDefinition({ type: 'attachments', config: { multiple: false } });
  assert.equal(back.multiple, false);
  assert.equal(core.stateFromDefinition({ type: 'document', config: { kind: 'code' } }).kind, 'code');
  assert.deepEqual(core.DOCUMENT_KINDS, ['markdown', 'html', 'code']);
});

test('select and files wear distinct icons from multiselect and document', () => {
  const icon = (id) => core.FIELD_TYPES.find((t) => t.id === id).icon;
  assert.notEqual(icon('select'), icon('multiselect'));
  assert.notEqual(icon('attachments'), icon('document'));
  assert.equal(icon('select'), 'lucide:chevron-down', 'a select wears the chevron the control itself opens with');
});

test('url wears a link icon, not the command glyph (Kyle, 2026-08-23)', () => {
  assert.equal(core.FIELD_TYPES.find((t) => t.id === 'url').icon, 'lucide:link');
  assert.equal(core.FIELD_TYPES.find((t) => t.id === 'key').icon, '✱', 'a key reads as redacted text');
});

test('no field-type tile is a colour emoji (Feature #138)', () => {
  const emoji = /\p{Emoji_Presentation}/u;
  for (const t of core.FIELD_TYPES) {
    assert.doesNotMatch(t.icon, emoji, `${t.id} still wears an emoji`);
  }
});

test('states keep icons; no default is sent (the first state is the default); moveItem reorders', () => {
  const def = core.definitionFromState({ type: 'workflow', states: [{ id: 'a', name: 'A', category: 'other', icon: '⚑' }, { id: 'b', name: 'B', category: 'done' }] });
  assert.deepEqual(def.config.states, [{ id: 'a', name: 'A', category: 'other', icon: '⚑' }, { id: 'b', name: 'B', category: 'done' }]);
  const back = core.stateFromDefinition(def);
  assert.equal(back.states[0].icon, '⚑');
  assert.deepEqual(core.moveItem(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
  assert.deepEqual(core.moveItem(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
  assert.ok(core.STATE_ICONS.includes('') && core.STATE_ICONS.length >= 8);
});

test('one catalogue serves a table and a select option alike', () => {
  const flat = ['activity', 'bug', 'star'];
  const choices = core.iconChoices(flat);

  assert.equal(choices[0].id, '', 'clearing the icon is the first choice');
  const ids = choices.map((c) => c.id);
  assert.ok(ids.includes('lucide:bug'), 'the flat set is in the catalogue');
  assert.ok(ids.includes('✓'), 'the marks are in the same catalogue');
  assert.equal(new Set(ids).size, ids.length, 'no choice appears twice');

  for (const mark of core.STATE_ICONS.filter(Boolean)) assert.ok(ids.includes(mark), mark);
});

test('a mark is labelled by what it means, so search finds it by word', () => {
  const choices = core.iconChoices(['bug']);
  const tick = choices.find((c) => c.id === '✓');
  assert.match(tick.label, /done|complete|tick|check/i, 'a mark needs a searchable name');
  const bug = choices.find((c) => c.id === 'lucide:bug');
  assert.equal(bug.label, 'bug');
  assert.equal(bug.lucide, 'bug', 'the picker draws the SVG, not the raw value');
});

test('inside a category the marks come first — they say a state, the icons name a thing', () => {
  const choices = core.iconChoices(['activity', 'bug', 'chart-bar']);
  const status = choices.filter((c) => c.hint === 'status');
  const firstFlat = status.findIndex((c) => c.lucide);
  const lastMark = status.map((c) => !!c.mark).lastIndexOf(true);
  assert.ok(lastMark < firstFlat, 'marks lead their own category');
  assert.equal(choices.find((c) => c.id === 'lucide:bug').hint, 'status');
  assert.equal(choices.find((c) => c.id === 'lucide:chart-bar').hint, 'data');
});

test('every offered icon lands in exactly one category', () => {
  const flat = ['wallet', 'dollar-sign', 'user', 'calendar', 'arrow-up', 'message-circle', 'lock', 'camera', 'house', 'file', 'chart-bar'];
  const choices = core.iconChoices(flat).filter((c) => c.id);
  for (const c of choices) {
    assert.ok(c.hint, `${c.id} has no category`);
    assert.ok(core.ICON_CATEGORIES.some((g) => g.name === c.hint), `${c.hint} is not a category`);
  }
  assert.equal(choices.find((c) => c.id === 'lucide:dollar-sign').hint, 'money');
  assert.equal(choices.find((c) => c.id === 'lucide:user').hint, 'people');
  assert.equal(choices.find((c) => c.id === 'lucide:arrow-up').hint, 'arrows');
});

test('the marks sort into the same categories — there is no "marks" group', () => {
  const choices = core.iconChoices([]);
  assert.equal(choices.find((c) => c.id === '✓').hint, 'status');
  assert.equal(choices.find((c) => c.id === '⛓').hint, 'data');
  assert.equal(choices.find((c) => c.id === '→').hint, 'arrows');
  assert.equal(core.ICON_CATEGORIES.some((g) => /mark|flat/i.test(g.name)), false);
});

test('choices come out grouped, in category order, ready for a grid', () => {
  const flat = ['wallet', 'user', 'arrow-up'];
  const groups = core.iconGroups(core.iconChoices(flat));
  assert.deepEqual(groups.map((g) => g.name), core.ICON_CATEGORIES.map((g) => g.name).filter((n) => groups.some((g) => g.name === n)));
  for (const g of groups) assert.ok(g.items.length, `${g.name} is empty and should not be a group`);
  assert.equal(groups.some((g) => g.items.some((i) => i.id === '')), false);
});

test('a name nobody classified still gets offered rather than vanishing', () => {
  const choices = core.iconChoices(['not-a-real-icon']);
  const odd = choices.find((c) => c.id === 'lucide:not-a-real-icon');
  assert.ok(odd, 'an unclassified name must still reach the picker');
  assert.ok(odd.hint, 'and must still land in some category');
});

test('formulaFieldToken quotes exactly what the grammar cannot take bare', () => {
  const t = core.formulaFieldToken;
  assert.equal(t('Estimate'), 'Estimate');
  assert.equal(t('_private2'), '_private2');
  assert.equal(t('Due Date'), '[Due Date]');
  assert.equal(t('Owner email'), '[Owner email]');
  assert.equal(t('P&L'), '[P&L]');
  assert.equal(t('2nd'), '[2nd]');
  assert.equal(t('or'), '[or]', 'keywords never go bare');
  assert.equal(t('True'), '[True]');
  assert.equal(t('min'), '[min]', 'a function name would parse as a call');
});

test('DATE_FORMATS is the engine\'s nine styles; NUMBER_FORMATS gained compact', () => {
  assert.deepEqual(core.DATE_FORMATS, ['iso', 'us', 'eu', 'long', 'short', 'month', 'quarter', 'ordinal', 'relative']);
  assert.deepEqual(core.NUMBER_FORMATS, ['number', 'currency', 'percent', 'compact']);
  assert.deepEqual(core.CLOCKS, ['24h', '12h']);
  assert.deepEqual(core.ZONES, ['floating', 'fixed', 'instant']);
});

test('date state → config: a full grain, long, and a 12h floating clock say nothing; everything else is named', () => {
  const full = core.definitionFromState({ type: 'date', date: { grain: { year: true, month: true, day: true }, format: 'long', time: false, clock: '12h', zone: 'floating', pad: false } });
  assert.deepEqual(full.config, {});
  const expiry = core.definitionFromState({ type: 'date', date: { grain: { year: true, month: true, day: false }, format: 'us', pad: true, time: false } });
  assert.deepEqual(expiry.config, { grain: ['year', 'month'], format: 'us', pad: true });
  const rent = core.definitionFromState({ type: 'date', date: { grain: { year: false, month: false, day: true }, format: 'ordinal', time: false } });
  assert.deepEqual(rent.config, { grain: ['day'], format: 'ordinal' });
  const opening = core.definitionFromState({ type: 'date', date: { grain: { year: false, month: false, day: false }, format: 'long', time: true, clock: '24h', zone: 'fixed', zoneName: 'America/Los_Angeles' } });
  assert.deepEqual(opening.config, { grain: [], time: true, clock: '24h', zone: 'fixed', zoneName: 'America/Los_Angeles' });
  const meeting = core.definitionFromState({ type: 'date', date: { grain: { year: true, month: true, day: true }, format: 'iso', time: true, clock: '12h', zone: 'instant' } });
  assert.deepEqual(meeting.config, { format: 'iso', time: true, zone: 'instant' });
  const hours = core.definitionFromState({ type: 'daterange', date: { grain: { year: false, month: false, day: false }, time: true, elapsed: true } });
  assert.deepEqual(hours.config, { grain: [], time: true, elapsed: true });
  const noElapsed = core.definitionFromState({ type: 'date', date: { grain: { year: true, month: true, day: true }, time: true, elapsed: true } });
  assert.equal(noElapsed.config.elapsed, undefined, 'elapsed belongs to a range');
});

test('config → date state round-trips, and a config with no grain reads as the full grain', () => {
  const s = core.stateFromDefinition({ type: 'date', config: { grain: ['month', 'day'], format: 'us', time: true, clock: '24h', zone: 'instant', pad: true } });
  assert.deepEqual(s.date.grain, { year: false, month: true, day: true });
  assert.equal(s.date.format, 'us');
  assert.equal(s.date.time, true);
  assert.equal(s.date.clock, '24h');
  assert.equal(s.date.zone, 'instant');
  assert.equal(s.date.pad, true);
  const plain = core.stateFromDefinition({ type: 'date', config: {} });
  assert.deepEqual(plain.date.grain, { year: true, month: true, day: true });
  assert.equal(plain.date.clock, '12h');
  assert.equal(plain.date.format, 'long');
  assert.equal(plain.date.zone, 'floating');
  const t = core.stateFromDefinition({ type: 'daterange', config: { grain: [], time: true, elapsed: true } });
  assert.deepEqual(t.date.grain, { year: false, month: false, day: false });
  assert.equal(t.date.elapsed, true);
  for (const def of [
    { type: 'date', config: { grain: ['year', 'month'], format: 'quarter' } },
    { type: 'date', config: { grain: [], time: true, clock: '24h' } },
    { type: 'daterange', config: { time: true, elapsed: true, zone: 'fixed', zoneName: 'Europe/Berlin' } },
  ]) {
    assert.deepEqual(core.definitionFromState(core.stateFromDefinition(def)), def, JSON.stringify(def));
  }
});

test('legalFormats mirrors the engine: a style needing a missing part is not offered', () => {
  assert.deepEqual(core.legalFormats({ year: false, month: false, day: true }), ['iso', 'us', 'eu', 'long', 'short', 'ordinal']);
  assert.deepEqual(core.legalFormats({ year: true, month: true, day: false }), ['iso', 'us', 'eu', 'long', 'short', 'month', 'quarter', 'relative']);
  assert.deepEqual(core.legalFormats({ year: false, month: false, day: false }), []);
});

test('number state carries accounting and the compact format', () => {
  const acc = core.definitionFromState({ type: 'number', number: { format: 'currency', currency: 'USD', accounting: true, decimals: null, separator: false } });
  assert.deepEqual(acc.config, { format: 'currency', currency: 'USD', accounting: true });
  const plainAcc = core.definitionFromState({ type: 'number', number: { format: 'number', accounting: true, decimals: null, separator: false } });
  assert.equal(plainAcc.config.accounting, undefined, 'accounting only rides a currency');
  const compact = core.definitionFromState({ type: 'number', number: { format: 'compact', currency: 'EUR', separator: true, decimals: 0 } });
  assert.deepEqual(compact.config, { format: 'compact', currency: 'EUR', decimals: 0 }, 'compact keeps its currency and drops the separator');
  const s = core.stateFromDefinition({ type: 'number', config: { format: 'currency', currency: 'USD', accounting: true } });
  assert.equal(s.number.accounting, true);
  assert.deepEqual(core.definitionFromState(s).config, { format: 'currency', currency: 'USD', accounting: true });
});

test('the Name field\'s row term rides the definition both ways', () => {
  const s = core.stateFromDefinition({ type: 'text', config: { term: { singular: 'deal', plural: 'deals' } } });
  assert.deepEqual(s.term, { singular: 'deal', plural: 'deals' });
  assert.deepEqual(core.definitionFromState(s).config.term, { singular: 'deal', plural: 'deals' });
  assert.equal(core.definitionFromState(core.blankState('text')).config.term, undefined, 'unset stays absent');
});

test('definitionFromFieldView folds a credential column back into config', () => {
  const d = core.definitionFromFieldView({ type: 'key', kind: 'ssn', keystore: 'vault' });
  assert.deepEqual(d, { type: 'key', config: { kind: 'ssn', keystore: 'vault' } });
  const bare = core.definitionFromFieldView({ type: 'key' });
  assert.deepEqual(bare.config, { kind: 'apikey', keystore: 'local' }, 'absent config folds to the defaults');
});

test('definitionFromFieldView carries each type\'s flattened config', () => {
  const sel = core.definitionFromFieldView({ type: 'select', optionsFull: [{ name: 'a', hue: 'red' }], options: ['a'] });
  assert.deepEqual(sel.config.options, [{ name: 'a', hue: 'red' }], 'optionsFull wins');
  const selOld = core.definitionFromFieldView({ type: 'select', options: ['a', 'b'] });
  assert.deepEqual(selOld.config.options, [{ name: 'a', color: '' }, { name: 'b', color: '' }], 'names alone are wrapped');
  const wf = core.definitionFromFieldView({ type: 'workflow', states: [{ name: 'Open', category: 'to-do' }] });
  assert.deepEqual(wf.config.states, [{ name: 'Open', category: 'to-do' }]);
  const num = core.definitionFromFieldView({ type: 'number', format: 'currency', currency: 'EUR', decimals: 2 });
  assert.deepEqual(num.config, { format: 'currency', currency: 'EUR', decimals: 2 }, 'absent costume keys stay absent');
  const dt = core.definitionFromFieldView({ type: 'date', grain: { year: true, month: true, day: false }, format: 'us', pad: true });
  assert.deepEqual(dt.config, { grain: { year: true, month: true, day: false }, format: 'us', pad: true });
  const fx = core.definitionFromFieldView({ type: 'formula', expression: 'len(Name)', format: 'number' });
  assert.equal(fx.config.expression, 'len(Name)');
  assert.equal(fx.config.format, 'number', 'a formula wears the number costume');
  const lk = core.definitionFromFieldView({ type: 'lookup', via: 'Deal', targetField: 'Amount' });
  assert.deepEqual(lk.config, { relationField: 'Deal', targetField: 'Amount', aggregate: undefined });
  const doc = core.definitionFromFieldView({ type: 'document', kind: 'html' });
  assert.equal(doc.config.kind, 'html');
  const att = core.definitionFromFieldView({ type: 'attachments', multiple: false });
  assert.equal(att.config.multiple, false);
  const fld = core.definitionFromFieldView({ type: 'field', depth: 2 });
  assert.equal(fld.config.depth, 2);
  const dflt = core.definitionFromFieldView({ type: 'text', default: 'x', term: { singular: 'deal', plural: 'deals' } });
  assert.equal(dflt.config.default, 'x');
  assert.deepEqual(dflt.config.term, { singular: 'deal', plural: 'deals' });
});

test('editPatchConfig clears an absent costume key with an explicit null', () => {
  const def = { type: 'number', config: { format: 'number', decimals: 1 } };
  const p = core.editPatchConfig({ type: 'number' }, def, {});
  assert.equal(p.format, 'number');
  assert.equal(p.decimals, 1);
  for (const k of ['unit', 'currency', 'separator', 'accounting']) assert.equal(p[k], null, `${k} clears`);
  const dp = core.editPatchConfig({ type: 'date' }, { type: 'date', config: { grain: { year: true, month: true, day: true } } }, {});
  for (const k of ['format', 'time', 'clock', 'zone', 'zoneName', 'pad', 'elapsed']) assert.equal(dp[k], null, `${k} clears`);
});

test('editPatchConfig builds each type\'s patch body', () => {
  const sel = core.editPatchConfig({ type: 'select' }, { type: 'select', config: { options: [{ name: 'a' }, { name: '  ' }, { name: '' }] } }, {});
  assert.deepEqual(sel.options, [{ name: 'a' }], 'unnamed options are dropped');
  const wf = core.editPatchConfig({ type: 'workflow' }, { type: 'workflow', config: { states: [{ name: 'Open' }, { name: ' ' }] } }, {});
  assert.deepEqual(wf.states, [{ name: 'Open' }], 'unnamed states are dropped');
  const fx = core.editPatchConfig({ type: 'formula' }, { type: 'formula', config: {} }, { expression: 'len(Name)' });
  assert.equal(fx.expression, 'len(Name)');
  const att = core.editPatchConfig({ type: 'attachments' }, { type: 'attachments', config: {} }, { multiple: false });
  assert.equal(att.multiple, false);
  const doc = core.editPatchConfig({ type: 'document' }, { type: 'document', config: {} }, { kind: 'html' });
  assert.equal(doc.kind, 'html');
  const name = core.editPatchConfig({ type: 'text', role: 'name' }, { type: 'text', config: {} }, {});
  assert.equal(name.term, null, 'null clears the term');
  const dflt = core.editPatchConfig({ type: 'text' }, { type: 'text', config: {} }, {});
  assert.equal(dflt.default, null, 'an emptied input clears the default');
  const cred = core.editPatchConfig({ type: 'key' }, core.definitionFromState({ type: 'key', credential: { kind: 'token', keystore: '1password' } }), {});
  assert.equal(cred.kind, 'token', 'the credential kind the dialog shows is the one it sends (Issue #1500)');
  assert.equal(cred.keystore, '1password', 'and so is the keystore');
});

test('every formula function names its group, a doc and an example that parses', async () => {
  const { check } = await import('../src/formula.js');
  assert.deepEqual(core.FORMULA_GROUPS, ['logic', 'text', 'number', 'date']);
  const names = ['Amount', 'Close Date', 'Stage', 'Name', 'Tags', 'Start', 'End'];
  for (const fn of core.FORMULA_FUNCTIONS) {
    assert.ok(core.FORMULA_GROUPS.includes(fn.group), `${fn.name} needs a group`);
    assert.ok(typeof fn.doc === 'string' && fn.doc.length >= 20, `${fn.name} needs a doc sentence`);
    assert.ok(fn.example && fn.example.startsWith(`${fn.name}(`), `${fn.name}'s example must call it`);
    assert.deepEqual(check(fn.example, names), { ok: true }, `${fn.name}'s example must parse: ${fn.example}`);
  }
});

test('formulaFunctionGroups lists every function exactly once, in grammar order', () => {
  const groups = core.formulaFunctionGroups();
  assert.deepEqual(groups.map((g) => g.group), core.FORMULA_GROUPS);
  const all = groups.flatMap((g) => g.fns.map((f) => f.name));
  assert.deepEqual(all.slice().sort(), core.FORMULA_FUNCTIONS.map((f) => f.name).sort());
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual(groups[0].fns.map((f) => f.name), ['if', 'empty', 'contains'], 'logic leads with if');
});

test('formulaFieldChoices greys out what a formula cannot read, and drops the field itself', () => {
  const fields = [
    { name: 'Amount', type: 'number' },
    { name: 'Notes', type: 'document' },
    { name: 'Files', type: 'attachments' },
    { name: 'Health', type: 'formula' },
  ];
  const choices = core.formulaFieldChoices(fields, 'Health');
  assert.deepEqual(choices.map((c) => c.name), ['Amount', 'Notes', 'Files'], 'the edited field never offers itself');
  assert.equal(choices[0].excluded, null);
  assert.match(choices[1].excluded, /document/);
  assert.match(choices[2].excluded, /attachment/);
  assert.equal(choices[0].token, 'Amount');
});

test('agentRecipe for a new field: check, field add, get, and the MCP sequence', () => {
  const r = core.agentRecipe({ table: 'Deals', field: 'Health', expression: 'if([Amount] > 10000, "major", "minor")' });
  assert.deepEqual(r.mcp, ['weave_check_formula', 'weave_add_field', 'weave_get_entity']);
  assert.equal(r.cli[0].cmd, `weave formula check Deals 'if([Amount] > 10000, "major", "minor")'`);
  assert.match(r.cli[0].note, /ok:\s*true/);
  assert.equal(r.cli[1].cmd, `weave field add Deals Health formula --config '{"expression":"if([Amount] > 10000, \\"major\\", \\"minor\\")"}'`);
  assert.equal(r.cli[2].cmd, 'weave get Deals#1');
  assert.match(r.text, /^# 1 · /m);
  assert.match(r.text, /weave_check_formula → weave_add_field → weave_get_entity/);
});

test('agentRecipe for an existing field updates instead of adding, and excludes the field from the check', () => {
  const r = core.agentRecipe({ table: 'Sales/Deals', field: 'Health', expression: 'Amount * 2', edit: true });
  assert.equal(r.cli[0].cmd, `weave formula check Sales/Deals 'Amount * 2' --exclude-field Health`);
  assert.equal(r.cli[1].cmd, `weave field update Sales/Deals Health --config '{"expression":"Amount * 2"}'`);
  assert.deepEqual(r.mcp, ['weave_check_formula', 'weave_update_field', 'weave_get_entity']);
});

test('agentRecipe quotes for the shell and stands in for what is not typed yet', () => {
  const r = core.agentRecipe({ table: 'Deals', field: '', expression: `concat(Name, "'s deal")` });
  assert.equal(r.cli[0].cmd, `weave formula check Deals 'concat(Name, "'\\''s deal")'`, 'a single quote inside single quotes');
  assert.match(r.cli[1].cmd, /weave field add Deals <name> formula/);
  const blank = core.agentRecipe({ table: 'Deals', field: 'X', expression: '' });
  assert.equal(blank.cli[0].cmd, `weave formula check Deals '<expression>'`);
  const spaced = core.agentRecipe({ table: 'Deals', field: 'Deal Health', expression: '1' });
  assert.equal(spaced.cli[1].cmd, `weave field add Deals 'Deal Health' formula --config '{"expression":"1"}'`, 'a name with a space is quoted');
});

const FIELDS = [
  { name: 'Stage', type: 'select' }, { name: 'Start Date', type: 'date' }, { name: 'Amount', type: 'number' },
  { name: 'Notes', type: 'document' }, { name: 'Health', type: 'formula' },
];

test('formulaSuggest: an open bracket offers fields, ranked by prefix, excluded and self left out', () => {
  const r = core.formulaSuggest('concat([St', 10, FIELDS, 'Health');
  assert.equal(r.kind, 'field');
  assert.equal(r.start, 7, 'the replacement starts at the bracket');
  assert.deepEqual(r.items.map((i) => i.label), ['[Stage]', '[Start Date]']);
  assert.deepEqual(r.items.map((i) => i.detail), ['select', 'date']);
  const all = core.formulaSuggest('[', 1, FIELDS, 'Health');
  assert.deepEqual(all.items.map((i) => i.label), ['[Stage]', '[Start Date]', '[Amount]'], 'a bare bracket lists every readable field but the one being edited');
  assert.equal(core.formulaSuggest('[Stage] + 1', 11, FIELDS).kind, null, 'a closed bracket offers nothing');
});

test('formulaSuggest: two letters offer functions by prefix; one letter and a closed word offer nothing', () => {
  const r = core.formulaSuggest('1 + da', 6, FIELDS);
  assert.equal(r.kind, 'function');
  assert.equal(r.start, 4);
  assert.deepEqual(r.items.map((i) => i.label), ['dateadd()', 'datediff()', 'day()', 'days()']);
  assert.equal(r.items[0].detail, 'dateadd(date, n, unit)');
  assert.equal(core.formulaSuggest('1 + d', 5, FIELDS).kind, null, 'one letter is too little');
  assert.equal(core.formulaSuggest('upper(', 6, FIELDS).kind, null, 'a call already opened offers nothing');
  assert.equal(core.formulaSuggest('zz', 2, FIELDS).kind, null, 'no match, no popover');
  const mid = core.formulaSuggest('ro + 1', 2, FIELDS);
  assert.deepEqual(mid.items.map((i) => i.label), ['round()'], 'the word under the caret, not the whole text');
});

test('formulaApply rewrites the word under the caret and lands the caret inside a call', () => {
  const s = core.formulaSuggest('concat([St', 10, FIELDS);
  assert.deepEqual(core.formulaApply('concat([St', s, s.items[0]), { text: 'concat([Stage]', caret: 14 });
  const f = core.formulaSuggest('1 + da', 6, FIELDS);
  assert.deepEqual(core.formulaApply('1 + da', f, f.items[0]), { text: '1 + dateadd()', caret: 12 });
  const mid = core.formulaSuggest('ro + 1', 2, FIELDS);
  assert.deepEqual(core.formulaApply('ro + 1', mid, mid.items[0]), { text: 'round() + 1', caret: 6 });
});

test('the display and its scale ride the number costume, canonical-minimal', () => {
  assert.deepEqual(core.NUMBER_DISPLAYS, ['text', 'bar', 'ring', 'heat']);
  const blank = core.blankState('number');
  assert.equal(blank.number.display, 'text');
  assert.equal(blank.number.scale, 'column');
  assert.deepEqual(core.definitionFromState({ ...blank, type: 'number' }).config, {}, 'text on the column scale says nothing');
  const bar = { ...blank, type: 'number', number: { ...blank.number, display: 'bar' } };
  assert.deepEqual(core.definitionFromState(bar).config, { display: 'bar' }, 'the column scale is the default');
  const ring = { ...blank, type: 'number', number: { ...blank.number, display: 'ring', scale: 5 } };
  assert.deepEqual(core.definitionFromState(ring).config, { display: 'ring', scale: 5 });
  const text = { ...blank, type: 'number', number: { ...blank.number, display: 'text', scale: 5 } };
  assert.deepEqual(core.definitionFromState(text).config, {}, 'a scale means nothing to text');
});

test('a display round-trips through the form, on a number and on a formula', () => {
  for (const def of [
    { type: 'number', config: { format: 'percent', display: 'bar', scale: 1 } },
    { type: 'formula', config: { expression: '[A] * 2', display: 'heat' } },
  ]) {
    const back = core.definitionFromState(core.stateFromDefinition(def));
    assert.deepEqual(back, def);
  }
  const view = { name: 'Score', type: 'number', display: 'ring', scale: 10 };
  assert.deepEqual(core.definitionFromFieldView(view).config, { display: 'ring', scale: 10 }, 'the flat schema view folds back');
});

test('an edit sends every display lane, so going back to text clears the scale', () => {
  const existing = { name: 'Score', type: 'number', display: 'bar', scale: 10 };
  const state = core.stateFromDefinition(core.definitionFromFieldView(existing));
  state.number.display = 'text';
  const patch = core.editPatchConfig(existing, core.definitionFromState(state), state);
  assert.equal(patch.display, null);
  assert.equal(patch.scale, null);
});

test('rating is a tile with a star, and a fresh one is five stars', () => {
  const tile = core.FIELD_TYPES.find((t) => t.id === 'rating');
  assert.ok(tile && !tile.computed, 'a value tile');
  assert.deepEqual(core.RATING_PRESETS, [3, 5, 7]);
  const blank = core.blankState('rating');
  assert.deepEqual(blank.rating, { max: 5, icon: 'lucide:star', color: 'ink' });
  assert.deepEqual(core.definitionFromState({ ...blank, type: 'rating' }).config, { max: 5, icon: 'lucide:star' }, 'both keys written down, as the engine stores them');
});

test('a rating round-trips through the form, the schema view and an edit', () => {
  const def = { type: 'rating', config: { max: 7, icon: 'lucide:heart', default: 3 } };
  assert.deepEqual(core.definitionFromState(core.stateFromDefinition(def)), def);
  const view = { name: 'Fit', type: 'rating', max: 7, icon: 'lucide:heart' };
  assert.deepEqual(core.definitionFromFieldView(view).config, { max: 7, icon: 'lucide:heart' });
  const state = core.stateFromDefinition(core.definitionFromFieldView(view));
  state.rating.max = 3;
  const patch = core.editPatchConfig(view, core.definitionFromState(state), state);
  assert.equal(patch.max, 3);
  assert.equal(patch.icon, 'lucide:heart');
  assert.equal(patch.default, null, 'no default, so an edit clears any');
});

test('the dialog takes any whole-number max up to the engine\'s guard, five unless named', async () => {
  const { RATING_MAX } = await import('../src/engine.js');
  assert.equal(core.RATING_MAX, RATING_MAX, 'the dialog mirrors the engine guard');
  assert.equal(core.blankState('rating').rating.max, 5, 'a fresh rating is out of five');
  for (const max of [1, 12, 40, 100]) {
    const state = core.blankState('rating');
    state.rating.max = max;
    assert.equal(core.definitionFromState(state).config.max, max);
  }
  assert.equal(core.ratingMaxValue('12'), 12, 'the typed box reads a whole number');
  assert.equal(core.ratingMaxValue('0'), null);
  assert.equal(core.ratingMaxValue('4.5'), null);
  assert.equal(core.ratingMaxValue('101'), null, 'past the guard is refused, not clamped silently');
  assert.equal(core.ratingMaxValue(''), null);
});

test('the default preview label says "Default: n of max"', () => {
  assert.equal(core.ratingDefaultLabel('3', 5), 'Default: 3 of 5');
  assert.equal(core.ratingDefaultLabel('', 5), 'Default: none, of 5');
});

test('the default preview keys: arrows move it, a digit sets it, Backspace clears, the rest pass', () => {
  const k = core.ratingDefaultKey;
  assert.equal(k('', 5, 'ArrowRight'), '1', 'from none, right is 1');
  assert.equal(k('3', 5, 'ArrowRight'), '4');
  assert.equal(k('3', 5, 'ArrowUp'), '4');
  assert.equal(k('5', 5, 'ArrowRight'), '5', 'held at the max');
  assert.equal(k('3', 5, 'ArrowLeft'), '2');
  assert.equal(k('3', 5, 'ArrowDown'), '2');
  assert.equal(k('1', 5, 'ArrowLeft'), '', 'below 1 is none');
  assert.equal(k('', 5, 'ArrowLeft'), '', 'none stays none');
  assert.equal(k('', 5, 'Home'), '');
  assert.equal(k('2', 5, 'End'), '5');
  assert.equal(k('', 5, '4'), '4', 'a digit sets it');
  assert.equal(k('', 3, '9'), '3', 'a digit past the max sets the max');
  assert.equal(k('3', 5, '0'), '', '0 clears, like Backspace');
  assert.equal(k('3', 5, 'Backspace'), '');
  assert.equal(k('3', 5, 'Delete'), '');
  assert.equal(k('3', 5, 'Tab'), undefined, 'Tab is not the preview\'s');
  assert.equal(k('3', 5, 'a'), undefined);
});

test('a default above a lowered max clamps down, in the state and in the definition', () => {
  assert.equal(core.clampRatingDefault('7', 5), '5');
  assert.equal(core.clampRatingDefault('3', 5), '3');
  assert.equal(core.clampRatingDefault('', 5), '');
  const state = core.stateFromDefinition({ type: 'rating', config: { max: 7, icon: 'lucide:heart', default: 6 } });
  state.rating.max = 4;
  assert.equal(core.definitionFromState(state).config.default, 4, 'the definition carries the clamped default');
});

test('sortby is in the builder catalog, and a formula can wear a sparkline with a style', () => {
  const sortby = core.FORMULA_FUNCTIONS.find((f) => f.name === 'sortby');
  assert.ok(sortby, 'the chip is offered');
  assert.match(sortby.example, /sortby\(/);
  assert.deepEqual(core.SPARKLINE_STYLES, ['line', 'column', 'winloss']);
  const def = { type: 'formula', config: { expression: 'sortby([A], [B])', display: 'sparkline', style: 'winloss' } };
  assert.deepEqual(core.definitionFromState(core.stateFromDefinition(def)), def, 'round-trips through the form');
  const line = { type: 'formula', config: { expression: '[A]', display: 'sparkline' } };
  assert.deepEqual(core.definitionFromState(core.stateFromDefinition(line)), line, 'line is the default style and is not written down');
  const view = { name: 'Trend', type: 'formula', expression: '[A]', display: 'sparkline', style: 'column' };
  assert.deepEqual(core.definitionFromFieldView(view).config, { expression: '[A]', display: 'sparkline', style: 'column' });
  const state = core.stateFromDefinition(core.definitionFromFieldView(view));
  state.number.display = 'text';
  const patch = core.editPatchConfig(view, core.definitionFromState(state), state);
  assert.equal(patch.display, null);
  assert.equal(patch.style, null, 'back to text clears the style');
});

test('the colour rides the number costume and the rating, canonical-minimal', () => {
  assert.deepEqual(core.CELL_COLORS, ['ink', 'icon', 'accent']);
  assert.deepEqual(Object.keys(core.CELL_COLOR_LABELS), core.CELL_COLORS, 'every colour has a label');
  assert.equal(core.CELL_COLOR_LABELS.ink, 'Quiet ink');
  const blank = core.blankState('number');
  assert.equal(blank.number.color, 'ink');
  assert.equal(core.blankState('rating').rating.color, 'ink');
  const bar = { ...blank, type: 'number', number: { ...blank.number, display: 'bar', color: 'ink' } };
  assert.deepEqual(core.definitionFromState(bar).config, { display: 'bar' }, 'ink says nothing');
  bar.number.color = 'accent';
  assert.deepEqual(core.definitionFromState(bar).config, { color: 'accent', display: 'bar' });
  const spark = { ...core.blankState('text'), computed: 'formula', expression: '[A]', number: { ...blank.number, display: 'sparkline', style: 'column', color: 'icon' } };
  assert.deepEqual(core.definitionFromState(spark).config, { expression: '[A]', color: 'icon', display: 'sparkline', style: 'column' }, 'a sparkline keeps its colour');
  const rating = { ...core.blankState('rating'), rating: { max: 7, icon: 'lucide:heart', color: 'icon' } };
  assert.deepEqual(core.definitionFromState(rating).config, { max: 7, icon: 'lucide:heart', color: 'icon' });
});

test('a colour round-trips through the form and the flat schema view', () => {
  for (const def of [
    { type: 'number', config: { color: 'accent', display: 'bar' } },
    { type: 'formula', config: { expression: '[A] * 2', color: 'icon', display: 'heat' } },
    { type: 'rating', config: { max: 5, icon: 'lucide:star', color: 'accent' } },
  ]) assert.deepEqual(core.definitionFromState(core.stateFromDefinition(def)), def);
  assert.deepEqual(core.definitionFromFieldView({ name: 'R', type: 'rating', max: 5, icon: 'lucide:star', color: 'ink' }).config, { max: 5, icon: 'lucide:star' });
  assert.deepEqual(core.definitionFromFieldView({ name: 'S', type: 'number', display: 'ring', color: 'ink' }).config, { display: 'ring' });
  assert.deepEqual(core.definitionFromFieldView({ name: 'S', type: 'number', display: 'ring', color: 'icon' }).config, { display: 'ring', color: 'icon' });
});

test('an edit sends the colour lane, so going back to ink clears it', () => {
  const num = { name: 'Score', type: 'number', display: 'bar', color: 'accent' };
  const ns = core.stateFromDefinition(core.definitionFromFieldView(num));
  assert.equal(ns.number.color, 'accent');
  ns.number.color = 'ink';
  assert.equal(core.editPatchConfig(num, core.definitionFromState(ns), ns).color, null);
  const rat = { name: 'Fit', type: 'rating', max: 5, icon: 'lucide:star', color: 'icon' };
  const rs = core.stateFromDefinition(core.definitionFromFieldView(rat));
  assert.equal(rs.rating.color, 'icon');
  assert.equal(core.editPatchConfig(rat, core.definitionFromState(rs), rs).color, 'icon');
  rs.rating.color = 'ink';
  assert.equal(core.editPatchConfig(rat, core.definitionFromState(rs), rs).color, null);
});

test('an edit sends the recipe of a lookup or a relation rollup, never of a space rollup', () => {
  const rollup = { type: 'rollup', via: 'Deals', targetField: 'Fit', aggregate: 'avg' };
  const def = core.definitionFromFieldView(rollup);
  assert.deepEqual(core.editPatchConfig(rollup, def, {}), { relationField: 'Deals', targetField: 'Fit', aggregate: 'avg' });
  const count = { ...def, config: { ...def.config, targetField: '', aggregate: 'count' } };
  assert.deepEqual(core.editPatchConfig(rollup, count, {}), { relationField: 'Deals', targetField: null, aggregate: 'count' });
  const lookup = { type: 'lookup', via: 'Deals', targetField: 'Fit' };
  assert.deepEqual(core.editPatchConfig(lookup, core.definitionFromFieldView(lookup), {}), { relationField: 'Deals', targetField: 'Fit' });
  const space = { type: 'rollup', viaTable: 'Deal', targetField: 'Fit', aggregate: 'avg' };
  assert.deepEqual(core.editPatchConfig(space, core.definitionFromFieldView(space), {}), {});
});

test('recipeResult names the kind of value a recipe gives, so the tray can warn when it changes', () => {
  assert.equal(core.recipeResult('lookup', null, 'number'), 'list');
  assert.equal(core.recipeResult('rollup', 'join', 'number'), 'text');
  assert.equal(core.recipeResult('rollup', 'count', null), 'number');
  assert.equal(core.recipeResult('rollup', 'avg', 'rating'), 'number');
  assert.equal(core.recipeResult('rollup', 'max', 'date'), 'date');
  assert.equal(core.recipeResult('rollup', 'min', 'text'), 'text');
  assert.equal(core.recipeChangeNote('Score', 'number', 'number'), null);
  assert.equal(core.recipeChangeNote('Score', 'number', 'text'),
    'Score gives text instead of a number after this change: a filter, a sort or a formula that reads it may stop matching.');
});

test('every full-width checkbox row in the field dialog is built by checkRow', () => {
  assert.ok(/^function checkRow\(label, on, flip\b/m.test(DIALOG), 'field-dialog.js has no top-level checkRow(label, on, flip)');
  assert.equal(DIALOG.match(/form-check full/g)?.length, 1, 'a form-check full row built outside checkRow');
});

test('option rows and state rows come from one choiceListEditor with no per-kind mousedown guard', () => {
  assert.ok(!/\bonRow\b/.test(DIALOG), 'choiceListEditor still takes a per-kind onRow hook');
  assert.ok(!/'mousedown', \(e\) => e\.stopPropagation\(\)/.test(DIALOG), 'a choice row still swallows mousedown');
});

test('the next-state button is a setting of the state field: off until someone turns it on, then kept as they left it (Feature #413)', () => {
  assert.equal(core.NEXT_STATE_BUTTON, false, 'the one constant that decides the default');
  assert.equal(core.nextStateOn({ type: 'workflow' }), false);
  assert.equal(core.nextStateOn({ type: 'workflow', nextStateButton: true }), true);
  assert.equal(core.nextStateOn({ type: 'workflow', nextStateButton: false }), false);
  const untouched = core.blankState('workflow');
  assert.equal('nextStateButton' in core.definitionFromState(untouched).config, false, 'a switch nobody touched stores nothing');
  const view = { type: 'workflow', states: [{ name: 'Open', category: 'not-started' }], nextStateButton: true };
  const def = core.definitionFromFieldView(view);
  assert.equal(def.config.nextStateButton, true);
  const state = core.stateFromDefinition(def);
  assert.equal(state.nextStateButton, true);
  state.nextStateButton = false;
  const off = core.definitionFromState(state);
  assert.equal(off.config.nextStateButton, false, 'turned off by hand is stored, so a later default never turns it back on');
  assert.equal(core.editPatchConfig(view, off, state).nextStateButton, false);
  const plain = { type: 'workflow', states: view.states };
  const same = core.stateFromDefinition(core.definitionFromFieldView(plain));
  assert.equal('nextStateButton' in core.editPatchConfig(plain, core.definitionFromState(same), same), false);
});

test('the next state skips canceled states and stops at a done or canceled one (Feature #413)', () => {
  const f = { type: 'workflow', states: [
    { name: 'Open', category: 'not-started' }, { name: 'Dropped', category: 'canceled' }, { name: 'Review', category: 'in-progress' },
    { name: 'Done', category: 'done' }, { name: 'Archived', category: 'done' }, { name: 'Canceled', category: 'canceled' }] };
  const next = (was) => core.nextState(f, was)?.name ?? null;
  assert.equal(next(null), 'Open', 'an empty state moves to the first one');
  assert.equal(next('Open'), 'Review', 'never into a canceled state');
  assert.equal(next('Review'), 'Done');
  assert.equal(next('Done'), null);
  assert.equal(next('Canceled'), null);
  assert.equal(next('Dropped'), null);
  assert.equal(core.nextState({ type: 'workflow', states: [{ name: 'Open', category: 'not-started' }, { name: 'Canceled', category: 'canceled' }] }, 'Open'), null, 'nothing left but canceled');
  assert.equal(core.nextState({ type: 'workflow' }, 'Open'), null);
});

test('the settings tray keeps each option icon through a save (Issue #2087)', () => {
  const view = { type: 'select', options: ['Low', 'High'], optionsFull: [{ id: 'lo', name: 'Low', hue: '', icon: 'lucide:star', color: '' }, { id: 'hi', name: 'High', hue: '', icon: '', color: '#e5484d' }] };
  const state = core.stateFromDefinition(core.definitionFromFieldView(view));
  assert.equal(state.options[0].icon, 'lucide:star');
  state.options[1].icon = 'lucide:zap';
  const patch = core.editPatchConfig(view, core.definitionFromState(state), state);
  assert.deepEqual(patch.options.map((o) => [o.name, o.icon]), [['Low', 'lucide:star'], ['High', 'lucide:zap']]);
  state.options[0].icon = '';
  const cleared = core.editPatchConfig(view, core.definitionFromState(state), state);
  assert.equal(cleared.options[0].icon, '', 'a cleared icon is sent as empty so the engine drops it');
  const multi = core.stateFromDefinition({ type: 'multiselect', config: { options: [{ name: 'a', color: '', icon: 'lucide:tag' }] } });
  assert.equal(core.definitionFromState(multi).config.options[0].icon, 'lucide:tag');
  assert.deepEqual(core.definitionFromState({ type: 'select', options: [{ name: 'New', color: '' }] }).config.options, [{ name: 'New', color: '' }], 'an option never given an icon sends none');
});
