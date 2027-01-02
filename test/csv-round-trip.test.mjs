import test from 'node:test';
import assert from 'node:assert/strict';
import { Weave } from '../src/engine.js';

function table(type, config, { zone = null } = {}) {
  const w = new Weave();
  if (zone) w.viewerZone = zone;
  w.createSpace({ name: 'Ops' });
  w.createTable({ space: 'Ops', name: 'Item' });
  w.addField('Item', { name: 'Value', type, config: structuredClone(config) });
  w.addField('Item', { name: 'Note', type: 'text' });
  return w;
}

const stored = (w) => w.query('Item', { sort: ['Name'] }).items.map((e) => w.readEntity(e.id).raw.Value);

function roundTrip(type, config, values, opts) {
  const from = table(type, config, opts);
  values.forEach((Value, i) => from.createEntity('Item', { name: `r${i}`, values: { Value: structuredClone(Value), Note: 'kept' } }));
  const csv = from.exportCSV('Item');
  const to = table(type, config, opts);
  return { csv, out: to.importCSV('Item', csv), before: stored(from), after: stored(to) };
}

const range = (start, end) => ({ start, end });
const SAME = {
  'number with separators': ['number', { separator: true }, [1234.5, -1234567.25, 6779.864, 1.234, 0.125]],
  'number with a unit': ['number', { unit: 'kg' }, [3, -4, 0]],
  'number with a unit that is a percent sign': ['number', { unit: '%' }, [25]],
  'number with a unit, separators and decimals': ['number', { unit: 'm²', separator: true, decimals: 1 }, [12345.5]],
  percent: ['number', { format: 'percent' }, [0.25, -0.07, 1.5]],
  'percent with decimals': ['number', { format: 'percent', decimals: 1 }, [0.123, 0.007]],
  'US dollars': ['number', { format: 'currency', currency: 'USD' }, [1234.5, -1234.5, 0, 1e9]],
  'accounting negatives': ['number', { format: 'currency', currency: 'USD', accounting: true }, [-1234.5, 12]],
  euros: ['number', { format: 'currency', currency: 'EUR' }, [1234.5]],
  'Swiss francs': ['number', { format: 'currency', currency: 'CHF' }, [1234.5, -2]],
  'Mexican pesos': ['number', { format: 'currency', currency: 'MXN' }, [99.99]],
  'compact below a thousand': ['number', { format: 'compact', currency: 'USD' }, [12]],
  'date, day first': ['date', { format: 'eu' }, ['2026-12-05', '2026-12-25']],
  'date, month first': ['date', { format: 'us', pad: true }, ['2026-12-05']],
  'date, ordinal': ['date', { format: 'ordinal' }, ['2026-12-05', '2027-01-22']],
  'date, a month': ['date', { grain: ['year', 'month'] }, ['2026-12']],
  'date, a day of the year': ['date', { grain: ['month', 'day'] }, ['--12-05']],
  'date with a time': ['date', { time: true, clock: '24h', format: 'eu' }, ['2026-12-05T14:30']],
  'date range': ['daterange', {}, [range('2026-12-01', '2026-12-05'), range('2026-12-30', '2027-01-02')]],
  'date range, ISO': ['daterange', { format: 'iso' }, [range('2026-12-01', '2026-12-05')]],
  'date range, day first': ['daterange', { format: 'eu' }, [range('2026-12-01', '2026-12-05')]],
  'date range with times and the span': ['daterange', { time: true, elapsed: true }, [range('2026-12-01T09:00', '2026-12-01T17:30')]],
  'date range of clock times': ['daterange', { grain: [], time: true, clock: '12h', elapsed: true }, [range('09:15', '17:40')]],
  'date range of months': ['daterange', { grain: ['year', 'month'] }, [range('2026-11', '2026-12')]],
  'date range of years': ['daterange', { grain: ['year'] }, [range('2026', '2027')]],
  'date range of days without a year, over New Year': ['daterange', { grain: ['month', 'day'] }, [range('--12-30', '--01-02')]],
  'date range that was stored back to front': ['daterange', { format: 'us' }, [range('2027-01-02', '2026-12-30')]],
};

for (const [name, [type, config, values]] of Object.entries(SAME)) {
  test(`a CSV round trip keeps every value: ${name} (Issue #2154, Issue #2155)`, () => {
    const { csv, out, before, after } = roundTrip(type, config, values);
    assert.deepEqual(out, { created: values.length, errors: [] }, csv);
    assert.deepEqual(after, before);
  });
}

test('an instant reads back in the zone it was shown in (Issue #2155)', () => {
  for (const zone of ['America/New_York', 'UTC']) {
    const { out, before, after } = roundTrip('daterange', { time: true, zone: 'instant' }, [range('2026-07-01T09:00Z', '2026-12-05T17:30Z')], { zone });
    assert.deepEqual(out.errors, []);
    assert.deepEqual(after, before);
  }
});

test('a hand-written ISO pair is a range, with a slash or a dash between its ends (Issue #2155)', () => {
  const w = table('daterange', { format: 'us' });
  assert.deepEqual(w.importCSV('Item', 'Name,Value\nr0,2026-12-01/2026-12-05\nr1,2026-12-01 – 2026-12-05\n').errors, []);
  assert.deepEqual(stored(w), [range('2026-12-01', '2026-12-05'), range('2026-12-01', '2026-12-05')]);
});

