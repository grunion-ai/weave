import '../public/chip-core.js';
import '../public/icon-registry.js';
import '../public/field-dialog-core.js';
import '../public/mark-icons.js';
import { sharedGlobal } from './public-globals.js';
const FIELD_DIALOG_CORE = sharedGlobal('fieldDialogCore');
export const REQUIRABLE_TYPES = FIELD_DIALOG_CORE.REQUIRABLE;
export const REQUIRED_AFTER_CREATE_TYPES = FIELD_DIALOG_CORE.REQUIRED_AFTER_CREATE;
export const FIELD_TYPE_VOCABULARY = [
  { type: 'text', renders: 'inline text input', config: ['default', 'fill'] },
  { type: 'number', renders: 'right-aligned, tabular figures; with a `display` of bar, ring or heat, a small graphic filled to the value\'s share of the `scale` (the column max, or a fixed number) beside the text, drawn in the field\'s `color` (ink, icon or accent)', config: ['format', 'unit', 'currency', 'decimals', 'separator', 'accounting', 'display', 'scale', 'color', 'default'] },
  { type: 'rating', renders: 'a row of `max` icons (a star unless the config names another from the inventory), the first `n` filled; click the nth to set n, click the current one again to clear to 0; in the grid a digit sets it and Backspace clears; the value is a whole number 0..max, which formulas, sort, filter and CSV read as a number; `color` ink draws filled icons in the text colour, icon in the icon\'s own hue, accent in the workspace accent', config: ['max', 'icon', 'color', 'default'] },
  { type: 'date', renders: 'inline date input with a picker button — a calendar, or a month/year, month/day, year or day-of-month picker when the grain stores less', config: ['grain', 'format', 'time', 'clock', 'zone', 'zoneName', 'pad', 'default'] },
  { type: 'daterange', renders: 'a pair of date inputs, both wearing the grain and costume; an elapsed span when asked', config: ['grain', 'format', 'time', 'clock', 'zone', 'zoneName', 'pad', 'elapsed', 'default'] },
  { type: 'checkbox', renders: 'a checkbox', config: ['default'] },
  { type: 'toggle', renders: 'a switch wearing the label of its state — `on` or `off` as the config names them; click or Space flips it; the value stays true/false', config: ['on', 'off', 'default'] },
  { type: 'url', renders: 'inline input, opens in a new tab', config: ['default'] },
  { type: 'email', renders: 'inline input, opens a mail client', config: ['default'] },
  { type: 'select', renders: 'one soft chip; click picks from the options', config: ['options', 'default'] },
  { type: 'multiselect', renders: 'a row of chips', config: ['options', 'default'] },
  { type: 'workflow', renders: 'one state chip, colored by its category unless the state carries a hue; with nextStateButton true, a record shows a button that moves it to its next state', config: ['states', 'nextStateButton'] },
  { type: 'relation', renders: 'chips carrying the target\'s name, each with ×, plus "+ link"', config: ['targetDb', 'targetDbs', 'cardinality', 'inverseName'], verb: 'add_relation' },
  { type: 'lookup', renders: 'read-only cell on a tinted background; its header and field label are marked ↳', config: ['relationField', 'targetField'] },
  { type: 'rollup', renders: 'read-only cell on a tinted background; its header and field label are marked Σ; wearing the target column\'s costume; on a System/Spaces record a `via` rollup is the figure the grid footer shows under that column', config: ['relationField', 'via', 'where', 'targetField', 'aggregate', 'separator'] },
  { type: 'formula', renders: 'read-only cell on a tinted background; its header and field label are marked ƒ; a numeric result can wear a bar, ring or heat display like a number; a list result (a lookup, or sortby over lookups) can wear `display: sparkline` in a `style` of line, column or winloss, drawn from the last 60 points, sorted and filtered on its last value; the graphic wears the field\'s `color` like a number', config: ['expression', 'format', 'unit', 'currency', 'decimals', 'separator', 'accounting', 'display', 'scale', 'style', 'color'] },
  { type: 'document', renders: 'every document field is a column of its own: the description previews its first lines; any other renders as a named chip wearing its kind', config: ['kind', 'displayInline', 'fill'] },
  { type: 'attachments', renders: 'file chips or previews; displayInline renders content without the field heading', config: ['multiple', 'preview', 'size', 'fit', 'displayInline'] },
  { type: 'avatar', renders: 'the record\'s face: an uploaded image, or initials on a colour from the name; it leads the record\'s chip, card, crumb and header. One per table. The value is a file on the record (upload through the field\'s files route); `shape` is round (people, agents) or square (organisations, logos). Never an icon: an icon says what kind of record, an avatar says which record', config: ['shape'] },
  { type: 'field', renders: 'a field definition as a value — what the Fields registry\'s Definition is', config: ['types', 'depth'] },
  { type: 'key', renders: 'a masked chip naming the credential, never the secret', config: ['kind', 'keystore', 'parts'] },
  { type: 'view', renders: 'the record as its chip (inline: name, then the state and a few fields behind a caret) or its card (a tile: the #id link, name, state, description preview, a few fields); every table has one of each, minted and hidden', config: ['shape', 'link', 'state', 'description', 'fields'] },
].map((v) => (REQUIRABLE_TYPES.includes(v.type) ? { ...v, config: [...v.config, 'required'] } : v));
const RAMP = sharedGlobal('chipCore');
export const OPTION_COLORS = Object.entries(RAMP.HUE_HEX).map(([name, value]) => {
  const aliases = Object.entries(RAMP.HUE_ALIAS).filter(([, hue]) => hue === name).map(([a]) => a);
  return { value, name, ...(aliases.length ? { aliases } : {}) };
});

