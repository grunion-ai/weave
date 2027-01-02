(function (root) {
  const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;
  const LIMITS = { questions: 60, options: 8, question: 160, option: 40, bytes: 100000 };
  const SETTLE_MS = 700;
  const BLIND_MS = 500;
  const plain = (value) => (typeof value === 'string' ? value.replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim() : '');

  function read(list) {
    if (!Array.isArray(list) || !list.length) return 'it is not a list of questions';
    if (list.length > LIMITS.questions) return `it holds ${list.length} questions, and a page can ask ${LIMITS.questions}`;
    const seen = new Set();
    const questions = [];
    for (const [i, item] of list.entries()) {
      const id = item?.id;
      const question = plain(item?.question);
      const options = Array.isArray(item?.options) ? item.options.map(plain) : [];
      const where = `question ${i + 1}`;
      if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(id)) return `${where} needs an id of lowercase letters, digits and dashes`;
      if (seen.has(id)) return `two questions share the id ${id}`;
      if (!question) return `${where} has no text`;
      if (question.length > LIMITS.question) return `${where} is longer than ${LIMITS.question} characters`;
      if (!options.length || options.length > LIMITS.options || options.some((o) => !o)) return `${where} needs 1 to ${LIMITS.options} options`;
      if (options.some((o) => o.length > LIMITS.option)) return `an option of ${where} is longer than ${LIMITS.option} characters`;
      if (new Set(options).size !== options.length) return `${where} repeats an option`;
      seen.add(id);
      questions.push({ id, question, options });
    }
    return questions;
  }

  function block(text) {
    for (let at = text.indexOf('weave-questions'), n = 0; at >= 0 && n < 50; at = text.indexOf('weave-questions', at + 1), n++) {
      const open = text.lastIndexOf('<', at);
      const close = text.indexOf('>', at);
      const tag = open >= 0 && close - open < 400 ? text.slice(open, close) : '';
      if (!/^<script\s/i.test(tag) || !/\sid=["']weave-questions["']/i.test(tag) || !/\stype=["']application\/json["']/i.test(tag)) continue;
      const end = /<\/script/i.exec(text.slice(close, close + LIMITS.bytes));
      return end ? text.slice(close + 1, close + end.index) : '';
    }
    return null;
  }

  function parse(text) {
    const found = block(String(text ?? ''));
    if (found == null) return { questions: [], problem: null };
    let list;
    try { list = JSON.parse(found); } catch (err) { return { questions: [], problem: `it is not valid JSON, ${err.message}` }; }
    const out = read(list);
    return typeof out === 'string' ? { questions: [], problem: out } : { questions: out, problem: null };
  }

  function standing(rows, present = () => false) {
    const byQuestion = new Map();
    for (const row of rows ?? []) {
      const key = `${row.fieldId}\n${row.ask}`;
      if (!byQuestion.has(key)) byQuestion.set(key, []);
      byQuestion.get(key).push(row);
    }
    const out = [];
    for (const list of byQuestion.values()) {
      const held = new Map();
      for (const row of list) if (row.file && present(row)) held.set(row.file, row);
      const last = list.at(-1);
      if (!held.has(last.file)) held.set(null, last);
      out.push(...held.values());
    }
    return out;
  }

  function forPage(answers, { field, file = null }) {
    const last = new Map();
    for (const a of answers ?? []) {
      if (a.field !== field || (a.file ?? null) !== file && !(file && a.replaced)) continue;
      const held = last.get(a.ask);
      if (!held || held.at <= a.at) last.set(a.ask, a);
    }
    return last;
  }

  function guard({ now = () => performance.now(), settle = SETTLE_MS } = {}) {
    let stirred = -Infinity;
    let down = -Infinity;
    let away = -Infinity;
    let blind = -Infinity;
    let excused = Infinity;
    let seen = now();
    let deaf = false;
    let undrawn = 0;
    const past = (at, key) => now() - at >= settle && (key || down - at >= settle);
    return {
      stir() { stirred = now(); undrawn = 2; },
      drawn() { if (undrawn) { undrawn--; stirred = now(); } },
      leave() { away = now(); },
      begin() { seen = now(); excused = Infinity; },
      look(front, pressing = false) {
        const at = now();
        if (front) deaf = false;
        if (!front && !deaf) away = at;
        if (at - seen > BLIND_MS) blind = at;
        if (pressing && !front) deaf = true;
        seen = at;
      },
      press(at = now()) { down = Math.min(at, now()); },
      steady: ({ trusted, key = false }) => trusted === true && !undrawn && past(stirred, key) && past(away, key) && (past(blind, key) || past(excused, key)),
      refuse(key = false) {
        if (undrawn || !past(away, key) || !past(stirred, key)) return stirred - away < settle ? 'back' : 'moved';
        excused = Math.min(excused, now());
        return 'still';
      },
    };
  }

  root.weavePageAnswers = { parse, plain, standing, forPage, guard, LIMITS, SETTLE_MS };
})(globalThis);
