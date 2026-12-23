import { FIELD_TYPE_VOCABULARY } from './vocabulary.js';
import { WeaveError } from './store.js';

const NUMBER_PATHS = {
  format: { when: '"currency" for money, "percent" for a 0..1 share, "compact" for 1.2M', opens: { currency: ['currency', 'accounting'], '*': ['decimals', 'separator'] } },
  unit: { when: 'a word after the figure: "days"' },
  display: { when: '"bar", "ring" or "heat" graphic', opens: { '*': ['scale', 'color'] } },
};
const DATE_PATHS = {
  grain: { when: 'parts stored, a list: ["year","month"] for a month', opens: { '*': ['format'] } },
  time: { when: 'true adds a time of day', opens: { '*': ['clock', 'zone'] } },
};
export const FIELD_PATHS = {
  number: NUMBER_PATHS,
  formula: { ...NUMBER_PATHS, display: { when: '"bar", "ring" or "heat" graphic; "sparkline" for a list', opens: { sparkline: ['style', 'color'], '*': ['scale', 'color'] } } },
  date: DATE_PATHS,
  daterange: { ...DATE_PATHS, time: { when: 'true adds a time of day', opens: { '*': ['clock', 'zone', 'elapsed'] } } },
  rating: { max: { when: 'icons, 1-100 (default 5)' }, icon: { when: 'lucide:<name> (default star)' }, color: { when: '"ink", "icon" or "accent"' } },
  toggle: { on: { when: 'label when true (default On)' }, off: { when: 'label when false (default Off)' } },
  select: { options: { when: '[{name, hue, icon}], a hue only where it means something' } },
  multiselect: { options: { when: '[{name, hue, icon}], a hue only where it means something' } },
  workflow: { states: { when: '[{name, category, default, icon, hue}]' } },
};
const WHEN = {
  currency: 'ISO code: "USD"',
  accounting: 'true puts negatives in parentheses',
  decimals: 'places shown',
  separator: 'true groups thousands',
  scale: '"column" (default) or the number that is 100%',
  color: '"ink", "icon" or "accent"',
  style: '"line", "column" or "winloss"',
  format: 'iso, us, eu, long, short, month, quarter, ordinal or relative',
  clock: '"24h" or "12h"',
  zone: '"floating" (default), "fixed" (with zoneName) or "instant"',
  elapsed: 'true shows the span',
};

const unset = (v) => v == null || v === '' || v === 'number' || v === 'text' || v === false;

export function nextFor(type, config = {}) {
  const tree = FIELD_PATHS[type];
  if (!tree) return [];
  const out = [];
  for (const [key, node] of Object.entries(tree)) {
    const v = config[key];
    if (unset(v)) { out.push(`${key}: ${node.when}`); continue; }
    const opened = [...(node.opens?.[v] ?? []), ...(node.opens?.['*'] ?? [])];
    for (const child of new Set(opened)) if (unset(config[child])) out.push(`${child}: ${WHEN[child]}`);
  }
  return out;
}

const singular = (s) => String(s ?? '').trim().toLowerCase().replace(/ies$/, 'y').replace(/s$/, '');
const slug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const MONEY = /\b(amount|price|cost|balance|total|budget|spend|spent|income|expense|salary|fee|revenue|payment|paid|owed)\b/i;
const FIGURE = /\b(count|qty|quantity|hours|minutes|days|percent|rate)\b/i;
const STATUS = /\b(status|state|stage|priority|phase)\b/i;
const EVERY = ['width', 'description', 'default'];

export function fieldHints(field, { sent = {}, tables = [] } = {}) {
  const { type, name, config = {} } = field;
  const hints = [];
  const takes = new Set([...(FIELD_TYPE_VOCABULARY.find((v) => v.type === type)?.config ?? []), ...EVERY]);
  const dropped = Object.keys(sent ?? {}).filter((k) => !(k in config) && !takes.has(k));
  if (dropped.length) hints.push(`Ignored ${dropped.join(', ')}: ${type} takes ${[...takes].join(', ')}.`);
  if (type === 'text') {
    const table = tables.find((t) => singular(t) === singular(name));
    if (table) hints.push(`'${name}' names the ${table} table, so it is a relation: weave_update_field {type:"relation", config:{targetDb:"${table}"}} links each value to the ${table} record of that name.`);
    else if (MONEY.test(name) || FIGURE.test(name)) hints.push(`'${name}' holds figures: weave_update_field {type:"number"${MONEY.test(name) ? ', config:{format:"currency", currency:"USD"}' : ''}} so it sums and aligns.`);
  }
  if (type === 'number' && MONEY.test(name) && config.format !== 'currency') {
    hints.push(`'${name}' is money? format:"currency", currency:"USD".`);
  }
  const options = type === 'select' || type === 'multiselect' ? config.options ?? [] : [];
  if (options.length > 1 && options.every((o) => !o.hue || o.hue === 'slate')) {
    hints.push('All options slate: give a hue where it means something (green income, red overdue).');
  }
  const marks = type === 'workflow' ? config.states ?? [] : STATUS.test(name) ? options : [];
  if (marks.length && marks.every((o) => !o.icon)) {
    hints.push(`Give each ${type === 'workflow' ? 'state' : 'option'} an icon: "lucide:<name>".`);
  }
  return hints;
}

