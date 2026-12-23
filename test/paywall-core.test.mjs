import test from 'node:test';
import assert from 'node:assert/strict';

await import('../public/paywall-core.js');
const { perDay, monthly, model } = globalThis.WeavePaywall;

const NOW = Date.parse('2026-12-09T12:00:00Z');
const text = (m) => JSON.stringify(m);

test('perDay splits a monthly seat price into a daily one, and refuses what it cannot read', () => {
  assert.equal(perDay('$12.00'), '$0.40');
  assert.equal(perDay('€9.00'), '€0.30');
  assert.equal(perDay(null), null);
  assert.equal(perDay('call us'), null);
});

test('monthly multiplies a seat price by the seats needed', () => {
  assert.equal(monthly('$12.00', 3), '$36.00');
  assert.equal(monthly(null, 3), null);
});

test('before the trial: the headline names the end date and the fine print says no card is needed', () => {
  const m = model('pre', { days: 14, seatPrice: '$12.00', reminders: true, now: NOW });
  assert.equal(m.kind, 'pre');
  assert.match(m.headline, /December 23/);
  assert.match(m.fine, /December 23/);
  assert.match(m.fine, /No card/);
  assert.equal(m.cta, 'Start free trial');
});

test('before the trial: the price is anchored per day, beside free Observers and a free trial', () => {
  const m = model('pre', { days: 14, seatPrice: '$12.00', reminders: true, now: NOW });
  const price = m.sections.find((s) => s.id === 'price');
  assert.ok(price.rows.some((r) => r.value === '$12.00 a month' && r.note === '$0.40 a day'));
  assert.ok(price.rows.some((r) => /Observer/.test(r.label) && r.value === 'Free'));
});

test('before the trial: questions answer card, reminder, end of trial and cancel', () => {
  const m = model('pre', { days: 14, seatPrice: '$12.00', reminders: true, now: NOW });
  const faq = m.sections.find((s) => s.id === 'faq').items.map((i) => i.q);
  for (const q of [/card/, /forget/, /trial ends/, /seat/, /stop paying/]) assert.ok(faq.some((x) => q.test(x)), `${q} missing`);
  const forget = m.sections.find((s) => s.id === 'faq').items.find((i) => /forget/.test(i.q));
  assert.match(forget.a, /emails/);
});

test('before the trial: with no mail configured the reminder answer promises no email', () => {
  const m = model('pre', { days: 14, seatPrice: '$12.00', reminders: false, now: NOW });
  const forget = m.sections.find((s) => s.id === 'faq').items.find((i) => /forget/.test(i.q));
  assert.doesNotMatch(forget.a, /email/);
});

test('before the trial: an unknown price still reads, and nothing invents reviews', () => {
  const m = model('pre', { days: 14, seatPrice: null, reminders: true, now: NOW });
  assert.doesNotMatch(text(m), /null|undefined|NaN/);
  assert.doesNotMatch(text(m), /review|stars|testimonial/i);
});

test('after the trial: proof comes from the workspace itself, and the total names the seats needed', () => {
  const m = model('post', { workspace: 'acme', seatPrice: '$12.00', endedAt: '2026-12-01T12:00:00Z', usage: { tables: 4, records: 212, people: 3 }, seats: 2, architect: true });
  assert.equal(m.kind, 'post');
  assert.match(m.headline, /acme/);
  assert.match(m.lead, /December 1/);
  const proof = m.sections.find((s) => s.id === 'proof');
  assert.deepEqual(proof.stats.map((s) => s.value), ['212', '4', '3']);
  const price = m.sections.find((s) => s.id === 'price');
  assert.ok(price.rows.some((r) => r.value === '$24.00 a month'));
  assert.equal(m.cta, 'Buy seats');
});

test('after the trial: a person who is not an Architect gets no button, and is told who buys', () => {
  const m = model('post', { workspace: 'acme', seatPrice: '$12.00', endedAt: '2026-12-01T12:00:00Z', usage: { tables: 1, records: 1, people: 1 }, seats: 1, architect: false });
  assert.equal(m.cta, null);
  assert.match(m.fine, /Architect/);
  assert.doesNotMatch(text({ ...m, cta: 'none' }), /null|undefined|NaN/);
});

test('both screens carry at least three sections: a reason, a price and the questions', () => {
  for (const m of [
    model('pre', { days: 14, seatPrice: '$12.00', reminders: true, now: NOW }),
    model('post', { workspace: 'acme', seatPrice: '$12.00', endedAt: '2026-12-01T12:00:00Z', usage: { tables: 1, records: 1, people: 1 }, seats: 1, architect: true }),
  ]) {
    assert.ok(m.sections.length >= 3);
    assert.deepEqual(m.sections.slice(-2).map((s) => s.id), ['price', 'faq'], m.kind);
  }
});
