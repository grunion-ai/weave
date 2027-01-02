import { readFileSync, readdirSync, existsSync, statSync, accessSync, constants, writeFileSync, renameSync, mkdirSync, rmSync, openSync, readSync, linkSync, fsyncSync, closeSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { uuid } from './ids.js';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {}

function requireSqlite() {
  if (!DatabaseSync) {
    throw new WeaveError(
      `weave requires Node >= 22.16 — node:sqlite is missing in ${process.version}. `
      + 'Upgrade Node (24 LTS recommended) and retry.', 'invalid');
  }
  return DatabaseSync;
}

export class WeaveError extends Error {
  constructor(message, code = 'weave-error') {
    super(message);
    this.code = code;
  }
}

export async function streamToFileDurable(source, path, max) {
  mkdirSync(dirname(path), { recursive: true });
  const handle = await open(path, 'w');
  let size = 0;
  try {
    for await (const chunk of source) {
      size += chunk.length;
      if (size > max) throw new WeaveError(`Body too large: ${max} bytes at most`, 'too-large');
      await handle.write(chunk);
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
  return size;
}

const REAL_FS = { mkdirSync, writeFileSync, linkSync, renameSync, rmSync, openSync, fsyncSync, closeSync };

function landDurable(path, stage, io, kind = '') {
  const fs = { ...REAL_FS, ...io.fs };
  const platform = io.platform ?? process.platform;
  fs.mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${uuid()}${kind}.tmp`;
  try {
    stage(fs, temporary);
    fs.renameSync(temporary, path);
    if (platform !== 'win32') {
      const directory = fs.openSync(dirname(path), 'r');
      try {
        fs.fsyncSync(directory);
      } finally {
        fs.closeSync(directory);
      }
    }
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function writeFileDurable(path, bytes, options = {}, io = {}) {
  landDurable(path, (fs, temporary) => fs.writeFileSync(temporary, bytes, { ...options, flush: true }), io);
}

export function linkFileDurable(from, path, io = {}) {
  landDurable(path, (fs, temporary) => fs.linkSync(from, temporary), io, '.link');
}

const COMPARE_CHUNK = 64 * 1024;

export function sameBytes(path, other) {
  const open = [];
  const chunks = (source) => {
    if (Buffer.isBuffer(source)) return (at) => source.subarray(at, at + COMPARE_CHUNK);
    const fd = openSync(source, 'r');
    open.push(fd);
    const chunk = Buffer.alloc(COMPARE_CHUNK);
    return (at) => {
      let held = 0;
      for (let n; held < COMPARE_CHUNK && (n = readSync(fd, chunk, held, COMPARE_CHUNK - held, at + held)) > 0;) held += n;
      return chunk.subarray(0, held);
    };
  };
  try {
    const left = chunks(path), right = chunks(other);
    for (let at = 0; ; at += COMPARE_CHUNK) {
      const a = left(at), b = right(at);
      if (!a.equals(b)) return false;
      if (a.length < COMPARE_CHUNK) return true;
    }
  } finally {
    for (const fd of open) closeSync(fd);
  }
}

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS weave_meta (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS spaces (id TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tables (id TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY, db_id TEXT NOT NULL, public_id INTEGER,
  updated_at TEXT, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_entities_db ON entities(db_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_entities_pid ON entities(db_id, public_id);
CREATE TABLE IF NOT EXISTS automations (id TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL,
  actor TEXT, action TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS undo_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, json TEXT NOT NULL, actor TEXT);
CREATE TABLE IF NOT EXISTS doc_revisions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, entity_id TEXT NOT NULL, field_id TEXT NOT NULL,
  at TEXT NOT NULL, actor TEXT, text TEXT NOT NULL, len INTEGER NOT NULL, restored_from INTEGER);
CREATE INDEX IF NOT EXISTS idx_doc_revisions ON doc_revisions(entity_id, field_id, seq);
CREATE TABLE IF NOT EXISTS file_storage (file_id TEXT PRIMARY KEY, at TEXT NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY, entity_id TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS changes_on_insert AFTER INSERT ON entities BEGIN INSERT INTO changes (entity_id) VALUES (new.id); END;
CREATE TRIGGER IF NOT EXISTS changes_on_update AFTER UPDATE ON entities BEGIN INSERT INTO changes (entity_id) VALUES (new.id); END;
CREATE TRIGGER IF NOT EXISTS changes_on_delete AFTER DELETE ON entities BEGIN INSERT INTO changes (entity_id) VALUES (old.id); END;
`;

const LOAD = {
  spaces: 'SELECT id, json FROM spaces',
  tables: 'SELECT id, json FROM tables',
  automations: "SELECT id, json FROM automations ORDER BY json_extract(json, '$.seq') IS NULL, json_extract(json, '$.seq'), rowid",
};

const UNDO_CAP = 200;
export const DOC_REVISION_CAP = 200;
export const JOURNAL_CAP = 1000;

function addRestoredFrom(exec) {
  try { exec('ALTER TABLE doc_revisions ADD COLUMN restored_from INTEGER'); }
  catch (err) { if (!/duplicate column/i.test(err.message)) throw err; }
}

function undoByActor(db) {
  if (!db.prepare("SELECT 1 FROM pragma_table_info('undo_log') WHERE name = 'actor'").get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('ALTER TABLE undo_log ADD COLUMN actor TEXT');
      db.exec("UPDATE undo_log SET actor = json_extract(json, '$.actor')");
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_undo_actor ON undo_log(actor, seq)');
}

function uniquePublicIds(db) {
  const index = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_entities_pid'").get();
  if (/UNIQUE/i.test(index?.sql ?? '')) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const dupes = db.prepare(`SELECT e.id, e.db_id, e.public_id FROM entities e
      WHERE e.public_id IS NOT NULL AND EXISTS (SELECT 1 FROM entities o
        WHERE o.db_id = e.db_id AND o.public_id = e.public_id AND o.rowid < e.rowid)
      ORDER BY e.rowid`).all();
    const top = db.prepare('SELECT MAX(public_id) AS n FROM entities WHERE db_id = ?');
    const move = db.prepare("UPDATE entities SET public_id = ?, json = json_set(json, '$.publicId', ?) WHERE id = ?");
    const counter = db.prepare(`UPDATE tables SET json = json_set(json, '$.publicIdCounter', ?)
      WHERE id = ? AND COALESCE(json_extract(json, '$.publicIdCounter'), 0) < ?`);
    const tableName = db.prepare("SELECT json_extract(json, '$.name') AS name FROM tables WHERE id = ?");
    const audit = db.prepare("INSERT INTO audit_log (at, actor, action, detail) VALUES (?, NULL, 'public-id-renumbered', ?)");
    const at = new Date().toISOString();
    for (const { id, db_id, public_id } of dupes) {
      const next = (top.get(db_id).n ?? 0) + 1;
      move.run(next, next, id);
      counter.run(next, db_id, next);
      audit.run(at, JSON.stringify({ table: tableName.get(db_id)?.name ?? null, tableId: db_id, entity: id, from: public_id, to: next }));
    }
    db.exec('DROP INDEX IF EXISTS idx_entities_pid');
    db.exec('CREATE UNIQUE INDEX idx_entities_pid ON entities(db_id, public_id)');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function claimPublicIds(db, tables, entities, ids) {
  const holder = db.prepare('SELECT id FROM entities WHERE db_id = ? AND public_id = ?');
  const top = db.prepare('SELECT MAX(public_id) AS n FROM entities WHERE db_id = ?');
  const claimed = new Map();
  let moved = 0;
  for (const id of ids) {
    const e = entities[id];
    if (!e || e.publicId == null) continue;
    if (!claimed.has(e.dbId)) claimed.set(e.dbId, new Set());
    const mine = claimed.get(e.dbId);
    const held = holder.get(e.dbId, e.publicId)?.id;
    const leaving = held && ids.has(held) && entities[held] === undefined;
    const table = tables[e.dbId];
    const stored = top.get(e.dbId).n ?? 0;
    if ((held && held !== id && !leaving) || mine.has(e.publicId)) {
      e.publicId = Math.max(stored, table?.publicIdCounter ?? 0, ...mine) + 1;
      moved++;
    }
    mine.add(e.publicId);
    if (table) table.publicIdCounter = Math.max(table.publicIdCounter ?? 0, stored, e.publicId);
  }
  return moved;
}

function isWorkspaceShape(data) {
  return data && typeof data === 'object' && data.meta && (data.tables != null || data.databases != null);
}

const seqOf = (state) => state.meta?.activitySeq ?? 0;

const sameRow = (a, b) => a?.seq === b?.seq && a?.id === b?.id;

const WAL_SWITCH_MS = 5000;

export const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

function walMode(db) {
  const until = Date.now() + WAL_SWITCH_MS;
  for (;;) {
    try { return db.exec('PRAGMA journal_mode = WAL'); } catch (err) {
      if (!/database is locked/.test(err.message) || Date.now() > until) throw err;
      sleepSync(10);
    }
  }
}

export class Store {
  #db = null;
  #dataVersion = null;
  #cache = null;
  #seen = null;
  #batch = false;
  #counted = 0;

  constructor(path = null) {
    this.legacyJsonPath = null;
    if (path && path.endsWith('.json')) {
      this.legacyJsonPath = path;
      path = path.slice(0, -5) + '.db';
    }
    this.path = path;
  }

  load() {
    if (!this.path) return null;
    if (existsSync(this.path)) return this.#open();
    let legacyState = null;
    if (this.legacyJsonPath && existsSync(this.legacyJsonPath)) {
      try {
        legacyState = JSON.parse(readFileSync(this.legacyJsonPath, 'utf8'));
      } catch {
        throw new WeaveError(`'${this.legacyJsonPath}' is not valid JSON`, 'invalid');
      }
      if (!isWorkspaceShape(legacyState)) {
        throw new WeaveError(`'${this.legacyJsonPath}' is not a Weave workspace file`, 'invalid');
      }
    }
    const state = this.#open();
    if (legacyState && !state) {
      this.save(legacyState, { all: true });
      return this.#loadState();
    }
    return state;
  }

  #openFailure(err) {
    const dir = dirname(this.path);
    try {
      accessSync(dir, constants.W_OK);
    } catch {
      const who = typeof process.getuid === 'function' ? ` as uid ${process.getuid()}` : '';
      const missing = !existsSync(dir);
      return `the data directory '${dir}' is ${missing ? 'missing' : 'not writable'}${who}, `
        + `so weave cannot open '${this.path}' (${err.message}). `
        + (missing
          ? 'Create it, or mount the volume there, and give it to the user weave runs as.'
          : 'Give it to the user weave runs as, or on Railway set RAILWAY_RUN_UID=0 on the service and redeploy.');
    }
    return `'${this.path}' is not a SQLite database (${err.message})`;
  }

  #open() {
    requireSqlite();
    const existed = existsSync(this.path);
    let db;
    try {
      db = new DatabaseSync(this.path);
      db.exec('PRAGMA busy_timeout = 5000');
      walMode(db);
      db.exec('PRAGMA synchronous = FULL');
      db.exec('PRAGMA temp_store = MEMORY');
    } catch (err) {
      throw new WeaveError(this.#openFailure(err), 'invalid');
    }
    if (existed) {
      const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
      if (names.length && !names.includes('weave_meta')) {
        db.close();
        throw new WeaveError(`'${this.path}' is a SQLite database but not a Weave workspace`, 'invalid');
      }
    }
    db.exec(SCHEMA);
    addRestoredFrom((q) => db.exec(q));
    undoByActor(db);
    uniquePublicIds(db);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'entities_fts'").get()) db.exec('DROP TABLE entities_fts');
    this.#db = db;
    this.#dataVersion = this.#pragmaDataVersion();
    return this.#loadState();
  }

  #journalTop() {
    return this.#db.prepare('SELECT seq, entity_id AS id FROM changes ORDER BY seq DESC LIMIT 1').get() ?? null;
  }

  #snapshot(read) {
    const db = this.#db;
    if (db.isTransaction) return read();
    db.exec('BEGIN');
    try {
      return read();
    } finally {
      db.exec('COMMIT');
    }
  }

  #applyJournal(state) {
    const db = this.#db;
    const seen = this.#seen;
    const top = this.#journalTop();
    const anchored = seen ? db.prepare('SELECT entity_id AS id FROM changes WHERE seq = ?').get(seen.seq)?.id === seen.id : !top;
    const metaRow = anchored && db.prepare('SELECT json FROM weave_meta WHERE id = 1').get();
    if (!metaRow) return null;
    const { spaces, tables, entities, automations, ...rest } = state;
    const next = { ...(metaRow.json === this.#cache.meta ? rest : JSON.parse(metaRow.json)) };
    const cache = { meta: metaRow.json };
    for (const [key, held = {}] of [['spaces', spaces], ['tables', tables], ['automations', automations]]) {
      const was = this.#cache[key];
      const now = new Map(db.prepare(LOAD[key]).all().map((r) => [r.id, r.json]));
      next[key] = {};
      for (const [id, json] of now) {
        if (was.get(id) !== json) next[key][id] = JSON.parse(json);
        else if (Object.hasOwn(held, id)) next[key][id] = held[id];
      }
      for (const id of Object.keys(held)) if (!now.has(id) && !was.has(id)) next[key][id] = held[id];
      cache[key] = now;
    }
    next.entities = { ...entities };
    const changed = seen ? db.prepare(`SELECT c.id, e.json FROM (SELECT DISTINCT entity_id AS id FROM changes WHERE seq > ?) c
      LEFT JOIN entities e ON e.id = c.id ORDER BY e.rowid`).all(seen.seq) : [];
    for (const { id, json } of changed) {
      if (json == null) delete next.entities[id];
      else next.entities[id] = JSON.parse(json);
    }
    this.#cache = cache;
    this.#counted = seqOf(next);
    this.#seen = top;
    return next;
  }

  #loadState() {
    const db = this.#db;
    this.#seen = this.#journalTop();
    const metaRow = db.prepare('SELECT json FROM weave_meta WHERE id = 1').get();
    if (!metaRow) {
      this.#cache = { meta: null, spaces: new Map(), tables: new Map(), automations: new Map() };
      this.#counted = 0;
      return null;
    }
    const state = { ...JSON.parse(metaRow.json), spaces: {}, tables: {}, entities: {}, automations: {} };
    const cache = { meta: metaRow.json, spaces: new Map(), tables: new Map(), automations: new Map() };
    for (const key of ['spaces', 'tables', 'automations']) {
      for (const row of db.prepare(LOAD[key]).all()) {
        state[key][row.id] = JSON.parse(row.json);
        cache[key].set(row.id, row.json);
      }
    }
    for (const row of db.prepare('SELECT id, json FROM entities').all()) {
      state.entities[row.id] = JSON.parse(row.json);
    }
    this.#cache = cache;
    this.#counted = seqOf(state);
    return state;
  }

  #logs() {
    if (this.#db) return this.#db;
    if (this.path) this.#open();
    else {
      this.#db = new (requireSqlite())(':memory:');
      this.#db.exec(SCHEMA);
    }
    return this.#db;
  }

  audit(entry) {
    this.#logs().prepare('INSERT INTO audit_log (at, actor, action, detail) VALUES (?, ?, ?, ?)')
      .run(entry.at, entry.actor, entry.action, JSON.stringify(entry.detail ?? {}));
  }

  pushUndo(entry) {
    const actor = entry.actor ?? null;
    const db = this.#logs();
    db.prepare('INSERT INTO undo_log (json, actor) VALUES (?, ?)').run(JSON.stringify(entry), actor);
    db.prepare(`DELETE FROM undo_log WHERE actor IS ? AND seq <=
      (SELECT seq FROM undo_log WHERE actor IS ? ORDER BY seq DESC LIMIT 1 OFFSET ?)`).run(actor, actor, UNDO_CAP);
  }

  popUndo(actor = null) {
    const db = this.#logs();
    const row = db.prepare('SELECT seq, json FROM undo_log WHERE actor IS ? ORDER BY seq DESC LIMIT 1').get(actor);
    if (!row) return null;
    db.prepare('DELETE FROM undo_log WHERE seq = ?').run(row.seq);
    return JSON.parse(row.json);
  }

  listUndo({ limit = 20, actor = null } = {}) {
    return this.#logs().prepare('SELECT json FROM undo_log WHERE actor IS ? ORDER BY seq DESC LIMIT ?').all(actor, limit)
      .map((r) => JSON.parse(r.json));
  }

  pushDocRevision({ entityId, fieldId, at, actor = null, text, restoredFrom = null }) {
    const db = this.#logs();
    const { lastInsertRowid } = db.prepare('INSERT INTO doc_revisions (entity_id, field_id, at, actor, text, len, restored_from) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(entityId, fieldId, at, actor, text, text.length, restoredFrom);
    db.prepare(`DELETE FROM doc_revisions WHERE entity_id = ? AND field_id = ? AND seq NOT IN
      (SELECT seq FROM doc_revisions WHERE entity_id = ? AND field_id = ? ORDER BY seq DESC LIMIT ?)`)
      .run(entityId, fieldId, entityId, fieldId, DOC_REVISION_CAP);
    return { seq: Number(lastInsertRowid) };
  }

  replaceDocRevision(seq, { at, text }) {
    this.#logs().prepare('UPDATE doc_revisions SET at = ?, text = ?, len = ? WHERE seq = ?').run(at, text, text.length, seq);
  }

  listDocRevisions(entityId, fieldId, { limit = 50 } = {}) {
    return this.#logs().prepare('SELECT seq, at, actor, len, restored_from AS restoredFrom FROM doc_revisions WHERE entity_id = ? AND field_id = ? ORDER BY seq DESC LIMIT ?')
      .all(entityId, fieldId, limit);
  }

  getDocRevision(entityId, fieldId, seq) {
    return this.#logs().prepare('SELECT seq, at, actor, len, restored_from AS restoredFrom, text FROM doc_revisions WHERE seq = ? AND entity_id = ? AND field_id = ?')
      .get(seq, entityId, fieldId) ?? null;
  }

  deleteDocRevisions(entityId) {
    this.#logs().prepare('DELETE FROM doc_revisions WHERE entity_id = ?').run(entityId);
  }

  getFileStorage(fileId) {
    return this.#logs().prepare('SELECT at, json FROM file_storage WHERE file_id = ?').get(fileId) ?? null;
  }

  setFileStorage(fileId, { at, json }) {
    this.#logs().prepare('INSERT INTO file_storage (file_id, at, json) VALUES (?, ?, ?) ON CONFLICT(file_id) DO UPDATE SET at = excluded.at, json = excluded.json').run(fileId, at, json);
  }

  deleteFileStorage(fileId) {
    this.#logs().prepare('DELETE FROM file_storage WHERE file_id = ?').run(fileId);
  }

  siblingNames(blobId) {
    if (!this.path || !DatabaseSync) return false;
    const own = resolve(this.path);
    const dir = dirname(own);
    let names;
    try { names = readdirSync(dir); } catch { return true; }
    for (const n of names) {
      const p = join(dir, n);
      if (!n.endsWith('.db') || p === own) continue;
      let db;
      try {
        db = new DatabaseSync(p, { readOnly: true });
        db.exec('PRAGMA busy_timeout = 5000');
        const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
        if (tables.has('entities') && db.prepare('SELECT 1 FROM entities WHERE instr(json, ?) > 0 LIMIT 1').get(blobId)) return true;
        if (tables.has('weave_meta') && db.prepare('SELECT 1 FROM weave_meta WHERE instr(json, ?) > 0 LIMIT 1').get(blobId)) return true;
      } catch {
        return true;
      } finally {
        db?.close();
      }
    }
    return false;
  }

  auditEdits = 0;

  setAuditDetail(seq, detail) {
    this.auditEdits++;
    this.#logs().prepare('UPDATE audit_log SET detail = ? WHERE seq = ?').run(JSON.stringify(detail ?? {}), seq);
  }

  auditTop() { return this.#logs().prepare('SELECT MAX(seq) AS seq FROM audit_log').get().seq ?? 0; }

  listAudit({ limit = 100, offset = 0, actions = null, after = 0 } = {}) {
    const where = ` WHERE seq > ?${actions?.length ? ` AND action IN (${actions.map(() => '?').join(', ')})` : ''}`;
    return this.#logs().prepare(`SELECT seq, at, actor, action, detail FROM audit_log${where} ORDER BY seq DESC LIMIT ? OFFSET ?`)
      .all(after, ...(actions?.length ? actions : []), limit, offset)
      .map((r) => ({ ...r, detail: JSON.parse(r.detail ?? '{}') }));
  }

  waitForLock(ms) {
    if (this.path && this.#db) this.#db.exec(`PRAGMA busy_timeout = ${ms}`);
  }

  get batching() {
    return this.#batch;
  }

  batch(fn) {
    if (!this.path || this.#batch) return fn();
    if (!this.#db) this.#open();
    let result;
    try {
      this.#db.exec('BEGIN IMMEDIATE');
      this.#batch = true;
      this.onBegin?.();
      result = fn();
      this.#db.exec('COMMIT');
    } catch (err) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
      this.auditEdits++;
      throw this.onRollback?.(err, this.#snapshot(() => this.#loadState())) ?? err;
    } finally { this.#batch = false; }
    this.onCommit?.();
    return result;
  }

  save(state, { dirty = null, all = false } = {}) {
    if (!this.path) return;
    if (!this.#db) this.#open();
    const db = this.#db;
    let moved = 0;
    if (!this.#batch) db.exec('BEGIN IMMEDIATE');
    try {
      const synced = sameRow(this.#journalTop(), this.#seen);
      const { spaces, tables, entities, automations, ...rest } = state;
      const ids = all
        ? new Set([...Object.keys(entities), ...db.prepare('SELECT id FROM entities').all().map((r) => r.id)])
        : (dirty ?? new Set());
      moved = all ? 0 : claimPublicIds(db, tables, entities, ids);
      const metaJson = JSON.stringify(rest);
      if (metaJson !== this.#cache.meta) {
        db.prepare('INSERT INTO weave_meta (id, json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json').run(metaJson);
        this.#cache.meta = metaJson;
        this.#counted = seqOf(state);
      }
      for (const [key, collection] of [['spaces', spaces], ['tables', tables], ['automations', automations]]) {
        const cache = this.#cache[key];
        for (const [id, obj] of Object.entries(collection)) {
          const json = JSON.stringify(obj);
          if (cache.get(id) === json) continue;
          db.prepare(`INSERT INTO ${key} (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json`).run(id, json);
          cache.set(id, json);
        }
        for (const id of [...cache.keys()]) {
          if (collection[id] === undefined) {
            db.prepare(`DELETE FROM ${key} WHERE id = ?`).run(id);
            cache.delete(id);
          }
        }
      }
      const dropEntity = db.prepare('DELETE FROM entities WHERE id = ?');
      const putEntity = db.prepare(`INSERT INTO entities (id, db_id, public_id, updated_at, json) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET db_id = excluded.db_id, public_id = excluded.public_id,
        updated_at = excluded.updated_at, json = excluded.json`);
      for (const id of [...ids].sort((a, b) => (entities[a] === undefined ? 0 : 1) - (entities[b] === undefined ? 0 : 1))) {
        const e = entities[id];
        if (e === undefined) dropEntity.run(id);
        else putEntity.run(e.id, e.dbId, e.publicId ?? null, e.updatedAt ?? null, JSON.stringify(e));
      }
      const top = this.#journalTop();
      if (top) db.prepare('DELETE FROM changes WHERE seq <= ?').run(top.seq - JOURNAL_CAP);
      if (synced) this.#seen = top;
      if (!this.#batch) db.exec('COMMIT');
    } catch (err) {
      if (!this.#batch) { db.exec('ROLLBACK'); this.#loadState(); }
      throw err;
    }
    return moved;
  }

  sizeBytes() {
    if (!this.path) return null;
    let total = 0;
    for (const p of [this.path, `${this.path}-wal`, `${this.path}-shm`]) {
      try { total += statSync(p).size; } catch {}
    }
    return total;
  }

  #pragmaDataVersion() {
    return this.#db.prepare('PRAGMA data_version').get().data_version;
  }

  changedExternally() {
    if (!this.path || !this.#db) return false;
    const v = this.#pragmaDataVersion();
    const changed = v !== this.#dataVersion;
    this.#dataVersion = v;
    return changed;
  }

  seqDrift() {
    const after = this.#counted;
    const held = this.#db.prepare("SELECT json_extract(json, '$.meta.activitySeq') AS seq FROM weave_meta WHERE id = 1").get()?.seq ?? 0;
    this.#counted = Math.max(after, held);
    return { after, by: this.#counted - after };
  }

  maxPublicId(dbId) {
    if (!this.path || !this.#db) return 0;
    const row = this.#db.prepare(`SELECT MAX(COALESCE((SELECT MAX(public_id) FROM entities WHERE db_id = ?), 0),
      COALESCE((SELECT json_extract(json, '$.publicIdCounter') FROM tables WHERE id = ?), 0)) AS n`).get(dbId, dbId);
    return Number(row?.n ?? 0);
  }

  reload(state = null) {
    if (!this.path || !this.#db) return null;
    return (state && this.#snapshot(() => this.#applyJournal(state))) || this.#loadState();
  }

  close() {
    if (this.#db) {
      this.#db.close();
      this.#db = null;
    }
  }
}