const REGISTRY = sharedGlobal('weaveIconRegistry');
const ICON_FORM = 'lucide:<name>';
export const ICONS = FIELD_DIALOG_CORE.ICON_INVENTORY;

const ICON_SYNONYMS = [
  ['building buildings office company factory warehouse city', 'landmark house'],
  ['handshake deal partner partnership', 'users briefcase heart'],
  ['tag tags label labels', 'ticket bookmark hash'],
  ['repeat loop recurring cycle sync', 'refresh-cw history'],
  ['idea bulb light-bulb', 'lightbulb sparkles'],
  ['cog gear', 'settings sliders-horizontal'],
  ['person account profile', 'user users'],
  ['comment chat', 'message-circle message-square'],
  ['graph analytics', 'chart-bar chart-column chart-pie'],
  ['task todo', 'square-check list-checks'],
].flatMap(([keys, names]) => keys.split(' ').map((k) => [k, names.split(' ')]));
const iconCategory = (name) => FIELD_DIALOG_CORE.categoryOf(`lucide:${name}`);
const iconWords = (s) => s.split('-').filter((t) => t && !/^\d+$/.test(t));
const iconQuery = (v) => String(v ?? '').trim().toLowerCase().replace(/^(lucide|iconly):/, '').replace(/[\s_]+/g, '-');
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}
export function nearestNames(given, names, limit = 8) {
  const q = String(given ?? '').toLowerCase();
  return [...new Set(names)].map((name) => ({ name, d: editDistance(q, name.toLowerCase()) }))
    .sort((a, b) => a.d - b.d || (a.name < b.name ? -1 : 1))
    .slice(0, limit)
    .map((m) => m.name);
}
function iconDistance(q, qw, name) {
  for (const [k, names] of ICON_SYNONYMS) if (qw.includes(k) && names.includes(name)) return -1 + names.indexOf(name) / 100;
  const nw = iconWords(name);
  const gap = (a, b) => editDistance(a, b) / Math.max(a.length, b.length);
  let d = Math.min(gap(q, name), 0.1 + Math.min(...qw.flatMap((t) => nw.map((u) => gap(t, u))), 1));
  if (q.length >= 3 && (name.includes(q) || (name.length >= 3 && q.includes(name)))) d = Math.min(d, 0.2);
  if (qw.some((t) => t.length >= 3 && nw.some((u) => u === t))) d = Math.min(d, 0.3);
  if (qw.some((k) => REGISTRY.ALIASES[k] === name)) d = Math.min(d, 0.25);
  return d;
}
const iconEntry = (name) => ({ name, category: iconCategory(name) });
export function nearestIcons(value, limit = 3) {
  const q = iconQuery(value);
  if (!q) return [];
  const qw = iconWords(q);
  return ICONS.map((name) => ({ name, d: iconDistance(q, qw, name) }))
    .filter((m) => m.d < 0.4)
    .sort((a, b) => a.d - b.d || a.name.length - b.name.length || (a.name < b.name ? -1 : 1))
    .slice(0, limit)
    .map((m) => iconEntry(m.name));
}
export function searchIcons(query, limit = 20) {
  const q = iconQuery(query);
  const hit = (name) => name.includes(q) || iconCategory(name) === q
    || ICON_SYNONYMS.some(([k, names]) => (k.startsWith(q) || q.startsWith(k)) && names.includes(name));
  const direct = q ? ICONS.filter(hit) : [];
  const out = { form: ICON_FORM, query: String(query ?? '').trim() };
  if (direct.length) return { ...out, matches: direct.slice(0, limit).map(iconEntry) };
  return { ...out, fuzzy: true, matches: nearestIcons(q, 5) };
}
const listOf = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((s) => String(s ?? '').trim()).filter(Boolean);
export function vocabularyView(section, query) {
  const qs = listOf(query);
  const names = listOf(section);
  if (!names.length && qs.length) names.push('icons');
  if (!names.length) return VOCABULARY;
  for (const name of names) if (!Object.hasOwn(VOCABULARY, name)) throw new Error(`Unknown vocabulary section '${name}' (${Object.keys(VOCABULARY).join(', ')})`);
  if (qs.length && !names.includes('icons')) throw new Error(`query searches the icons section only (section 'icons'), not '${names.join(', ')}'`);
  const icons = () => (qs.length === 1 ? searchIcons(qs[0])
    : { form: ICON_FORM, searches: qs.map((q) => { const { form, ...rest } = searchIcons(q); return rest; }) });
  const one = (name) => (name === 'icons' && qs.length ? icons() : VOCABULARY[name]);
  return names.length === 1 ? one(names[0]) : Object.fromEntries(names.map((n) => [n, one(n)]));
}

