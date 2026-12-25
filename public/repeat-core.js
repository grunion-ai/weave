(function (root) {
  const DAY = 86_400_000;
  const FREQS = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' };
  const DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
  const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const ORDINALS = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', 5: 'fifth', '-1': 'last' };
  const PARTS = ['FREQ', 'INTERVAL', 'BYMONTH', 'BYMONTHDAY', 'BYDAY', 'BYSETPOS', 'COUNT', 'UNTIL'];
  const PILES = ['newest', 'oldest', 'off'];
  const LAST_YEAR = 9999;
  const EMPTY_RUN = { DAILY: 150_000, WEEKLY: 5000, MONTHLY: 5000, YEARLY: 5000 };
  const MAX_INTERVAL = 1000;

  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const dayText = (n) => { const d = new Date(n * DAY); return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const dayOf = (y, m, d) => Date.UTC(y, m - 1, d) / DAY;
  const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const partsOf = (text) => text.split('-').map(Number);
  const numberOf = (text) => dayOf(...partsOf(text));
  const weekdayOf = (n) => (((n + 3) % 7) + 7) % 7;
  const isDay = (text) => {
    if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
    const [y, m, d] = partsOf(text);
    return y >= 1000 && m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y, m);
  };
  const asDay = (text) => {
    if (!isDay(text)) throw new Error(`'${text}' is not a calendar date such as 2026-12-24`);
    return numberOf(text);
  };
  const addDays = (text, n) => dayText(numberOf(text) + n);

  const whole = (part, text, lo, hi) => {
    const n = /^[+-]?\d+$/.test(text) ? Number(text) : NaN;
    if (!(n >= lo && n <= hi) || n === 0) throw new Error(`${part}=${text} is not a whole number from ${lo} to ${hi}`);
    return n;
  };
  const uniq = (list, order) => [...new Set(list)].sort(order);
  const list = (part, text, lo, hi) => uniq(text.split(',').map((x) => whole(part, x.trim(), lo, hi)), (a, b) => a - b);

  function byDay(text, freq) {
    const out = text.split(',').map((x) => {
      const m = /^([+-]?\d)?(MO|TU|WE|TH|FR|SA|SU)$/.exec(x.trim());
      const n = m?.[1] ? Number(m[1]) : 0;
      if (!m || (m[1] && !ORDINALS[n])) throw new Error(`BYDAY=${x} is not a weekday such as MO, 1MO or -1FR`);
      if (n && (freq === 'DAILY' || freq === 'WEEKLY')) throw new Error(`BYDAY=${x} counts weekdays of a month, so it needs FREQ=MONTHLY or FREQ=YEARLY`);
      return { n, day: DAYS.indexOf(m[2]) };
    });
    out.sort((a, b) => a.n - b.n || a.day - b.day);
    return out.filter((x, i) => !i || x.n !== out[i - 1].n || x.day !== out[i - 1].day);
  }

  function untilDay(text) {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
    const day = m && `${m[1]}-${m[2]}-${m[3]}`;
    if (!isDay(day)) throw new Error(`UNTIL=${text} is not a calendar date such as 20271231`);
    return day;
  }

  function parse(text) {
    const src = String(text ?? '').trim().toUpperCase().replace(/^RRULE:/, '');
    if (!src) throw new Error('A repeat needs a rule such as FREQ=WEEKLY;BYDAY=MO');
    const given = {};
    for (const part of src.split(';').filter(Boolean)) {
      const at = part.indexOf('=');
      const key = at < 0 ? part : part.slice(0, at);
      if (at < 0 || !PARTS.includes(key)) throw new Error(`${key} is not supported in a repeat; use ${PARTS.join(', ')}`);
      if (key in given) throw new Error(`${key} is given twice`);
      given[key] = part.slice(at + 1).trim();
    }
    const freq = given.FREQ;
    if (!freq) throw new Error('A repeat needs FREQ=DAILY, WEEKLY, MONTHLY or YEARLY');
    if (!Object.hasOwn(FREQS, freq)) throw new Error(`FREQ=${freq} is not supported; use DAILY, WEEKLY, MONTHLY or YEARLY`);
    const rule = { freq, interval: 1 };
    if (given.INTERVAL != null) rule.interval = whole('INTERVAL', given.INTERVAL, 1, MAX_INTERVAL);
    if (given.BYMONTH != null) rule.months = list('BYMONTH', given.BYMONTH, 1, 12);
    if (given.BYMONTHDAY != null) {
      if (freq === 'WEEKLY') throw new Error('BYMONTHDAY does not go with FREQ=WEEKLY; use FREQ=MONTHLY');
      rule.monthDays = list('BYMONTHDAY', given.BYMONTHDAY, -31, 31);
    }
    if (given.BYDAY != null) {
      rule.days = byDay(given.BYDAY, freq);
      if (freq === 'YEARLY' && !rule.months && rule.days.some((d) => d.n)) throw new Error('BYDAY with a number needs BYMONTH in a yearly repeat');
    }
    if (given.BYSETPOS != null) {
      if (given.BYSETPOS !== '-1') throw new Error(`BYSETPOS=${given.BYSETPOS} is not supported; only BYSETPOS=-1, the last date of the set`);
      if (!rule.days && !rule.monthDays) throw new Error('BYSETPOS=-1 needs BYDAY or BYMONTHDAY to pick from');
      if (freq === 'DAILY' || freq === 'WEEKLY') throw new Error('BYSETPOS=-1 goes with FREQ=MONTHLY or FREQ=YEARLY');
      if (freq === 'YEARLY' && rule.months?.length !== 1) throw new Error('BYSETPOS=-1 in a yearly repeat needs one BYMONTH');
      rule.last = true;
    }
    if (given.COUNT != null && given.UNTIL != null) throw new Error('COUNT and UNTIL do not go together; use one');
    if (given.COUNT != null) rule.count = whole('COUNT', given.COUNT, 1, 100_000);
    if (given.UNTIL != null) rule.until = untilDay(given.UNTIL);
    return rule;
  }

  const ruleOf = (rule) => (typeof rule === 'string' ? parse(rule) : rule);
  const dayCode = (d) => `${d.n || ''}${DAYS[d.day]}`;

  function text(rule) {
    const out = [`FREQ=${rule.freq}`];
    if (rule.interval > 1) out.push(`INTERVAL=${rule.interval}`);
    if (rule.months) out.push(`BYMONTH=${rule.months.join(',')}`);
    if (rule.monthDays) out.push(`BYMONTHDAY=${rule.monthDays.join(',')}`);
    if (rule.days) out.push(`BYDAY=${rule.days.map(dayCode).join(',')}`);
    if (rule.last) out.push('BYSETPOS=-1');
    if (rule.count) out.push(`COUNT=${rule.count}`);
    if (rule.until) out.push(`UNTIL=${rule.until.replaceAll('-', '')}`);
    return out.join(';');
  }

  function fits(rule, y, m, d, startDay) {
    if (!rule.monthDays && !rule.days) return d === startDay;
    const size = daysIn(y, m);
    if (rule.monthDays && !rule.monthDays.some((x) => (x > 0 ? x : size + 1 + x) === d)) return false;
    const wd = weekdayOf(dayOf(y, m, d));
    return !rule.days || rule.days.some((x) => x.day === wd && (!x.n || (x.n > 0 ? Math.ceil(d / 7) === x.n : d > size - 7)));
  }

  function inMonth(rule, y, m, startDay) {
    const out = [];
    for (let d = 1, size = daysIn(y, m); d <= size; d++) if (fits(rule, y, m, d, startDay)) out.push(dayOf(y, m, d));
    return out;
  }

  function periods(rule, start) {
    const [y, m, d] = partsOf(start);
    const first = numberOf(start);
    const month = (n) => new Date(n * DAY).getUTCMonth() + 1;
    const lastOnly = (set) => (rule.last ? set.slice(-1) : set);
    if (rule.freq === 'DAILY') {
      return {
        at: (n) => Math.floor((n - first) / rule.interval),
        set: (k) => [first + k * rule.interval].filter((n) => {
          const [ny, nm, nd] = partsOf(dayText(n));
          return (!rule.months || rule.months.includes(nm)) && fits(rule, ny, nm, nd, nd);
        }),
      };
    }
    if (rule.freq === 'WEEKLY') {
      const monday = first - weekdayOf(first);
      const days = rule.days ? rule.days.map((x) => x.day) : [weekdayOf(first)];
      return {
        at: (n) => Math.floor((n - monday) / (7 * rule.interval)),
        set: (k) => days.map((x) => monday + 7 * rule.interval * k + x).filter((n) => !rule.months || rule.months.includes(month(n))),
      };
    }
    if (rule.freq === 'MONTHLY') {
      const base = y * 12 + m - 1;
      return {
        at: (n) => { const [ny, nm] = partsOf(dayText(n)); return Math.floor((ny * 12 + nm - 1 - base) / rule.interval); },
        set: (k) => {
          const at = base + k * rule.interval;
          const nm = (at % 12) + 1;
          return rule.months && !rule.months.includes(nm) ? [] : lastOnly(inMonth(rule, Math.floor(at / 12), nm, d));
        },
      };
    }
    const months = rule.months ?? (rule.days || rule.monthDays ? MONTHS.map((_, i) => i + 1) : [m]);
    return {
      at: (n) => Math.floor((partsOf(dayText(n))[0] - y) / rule.interval),
      set: (k) => lastOnly(months.flatMap((x) => inMonth(rule, y + k * rule.interval, x, d))),
    };
  }

  function walk(given, { start, after = null, until = null, limit = Infinity }) {
    const rule = ruleOf(given);
    const from = asDay(start);
    const past = after == null ? from - 1 : asDay(after);
    const stops = [until, rule.until].filter((x) => x != null).map(asDay);
    const end = Math.min(dayOf(LAST_YEAR, 12, 31), ...stops);
    const set = periods(rule, start);
    const out = [];
    let seen = 0;
    for (let k = rule.count ? 0 : Math.max(0, set.at(Math.max(past, from))), empty = 0; empty < EMPTY_RUN[rule.freq]; k++) {
      const got = set.set(k).filter((n) => n >= from);
      empty = got.length ? 0 : empty + 1;
      for (const n of got) {
        if (n > end || out.length >= limit) return out;
        if (rule.count && ++seen > rule.count) return out;
        if (n > past) out.push(dayText(n));
      }
      if (set.at(end) < k) return out;
    }
    return out;
  }

  const dates = (rule, { start, after = null, until, limit = Infinity }) => walk(rule, { start, after, until, limit });
  const upcoming = (rule, { start, after = null, count = 1 }) => walk(rule, { start, after, limit: count });

  function checkDone(rule) {
    for (const [key, part] of [['months', 'BYMONTH'], ['monthDays', 'BYMONTHDAY'], ['days', 'BYDAY'], ['count', 'COUNT']]) {
      if (rule[key]) throw new Error(`${part} does not go with a repeat that waits until the last one is finished; it takes FREQ, INTERVAL and UNTIL`);
    }
    return rule;
  }

  function afterDone(given, closed) {
    const rule = checkDone(ruleOf(given));
    const from = asDay(closed);
    const [y, m, d] = partsOf(closed);
    let next;
    if (rule.freq === 'DAILY' || rule.freq === 'WEEKLY') next = from + rule.interval * (rule.freq === 'WEEKLY' ? 7 : 1);
    else {
      const at = y * 12 + m - 1 + rule.interval * (rule.freq === 'YEARLY' ? 12 : 1);
      const ny = Math.floor(at / 12), nm = (at % 12) + 1;
      next = dayOf(ny, nm, Math.min(d, daysIn(ny, nm)));
    }
    return rule.until && next > numberOf(rule.until) ? null : dayText(next);
  }

  const ordinal = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
  const and = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
  const longDay = (day) => { const [y, m, d] = partsOf(day); return `${MONTHS[m - 1]} ${d}, ${y}`; };

  function dayWords(rule, startDay) {
    if (rule.last && !rule.days && rule.monthDays.every((x, i) => x === 28 + i)) return `the ${ordinal(rule.monthDays.at(-1))}, or the last day`;
    const each = [];
    if (rule.days) each.push(rule.days.map((x) => (x.n ? `the ${ORDINALS[x.n]} ${DAY_NAMES[x.day]}` : DAY_NAMES[x.day])));
    if (rule.monthDays) each.push(rule.monthDays.map((x) => (x > 0 ? `the ${ordinal(x)}` : x === -1 ? 'the last day' : `the ${ordinal(-x)} to last day`)));
    if (!each.length) return `the ${ordinal(startDay)}`;
    const [first, ...rest] = each;
    const one = rule.last && first.length === 1 && rule.days && !rule.days[0].n ? 'the last ' : '';
    const pick = !rule.last || first.length < 2 ? one + and(first)
      : rule.days?.map(dayCode).join() === 'MO,TU,WE,TH,FR' ? 'the last weekday'
        : `the ${first.length === 2 ? 'later' : 'last'} of ${and(first)}`;
    return [pick, ...rest.map(and)].join(' that falls on ');
  }

  function words(given, start, { anchor = 'date' } = {}) {
    const rule = ruleOf(given);
    const unit = FREQS[rule.freq];
    if (anchor === 'done') {
      checkDone(rule);
      const tail = rule.until ? ` until ${longDay(rule.until)}` : '';
      return `${rule.interval} ${unit}${rule.interval === 1 ? '' : 's'} after I finish${tail}`;
    }
    if (rule.count === 1) {
      const [only] = upcoming(rule, { start });
      return only ? `Once, on ${longDay(only)}` : 'Never';
    }
    const [, m, d] = partsOf(start);
    const every = rule.interval === 1 ? `Every ${unit}` : `Every ${rule.interval} ${unit}s`;
    const picked = rule.days?.map((x) => x.day).join() ?? '';
    const weekdays = and((rule.days ?? [{ day: weekdayOf(numberOf(start)) }]).map((x) => DAY_NAMES[x.day]));
    const inMonths = rule.months ? ` in ${and(rule.months.map((x) => MONTHS[x - 1]))}` : '';
    let out;
    if (rule.freq === 'DAILY') out = every + (rule.days || rule.monthDays ? ` on ${dayWords(rule, d)}` : '') + inMonths;
    else if (rule.freq === 'WEEKLY') {
      const all = picked === '0,1,2,3,4,5,6' ? 'Every day' : picked === '0,1,2,3,4' ? 'Every weekday' : `Every ${weekdays}`;
      out = (rule.interval === 1 ? all : `${every} on ${weekdays}`) + inMonths;
    } else if (rule.freq === 'MONTHLY') out = `${every} on ${dayWords(rule, d)}${inMonths}`;
    else {
      const holds = (x) => rule.days || rule.monthDays || d <= daysIn(2000, x);
      const months = (rule.months ?? [m]).filter(holds).map((x) => MONTHS[x - 1]);
      const plain = !rule.days && !rule.last && (rule.monthDays ?? [d]).every((x) => x > 0);
      if (!rule.months && (rule.days || rule.monthDays)) out = `${every} on ${dayWords(rule, d)} of each month`;
      else if (plain) out = `${every} on ${and(months.flatMap((name) => (rule.monthDays ?? [d]).map((x) => `${name} ${x}`)))}`;
      else out = `${every} on ${dayWords(rule, d)} of ${and(months)}`;
    }
    return out + (rule.count ? `, ${rule.count} times` : '') + (rule.until ? ` until ${longDay(rule.until)}` : '');
  }

  const UNITS = { once: 'DAILY', day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' };
  const daysUpTo = (d) => (d > 28 ? { monthDays: Array.from({ length: d - 27 }, (_, i) => 28 + i), last: true } : { monthDays: [d] });

  function monthRules(start) {
    const [y, m, d] = partsOf(start);
    const day = weekdayOf(numberOf(start));
    const nth = Math.ceil(d / 7);
    return {
      date: daysUpTo(d),
      ...(nth < 5 ? { nth: { days: [{ n: nth, day }] } } : {}),
      ...(d > daysIn(y, m) - 7 ? { last: { days: [{ n: -1, day }] } } : {}),
    };
  }

  function monthChoices(start) {
    return Object.entries(monthRules(start)).map(([id, by]) => ({ id, words: dayWords(by, 1) }));
  }

  function ruleOfForm(form, start, { anchor = 'date' } = {}) {
    const rule = { freq: UNITS[form.unit], interval: form.unit === 'once' ? 1 : form.every ?? 1 };
    if (form.unit === 'once') return text({ ...rule, count: 1 });
    if (anchor === 'done') return text({ ...rule, ...(form.until ? { until: form.until } : {}) });
    const [, m, d] = partsOf(start);
    if (form.unit === 'week') rule.days = [...form.days].sort((a, b) => a - b).map((day) => ({ n: 0, day }));
    if (form.unit === 'month') { const by = monthRules(start); Object.assign(rule, by[form.on] ?? by.date); }
    if (form.unit === 'year') Object.assign(rule, { months: [m] }, m === 2 && d === 29 ? daysUpTo(d) : { monthDays: [d] });
    return text({ ...rule, ...(form.count ? { count: form.count } : {}), ...(form.until ? { until: form.until } : {}) });
  }

  function formOf(given, start) {
    const rule = ruleOf(given);
    const same = text(rule);
    const day = weekdayOf(numberOf(start));
    const base = { every: rule.interval, days: [day], on: 'date', ...(rule.count ? { count: rule.count } : {}), ...(rule.until ? { until: rule.until } : {}) };
    if (same === 'FREQ=DAILY;COUNT=1') return { unit: 'once', every: 1, days: [day], on: 'date' };
    if (rule.count === 1) return null;
    const unit = FREQS[rule.freq];
    const bare = !rule.days && !rule.monthDays && !rule.months;
    if (bare) return { unit, ...base };
    if (unit === 'week' && !rule.months) return { unit, ...base, days: rule.days.map((x) => x.day) };
    const tries = unit === 'month' ? ['date', 'nth', 'last'].map((on) => ({ unit, ...base, on })) : unit === 'year' ? [{ unit, ...base }] : [];
    return tries.find((form) => (form.on === 'date' || monthRules(start)[form.on]) && ruleOfForm(form, start) === same) ?? null;
  }

  function fold(rows, { piles = 'newest', open = [] } = {}) {
    if (piles === 'off') return rows.map((row) => ({ row }));
    const held = new Map();
    for (const row of rows) {
      if (!row.series || !row.open) continue;
      if (!held.has(row.series.id)) held.set(row.series.id, []);
      held.get(row.series.id).push(row);
    }
    const sign = piles === 'oldest' ? 1 : -1;
    for (const pile of held.values()) pile.sort((a, b) => sign * String(a.series.on ?? '').localeCompare(String(b.series.on ?? '')));
    const opened = new Set(open);
    const out = [];
    for (const row of rows) {
      const pile = row.series && row.open ? held.get(row.series.id) : null;
      if (!pile || pile.length < 2) { out.push({ row }); continue; }
      if (pile[0] !== row) continue;
      const series = row.series.id;
      const more = pile.slice(1);
      const shown = opened.has(series);
      out.push({ row, pile: { series, count: pile.length, more: more.map((r) => r.id), ...(shown ? { open: true } : {}) } });
      if (shown) for (const r of more) out.push({ row: r, pile: { series, under: row.id } });
    }
    return out;
  }

  const older = (top, more, piles) => (piles === 'oldest' ? [top, ...more].slice(0, -1) : [...more]);

  root.weaveRepeatCore = { PILES, DAYS, isDay, addDays, parse, text, words, dates, upcoming, checkDone, afterDone, monthChoices, ruleOf: ruleOfForm, formOf, fold, older };
})(typeof window !== 'undefined' ? window : globalThis);
