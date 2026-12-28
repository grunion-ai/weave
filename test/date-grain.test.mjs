import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';
await import('../public/date-core.js');
const core = globalThis.weaveDateCore;

const NOW = new Date(2026, 7, 26, 14, 32);

function fresh(config = {}, type = 'date') {
  const w = new Weave();
  w.now = () => NOW;
  w.createSpace({ name: 'Dev' });
  w.createTable({ space: 'Dev', name: 'T' });
  w.addField('T', { name: 'D', type, config });
  return w;
}
const fieldOf = (w) => Object.values(w.getTable('T').fields).find((f) => f.name === 'D');
const stored = (w, value) => {
  const e = w.createEntity('T', { name: 'x', values: { D: value } });
  return w.getEntity(e.id).values[fieldOf(w).id];
};
const shown = (w, value) => {
  const e = w.createEntity('T', { name: 'x', values: { D: value } });
  return w.readEntity(e.id).fields.D;
};
const both = (config, value, expected, msg) => {
  const w = fresh(config);
  assert.equal(shown(w, value), expected, `engine: ${msg ?? expected}`);
  assert.equal(core.formatDate(stored(w, value), { ...fieldOf(w).config, now: NOW, viewerZone: 'UTC' }), expected, `date-core: ${msg ?? expected}`);
};

test('grain is a contiguous run of year·month·day, stored in canonical order, omitted when full', () => {
  assert.deepEqual(fieldOf(fresh({ grain: ['day', 'month'] })).config.grain, ['month', 'day']);
  assert.deepEqual(fieldOf(fresh({ grain: ['month'] })).config.grain, ['month']);
  assert.equal(fieldOf(fresh({ grain: ['year', 'month', 'day'] })).config.grain, undefined, 'the full grain is the default and says nothing');
  assert.equal(fieldOf(fresh({})).config.grain, undefined);
  assert.throws(() => fresh({ grain: ['year', 'day'] }), /grain/i, 'a year with a day and no month is not a shape');
  assert.throws(() => fresh({ grain: ['weekday'] }), /grain/i);
  assert.throws(() => fresh({ grain: [] }), /time/i, 'no parts at all is only a field when it keeps a time');
  assert.deepEqual(fieldOf(fresh({ grain: [], time: true })).config.grain, [], 'a time-of-day field');
});

test('a grain sent as a string is refused with the shape a grain takes, never the time-of-day error', () => {
  const SHAPE = 'grain is a list of parts, e.g. ["year","month"] for a month or ["year"] for a year; parts are year, month, day';
  for (const grain of ['month', 'day', 'year', 'year-month', 'iso', 3, true]) {
    assert.throws(() => fresh({ grain, format: 'month' }), (e) => e.message === SHAPE && e.code === 'invalid', `grain ${JSON.stringify(grain)}`);
  }
  assert.throws(() => fresh({ grain: 'day', format: 'iso' }), (e) => e.message === SHAPE);
  assert.throws(() => globalThis.weaveDateGrain.normalizeGrain('month'), (e) => e.message === SHAPE, 'the pure rule says it too, so the dialog and the engine cannot differ');
  assert.deepEqual(fieldOf(fresh({ grain: ['year', 'month'], format: 'month' })).config.grain, ['year', 'month']);
  assert.deepEqual(fieldOf(fresh({ grain: { month: true, day: true } })).config.grain, ['month', 'day']);
  const w = fresh({});
  assert.throws(() => w.updateField('T', 'D', { config: { grain: 'month' } }), (e) => e.message === SHAPE);
});

