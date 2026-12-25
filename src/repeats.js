import '../public/repeat-core.js';
import '../public/date-grain.js';
import { WeaveError } from './store.js';
import { sharedGlobal } from './public-globals.js';

const R = sharedGlobal('weaveRepeatCore');
const DG = sharedGlobal('weaveDateGrain');
const refuse = (message, code = 'invalid') => { throw new WeaveError(message, code); };

export function pilesValue(value) {
  if (value == null) return null;
  if (!R.PILES.includes(value)) refuse(`piles is newest, oldest or off: how the open dates of one repeat fold. Got ${JSON.stringify(value)}`);
  return value;
}

export const REPEATS_DESCRIPTION = 'Every repeating record, as a row: the record it was set on, its rule in words, the next date, the last date made and its health. Set, change and stop one through the repeat API or the Repeat line of a record.';
const REPEAT_ANCHORS = ['date', 'done'];
const REPEAT_MISSED = ['stack', 'latest'];
export const REPEAT_COLUMNS = [
  ['Table', 'text'],
  ['On', 'toggle', { on: 'On', off: 'Off' }],
  ['Rule', 'text'],
  ['Next', 'date'],
  ['Through', 'date'],
  ['Missed', 'select', { options: [{ name: 'Stack', hue: 'slate' }, { name: 'Latest only', hue: 'slate' }] }],
  ['Health', 'select', { options: [{ name: 'Healthy', hue: 'green' }, { name: 'Failed', hue: 'red' }] }],
  ['Health Reason', 'text'],
];
const DEFAULT_REPEAT_TIME = '07:00';
const MAX_LEAD = 365;
const MAX_BACK = 366;

const CLOSED = ['done', 'canceled'];
export const openState = (stateField, stateId) => !CLOSED.includes(stateField?.config.states.find((s) => s.id === stateId)?.category);
export const canceledState = (stateField) => stateField?.config.states.find((s) => s.category === 'canceled') ?? null;

export const isStatus = (f) => f?.type === 'workflow' && Array.isArray(f.config.states);
export const fullDate = (f) => f?.type === 'date' && f.config.grain == null;

export function repeatSettings(db, patch, { was = null, zone = 'UTC' } = {}) {
  if (patch === null || patch === false) return null;
  if (patch !== true && (typeof patch !== 'object' || Array.isArray(patch))) refuse('repeats takes {date, state, at, zone}, or false to turn it off');
  if (db.system) refuse(`Table '${db.name}' is part of the system registry and cannot repeat its records`);
  const given = patch === true ? {} : patch;
  for (const k of Object.keys(given)) if (!['date', 'state', 'at', 'zone'].includes(k)) refuse(`Unknown repeats setting '${k}' (date, state, at, zone)`);
  const fields = db.fieldOrder.map((id) => db.fields[id]).filter(Boolean);
  const pick = (key, fits, what) => {
    const held = was && db.fields[was[key]];
    if (given[key] == null) {
      const f = held && fits(held) ? held : fields.find((x) => fits(x) && key === 'date' && /\bdue\b/i.test(x.name)) ?? fields.find(fits);
      if (!f) refuse(`Repeating records need ${what} on ${db.name}; add one first`);
      return f.id;
    }
    const f = db.fields[given[key]] ?? fields.find((x) => x.name.toLowerCase() === String(given[key]).trim().toLowerCase());
    if (!f) refuse(`${db.name} has no field '${given[key]}'`, 'not-found');
    if (!fits(f)) refuse(`'${f.name}' cannot be the ${key} field of repeats: it takes ${what}`);
    return f.id;
  };
  const date = pick('date', fullDate, 'a date field that holds a full day');
  const state = pick('state', (f) => isStatus(f) && f.config.states.some((s) => s.category === 'done'), 'a workflow field with a done state');
  const at = given.at ?? was?.at ?? DEFAULT_REPEAT_TIME;
  if (typeof at !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) refuse(`repeats.at is a 24-hour time such as 07:00, not ${JSON.stringify(at)}`);
  const place = given.zone ?? was?.zone ?? zone;
  if (typeof place !== 'string' || !DG.isZone(place)) refuse(`'${place}' is not a time zone such as America/New_York`);
  return { date, state, at, zone: place };
}

const KEYS = ['rule', 'start', 'lead', 'anchor', 'missed'];

function dayInput(value, what) {
  if (!R.isDay(value)) refuse(`${what} is a calendar date such as 2026-12-24, not ${JSON.stringify(value)}`);
  return value;
}

