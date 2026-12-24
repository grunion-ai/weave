import { createHash } from 'node:crypto';
import '../public/starter-core.js';
import { sharedGlobal } from './public-globals.js';
import { WeaveError } from './store.js';
import { nonNegativeInteger, errorBody } from './errors.js';
import { Weave, ONTOLOGY, inviteUrl, SYSTEM_SORT_KEYS } from './engine.js';
import { guided, fillMessage } from './field-hints.js';
import { leaveWorkspace } from './forms.js';
import { vocabularyView, FIELD_TYPE_VOCABULARY } from './vocabulary.js';

const Starters = sharedGlobal('WeaveStarters');


const truthy = (v) => v === true || ['1', 'true'].includes(String(v ?? ''));
const list = (v) => (v == null ? undefined : Array.isArray(v) ? v : String(v).split(',').map((s) => s.trim()).filter(Boolean));
const nullable = (v, as = (x) => x) => (v === 'null' ? null : as(v));

export const QUERY_PAGE = 200;
export const QUERY_CAP = 2000;
const MAX_ROWS = 500;
const rowCap = () => Math.max(1, Number(process.env.WEAVE_MAX_ROWS) || MAX_ROWS);
const boundedLimit = (value, fallback = null) => {
  if (value == null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new WeaveError(`limit must be a number, not '${value}'`, 'invalid');
  return Math.min(n, rowCap());
};
export const pagedLimit = (value, fallback = null, { lean = false } = {}) => {
  const n = boundedLimit(value, fallback);
  return n != null && n < 0 && !lean ? rowCap() : n;
};
const cliNumber = (name, raw, fallback = null) => {
  if (raw == null || raw === true || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new WeaveError(`--${name} must be a number, not '${raw}'`, 'invalid');
  return value;
};

const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const FLAT_CONFIG = new Set([...FIELD_TYPE_VOCABULARY.flatMap((v) => v.config ?? []), 'width', 'to', 'createMissing']);
function flatConfig(a) {
  const flat = Object.keys(a).filter((k) => FLAT_CONFIG.has(k));
  if (!flat.length || (a.config != null && (typeof a.config !== 'object' || Array.isArray(a.config)))) return a;
  const rest = Object.fromEntries(Object.entries(a).filter(([k]) => !FLAT_CONFIG.has(k)));
  return { ...rest, config: { ...Object.fromEntries(flat.map((k) => [k, a[k]])), ...a.config } };
}
function relationTo({ to, ...a }) {
  if (a.type === 'relation') delete a.type;
  if (to === undefined) return a;
  return a.targetDb != null || a.targetDbs != null ? { ...a, to } : { ...a, [Array.isArray(to) ? 'targetDbs' : 'targetDb']: to };
}
const SPEC_KEYS = ['workspace', 'description', 'spaces'];
function bareSpec(a) {
  if (a.spec !== undefined || !SPEC_KEYS.some((k) => k in a)) return a;
  const rest = Object.fromEntries(Object.entries(a).filter(([k]) => !SPEC_KEYS.includes(k)));
  return { ...rest, spec: Object.fromEntries(SPEC_KEYS.filter((k) => k in a).map((k) => [k, a[k]])) };
}
const sortPart = (s) => {
  if (typeof s !== 'string') return s;
  const t = s.trim();
  const m = t.match(/^(.+)\s+(asc|desc)$/i);
  if (m) return { field: m[1].trim(), dir: m[2].toLowerCase() };
  return /^[-+]\S/.test(t) ? { field: t.slice(1).trim(), dir: t[0] === '-' ? 'desc' : 'asc' } : t;
};
const sorted = (o) => ({ ...o, sort: (o.sort == null ? [] : typeof o.sort === 'string' ? o.sort.split(',').filter((s) => s.trim()) : [o.sort].flat()).map(sortPart) });

export const ROLES = ['observer', 'editor', 'architect'];
const READ = Object.freeze({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
const ADD = Object.freeze({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
const EDIT = Object.freeze({ ...ADD, idempotentHint: true });
const REMOVE = Object.freeze({ ...EDIT, destructiveHint: true });
const DESTROY = Object.freeze({ ...ADD, destructiveHint: true });
const outward = (hints) => Object.freeze({ ...hints, openWorldHint: true });

function spaceUpdate(w, a) {
  if (a.member != null) w.setSpaceMember(a.space, a.member, { role: a.role ?? null });
  if (a.removeMember != null) w.removeSpaceMember(a.space, a.removeMember);
  const { space, member, removeMember, role, ...rest } = a;
  const patch = defined(rest);
  const sp = Object.keys(patch).length ? w.updateSpace(space, patch) : w.getSpace(space);
  return { ...sp, members: w.spaceMembers(sp.id) };
}

function fillGate(ctx, misses) {
  const failed = misses.filter((m) => m.problems.length);
  const refused = failed.filter((m) => m.rule?.strict && ctx?.door === 'mcp');
  if (refused.length) throw new WeaveError(refused.map((m) => fillMessage(m.subject, m.problems)).join(' '), 'invalid');
  return failed.map((m) => fillMessage(m.subject, m.problems));
}
const hinted = (result, hints) => (hints.length ? { ...result, hints: [...(result.hints ?? []), ...hints] } : result);
const tableMiss = (name, { rule, problems, empty }) => ({ subject: `Table ${name} description`, rule, problems: empty && !rule?.strict ? [] : problems });
function recordMisses(w, db, values, opts) {
  const table = w.getTable(db);
  return w.fillCheck(table.id, values, opts).map((u) => ({ subject: `${w.qualifiedName(table)}.${u.field}`, rule: u.rule, problems: u.problems }));
}
function docMisses(w, entity, ref, markdown) {
  const f = markdown == null ? null : docFieldOf(w, entity, ref);
  return f?.config?.fill ? recordMisses(w, w.getEntity(entity).dbId, {}, { docs: { [f.id]: markdown } }) : [];
}

function fieldUpdate(w, a) {
  const seq = w.state.meta.activitySeq ?? 0;
  const { db, field: ref, ...rest } = a;
  const patch = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
  const field = w.updateField(db, ref, patch);
  const entry = w.fieldChangeSince(db, field.id, seq);
  return {
    ...guided(w, 'field', field, patch.type == null ? patch.config : {}),
    activity: entry?.id ?? null,
    lossy: !!(entry?.detail.lossy || entry?.detail.orphaned),
    ...(patch.config?.required === true && field.config.required ? { requiredMissing: w.requiredMissing(db, field.id) } : {}),
    ...(entry?.detail.orphaned ? { orphaned: entry.detail.orphaned } : {}),
    ...(entry?.detail.formulas ? { formulas: entry.detail.formulas } : {}),
    ...(entry?.detail.rewritten ? { rewritten: entry.detail.rewritten } : {}),
  };
}

const onFlag = (v) => ['on', 'true', 'yes', '1', true].includes(v);
function viewPatch(flags, json) {
  const patch = {};
  for (const k of ['fields', 'show', 'hide']) if (flags[k] != null && flags[k] !== true) patch[k] = list(flags[k]);
  if (flags.move != null) patch.move = { field: flags.move, ...(flags.before != null ? { before: flags.before } : { after: flags.after }) };
  for (const k of ['filters', 'sort', 'widths']) if (flags[k] != null) patch[k] = json(k);
  if (flags.frozen != null) patch.frozen = Number(flags.frozen);
  for (const k of ['density', 'layout', 'subtotals', 'groups', 'picture', 'search']) if (flags[k] != null) patch[k] = flags[k] === true ? '' : String(flags[k]);
  if (flags.group != null) patch.group = String(flags.group).trim().startsWith('[') ? json('group') : String(flags.group);
  if (flags['completed-by'] != null) patch.completedBy = flags['completed-by'] === 'none' ? null : flags['completed-by'];
  if (flags.collapsed != null) patch.collapsed = json('collapsed');
  if (flags.order != null) patch.order = list(flags.order);
  if (flags['phone-row'] != null) patch.phoneRow = flags['phone-row'] === 'none' ? null : json('phone-row');
  if (flags.deleted != null) patch.deleted = onFlag(flags.deleted);
  if (flags.rollups != null) patch.rollups = flags.rollups === 'table' ? null : onFlag(flags.rollups);
  if (flags.name != null) patch.name = flags.name;
  if (flags.from != null) patch.from = flags.from;
  if (flags.position != null) patch.position = Number(flags.position);
  if (flags.default) patch.default = true;
  if (flags.delete) patch.delete = true;
  return patch;
}
const UPLOAD = Symbol('upload');
export const previewInput = (p) => (p && typeof p === 'object' && (p.contentBase64 ?? p.bytes) != null ? { bytes: p.contentBase64 ?? p.bytes } : null);
const RUNS_TOOL = {
  name: 'weave_runs',
  description: [
    'Track external task runs. action start creates a queued run with an optional recipient, deadline and idempotency key; update records running or a terminal outcome (succeeded, failed, timed-out), summary, error and session URL; list reads persisted runs.',
    'Terminal outcomes queue one HTML confirmation when a recipient is configured. A successful launch is not completion.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: { action: { type: 'string', enum: ['start', 'update', 'list'] }, run: { type: 'string' }, name: { type: 'string' }, recipient: { type: 'string' }, timeoutMinutes: { type: 'number' }, workflow: { type: 'string' }, record: { type: 'string' }, key: { type: 'string' }, patch: { type: 'object' }, status: { type: 'string' }, limit: { type: 'number' } },
    required: ['action'],
  },
};

const FILES_TOOL = {
  name: 'weave_files',
  description: 'Files already attached to an entity: action read (returns base64 content) | delete. Attach one with weave_attach_file.',
  inputSchema: {
    type: 'object',
    properties: { action: { type: 'string' }, entity: { type: 'string' }, file: { type: 'string' } },
    required: ['action', 'file'],
  },
};
const mcpUpload = (a) => {
  if (typeof a.contentBase64 !== 'string') throw new Error('Send contentBase64, or prepare:true and size for a raw upload.');
  return { name: a.name, mime: a.mime, bytes: a.contentBase64 };
};
const REGISTRY_TOOL = {
  name: 'weave_registry',
  description: [
    'The meta-model registries (System/Workspaces, Spaces, Tables, Fields) whose records ARE the schema.',
    'The registry lives once, at the weave root — the default workspace — and every record carries a Workspace relation naming the workspace it describes; a member workspace reports and rebuilds its own slice. action report (drift between the registry and the structures it mirrors) | rebuild.',
  ].join(' '),
  inputSchema: { type: 'object', properties: { action: { type: 'string' } } },
};

const zoned = (ctx) => ({ viewerZone: ctx?.viewerZone });
const withSecret = (w, id, ctx) => {
  const once = w.takeOneTime(id);
  return { ...w.readEntity(id, zoned(ctx)), ...(once?.invite ? { invite: { ...once.invite, url: inviteUrl(ctx?.origin ?? '', once.invite.code) } } : once ?? {}) };
};
const withoutAffected = ({ affected, ...row }) => row;
const TRASH_HELD = 'This record is in the trash; the edit is held and shows once weave_restore_entity restores it.';
const heldInTrash = (row) => (row?.deletedAt ? { ...row, hints: [...(row.hints ?? []), TRASH_HELD] } : row);
const affectedAll = (w, ids, touched) => [...new Set([...ids, ...touched].flatMap((id) => w.affectedBy(id, touched)))];
const nameKey = (v) => String(v ?? '').trim().toLowerCase();
function refuseDuplicate(w, dbRef, input, ctx) {
  const db = w.getTable(dbRef);
  const field = db.fields[db.nameFieldId]?.name ?? 'Name';
  const name = nameKey(input.values?.[field] ?? input.values?.Name ?? input[field] ?? input.Name ?? input.name);
  if (!name) throw new WeaveError('dedupe matches rows by name, so the new row needs one', 'invalid');
  const held = w.listEntities(db.id).filter((e) => nameKey(w.entityName(e)) === name && w.canSee(e.id)).sort((x, y) => x.publicId - y.publicId)[0];
  if (!held) return;
  throw Object.assign(new WeaveError(`${w.qualifiedName(db)} already has a row named '${w.entityName(held)}' (#${held.publicId}), so no row was created. Update that row, or leave out dedupe to create a second one.`, 'conflict'),
    { detail: { entity: w.readEntity(held.id, zoned(ctx)) } });
}

const queryOptions = (a) => ({
  where: a.where ?? [], sort: a.sort ?? [], limit: toolLimit(a.limit),
  offset: a.offset, select: a.select ?? null, fields: a.fields ?? null, relations: a.relations ?? 'chip',
  includeDeleted: a.includeDeleted == null ? null : Boolean(a.includeDeleted),
  trashCount: Boolean(a.trashCount), countAll: Boolean(a.countAll), search: a.search ?? '', view: a.view ?? null,
  groupBy: a.groupBy ?? null, shape: a.shape ?? 'lean',
});
const TOOL_SHAPES = ['lean', 'row', 'full'];
function toolLimit(value) {
  if (value == null) return QUERY_PAGE;
  const n = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN;
  if (Number.isInteger(n) && n >= 0 && n <= QUERY_CAP) return n;
  throw new WeaveError(`weave_query reads at most ${QUERY_CAP} rows a call (got limit ${JSON.stringify(value)}); read more as a cursor: pass each answer's nextOffset as offset until the answer has none`, 'invalid');
}
const leanFields = (w, ref) => {
  const db = w.getTable(ref);
  return db.fieldOrder.filter((id) => id !== db.nameFieldId && !['document', 'view'].includes(db.fields[id].type)).map((id) => db.fields[id].name);
};
const leanItem = (system) => ({ id, publicId, name, revision, fields, deletedAt, ...row }) => ({
  id, publicId, name, revision, fields, ...Object.fromEntries(system.map((k) => [k, row[k]])), ...(deletedAt ? { deletedAt } : {}),
});
function toolQuery(w, a, ctx) {
  const options = queryOptions(a);
  if (!TOOL_SHAPES.includes(options.shape)) throw new WeaveError(`shape must be 'lean', 'row' or 'full' (got '${options.shape}')`, 'invalid');
  const lean = options.shape === 'lean' && !options.select;
  const engine = lean ? { ...options, shape: 'full', fields: options.fields ?? leanFields(w, a.db) } : { ...options, shape: options.shape === 'row' ? 'row' : 'full' };
  const page = w.query(a.db, { ...sorted(engine), viewerZone: ctx?.viewerZone, workspace: ctx?.workspace });
  if (!lean) return page;
  const system = (options.fields ?? []).filter((n) => Object.hasOwn(SYSTEM_SORT_KEYS, n) && SYSTEM_SORT_KEYS[n] !== 'publicId').map((n) => SYSTEM_SORT_KEYS[n]);
  const { chips, ...rest } = page;
  return { ...rest, items: rest.items.map(leanItem(system)) };
}
const csvList = (v) => (v ? String(v).split(',').map((s) => s.trim()) : null);
const whereJson = (raw) => {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { throw Object.assign(new Error('where must be JSON'), { whereJson: true }); }
};

const docField = (flags) => (flags.field === true ? null : flags.field ?? null);
const docWriteArgs = (sub) => (a, flags, { entityRef, file }) => {
  const entity = entityRef(a.entity, flags.db);
  const content = flags.file ? file(flags.file) : flags.content;
  const field = docField(flags);
  if (content == null || content === true) throw new WeaveError(`doc ${sub} needs its text: --content <markdown> or --file <path>. Use --content '' to clear the document.`, 'invalid');
  return { entity, markdown: content, field };
};
const docWriteBody = (a, body) => {
  const text = body.doc ?? body.markdown;
  if (text == null) throw new WeaveError('A document write carries its text under `doc` or `markdown`; this body has neither. Send `{"doc": ""}` to clear the document.', 'invalid');
  return { entity: a.entity, markdown: text, field: a.field ?? null, base: typeof body.base === 'string' ? body.base : null };
};
const docWritten = (r) => ({ ok: true, ...(r?.hints ? { hints: r.hints } : {}) });
const EMPTY_DOC_BASE = createHash('sha256').update('').digest('hex');
const AGENT_READS_CAP = 10000;
const agentReads = new WeakMap();
const docFieldOf = (w, entity, ref) => {
  const db = w.state.tables[w.getEntity(entity).dbId];
  const f = ref == null ? w.descriptionField(db) ?? w.documentFields(db)[0] : w.findField(db, ref);
  return f?.type === 'document' ? f : null;
};
const readKey = (w, ctx, entity, f) => `${w.actor}\n${ctx?.caller?.session ?? ''}\n${w.getEntity(entity).id}\n${f.id}`;
function noteAgentRead(w, ctx, entity, fields) {
  if (!agentReads.has(w)) agentReads.set(w, new Map());
  const reads = agentReads.get(w);
  for (const f of fields) {
    const key = readKey(w, ctx, entity, f);
    reads.delete(key);
    reads.set(key, w.docBase(entity, f.id));
    if (reads.size > AGENT_READS_CAP) reads.delete(reads.keys().next().value);
  }
}
const agentRead = (w, ctx, entity, f) => agentReads.get(w)?.get(readKey(w, ctx, entity, f)) ?? null;
const agentBase = (w, ctx, entity, f, text) => (w.getDoc(entity, f.id) === text ? null : agentRead(w, ctx, entity, f) ?? EMPTY_DOC_BASE);
function agentStale(w, entity, f, read) {
  const e = w.getEntity(entity);
  const base = w.docBase(e.id, f.id);
  const why = read ? `${f.name} changed since you read it` : `You have not read ${f.name}`;
  return Object.assign(new WeaveError(`${why}, so nothing was written. Read it again with weave_get_doc or weave_get_entity and redo your edit, or replace what it holds now with weave_set_doc and base "${base}".`, 'stale'),
    { detail: { base, revision: w.entityRevision(e.id), modifiedBy: w.actorName(e.modifiedBy ?? null) } });
}
function checkAgentDocs(w, ctx, entity, values) {
  const db = w.state.tables[w.getEntity(entity).dbId];
  for (const [key, text] of Object.entries(values ?? {})) {
    const f = w.findField(db, key);
    if (f?.type !== 'document') continue;
    const base = agentBase(w, ctx, entity, f, text);
    if (base != null && base !== w.docBase(entity, f.id)) throw agentStale(w, entity, f, agentRead(w, ctx, entity, f) != null);
  }
}
const SET_DOC_TOOL = {
  name: 'weave_set_doc',
  description: [
    'Write an entity document. mode "replace" (default) or "append". field picks a document field; omit for the default.',
    'A field with a fill rule (weave_schema fill) checks the whole text: a replace that misses it answers hints[] or, under a strict rule, is refused; an append only hints.',
    'A replace lands only on the text you last read with weave_get_doc or weave_get_entity, or on an empty document: otherwise nothing is written and the refusal names the current base. append needs no read.',
  ].join(' '),
  inputSchema: { type: 'object', properties: { entity: { type: 'string' }, markdown: { type: 'string' }, mode: { type: 'string', enum: ['replace', 'append'] }, field: { type: 'string' }, base: { type: 'string', description: 'Replace only while the document still has this base, the one a write or a refusal answered' } }, required: ['entity', 'markdown'] },
};
const RECORDS = Symbol('records');
const UNDO_TOOL = {
  name: 'weave_undo',
  description: [
    'Revert your own last entity mutation(s): field/doc/state/relation edits, creates, soft deletes, comments, file attachments. Schema changes and hard deletes are not undoable. Pass list:true to preview the stack without reverting.',
    'Pass expect, the `kind|entityId|ts` key of each step as the preview answered them, to revert only while the stack still reads that way: a write of your own actor that landed since answers conflict with the entry on top now and reverts nothing.',
    'A field someone else wrote after the step is left alone and named in that step\'s kept, with the actor who holds it; a step whose every field is kept answers skipped "changed since" and writes nothing.',
  ].join(' '),
  inputSchema: { type: 'object', properties: { steps: { type: 'number' }, list: { type: 'boolean' }, expect: { type: 'array', items: { type: 'string' }, description: 'The `kind|entityId|ts` key of each step, newest first, as undo.list answered them' } } },
};
const VIEWS_TOOL = {
  name: 'weave_views',
  description: [
    'Saved views: a named list of blocks, each a table plus an optional where and a view kind (table, the one kind weave draws). action: list | get | create | delete | restore | share | unshare.',
    'delete moves the view to the trash (hard: true purges); list with trash: true lists the trash; restore brings a trashed view and its share links back.',
    'Sharing mints a read-only public share grant on the view (weave_shares lists it); the /s/<token> URL renders that view read-only, even when the workspace requires auth. share and unshare take an architect token.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string' }, view: { type: 'string' }, name: { type: 'string' },
      blocks: { type: 'array', description: '[{table, where?, view?}]' }, hard: { type: 'boolean' }, trash: { type: 'boolean' },
    },
    required: ['action'],
  },
};
const SHARES_TOOL = {
  name: 'weave_shares',
  description: [
    'Share beta: architect-managed links. action list (kind?, id?, includeInactive?) | mint (kind entity|entities|table|space|view|workspace, id or ids; mode read|submit|edit|manage; formId for submit; visibility public|private; label; expiry 1h|1d|7d|30d|90d|never or expiresAt ISO;',
    'default 30d) | update (share, label?, expiry? or expiresAt?; keeps URL) | regenerate (share, optional expiry; old token stops immediately) | renew (share, 30 more days) | revoke (share). Submit only creates through its form.',
    'Public links require no login; private requires an existing signed-in member. Named email/domain audiences are unavailable in beta. Tokens never change scope. Every action requires architect access.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string' }, kind: { type: 'string' }, id: { type: 'string' }, mode: { type: 'string' },
      visibility: { type: 'string' }, label: { type: 'string' }, expiresAt: { type: 'string' }, share: { type: 'string' },
      expiry: { type: 'string' }, formId: { type: 'string' }, ids: { type: 'array', items: { type: 'string' } }, includeInactive: { type: 'boolean' },
    },
    required: ['action'],
  },
};
const sharePatch = (a) => Object.fromEntries(['label', 'expiry', 'expiresAt'].filter((key) => Object.hasOwn(a, key)).map((key) => [key, a[key]]));
const sharePatchFlags = (a, flags) => {
  const patch = {};
  if (typeof flags.label === 'string') patch.label = flags.label;
  if (typeof flags.expiry === 'string') patch.expiry = flags.expiry;
  if (typeof flags.expires === 'string') patch.expiresAt = flags.expires;
  return { share: a.share, patch };
};
const linked = (r, a, ctx) => ctx.shareLink(r);
const commentAuthor = (w, a, ctx) => (ctx?.caller?.role && !['architect', 'editor'].includes(ctx.caller.role) ? w.actor : a.author ?? 'agent');

const linkArgs = (a, flags, { entityRef }) => ({ entity: entityRef(a.entity, flags.db), field: a.field, targets: a.targets });
const linkBody = (a) => ({ entity: a.entity, field: a.field, targets: a.targets ?? a.items });

const AUTOMATIONS_TOOL = {
  name: 'weave_automations',
  description: [
    'Workflows already on a table, read from their System/Workflows records: action list | describe (rules in prose, long text cut) | get (one whole workflow: its table, trigger and actions by name with every text uncut, its Script, state, problem and base)',
    '| update (patch: any of name, enabled = the record\'s On, table, trigger, actions, email, each shaped as get answers it and replacing that part alone, or script for the whole rule; a rule that does not compile is refused with the reason and nothing is saved,',
    'draft: true keeps an unfinished one while the workflow is Off, base from get refuses a write over a newer edit) | delete (to the trash)',
    '| try (a dry run of a saved workflow, or of spec {table, trigger, actions, email} before it is saved: the problem if unfinished, when a schedule runs next, the records it matches, what each step would write, the email it would send; it writes, sends and logs nothing)',
    '| run (runs a saved workflow now, On or Off, as a real run with undo: a schedule on the records it matches, a record trigger on the record you name; answers the run)',
    '| runs (the newest 50 runs: when, by schedule, record, manual, delivery or listener, outcome succeeded, failed or waiting, the records and the step that failed) | replay (delivery: a System/Failed Deliveries record;',
    'sends its stored request again and runs the steps after it) | secret (a webhook-inbound hook secret, shown once: CLI or app only). Create one with weave_create_automation.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: { action: { type: 'string' }, db: { type: 'string' }, automation: { type: 'string', description: 'The workflow: its id, its number as #3, or its Name.' }, patch: { type: 'object' }, delivery: { type: 'string', description: 'For replay: the id, public id or Name of a System/Failed Deliveries record.' },
      spec: { type: 'object', description: 'For try: a rule that is not saved, as {table, trigger, actions, email}.' }, record: { type: 'string', description: 'For try and run: the record a rule that a record fires runs on, as its id, Table#3 or its Name.' }, limit: { type: 'number', description: 'For runs: how many, 50 at most.' },
    },
    required: ['action'],
  },
};

const SHARED_TOOL = {
  name: 'weave_shared_fields',
  description: [
    'One select or multiselect field used by several tables. Nothing joins by itself. The name, description and options are shared; each table keeps its own values, default, required, width and optional label.',
    'action: list | share (db, field: makes it a shared field; to: joins one, by its name or id, or as Space/Table.Field for a field nobody shares yet.',
    'Options the shared list lacks need add: true or [names], or map: {"theirs": "shared option"}) |',
    'update (shared, any of name, description, options (a full replacement); an option in use needs replace: {"old": "new"}) | label (db, field, name: the name in this table alone; no name drops it) |',
    'unshare (db, field: this table keeps its values and a private copy) | delete (shared: every column goes to the trash; one weave_restore_field brings them all back).',
    'share and update take dryRun: true, which answers with the plan and the records each option touches. A change needs design rights in every space that uses the field, and one weave_rollback_field undoes it in every table.',
    'weave_update_field on a shared field changes its name, description and options in every table too. A new column joins with weave_add_field config: {shared}.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string' }, db: { type: 'string', description: 'share, label and unshare: the table' }, field: { type: 'string', description: 'share, label and unshare: the column' },
      to: { type: 'string' }, map: { type: 'object' }, add: { description: 'true for every missing option, or a list of names' },
      shared: { type: 'string', description: 'update and delete: the shared field, by name or id' }, name: { type: 'string' }, description: { type: 'string' },
      options: { type: 'array', items: {} }, replace: { type: 'object' }, dryRun: { type: 'boolean' },
    },
    required: ['action'],
  },
};
const needed = (a, action, ...keys) => {
  const missing = keys.filter((k) => a[k] == null || a[k] === '');
  if (missing.length) throw new WeaveError(`Shared field ${action} needs ${missing.join(' and ')}`, 'invalid');
};
const addFlag = (v) => (v == null || v === true ? v ?? false : ['true', '1'].includes(String(v)) ? true : list(v));