export const FORMULA_FUNCTIONS = FIELD_DIALOG_CORE.FORMULA_FUNCTIONS;
export const FORMULA_GROUPS = FIELD_DIALOG_CORE.FORMULA_GROUPS;

const MARK_CHARS = Object.keys(sharedGlobal('weaveMarkIcons').MARKS);

export const VOCABULARY = {
  fieldTypes: FIELD_TYPE_VOCABULARY,
  optionColors: OPTION_COLORS,
  icons: {
    form: ICON_FORM,
    legacy: 'iconly:<name> — the set stored before 2026-09-02; every name still resolves to its Lucide twin (see aliases)',
    aliases: REGISTRY.ALIASES,
    marks: MARK_CHARS,
    fallback: 'Anything else is refused — an emoji is not an icon. A legacy iconly:<name> resolves through aliases; a mark character (✓, ◔) is its own value.',
    names: ICONS,
  },
  numberFormats: ['number', 'currency', 'percent', 'compact'],
  numberDisplays: ['text', 'bar', 'ring', 'heat'],
  sparklineStyles: ['line', 'column', 'winloss'],
  cellColors: ['ink', 'icon', 'accent'],
  dateFormats: ['iso', 'us', 'eu', 'long', 'short', 'month', 'quarter', 'ordinal', 'relative'],
  dateGrains: ['year', 'month', 'day'],
  dateGrainForm: 'a list of parts, e.g. ["year","month"] for a month or ["year"] for a year',
  dateStyleNeeds: { month: ['month'], quarter: ['month'], ordinal: ['day'], relative: ['year'] },
  clocks: ['24h', '12h'],
  zones: ['floating', 'fixed', 'instant'],
  documentKinds: ['markdown', 'html', 'code'],
  cardinalities: ['many-to-one', 'one-to-many', 'many-to-many', 'one-to-one'],
  stateCategories: ['not-started', 'in-progress', 'done', 'canceled'],
  aggregates: ['count', 'sum', 'avg', 'min', 'max', 'join', 'median', 'stdev', 'distinct', 'filled', 'empty', 'range'],
  systemFields: ['Created At', 'Modified At', 'Created By', 'Modified By'],
  viewKinds: ['table'],
  columnWidth: {
    min: 60,
    unsetCap: 260,
    note: 'An unset column caps at 260px and ellipsises. A set width is a floor as well as a ceiling, so the column holds that width in a grid wider than its card.',
  },
  fieldDescription: {
    key: 'description',
    note: 'config.description on any field type except view: plain text saying what the value represents and how it is written. Emitted by the schema as the field\'s `description`, drawn under the label on the entity page and as the column tooltip. null clears it. On a view field, `description` is the description SIZE (none, small, medium, large) instead.',
  },
  fieldRequired: {
    key: 'required',
    types: REQUIRABLE_TYPES,
    note: '`required: true` in a field\'s config means weave refuses to create a record without a value for that field (a default counts) and refuses any write that would empty it. Every type a person fills in takes it: text, number, rating, date, date range, checkbox, toggle, url, email, select, multiselect, workflow, relation, document, attachments, avatar, field and key. Empty means no value, with four cases spelled out: a checkbox or toggle is empty while it is off, because off is what an untouched one holds, so a required one must be on; a rating is empty at 0; a date range needs both ends; and a file field (attachments, avatar) or a field-definition field is filled after the record exists, so the record is created without it, counts as missing until it has one, and then cannot lose its last. Lookup, rollup, formula and view fields are computed, so they ignore the key with a hint. A record that lacked the value before the field became required still saves its other edits. false or null clears it. The schema emits it as the field\'s `required`, with `requiredMissing`, the count of records that still lack the value; the answer to the field change carries the same count, and the ontology outline ends the field in `!`. Automations are held to it. The REST header X-Weave-Required: off waives it for one request; MCP has no waiver.',
  },
  formulaFunctions: FORMULA_FUNCTIONS,
  formulaGroups: FORMULA_GROUPS,
  registries: {
    'System/Workspaces': ['Description'],
    'System/Spaces': ['Name', 'Description'],
    'System/Tables': ['Name', 'Description', 'Field Order', 'Hidden Fields', 'Filter', 'Sort', 'Hide Rollups'],
    'System/Fields': ['Name', 'Definition'],
  },
};