test('a partial grain stores the ISO 8601 truncated form, and a fuller value is cut to it — never padded', () => {
  const ym = fresh({ grain: ['year', 'month'] });
  assert.equal(stored(ym, '2026-08'), '2026-08');
  assert.equal(stored(ym, '2026-08-15'), '2026-08', 'a full date loses its day on the way in');
  assert.equal(stored(ym, '2026-08-15T09:15'), '2026-08');
  assert.throws(() => stored(ym, '2026'), /month/i, 'a year alone cannot invent a month');
  assert.throws(() => stored(ym, '08/2026'), /date/i);

  const y = fresh({ grain: ['year'] });
  assert.equal(stored(y, '2026'), '2026');
  assert.equal(stored(y, '2026-08-15'), '2026');
  assert.equal(stored(y, 2026), '2026', 'a number is a year');

  const md = fresh({ grain: ['month', 'day'] });
  assert.equal(stored(md, '--08-15'), '--08-15');
  assert.equal(stored(md, '2026-08-15'), '--08-15', 'the year is dropped, not kept in secret');
  assert.throws(() => stored(md, '--13-01'), /month/i);
  assert.throws(() => stored(md, '--02-30'), /day/i);

  const d = fresh({ grain: ['day'] });
  assert.equal(stored(d, '---15'), '---15');
  assert.equal(stored(d, 15), '---15', 'a bare number is a day of the month');
  assert.equal(stored(d, '3'), '---03');
  assert.equal(stored(d, '2026-08-15'), '---15');
  assert.throws(() => stored(d, '---32'), /day/i);
  assert.throws(() => stored(d, '2026-08'), /day/i, 'no day to keep');

  const m = fresh({ grain: ['month'] });
  assert.equal(stored(m, '--08'), '--08');
  assert.equal(stored(m, '2026-08'), '--08');
  assert.equal(stored(m, 8), '--08');

  const t = fresh({ grain: [], time: true });
  assert.equal(stored(t, '09:15'), '09:15');
  assert.equal(stored(t, '9:15'), '09:15', 'a single-digit hour is padded, not refused');
  assert.equal(stored(t, '2026-08-15T09:15'), '09:15', 'a stamp keeps only its clock');
  assert.throws(() => stored(t, '25:00'), /time/i);
  assert.throws(() => stored(t, '2026-08-15'), /time/i, 'a day carries no clock to keep');
});

test('the full grain keeps its old lenient rule: anything Date.parse reads is accepted', () => {
  const w = fresh({});
  assert.equal(stored(w, '2026-08-21'), '2026-08-21');
  assert.equal(stored(w, '2026-08-21T14:30'), '2026-08-21T14:30');
  assert.throws(() => stored(w, 'nope'), /not a valid date/);
});

test('the full grain refuses a string with no year or no day, though Date.parse reads it (Issue #1499)', () => {
  const w = fresh({});
  for (const raw of ['12', '2026', '2026-08', 'Aug 21', '1/2']) assert.throws(() => stored(w, raw), /not a valid date/, raw);
  assert.equal(stored(w, '2026-08-21T14:30:00.000Z'), '2026-08-21T14:30:00.000Z');
  assert.equal(stored(w, 'Aug 31, 2026'), '2026-08-31');
  for (const raw of ['12345', '1234567', '20260821']) assert.throws(() => stored(w, raw), /not a valid date/, `${raw} is a run of digits, not a year (Issue #1529)`);
  assert.equal(stored(w, '2026-08-21 14:30'), '2026-08-21 14:30', 'a four-digit year beside other digits is still a year');
  const t = new Weave();
  t.createSpace({ name: 'Dev' });
  t.createTable({ space: 'Dev', name: 'T' });
  t.addField('T', { name: 'D', type: 'text' });
  const e = t.createEntity('T', { name: 'x', values: { D: '12' } });
  t.updateField('T', 'D', { type: 'date' });
  const id = Object.values(t.getTable('T').fields).find((f) => f.name === 'D').id;
  assert.equal(t.getEntity(e.id).values[id] ?? null, null);
});

test('a plain date written as text stores the ISO day it names (Issue #2058)', () => {
  const w = fresh({});
  assert.equal(stored(w, 'Dec 20, 2026'), '2026-12-20');
  assert.equal(stored(w, '12/20/2026'), '2026-12-20');
  assert.equal(stored(w, '20 Dec 2026'), '2026-12-20');
  assert.equal(stored(w, 'Thursday, December 20, 2026'), '2026-12-20');
  assert.equal(stored(w, 'Dec 20, 2026 9:30 PM'), '2026-12-20T21:30', 'a time given is kept');
  assert.equal(stored(w, '2026-12-20 9:30 PM'), '2026-12-20T21:30');
  assert.equal(stored(w, 'Sun, 20 Dec 2026 23:30:00 -0800'), '2026-12-20T23:30', 'a written offset never moves the day');
  assert.equal(stored(w, 'Sun, 20 Dec 2026 00:15:00 GMT'), '2026-12-20T00:15');
  assert.equal(stored(w, 'Mar 8, 2026 2:30 AM'), '2026-03-08T02:30', 'a wall time in a daylight-saving gap stays as written');
  assert.equal(stored(w, '2026-12-20T09:30:00Z'), '2026-12-20T09:30:00Z', 'ISO text is kept as sent');
  const range = fresh({}, 'daterange');
  assert.deepEqual(stored(range, { start: '12/20/2026', end: 'Dec 31, 2026' }), { start: '2026-12-20', end: '2026-12-31' });
});