export function repeatInput(input, { was = null, extra = [] } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) refuse('A repeat needs an object');
  for (const k of Object.keys(input)) if (!KEYS.includes(k) && !extra.includes(k)) refuse(`Unknown repeat setting '${k}' (${[...KEYS, ...extra].join(', ')})`);
  const out = {
    rule: input.rule ?? was?.rule,
    start: input.start == null ? was?.start ?? null : dayInput(input.start, 'start'),
    lead: input.lead ?? was?.lead ?? 0,
    anchor: input.anchor ?? was?.anchor ?? 'date',
    missed: input.missed ?? was?.missed ?? 'stack',
  };
  if (!Number.isInteger(out.lead) || out.lead < 0 || out.lead > MAX_LEAD) refuse(`lead is a whole number of days from 0 to ${MAX_LEAD}, not ${JSON.stringify(out.lead)}`);
  if (!REPEAT_ANCHORS.includes(out.anchor)) refuse(`anchor is ${REPEAT_ANCHORS.join(' or ')}, not ${JSON.stringify(out.anchor)}`);
  if (!REPEAT_MISSED.includes(out.missed)) refuse(`missed is ${REPEAT_MISSED.join(' or ')}, not ${JSON.stringify(out.missed)}`);
  try {
    const rule = R.parse(out.rule);
    if (out.anchor === 'done') R.checkDone(rule);
    out.rule = R.text(rule);
  } catch (err) { refuse(err.message); }
  return out;
}

export const dayBefore = (day) => R.addDays(day, -1);
export const laterDay = (a, b) => (a == null || (b != null && b > a) ? b : a);
export const maxBack = (today) => R.addDays(today, -MAX_BACK);

export function checkComes(pattern, today, heldStart = null) {
  if (pattern.start !== heldStart && pattern.start < maxBack(today)) refuse(`start is more than ${MAX_BACK} days ago, so it would make a task for every date since; pick a later one`);
  if (pattern.anchor !== 'date' || R.upcoming(pattern.rule, { start: pattern.start, after: pattern.through }).length) return;
  refuse(pattern.through == null ? `${pattern.rule} never comes round from ${pattern.start}` : `${pattern.rule} has no date left after ${pattern.through}: stop the repeat instead`);
}

const wallIn = (now, zone) => DG.fromInstant(now.toISOString(), zone) ?? now.toISOString().slice(0, 16);
export const todayIn = (now, zone) => wallIn(now, zone).slice(0, 10);

function dueThrough(now, { at, zone }, lead = 0) {
  const wall = wallIn(now, zone);
  return R.addDays(wall.slice(0, 10), (wall.slice(11, 16) >= at ? 0 : -1) + lead);
}

export function dayOfValue(field, value, zone) {
  if (value == null || value === '') return null;
  const day = field.config.zone === 'instant' ? (DG.fromInstant(String(value), zone) ?? '').slice(0, 10) : String(value).slice(0, 10);
  return R.isDay(day) ? day : null;
}

export function valueOfDay(field, day, { at, zone }) {
  if (field.config.zone === 'instant') return DG.toInstant(`${day}T${at}`, zone);
  return field.config.time ? `${day}T${at}` : day;
}

export const lastClosed = (rows) => rows.reduce((day, r) => laterDay(day, r.closed), null);

export function dueDays(pattern, { now, settings, rows, limit = Infinity }) {
  const until = dueThrough(now, settings, pattern.lead);
  if (pattern.anchor === 'done') {
    if (rows.some((r) => r.open)) return [];
    const last = lastClosed(rows) ?? pattern.through;
    let next = last == null ? pattern.start : R.afterDone(pattern.rule, last);
    if (next == null) return [];
    next = laterDay(next, pattern.start);
    if (pattern.through != null && last === pattern.closed) next = laterDay(next, R.addDays(pattern.through, 1));
    const gone = new Set(rows.filter((r) => r.gone).map((r) => r.on));
    while (gone.has(next)) next = R.addDays(next, 1);
    return next <= until ? [next] : [];
  }
  const latest = pattern.missed === 'latest';
  const days = R.dates(pattern.rule, { start: pattern.start, after: pattern.through, until, limit: latest ? Infinity : limit });
  if (!latest) return days;
  const today = dueThrough(now, settings);
  return [...days.filter((day) => day <= today).slice(-1), ...days.filter((day) => day > today)].slice(0, limit);
}

export function missedBefore(pattern, { now, settings }) {
  if (pattern.missed !== 'latest' || pattern.anchor !== 'date') return null;
  return R.dates(pattern.rule, { start: pattern.start, after: pattern.dropped ?? null, until: dueThrough(now, settings) }).at(-1) ?? null;
}

export function comingDays(pattern, count) {
  if (!pattern.on || pattern.anchor === 'done') return [];
  return R.upcoming(pattern.rule, { start: pattern.start, after: pattern.through, count });
}

export const ruleWords = (pattern) => R.words(pattern.rule, pattern.start, { anchor: pattern.anchor });