const KEYS_TOOL = {
  name: 'weave_keys',
  description: [
    'The keystore behind `key` (credential) fields: the field holds the NAME of a secret; the secret lives in weave\'s key store, an encrypted chmod-600 file or the macOS keychain, never in the workspace.',
    'action: list (names, owners, sharing) | set (name, value) | share (name, account) | unshare (name, account) | delete. No MCP tool returns a secret value — revealing one is a human act on the CLI or the HTTP surface, gated by that credential\'s own access list and written to the audit log.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string' }, name: { type: 'string' }, value: { type: 'string' }, to: { type: 'string' },
      account: { type: 'string', description: 'For share/unshare: the account the credential opens to.' },
    },
    required: ['action'],
  },
};

const WORKSPACE_TOOL = {
  name: 'weave_workspace',
  description: 'The workspace record. update: name (any text, kept as the title; its slug, a-z 0-9 and -, is the /w/<slug>/ address and the <slug>.<base domain> host), description, linkPreview. logo: contentBase64 + name, type read from the bytes. move: name, position (0 first).',
  inputSchema: {
    type: 'object',
    properties: { action: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, linkPreview: { type: 'boolean' }, contentBase64: { type: 'string' }, position: { type: 'number' } },
  },
};
const flagPatch = (flags, names) => Object.fromEntries(names.filter((n) => flags[n] != null && flags[n] !== true).map((n) => [n, flags[n]]));
const logoFlagCommand = (flags) => (flags.clear ? 'workspace.logo.clear' : flags.out ? 'workspace.logo.read' : null);

