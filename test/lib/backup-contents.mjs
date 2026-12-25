import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const BACKUP_LEAVES_OUT = {
  'keystore.key': /^keystore\.key$/,
  '<workspace>.db-wal': /^[^/]+\.db-wal$/,
  '<workspace>.db-shm': /^[^/]+\.db-shm$/,
  'files/<id>.<uuid>.tmp': /^files\/.+\.tmp$/,
};

const leftOut = (name) => Object.values(BACKUP_LEAVES_OUT).some((p) => p.test(name));
const quoted = (name) => `"${name.replace(/"/g, '""')}"`;

function readDatabase(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const objects = db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name = 'changes', name").all();
    const out = { definitions: Object.fromEntries(objects.map((o) => [`${o.type} ${o.name}`, o.sql])) };
    for (const { name } of objects.filter((o) => o.type === 'table')) {
      const key = db.prepare(`PRAGMA table_info(${quoted(name)})`).all().filter((c) => c.pk).map((c) => c.name);
      out[name] = Object.fromEntries(db.prepare(`SELECT * FROM ${quoted(name)}`).all().map((r, i) => [key.map((c) => r[c]).join(' ') || i, { ...r }]));
    }
    return out;
  } finally { db.close(); }
}

export function backupContents(dataDir) {
  const files = join(dataDir, 'files');
  const names = [
    ...readdirSync(dataDir, { withFileTypes: true }).filter((e) => e.name !== 'files').map((e) => e.name),
    ...(existsSync(files) ? readdirSync(files).map((n) => `files/${n}`) : []),
  ].filter((n) => !leftOut(n)).sort();
  return Object.fromEntries(names.map((n) => [n, n.endsWith('.db') ? readDatabase(join(dataDir, n)) : readFileSync(join(dataDir, n))]));
}

const isObject = (v) => v !== null && typeof v === 'object';
const has = (o, k) => Object.hasOwn(o, k);

function unpacked(text) {
  try {
    const v = JSON.parse(text);
    return isObject(v) ? v : null;
  } catch { return null; }
}

function show(v, at = 0) {
  if (Buffer.isBuffer(v)) return at < v.length ? `0x${v.subarray(at, at + 1).toString('hex')}` : 'end of file';
  return typeof v === 'string' ? JSON.stringify(v.slice(Math.max(0, at - 20), at + 40)) : JSON.stringify(v).slice(0, 80);
}

function changedAt(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
}

function walk(a, b, path) {
  if (Object.is(a, b)) return null;
  if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) {
    if (a.equals(b)) return null;
    const at = changedAt(a, b);
    return { path: [...path, `byte ${at}`], was: show(a, at), now: show(b, at) };
  }
  if (typeof a === 'string' && typeof b === 'string') {
    const [x, y] = [unpacked(a), unpacked(b)];
    const inside = x && y ? walk(x, y, path) : null;
    if (inside) return inside;
    const at = changedAt(a, b);
    return { path, was: show(a, at), now: show(b, at) };
  }
  if (isObject(a) && isObject(b) && Array.isArray(a) === Array.isArray(b) && !Buffer.isBuffer(a) && !Buffer.isBuffer(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = has(a, k) && has(b, k) ? walk(a[k], b[k], [...path, k]) : { path: [...path, k], was: has(a, k) ? 'present' : 'missing', now: has(b, k) ? 'present' : 'missing' };
      if (found) return found;
    }
    return null;
  }
  return { path, was: show(a), now: show(b) };
}

function labels(contents) {
  const out = new Map();
  const visit = (v) => {
    if (!isObject(v) || Buffer.isBuffer(v)) return;
    if (typeof v.id === 'string' && typeof v.name === 'string') out.set(v.id, v.name);
    Object.values(v).forEach(visit);
  };
  for (const db of Object.values(contents).filter((c) => !Buffer.isBuffer(c))) {
    const parsed = (table) => Object.values(db[table] ?? {}).map((r) => JSON.parse(r.json));
    const tables = new Map(parsed('tables').map((t) => [t.id, t]));
    for (const row of [...parsed('weave_meta'), ...parsed('spaces'), ...tables.values(), ...parsed('automations'), ...parsed('entities')]) visit(row);
    for (const e of parsed('entities')) out.set(e.id, e.values?.[tables.get(e.dbId)?.nameFieldId] ?? e.id);
  }
  return out;
}

export function firstDifference(source, restored) {
  const found = walk(source, restored, []);
  if (!found) return null;
  const names = labels(source);
  return `${found.path.map((p) => names.get(p) ?? p.replace(/^files\/(.+)$/, (all, id) => (names.has(id) ? `files/${names.get(id)}` : all))).join(' > ')}: was ${found.was}, now ${found.now}`;
}