test('three spellings of one day filter and sort as that day (Issue #2058)', () => {
  const w = fresh({});
  for (const raw of ['12/20/2026', 'Dec 20, 2026', '2026-12-20']) w.createEntity('T', { name: raw, values: { D: raw } });
  w.createEntity('T', { name: 'later', values: { D: 'Dec 21, 2026' } });
  const names = (q) => w.query('T', q).items.map((it) => it.name);
  assert.deepEqual(names({ where: [['D', '=', '2026-12-20']] }), ['12/20/2026', 'Dec 20, 2026', '2026-12-20']);
  assert.deepEqual(names({ where: [['D', '<', '2026-12-21']] }), ['12/20/2026', 'Dec 20, 2026', '2026-12-20']);
  assert.deepEqual(names({ sort: [{ field: 'D', dir: 'desc' }] })[0], 'later');
});

test('a plain date stored as text before Issue #2058 filters and sorts as its day, left as stored (Issue #2085)', () => {
  const w = fresh({});
  const id = fieldOf(w).id;
  const legacy = (name, raw) => {
    const e = w.createEntity('T', { name, values: { D: '2000-01-01' } });
    w.state.entities[e.id].values[id] = raw;
    return e.id;
  };
  for (const day of ['2026-12-19', '2026-12-20', '2026-12-21']) w.createEntity('T', { name: day, values: { D: day } });
  const text = legacy('Dec 20, 2026', 'Dec 20, 2026');
  legacy('12/20/2026 9:30 PM', '12/20/2026 9:30 PM');
  legacy('nonsense', 'not a date');
  const names = (q) => w.query('T', q).items.map((it) => it.name);
  assert.deepEqual(names({ where: [['D', '=', '2026-12-20']] }), ['2026-12-20', 'Dec 20, 2026']);
  assert.deepEqual(names({ where: [['D', '<', '2026-12-21']] }), ['2026-12-19', '2026-12-20', 'Dec 20, 2026', '12/20/2026 9:30 PM']);
  assert.deepEqual(names({ sort: [{ field: 'D', dir: 'asc' }] }), ['2026-12-19', '2026-12-20', 'Dec 20, 2026', '12/20/2026 9:30 PM', '2026-12-21', 'nonsense']);
  assert.equal(w.getEntity(text).values[id], 'Dec 20, 2026', 'the stored text is never rewritten');
});

test('today() and now() defaults resolve to the field\'s grain', () => {
  const at = (config) => {
    const w = fresh({ ...config, default: config.time ? 'now()' : 'today()' });
    const e = w.createEntity('T', { name: 'x' });
    return w.getEntity(e.id).values[fieldOf(w).id];
  };
  const today = NOW.toISOString().slice(0, 10);
  assert.equal(at({}), today);
  assert.equal(at({ grain: ['year', 'month'] }), today.slice(0, 7));
  assert.equal(at({ grain: ['year'] }), today.slice(0, 4));
  assert.equal(at({ grain: ['month', 'day'] }), '--' + today.slice(5));
  assert.equal(at({ grain: ['day'] }), '---' + today.slice(8));
  assert.match(at({ grain: [], time: true }), /^\d{2}:\d{2}$/);
});

test('formulas read the parts a partial value actually holds', () => {
  const w = new Weave();
  w.createSpace({ name: 'Dev' });
  w.createTable({ space: 'Dev', name: 'T' });
  w.addField('T', { name: 'YM', type: 'date', config: { grain: ['year', 'month'] } });
  w.addField('T', { name: 'MD', type: 'date', config: { grain: ['month', 'day'] } });
  w.addField('T', { name: 'DD', type: 'date', config: { grain: ['day'] } });
  w.addField('T', { name: 'Y', type: 'formula', config: { expression: 'year(YM)' } });
  w.addField('T', { name: 'M', type: 'formula', config: { expression: 'month(MD)' } });
  w.addField('T', { name: 'DayOf', type: 'formula', config: { expression: 'day(DD)' } });
  const e = w.createEntity('T', { name: 'x', values: { YM: '2026-08', MD: '--08-15', DD: '---15' } });
  const r = w.readEntity(e.id).fields;
  assert.equal(r.Y, 2026);
  assert.equal(r.M, 8);
  assert.equal(r.DayOf, 15);
});