const ACCOUNTS_TOOL = {
  name: 'weave_accounts',
  description: [
    'Agent and human accounts. action: list | create (name, role: observer|editor|architect, default editor;',
    'space scopes the token to one space, and a token never reaches past the account that made it — observer reads and comments, editor writes records, architect also changes structure and accounts; the old names reader|writer|admin are deprecated aliases;',
    'the token is returned once) | set (account, role — changes role without rotating tokens or sessions;',
    'cannot demote the last architect) | delete | require-auth (on: true|false, which turns token auth on for the whole workspace) | sessions (account — the browser sessions it holds) | revoke-session (account, session id or all: true) | link-identity (account,',
    'issuer — mints a one-time invite link, good for 7 days; the person who opens it and signs in at the OpenID Connect provider is linked by subject, and weave stores no email. Signing in at the provider provisions nobody, so an account opens to a provider identity only through this.',
    'issuer defaults to WEAVE_OIDC_ISSUER; the url is rooted at WEAVE_ORIGIN) | unlink-identity (account, subject, issuer — the subject account list shows) | invite (email, role default editor, issuer — invites a new person: answers a one-time sign-in link, good for 7 days,',
    'that makes the account at that role when they sign in; weave sends no email, so hand the link over) | invites (the pending ones: email, role, invitedBy, createdAt) | revoke-invite (invite: the id invites shows).',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: { action: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' }, space: { type: 'string', description: 'create only: scope the token to this one space' }, account: { type: 'string' }, on: { type: 'boolean' }, session: { type: 'string' }, all: { type: 'boolean' }, subject: { type: 'string' }, issuer: { type: 'string' }, email: { type: 'string' }, invite: { type: 'string' } },
    required: ['action'],
  },
};
const trimmed = (v) => v?.trim().replace(/\/+$/, '') || null;
const identityArgs = (verb) => (a, flags) => {
  if (!a.account) throw new WeaveError(`account ${verb} needs an account name`, 'invalid');
  if (flags.email !== undefined) throw new WeaveError('weave no longer links by email (Feature #252): run account link <name> and send the invite link it prints', 'invalid');
  const issuer = flags.issuer ?? trimmed(process.env.WEAVE_OIDC_ISSUER);
  if (verb === 'unlink') {
    if (!flags.subject || flags.subject === true) throw new WeaveError('account unlink needs --subject <provider subject> (account list shows it)', 'invalid');
    return { account: a.account, issuer: issuer ?? null, subject: String(flags.subject) };
  }
  if (!issuer) throw new WeaveError('account link needs --issuer <url>, or WEAVE_OIDC_ISSUER set', 'invalid');
  return { account: a.account, issuer };
};
const remirrored = (data, ctx) => ctx.remirror().then(() => data);

export const COMMANDS = [
  {
    name: 'schema.ontology',
    engine: ['ontology', 'spaceVersions'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_ontology',
      description: [
        'The schema, short; read it before weave_schema (the full JSON). Default outline: one line per table by space, [a|b] options or states, name -> Target (inverse) with * for many, name = lookup, rollup or formula, then the etag. concept: one table in full, field descriptions included.',
        'since: an etag; answers only the spaces changed since.',
      ].join(' '),
      inputSchema: { type: 'object', properties: { depth: { type: 'string', enum: ['outline', 'glossary'] }, concept: { type: 'string', description: 'Table or Space/Table' }, since: { type: 'string' } } },
    },
    cli: { command: 'ontology', flags: ['depth', 'concept', 'since'] },
    http: { method: 'GET', path: '/api/ontology', query: ['depth', 'concept', 'since'] },
    run: (w, a) => (a.depth === 'glossary' ? ONTOLOGY : w.ontology({ depth: a.depth || 'outline', concept: a.concept || null, since: a.since || null })),
  },
  {
    name: 'field.add',
    engine: ['addField', 'materializeField'],
    writes: 'schema', minRole: 'architect', annotations: ADD,
    tool: {
      name: 'weave_add_field',
      description: [
        'Add a field. Every type, its config keys and what it looks like in the grid: weave_vocabulary. Types: text, number, rating, date, daterange, checkbox, toggle, url, email, select, multiselect, workflow, document, attachments, field, key, lookup, rollup,',
        'formula (relation fields use weave_add_relation). config: {options:[...]} for selects; {max, icon} for rating (max 1-100, default 5; the value is a whole number 0..max); {on, off} for toggle (the value stays true/false);',
        '{states:[{name,category,default}]} for workflow (categories: not-started, in-progress, done, canceled); {relationField, targetField} for lookup;',
        '{relationField, targetField, aggregate} for rollup (count, sum, avg, min, max, join, median, stdev, distinct, filled, empty, range) — or, on the System/Spaces registry record only, {via: <table>, targetField, aggregate, where?} for a rollup over a WHOLE table,',
        'the figure under a grid column (where takes weave_query clauses); {expression} for formula. Any of text, number, rating, date, daterange, checkbox, toggle, url, email, select,',
        'multiselect may also carry {default}: the value a new entity starts with when the create does not name the field (a workflow uses its default state instead).',
        'Any field may carry {width} in px (60 minimum) to set its column, and {description}: plain text saying what the value represents and how it is written — read it back from weave_schema before filling a record.',
        'Replies list open settings in next[] (number: format currency, unit, display) and slips in hints[].',
      ].join(' '),
      inputSchema: { type: 'object', properties: { db: { type: 'string' }, name: { type: 'string' }, type: { type: 'string' }, config: { type: 'object' } }, required: ['db', 'name', 'type'] },
    },
    cli: {
      command: 'field', sub: 'add', positional: ['db', 'name', 'type'], helpFlags: ['config', 'description'],
      args: (a, flags, { json }) => {
        const config = json('config') ?? {};
        if (flags.description != null) config.description = String(flags.description);
        return { ...a, config };
      },
    },
    http: { method: 'POST', path: '/api/tables/:db/fields', status: 201 },
    toolArgs: flatConfig,
    run: (w, a) => guided(w, 'field', w.addField(a.db, { name: a.name, type: a.type, config: a.config ?? {} }), a.config),
  },
  {
    name: 'field.update',
    engine: ['updateField'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    tool: {
      name: 'weave_update_field',
      description: [
        'Change a field: rename it, retype it (values are migrated; text to relation takes config:{targetDb, createMissing?} and links records by name), or edit its config.',
        'config keys ride their own lanes — width (px, 60 min, null resets to auto), description (plain text: what the value represents and how it is written; null clears;',
        'on a view field it is the description size instead), default (null clears), required, options/states (a full replacement), on/off (a toggle\'s state labels, one at a time), max/icon (a rating\'s scale and icon, one at a time), expression, and the costume keys for number, date,',
        'document and attachments. See weave_vocabulary for every legal value.',
      ].join(' '),
      inputSchema: { type: 'object', properties: { db: { type: 'string' }, field: { type: 'string' }, name: { type: 'string' }, type: { type: 'string' }, config: { type: 'object' } }, required: ['db', 'field'] },
    },
    cli: {
      command: 'field', sub: 'update', positional: ['db', 'field'], helpFlags: ['name', 'type', 'config', 'width', 'description', 'label', 'replace'],
      args: (a, flags, { json }) => {
        const config = json('config') ?? {};
        if (flags.width != null) config.width = nullable(flags.width, Number);
        if (flags.default != null) config.default = nullable(flags.default);
        if (flags.description != null) config.description = nullable(flags.description, String);
        return { ...a, name: flags.name, type: flags.type, config: Object.keys(config).length ? config : undefined, replace: json('replace') ?? undefined, ...(flags.label != null ? { label: nullable(flags.label, String) } : {}) };
      },
    },
    http: { method: 'PATCH', path: '/api/tables/:db/fields/:field' },
    toolArgs: flatConfig,
    run: fieldUpdate,
  },
  {
    name: 'field.rollback',
    engine: ['rollbackFieldConfig'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    tool: {
      name: 'weave_rollback_field',
      description: [
        'Put a field back the way one of its field-config-updated (or undo) Activity entries found it. Every change weave_update_field makes to a field\'s name or config (the column width aside) is an Activity entry on its table, with the definition before and after;',
        'list them with weave_activity {entity: <table id>}. The roll back is refused when the field changed after the entry.',
        'A type change rolls back with its values: records unchanged since are restored, a record edited since keeps its edit (converted back) and a record made since is converted; only the newest type change of a field keeps its values.',
        'It writes its own undo entry, which can itself be rolled back. Returns {field, activity}, plus {restored, left, converted} for a type change.',
      ].join(' '),
      inputSchema: { type: 'object', properties: { db: { type: 'string' }, field: { type: 'string' }, activity: { type: 'string', description: 'The entry id, <tableId>:f<n>' } }, required: ['activity'] },
    },
    cli: { command: 'field', sub: 'rollback', positional: ['db', 'field'], flags: ['activity'] },
    http: { method: 'POST', path: '/api/tables/:db/fields/:field/rollback' },
    run: (w, a) => w.rollbackFieldConfig(a.activity, { table: a.db ?? null, field: a.field ?? null, ...(a.via ? { via: a.via } : {}) }),
  },
  {
    name: 'field.delete',
    engine: ['deleteField'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    tool: {
      name: 'weave_delete_field',
      description: 'Move a field to the trash: the column leaves the table and its values leave the records, held in the trash with the column\'s place in every view. Pass hard: true to purge it for good (also purges a field already in the trash).',
      inputSchema: { type: 'object', properties: { db: { type: 'string' }, field: { type: 'string' }, hard: { type: 'boolean' } }, required: ['db', 'field'] },
    },
    cli: { command: 'field', sub: 'delete', positional: ['db', 'field'], flags: ['hard'] },
    http: { method: 'DELETE', path: '/api/tables/:db/fields/:field', query: ['hard'] },
    run: (w, a) => ({ ok: true, ...w.deleteField(a.db, a.field, { hard: truthy(a.hard) }) }),
  },
  {
    name: 'field.restore',
    engine: ['restoreField'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: {
      name: 'weave_restore_field',
      description: 'Restore a field out of the trash by name or id: the column, its values, its place in the field order and in every view, and for a relation its inverse and every link come back. Refused while a live field holds the name or the table is in the trash.',
      inputSchema: { type: 'object', properties: { db: { type: 'string' }, field: { type: 'string' } }, required: ['db', 'field'] },
    },
    cli: { command: 'field', sub: 'restore', positional: ['db', 'field'] },
    http: { method: 'POST', path: '/api/tables/:db/fields/:field/restore' },
    run: (w, a) => w.restoreField(a.db, a.field),
  },
  {
    name: 'shared.list',
    engine: ['sharedFields'],
    writes: 'none', minRole: 'observer', annotations: READ, bound: true,
    tool: SHARED_TOOL,
    action: 'list',
    cli: { command: 'shared', sub: 'list', default: true, args: () => ({}), result: (r) => r.shared },
    http: { method: 'GET', path: '/api/shared-fields', result: (r) => r.shared },
    run: (w) => ({ shared: w.sharedFields() }),
  },
  {
    name: 'field.share',
    engine: ['shareField'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: SHARED_TOOL,
    action: 'share',
    cli: {
      command: 'field', sub: 'share', positional: ['db', 'field'], helpFlags: ['to', 'map', 'add', 'dry-run'],
      note: 'Make a select field shared, or join a shared one (--to <shared field | Space/Table.Field>)',
      args: (a, flags, { json }) => ({ ...a, to: flags.to, map: json('map'), add: flags.add, dryRun: flags['dry-run'] }),
    },
    http: { method: 'POST', path: '/api/tables/:db/fields/:field/share' },
    run: (w, a) => {
      needed(a, 'share', 'db', 'field');
      return w.shareField(a.db, a.field, { to: a.to ?? null, map: a.map ?? null, add: addFlag(a.add), dryRun: truthy(a.dryRun) });
    },
  },
  {
    name: 'shared.update',
    engine: ['updateSharedField'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE, bound: true,
    tool: SHARED_TOOL,
    action: 'update',
    cli: {
      command: 'shared', sub: 'update', positional: ['shared'], helpFlags: ['name', 'description', 'options', 'replace', 'dry-run'],
      note: 'Rename a shared field or replace its options in every table that uses it',
      args: (a, flags, { json }) => ({
        ...a, name: flags.name, options: json('options'), replace: json('replace'), dryRun: flags['dry-run'],
        ...(flags.description != null ? { description: nullable(flags.description, String) } : {}),
      }),
    },
    http: { method: 'PATCH', path: '/api/shared-fields/:shared' },
    run: (w, a) => {
      needed(a, 'update', 'shared');
      return w.updateSharedField(a.shared, { name: a.name, description: a.description, options: a.options, replace: a.replace }, { dryRun: truthy(a.dryRun) });
    },
  },
  {
    name: 'field.label',
    engine: ['updateField'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: SHARED_TOOL,
    action: 'label',
    http: { method: 'POST', path: '/api/tables/:db/fields/:field/label' },
    via: { cli: 'field.update' },
    run: (w, a) => {
      needed(a, 'label', 'db', 'field');
      if (!w.getField(a.db, a.field).shared) throw new WeaveError(`'${a.field}' is not a shared field; weave_update_field renames it`, 'invalid');
      return w.updateField(a.db, a.field, { label: a.name ?? null });
    },
  },
  {
    name: 'field.unshare',
    engine: ['unshareField'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: SHARED_TOOL,
    action: 'unshare',
    cli: { command: 'field', sub: 'unshare', positional: ['db', 'field'], note: 'Stop sharing a field in one table; it keeps its values and a private copy' },
    http: { method: 'POST', path: '/api/tables/:db/fields/:field/unshare' },
    run: (w, a) => {
      needed(a, 'unshare', 'db', 'field');
      return w.unshareField(a.db, a.field);
    },
  },
  {
    name: 'shared.delete',
    engine: ['deleteSharedField'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE, bound: true,
    tool: SHARED_TOOL,
    action: 'delete',
    cli: { command: 'shared', sub: 'delete', positional: ['shared'], note: 'Move a shared field to the trash in every table that uses it' },
    http: { method: 'DELETE', path: '/api/shared-fields/:shared' },
    run: (w, a) => {
      needed(a, 'delete', 'shared');
      return { ok: true, ...w.deleteSharedField(a.shared) };
    },
  },
  {
    name: 'formula.check',
    engine: ['checkFormula'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_check_formula',
      description: [
        'Validate a formula expression against a table BEFORE saving it — syntax, function names, field names — and, when the table has records, preview the computed value on one real entity.',
        'The authoring loop: check → fix until ok:true → weave_add_field/weave_update_field with {expression} → read the cell back.',
        'Returns {ok, error?, preview?, previewEntity?, type?} — type is what the preview computed to (number, text, boolean, list, null, error); never throws on a bad expression.',
        'Pass excludeField (field name or id) when editing an existing formula field so it cannot reference itself; pass entity (id) to preview a specific record.',
        'scan: true evaluates over up to 200 records and adds scan: {records, capped, nulls, errors, sampleByOutcome: {ok, null, error}} — a formula valid on record 1 and null on a third of the table is the bug one preview cannot show; assert nulls and errors are what you expect before saving.',
      ].join(' '),
      inputSchema: { type: 'object', properties: { db: { type: 'string' }, expression: { type: 'string' }, entity: { type: 'string' }, excludeField: { type: 'string' }, scan: { type: 'boolean' } }, required: ['db', 'expression'] },
    },
    cli: { command: 'formula', sub: 'check', positional: ['db', 'expression'], flags: ['entity', 'exclude-field', 'scan'] },
    http: { method: 'POST', path: '/api/tables/:db/formula-check' },
    run: (w, a) => w.checkFormula(a.db, a.expression, { entity: a.entity ?? null, excludeField: a.excludeField ?? null, scan: truthy(a.scan) }),
  },
  {
    name: 'relation.add',
    engine: ['addRelation'],
    writes: 'schema', minRole: 'architect', annotations: ADD,
    tool: {
      name: 'weave_add_relation',
      description: [
        'Create a relation field. One targetDb: bidirectional — the inverse field is created automatically on the target table.',
        'targetDbs (a list of 2+ tables, which may include System/Spaces and System/Tables): a target-set (polymorphic) relation — one field whose values may point at records of any member table, one-way, no inverse; lookups/rollups need a single target.',
        'Cardinality: many-to-one (this side holds one), one-to-many, many-to-many, one-to-one.',
      ].join(' '),
      inputSchema: { type: 'object', properties: { db: { type: 'string' }, name: { type: 'string' }, targetDb: { type: 'string' }, targetDbs: { type: 'array', items: { type: 'string' } }, cardinality: { type: 'string' }, inverseName: { type: 'string' } }, required: ['db', 'name'] },
    },
    cli: {
      command: 'relation', sub: 'add', positional: ['db', 'name', 'targetDb'],
      args: (a, flags) => ({ ...a, targetDbs: list(flags['target-dbs']), cardinality: flags.cardinality, inverseName: flags.inverse }),
    },
    http: { method: 'POST', path: '/api/tables/:db/relations', status: 201 },
    toolArgs: relationTo,
    run: (w, a) => w.addRelation(a.db, { name: a.name, targetDb: a.targetDb, targetDbs: a.targetDbs, cardinality: a.cardinality ?? 'many-to-one', inverseName: a.inverseName }),
  },
  {
    name: 'space.create',
    engine: ['createSpace'],
    writes: 'schema', minRole: 'architect', annotations: ADD,
    tool: {
      name: 'weave_create_space',
      description: 'Create a space (top-level grouping of tables).',
      inputSchema: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' }, icon: { type: 'string' }, template: { type: 'boolean' } }, required: ['name'] },
    },
    cli: { command: 'space', sub: 'create', positional: ['name'], flags: ['description', 'icon', 'template'] },
    http: { method: 'POST', path: '/api/spaces', status: 201 },
    run: (w, a) => guided(w, 'space', w.createSpace({ name: a.name, description: a.description ?? '', icon: a.icon ?? '', template: truthy(a.template) })),
  },
  {
    name: 'space.list',
    engine: ['listSpaces'],
    writes: 'none', minRole: 'observer', annotations: READ,
    via: { tool: 'weave_schema' },
    cli: { command: 'space', sub: 'list', default: true },
    http: { method: 'GET', path: '/api/spaces' },
    run: (w) => w.listSpaces(),
  },
  {
    name: 'space.update',
    engine: ['updateSpace', 'spaceMembers', 'setSpaceMember', 'removeSpaceMember'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: {
      name: 'weave_update_space',
      description: [
        'Rename a space, move it (position: 0 is the first space in the sidebar and in weave_schema) or change its description or icon, or mark it a template (template: true; weave_template_use copies a template\'s schema into another workspace).',
        'An icon is `lucide:<name>` from weave_vocabulary or a mark character; anything else is refused. access: private shows the space to its members and the workspace architects only;',
        'member (with an optional role that overrides the workspace role) and removeMember manage who belongs, which takes an architect of the workspace or of the space.',
      ].join(' '),
      inputSchema: {
        type: 'object',
        properties: {
          space: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, icon: { type: 'string' }, template: { type: 'boolean' }, position: { type: 'number', description: 'Its place in the sidebar: 0 is the first space' },
          access: { type: 'string', enum: ['open', 'private'], description: 'open: every account reads it at its workspace role. private: only its members and the workspace architects see it' },
          member: { type: 'string', description: 'An account to add as a member, or whose space role to change' },
          role: { type: 'string', description: 'The member\'s role in this space (observer, editor or architect); it overrides the workspace role. Omit to keep the workspace role' },
          removeMember: { type: 'string', description: 'An account to remove from the space' },
        },
        required: ['space'],
      },
    },
    cli: { command: 'space', sub: 'update', positional: ['space'], flags: ['name', 'description', 'icon', 'position', 'access', 'template'], args: (a) => ({ ...a, ...(a.template != null ? { template: truthy(a.template) } : {}), ...(a.position != null ? { position: Number(a.position) } : {}) }) },
    http: { method: 'PATCH', path: '/api/spaces/:space' },
    run: spaceUpdate,
  },
  {
    name: 'space.members',
    engine: ['spaceMembers', 'setSpaceMember', 'removeSpaceMember'],
    writes: 'none', minRole: 'observer', annotations: READ,
    via: { tool: 'weave_update_space' },
    cli: { command: 'space', sub: 'members', positional: ['space', 'account'], flags: ['role', 'remove'] },
    http: { method: 'GET', path: '/api/spaces/:space/members', args: (a) => ({ space: a.space }) },
    run: (w, a) => {
      if (a.account === undefined) return w.spaceMembers(a.space);
      return a.remove ? w.removeSpaceMember(a.space, a.account) : w.setSpaceMember(a.space, a.account, { role: a.role ?? null });
    },
  },
  {
    name: 'space.member.set',
    engine: ['setSpaceMember'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    via: { tool: 'weave_update_space', cli: 'space.members' },
    http: { method: 'PUT', path: '/api/spaces/:space/members/:account', args: (a, body) => ({ space: a.space, account: a.account, role: body?.role ?? null }) },
    run: (w, a) => w.setSpaceMember(a.space, a.account, { role: a.role }),
  },
  {
    name: 'space.member.remove',
    engine: ['removeSpaceMember'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    via: { tool: 'weave_update_space', cli: 'space.members' },
    http: { method: 'DELETE', path: '/api/spaces/:space/members/:account' },
    run: (w, a) => w.removeSpaceMember(a.space, a.account),
  },
  {
    name: 'space.delete',
    engine: ['deleteSpace'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    tool: {
      name: 'weave_delete_space',
      description: 'Move a space to the trash (recoverable — its tables and records go dark with it). Pass hard: true to purge it and every table in it for good.',
      inputSchema: { type: 'object', properties: { space: { type: 'string' }, hard: { type: 'boolean' } }, required: ['space'] },
    },
    cli: { command: 'space', sub: 'delete', positional: ['space'], flags: ['hard'] },
    http: { method: 'DELETE', path: '/api/spaces/:space', query: ['hard'] },
    run: (w, a) => { w.deleteSpace(a.space, { hard: truthy(a.hard) }); return { ok: true, space: a.space, deleted: true, hard: truthy(a.hard) }; },
  },
  {
    name: 'space.restore',
    engine: ['restoreSpace'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: {
      name: 'weave_restore_space',
      description: 'Restore a trashed space; its tables and records come back with it.',
      inputSchema: { type: 'object', properties: { space: { type: 'string' } }, required: ['space'] },
    },
    cli: { command: 'space', sub: 'restore', positional: ['space'] },
    http: { method: 'POST', path: '/api/spaces/:space/restore' },
    run: (w, a) => w.restoreSpace(a.space),
  },
  {
    name: 'table.create',
    engine: ['createTable', 'tableDescriptionCheck'],
    writes: 'schema', minRole: 'architect', annotations: ADD, bound: true,
    tool: {
      name: 'weave_create_table',
      description: 'Create a table in a space (a Name text field and a Description document are added automatically). icon is `lucide:<name>` from weave_vocabulary.',
      inputSchema: {
        type: 'object',
        properties: {
          space: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, icon: { type: 'string' },
          describe: {},
        },
        required: ['space', 'name'],
      },
    },
    cli: { command: 'table', sub: 'create', positional: ['space', 'name'], flags: ['description', 'icon'], helpFlags: ['describe'], args: (a, flags, { json }) => ({ ...a, describe: json('describe') ?? undefined }) },
    http: { method: 'POST', path: '/api/tables', status: 201 },
    run: (w, a, ctx) => {
      const hints = fillGate(ctx, [tableMiss(`${w.getSpace(a.space).name}/${a.name}`, w.tableDescriptionCheck(null, { description: a.description ?? '', describe: a.describe ?? null }))]);
      return hinted(guided(w, 'table', w.createTable({ space: a.space, name: a.name, description: a.description ?? '', icon: a.icon ?? '', describe: a.describe ?? null })), hints);
    },
  },
  {
    name: 'table.list',
    engine: ['listTables'],
    writes: 'none', minRole: 'observer', annotations: READ,
    via: { tool: 'weave_schema' },
    cli: { command: 'table', sub: 'list', default: true, result: (r) => r.map((t) => t.qualified) },
    http: { method: 'GET', path: '/api/tables', args: (a, body, q) => ({ space: q.get('space') }) },
    run: (w, a) => w.listTables(a.space ? w.getSpace(a.space).id : null).map((db) => ({ id: db.id, name: db.name, qualified: w.qualifiedName(db), spaceId: db.spaceId, position: db.position })),
  },
  {
    name: 'table.update',
    engine: ['updateTable', 'tableDescriptionCheck'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: {
      name: 'weave_update_table',
      description: [
        'Change a table: name, description (held to the table\'s description rule, which weave_ontology {concept} shows;',
        'the standard asks about 120 words in lines that open "Purpose:", "Ontology:" (its space, the tables it links to and what each link means), "Relevance:" (who relies on it and what it drives)',
        'and, once the table has a workflow or a select of 8 options or fewer, "States:" naming each one; a miss lands and answers hints[], a strict rule refuses it over MCP),',
        'describe (the rule: {words: 120 or [min, max], parts: ["Goal", {name, ask, when: "choices"}], choices, strict}; false for none, null for the standard;',
        'weave_create_table and weave_build take it too, and a text or document field takes config.fill {words, parts, strict} for its values),',
        'icon (`lucide:<name>` from weave_vocabulary or a mark character; anything else is refused), noun (what one record is called — stored as the Name field\'s `term`;',
        '"invoice" makes the create action read "New invoice" and the puck count "3 invoices"), systemFields (Created At, Modified At, Created By, Modified By), fieldOrder (the schema order — every field exactly once;',
        'the grid\'s columns are per view, see weave_table_view), hideRollups (the Σ row of space rollups pinned under the field headers: off unless a table asks for it, so pass `false` to show it and `true` to put it away again), position (its place inside its space, 0 first;',
        'weave_move_table changes the space).',
      ].join(' '),
      inputSchema: {
        type: 'object',
        properties: {
          db: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' },
          describe: { description: 'The description rule {words, parts, choices, strict}; false for none, null for the standard' },
          icon: { type: 'string' }, noun: { type: 'string' },
          systemFields: { type: 'array', items: { type: 'string' } },
          fieldOrder: { type: 'array', items: { type: 'string' } },
          hiddenFields: { type: 'array', items: { type: 'string' } },
          hideRollups: { type: 'boolean' },
          position: { type: 'number', description: 'Its place inside its space: 0 is the first table' },
        },
        required: ['db'],
      },
    },
    cli: { command: 'table', sub: 'update', positional: ['db'], flags: ['name', 'description', 'icon', 'noun', 'position'], args: (a, flags) => ({ ...a, ...(a.position != null ? { position: Number(a.position) } : {}), hiddenFields: list(flags.hidden), systemFields: list(flags.system), fieldOrder: list(flags.order), ...(flags['rollup-row'] != null ? { hideRollups: !['on', 'true', 'yes', '1', true].includes(flags['rollup-row']) } : {}) }) },
    http: { method: 'PATCH', path: '/api/tables/:db' },
    run: (w, a, ctx) => {
      const { db, ...patch } = a;
      const asks = patch.description !== undefined || patch.describe !== undefined;
      const hints = asks ? fillGate(ctx, [tableMiss(w.qualifiedName(w.getTable(db)), w.tableDescriptionCheck(db, { description: patch.description ?? null, describe: patch.describe }))]) : [];
      return hinted(w.updateTable(db, defined(patch)), hints);
    },
  },
  {
    name: 'table.view',
    engine: ['tableView'],
    writes: 'none', minRole: 'observer', annotations: EDIT,
    tool: {
      name: 'weave_table_view',
      description: [
        'A table\'s views, in order; the first (Standard) opens with the table. view "Task" lists them, "Task/Open" reads one, "Task/blank" is the raw table. Other keys write; a new name creates one (from: copy). fields: columns. show, hide. move: {field, before|after}.',
        'filters: {Field: [options]}. sort: [{field, dir}] ≤3. search. position: 0 first. widths: {field: px}. frozen. density: compact|comfortable|spacious. deleted: trash. rollups: Σ row. subtotals: all|top|none.',
        'layout: table|board; a board takes groups: stacked|side, picture: off|small|medium|large (gallery: stacked + picture, kanban: side), fit: crop|fit|original|capped, frame: 4:3|1:1|3:4|16:9, flow: masonry|rows.',
        'group: ≤5 levels, field or {field, heading: label|chip, order: option|table|az, dir, grain}. completedBy: checkbox. collapsed: paths. hideEmpty: no empty groups. showEmptyFields: unfolds empties. order: #ids. phoneRow: {lead, chips, labels, wrap}. null clears; name renames; delete: true.',
      ].join(' '),
      inputSchema: {
        type: 'object',
        properties: {
          view: { type: 'string' }, fields: { type: 'array' }, show: { type: 'array' }, hide: { type: 'array' },
          move: { type: 'object' }, filters: { type: 'object' }, sort: { type: 'array' }, search: {},
          position: { type: 'number' }, name: { type: 'string' }, from: { type: 'string' }, delete: { type: 'boolean' }, default: { type: 'boolean' },
          widths: { type: 'object' }, frozen: { type: 'number' }, density: { type: 'string' }, deleted: { type: 'boolean' }, rollups: { type: ['boolean', 'null'] },
          layout: { type: 'string' }, subtotals: {}, groups: {}, picture: {}, fit: {}, frame: {}, flow: {}, group: {}, completedBy: {}, collapsed: {}, hideEmpty: {}, showEmptyFields: {}, order: {}, phoneRow: {},
        },
        required: ['view'],
      },
    },
    cli: { command: 'table', sub: 'view', positional: ['view'], args: (a, flags, { json }) => ({ view: a.view, ...viewPatch(flags, json) }) },
    toolUse: (a) => (Object.keys(a).some((k) => k !== 'view') ? 'table.view.set' : null),
    http: { method: 'GET', path: '/api/tables/:db/views', also: ['/api/tables/:db/views/:name'], args: (a) => ({ view: a.name === undefined ? a.db : `${a.db}/${a.name}` }) },
    run: (w, a) => {
      const { view, ...patch } = a;
      return w.tableView(view, Object.keys(patch).length ? patch : null);
    },
  },
  {
    name: 'table.view.set',
    engine: ['tableView'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    via: { tool: 'weave_table_view', cli: 'table.view' },
    http: { method: 'PATCH', path: '/api/tables/:db/views/:name', args: (a, body) => ({ view: `${a.db}/${a.name}`, patch: body ?? {} }) },
    run: (w, { view, patch, ...flat }) => w.tableView(view, patch ?? flat),
  },
  {
    name: 'table.view.delete',
    engine: ['tableView'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    via: { tool: 'weave_table_view', cli: 'table.view' },
    http: { method: 'DELETE', path: '/api/tables/:db/views/:name', args: (a) => ({ view: `${a.db}/${a.name}` }) },
    run: (w, a) => w.tableView(a.view, { delete: true }),
  },
  {
    name: 'table.move',
    engine: ['moveTable'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: {
      name: 'weave_move_table',
      description: 'Move a table into another space. Only its home changes — every record, field and relation stays exactly as it was. It lands last there unless position says where (0 is the first table). Refuses when the destination already holds (or holds in its trash) a table of the same name.',
      inputSchema: { type: 'object', properties: { db: { type: 'string' }, space: { type: 'string' }, position: { type: 'number' } }, required: ['db', 'space'] },
    },
    cli: { command: 'table', sub: 'move', positional: ['db', 'space'], flags: ['position'], args: (a) => ({ ...a, ...(a.position != null ? { position: Number(a.position) } : {}) }) },
    http: { method: 'POST', path: '/api/tables/:db/move' },
    run: (w, a) => { if (typeof a.space !== 'string' || !a.space.trim()) throw new WeaveError('space is required: the destination space', 'invalid'); return w.moveTable(a.db, a.space, { position: a.position ?? null }); },
  },
  {
    name: 'table.duplicate',
    engine: ['duplicateTable'],
    writes: 'schema', minRole: 'architect', annotations: ADD,
    tool: {
      name: 'weave_duplicate_table',
      description: [
        'Duplicate a table\'s schema into a sibling named "<name> Copy" ("Copy 2", … until free) in the same space: every field with its full config, relations rebuilt as real paired fields (an external target grows a fresh inverse;',
        'a self-relation retargets into the copy), lookups and rollups re-pointed at the copy\'s own relation fields. Records are not copied — the copy starts empty.',
      ].join(' '),
      inputSchema: { type: 'object', properties: { db: { type: 'string' } }, required: ['db'] },
    },
    cli: { command: 'table', sub: 'duplicate', positional: ['db'] },
    http: { method: 'POST', path: '/api/tables/:db/duplicate', status: 201 },
    run: (w, a) => w.duplicateTable(a.db),
  },
  {
    name: 'table.delete',
    engine: ['deleteTable'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    tool: {
      name: 'weave_delete_table',
      description: 'Move a table to the trash (recoverable — its records go dark with it). Pass hard: true to purge table and records for good.',
      inputSchema: { type: 'object', properties: { db: { type: 'string' }, hard: { type: 'boolean' } }, required: ['db'] },
    },
    cli: { command: 'table', sub: 'delete', positional: ['db'], flags: ['hard'] },
    http: { method: 'DELETE', path: '/api/tables/:db', query: ['hard'] },
    run: (w, a) => { w.deleteTable(a.db, { hard: truthy(a.hard) }); return { ok: true, table: a.db, deleted: true, hard: truthy(a.hard) }; },
  },
  {
    name: 'table.restore',
    engine: ['restoreTable'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: {
      name: 'weave_restore_table',
      description: 'Restore a table out of the trash: the table, its records and their relations come back exactly as they were.',
      inputSchema: { type: 'object', properties: { db: { type: 'string' } }, required: ['db'] },
    },
    cli: { command: 'table', sub: 'restore', positional: ['db'] },
    http: { method: 'POST', path: '/api/tables/:db/restore' },
    run: (w, a) => w.restoreTable(a.db),
  },
  {
    name: 'run.start', engine: ['startRun'], writes: 'entity', minRole: 'editor', annotations: outward(ADD), tool: RUNS_TOOL, action: 'start',
    cli: { command: 'run', sub: 'start', positional: ['name'], args: (a, flags) => ({ name: a.name, recipient: flags.recipient, timeoutMinutes: cliNumber('timeout-minutes', flags['timeout-minutes'], undefined), workflow: flags.workflow, record: flags.record, key: flags.key }) },
    http: { method: 'POST', path: '/api/runs', status: 201 },
    run: (w, a) => w.startRun(defined({ name: a.name, recipient: a.recipient, timeoutMinutes: a.timeoutMinutes, workflow: a.workflow, record: a.record, key: a.key })),
  },
  {
    name: 'run.update', engine: ['updateRun'], writes: 'entity', minRole: 'editor', annotations: outward(EDIT), tool: RUNS_TOOL, action: 'update',
    cli: { command: 'run', sub: 'update', positional: ['run'], args: (a, flags, { json }) => ({ run: a.run, patch: json('patch') ?? {} }) },
    http: { method: 'PATCH', path: '/api/runs/:run', args: (a, body) => ({ run: a.run, patch: body }) },
    run: (w, a) => w.updateRun(a.run, a.patch ?? {}),
  },
  {
    name: 'run.list', engine: ['listRuns'], writes: 'none', minRole: 'observer', annotations: READ, tool: RUNS_TOOL, action: 'list',
    cli: { command: 'run', sub: 'list', default: true, args: (a, flags) => ({ status: flags.status, limit: cliNumber('limit', flags.limit, undefined) }) },
    http: { method: 'GET', path: '/api/runs', query: ['status', 'limit'] },
    run: (w, a) => w.listRuns(defined({ status: a.status, limit: a.limit == null ? undefined : Number(a.limit) })),
  },
  {
    name: 'automation.create',
    engine: ['createAutomation'],
    writes: 'schema', minRole: 'architect', annotations: outward(ADD),
    tool: {
      name: 'weave_create_automation',
      description: [
        'Create an automation rule as a System/Workflows record; its Script holds the rule as JSON. enabled (default true) is the record\'s On: pass false to create it Off.',
        'email: {to: account names or addresses of people in this workspace, on: every-run (one email per run listing its records), failed (the step and the reason), turned-off (who switched it off)}; a rule with every-run needs no actions.',
        'trigger: {type: entity-created | field-updated | state-changed, field?, toState?, where?: a query filter the firing record must match} or {type: schedule, cron: "0 9 * * 1-5", zone?: IANA zone (UTC by default), where?: a query filter}: a schedule fires on its cron minute in its zone,',
        'once for every live record of the table the where clause admits, and a box that slept catches up with one run or {type: listener-changed, integration, url: an https list endpoint on its Host, items?: path to the list in the answer, key: path to the id in each item, cursor?: {param,',
        'path}, maxInterval?: minutes, 60 by default}: each tick reads the list with the integration key, the first poll is the baseline, then the rule fires once per new or changed item with it as trigger.item;',
        'an unchanged source is polled less often, the integration Poll Budget caps polls an hour, and a 429 backs off;',
        'its actions are upsert-row, http-request, start-run or update-run, or {type: webhook-inbound, key?: path to the delivery id in the body, items?: path to a list, record?: path naming the record to change, from?: integration or host whose echo is dropped,',
        'secret?: a keystore credential name}: saving mints POST /w/<ws>/api/hooks/<id>; a POST signed as webhook signs, or carrying X-Weave-Secret, runs the rule with trigger.body (trigger.item per item); a redelivered key answers 200 and runs nothing, an Off rule answers 202;',
        'actions are upsert-row, http-request, start-run or update-run, plus set-field and add-comment with record; the secret is shown once by weave automation secret.',
        'where is the filter of weave_query, date words such as before today included, read in the zone of a schedule or of the caller, and {{Today}} or {{Today:iso}} in it is the day of the run; listener-changed and webhook-inbound take none.',
        'actions: [{type: start-run, name, recipient?, timeoutMinutes?} | {type: update-run, run: a run id or {{steps.N.id}}, status?, summary?, error?, sessionUrl?} | {type: set-field, field, value} | {type: append-doc, text} | {type: add-comment, text} | {type: webhook, url,',
        'signWith?: the name of a keystore credential, never its value; weave then signs the delivery with an X-Weave-Signature header holding the HMAC-SHA256 of <X-Weave-Timestamp>.<body>, beside an X-Weave-Delivery uuid} | {type: upsert-row, table, key,',
        'fields: {targetField: sourcePath}} | {type: http-request, method?: POST by default, url: https://host/path, headers?, body?: text or JSON with templates, integration?: the Name of a System/Integrations record whose key weave adds and never reveals, its Host must be the url host,',
        'signWith?: a keystore credential name, signed as on webhook, response?: {field: path in the JSON answer}}: a 4xx answer fails the run and stops later steps;',
        'a network error, a timeout, 408, 429 or 5xx is retried with backoff, eight attempts, then lands in System/Failed Deliveries] — upsert-row creates or updates a record of another table matched on its key field (text, number, url or email);',
        'source paths read record.<Field>, row.PublicId and event.type/field/toState; select values by option name, relations by target Name.',
        'text supports {{FieldName}}, {{PublicId}}, {{Today}} (the workspace date format; {{Today:iso}} for 2026-10-06) and {{steps.N.path}} templates: every action yields an output (set-field {field, value}; append-doc {field, text}; add-comment {id, text};',
        'upsert-row {id, publicId, name, created}; webhook {url, sent}; http-request {status, ok, body}) that later actions read as steps.N in text, in a set-field string value and in upsert-row source paths.',
      ].join(' '),
      inputSchema: {
        type: 'object',
        properties: { db: { type: 'string' }, name: { type: 'string' }, trigger: { type: 'object' }, actions: { type: 'array' }, email: { type: 'object', description: '{to: [account name or email address], on: [every-run, failed, turned-off]}' }, enabled: { type: 'boolean' } },
        required: ['db', 'trigger'],
      },
    },
    cli: {
      command: 'automation', sub: 'create', positional: ['db'],
      args: (a, flags, { json }) => ({ db: a.db, name: flags.name, trigger: json('trigger'), actions: json('actions') ?? [], email: json('email'), enabled: flags.enabled !== 'false' }),
    },
    http: { method: 'POST', path: '/api/automations', status: 201 },
    run: (w, a) => w.createAutomation(a.db, { name: a.name, trigger: a.trigger, actions: a.actions, email: a.email, enabled: a.enabled }),
  },
  {
    name: 'automation.list',
    engine: ['listAutomations'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: AUTOMATIONS_TOOL,
    action: 'list',
    cli: { command: 'automation', sub: 'list', positional: ['db'], default: true, args: (a, flags) => ({ db: a.db ?? flags.db ?? null }), result: (r) => r.automations },
    http: { method: 'GET', path: '/api/automations/list', query: ['db'], result: (r) => r.automations },
    run: (w, a) => ({ automations: w.listAutomations(a.db ?? null) }),
  },
  {
    name: 'automation.describe',
    engine: ['describeAutomations'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: AUTOMATIONS_TOOL,
    action: 'describe',
    cli: { command: 'automation', sub: 'describe', positional: ['db'], args: (a, flags) => ({ db: a.db ?? flags.db ?? null }), result: (r) => r.rules },
    http: { method: 'GET', path: '/api/automations', query: ['db'], result: (r) => r.rules },
    run: (w, a) => ({ rules: w.describeAutomations(a.db ?? null) }),
  },
  {
    name: 'automation.get',
    engine: ['readAutomation'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: AUTOMATIONS_TOOL,
    action: 'get',
    cli: { command: 'automation', sub: 'get', positional: ['automation'] },
    http: { method: 'GET', path: '/api/automations/:automation' },
    run: (w, a) => w.readAutomation(a.automation),
  },
  {
    name: 'automation.update',
    engine: ['updateAutomation'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: AUTOMATIONS_TOOL,
    action: 'update',
    cli: {
      command: 'automation', sub: 'update', positional: ['automation'], helpFlags: ['patch', 'file'],
      args: (a, flags, { json, file }) => ({ automation: a.automation, patch: { ...json('patch'), ...(flags.file ? { script: file(flags.file) } : {}) } }),
    },
    http: {
      method: 'PATCH', path: '/api/automations/:automation', args: (a, body) => ({ automation: a.automation, patch: body }),
      fail: (err, w, a) => (err?.code === 'stale' ? [412, { ...errorBody(err), automation: w.readAutomation(a.automation) }] : null),
    },
    run: (w, a) => w.updateAutomation(a.automation, a.patch ?? {}),
  },
  {
    name: 'automation.delete',
    engine: ['deleteAutomation'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    tool: AUTOMATIONS_TOOL,
    action: 'delete',
    cli: { command: 'automation', sub: 'delete', positional: ['automation'] },
    http: {
      method: 'DELETE', path: '/api/automations/:automation',
      result: (r) => { if (!r.deleted) throw new WeaveError(`No automation '${r.id}'`, 'not-found'); return r; },
    },
    run: (w, a) => w.deleteAutomation(a.automation),
  },
  {
    name: 'automation.try',
    engine: ['tryAutomation'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: AUTOMATIONS_TOOL,
    action: 'try',
    cli: { command: 'automation', sub: 'try', positional: ['automation'], helpFlags: ['spec', 'record'], args: (a, flags, { json }) => ({ automation: a.automation, spec: json('spec'), record: flags.record }) },
    http: { method: 'POST', path: '/api/automations/:automation/try', also: ['/api/automations/try'] },
    run: (w, a, ctx) => w.tryAutomation(a.automation, { spec: a.spec, record: a.record, viewerZone: ctx?.viewerZone }),
  },
  {
    name: 'automation.run',
    engine: ['runAutomation'],
    writes: 'entity', minRole: 'editor', annotations: outward(ADD), bound: true,
    tool: AUTOMATIONS_TOOL,
    action: 'run',
    cli: { command: 'automation', sub: 'run', positional: ['automation'], helpFlags: ['record'], args: (a, flags) => ({ automation: a.automation, record: flags.record }) },
    http: { method: 'POST', path: '/api/automations/:automation/run' },
    run: (w, a, ctx) => w.runAutomation(a.automation, { record: a.record, viewerZone: ctx?.viewerZone }),
  },
  {
    name: 'automation.runs',
    engine: ['automationRuns'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: AUTOMATIONS_TOOL,
    action: 'runs',
    cli: { command: 'automation', sub: 'runs', positional: ['automation'], helpFlags: ['limit'], args: (a, flags) => ({ automation: a.automation, limit: cliNumber('limit', flags.limit, undefined) }), result: (r) => r.runs },
    http: { method: 'GET', path: '/api/automations/:automation/runs', query: ['limit'], result: (r) => r.runs },
    run: (w, a) => ({ runs: w.automationRuns(a.automation, { limit: a.limit == null ? undefined : Number(a.limit) }) }),
  },
  {
    name: 'automation.replay',
    engine: ['replayDelivery'],
    writes: 'entity', minRole: 'editor', annotations: outward(EDIT),
    tool: AUTOMATIONS_TOOL,
    action: 'replay',
    cli: { command: 'automation', sub: 'replay', positional: ['delivery'] },
    http: { method: 'POST', path: '/api/automations/deliveries/:delivery/replay' },
    run: (w, a) => w.replayDelivery(a.delivery),
  },
  {
    name: 'automation.secret',
    engine: ['revealHookSecret'],
    writes: 'schema', minRole: 'architect', annotations: DESTROY,
    tool: AUTOMATIONS_TOOL,
    action: 'secret',
    toolRefusal: 'Revealing a hook secret is not an agent action: use `weave automation secret` or the app.',
    cli: { command: 'automation', sub: 'secret', positional: ['automation'], args: (a, flags) => ({ automation: a.automation, rotate: !!flags.rotate }) },
    http: { method: 'POST', path: '/api/automations/:automation/secret', result: (r, a, ctx) => ({ ...r, url: ctx.origin ? `${ctx.origin}${r.endpoint}` : r.url }) },
    run: (w, a) => w.revealHookSecret(a.automation, { rotate: a.rotate === true }),
  },
  {
    name: 'automation.receive',
    engine: ['receiveHook'],
    writes: 'entity', minRole: 'observer', annotations: outward(ADD),
    via: { tool: 'weave_automations', cli: 'automation.secret' },
    http: { method: 'POST', path: '/api/hooks/:hook', door: true },
    run: (w, a, ctx) => w.receiveHook(a.hook, ctx.hook ?? {}),
  },
  {
    name: 'key.list',
    engine: ['listKeys'],
    writes: 'none', minRole: 'architect', account: true, annotations: READ,
    tool: KEYS_TOOL,
    action: 'list',
    cli: { command: 'key', sub: 'list', default: true, result: (r) => r.keys },
    http: { method: 'GET', path: '/api/keys', result: (r) => r.keys },
    run: (w) => ({ keys: w.listKeys() }),
  },
  {
    name: 'key.set',
    engine: ['setKey'],
    writes: 'keystore', minRole: 'architect', account: true, annotations: EDIT,
    tool: KEYS_TOOL,
    action: 'set',
    cli: { command: 'key', sub: 'set', positional: ['name'], flags: ['value'], args: (a, flags, { stdin }) => ({ name: a.name, value: a.value ?? stdin().trim() }) },
    http: { method: 'POST', path: '/api/keys', status: 201 },
    run: (w, a) => w.setKey(a.name, a.value),
  },
  {
    name: 'key.reveal',
    engine: ['revealKey'],
    writes: 'keystore', minRole: 'editor', account: true, annotations: READ,
    tool: KEYS_TOOL,
    action: 'reveal',
    toolRefusal: 'Revealing a secret is not an agent action — use `weave key reveal` or the app.',
    cli: { command: 'key', sub: 'reveal', positional: ['name'], args: (a, flags) => ({ name: a.name, via: flags.copy ? 'copy' : 'show' }), result: (r) => r.value },
    http: { method: 'POST', path: '/api/keys/:name/reveal' },
    run: (w, a) => ({ name: a.name, value: w.revealKey(a.name, { via: a.via ?? 'show' }) }),
  },
  {
    name: 'key.share',
    engine: ['grantKey'],
    writes: 'keystore', minRole: 'architect', account: true, annotations: EDIT,
    tool: KEYS_TOOL,
    action: 'share',
    cli: { command: 'key', sub: 'share', positional: ['name'], args: (a, flags) => ({ name: a.name, account: flags.with }) },
    http: { method: 'POST', path: '/api/keys/:name/share' },
    run: (w, a) => w.grantKey(a.name, a.account),
  },
  {
    name: 'key.unshare',
    engine: ['revokeKey'],
    writes: 'keystore', minRole: 'architect', account: true, annotations: REMOVE,
    tool: KEYS_TOOL,
    action: 'unshare',
    cli: { command: 'key', sub: 'unshare', positional: ['name'], args: (a, flags) => ({ name: a.name, account: flags.with }) },
    http: { method: 'DELETE', path: '/api/keys/:name/share', body: true },
    run: (w, a) => w.revokeKey(a.name, a.account),
  },
  {
    name: 'key.delete',
    engine: ['deleteKey'],
    writes: 'keystore', minRole: 'architect', account: true, annotations: REMOVE,
    tool: KEYS_TOOL,
    action: 'delete',
    cli: { command: 'key', sub: 'delete', positional: ['name'] },
    http: { method: 'DELETE', path: '/api/keys/:name*' },
    run: (w, a) => w.deleteKey(a.name),
  },
  {
    name: 'key.migrate',
    engine: ['migrateKeys'],
    writes: 'keystore', minRole: 'architect', account: true, annotations: EDIT,
    tool: KEYS_TOOL,
    action: 'migrate',
    toolRefusal: 'Moving the key store is not an agent action: run `weave key migrate --to keychain` or `--to file` on the machine that holds it.',
    cli: { command: 'key', sub: 'migrate', flags: ['to'] },
    http: { method: 'POST', path: '/api/keys/migrate' },
    run: (w, a) => w.migrateKeys(a.to),
  },
  {
    name: 'csv.export',
    engine: ['exportCSV'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_export_csv',
      description: 'Export a table as CSV: one record per entity, one column per field, computed fields resolved. Multiselect and to-many relation cells use "; " separators.',
      inputSchema: { type: 'object', properties: { db: { type: 'string' } }, required: ['db'] },
    },
    cli: { command: 'csv', sub: 'export', positional: ['db'], default: 'positional', raw: true },
    http: { method: 'GET', path: '/api/tables/:db/export.csv', type: 'text/csv; charset=utf-8' },
    run: (w, a) => w.exportCSV(a.db),
  },
  {
    name: 'csv.import',
    engine: ['importCSV'],
    writes: 'entity', minRole: 'editor', annotations: ADD,
    tool: {
      name: 'weave_import_csv',
      description: 'Import entities from CSV text. The header row maps to field names; multiselect and to-many relation cells use "; " separators. Unknown, computed and Public Id/Created At/Updated At headers are skipped; ignored names the first two.',
      inputSchema: { type: 'object', properties: { db: { type: 'string' }, csv: { type: 'string' } }, required: ['db', 'csv'] },
    },
    cli: { command: 'csv', sub: 'import', positional: ['db'], flags: ['file'], args: (a, flags, { stdin, file }) => ({ db: a.db, csv: a.file ? file(a.file) : stdin() }) },
    http: { method: 'POST', path: '/api/tables/:db/import.csv', args: (a) => ({ db: a.db, csv: a.csv ?? '' }) },
    run: (w, a) => w.importCSV(a.db, a.csv),
  },
  {
    name: 'activity',
    engine: ['activityFeed', 'getActivity'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_activity',
      description: [
        'The activity feed: every change weave recorded, newest first. Filter by entity, table, kinds, or since (ISO timestamp); pass id to read one event in full.',
        'Answers one page of 500 when you name no limit, with `total` counting every event in scope: page with offset, or pass limit -1 for the whole log.',
        'To read only what is new since a past read, pass sinceSeq instead of since: the page holds the entries after that seq, oldest first, and nextSeq is the seq to hand back next time. since compares wall-clock timestamps, which many entries share, so it cannot page without a repeat or a gap.',
        'Each entity keeps its newest 500 entries; `dropped` counts the older ones in scope that are no longer kept.',
      ].join(' '),
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' }, entity: { type: 'string' }, table: { type: 'string' },
          kinds: { type: 'array', items: { type: 'string' } }, since: { type: 'string' }, sinceSeq: { type: 'number' },
          limit: { type: 'number' }, offset: { type: 'number' },
        },
      },
    },
    cli: {
      command: 'activity', positional: ['id'], note: 'Prints one page of 500 by default; --limit -1 prints the whole log',
      args: (a, flags, { entityRef }) => (a.id ? { id: a.id } : {
        entity: flags.entity ? entityRef(flags.entity, flags.db) : null,
        table: flags.table ?? null,
        kinds: flags.kinds ? list(flags.kinds) : null,
        since: flags.since ?? null,
        sinceSeq: cliNumber('since-seq', flags['since-seq']),
        limit: cliNumber('limit', flags.limit),
      }),
    },
    http: {
      method: 'GET', path: '/api/activity/:id*?',
      args: (a, body, q) => (a.id ? { id: a.id } : {
        entity: q.get('entity'), table: q.get('table'), kinds: q.getAll('kind'), since: q.get('since'),
        sinceSeq: q.get('sinceSeq') == null ? null : nonNegativeInteger('sinceSeq', q.get('sinceSeq')),
        limit: boundedLimit(q.get('limit')), offset: nonNegativeInteger('offset', q.get('offset')),
      }),
    },
    run: (w, a) => (a.id ? w.getActivity(a.id) : w.activityFeed({
      entityId: a.entity ?? null, tableRef: a.table ?? null, kinds: a.kinds ?? null, since: a.since ?? null,
      sinceSeq: a.sinceSeq ?? null, limit: a.limit ?? null, offset: a.offset ?? 0,
    })),
  },
  {
    name: 'audit',
    engine: ['listAudit'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_audit',
      description: 'The workspace audit log: schema and account events with their actor.',
      inputSchema: { type: 'object', properties: { limit: { type: 'number' }, since: { type: 'string' } } },
    },
    cli: { command: 'audit', args: (a, flags) => ({ limit: cliNumber('limit', flags.limit, 50) }), result: (r) => r.events },
    http: {
      method: 'GET', path: '/api/audit',
      args: (a, body, q) => ({ limit: boundedLimit(q.get('limit'), 100), offset: nonNegativeInteger('offset', q.get('offset')) }),
      result: (r) => r.events,
    },
    run: (w, a) => ({ events: w.listAudit(defined({ limit: a.limit ?? undefined, since: a.since ?? null, offset: a.offset })) }),
  },
  {
    name: 'registry.report',
    engine: ['registryReport'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: REGISTRY_TOOL,
    action: 'report',
    toolDefault: true,
    cli: { command: 'registry', sub: 'report', default: true },
    http: { method: 'GET', path: '/api/registry' },
    run: (w) => w.registryReport(),
  },
  {
    name: 'registry.rebuild',
    engine: ['rebuildRegistry'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: REGISTRY_TOOL,
    action: 'rebuild',
    cli: { command: 'registry', sub: 'rebuild' },
    http: { method: 'POST', path: '/api/registry/rebuild' },
    run: (w) => w.rebuildRegistry(),
  },
  {
    name: 'relation.map',
    engine: ['relationMapMmd'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_relation_map',
      description: 'The workspace relation map as a mermaid diagram: every table, relation and automation.',
      inputSchema: { type: 'object', properties: {} },
    },
    cli: { command: 'map', result: (r) => r.mermaid },
    http: { method: 'GET', path: '/api/relation-map.mmd', result: (r) => r.mermaid },
    run: (w) => ({ mermaid: w.relationMapMmd() }),
  },
  {
    name: 'entity.restore',
    engine: ['restoreEntity'],
    writes: 'entity', minRole: 'editor', annotations: EDIT,
    tool: {
      name: 'weave_restore_entity',
      description: 'Restore a soft-deleted entity from the trash, links intact.',
      inputSchema: { type: 'object', properties: { entity: { type: 'string' } }, required: ['entity'] },
    },
    cli: { command: 'restore', positional: ['entity'], args: (a, flags, { entityRef }) => ({ entity: entityRef(a.entity, flags.db) }) },
    http: { method: 'POST', path: '/api/entities/:entity/restore' },
    run: (w, a) => w.restoreEntity(a.entity),
  },
  {
    name: 'entity.state',
    engine: ['setState', 'touching', 'affectedBy'],
    writes: 'entity', minRole: 'editor', annotations: EDIT,
    tool: {
      name: 'weave_set_state',
      description: 'Move an entity to a workflow state (multistate field).',
      inputSchema: { type: 'object', properties: { entity: { type: 'string' }, field: { type: 'string' }, state: { type: 'string' } }, required: ['entity', 'field', 'state'] },
    },
    toolResult: withoutAffected,
    cli: { command: 'state', positional: ['entity', 'field'], rest: 'state', args: (a, flags, { entityRef }) => ({ entity: entityRef(a.entity, flags.db), field: a.field, state: a.state.join(' ') }), result: withoutAffected },
    http: { method: 'POST', path: '/api/entities/:entity/state' },
    run: (w, a, ctx) => {
      const { touched } = w.touching(() => w.setState(a.entity, a.field, a.state, zoned(ctx)));
      return { ...w.readEntity(a.entity, zoned(ctx)), affected: w.affectedBy(a.entity, touched) };
    },
  },
  {
    name: 'entity.link',
    engine: ['link', 'touching', 'affectedBy'],
    writes: 'entity', minRole: 'editor', annotations: EDIT,
    tool: {
      name: 'weave_link',
      description: 'Link entities through a relation field (bidirectional; inverse side updates automatically).',
      inputSchema: { type: 'object', properties: { entity: { type: 'string' }, field: { type: 'string' }, targets: { type: 'array', items: { type: 'string' } } }, required: ['entity', 'field', 'targets'] },
    },
    toolResult: withoutAffected,
    cli: { command: 'link', positional: ['entity', 'field'], rest: 'targets', use: (flags) => (flags.unlink ? 'entity.unlink' : null), args: linkArgs, result: withoutAffected },
    http: { method: 'POST', path: '/api/entities/:entity/link', args: linkBody },
    run: (w, a, ctx) => {
      const { touched } = w.touching(() => w.link(a.entity, a.field, a.targets));
      return { ...heldInTrash(w.readEntity(a.entity, { viewerZone: ctx?.viewerZone })), affected: w.affectedBy(a.entity, touched) };
    },
  },
  {
    name: 'entity.unlink',
    engine: ['unlink', 'touching', 'affectedBy'],
    writes: 'entity', minRole: 'editor', annotations: EDIT,
    tool: {
      name: 'weave_unlink',
      description: 'Remove entities from a relation field, leaving both entities in place. targets takes ids, names, or "#publicId"; the inverse field on the other table follows.',
      inputSchema: { type: 'object', properties: { entity: { type: 'string' }, field: { type: 'string' }, targets: { type: 'array', items: { type: 'string' } } }, required: ['entity', 'field', 'targets'] },
    },
    toolResult: withoutAffected,
    cli: { command: 'unlink', positional: ['entity', 'field'], rest: 'targets', args: linkArgs, result: withoutAffected },
    http: { method: 'POST', path: '/api/entities/:entity/unlink', args: linkBody },
    run: (w, a, ctx) => {
      const { touched } = w.touching(() => w.unlink(a.entity, a.field, a.targets));
      return { ...w.readEntity(a.entity, { viewerZone: ctx?.viewerZone }), affected: w.affectedBy(a.entity, touched) };
    },
  },
  {
    name: 'entity.create',
    engine: ['createEntity', 'fillCheck'],
    writes: 'entity', minRole: 'editor', annotations: ADD,
    tool: {
      name: 'weave_create_entity',
      description: 'Create an entity. values maps field names to values; relation fields accept entity names, ids, or "#publicId".',
      inputSchema: {
        type: 'object',
        properties: {
          db: { type: 'string' },
          name: { type: 'string' },
          values: { type: 'object' },
          doc: { type: 'string', description: 'Initial markdown for the default document field' },
          docs: { type: 'object', description: 'Initial markdown per document field name, e.g. {"Description": "...", "Spec": "..."}' },
        },
        required: ['db'],
      },
    },
    cli: { command: 'create', positional: ['db', 'name'], args: (a, flags, { json }) => ({ db: a.db, input: { name: a.name, values: json('values') ?? {}, doc: flags.doc === true ? '' : flags.doc } }) },
    http: { method: 'POST', path: '/api/tables/:db/entities', status: 201, args: (a, body) => ({ db: a.db, input: body }) },
    run: (w, a, ctx) => {
      const { dedupe, ...input } = a.input ?? { name: a.name, values: a.values, doc: a.doc, docs: a.docs };
      if (dedupe != null && typeof dedupe !== 'boolean') throw new WeaveError('dedupe takes true or false', 'invalid');
      if (dedupe) refuseDuplicate(w, a.db, input, ctx);
      const { values, name, doc, docs, ...flat } = input;
      const hints = fillGate(ctx, recordMisses(w, a.db, { ...flat, ...(values ?? {}) }, { docs, doc, name, create: true }));
      const made = w.createEntity(a.db, input, zoned(ctx));
      if (ctx?.door === 'mcp') noteAgentRead(w, ctx, made.id, w.documentFields(w.state.tables[made.dbId]));
      return hinted(withSecret(w, made.id, ctx), hints);
    },
  },
  {
    name: 'entity.read',
    engine: ['readEntity', 'getEntity', 'listEntities'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_get_entity',
      description: 'Read one entity in full: all field values (including computed lookups/rollups/formulas), document markdown, comments, activity.',
      inputSchema: { type: 'object', properties: { entity: { type: 'string', description: 'Entity id or "Table#publicId"' } }, required: ['entity'] },
    },
    cli: { command: 'get', positional: ['entity'], args: (a, flags, { entityRef }) => ({ entity: entityRef(a.entity, flags.db) }) },
    http: { method: 'GET', path: '/api/entities/:entity' },
    run: (w, a, ctx) => {
      const e = w.readEntity(a.entity, zoned(ctx));
      if (ctx?.door === 'mcp') noteAgentRead(w, ctx, e.id, w.documentFields(w.state.tables[e.dbId]));
      return e;
    },
  },
  {
    name: 'entity.update',
    engine: ['updateEntity', 'touching', 'affectedBy', 'fillCheck'],
    writes: 'entity', minRole: 'editor', annotations: EDIT,
    tool: {
      name: 'weave_update_entity',
      description: 'Update entity field values by name (writable fields only; computed fields are read-only).',
      inputSchema: { type: 'object', properties: { entity: { type: 'string' }, values: { type: 'object' } }, required: ['entity', 'values'] },
    },
    toolResult: withoutAffected,
    cli: { command: 'update', positional: ['entity'], args: (a, flags, { entityRef, json }) => ({ entity: entityRef(a.entity, flags.db), values: json('values') ?? {} }), result: withoutAffected },
    http: {
      method: 'PATCH', path: '/api/entities/:entity',
      args: (a, body) => ({ entity: a.entity, values: body?.values ?? body }),
      fail: (err, w, a, ctx) => (err?.code === 'stale' ? [412, { ...errorBody(err), entity: w.readEntity(a.entity, zoned(ctx)) }] : null),
    },
    run: (w, a, ctx) => {
      const expectedRevision = ctx?.expectedRevision ?? null;
      if (ctx?.door === 'mcp') checkAgentDocs(w, ctx, a.entity, a.values);
      const hints = fillGate(ctx, recordMisses(w, w.getEntity(a.entity).dbId, a.values ?? {}, {}));
      const { touched } = w.touching(() => w.updateEntity(a.entity, a.values, { expectedRevision, ...zoned(ctx) }));
      return hinted({ ...heldInTrash(w.readEntity(a.entity, zoned(ctx))), affected: w.affectedBy(a.entity, touched) }, hints);
    },
  },
  {
    name: 'entity.delete',
    engine: ['deleteEntity'],
    writes: 'entity', minRole: 'editor', annotations: REMOVE,
    tool: {
      name: 'weave_delete_entity',
      description: 'Delete an entity. Recoverable by default — it moves to the trash keeping its id, public id and links; edits to it are held until weave_restore_entity. Pass hard: true to purge it irreversibly (relations are unlinked cleanly).',
      inputSchema: { type: 'object', properties: { entity: { type: 'string' }, hard: { type: 'boolean' } }, required: ['entity'] },
    },
    cli: { command: 'delete', positional: ['entity'], args: (a, flags, { entityRef }) => ({ entity: entityRef(a.entity, flags.db), hard: Boolean(flags.hard) }) },
    http: { method: 'DELETE', path: '/api/entities/:entity', query: ['hard'], args: (a) => ({ entity: a.entity, hard: truthy(a.hard) }), result: (r) => ({ ok: true, ...r }) },
    run: (w, a) => w.deleteEntity(a.entity, { hard: Boolean(a.hard) }),
  },
  {
    name: 'entity.query',
    engine: ['query'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_query',
      description: [
        'Query a table. 200 rows a page, at most 2000: `total` counts every match, `nextOffset` is the next `offset` while more remain. A path may cross relations (Project.Name). Operators: =, !=, <, <=, >, >=, contains, in, is-empty, not-empty.',
        'On a date, =, != and in also take before today, today, next 7 days, later, over 30 days ago, no date.',
      ].join(' '),
      inputSchema: {
        type: 'object',
        properties: {
          db: { type: 'string', description: 'Table name, Space/Name, or id' },
          where: { description: 'Array of [path, op, value] conditions (AND), or {and:[]} or {or:[]}' },
          sort: { description: 'Array of field names or {field, dir} objects' },
          limit: { type: 'number' },
          offset: { type: 'number' },
          select: { type: 'array', items: { type: 'string' }, description: 'Field paths to return as flat rows' },
          fields: { type: 'array', items: { type: 'string' }, description: 'Only these fields (a system column name works too); shape full keeps the envelope around them, without comments, activity and files. Not with select.' },
          relations: { type: 'string', enum: ['full', 'chip'], description: 'Default chip: a relation value is { id, publicId, name }; shapes row and full send each related record\'s summary once, in chips (keyed by id). full: every record embeds its related records\' summaries.' },
          includeDeleted: { type: 'boolean', description: 'Also return soft-deleted (trashed) entities' },
          trashCount: { type: 'boolean', description: 'Also return trashCount: how many of the table\'s records are in the trash' },
          countAll: { type: 'boolean', description: 'Also return all: the table\'s undeleted records before where and search' },
          search: { type: 'string', description: 'Only the records weave_search finds here: name, publicId, text fields, documents, comments. Composes with where and sort.' },
          view: { type: 'string', description: 'A saved view (id or name): its filters AND where; its sort and search apply unless you pass yours; grouped adds groups and groupTotal.' },
          groupBy: { type: 'string', description: 'Like view, groups only: no filters or search.' },
          shape: { type: 'string', enum: ['lean', 'row', 'full'], description: 'Default lean (about 0.3 KB a row): id, publicId, name, revision and the value fields, without documents or the Chip and Card views. row: id, publicId, name, every field and the raw values that differ from their display value. full: the whole entity envelope, 2 to 25 KB a row.' },
        },
        required: ['db'],
      },
    },
    cli: {
      command: 'query', positional: ['db'],
      args: (a, flags, { json }) => ({
        db: a.db,
        options: {
          where: json('where') ?? [],
          select: csvList(flags.select),
          fields: csvList(flags.fields),
          relations: flags.relations ? String(flags.relations) : 'full',
          shape: flags.shape ? String(flags.shape) : 'full',
          sort: flags.sort ? [String(flags.sort)] : [],
          limit: cliNumber('limit', flags.limit),
          offset: nonNegativeInteger('--offset', flags.offset === true ? 'true' : flags.offset),
          search: flags.search ? String(flags.search) : '',
          countAll: Boolean(flags['count-all']),
          view: flags.view ? String(flags.view) : null,
          groupBy: flags['group-by'] ? String(flags['group-by']) : null,
        },
      }),
    },
    http: { method: 'POST', path: '/api/tables/:db/query', args: (a, body) => ({ db: a.db, options: { ...body, limit: body?.limit == null ? QUERY_PAGE : pagedLimit(body.limit, null, { lean: Array.isArray(body.fields) }) } }) },
    run: (w, a, ctx) => (a.options ? w.query(a.db, { ...sorted(a.options), viewerZone: ctx?.viewerZone, workspace: ctx?.workspace }) : toolQuery(w, a, ctx)),
  },
  {
    name: 'entity.trash',
    engine: ['listTrash'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_trash',
      description: 'List deleted entities — one table, or the whole workspace when table is omitted.',
      inputSchema: { type: 'object', properties: { table: { type: 'string' } } },
    },
    cli: { command: 'trash', positional: ['table'], result: (r) => r.items },
    http: {
      method: 'GET', path: '/api/tables/:table/trash', also: ['/api/trash'],
      result: ({ items }, a, ctx, w) => (a.table != null ? { total: items.length, items }
        : { total: items.length, items, views: w.listViews({ trash: true }), purge: !ctx.cap || ctx.cap === 'architect' || ctx.cap === 'editor' }),
    },
    run: (w, a, ctx) => ({ items: w.listTrash(a.table ?? null, { workspace: ctx?.workspace ?? null }) }),
  },
  {
    name: 'table.stats',
    engine: ['tableStats', 'tableRollups'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_stats',
      description: [
        'Summarise every column of a table in one read: numbers get filled/empty, sum, avg, median, min, max, p25, p75, range, stdev and a 10-bin histogram (raw and dressed in the column\'s costume); selects, multiselects, workflows, checkboxes and relations get a ranked distribution;',
        'dates get earliest, latest, the span in days and counts by month; text gets the distinct count. `rollups` lists the space rollups pointed at the table with their live values.',
        '`by` groups the numeric columns on one field (with group rollups) (a multiselect record counts in every chip it wears); `where` narrows the records with the same clauses as weave_query;',
        '`field` narrows the answer to one column and the rollups over it (the record count rides with the name column). `search` narrows the records like the search of weave_query; with `where` or `search`, each rollup is rolled over the records kept.',
        'Nothing is stored; to keep a figure, add a rollup on the System/Spaces record (weave_add_field, config.via).',
      ].join(' '),
      inputSchema: { type: 'object', properties: { table: { type: 'string' }, by: { type: 'string' }, where: { type: ['array', 'object', 'null'], description: 'The same clauses as weave_query: [[path, op, value], ...] (AND) or an {and} or {or} tree' }, field: { type: 'string' }, search: { type: 'string' } }, required: ['table'] },
    },
    cli: {
      command: 'stats', positional: ['table'],
      args: (a, flags) => {
        if (!a.table) throw new Error('Usage: stats <table> [--by Field] [--where json] [--field F] [--search text]');
        return { table: a.table, by: flags.by ?? null, where: flags.where ? JSON.parse(flags.where) : null, field: flags.field ?? null, search: flags.search ?? null };
      },
    },
    http: {
      method: 'GET', path: '/api/tables/:table/stats',
      args: (a, body, q) => ({ table: a.table, by: q.get('by') || null, field: q.get('field') || null, where: whereJson(q.get('where')), search: q.get('search') || null }),
      fail: (err) => (err?.whereJson ? [400, { error: err.message }] : null),
    },
    run: (w, a) => w.tableStats(a.table, { by: a.by ?? null, where: a.where ?? null, field: a.field ?? null, search: a.search ?? null }),
  },
  {
    name: 'entity.bulk',
    engine: ['bulk', 'touching', 'affectedBy'],
    writes: 'entity', minRole: 'editor', annotations: DESTROY,
    tool: {
      name: 'weave_bulk',
      description: [
        'One write for a whole selection. op "set" writes values across every id; "link" links every id to targets through field;',
        '"move" re-creates each id in table by field name (same name, same type — unmatched fields, files and comments stay behind and are named in moved[].skipped) and trashes the original; "rollup" creates one parent (name/values) in field\'s target table (or table) and links every id to it.',
        'Each record is its own attempt: done names what landed, failed names what did not and why. Each record keeps its own undo step.',
      ].join(' '),
      inputSchema: { type: 'object', properties: {
        ids: { type: 'array', items: { type: 'string' } },
        op: { type: 'string', enum: ['set', 'link', 'move', 'rollup'] },
        values: { type: 'object', description: 'set: the values to write; rollup: the parent\'s values' },
        field: { type: 'string', description: 'link / rollup: the relation field' },
        targets: { type: 'array', items: { type: 'string' }, description: 'link: the records to link to' },
        table: { type: 'string', description: 'move: the destination; rollup: overrides the relation\'s target table' },
        name: { type: 'string', description: 'rollup: the new parent\'s name' },
      }, required: ['ids', 'op'] },
    },
    cli: {
      command: 'bulk', positional: ['op'], rest: 'refs',
      args: (a, flags, { json, entityRef }) => {
        const ids = a.refs.map((r) => entityRef(r, flags.db));
        const params = {};
        for (const n of ['field', 'table', 'name']) if (flags[n] != null && flags[n] !== true) params[n] = flags[n];
        const values = json('values');
        if (values) params.values = values;
        if (flags.targets != null) params.targets = list(flags.targets);
        return { ...params, ids, op: a.op };
      },
      result: withoutAffected,
    },
    toolResult: withoutAffected,
    http: { method: 'POST', path: '/api/bulk' },
    run: (w, a) => {
      const { ids, op, ...params } = a;
      const { result, touched } = w.touching(() => w.bulk(ids, op, params));
      return { ...result, affected: affectedAll(w, ids, touched) };
    },
  },
  {
    name: 'doc.read',
    engine: ['getDoc'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_get_doc',
      description: 'Read an entity document as markdown. Entities can carry several document fields; omit field for the default (the table\'s first document field, usually "Description").',
      inputSchema: { type: 'object', properties: { entity: { type: 'string' }, field: { type: 'string', description: 'Document field name (optional)' } }, required: ['entity'] },
    },
    cli: { command: 'doc', sub: 'get', positional: ['entity'], args: (a, flags, { entityRef }) => ({ entity: entityRef(a.entity, flags.db), field: docField(flags) }) },
    http: { method: 'GET', path: '/api/entities/:entity/doc', query: ['field'], result: (doc, a) => ({ field: a.field ?? null, doc }) },
    run: (w, a, ctx) => {
      const doc = w.getDoc(a.entity, a.field ?? null);
      if (ctx?.door === 'mcp') noteAgentRead(w, ctx, a.entity, [docFieldOf(w, a.entity, a.field ?? null)]);
      return doc;
    },
  },
  {
    name: 'doc.set',
    engine: ['setDoc', 'docBase'],
    writes: 'entity', minRole: 'editor', annotations: REMOVE,
    tool: SET_DOC_TOOL,
    action: 'replace',
    actionArg: 'mode',
    toolDefault: true,
    cli: { command: 'doc', sub: 'set', positional: ['entity'], helpFlags: ['content', 'file', 'field'], args: docWriteArgs('set'), result: docWritten },
    http: {
      method: 'PUT', path: '/api/entities/:entity/doc', query: ['field'], args: docWriteBody,
      result: (r, a, ctx, w) => ({ ok: true, base: w.docBase(a.entity, a.field ?? null), ...(r.hints ? { hints: r.hints } : {}) }),
      fail: (err, w, a, ctx) => (err?.code === 'stale' ? [412, { ...errorBody(err), entity: w.readEntity(a.entity, zoned(ctx)), base: w.docBase(a.entity, a.field ?? null) }] : null),
    },
    run: (w, a, ctx) => {
      const f = ctx?.door === 'mcp' && a.markdown != null ? docFieldOf(w, a.entity, a.field ?? null) : null;
      const hints = fillGate(ctx, docMisses(w, a.entity, a.field ?? null, a.markdown));
      try {
        w.setDoc(a.entity, a.markdown, a.field ?? null, { base: a.base ?? (f ? agentBase(w, ctx, a.entity, f, a.markdown) : null) });
      } catch (err) {
        throw f && err?.code === 'stale' ? agentStale(w, a.entity, f, a.base != null || agentRead(w, ctx, a.entity, f) != null) : err;
      }
      return hinted({ ok: true, length: w.getDoc(a.entity, a.field ?? null).length, ...(f ? { base: w.docBase(a.entity, f.id) } : {}) }, hints);
    },
  },
  {
    name: 'doc.append',
    engine: ['appendDoc'],
    writes: 'entity', minRole: 'editor', annotations: ADD,
    tool: SET_DOC_TOOL,
    action: 'append',
    actionArg: 'mode',
    cli: { command: 'doc', sub: 'append', positional: ['entity'], helpFlags: ['content', 'file', 'field'], args: docWriteArgs('append'), result: docWritten },
    http: { method: 'POST', path: '/api/entities/:entity/doc', query: ['field'], args: docWriteBody, result: docWritten },
    run: (w, a) => {
      w.appendDoc(a.entity, a.markdown, a.field ?? null);
      const text = w.getDoc(a.entity, a.field ?? null);
      return hinted({ ok: true, length: text.length }, fillGate(null, docMisses(w, a.entity, a.field ?? null, text)));
    },
  },
  {
    name: 'doc.revisions',
    engine: ['listDocRevisions', 'getDocRevision'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_doc_revisions',
      description: [
        'A document\'s version history (Feature #225). Without seq: the revisions newest first as {seq, at, actor, len} — one per editing session (writes by one actor inside ten minutes fold into one). With seq: that revision with its text. field picks a document field; omit for the default.',
      ].join(' '),
      inputSchema: { type: 'object', properties: { entity: { type: 'string' }, field: { type: 'string', description: 'Document field name (optional)' }, seq: { type: 'number', description: 'A revision seq from the list — returns its text' }, limit: { type: 'number', description: 'How many to list (default 50)' } }, required: ['entity'] },
    },
    cli: {
      command: 'doc-revisions', positional: ['entity'],
      args: (a, flags, { entityRef }) => {
        const entity = entityRef(a.entity, flags.db);
        const field = docField(flags);
        return flags.seq != null && flags.seq !== true ? { entity, field, seq: Number(flags.seq) } : { entity, field, limit: cliNumber('limit', flags.limit, 50) };
      },
    },
    http: {
      method: 'GET', path: '/api/entities/:entity/doc/revisions/:seq?',
      args: (a, body, q) => (a.seq != null ? { entity: a.entity, field: q.get('field') ?? null, seq: a.seq } : { entity: a.entity, field: q.get('field') ?? null, limit: boundedLimit(q.get('limit'), 50) }),
    },
    run: (w, a) => (a.seq != null ? w.getDocRevision(a.entity, a.field ?? null, a.seq) : w.listDocRevisions(a.entity, a.field ?? null, { limit: a.limit ?? 50 })),
  },
  {
    name: 'doc.restore',
    engine: ['restoreDocRevision'],
    writes: 'entity', minRole: 'editor', annotations: REMOVE,
    tool: {
      name: 'weave_doc_restore',
      description: 'Write a past revision back as the document\'s current text (Feature #225). An ordinary write: activity, undo and automations all see it, and the history keeps both the restored text and what it replaced.',
      inputSchema: { type: 'object', properties: { entity: { type: 'string' }, seq: { type: 'number' }, field: { type: 'string', description: 'Document field name (optional)' } }, required: ['entity', 'seq'] },
    },
    cli: {
      command: 'doc-restore', positional: ['entity'],
      args: (a, flags, { entityRef }) => {
        const entity = entityRef(a.entity, flags.db);
        const field = docField(flags);
        if (flags.seq == null || flags.seq === true) throw new WeaveError('--seq is required: a revision from doc-revisions');
        return { entity, field, seq: Number(flags.seq) };
      },
    },
    http: { method: 'POST', path: '/api/entities/:entity/doc/revisions/:seq/restore' },
    run: (w, a) => w.restoreDocRevision(a.entity, a.field ?? null, a.seq),
  },
  {
    name: 'comment.add',
    engine: ['addComment'],
    writes: 'entity', minRole: 'observer', annotations: ADD,
    tool: {
      name: 'weave_add_comment',
      description: 'Add a comment to an entity. Comments are their own thread on the entity page and ride the activity feed; delete one with weave_delete_comment.',
      inputSchema: { type: 'object', properties: { entity: { type: 'string' }, text: { type: 'string' }, author: { type: 'string' } }, required: ['entity', 'text'] },
    },
    cli: { command: 'comment', positional: ['entity'], rest: 'text', args: (a, flags, { entityRef }) => ({ entity: entityRef(a.entity, flags.db), input: { author: flags.author ?? 'cli', text: a.text.join(' ') } }) },
    http: { method: 'POST', path: '/api/entities/:entity/comments', status: 201, args: (a, body, q, ctx) => ({ entity: a.entity, input: ctx.author !== undefined ? { ...body, author: ctx.author } : body }) },
    run: (w, a, ctx) => w.addComment(a.entity, a.input ?? { author: commentAuthor(w, a, ctx), text: a.text }),
  },
  {
    name: 'comment.delete',
    engine: ['deleteComment'],
    writes: 'entity', minRole: 'editor', annotations: REMOVE,
    tool: {
      name: 'weave_delete_comment',
      description: 'Delete one comment from an entity. The comment id comes from weave_get_entity.',
      inputSchema: { type: 'object', properties: { entity: { type: 'string' }, comment: { type: 'string' } }, required: ['entity', 'comment'] },
    },
    cli: { command: 'comment', sub: 'delete', positional: ['entity', 'comment'], args: (a, flags, { entityRef }) => ({ entity: entityRef(a.entity, flags.db), comment: a.comment }) },
    http: { method: 'DELETE', path: '/api/entities/:entity/comments/:comment', result: () => ({ ok: true }) },
    owns: (w, a) => { try { return w.isActor(w.getEntity(a.entity).comments.find((c) => c.id === a.comment)?.author); } catch { return false; } },
    run: (w, a) => w.deleteComment(a.entity, a.comment),
  },
  {
    name: 'search',
    engine: ['search', 'universalSearch'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_search',
      description: [
        'Universal search across the workspace, spaces, tables, saved views, and entities (names, publicIds, text fields, documents, comments). Every result carries a stable permalink url. limit bounds entity records only; every matching workspace, space, table and view is always returned.',
      ].join(' '),
      inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] },
    },
    cli: { command: 'search', rest: 'words', args: (a, flags) => ({ query: a.words.join(' '), limit: cliNumber('limit', flags.limit, 25), [RECORDS]: true }) },
    http: {
      method: 'GET', path: '/api/search',
      args: (a, body, q) => defined({ query: q.get('q') ?? '', limit: boundedLimit(q.get('limit'), 25), tables: q.get('tables') == null ? undefined : list(q.get('tables')) }),
    },
    run: (w, a) => (a[RECORDS] ? w.search(a.query, { limit: a.limit }) : w.universalSearch(a.query, defined({ limit: a.limit ?? 25, tables: a.tables }))),
  },
  {
    name: 'undo.list',
    engine: ['listUndo'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: UNDO_TOOL,
    action: true,
    actionArg: 'list',
    cli: { command: 'undo', sub: 'list', args: (a, flags) => ({ limit: cliNumber('limit', flags.limit, 20) }), result: (r) => r.history },
    http: { method: 'GET', path: '/api/undo', args: (a, body, q) => ({ limit: boundedLimit(q.get('limit'), 20) }), result: (r) => r.history },
    run: (w, a) => ({ history: w.listUndo({ limit: a.limit == null ? 20 : Number(a.limit) }) }),
  },
  {
    name: 'undo.run',
    engine: ['undo', 'touching', 'affectedBy'],
    writes: 'entity', minRole: 'editor', annotations: DESTROY,
    tool: UNDO_TOOL,
    action: false,
    actionArg: 'list',
    toolDefault: true,
    cli: { command: 'undo', use: (flags) => (flags.list ? 'undo.list' : null), args: (a, flags) => defined({ steps: flags.steps, expect: flags.expect == null ? undefined : list(flags.expect) }), result: withoutAffected },
    toolResult: withoutAffected,
    http: { method: 'POST', path: '/api/undo' },
    run: (w, a) => {
      const { result, touched } = w.touching(() => w.undo({ steps: Math.max(1, Number(a.steps ?? 1)), expect: a.expect ?? null }));
      return { ...result, affected: affectedAll(w, [], touched) };
    },
  },
  {
    name: 'json.export',
    engine: ['exportJSON'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_export_json',
      description: 'The whole workspace as JSON — the human-readable interchange format, and the backup to take before a destructive apply. Attachment bytes are left out unless blobs is true; `weave export` always carries them.',
      inputSchema: { type: 'object', properties: { blobs: { type: 'boolean' } } },
    },
    cli: {
      command: 'export', args: () => ({ blobs: true }),
      result: (r, flags, { write }) => {
        const dump = JSON.stringify(r, null, 1);
        if (!flags.out) return dump;
        write(flags.out, dump);
        return { ok: true, path: flags.out };
      },
    },
    http: { method: 'GET', path: '/api/export', args: () => ({ blobs: true }) },
    run: (w, a) => w.exportJSON({ blobs: a.blobs === true }),
  },
  {
    name: 'json.import',
    engine: ['importJSON'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    tool: {
      name: 'weave_import_json',
      description: 'Replace the workspace with a JSON export. Destructive: everything not in the document is gone. The result names every file that arrived without its bytes (missing).',
      inputSchema: { type: 'object', properties: { state: { type: 'object' } }, required: ['state'] },
    },
    cli: {
      command: 'import', helpFlags: ['file'],
      args: (a, flags, { file }) => {
        if (!flags.file) throw new WeaveError('import needs --file');
        return { state: JSON.parse(file(flags.file)) };
      },
    },
    http: { method: 'POST', path: '/api/import', args: (a, body) => ({ state: body }) },
    run: (w, a, ctx) => ({ ok: true, ...w.importJSON(a.state, { remote: ['mcp', 'http'].includes(ctx?.door) }) }),
  },
  {
    name: 'view.list',
    engine: ['listViews'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: VIEWS_TOOL,
    action: 'list',
    cli: { command: 'view', sub: 'list', default: true, args: (a, flags) => ({ trash: Boolean(flags.trash) }), result: (r) => r.views },
    http: { method: 'GET', path: '/api/views', query: ['trash'], args: (a) => ({ trash: truthy(a.trash) }), result: (r) => r.views },
    run: (w, a) => ({ views: w.listViews({ trash: Boolean(a.trash) }) }),
  },
  {
    name: 'view.get',
    engine: ['resolveView', 'getView'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: VIEWS_TOOL,
    action: 'get',
    cli: { command: 'view', sub: 'get', positional: ['view'] },
    http: { method: 'GET', path: '/api/views/:view' },
    run: (w, a) => w.resolveView(a.view),
  },
  {
    name: 'view.create',
    engine: ['createView'],
    writes: 'entity', minRole: 'editor', annotations: ADD,
    tool: VIEWS_TOOL,
    action: 'create',
    cli: { command: 'view', sub: 'create', positional: ['name'], args: (a, flags, { json }) => ({ name: a.name, blocks: json('blocks') ?? [] }) },
    http: { method: 'POST', path: '/api/views', status: 201, args: (a, body) => ({ input: body ?? {} }) },
    run: (w, a) => w.createView(a.input ?? { name: a.name, blocks: a.blocks ?? [] }),
  },
  {
    name: 'view.delete',
    engine: ['deleteView'],
    writes: 'entity', minRole: 'editor', annotations: REMOVE,
    tool: VIEWS_TOOL,
    action: 'delete',
    cli: { command: 'view', sub: 'delete', positional: ['view'], args: (a, flags) => ({ view: a.view, hard: Boolean(flags.hard) }) },
    http: { method: 'DELETE', path: '/api/views/:view', query: ['hard'], args: (a) => ({ view: a.view, hard: truthy(a.hard) }) },
    run: (w, a) => w.deleteView(a.view, { hard: Boolean(a.hard) }),
  },
  {
    name: 'view.restore',
    engine: ['restoreView'],
    writes: 'entity', minRole: 'editor', annotations: EDIT,
    tool: VIEWS_TOOL,
    action: 'restore',
    cli: { command: 'view', sub: 'restore', positional: ['view'] },
    http: { method: 'POST', path: '/api/views/:view/restore' },
    run: (w, a) => w.restoreView(a.view),
  },
  {
    name: 'view.share',
    engine: ['shareView'],
    writes: 'entity', minRole: 'architect', annotations: ADD,
    tool: VIEWS_TOOL,
    action: 'share',
    cli: { command: 'view', sub: 'share', positional: ['view'] },
    http: { method: 'POST', path: '/api/views/:view/share', status: 201 },
    run: (w, a) => w.shareView(a.view),
  },
  {
    name: 'view.unshare',
    engine: ['unshareView'],
    writes: 'entity', minRole: 'architect', annotations: REMOVE,
    tool: VIEWS_TOOL,
    action: 'unshare',
    cli: { command: 'view', sub: 'unshare', positional: ['view'] },
    http: { method: 'DELETE', path: '/api/views/:view/share' },
    run: (w, a) => w.unshareView(a.view),
  },
  {
    name: 'share.list',
    engine: ['listShares'],
    writes: 'none', minRole: 'architect', annotations: READ,
    tool: SHARES_TOOL,
    action: 'list',
    cli: {
      command: 'share', sub: 'list', default: true,
      args: (a, flags) => ({ kind: typeof flags.kind === 'string' ? flags.kind : null, id: typeof flags.id === 'string' ? flags.id : null, includeInactive: Boolean(flags['include-inactive']) }),
      result: (r) => r.shares,
    },
    http: {
      method: 'GET', path: '/api/shares',
      args: (a, body, q) => ({ kind: q.get('kind'), id: q.get('id'), includeInactive: q.get('includeInactive') === '1' }),
      result: (r, a, ctx) => r.shares.map(ctx.shareLink),
    },
    run: (w, a) => ({ shares: w.listShares({ kind: a.kind ?? null, id: a.id ?? null, includeInactive: Boolean(a.includeInactive) }) }),
  },
  {
    name: 'share.mint',
    engine: ['mintShare'],
    writes: 'entity', minRole: 'architect', annotations: ADD,
    tool: SHARES_TOOL,
    action: 'mint',
    cli: {
      command: 'share', sub: 'mint', positional: ['kind', 'id'],
      args: (a, flags, { json }) => ({
        input: {
          scope: a.kind === 'entities' ? { kind: a.kind, ids: json('ids') } : { kind: a.kind, id: a.kind === 'workspace' ? null : a.id }, mode: flags.mode ?? 'read', visibility: flags.private ? 'private' : 'public',
          formId: flags.form, expiry: flags.expiry,
          label: typeof flags.label === 'string' ? flags.label : '', expiresAt: typeof flags.expires === 'string' ? flags.expires : null,
        },
      }),
    },
    http: { method: 'POST', path: '/api/shares', status: 201, args: (a, body) => ({ input: body ?? {} }), result: linked },
    run: (w, a) => w.mintShare(a.input ?? { scope: a.kind === 'entities' ? { kind: a.kind, ids: a.ids } : { kind: a.kind, id: a.id }, mode: a.mode, visibility: a.visibility, label: a.label, expiry: a.expiry, expiresAt: a.expiresAt, formId: a.formId }),
  },
  {
    name: 'share.renew',
    engine: ['renewShare'],
    writes: 'entity', minRole: 'architect', annotations: ADD,
    tool: SHARES_TOOL,
    action: 'renew',
    cli: { command: 'share', sub: 'renew', positional: ['share'] },
    http: { method: 'POST', path: '/api/shares/:share/renew', result: linked },
    run: (w, a) => w.renewShare(a.share),
  },
  {
    name: 'share.revoke',
    engine: ['revokeShare'],
    writes: 'entity', minRole: 'architect', annotations: REMOVE,
    tool: SHARES_TOOL,
    action: 'revoke',
    cli: { command: 'share', sub: 'revoke', positional: ['share'] },
    http: { method: 'DELETE', path: '/api/shares/:share', result: linked },
    run: (w, a) => w.revokeShare(a.share),
  },
  {
    name: 'share.update',
    engine: ['updateShare'],
    writes: 'entity', minRole: 'architect', annotations: EDIT,
    tool: SHARES_TOOL,
    action: 'update',
    cli: { command: 'share', sub: 'update', positional: ['share'], args: sharePatchFlags },
    http: { method: 'PATCH', path: '/api/shares/:share', args: (a, body) => ({ share: a.share, patch: body ?? {} }), result: linked },
    run: (w, a) => w.updateShare(a.share, a.patch ?? sharePatch(a)),
  },
  {
    name: 'share.regenerate',
    engine: ['regenerateShare'],
    writes: 'entity', minRole: 'architect', annotations: DESTROY,
    tool: SHARES_TOOL,
    action: 'regenerate',
    cli: { command: 'share', sub: 'regenerate', positional: ['share'], args: sharePatchFlags },
    http: { method: 'POST', path: '/api/shares/:share/regenerate', args: (a, body) => ({ share: a.share, patch: body ?? {} }), result: linked },
    run: (w, a) => w.regenerateShare(a.share, a.patch ?? sharePatch(a)),
  },
  {
    name: 'file.attach',
    engine: ['attachFile', 'attachToField'],
    writes: 'entity', minRole: 'editor', annotations: ADD,
    tool: {
      name: 'weave_attach_file',
      description: [
        'Attach a file to a record, optionally to an attachments field. For local files over HTTP, send prepare:true and size (bytes), without contentBase64: returns a one-use PUT URL and headers, valid ten minutes.',
        'Send the raw file bytes from a local script using those headers; no separate editor token or base64 in context is needed. Each transfer attempt consumes its grant, even on failure. Grants expire on server restart; prepare again if refused.',
        'Stdio and small inline files can use contentBase64.',
      ].join(' '),
      inputSchema: {
        type: 'object',
        properties: { entity: { type: 'string' }, field: { type: 'string' }, name: { type: 'string' }, mime: { type: 'string' }, contentBase64: { type: 'string' }, prepare: { type: 'boolean' }, size: { type: 'integer', minimum: 0, maximum: 10485760 } },
        required: ['entity', 'name'],
      },
    },
    cli: {
      command: 'file', sub: 'attach', default: true, positional: ['entity'], helpFlags: ['path', 'field', 'mime'],
      args: (a, flags, { entityRef, bytes }) => {
        if (!flags.path) throw new WeaveError('file attach needs --path');
        return { entity: entityRef(a.entity, flags.db), field: flags.field || null, [UPLOAD]: { name: flags.path.split('/').pop(), mime: flags.mime ?? 'application/octet-stream', bytes: bytes(flags.path).toString('base64') } };
      },
    },
    http: {
      method: 'POST', path: '/api/entities/:entity/files', also: ['/api/entities/:entity/fields/:field/files'], status: 201,
      args: (a, body) => ({ entity: a.entity, field: a.field ?? null, [UPLOAD]: { name: body.name, mime: body.mime, bytes: a.field == null ? body.contentBase64 : body.bytes ?? body.contentBase64, preview: previewInput(body.preview) } }),
    },
    run: (w, a, ctx) => {
      if (a[UPLOAD] === undefined && a.prepare === true) {
        if (!ctx?.caller?.prepareUpload) throw new Error('Prepare uploads over the authenticated HTTP MCP endpoint; stdio callers can use the file attach CLI.');
        return ctx.caller.prepareUpload(a);
      }
      const file = a[UPLOAD] ?? mcpUpload(a);
      return a.field == null ? w.attachFile(a.entity, file) : w.attachToField(a.entity, a.field, file);
    },
  },
  {
    name: 'file.read',
    engine: ['readFile'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: FILES_TOOL,
    action: 'read',
    cli: {
      command: 'file', sub: 'read', positional: ['file'], raw: (flags) => !flags.out,
      result: ({ meta, bytes }, flags, { write }) => {
        if (!flags.out) return Buffer.from(bytes);
        write(flags.out, Buffer.from(bytes));
        return { ...meta, path: flags.out };
      },
    },
    http: { method: 'GET', path: '/api/files/:file', serve: (a, ctx) => ctx.serveFile(a.file) },
    run: (w, a) => w.readFile(a.file),
    toolResult: ({ meta, bytes }) => ({ ...meta, contentBase64: Buffer.from(bytes).toString('base64') }),
  },
  {
    name: 'file.delete',
    engine: ['deleteFile'],
    writes: 'entity', minRole: 'editor', annotations: REMOVE,
    tool: FILES_TOOL,
    action: 'delete',
    cli: { command: 'file', sub: 'delete', positional: ['entity', 'file'], args: (a, flags, { entityRef }) => ({ entity: entityRef(a.entity, flags.db), file: a.file }) },
    http: {
      method: 'DELETE', path: '/api/entities/:entity/files/:file',
      result: (r, a) => {
        if (!r.deleted) throw new WeaveError(`No file '${a.file}' on this record`, 'not-found');
        return r;
      },
    },
    run: (w, a) => w.deleteFile(a.entity, a.file),
  },
  {
    name: 'vocabulary',
    engine: [],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_vocabulary',
      description: [
        'Every closed set a configuration value comes from, and what each choice looks like on screen: field types with how they render and which config keys they take, the option color palette, the icon names, number/date formats, document kinds, relation cardinalities,',
        'workflow state categories, rollup aggregates, system columns, view kinds, the column-width rules, and formulaFunctions — every formula function with its signature, group, doc and an example. Read this before configuring a table.',
        'Name every section you need in one call (sections:["icons","optionColors"]); query searches the icon names by name, category and synonym ("wallet, bank" searches both).',
      ].join(' '),
      inputSchema: { type: 'object', properties: { sections: { type: 'array', items: { type: 'string' } }, section: { type: 'string' }, query: { type: 'string' } } },
    },
    cli: { command: 'vocabulary', rest: 'words', args: (a) => ({ section: a.words[0], query: a.words.slice(1).join(' '), invalid: true }) },
    http: { method: 'GET', path: '/api/vocabulary', args: (a, body, q) => ({ section: q.get('section'), query: q.get('query'), invalid: true }) },
    run: (w, a) => {
      try {
        return vocabularyView(a.sections ?? a.section, a.query);
      } catch (e) {
        if (a.invalid) throw new WeaveError(e.message, 'invalid');
        throw e;
      }
    },
  },
  {
    name: 'share.current',
    engine: [],
    writes: 'none', minRole: 'observer', annotations: READ,
    via: { tool: 'weave_shares', cli: 'share.list' },
    http: { method: 'GET', path: '/api/share' },
    run: (w, a, ctx) => {
      if (!ctx?.share) throw new WeaveError('No share token on this request: send Authorization: Bearer wvs_…', 'not-found');
      const { token, url, ...grant } = ctx.share;
      return grant;
    },
  },
  {
    name: 'template.list',
    engine: ['listTemplates'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_template_list',
      description: [
        'The template spaces of this workspace: the live spaces marked template: true (weave_update_space marks one, or the Template box on its System/Spaces record). Each is a space: id, name, description, icon.',
        'Also starters: the built-in starter workspaces (id, title, blurb, and grows, a note on how one is meant to grow). starter: <id> answers {starter, spec}, a spec dated this month to pass to weave_build.',
      ].join(' '),
      inputSchema: { type: 'object', properties: { starter: { type: 'string' } } },
    },
    cli: { command: 'template', sub: 'list', default: true },
    http: { method: 'GET', path: '/api/templates' },
    run: (w, a, ctx) => {
      if (ctx?.door !== 'mcp') return w.listTemplates();
      return a.starter != null ? Starters.forAgent(a.starter) : { templates: w.listTemplates(), starters: Starters.catalog() };
    },
  },
  {
    name: 'template.use',
    engine: ['useTemplate'],
    writes: 'none', minRole: 'observer', annotations: ADD,
    tool: {
      name: 'weave_template_use',
      description: [
        'Copy a template space\'s schema, never its records, into another workspace of this hub: its tables, fields with their config, option colours and icons, workflow states, views, field order, hidden fields, filters, sort, the term, the icons and the space rollups over its tables.',
        'space: the template space (name or id). workspace: the target, a name as the hub lists it. name: the new space\'s name, the template\'s by default; a name the target already holds is refused.',
        'A relation to a table outside the space is left out and named in `skipped`, with every lookup, rollup and formula that reads through it. Needs an architect on the target. Answers {space, workspace, url, plan, skipped}.',
        'Over HTTP only: a stdio server holds one workspace, so there use the CLI, weave template use <space> --into <other.db>.',
      ].join(' '),
      inputSchema: {
        type: 'object',
        properties: { space: { type: 'string' }, workspace: { type: 'string' }, name: { type: 'string' } },
        required: ['space', 'workspace'],
      },
    },
    cli: {
      command: 'template', sub: 'use', positional: ['space'], helpFlags: ['into', 'name'],
      args: (a, flags) => {
        if (!a.space) throw new WeaveError('Usage: weave template use <space> --into <other.db> [--name <name>]', 'invalid');
        if (!flags.into || flags.into === true) throw new WeaveError('template use needs --into <other.db>: the workspace file to build in', 'invalid');
        return { space: a.space, into: String(flags.into), name: flags.name == null || flags.name === true ? undefined : String(flags.name) };
      },
    },
    http: { method: 'POST', path: '/api/spaces/:space/use', status: 201, args: (a, body) => ({ space: a.space, workspace: body?.workspace, name: body?.name }) },
    run: (w, a, ctx) => {
      if (a.into !== undefined) {
        const target = ctx.openInto(a.into);
        try {
          return w.useTemplate(a.space, target.weave, { name: a.name });
        } finally { target.done(); }
      }
      const use = ctx?.useTemplate ?? ctx?.caller?.useTemplate;
      if (!use) {
        throw new Error('weave_template_use copies into another workspace of a hub, and this stdio server holds one workspace. Call it over the HTTP door (POST /api/mcp, or /mcp on the hosted instance), or run weave template use <space> --into <other.db> on the CLI.');
      }
      return use({ space: a.space, workspace: a.workspace, name: a.name });
    },
  },
  {
    name: 'schema.describe',
    engine: ['describeSchema'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: {
      name: 'weave_schema',
      description: 'Describe the whole workspace: spaces, tables, fields (with types, options, workflow states, relations, lookups, rollups, formulas), and entity counts.',
      inputSchema: { type: 'object', properties: {} },
    },
    cli: {
      command: 'schema',
      result: (schema, flags, { write }) => {
        if (!flags.out) return schema;
        write(flags.out, JSON.stringify(schema, null, 2));
        return { ok: true, out: flags.out };
      },
    },
    http: { method: 'GET', path: '/api/schema' },
    run: (w) => w.describeSchema(),
  },
  {
    name: 'schema.apply',
    engine: ['applySchema'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    tool: {
      name: 'weave_apply_schema',
      description: [
        'Apply a whole schema document — the array weave_schema returns — creating, updating and (with allowDestructive) deleting spaces, tables and fields so the workspace matches it.',
        'A field whose type the document changes converts in place (a migrate-field step) for any pair weave_update_field converts, and needs allowDestructive because the conversion can lose values.',
        'dryRun returns the plan without writing; partial adds or updates only what the document names and leaves every other space alone. Everything weave_schema emits round-trips, including option colors, widths, icons, nouns, hidden columns and column order.',
        'A field key the document format does not know (a typo, or a key weave_schema never emits) fails the apply, dryRun included, naming the key and the field.',
      ].join(' '),
      inputSchema: {
        type: 'object',
        properties: { document: { type: 'array' }, dryRun: { type: 'boolean' }, allowDestructive: { type: 'boolean' }, partial: { type: 'boolean' } },
        required: ['document'],
      },
    },
    cli: {
      command: 'schema', sub: 'apply',
      args: (a, flags, { file }) => ({ document: JSON.parse(file(flags.file)), dryRun: !!flags['dry-run'], allowDestructive: !!flags['allow-destructive'], partial: !!flags.partial }),
    },
    http: { method: 'PUT', path: '/api/schema', args: (a, body) => ({ document: body?.schema ?? body, dryRun: !!body?.dryRun, allowDestructive: !!body?.allowDestructive, partial: !!body?.partial }) },
    run: (w, a) => w.applySchema(a.document, { dryRun: Boolean(a.dryRun), allowDestructive: Boolean(a.allowDestructive), partial: Boolean(a.partial) }),
    toolResult: (plan) => ({ plan }),
  },
  {
    name: 'build',
    engine: ['build'],
    writes: 'schema', minRole: 'architect', annotations: ADD,
    tool: {
      name: 'weave_build',
      description: [
        'Build in ONE call: spaces, tables, fields, relations and records. A field is {name, type, plus that type\'s weave_add_field config keys, flat}; a relation is {name, type:"relation", to:<table>, cardinality?}; lookups, rollups and formulas may read relations made in the same build.',
        'Records are values by field name; a relation value is the target record\'s Name. Re-sending the spec is safe: existing spaces, tables and same-typed fields are reused; records append; skipExistingRows:true skips Names already there. A refused icon or colour is dropped, not fatal.',
        'Returns one line: {ok, created, existing, ignored (keys dropped, with reason), errors:[{path, error}], computed:{field: its first values}}. Example spec:\n',
      ].join(' ')
      + '{"spaces":[{"name":"Budget","icon":"lucide:wallet","tables":[{"name":"Account","icon":"lucide:credit-card","fields":[{"name":"Kind","type":"select","options":[{"name":"Credit card"},{"name":"Checking"}]}],"records":[{"Name":"Amex Gold",'
      + '"Kind":"Credit card"}]},{"name":"Transaction","fields":[{"name":"Amount","type":"number","format":"currency","currency":"USD"},{"name":"Date","type":"date"},{"name":"Account","type":"relation","to":"Account","cardinality":"many-to-one"}],"records":[{"Name":"Whole Foods","Amount":142.18,'
      + '"Date":"2026-08-03","Account":"Amex Gold"}]}]}]}\n'
      + 'dryRun:true first is cheap: it checks the whole spec, returns every error with its path, and writes nothing. Any error means nothing is written. A build never renames the workspace.',
      inputSchema: {
        type: 'object',
        properties: { spec: { type: 'object', description: '{description?, spaces:[{name, icon?, description?, tables:[{name, icon?, description?, fields?, records?, fieldOrder? (leading names), hidden? (names), sort? ("Amount desc"), automations? ([{name,trigger,actions,email?}])}]}]}' }, dryRun: { type: 'boolean' }, skipExistingRows: { type: 'boolean', description: 'Skip a record whose Name the table holds (for a re-run)' } },
        required: ['spec'],
      },
    },
    cli: {
      command: 'build', rest: 'words',
      args: (a, flags, { file }) => ({ spec: JSON.parse(file(a.words[0] ?? flags.file)), dryRun: !!flags['dry-run'], skipExistingRows: !!flags['skip-existing-rows'] }),
      result: (built) => {
        if (!built.ok) process.exitCode = 1;
        return JSON.stringify(built);
      },
    },
    http: { method: 'POST', path: '/api/build', status: (built) => (built.ok ? 200 : 400) },
    toolArgs: bareSpec,
    run: (w, a, ctx) => {
      const { spec, dryRun, skipExistingRows, ...bare } = a;
      return w.build(spec ?? bare, { dryRun: Boolean(dryRun), skipExistingRows: Boolean(skipExistingRows), enforceFill: ctx?.door === 'mcp' });
    },
    toolResult: (built) => JSON.stringify(built),
  },
  {
    name: 'workspace.get',
    engine: ['getWorkspace'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: WORKSPACE_TOOL,
    action: 'get',
    toolDefault: 'absent',
    cli: { command: 'workspace', sub: 'get', default: true },
    http: {
      method: 'GET', path: '/api/workspace',
      result: (ws, a, ctx, w) => ({ ...ws, url: `/w/${ws.id}/`, schemaVersion: w.schemaVersion(), ...(ctx?.start ? { start: ctx.start } : {}) }),
    },
    run: (w) => w.getWorkspace(),
  },
  {
    name: 'workspace.update',
    engine: ['updateWorkspace', 'setRequireAuth'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: WORKSPACE_TOOL,
    action: 'update',
    cli: { command: 'workspace', sub: 'set', aliases: ['update'], args: (a, flags) => ({ patch: flagPatch(flags, ['name', 'description']) }) },
    http: {
      method: 'PATCH', path: '/api/workspace',
      args: (a, body) => ({
        patch: { name: body.name ?? null, description: body.description ?? null, linkPreview: body.linkPreview ?? null },
        ...('requireAuth' in body ? { requireAuth: !!body.requireAuth, only: Object.keys(body).length === 1 } : {}),
      }),
      result: (r) => ('id' in r ? { id: r.id, url: `/w/${r.id}/`, name: r.name, title: r.title, description: r.description, linkPreview: r.linkPreview } : r),
    },
    run: (w, a, ctx) => {
      if (a.requireAuth !== undefined) {
        w.setRequireAuth(a.requireAuth);
        if (a.only) return { requireAuth: w.state.meta.requireAuth };
      }
      const patch = a.patch ?? Object.fromEntries(['name', 'description', 'linkPreview'].filter((k) => k in a).map((k) => [k, a[k]]));
      return (ctx?.updateWorkspace ?? ctx?.caller?.updateWorkspace ?? ((p) => w.updateWorkspace(p)))(patch);
    },
  },
  {
    name: 'workspace.logo.set',
    engine: ['setWorkspaceLogo'],
    writes: 'entity', minRole: 'editor', annotations: EDIT,
    tool: WORKSPACE_TOOL,
    action: 'logo',
    cli: {
      command: 'workspace', sub: 'logo', use: logoFlagCommand, helpFlags: ['path', 'out', 'clear'],
      args: (a, flags, { bytes }) => {
        if (!flags.path) throw new WeaveError('workspace logo needs --path, --out or --clear');
        return { name: flags.path.split('/').pop(), bytes: bytes(flags.path).toString('base64') };
      },
    },
    http: { method: 'PUT', methods: ['POST'], path: '/api/workspace/logo', args: (a, body) => ({ name: body.name, contentBase64: body.contentBase64, strict: true }) },
    run: (w, a) => w.setWorkspaceLogo({ name: a.strict ? a.name : a.name ?? 'logo.png', bytes: a.contentBase64 ?? a.bytes }),
  },
  {
    name: 'workspace.logo.read',
    engine: ['getWorkspaceLogo'],
    writes: 'none', minRole: 'observer', annotations: READ,
    via: { tool: 'weave_workspace' },
    cli: {
      command: 'workspace', swap: true,
      result: (logo, flags, { write }) => {
        if (!logo) throw new WeaveError('This workspace has no logo');
        write(flags.out, Buffer.from(logo.bytes));
        return { ok: true, path: flags.out, mime: logo.meta.mime };
      },
    },
    http: { method: 'GET', path: '/api/workspace/logo', serve: (a, ctx) => ctx.serveLogo() },
    run: (w) => w.getWorkspaceLogo(),
  },
  {
    name: 'workspace.logo.clear',
    engine: ['deleteWorkspaceLogo'],
    writes: 'entity', minRole: 'editor', annotations: REMOVE,
    tool: WORKSPACE_TOOL,
    action: 'clear-logo',
    cli: { command: 'workspace', swap: true },
    http: { method: 'DELETE', path: '/api/workspace/logo', result: () => ({ ok: true }) },
    run: (w) => {
      w.deleteWorkspaceLogo();
      return { logo: false };
    },
  },
  {
    name: 'workspace.order',
    engine: ['workspaceOrder'],
    writes: 'none', minRole: 'observer', annotations: READ,
    tool: WORKSPACE_TOOL,
    action: 'order',
    cli: { command: 'workspace', sub: 'order' },
    http: { method: 'GET', path: '/api/workspaces' },
    run: (w, a, ctx) => {
      if (ctx?.workspaces) return ctx.workspaces.list();
      if (ctx?.door === 'mcp') return { workspaces: ctx.caller?.workspaceOrder ? ctx.caller.workspaceOrder() : w.workspaceOrder() };
      return ctx.withHub((hub) => hub.list({ workspace: w }));
    },
  },
  {
    name: 'workspace.move',
    engine: ['moveWorkspace'],
    writes: 'entity', minRole: 'architect', annotations: EDIT,
    tool: WORKSPACE_TOOL,
    action: 'move',
    cli: { command: 'workspace', sub: 'move', positional: ['name'], args: (a, flags) => ({ name: a.name, position: Number(flags.position) }) },
    http: {
      method: 'PATCH', path: '/api/workspaces/:ref', across: true,
      args: (a, body) => {
        if (body?.position == null) throw new WeaveError('position is required: 0 is the first place in the rail', 'invalid');
        return { name: a.ref, position: body.position };
      },
    },
    run: (w, a, ctx) => {
      if (ctx?.workspaces) return ctx.workspaces.move(a.name, a.position);
      if (ctx?.door === 'mcp') {
        const caller = ctx.caller;
        if (caller && !(Weave.roleName(caller.role) === 'architect' || !w.hasAccounts())) throw new Error('weave_workspace move needs an architect token on this workspace');
        return { workspaces: caller?.moveWorkspace ? caller.moveWorkspace(a.name, a.position) : w.moveWorkspace(a.name, a.position) };
      }
      return ctx.withHub((hub) => hub.move(a.name, a.position, { workspace: w }));
    },
  },
  {
    name: 'account.list',
    engine: ['listAccounts'],
    writes: 'none', minRole: 'architect', annotations: READ,
    tool: ACCOUNTS_TOOL,
    action: 'list',
    cli: { command: 'account', sub: 'list', default: true },
    http: { method: 'GET', path: '/api/accounts' },
    run: (w) => w.listAccounts(),
    toolResult: (accounts) => ({ accounts }),
  },
  {
    name: 'account.create',
    engine: ['createAccount'],
    writes: 'schema', minRole: 'architect', annotations: ADD,
    tool: ACCOUNTS_TOOL,
    action: 'create',
    cli: { command: 'account', sub: 'create', positional: ['name'], helpFlags: ['role'], args: (a, flags) => ({ input: { name: a.name, role: flags.role ?? 'editor' } }) },
    http: { method: 'POST', path: '/api/accounts', status: 201, args: (a, body) => ({ input: body ?? {} }) },
    run: (w, a) => w.createAccount(a.input ?? { name: a.name, role: a.role ?? 'editor', space: a.space ?? null }),
  },
  {
    name: 'account.set',
    engine: ['setAccountRole'],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: ACCOUNTS_TOOL,
    action: 'set',
    cli: { command: 'account', sub: 'set', positional: ['account'], helpFlags: ['role'], args: (a, flags) => ({ account: a.account, role: flags.role }) },
    http: { method: 'PATCH', path: '/api/accounts/:ref', args: (a, body) => ({ account: a.ref, role: body?.role }), finish: remirrored },
    run: (w, a) => w.setAccountRole(a.account ?? a.name, a.role),
  },
  {
    name: 'account.delete',
    engine: ['deleteAccount'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    tool: ACCOUNTS_TOOL,
    action: 'delete',
    cli: { command: 'account', sub: 'delete', positional: ['account'] },
    http: { method: 'DELETE', path: '/api/accounts/:rest*', args: (a) => ({ account: a.rest }), finish: remirrored },
    run: (w, a) => w.deleteAccount(a.account),
  },
  {
    name: 'account.require',
    engine: [],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    tool: ACCOUNTS_TOOL,
    action: 'require-auth',
    cli: { command: 'workspace', sub: 'require-auth', args: (a, flags) => ({ on: !flags.off }) },
    http: null,
    via: { http: 'workspace.update' },
    run: (w, a) => w.setRequireAuth(Boolean(a.on)),
  },
  {
    name: 'account.sessions',
    engine: ['listSessions'],
    writes: 'none', minRole: 'architect', annotations: READ,
    tool: ACCOUNTS_TOOL,
    action: 'sessions',
    cli: { command: 'account', sub: 'sessions', positional: ['account'] },
    http: null,
    via: { http: 'none: sessions have no HTTP list' },
    run: (w, a) => w.listSessions(a.account ?? a.name),
    toolResult: (sessions) => ({ sessions }),
  },
  {
    name: 'account.revoke',
    engine: ['revokeSession'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    tool: ACCOUNTS_TOOL,
    action: 'revoke-session',
    cli: {
      command: 'account', sub: 'revoke-session', positional: ['account'], helpFlags: ['all', 'id'],
      args: (a, flags) => {
        if (!flags.all && (flags.id == null || flags.id === true)) throw new WeaveError('account revoke-session needs --all or --id <session id>', 'invalid');
        return { account: a.account, all: Boolean(flags.all), session: flags.all ? null : String(flags.id) };
      },
    },
    http: null,
    via: { http: 'none: the browser session routes are DELETE /api/auth/sessions/:ref' },
    run: (w, a) => w.revokeSession(a.account ?? a.name, { id: a.session ?? null, all: Boolean(a.all) }),
  },
  {
    name: 'account.link',
    engine: ['linkIdentity'],
    writes: 'schema', minRole: 'architect', annotations: ADD,
    tool: ACCOUNTS_TOOL,
    action: 'link-identity',
    cli: { command: 'account', sub: 'link', positional: ['account'], helpFlags: ['issuer'], args: identityArgs('link') },
    http: { method: 'POST', path: '/api/accounts/:ref/identities', status: 201, args: (a, body, q, ctx) => ({ account: a.ref, issuer: body?.issuer ?? ctx?.issuer, email: body?.email }) },
    run: (w, a, ctx) => {
      const made = w.linkIdentity(a.account ?? a.name, { issuer: a.issuer ?? (ctx?.door === 'mcp' ? process.env.WEAVE_OIDC_ISSUER : undefined), email: a.email });
      return { ...made, url: inviteUrl(ctx.origin, made.code) };
    },
  },
  {
    name: 'account.unlink',
    engine: ['unlinkIdentity'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    tool: ACCOUNTS_TOOL,
    action: 'unlink-identity',
    cli: { command: 'account', sub: 'unlink', positional: ['account'], helpFlags: ['issuer', 'subject'], args: identityArgs('unlink') },
    http: { method: 'DELETE', path: '/api/accounts/:ref/identities', args: (a, body, q) => ({ account: a.ref, issuer: q.get('issuer') ?? null, subject: q.get('subject') }) },
    run: (w, a) => w.unlinkIdentity(a.account ?? a.name, { issuer: a.issuer ?? null, subject: a.subject }),
  },
  {
    name: 'invite.create',
    engine: ['inviteMember'],
    writes: 'schema', minRole: 'architect', annotations: ADD,
    tool: ACCOUNTS_TOOL,
    action: 'invite',
    cli: {
      command: 'invite', helpFlags: ['issuer', 'role'],
      args: (a, flags) => {
        const issuer = flags.issuer ?? trimmed(process.env.WEAVE_OIDC_ISSUER);
        if (!issuer) throw new WeaveError('invite needs --issuer <url>, or WEAVE_OIDC_ISSUER set', 'invalid');
        return { email: a.words[0], role: flags.role ?? 'editor', issuer };
      },
      rest: 'words',
    },
    http: {
      method: 'POST', path: '/api/invites', status: 201,
      args: (a, body, q, ctx) => ({ email: body?.email, role: body?.role ?? 'editor', issuer: body?.issuer ?? ctx?.issuer }),
      finish: (data, ctx) => ctx.mailInvite(data),
    },
    run: (w, a, ctx) => {
      const made = w.inviteMember({ email: a.email, role: a.role ?? 'editor', issuer: a.issuer ?? (ctx?.door === 'mcp' ? process.env.WEAVE_OIDC_ISSUER : undefined) });
      return { ...made, url: inviteUrl(ctx.origin, made.code) };
    },
  },
  {
    name: 'invite.list',
    engine: ['listInvites'],
    writes: 'none', minRole: 'architect', annotations: READ,
    tool: ACCOUNTS_TOOL,
    action: 'invites',
    cli: { command: 'invite', sub: 'list' },
    http: { method: 'GET', path: '/api/invites' },
    run: (w) => w.listInvites(),
    toolResult: (invites) => ({ invites }),
  },
  {
    name: 'invite.revoke',
    engine: ['revokeInvite'],
    writes: 'schema', minRole: 'architect', annotations: REMOVE,
    tool: ACCOUNTS_TOOL,
    action: 'revoke-invite',
    cli: { command: 'invite', sub: 'revoke', positional: ['invite'] },
    http: { method: 'DELETE', path: '/api/invites/:ref', args: (a) => ({ invite: a.ref }) },
    run: (w, a) => w.revokeInvite(a.invite ?? a.id),
  },
  {
    name: 'workspace.preview',
    engine: [],
    writes: 'schema', minRole: 'architect', annotations: EDIT,
    via: { tool: 'weave_workspace', http: 'workspace.update' },
    cli: { command: 'workspace', sub: 'link-preview', args: (a, flags) => ({ on: !flags.off }) },
    http: null,
    run: (w, a) => ({ linkPreview: w.updateWorkspace({ linkPreview: a.on }).linkPreview }),
  },
  {
    name: 'workspace.leave',
    engine: [],
    writes: 'none', minRole: 'observer', annotations: REMOVE,
    via: { tool: 'weave_workspace', http: 'none: POST /api/workspace/leave answers a signed-in member' },
    cli: { command: 'workspace', sub: 'leave', args: (a, flags, { actor }) => ({ account: flags.account ?? actor }) },
    http: null,
    run: (w, a) => leaveWorkspace(w, a.account),
  },
];

const camel = (flag) => flag.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

export const BY_TOOL = new Map(COMMANDS.filter((c) => c.tool && c.action === undefined).map((c) => [c.tool.name, c]));
export const BY_CLI = new Map(COMMANDS.filter((c) => c.cli && !c.cli.swap).flatMap((c) => [c.cli.sub, ...(c.cli.aliases ?? [])].map((sub) => [`${c.cli.command} ${sub ?? ''}`.trim(), c])));
const DEFAULT_CLI = new Map(COMMANDS.filter((c) => c.cli?.default && !c.cli.swap).map((c) => [c.cli.command, c]));

export const FAMILIES = new Map();
for (const c of COMMANDS.filter((x) => x.action !== undefined)) {
  if (!FAMILIES.has(c.tool.name)) FAMILIES.set(c.tool.name, { tool: c.tool, noun: c.tool.name.replace(/^weave_/, ''), commands: [] });
  FAMILIES.get(c.tool.name).commands.push(c);
}
for (const { tool, commands } of FAMILIES.values()) {
  const action = tool.inputSchema?.properties?.action;
  if (!action || !commands.every((c) => (c.actionArg ?? 'action') === 'action')) continue;
  action.enum = commands.filter((c) => !c.toolRefusal && typeof c.action === 'string').map((c) => c.action);
}

export const registeredTool = (name) => BY_TOOL.has(name) || FAMILIES.has(name);

export function toolDefinition(name) {
  const tool = BY_TOOL.get(name)?.tool ?? FAMILIES.get(name)?.tool;
  if (!tool) throw new Error(`No registry command for the tool ${name}`);
  return tool;
}

export function toolCommand(name, args = {}) {
  const single = BY_TOOL.get(name);
  const swap = single?.toolUse?.(args);
  if (swap) return COMMANDS.find((c) => c.name === swap);
  if (single) return single;
  const family = FAMILIES.get(name);
  if (!family) return null;
  const picked = (c) => (typeof c.action === 'boolean' ? Boolean(args[c.actionArg]) : args[c.actionArg ?? 'action']);
  const hit = family.commands.find((c) => c.action === picked(c)) ?? family.commands.find((c) => (c.toolDefault === 'absent' ? args[c.actionArg ?? 'action'] == null : c.toolDefault));
  if (hit?.toolRefusal) throw new Error(hit.toolRefusal);
  if (hit) return hit;
  const offered = family.commands.filter((c) => !c.toolRefusal).map((c) => c.action);
  throw new Error(`Unknown ${family.noun} action '${args.action}' (${offered.join(', ')})`);
}

const CLI_ALIASES = { db: 'table' };

export function cliCommand(given, sub) {
  const command = CLI_ALIASES[given] ?? given;
  const named = sub == null ? null : BY_CLI.get(`${command} ${sub}`);
  if (named) return named;
  const bare = BY_CLI.get(command);
  if (bare && !bare.cli.sub) return bare;
  const fallback = DEFAULT_CLI.get(command) ?? null;
  return sub == null || fallback?.cli.default === 'positional' ? fallback : null;
}

export function cliMiss(given, sub) {
  const command = CLI_ALIASES[given] ?? given;
  if (!DEFAULT_CLI.has(command)) return null;
  const subs = COMMANDS.filter((c) => c.cli?.command === command && !c.cli.swap).map((c) => c.cli.sub);
  return new WeaveError(`Unknown ${command} subcommand '${sub}'. Try: ${subs.join(', ')}`);
}

const cliRest = (cmd, args) => (cmd.cli.sub && args[0] === cmd.cli.sub ? args.slice(1) : args);

function cliArgs(cmd, positional, flags, helpers) {
  const a = {};
  cmd.cli.positional?.forEach((k, i) => { if (positional[i] !== undefined) a[k] = positional[i]; });
  if (cmd.cli.rest) a[cmd.cli.rest] = positional.slice(cmd.cli.positional?.length ?? 0);
  for (const f of cmd.cli.flags ?? []) if (flags[f] !== undefined) a[camel(f)] = flags[f];
  return cmd.cli.args ? cmd.cli.args(a, flags, helpers) : a;
}

export function cliRun(given, w, args, flags, helpers) {
  const swap = given.cli.use?.(flags);
  const cmd = swap ? COMMANDS.find((c) => c.name === swap) : given;
  const result = cmd.run(w, cliArgs(cmd, cliRest(given, args), flags, helpers), helpers);
  return cmd.cli.result ? cmd.cli.result(result, flags, helpers) : result;
}

export const httpPaths = (c) => (c.http ? [c.http.path, ...(c.http.also ?? [])] : []);

const ROUTES = COMMANDS.filter((c) => c.http).flatMap((c) => [c.http.method, ...(c.http.methods ?? [])].flatMap((method) => httpPaths(c).map((path) => {
  const keys = [];
  const src = path.replace(/\//g, '\\/').replace(/\./g, '\\.').replace(/(\\\/)?:([a-z]+)(\*?)(\??)/gi, (_, slash, k, rest, optional) => {
    keys.push(k);
    const group = `${slash ?? ''}${rest ? '(.+)' : '([^/]+)'}`;
    return optional ? `(?:${group})?` : group;
  });
  return { cmd: c, method, re: new RegExp(`^${src}$`), keys };
}))).sort((x, y) => x.re.source.includes('(.+)') - y.re.source.includes('(.+)'));

const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

export function matchRoute(method, path) {
  for (const r of ROUTES) {
    if (r.method !== method) continue;
    const m = r.re.exec(path);
    if (m) return { cmd: r.cmd, params: Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]).filter(([, v]) => v !== undefined).map(([k, v]) => [k, decode(v)])) };
  }
  return null;
}

function httpArgs(hit, body, searchParams, ctx = {}) {
  const a = { ...(body && typeof body === 'object' && !Array.isArray(body) ? body : {}) };
  for (const q of hit.cmd.http.query ?? []) if (searchParams.has(q)) a[q] = searchParams.get(q);
  Object.assign(a, hit.params);
  return hit.cmd.http.args ? hit.cmd.http.args(a, body, searchParams, ctx) : a;
}

const statusOf = (status, result, a) => (typeof status === 'function' ? status(result, a) : status ?? 200);

export function httpReply(w, hit, body, searchParams, ctx = {}) {
  const headers = hit.cmd.http.type ? { 'Content-Type': hit.cmd.http.type } : {};
  let a;
  try {
    a = httpArgs(hit, body, searchParams, ctx);
    const run = () => w.inZone(ctx.viewerZone, () => hit.cmd.run(w, a, ctx));
    const result = ctx.required === 'off' ? w.waivingRequired(run) : run();
    return { status: statusOf(hit.cmd.http.status, result, a), data: hit.cmd.http.result ? hit.cmd.http.result(result, a, ctx, w) : result, headers };
  } catch (err) {
    const failed = hit.cmd.http.fail?.(err, w, a, ctx);
    if (!failed) throw err;
    return { status: failed[0], data: failed[1], headers };
  }
}

const kebab = (s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const lead = (text) => {
  const first = String(text ?? '').replace(/\s+/g, ' ').trim().split(/(?<=\.)\s/)[0].replace(/\.$/, '');
  return first.length > 100 ? `${first.slice(0, 99).trimEnd()}…` : first;
};
const toolUses = (c) => COMMANDS.filter((x) => x.cli && !x.cli.swap && x.tool?.name === c.tool?.name).length;
const cliFlags = (c) => c.cli.helpFlags ?? c.cli.flags
  ?? (toolUses(c) > 1 ? [] : Object.keys(c.tool?.inputSchema?.properties ?? {}).filter((k) => !['verbose', 'action'].includes(k) && !(c.cli.positional ?? []).includes(k) && k !== c.cli.rest).map(kebab));
const cliSynopsis = (c) => [
  c.cli.command, c.cli.sub,
  ...(c.cli.positional ?? []).map((p) => `<${p}>`),
  ...(c.cli.rest ? [`<${c.cli.rest}...>`] : []),
  ...cliFlags(c).map((f) => `[--${f}]`),
].filter(Boolean).join(' ');
const cliEntries = (command) => COMMANDS.filter((c) => c.cli && !c.cli.swap && (command == null || c.cli.command === (CLI_ALIASES[command] ?? command)));
export function cliHelp(command = null) {
  const rows = cliEntries(command).map((c) => ({ synopsis: cliSynopsis(c), about: [c.cli.note ?? lead(c.tool?.description)].filter(Boolean) }));
  if (!rows.length) return null;
  return rows.map((r) => [`  ${r.synopsis}`, ...r.about.map((l) => `      ${l}`)].join('\n')).join('\n');
}
