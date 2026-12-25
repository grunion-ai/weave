import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/repeat-core.js';

const R = globalThis.weaveRepeatCore;
const dates = (rule, start, until, after = null) => R.dates(rule, { start, until, after });
const next = (rule, start, count, after = null) => R.upcoming(rule, { start, after, count });

test('weekly on two days lists each of those days from the start date', () => {
  assert.deepEqual(dates('FREQ=WEEKLY;BYDAY=MO,TH', '2026-12-24', '2027-01-07'),
    ['2026-12-24', '2026-12-28', '2026-12-31', '2027-01-04', '2027-01-07']);
});

test('a day the rule does not name is no date, the start included', () => {
  assert.deepEqual(dates('FREQ=WEEKLY;BYDAY=MO', '2026-12-24', '2027-01-05'), ['2026-12-28', '2027-01-04']);
});

test('after is exclusive and until is inclusive', () => {
  assert.deepEqual(dates('FREQ=DAILY', '2026-12-01', '2026-12-05', '2026-12-03'), ['2026-12-04', '2026-12-05']);
  assert.deepEqual(dates('FREQ=DAILY', '2026-12-01', '2026-12-05', '2026-12-05'), []);
  assert.deepEqual(dates('FREQ=DAILY', '2026-12-01', '2026-11-05'), []);
});

test('every 2 weeks counts whole weeks from the week of the start date', () => {
  assert.deepEqual(dates('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,FR', '2026-12-24', '2027-01-22'),
    ['2026-12-25', '2027-01-05', '2027-01-08', '2027-01-19', '2027-01-22']);
});

test('a weekly rule with no days keeps the weekday of the start date', () => {
  assert.deepEqual(next('FREQ=WEEKLY', '2026-12-24', 3), ['2026-12-24', '2026-12-31', '2027-01-07']);
});

test('every 3 months keeps the day of the start date', () => {
  assert.deepEqual(next('FREQ=MONTHLY;INTERVAL=3', '2026-11-15', 4), ['2026-11-15', '2027-02-15', '2027-05-15', '2027-08-15']);
});

test('the first Monday and the last Friday of the month', () => {
  assert.deepEqual(next('FREQ=MONTHLY;BYDAY=1MO', '2026-12-24', 3), ['2027-01-04', '2027-02-01', '2027-03-01']);
  assert.deepEqual(next('FREQ=MONTHLY;BYDAY=-1FR', '2026-12-24', 3), ['2026-12-25', '2027-01-29', '2027-02-26']);
  assert.deepEqual(next('FREQ=MONTHLY;BYDAY=5SU', '2027-01-01', 2), ['2027-01-31', '2027-05-30'], 'a month without a fifth Sunday has no date');
});