test('a style that needs a part the grain never stored is refused at definition time', () => {
  assert.throws(() => fresh({ grain: ['day'], format: 'month' }), /month/i);
  assert.throws(() => fresh({ grain: ['day'], format: 'quarter' }), /month/i);
  assert.throws(() => fresh({ grain: ['day'], format: 'relative' }), /year/i);
  assert.throws(() => fresh({ grain: ['month', 'day'], format: 'relative' }), /year/i);
  assert.throws(() => fresh({ grain: ['year', 'month'], format: 'ordinal' }), /day/i);
  assert.throws(() => fresh({ grain: ['year'], format: 'month' }), /month/i);
  assert.throws(() => fresh({ grain: [], time: true, format: 'long' }), /date parts|no date/i);
  assert.throws(() => fresh({ format: 'stardate' }), /format/i, 'the enum still holds');
  assert.equal(core.legalFormats(['day']).includes('ordinal'), true);
  assert.deepEqual(core.legalFormats(['day']).filter((f) => ['month', 'quarter', 'relative'].includes(f)), []);
  assert.deepEqual(core.legalFormats([]), []);
  assert.equal(core.legalFormats(['year', 'month', 'day']).length, core.DATE_FORMATS.length);
});

test('the nine styles, on the full grain (the four shipped ones unchanged)', () => {
  both({ format: 'iso' }, '2026-08-15', '2026-08-15');
  both({ format: 'us' }, '2026-08-15', '8/15/2026');
  both({ format: 'us', pad: true }, '2026-08-15', '08/15/2026');
  both({ format: 'eu' }, '2026-08-15', '15.8.2026');
  both({ format: 'eu', pad: true }, '2026-08-15', '15.08.2026');
  both({ format: 'long' }, '2026-08-15', 'Aug 15, 2026');
  both({ format: 'short' }, '2026-08-15', 'Aug 15', 'short drops a current-year year');
  both({ format: 'short' }, '2025-12-31', 'Dec 31, 2025', 'and keeps any other');
  both({ format: 'month' }, '2026-08-15', 'August 2026');
  both({ format: 'quarter' }, '2026-08-15', 'Q3 2026');
  both({ format: 'ordinal' }, '2026-08-15', 'August 15th, 2026');
  both({ format: 'ordinal' }, '2026-08-01', 'August 1st, 2026');
  both({ format: 'ordinal' }, '2026-08-22', 'August 22nd, 2026');
  both({ format: 'ordinal' }, '2026-08-11', 'August 11th, 2026', '11th, not 11st');
  both({ format: 'relative' }, '2026-08-26', 'today');
  both({ format: 'relative' }, '2026-08-27', 'tomorrow');
  both({ format: 'relative' }, '2026-08-24', '2 days ago');
  both({ format: 'relative' }, '2026-09-09', 'in 2 weeks');
  both({ format: 'relative' }, '2026-11-20', 'in 3 months');
  both({ format: 'relative' }, '2024-03-01', '2 years ago');
});

