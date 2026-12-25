import { Weave } from '../../src/engine.js';

export const T = (iso) => new Date(iso);
export const STATES = [
  { name: 'Open', category: 'not-started', default: true },
  { name: 'Doing', category: 'in-progress' },
  { name: 'Done', category: 'done' },
  { name: 'Canceled', category: 'canceled' },
];

export function make({ path = null, at = '2026-12-24T15:00:00Z', table = 'Tasks', states = STATES } = {}) {
  const w = new Weave({ path });
  w.now = () => T(at);
  if (!w.findTable(`Home/${table}`)) {
    if (!w.findSpace('Home')) w.createSpace({ name: 'Home' });
    w.createTable({ space: 'Home', name: table });
    w.addField(table, { name: 'Due Date', type: 'date' });
    w.addField(table, { name: 'State', type: 'workflow', config: { states } });
  }
  return w;
}

export const turnOn = (w, table = 'Tasks', repeats = { zone: 'UTC' }) => w.updateTable(table, { repeats });
export const add = (w, name, due = null, values = {}, table = 'Tasks') => w.createEntity(table, { name, values: { ...(due ? { 'Due Date': due } : {}), ...values } });
export const tick = (w, iso) => w.runRepeats({ now: T(iso) });
export const rows = (w, id, table = 'Tasks') => w.listEntities(w.getTable(table).id)
  .filter((e) => !id || e.series?.id === id)
  .map((e) => ({ id: e.id, due: w.readEntity(e.id).raw['Due Date'], state: w.readEntity(e.id).fields.State, on: e.series?.on ?? null, name: w.entityName(e) }));
export const dues = (w, id, table) => rows(w, id, table).map((r) => r.due);