export function containerHints(kind, made, { workspace = '' } = {}) {
  const hints = [];
  if (workspace && slug(made.name) === slug(workspace)) {
    hints.push(`'${made.name}' repeats the workspace name: a workspace holds a whole domain (personal-finance) and a request is a space in it. Rename the workspace with weave_workspace update; a build never renames it.`);
  }
  if (!made.icon) hints.push('No icon: icon:"lucide:<name>".');
  return hints;
}

export function guided(weave, kind, result, sent = {}) {
  const add = ({ next = [], hints = [] }) => ({ ...result, ...(next.length ? { next } : {}), ...(hints.length ? { hints } : {}) });
  if (kind === 'field') return add({ next: nextFor(result.type, result.config), hints: fieldHints(result, { sent, tables: weave.userTables().map((t) => t.name) }) });
  return add({ hints: containerHints(kind, result, { workspace: weave.getWorkspace().name }) });
}

export const FILL_TYPES = ['text', 'document'];
export const EXPLAINED_OPTIONS_MAX = 8;
export const TABLE_DESCRIPTION_STANDARD = Object.freeze({
  words: 120,
  parts: Object.freeze([
    Object.freeze({ name: 'Purpose', ask: 'what one record is and why the table exists' }),
    Object.freeze({ name: 'Ontology', ask: 'where the table sits: its space, the tables it links to and what each link means' }),
    Object.freeze({ name: 'Relevance', ask: 'why it matters: who relies on it, what it drives and what goes wrong when it is stale' }),
    Object.freeze({ name: 'States', ask: 'what each workflow state, status option or category means', when: 'choices' }),
  ]),
  choices: true,
  strict: false,
});
const FILL_KEYS = { table: ['words', 'parts', 'choices', 'strict'], field: ['words', 'parts', 'strict'] };
const WORDS_MAX = 5000;
const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const refuse = (message) => new WeaveError(message, 'invalid');
const wholeWords = (n) => Number.isInteger(n) && n >= 0 && n <= WORDS_MAX;

function wordsValue(raw) {
  if (typeof raw === 'number' && wholeWords(raw) && raw > 0) return raw;
  if (Array.isArray(raw) && raw.length === 2 && raw.every(wholeWords) && raw[0] <= raw[1] && raw[1] > 0) return [raw[0], raw[1]];
  throw refuse(`words is a target word count (120) or a [min, max] range ([90, 150]), whole numbers up to ${WORDS_MAX}`);
}