test('a partial grain dresses only the parts it holds — even iso, which prints the parts, never the dashes', () => {
  const ym = { grain: ['year', 'month'] };
  both({ ...ym, format: 'iso' }, '2026-08', '2026-08', 'iso');
  both({ ...ym, format: 'us' }, '2026-08', '8/2026', 'card expiry, unpadded');
  both({ ...ym, format: 'us', pad: true }, '2026-08', '08/2026', 'card expiry, MM/YYYY');
  both({ ...ym, format: 'eu' }, '2026-08', '8.2026');
  both({ ...ym, format: 'long' }, '2026-08', 'Aug 2026');
  both({ ...ym, format: 'short' }, '2026-08', 'Aug', 'a monthly column in the current year');
  both({ ...ym, format: 'short' }, '2025-12', 'Dec 2025');
  both({ ...ym, format: 'month' }, '2026-08', 'August 2026');
  both({ ...ym, format: 'quarter' }, '2026-08', 'Q3 2026');
  both({ ...ym, format: 'relative' }, '2026-10', 'in 2 months');
  both({ ...ym, format: 'relative' }, '2026-08', 'this month');

  const y = { grain: ['year'] };
  both({ ...y, format: 'iso' }, '2026', '2026');
  for (const format of ['us', 'eu', 'long', 'short']) both({ ...y, format }, '2026', '2026', format);
  both({ ...y, format: 'relative' }, '2027', 'next year');

  const md = { grain: ['month', 'day'] };
  both({ ...md, format: 'iso' }, '--08-15', '08-15');
  both({ ...md, format: 'us' }, '--08-15', '8/15');
  both({ ...md, format: 'eu' }, '--08-15', '15.8.');
  both({ ...md, format: 'long' }, '--08-15', 'Aug 15', 'an anniversary');
  both({ ...md, format: 'short' }, '--08-15', 'Aug 15');
  both({ ...md, format: 'month' }, '--08-15', 'August');
  both({ ...md, format: 'quarter' }, '--08-15', 'Q3');
  both({ ...md, format: 'ordinal' }, '--08-15', 'August 15th');

  const d = { grain: ['day'] };
  both({ ...d, format: 'iso' }, '---15', '15');
  both({ ...d, format: 'us' }, '---15', '15');
  both({ ...d, format: 'eu' }, '---15', '15.');
  both({ ...d, format: 'long' }, '---15', 'the 15th', 'rent day');
  both({ ...d, format: 'short' }, '---15', 'the 15th');
  both({ ...d, format: 'ordinal' }, '---15', 'the 15th');
  both({ ...d, format: 'ordinal' }, '---03', 'the 3rd');

  const m = { grain: ['month'] };
  both({ ...m, format: 'iso' }, '--08', '08');
  both({ ...m, format: 'us' }, '--08', '8');
  both({ ...m, format: 'long' }, '--08', 'Aug');
  both({ ...m, format: 'month' }, '--08', 'August');
  both({ ...m, format: 'quarter' }, '--08', 'Q3');
});

test('a field that says nothing wears long and AM/PM — the defaults live on date-grain, once', () => {
  assert.equal(core.DEFAULT_FORMAT, 'long');
  assert.equal(core.DEFAULT_CLOCK, '12h');
  both({}, '2026-08-15', 'Aug 15, 2026', 'no format: long');
  both({ time: true }, '2026-08-15T14:32', 'Aug 15, 2026 2:32 PM', 'no clock: AM/PM');
  both({ grain: [], time: true }, '17:40', '5:40 PM', 'a time-only grain too');
  both({ grain: ['year', 'month'] }, '2026-08', 'Aug 2026', 'long on a partial grain');
  assert.equal(fieldOf(fresh({ format: 'long' })).config.format, undefined, 'long is the default and says nothing');
  assert.equal(fieldOf(fresh({ format: 'iso' })).config.format, 'iso', 'iso is a choice now, so it is stored');
  assert.equal(fieldOf(fresh({ time: true, clock: '12h' })).config.clock, undefined, '12h is the default and says nothing');
  assert.equal(fieldOf(fresh({ time: true, clock: '24h' })).config.clock, '24h', '24h is a choice now, so it is stored');
  assert.deepEqual(core.formatDateRange({ start: '2026-08-01', end: '2026-09-15' }, {}), 'Aug 1 – Sep 15, 2026', 'a range with no format folds the year like long does');
});

test('a clock is 12h unless the field says 24h; it rides every style and the time-only grain', () => {
  both({ time: true, clock: '24h' }, '2026-08-15T14:32', 'Aug 15, 2026 14:32');
  both({ time: true, clock: '24h', format: 'iso' }, '2026-08-15T14:32', '2026-08-15 14:32');
  both({ time: true, clock: '12h', format: 'iso' }, '2026-08-15T14:32', '2026-08-15 2:32 PM');
  both({ time: true, clock: '12h', format: 'long' }, '2026-08-15T09:05', 'Aug 15, 2026 9:05 AM');
  both({ time: true, clock: '12h', format: 'iso' }, '2026-08-15T00:15', '2026-08-15 12:15 AM');
  both({ time: true, clock: '12h', format: 'iso' }, '2026-08-15T12:00', '2026-08-15 12:00 PM');
  both({ grain: [], time: true, clock: '24h' }, '09:15', '09:15', 'opening time');
  both({ grain: [], time: true, clock: '12h' }, '17:40', '5:40 PM');
  assert.throws(() => fresh({ clock: '12h' }), /time/i, 'a clock without a time of day is nothing');
  assert.throws(() => fresh({ time: true, clock: '10h' }), /clock/i);
});