test('text that does not say which value it means is refused, never guessed (Issue #2154, Issue #2155)', () => {
  const refusals = (type, config, cells) => {
    const w = table(type, config);
    const out = w.importCSV('Item', `Name,Value\n${cells.map((c, i) => `r${i},"${c}"`).join('\n')}\n`);
    return [out.created, out.errors.map((e) => e.row)];
  };
  assert.deepEqual(refusals('number', { format: 'currency', currency: 'USD' }, ['1,5', '1.234,50', '€5.00', '$1.2M', '5 kg', '0,125']), [0, [2, 3, 4, 5, 6, 7]]);
  assert.deepEqual(refusals('number', { unit: 'kg', separator: true }, ['0,500 kg', '1.234 kg', '00,125 kg']), [0, [2, 3, 4]], 'a decimal comma is not a group, and a group is not three decimals');
  assert.deepEqual(refusals('number', {}, ['1,234', '$5', '(5)']), [0, [2, 3, 4]]);
  assert.deepEqual(refusals('daterange', { format: 'short' }, ['Dec 1 – Dec 5']), [0, [2]], 'the year is not in the text');
  assert.deepEqual(refusals('daterange', {}, ['1.12.2026 – 5.12.2026', 'Dec 1, 2026', '2026-12-01/', 'Dec 30 – Jan 2, 2027']), [0, [2, 3, 4, 5]]);
  assert.deepEqual(refusals('date', { format: 'eu' }, ['31.4.2026', '29.2.2027', '32.1.2026']), [0, [2, 3, 4]], 'a day that month does not have');
  assert.deepEqual(refusals('date', { grain: ['year', 'month'], format: 'quarter' }, ['Q1 2026']), [0, [2]], 'three months show the same text');
});

test('a day-first date reads the same with or without its leading zeros (Issue #2182)', () => {
  for (const pad of [false, true]) {
    const w = table('date', { format: 'eu', pad });
    assert.deepEqual(w.importCSV('Item', 'Name,Value\nr0,05.12.2026\nr1,5.12.2026\nr2,29.02.2028\n').errors, []);
    assert.deepEqual(stored(w), ['2026-12-05', '2026-12-05', '2028-02-29']);
  }
});

test('a day-first date with a time reads with either clock, and with spaces after its dots (Issue #2182)', () => {
  const w = table('date', { format: 'eu', time: true });
  assert.deepEqual(w.importCSV('Item', 'Name,Value\nr0,05.12.2026 14:30\nr1,5.12.2026 2:30 pm\nr2,5. 12. 2026 14:30\n').errors, []);
  assert.deepEqual(stored(w), Array(3).fill('2026-12-05T14:30'));
});

test('an ISO range with times is stored the way a write stores it (Issue #2155)', () => {
  const w = table('daterange', { format: 'iso', time: true, clock: '24h' });
  assert.deepEqual(w.importCSV('Item', 'Name,Value\nr0,2026-12-01 09:00 – 2026-12-05 17:30\nr1,2026-12-01T09:00/2026-12-05T17:30\nr2,2026-12-01 09:00/2026-12-05 17:30\n').errors, []);
  assert.deepEqual(stored(w), Array(3).fill(range('2026-12-01T09:00', '2026-12-05T17:30')));
});

test('three decimals read back where the field shows three (Issue #2154)', () => {
  const { out, after } = roundTrip('number', { unit: 'kg', decimals: 3, separator: true }, [1.234, 1234.567]);
  assert.deepEqual([out.errors, after], [[], [1.234, 1234.567]]);
});

test('plain numbers still read as before in every costume (Issue #2154)', () => {
  for (const config of [{}, { format: 'percent' }, { format: 'currency', currency: 'USD' }, { unit: 'kg' }]) {
    const w = table('number', config);
    w.importCSV('Item', 'Name,Value\nr0,12.5\nr1,-3\nr2,1e3\n');
    assert.deepEqual(stored(w), [12.5, -3, 1000]);
  }
});

test('a file or picture column is left out and named under ignored, and the rest of its record comes back (Issue #2156)', () => {
  const from = table('attachments', {});
  from.addField('Item', { name: 'Face', type: 'avatar' });
  const row = from.createEntity('Item', { name: 'r0', values: { Note: 'keep me' } });
  from.attachToField(row.id, 'Value', { name: 'b.txt', mime: 'text/plain', bytes: Buffer.from('b') });
  const to = table('attachments', {});
  to.addField('Item', { name: 'Face', type: 'avatar' });
  const out = to.importCSV('Item', from.exportCSV('Item'));
  assert.deepEqual(out, { created: 1, errors: [], ignored: ['Value', 'Face'] });
  assert.equal(to.query('Item').items[0].fields.Note, 'keep me');
});

test('a filled Chip or Card column is left out and named under ignored (Issue #2127)', () => {
  const w = table('text', {});
  assert.deepEqual(w.importCSV('Item', 'Name,Chip,Card,Note\nB,3,x,kept\n'), { created: 1, errors: [], ignored: ['Chip', 'Card'] });
  assert.equal(w.query('Item').items[0].fields.Note, 'kept');
});