function partsValue(raw, kind) {
  if (!Array.isArray(raw)) throw refuse('parts is a list: ["Goal", {name:"Risks", ask:"what could go wrong"}]');
  const seen = new Set();
  return raw.map((p) => {
    const part = typeof p === 'string' ? { name: p } : p;
    if (!isPlain(part) || typeof part.name !== 'string') throw refuse('A part is a name or {name, ask?, when?}');
    const extra = Object.keys(part).filter((k) => !['name', 'ask', 'when'].includes(k));
    if (extra.length) throw refuse(`A part takes name, ask and when, not ${extra.join(', ')}`);
    const name = part.name.trim();
    if (!name || name.length > 40 || /[:\n#*_]/.test(name)) throw refuse(`A part name is a short label with no colon, newline or markup; got ${JSON.stringify(part.name)}`);
    if (seen.has(name.toLowerCase())) throw refuse(`Part '${name}' is listed twice`);
    seen.add(name.toLowerCase());
    const out = { name };
    if (part.ask != null) {
      if (typeof part.ask !== 'string' || part.ask.length > 200) throw refuse(`The ask of part '${name}' is plain text of 200 characters at most`);
      if (part.ask.trim()) out.ask = part.ask.trim();
    }
    if (part.when != null) {
      if (kind !== 'table' || part.when !== 'choices') throw refuse(`when is "choices", and only on a table description rule (part '${name}')`);
      out.when = 'choices';
    }
    return out;
  });
}

export function fillRuleValue(raw, kind) {
  if (raw == null) return null;
  if (raw === false) return kind === 'table' ? false : null;
  const keys = FILL_KEYS[kind];
  if (!isPlain(raw)) throw refuse(`A fill rule is {${keys.join(', ')}}${kind === 'table' ? ', false to turn it off, or null to use the standard' : ', or null to clear it'}`);
  const extra = Object.keys(raw).filter((k) => !keys.includes(k));
  if (extra.length) throw refuse(`A ${kind === 'table' ? 'table description' : 'field'} fill rule takes ${keys.join(', ')}, not ${extra.join(', ')}`);
  const out = {};
  if (raw.words != null) out.words = wordsValue(raw.words);
  if (raw.parts != null) out.parts = partsValue(raw.parts, kind);
  for (const k of ['choices', 'strict']) {
    if (raw[k] == null || !keys.includes(k)) continue;
    if (typeof raw[k] !== 'boolean') throw refuse(`${k} is true or false`);
    out[k] = raw[k];
  }
  if (kind === 'field' && !out.words && !out.parts?.length) throw refuse('A field fill rule needs words, parts or both');
  return out;
}

export function resolveFill(own) {
  if (own === false) return null;
  return isPlain(own) ? { ...TABLE_DESCRIPTION_STANDARD, ...own } : TABLE_DESCRIPTION_STANDARD;
}

function wordBand(words) {
  if (Array.isArray(words)) return words;
  if (typeof words === 'number') return [Math.ceil(words * 0.75), Math.floor(words * 1.25)];
  return null;
}

export function countWords(text) {
  const plain = String(text ?? '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/`{3}[\s\S]*?`{3}/g, ' ');
  return (plain.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function hasPart(text, name) {
  const label = escapeRe(name);
  const re = new RegExp(`^[ \\t]*(?:#{1,6}[ \\t]+|[-*+][ \\t]+)?(?:\\*\\*|__)?${label}(?:\\*\\*|__)?[ \\t]*(?::|$)`, 'imu');
  return re.test(String(text ?? ''));
}

export function mentions(text, name) {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(String(name).trim())}(?![\\p{L}\\p{N}])`, 'iu');
  return re.test(String(text ?? ''));
}

export function fillProblems(rule, text, { choices = [] } = {}) {
  if (!rule) return [];
  const problems = [];
  const band = wordBand(rule.words);
  if (band) {
    const n = countWords(text);
    if (n < band[0] || n > band[1]) {
      const asks = typeof rule.words === 'number' ? `about ${rule.words} words (${band[0]}-${band[1]})` : `${band[0]}-${band[1]} words`;
      problems.push({ kind: 'words', text: `${n ? `${n} word${n === 1 ? '' : 's'}` : 'empty'}, not ${asks}` });
    }
  }
  for (const part of rule.parts ?? []) {
    if (part.when === 'choices' && !choices.length) continue;
    if (!hasPart(text, part.name)) problems.push({ kind: 'part', part: part.name, text: `no ${part.name} part` });
  }
  if (rule.choices) {
    for (const c of choices) {
      const left = c.names.filter((n) => !mentions(text, n));
      if (left.length) problems.push({ kind: 'choices', field: c.field, text: `${c.field} ${c.kind} not explained: ${left.join(', ')}` });
    }
  }
  return problems;
}

export function describeFill(rule) {
  if (!rule) return 'Off.';
  const bits = [];
  const band = wordBand(rule.words);
  if (band) bits.push(typeof rule.words === 'number' ? `About ${rule.words} words (${band[0]}-${band[1]})` : `${band[0]}-${band[1]} words`);
  if (rule.parts?.length) {
    const why = (p) => [p.ask, p.when === 'choices' ? 'only where the table has states or options' : null].filter(Boolean).join(', ');
    bits.push(`Parts, each a line opening with its label: ${rule.parts.map((p) => (why(p) ? `${p.name} (${why(p)})` : p.name)).join('; ')}`);
  }
  if (rule.choices) bits.push(`Names every workflow state and every option of a select with ${EXPLAINED_OPTIONS_MAX} options or fewer`);
  bits.push(rule.strict ? 'Strict: an agent write that misses it is refused' : 'Hints: a write that misses it lands and answers with hints');
  return `${bits.join('. ')}.`;
}

export function fillMessage(subject, problems) {
  const parts = problems.filter((p) => p.kind === 'part').map((p) => p.part);
  const named = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} or ${parts.at(-1)}` : parts[0];
  const bits = [
    ...problems.filter((p) => p.kind === 'words').map((p) => p.text),
    ...(parts.length ? [`no ${named} part`] : []),
    ...problems.filter((p) => p.kind === 'choices').map((p) => p.text),
  ];
  const how = parts.length ? ` Start each part on its own line with its label: "${parts[0]}: ...".` : '';
  return `${subject} misses its fill rule: ${bits.join('; ')}.${how}`;
}