test('what a clock time means: floating (today\'s silent rule, now named), a fixed zone, or an instant', () => {
  assert.equal(fieldOf(fresh({ time: true, zone: 'floating' })).config.zone, undefined, 'floating is the default and says nothing');
  assert.throws(() => fresh({ zone: 'fixed', zoneName: 'America/Los_Angeles' }), /time/i, 'a zone without a time is nothing');
  assert.throws(() => fresh({ time: true, zone: 'fixed' }), /zoneName/i);
  assert.throws(() => fresh({ time: true, zone: 'fixed', zoneName: 'Mars/Olympus' }), /zone/i);
  assert.throws(() => fresh({ time: true, zone: 'sometimes' }), /zone/i);

  const iso24 = { format: 'iso', clock: '24h' };
  both({ ...iso24, time: true, zone: 'fixed', zoneName: 'America/Los_Angeles' }, '2026-08-15T09:15', '2026-08-15 09:15 PDT');
  both({ ...iso24, time: true, zone: 'fixed', zoneName: 'America/Los_Angeles' }, '2026-01-15T09:15', '2026-01-15 09:15 PST', 'the abbreviation follows the date');
  both({ time: true, zone: 'fixed', zoneName: 'Europe/Berlin', clock: '12h', format: 'long' }, '2026-08-15T17:40', 'Aug 15, 2026 5:40 PM GMT+2');

  const w = fresh({ ...iso24, time: true, zone: 'instant' });
  assert.equal(stored(w, '2026-08-15T16:15Z'), '2026-08-15T16:15Z');
  assert.equal(stored(w, '2026-08-15T09:15-07:00'), '2026-08-15T16:15Z', 'an offset is folded into UTC');
  assert.equal(stored(w, '2026-08-15T16:15'), '2026-08-15T16:15Z', 'a bare wall clock written through the API is taken as UTC');
  assert.equal(shown(w, '2026-08-15T16:15Z'), '2026-08-15 16:15 UTC', 'the engine has no reader, so it reads in UTC');
  const cfg = { ...fieldOf(w).config, now: NOW };
  assert.equal(core.formatDate('2026-08-15T16:15Z', { ...cfg, viewerZone: 'America/Los_Angeles' }), '2026-08-15 09:15 PDT');
  assert.equal(core.formatDate('2026-08-15T16:15Z', { ...cfg, viewerZone: 'Europe/Berlin' }), '2026-08-15 18:15 GMT+2');
  assert.equal(core.formatDate('2026-08-15T23:30Z', { ...cfg, viewerZone: 'Asia/Tokyo', format: 'long' }), 'Aug 16, 2026 08:30 GMT+9', 'the day follows the zone');
  assert.equal(core.toInstant('2026-08-15T09:15', 'America/Los_Angeles'), '2026-08-15T16:15Z', 'the browser folds a typed local time into UTC');
  assert.equal(core.toInstant('2026-01-15T09:15', 'America/Los_Angeles'), '2026-01-15T17:15Z', 'and respects DST');
  assert.equal(core.fromInstant('2026-08-15T16:15Z', 'America/Los_Angeles'), '2026-08-15T09:15');
});