test('the 31st, or the last day of a shorter month', () => {
  const rule = 'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1';
  assert.deepEqual(next(rule, '2026-12-31', 5), ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  assert.deepEqual(next(rule, '2028-02-01', 1), ['2028-02-29']);
  assert.deepEqual(next('FREQ=MONTHLY;BYMONTHDAY=31', '2027-01-31', 3), ['2027-01-31', '2027-03-31', '2027-05-31'], 'the plain 31st skips short months');
  assert.deepEqual(next('FREQ=MONTHLY;BYMONTHDAY=-1', '2027-01-31', 3), ['2027-01-31', '2027-02-28', '2027-03-31']);
});

test('February 29 comes round on leap years, across the century that has none', () => {
  assert.deepEqual(next('FREQ=YEARLY', '2028-02-29', 3), ['2028-02-29', '2032-02-29', '2036-02-29']);
  assert.deepEqual(next('FREQ=YEARLY', '2096-02-29', 2), ['2096-02-29', '2104-02-29']);
  assert.deepEqual(next('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1', '2027-01-01', 3), ['2027-02-28', '2028-02-29', '2029-02-28']);
});

test('yearly on a named month and day, and on a weekday of a month', () => {
  assert.deepEqual(next('FREQ=YEARLY;BYMONTH=3,9;BYMONTHDAY=5', '2026-12-24', 3), ['2027-03-05', '2027-09-05', '2028-03-05']);
  assert.deepEqual(next('FREQ=YEARLY;BYMONTH=11;BYDAY=4TH', '2026-12-24', 2), ['2027-11-25', '2028-11-23']);
  assert.deepEqual(next('FREQ=YEARLY;BYMONTH=6', '2026-12-24', 2), ['2027-06-24', '2028-06-24']);
});

test('a daily rule can be narrowed to weekdays and months', () => {
  assert.deepEqual(next('FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', '2026-12-25', 3), ['2026-12-25', '2026-12-28', '2026-12-29']);
  assert.deepEqual(next('FREQ=DAILY;INTERVAL=10;BYMONTH=1', '2026-12-24', 3), ['2027-01-03', '2027-01-13', '2027-01-23']);
});

test('COUNT stops after that many dates from the start, whatever window is read', () => {
  const rule = 'FREQ=WEEKLY;BYDAY=MO,TH;COUNT=3';
  assert.deepEqual(dates(rule, '2026-12-24', '2027-06-01'), ['2026-12-24', '2026-12-28', '2026-12-31']);
  assert.deepEqual(dates(rule, '2026-12-24', '2027-06-01', '2026-12-28'), ['2026-12-31']);
  assert.deepEqual(next(rule, '2026-12-24', 5, '2026-12-31'), []);
  assert.deepEqual(next('FREQ=DAILY;COUNT=1', '2026-12-24', 5), ['2026-12-24'], 'once');
});

test('UNTIL keeps its own day and nothing later', () => {
  assert.deepEqual(next('FREQ=DAILY;UNTIL=20261226', '2026-12-24', 9), ['2026-12-24', '2026-12-25', '2026-12-26']);
  assert.deepEqual(next('FREQ=MONTHLY;BYMONTHDAY=1;UNTIL=20270131', '2026-12-24', 9), ['2027-01-01']);
});

test('a far window gives the same dates as a near one', () => {
  assert.deepEqual(dates('FREQ=DAILY', '1900-01-01', '2026-12-24', '2026-12-22'), ['2026-12-23', '2026-12-24']);
  assert.deepEqual(dates('FREQ=WEEKLY;INTERVAL=3;BYDAY=WE', '1990-01-03', '2026-12-30', '2026-12-01').length, 2);
});

test('limit cuts a long window at its oldest dates', () => {
  assert.deepEqual(R.dates('FREQ=DAILY', { start: '2026-12-01', until: '2026-12-31', limit: 2 }), ['2026-12-01', '2026-12-02']);
});

test('a rule that never comes round is reported, not walked for ever', () => {
  assert.deepEqual(next('FREQ=MONTHLY;BYMONTH=2;BYMONTHDAY=30', '2026-12-24', 1), []);
  assert.deepEqual(next('FREQ=DAILY;BYMONTH=2;BYMONTHDAY=31', '2026-12-24', 1), []);
});

test('a rare daily date is found however far off it is', () => {
  assert.deepEqual(next('FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29;BYDAY=MO', '2026-12-24', 1), ['2044-02-29']);
});

test('a window that is not made of calendar dates is refused, never walked', () => {
  assert.throws(() => dates('FREQ=DAILY', '2026-12-24', '2026-12-30T07:00'), /'2026-12-30T07:00' is not a calendar date/);
  assert.throws(() => dates('FREQ=DAILY;UNTIL=20261230', '2026-12-24', '2026-12-30T07:00'), /calendar date/);
  assert.throws(() => next('FREQ=DAILY', '2026-12-24', 1, 'yesterday'), /calendar date/);
  assert.throws(() => next('FREQ=DAILY', 'today', 1), /calendar date/);
  assert.throws(() => R.afterDone('FREQ=DAILY', '2026-12-30T07:00'), /calendar date/);
});

const refusals = [
  ['', /needs a rule/],
  ['BYDAY=MO', /needs FREQ/],
  ['FREQ=HOURLY', /FREQ=HOURLY/],
  ['FREQ=SECONDLY', /FREQ=SECONDLY/],
  ['FREQ=WEEKLY;WKST=SU', /WKST/],
  ['FREQ=DAILY;BYHOUR=9', /BYHOUR/],
  ['FREQ=DAILY;BYMINUTE=0', /BYMINUTE/],
  ['FREQ=YEARLY;BYWEEKNO=3', /BYWEEKNO/],
  ['FREQ=YEARLY;BYYEARDAY=3', /BYYEARDAY/],
  ['FREQ=MONTHLY;BYDAY=MO;BYSETPOS=2', /BYSETPOS=2/],
  ['FREQ=MONTHLY;BYSETPOS=-1', /BYSETPOS/],
  ['FREQ=WEEKLY;BYDAY=MO,FR;BYSETPOS=-1', /BYSETPOS.*FREQ=MONTHLY/],
  ['FREQ=YEARLY;BYDAY=FR;BYSETPOS=-1', /BYSETPOS.*one BYMONTH/],
  ['FREQ=YEARLY;BYMONTH=3,9;BYDAY=FR;BYSETPOS=-1', /BYSETPOS.*one BYMONTH/],
  ['FREQ=DAILY;INTERVAL=0', /INTERVAL=0/],
  ['FREQ=DAILY;INTERVAL=1.5', /INTERVAL=1.5/],
  ['FREQ=DAILY;COUNT=0', /COUNT=0/],
  ['FREQ=DAILY;COUNT=2;UNTIL=20270101', /COUNT.*UNTIL/],
  ['FREQ=DAILY;UNTIL=20270101T000000Z', /UNTIL=20270101T000000Z/],
  ['FREQ=DAILY;UNTIL=20270231', /UNTIL=20270231/],
  ['FREQ=WEEKLY;BYDAY=XX', /BYDAY=XX/],
  ['FREQ=WEEKLY;BYDAY=1MO', /BYDAY=1MO/],
  ['FREQ=MONTHLY;BYDAY=6MO', /BYDAY=6MO/],
  ['FREQ=YEARLY;BYDAY=1MO', /BYMONTH/],
  ['FREQ=WEEKLY;BYMONTHDAY=3', /BYMONTHDAY/],
  ['FREQ=MONTHLY;BYMONTHDAY=0', /BYMONTHDAY=0/],
  ['FREQ=MONTHLY;BYMONTHDAY=32', /BYMONTHDAY=32/],
  ['FREQ=YEARLY;BYMONTH=13', /BYMONTH=13/],
  ['FREQ=DAILY;FREQ=WEEKLY', /FREQ.*twice/],
  ['FREQ=DAILY;NONSENSE', /NONSENSE/],
];
for (const [rule, say] of refusals) {
  test(`'${rule}' is refused by name`, () => {
    assert.throws(() => R.parse(rule), say);
  });
}

test('parse and text agree on one spelling', () => {
  for (const [given, kept] of [
    ['rrule:freq=weekly;byday=th,mo', 'FREQ=WEEKLY;BYDAY=MO,TH'],
    ['FREQ=DAILY;INTERVAL=1', 'FREQ=DAILY'],
    ['FREQ=MONTHLY;BYSETPOS=-1;BYMONTHDAY=31,28,29,30,30', 'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1'],
    ['FREQ=MONTHLY;BYDAY=+1MO', 'FREQ=MONTHLY;BYDAY=1MO'],
    ['FREQ=YEARLY;BYMONTH=9,3;UNTIL=20301231', 'FREQ=YEARLY;BYMONTH=3,9;UNTIL=20301231'],
  ]) {
    assert.equal(R.text(R.parse(given)), kept);
    assert.equal(R.text(R.parse(kept)), kept);
  }
});

test('words say the rule the way a person would', () => {
  const say = (rule, start = '2026-12-24') => R.words(rule, start);
  assert.equal(say('FREQ=DAILY'), 'Every day');
  assert.equal(say('FREQ=DAILY;INTERVAL=3'), 'Every 3 days');
  assert.equal(say('FREQ=WEEKLY;BYDAY=MO,TH'), 'Every Monday and Thursday');
  assert.equal(say('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'), 'Every weekday');
  assert.equal(say('FREQ=WEEKLY'), 'Every Thursday');
  assert.equal(say('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU'), 'Every 2 weeks on Tuesday');
  assert.equal(say('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU'), 'Every day');
  assert.equal(say('FREQ=MONTHLY'), 'Every month on the 24th');
  assert.equal(say('FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=1'), 'Every 3 months on the 1st');
  assert.equal(say('FREQ=MONTHLY;BYDAY=1MO'), 'Every month on the first Monday');
  assert.equal(say('FREQ=MONTHLY;BYDAY=-1FR'), 'Every month on the last Friday');
  assert.equal(say('FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1'), 'Every month on the 31st, or the last day');
  assert.equal(say('FREQ=MONTHLY;BYMONTHDAY=-1'), 'Every month on the last day');
  assert.equal(say('FREQ=YEARLY'), 'Every year on December 24');
  assert.equal(say('FREQ=YEARLY;BYMONTH=11;BYDAY=4TH'), 'Every year on the fourth Thursday of November');
  assert.equal(say('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1'), 'Every year on the 29th, or the last day of February');
  assert.equal(say('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1'), 'Every month on the last weekday');
  assert.equal(say('FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1'), 'Every month on the last Friday');
  assert.equal(say('FREQ=MONTHLY;BYDAY=1MO,3MO;BYSETPOS=-1'), 'Every month on the later of the first Monday and the third Monday');
  assert.equal(say('FREQ=MONTHLY;BYDAY=SA,SU,MO;BYSETPOS=-1'), 'Every month on the last of Monday, Saturday and Sunday');
  assert.equal(say('FREQ=MONTHLY;BYMONTHDAY=-2'), 'Every month on the 2nd to last day');
  assert.equal(say('FREQ=YEARLY;BYMONTH=2,3', '2027-01-31'), 'Every year on March 31');
  assert.equal(say('FREQ=DAILY;COUNT=1;BYMONTH=2;BYMONTHDAY=30'), 'Never');
  assert.equal(say('FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13'), 'Every month on Friday that falls on the 13th');
  assert.equal(say('FREQ=DAILY;COUNT=1'), 'Once, on December 24, 2026');
  assert.equal(say('FREQ=DAILY;COUNT=5'), 'Every day, 5 times');
  assert.equal(say('FREQ=DAILY;UNTIL=20270103'), 'Every day until January 3, 2027');
  assert.equal(say('FREQ=DAILY;BYMONTH=1,2'), 'Every day in January and February');
});

test('after I finish adds the interval to the day it was finished', () => {
  assert.equal(R.afterDone('FREQ=DAILY;INTERVAL=3', '2026-12-30'), '2027-01-02');
  assert.equal(R.afterDone('FREQ=WEEKLY;INTERVAL=2', '2026-12-24'), '2027-01-07');
  assert.equal(R.afterDone('FREQ=MONTHLY', '2027-01-31'), '2027-02-28', 'a shorter month takes its last day');
  assert.equal(R.afterDone('FREQ=YEARLY', '2028-02-29'), '2029-02-28');
  assert.equal(R.afterDone('FREQ=DAILY;UNTIL=20261225', '2026-12-24'), '2026-12-25');
  assert.equal(R.afterDone('FREQ=DAILY;UNTIL=20261224', '2026-12-24'), null);
  assert.throws(() => R.afterDone('FREQ=WEEKLY;BYDAY=MO', '2026-12-24'), /BYDAY/);
  assert.throws(() => R.afterDone('FREQ=DAILY;COUNT=3', '2026-12-24'), /COUNT/);
});

test('words for after I finish name the wait', () => {
  assert.equal(R.words('FREQ=DAILY;INTERVAL=3', '2026-12-24', { anchor: 'done' }), '3 days after I finish');
  assert.equal(R.words('FREQ=WEEKLY', '2026-12-24', { anchor: 'done' }), '1 week after I finish');
  assert.throws(() => R.words('FREQ=WEEKLY;COUNT=3', '2026-12-24', { anchor: 'done' }), /COUNT/);
});

test('dates are plain calendar days: arithmetic never meets a clock change', () => {
  assert.equal(R.addDays('2026-03-07', 1), '2026-03-08');
  assert.equal(R.addDays('2026-03-08', 1), '2026-03-09');
  assert.equal(R.addDays('2026-11-01', 1), '2026-11-02');
  assert.equal(R.addDays('2027-01-01', -1), '2026-12-31');
  assert.deepEqual(next('FREQ=WEEKLY;BYDAY=TU', '1904-02-26', 1), ['1904-03-01'], 'a weekday before 1970');
  assert.equal(R.isDay('2027-02-29'), false);
  assert.equal(R.isDay('2028-02-29'), true);
  assert.equal(R.isDay('2028-2-29'), false);
});

test('the panel writes a rule from its choices, and reads the same choices back', () => {
  for (const [form, rule, start = '2026-12-24'] of [
    [{ unit: 'once' }, 'FREQ=DAILY;COUNT=1'],
    [{ unit: 'day', every: 3 }, 'FREQ=DAILY;INTERVAL=3'],
    [{ unit: 'week', every: 1, days: [3, 0] }, 'FREQ=WEEKLY;BYDAY=MO,TH'],
    [{ unit: 'week', every: 2, days: [4] }, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=FR'],
    [{ unit: 'month', every: 1, on: 'date' }, 'FREQ=MONTHLY;BYMONTHDAY=24'],
    [{ unit: 'month', every: 3, on: 'nth' }, 'FREQ=MONTHLY;INTERVAL=3;BYDAY=4TH'],
    [{ unit: 'month', every: 1, on: 'last' }, 'FREQ=MONTHLY;BYDAY=-1TH', '2026-12-31'],
    [{ unit: 'year', every: 1 }, 'FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=24'],
  ]) {
    assert.equal(R.ruleOf(form, start), rule);
    assert.equal(R.text(R.parse(rule)), rule);
    assert.deepEqual(R.ruleOf(R.formOf(rule, start), start), rule);
    assert.equal(R.formOf(rule, start).unit, form.unit);
  }
  assert.deepEqual(R.formOf('FREQ=WEEKLY', '2026-12-24'), { unit: 'week', every: 1, days: [3], on: 'date' });
  assert.deepEqual(R.formOf('FREQ=MONTHLY', '2026-12-24'), { unit: 'month', every: 1, days: [3], on: 'date' });
});

test('a day late in the month keeps the last day of a shorter one', () => {
  for (const [start, rule, next2] of [
    ['2026-12-31', 'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1', ['2027-01-31', '2027-02-28']],
    ['2026-12-30', 'FREQ=MONTHLY;BYMONTHDAY=28,29,30;BYSETPOS=-1', ['2027-01-30', '2027-02-28']],
    ['2026-12-29', 'FREQ=MONTHLY;BYMONTHDAY=28,29;BYSETPOS=-1', ['2027-01-29', '2027-02-28']],
  ]) {
    assert.equal(R.ruleOf({ unit: 'month', every: 1, on: 'date' }, start), rule);
    assert.deepEqual(next(rule, start, 2, start), next2);
    assert.equal(R.ruleOf(R.formOf(rule, start), start), rule);
  }
  assert.equal(R.words('FREQ=MONTHLY;BYMONTHDAY=28,29,30;BYSETPOS=-1', '2026-12-30'), 'Every month on the 30th, or the last day');
  assert.equal(R.ruleOf({ unit: 'year', every: 1 }, '2028-02-29'), 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1');
  assert.equal(R.ruleOf(R.formOf('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1', '2028-02-29'), '2028-02-29'), 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1');
});

test('a start in the last week of a month offers its weekday both ways', () => {
  assert.deepEqual(R.monthChoices('2026-12-24').map((x) => [x.id, x.words]), [['date', 'the 24th'], ['nth', 'the fourth Thursday']]);
  assert.deepEqual(R.monthChoices('2026-12-31').map((x) => [x.id, x.words]), [['date', 'the 31st, or the last day'], ['last', 'the last Thursday']]);
  assert.deepEqual(R.monthChoices('2027-02-22').map((x) => x.id), ['date', 'nth', 'last']);
});

test('an end the panel does not show stays on the rule, and a rule it cannot show is left alone', () => {
  const form = R.formOf('FREQ=WEEKLY;BYDAY=MO;UNTIL=20271231', '2026-12-24');
  assert.equal(R.ruleOf({ ...form, days: [1] }, '2026-12-24'), 'FREQ=WEEKLY;BYDAY=TU;UNTIL=20271231');
  assert.equal(R.ruleOf(R.formOf('FREQ=DAILY;COUNT=5', '2026-12-24'), '2026-12-24'), 'FREQ=DAILY;COUNT=5');
  for (const rule of ['FREQ=DAILY;BYDAY=MO', 'FREQ=MONTHLY;BYDAY=1MO,3MO', 'FREQ=MONTHLY;BYMONTHDAY=5', 'FREQ=YEARLY;BYMONTH=3,9', 'FREQ=MONTHLY;BYDAY=1MO', 'FREQ=DAILY;INTERVAL=2;COUNT=1']) {
    assert.equal(R.formOf(rule, '2026-12-24'), null, rule);
  }
});

const row = (id, series = null, on = null, open = true) => ({ id, series: series && { id: series, on }, open });
const lines = (rows, opts) => R.fold(rows, opts).map(({ row: r, pile }) => (pile ? { id: r.id, ...pile } : r.id));

test('fold keeps the newest open row of a series where it sorts, with the rest behind it', () => {
  const rows = [row('a'), row('w1', 'w', '2026-12-01'), row('w3', 'w', '2026-12-03'), row('b'), row('w2', 'w', '2026-12-02')];
  assert.deepEqual(lines(rows), ['a', { id: 'w3', series: 'w', count: 3, more: ['w2', 'w1'] }, 'b']);
});

test('fold with the oldest on top reads the other way', () => {
  const rows = [row('w3', 'w', '2026-12-03'), row('w1', 'w', '2026-12-01'), row('w2', 'w', '2026-12-02')];
  assert.deepEqual(lines(rows, { piles: 'oldest' }), [{ id: 'w1', series: 'w', count: 3, more: ['w2', 'w3'] }]);
});

test('a series with one open row is an ordinary line', () => {
  assert.deepEqual(lines([row('w1', 'w', '2026-12-01'), row('a')]), ['w1', 'a']);
});

test('done, canceled and trashed rows never fold and never count', () => {
  const rows = [row('w3', 'w', '2026-12-03', false), row('w2', 'w', '2026-12-02'), row('w1', 'w', '2026-12-01')];
  assert.deepEqual(lines(rows), ['w3', { id: 'w2', series: 'w', count: 2, more: ['w1'] }]);
});

test('an opened pile lists its rows below the top one, each naming its pile', () => {
  const rows = [row('w1', 'w', '2026-12-01'), row('w2', 'w', '2026-12-02'), row('v1', 'v', '2026-12-01'), row('v2', 'v', '2026-12-02')];
  assert.deepEqual(lines(rows, { open: ['w'] }), [
    { id: 'w2', series: 'w', count: 2, more: ['w1'], open: true },
    { id: 'w1', series: 'w', under: 'w2' },
    { id: 'v2', series: 'v', count: 2, more: ['v1'] },
  ]);
});

test('piles off leaves every row as its own line', () => {
  const rows = [row('w1', 'w', '2026-12-01'), row('w2', 'w', '2026-12-02')];
  assert.deepEqual(lines(rows, { piles: 'off' }), ['w1', 'w2']);
});

test('two rows of one date fall back to the row that sorts first', () => {
  const rows = [row('x', 'w', '2026-12-02'), row('y', 'w', '2026-12-02')];
  assert.deepEqual(lines(rows), [{ id: 'x', series: 'w', count: 2, more: ['y'] }]);
});

test('older names every row but the newest, whichever end is on top', () => {
  assert.deepEqual(R.older('w3', ['w2', 'w1'], 'newest'), ['w2', 'w1']);
  assert.deepEqual(R.older('w1', ['w2', 'w3'], 'oldest'), ['w1', 'w2']);
});