test('a range wears the grain and costume at both ends; elapsed time is opt-in and derived, never stored', () => {
  const rng = (config) => {
    const w = fresh(config, 'daterange');
    return (value) => {
      const e = w.createEntity('T', { name: 'x', values: { D: value } });
      const engine = w.readEntity(e.id).fields.D;
      const browser = core.formatDateRange(w.getEntity(e.id).values[fieldOf(w).id], { ...fieldOf(w).config, now: NOW, viewerZone: 'UTC' });
      assert.equal(browser, engine, 'engine and date-core agree');
      return engine;
    };
  };
  assert.equal(rng({ grain: ['year', 'month'], format: 'long' })({ start: '2026-08', end: '2026-11' }), 'Aug 2026 – Nov 2026');
  assert.equal(rng({ grain: [], time: true, clock: '12h' })({ start: '09:15', end: '17:40' }), '9:15 AM – 5:40 PM', 'opening hours');
  assert.equal(rng({ grain: [], time: true, clock: '24h', elapsed: true })({ start: '09:15', end: '17:40' }), '09:15 – 17:40 · 8h 25m');
  assert.equal(rng({ grain: [], time: true, clock: '24h', elapsed: true })({ start: '22:00', end: '06:00' }), '22:00 – 06:00 · 8h', 'a night shift crosses midnight');
  assert.equal(rng({ time: true, clock: '24h', elapsed: true, format: 'short' })({ start: '2026-08-15T09:15', end: '2026-08-15T17:40' }), 'Aug 15 09:15 – Aug 15 17:40 · 8h 25m');
  assert.equal(rng({ time: true, clock: '24h', format: 'iso', elapsed: true })({ start: '2026-08-15T22:00', end: '2026-08-17T06:30' }), '2026-08-15 22:00 – 2026-08-17 06:30 · 1d 8h 30m');
  assert.equal(rng({ time: true, clock: '24h', format: 'iso' })({ start: '2026-08-15T09:15', end: '2026-08-15T17:40' }), '2026-08-15 09:15 – 2026-08-15 17:40', 'no elapsed unless asked');
  assert.throws(() => fresh({ elapsed: true }, 'daterange'), /time/i, 'elapsed needs a clock at both ends');
  assert.equal(rng({ format: 'long' })({ start: '2026-08-01', end: '2026-09-15' }), 'Aug 1 – Sep 15, 2026', 'the same-year collapse survives');
});

test('grain and costume travel through describeSchema, updateField lanes, and the definition sentence', () => {
  const w = fresh({ grain: ['year', 'month'], format: 'us', pad: true });
  const desc = () => w.describeSchema().find((sp) => sp.space === 'Dev').tables[0].fields.find((f) => f.name === 'D');
  assert.deepEqual(desc().grain, ['year', 'month']);
  assert.equal(desc().format, 'us');
  assert.equal(desc().pad, true);

  w.updateField('T', 'D', { config: { width: 140 } });
  assert.deepEqual(fieldOf(w).config.grain, ['year', 'month'], 'a width edit never clobbers the grain');
  w.updateField('T', 'D', { config: { format: 'quarter', pad: null } });
  assert.equal(fieldOf(w).config.format, 'quarter');
  assert.equal(fieldOf(w).config.pad, undefined, 'null clears a lane');
  assert.throws(() => w.updateField('T', 'D', { config: { format: 'ordinal' } }), /day/i, 'the legality rule holds on edit too');
  w.updateField('T', 'D', { config: { grain: ['year', 'month', 'day'] } });
  assert.equal(fieldOf(w).config.grain, undefined, 'widening back to the full grain drops the key');

  const t = fresh({ grain: [], time: true, clock: '24h', zone: 'fixed', zoneName: 'Europe/Berlin' });
  const td = t.describeSchema().find((sp) => sp.space === 'Dev').tables[0].fields.find((f) => f.name === 'D');
  assert.deepEqual(td.grain, []);
  assert.equal(td.clock, '24h');
  assert.equal(td.zone, 'fixed');
  assert.equal(td.zoneName, 'Europe/Berlin');

  const reg = fresh({ grain: ['day'], format: 'ordinal' });
  reg.addField('T', { name: 'Def', type: 'field', config: {} });
  const e = reg.createEntity('T', { name: 'x', values: { Def: { type: 'date', config: { grain: ['day'], format: 'ordinal' } } } });
  assert.equal(reg.readEntity(e.id).fields.Def, 'date · day · ordinal');
});

test('a schema document round-trips every grain and costume key', () => {
  const w = fresh({ grain: ['month', 'day'], format: 'ordinal' });
  w.addField('T', { name: 'At', type: 'date', config: { time: true, clock: '24h', zone: 'instant' } });
  w.addField('T', { name: 'Hours', type: 'daterange', config: { grain: [], time: true, elapsed: true } });
  const doc = w.describeSchema();
  const w2 = new Weave();
  w2.applySchema(doc);
  const f = (name) => Object.values(w2.getTable('T').fields).find((x) => x.name === name).config;
  assert.deepEqual(f('D').grain, ['month', 'day']);
  assert.equal(f('D').format, 'ordinal');
  assert.equal(f('At').clock, '24h');
  assert.equal(f('At').zone, 'instant');
  assert.deepEqual(f('Hours').grain, []);
  assert.equal(f('Hours').elapsed, true);
  assert.deepEqual(w2.applySchema(doc, { dryRun: true }), [], 'applying the same document again is a no-op');
});

const withFormula = (config) => {
  const w = fresh();
  w.addField('T', { name: 'F', type: 'formula', config: { expression: '[D]', ...config } });
  const e = w.createEntity('T', { name: 'x', values: { D: '2026-08-15' } });
  const formula = Object.values(w.getTable('T').fields).find((f) => f.name === 'F');
  return { w, e, formula, shown: () => w.readEntity(e.id).fields.F };
};
const dressed = (config, iso = '2026-08-15') => core.formatDate(iso, { ...config, now: NOW, viewerZone: 'UTC' });

test('a date formula wears its grain: month alone, year·month, the full grain', () => {
  const month = withFormula({ grain: ['month'] });
  assert.deepEqual(month.formula.config.grain, ['month'], 'addField keeps the grain on a formula');
  assert.equal(month.shown(), dressed({ grain: ['month'] }));
  assert.doesNotMatch(String(month.shown()), /2026|15/, 'month alone prints no year and no day');
  assert.equal(withFormula({ grain: ['year', 'month'], format: 'us' }).shown(), dressed({ grain: ['year', 'month'], format: 'us' }));
  const full = withFormula({ grain: ['year', 'month', 'day'] });
  assert.deepEqual(full.formula.config.grain, ['year', 'month', 'day'], 'the full grain is written down: it is the opt-in');
  assert.equal(full.shown(), dressed({}));
  assert.equal(withFormula({}).shown(), '2026-08-15', 'a formula without a grain keeps its raw ISO');
  assert.equal(month.w.readEntity(month.e.id).raw.F, '2026-08-15');
});

test('a date formula refuses a costume its grain cannot print, and a number costume beside a grain', () => {
  const w = fresh();
  assert.throws(() => w.addField('T', { name: 'F', type: 'formula', config: { expression: '[D]', grain: ['month'], format: 'ordinal' } }), /day/i);
  assert.throws(() => w.addField('T', { name: 'G', type: 'formula', config: { expression: '[D]', grain: ['month'], format: 'currency' } }));
  assert.throws(() => w.addField('T', { name: 'H', type: 'formula', config: { expression: '[D]', grain: 'month' } }), /list of parts/);
});

test('a date formula error still reads as the error', () => {
  const { w } = withFormula({ grain: ['month'] });
  w.addField('T', { name: 'Bad', type: 'formula', config: { expression: 'month("soon")', grain: ['month'] } });
  const e = w.createEntity('T', { name: 'y', values: { D: '2026-01-02' } });
  const v = w.readEntity(e.id).fields.Bad;
  assert.ok(v == null || typeof v === 'number' || /#ERR|soon/.test(String(v)), `got ${v}`);
});

test('updateField moves a formula between the date and the number costume', () => {
  const { w, shown } = withFormula({ format: 'currency' });
  w.updateField('T', 'F', { config: { grain: ['year', 'month'] } });
  const cfg = () => Object.values(w.getTable('T').fields).find((f) => f.name === 'F').config;
  assert.deepEqual(cfg().grain, ['year', 'month']);
  assert.equal(cfg().format, undefined, 'the number format goes with the number costume');
  assert.equal(shown(), dressed({ grain: ['year', 'month'] }));
  w.updateField('T', 'F', { config: { format: 'us' } });
  assert.equal(shown(), dressed({ grain: ['year', 'month'], format: 'us' }));
  w.updateField('T', 'F', { config: { width: 120 } });
  assert.deepEqual(cfg().grain, ['year', 'month'], 'a width edit keeps the grain');
  w.updateField('T', 'F', { config: { grain: null } });
  assert.equal(cfg().grain, undefined);
  assert.equal(cfg().format, undefined, 'the date format goes with the date costume');
  assert.equal(shown(), '2026-08-15');
});

test('a date formula travels through describeSchema and applySchema', () => {
  const { w } = withFormula({ grain: ['month'], format: 'short' });
  const doc = w.describeSchema();
  const desc = doc.find((sp) => sp.space === 'Dev').tables[0].fields.find((f) => f.name === 'F');
  assert.deepEqual(desc.grain, ['month']);
  assert.equal(desc.format, 'short');
  const w2 = new Weave();
  w2.applySchema(doc);
  assert.deepEqual(Object.values(w2.getTable('T').fields).find((f) => f.name === 'F').config.grain, ['month']);
  assert.deepEqual(w2.applySchema(doc, { dryRun: true }), [], 'applying the same document again is a no-op');
});
