import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Weave } from '../src/engine.js';
import { startServer } from '../src/server.js';
import { tempDir } from './lib/temp.mjs';
import { backup, restore } from '../src/backup.js';
import * as Shares from '../src/shares.js';
import '../public/page-answers-core.js';

const Core = globalThis.weavePageAnswers;
const shaOf = (text) => createHash('sha256').update(text).digest('hex');
const questions = [
  { id: 'tags', question: 'Due date tags', options: ['Build', 'Skip'] },
  { id: 'wait', question: 'Waiting list', options: ['Build', 'Skip'] },
];
const pageOf = (list = questions, extra = '') => `<!doctype html><script type="application/json" id="weave-questions">${JSON.stringify(list)}</script><h1>Pick</h1>${extra}`;
const upload = (text, name = 'review.html') => ({ name, mime: 'text/html', bytes: Buffer.from(text) });

function seed(w = new Weave()) {
  const owner = w.createAccount({ name: 'Robin', role: 'architect' });
  const other = w.createAccount({ name: 'Sam', role: 'editor' });
  const guest = w.createAccount({ name: 'Guest', role: 'observer' });
  w.createSpace({ name: 'Shelf' });
  const table = w.createTable({ space: 'Shelf', name: 'Task' }).id;
  w.addField(table, { name: 'Page', type: 'document', config: { kind: 'html', displayInline: true } });
  w.addField(table, { name: 'Introduction', type: 'attachments', config: { multiple: false, displayInline: true } });
  w.addField(table, { name: 'Evidence', type: 'attachments', config: { displayInline: true } });
  const id = w.createEntity(table, { name: 'Lending shelf', values: { Page: pageOf() } }).id;
  const file = w.attachToField(id, 'Introduction', upload(pageOf())).id;
  const as = (account, fn) => w.asAccount(w.verifyToken(account.token), fn);
  const answers = (ref = id) => w.readEntity(ref).answers ?? [];
  const seen = ({ field, file = null }) => Object.fromEntries([...Core.forPage(answers(), { field, file })].map(([ask, a]) => [ask, a.save]));
  const say = (body, who = owner) => as(who, () => w.answerPage(id, { seen: seen(body), ...body }));
  const pick = (choice, ask = 'tags', who = owner) => say({ field: 'Introduction', file, page: shaOf(pageOf()), answers: [{ ask, choice }] }, who);
  return { w, owner, other, guest, table, id, file, as, say, pick, answers };
}

test('a page names its questions in one JSON block, and a block weave cannot read says why', () => {
  assert.deepEqual(Core.parse(pageOf()), { questions, problem: null });
  assert.deepEqual(Core.parse('<h1>No questions</h1>'), { questions: [], problem: null });
  for (const [list, why] of [
    ['nope', /list of questions/],
    [[{ ...questions[0], id: 'Bad id' }], /id of lowercase/],
    [[questions[0], questions[0]], /share the id tags/],
    [[{ ...questions[0], question: ' ' }], /has no text/],
    [[{ ...questions[0], question: 'x'.repeat(161) }], /longer than 160/],
    [[{ ...questions[0], options: [] }], /1 to 8 options/],
    [[{ ...questions[0], options: ['x'.repeat(41)] }], /longer than 40/],
    [[{ ...questions[0], options: ['Build', 'Build'] }], /repeats an option/],
    [Array.from({ length: 61 }, (_, i) => ({ ...questions[0], id: `q${i}` })), /61 questions/],
  ]) {
    const read = Core.parse(pageOf(list));
    assert.deepEqual(read.questions, []);
    assert.match(read.problem, why);
  }
  assert.match(Core.parse('<script type="application/json" id="weave-questions">{</script>').problem, /valid JSON/);
  const [hidden] = Core.parse(pageOf([{ id: 'a', question: 'Keep\u202e it\u200b', options: ['Yes\n'] }])).questions;
  assert.deepEqual([hidden.question, hidden.options], ['Keep it', ['Yes']]);
});

test('a broken page of 5 MB is read for its questions in one pass', () => {
  for (const piece of ['<script ', '<script id="weave-questions" type="application/json">', 'weave-questions', '<']) {
    assert.equal(Core.parse(piece.repeat(Math.ceil(5_000_000 / piece.length))).questions.length, 0);
  }
  assert.deepEqual(Core.parse(`<p>About weave-questions</p>${pageOf()}`).questions, questions);
});

test('Save counts only a real press that began after the page stood still', () => {
  let t = 0;
  const g = Core.guard({ now: () => t, settle: 700 });
  g.stir(); g.drawn(); g.drawn();
  t = 400; g.press();
  t = 800;
  assert.equal(g.steady({ trusted: true }), false, 'the press began before the page settled');
  g.press();
  assert.equal(g.steady({ trusted: true }), true);
  assert.equal(g.steady({ trusted: false }), false, 'a scripted click is refused');
  assert.equal(g.steady({ trusted: true, key: true }), true);
  g.stir(); g.drawn(); g.drawn();
  assert.equal(g.steady({ trusted: true, key: true }), false);
  t = 3000;
  g.press(1700);
  assert.equal(g.steady({ trusted: true }), true);
  g.press(900);
  assert.equal(g.steady({ trusted: true }), false, 'a press counts from the moment it was made, not from when a busy page let it through');
});

const clocked = () => {
  const c = { t: 0 };
  c.g = Core.guard({ now: () => c.t, settle: 700 });
  c.run = (ms, front = true) => { for (const end = c.t + ms; c.t < end;) { c.t += 50; c.g.look(front); c.g.drawn(); } };
  c.press = (front = true) => { c.g.look(front, true); c.g.press(); return c.g.steady({ trusted: true }) ? 'saves' : c.g.refuse(); };
  return c;
};

test('Save refuses a press just after weave was not in front, and a browser that never reports focus is refused once', () => {
  const { g, run, press } = clocked();
  run(1000);
  assert.equal(press(), 'saves');
  run(300, false);
  run(200);
  assert.equal(press(), 'back', 'a small window was in front 0.2 seconds ago');
  run(700);
  assert.equal(press(), 'saves');
  g.leave();
  assert.equal(press(), 'back');
  run(200);
  g.stir();
  assert.equal(press(), 'back', 'the bar draws itself again after a return, and the return is still the reason');
  run(800);
  g.stir();
  assert.equal(press(), 'moved');
  run(5000, false);
  assert.equal(press(false), 'back');
  run(800, false);
  assert.equal(press(false), 'saves');
  run(100);
  run(100, false);
  run(100);
  assert.equal(press(), 'back', 'the focus report counts again once it has worked');
});

test('a screen that stood still refuses one press, and a page that is always busy does not block Save for good', () => {
  const c = clocked();
  const busy = () => { c.t += 600; c.g.look(true); c.run(400); };
  c.run(1000);
  c.t += 600;
  assert.equal(c.press(), 'still', 'as behind a dialog');
  c.run(150);
  assert.equal(c.press(), 'still', 'the second press of a double click');
  busy();
  assert.equal(c.press(), 'saves');
  c.g.begin();
  c.t += 600;
  assert.equal(c.press(), 'still', 'the next answer starts over');
});

test('the wait starts when a change is drawn, and not when it is made', () => {
  const c = clocked();
  c.run(1000);
  c.t += 600;
  assert.equal(c.press(), 'still');
  c.run(250);
  c.g.stir();
  c.t += 850;
  assert.equal(c.press(), 'moved', 'the change is made and the screen still shows the one before');
  c.run(700);
  assert.equal(c.press(), 'moved', 'two frames later the wait begins');
  c.run(100);
  assert.equal(c.press(), 'saves');
  c.g.press();
  c.g.stir();
  c.run(900);
  assert.equal(c.g.steady({ trusted: true }), false, 'a change while the press is held down');
});

test('watching that starts late is not read as a screen that stood still', () => {
  const c = clocked();
  c.t = 5000;
  c.g.begin();
  c.g.stir();
  c.run(300);
  assert.equal(c.press(), 'moved');
  c.run(700);
  assert.equal(c.press(), 'saves');
});

test('every page weave shows in a frame opens with its own version, before a byte of the page runs', async () => {
  const s = seed();
  const { server } = await startServer(s.w, { port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Authorization: `Bearer ${s.owner.token}` };
  const plain = '<!doctype html><script>plain()</script>';
  const file = s.w.attachToField(s.id, 'Evidence', upload(plain)).id;
  try {
    for (const [path, text] of [[`/e/${s.id}/doc/Page.html?inline=1`, pageOf()], [`/api/files/${s.file}?view`, pageOf()], [`/api/files/${file}?view`, plain]]) {
      const sent = await (await fetch(base + path, { headers })).text();
      const own = text.slice('<!doctype html>'.length);
      assert.ok(sent.endsWith(own), path);
      const head = sent.slice(0, -own.length);
      assert.match(head, new RegExp(`answers-open', page: '${shaOf(text)}'`), path);
    }
  } finally { server.close(); }
});

test('an answer keeps who, what, when and the SHA-256 of the page, for a file and for a document', () => {
  const s = seed();
  const before = Date.now();
  s.pick('Build');
  s.say({ field: 'Page', page: shaOf(pageOf()), answers: [{ ask: 'wait', choice: 'Skip' }] });
  const [file, doc] = s.answers();
  assert.deepEqual([file.field, file.file, file.ask, file.question, file.choice, file.by, file.page, file.current], ['Introduction', s.file, 'tags', 'Due date tags', 'Build', 'Robin', shaOf(pageOf()), true]);
  assert.deepEqual([doc.field, doc.file, doc.ask, doc.choice, doc.current], ['Page', undefined, 'wait', 'Skip', true]);
  assert.ok(Date.parse(file.at) >= before);
  assert.equal('actor' in file || 'fieldId' in file, false);
});

test('a page reads with its questions and version, and a page outside the field is not found', () => {
  const s = seed();
  assert.deepEqual(s.w.readPage(s.id, { field: 'Introduction', file: s.file }), { field: 'Introduction', file: s.file, page: shaOf(pageOf()), questions, problem: null, answers: [] });
  assert.equal(s.w.readPage(s.id, { field: 'Page' }).page, shaOf(pageOf()));
  const loose = s.w.attachFile(s.id, upload(pageOf(), 'loose.html')).id;
  assert.throws(() => s.w.readPage(s.id, { field: 'Introduction', file: loose }), /holds no page/);
  assert.throws(() => s.w.readPage(s.id, { field: 'Name' }), /holds no page/);
});

test('a page that changed, an unknown question and an unknown option are refused whole', () => {
  const s = seed();
  const good = { ask: 'tags', choice: 'Build' };
  const body = (answers, page = shaOf(pageOf())) => ({ field: 'Introduction', file: s.file, page, answers });
  assert.throws(() => s.say(body([good, { ask: 'nope', choice: 'Build' }])), /asks no question 'nope'/);
  assert.throws(() => s.say(body([good, { ask: 'wait', choice: 'Delete all' }])), /is not an answer/);
  assert.throws(() => s.say(body([good, { ask: 'tags', choice: 'Skip' }])), /answered twice/);
  assert.throws(() => s.say(body([])), /at least one/);
  assert.throws(() => s.say(body([good], null)), /version/);
  assert.throws(() => s.say(body([good], shaOf('older'))), (e) => e.code === 'stale');
  assert.deepEqual(s.answers(), []);
});

test('the newest answer stands, and an earlier page is named once the page changes', () => {
  const s = seed();
  s.pick('Skip');
  s.pick('Build');
  assert.deepEqual(s.answers().map((a) => a.choice), ['Build']);
  const changed = pageOf(questions, '<p>New price</p>');
  const next = s.as(s.owner, () => s.w.attachToField(s.id, 'Introduction', upload(changed))).id;
  const [old] = s.answers();
  assert.deepEqual([old.choice, old.current, old.replaced], ['Build', false, true]);
  assert.equal(Core.forPage(s.answers(), { field: 'Introduction', file: next }).get('tags').choice, 'Build');
  s.say({ field: 'Introduction', file: next, page: shaOf(changed), answers: [{ ask: 'tags', choice: 'Build' }] });
  assert.deepEqual(s.answers().map((a) => [a.file, a.choice, a.current]), [[next, 'Build', true]]);
});

test('two pages in one field keep their own answers', () => {
  const s = seed();
  const [a, b] = ['a', 'b'].map((n) => s.w.attachToField(s.id, 'Evidence', upload(pageOf(questions, n), `${n}.html`)).id);
  s.say({ field: 'Evidence', file: a, page: shaOf(pageOf(questions, 'a')), answers: [{ ask: 'tags', choice: 'Build' }] });
  s.say({ field: 'Evidence', file: b, page: shaOf(pageOf(questions, 'b')), answers: [{ ask: 'tags', choice: 'Skip' }] });
  assert.equal(Core.forPage(s.answers(), { field: 'Evidence', file: a }).get('tags').choice, 'Build');
  assert.equal(Core.forPage(s.answers(), { field: 'Evidence', file: b }).get('tags').choice, 'Skip');
});

test('Undo takes back the last save of the same person and nothing later', () => {
  const s = seed();
  s.pick('Skip');
  const { save } = s.pick('Build');
  assert.throws(() => s.as(s.other, () => s.w.undoAnswers(s.id, save)), /another person/);
  s.as(s.owner, () => s.w.undoAnswers(s.id, save));
  assert.deepEqual(s.answers().map((a) => a.choice), ['Skip']);
  assert.throws(() => s.as(s.owner, () => s.w.undoAnswers(s.id, save)), /nothing to undo/);
  const mine = s.pick('Build').save;
  s.pick('Skip', 'tags', s.other);
  assert.throws(() => s.as(s.owner, () => s.w.undoAnswers(s.id, mine)), (e) => e.code === 'conflict');
});

test('Activity keeps the save and the undo, and the workspace undo list never holds an answer', () => {
  const s = seed();
  const undo = s.as(s.owner, () => s.w.listUndo()).length;
  const { save } = s.pick('Build');
  s.as(s.owner, () => s.w.undoAnswers(s.id, save));
  const [saved, undone] = s.w.readEntity(s.id).activity.slice(-2);
  assert.deepEqual([saved.kind, saved.actor, saved.detail], ['page-answered', 'Robin', { field: 'Introduction', answers: [{ question: 'Due date tags', choice: 'Build' }] }]);
  assert.deepEqual([undone.kind, undone.detail], ['page-answer-undone', { field: 'Introduction', answers: [{ question: 'Due date tags', choice: 'Build' }] }]);
  assert.equal(s.as(s.owner, () => s.w.listUndo()).length, undo);
});

test('a field write, a create and an observer cannot make an answer', () => {
  const s = seed();
  assert.throws(() => s.w.updateEntity(s.id, { answers: [{ ask: 'tags', choice: 'Build' }] }));
  assert.throws(() => s.w.createEntity(s.table, { name: 'Forged', values: { answers: [] } }));
  assert.throws(() => s.w.createEntity(s.table, { name: 'Forged', answers: [{ ask: 'tags', choice: 'Build' }] }));
  assert.throws(() => s.pick('Build', 'tags', s.guest), (e) => e.code === 'forbidden');
});

test('answers survive the trash, a renamed field, a trashed field and a reopened file', () => {
  const dir = tempDir('page-answers-');
  const path = join(dir, 'w.db');
  const s = seed(new Weave({ path }));
  s.pick('Build');
  s.w.deleteEntity(s.id);
  s.w.restoreEntity(s.id);
  s.w.updateField(s.table, 'Introduction', { name: 'Opening' });
  assert.deepEqual(s.answers().map((a) => [a.field, a.choice]), [['Opening', 'Build']]);
  s.w.deleteField(s.table, 'Opening');
  assert.deepEqual(s.answers(), []);
  s.w.restoreField(s.table, 'Opening');
  s.w.store.close();
  const again = new Weave({ path });
  assert.deepEqual(again.readEntity(s.id).answers.map((a) => [a.choice, a.current]), [['Build', true]]);
  again.store.close();
});

test('answers survive export and import, and an import over the network marks what it brought', () => {
  const s = seed();
  s.pick('Build');
  const dump = JSON.parse(JSON.stringify(s.w.exportJSON()));
  const local = new Weave();
  local.importJSON(dump);
  assert.deepEqual(local.readEntity(s.id).answers.map((a) => [a.choice, a.by, a.current, a.imported]), [['Build', 'Robin', true, undefined]]);
  s.w.importJSON(structuredClone(dump), { remote: true });
  assert.equal(s.answers()[0].imported, undefined, 'an answer this workspace already held stays as it was');
  dump.entities[s.id].answers[0].choice = 'Skip';
  s.w.importJSON(dump, { remote: true });
  assert.ok(Date.parse(s.answers()[0].imported) > 0, 'a changed answer says it came in with an import');
});

test('an import over the network cannot turn a standing answer around unmarked', () => {
  const s = seed();
  s.pick('Skip');
  s.pick('Build');
  const dump = () => JSON.parse(JSON.stringify(s.w.exportJSON()));
  const clean = dump();
  const tries = {
    'a deleted row': (d) => { d.entities[s.id].answers.pop(); },
    'rows in another order': (d) => { d.entities[s.id].answers.reverse(); },
    'a second record under the same inner id': (d) => { const twin = structuredClone(d.entities[s.id]); delete d.entities[s.id]; d.entities['00000000-0000-4000-8000-000000000001'] = twin; },
  };
  for (const [what, change] of Object.entries(tries)) {
    const d = structuredClone(clean);
    change(d);
    s.w.importJSON(d, { remote: true });
    const rows = Object.values(s.w.state.entities).flatMap((e) => e.answers ?? []);
    assert.ok(rows.length && rows.every((a) => Date.parse(a.imported) > 0), `${what} is marked`);
    s.w.importJSON(structuredClone(clean));
  }
  for (const answers of ['no', { length: 1 }, [null, 7, { ask: 'tags' }], [{ ...clean.entities[s.id].answers[0], choice: 5 }]]) for (const remote of [true, false]) {
    const d = structuredClone(clean);
    d.entities[s.id].answers = answers;
    s.w.importJSON(d, { remote });
    assert.deepEqual(s.answers(), [], 'rows that are no answers are dropped and the record still reads');
  }
});

test('answers survive a backup and its restore', async () => {
  const dir = tempDir('page-answers-');
  const from = join(dir, 'from');
  const into = join(dir, 'into');
  for (const d of [from, into]) mkdirSync(d);
  const s = seed(new Weave({ path: join(from, 'w.db') }));
  s.pick('Build');
  const made = await backup({ dataDir: from, out: join(dir, 'out'), env: {} });
  s.w.store.close();
  await restore({ source: made.path, dataDir: into, env: {} });
  const again = new Weave({ path: join(into, 'w.db') });
  assert.deepEqual(again.readEntity(s.id).answers.map((a) => [a.choice, a.by, a.current]), [['Build', 'Robin', true]]);
  again.store.close();
});

test('a duplicate takes the page and its answers, each naming the record it came from', () => {
  const s = seed();
  s.pick('Build');
  s.say({ field: 'Page', page: shaOf(pageOf()), answers: [{ ask: 'wait', choice: 'Skip' }] });
  const copy = s.as(s.owner, () => s.w.duplicateEntity(s.id, { answers: true }));
  assert.notEqual(copy.raw.Introduction[0], s.file, 'the copy holds its own file');
  assert.deepEqual(copy.answers.map((a) => [a.field, a.file, a.choice, a.by, a.current, a.copied]), [
    ['Introduction', copy.raw.Introduction[0], 'Build', 'Robin', true, 'Shelf/Task#1'],
    ['Page', undefined, 'Skip', 'Robin', true, 'Shelf/Task#1'],
  ]);
  s.w.deleteFile(copy.id, copy.raw.Introduction[0]);
  s.w.deleteEntity(copy.id, { hard: true });
  assert.equal(s.w.readFile(s.file).bytes.toString(), pageOf(), 'the original still holds its page');
  assert.deepEqual(s.answers().map((a) => a.current), [true, true]);
  assert.equal(s.w.duplicateEntity(s.id).answers, undefined, 'answers come along only when a person duplicates');
});

test('an answer given while another person held a pick is never replaced unseen', () => {
  const s = seed();
  const body = { field: 'Introduction', file: s.file, page: shaOf(pageOf()), answers: [{ ask: 'tags', choice: 'Build' }] };
  s.pick('Skip', 'tags', s.other);
  assert.throws(() => s.say({ ...body, seen: {} }), (e) => e.code === 'conflict' && /answered since you read it/.test(e.message));
  assert.throws(() => s.say({ ...body, seen: undefined }), (e) => e.code === 'conflict');
  assert.deepEqual(s.answers().map((a) => [a.choice, a.by]), [['Skip', 'Sam']]);
  s.say(body);
  assert.deepEqual(s.answers().map((a) => [a.choice, a.by]), [['Build', 'Robin']]);
});

test('the version of a page is read again when the stored bytes change', () => {
  const s = seed();
  s.pick('Build');
  assert.equal(s.answers()[0].current, true);
  const dump = JSON.parse(JSON.stringify(s.w.exportJSON()));
  dump.fileBlobs[s.file] = Buffer.from(pageOf(questions, '<p>Other</p>')).toString('base64');
  s.w.importJSON(dump);
  assert.equal(s.answers()[0].current, false);
  delete s.w.state.fileBlobs[s.file];
  assert.equal(s.answers()[0].current, false, 'a page whose bytes are gone is no longer current');
});

test('a move to another table carries the answers of a document that moved and names what stayed', () => {
  const s = seed();
  s.pick('Build');
  s.say({ field: 'Page', page: shaOf(pageOf()), answers: [{ ask: 'wait', choice: 'Skip' }] });
  const to = s.w.createTable({ space: 'Shelf', name: 'Done' }).id;
  s.w.addField(to, { name: 'Page', type: 'document', config: { kind: 'html' } });
  const { moved } = s.w.bulk([s.id], 'move', { table: 'Done' });
  assert.deepEqual(s.answers(moved[0].to).map((a) => [a.field, a.choice, a.current]), [['Page', 'Skip', true]]);
  assert.ok(moved[0].skipped.includes('answers'));
});

async function hosted() {
  const s = seed();
  const session = (name) => s.w.createSession(name).token;
  const cookie = (name) => ({ Cookie: `wv_session_${s.w.state.meta.id}=${session(name)}`, 'sec-fetch-site': 'same-origin' });
  const mine = cookie('Robin');
  const theirs = cookie('Guest');
  s.w.setRequireAuth(true);
  const { server } = await startServer(s.w, { port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, headers = mine) => {
    const r = await fetch(`${base}/api/entities/${s.id}/${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  };
  const body = { field: 'Introduction', file: s.file, page: shaOf(pageOf()), answers: [{ ask: 'tags', choice: 'Build' }] };
  return { ...s, base, server, mine, theirs, call, body };
}

test('a signed-in person saves, undoes and reads over HTTP', async () => {
  const s = await hosted();
  try {
    const page = await s.call('GET', `page?field=Introduction&file=${s.file}`);
    assert.deepEqual([page.status, page.body.page, page.body.questions.length, page.body.answering], [200, shaOf(pageOf()), 2, 'open']);
    const saved = await s.call('POST', 'answers', s.body);
    assert.deepEqual([saved.status, saved.body.answers[0].by], [200, 'Robin'], JSON.stringify(saved.body));
    const undone = await s.call('POST', 'answers/undo', { save: saved.body.save });
    assert.deepEqual([undone.status, undone.body.answers], [200, []]);
  } finally { s.server.close(); }
});

test('a token, an app connection, a cross-origin call, an observer and a share link cannot save, undo or copy', async () => {
  const s = await hosted();
  try {
    const bearer = { Authorization: `Bearer ${s.owner.token}` };
    const { save } = (await s.call('POST', 'answers', s.body)).body;
    const share = Shares.mint(s.w, { scope: { kind: 'entity', id: s.id }, mode: 'edit' });
    for (const [path, body] of [['answers', { ...s.body, answers: [{ ask: 'wait', choice: 'Build' }] }], ['answers/undo', { save }]]) {
      for (const [who, headers] of Object.entries({
        token: { ...bearer, 'sec-fetch-site': 'same-origin' },
        'token beside a session': { ...s.mine, ...bearer },
        'another site': { ...s.mine, 'sec-fetch-site': 'cross-site' },
        'no site and no origin named': { Cookie: s.mine.Cookie },
        'an origin of its own': { Cookie: s.mine.Cookie, Origin: 'null' },
        'another port': { Cookie: s.mine.Cookie, Origin: 'http://127.0.0.1:1' },
        observer: s.theirs,
        nobody: {},
        'share link': { Authorization: `Bearer ${share.token}`, 'sec-fetch-site': 'same-origin' },
      })) {
        const r = await s.call('POST', path, body, headers);
        assert.ok([401, 403, 404].includes(r.status), `${who} on ${path} got ${r.status}`);
      }
    }
    assert.deepEqual(s.answers().map((a) => [a.ask, a.choice]), [['tags', 'Build']]);
    const mcp = (name, args) => fetch(`${s.base}/api/mcp`, { method: 'POST', headers: { ...bearer, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }).then((r) => r.text());
    await mcp('weave_update_entity', { entity: s.id, values: { answers: [] } });
    await mcp('weave_call', { name: 'weave_undo', args: { steps: 3 } });
    assert.equal(s.w.state.entities[s.id].answers.length, 1, 'an agent undo never takes an answer back');
    assert.match(await mcp('weave_get_entity', { entity: s.id }), /Due date tags.*Build/);
  } finally { s.server.close(); }
});

test('a browser that names no site, as over plain http, is known by its origin', async () => {
  const s = await hosted();
  try {
    const r = await s.call('POST', 'answers', s.body, { Cookie: s.mine.Cookie, Origin: s.base });
    assert.deepEqual([r.status, r.body.answers?.length], [200, 1], JSON.stringify(r.body));
  } finally { s.server.close(); }
});

test('the page says who can answer: nobody without an account, and nobody signed out', async () => {
  const s = await hosted();
  const w = new Weave();
  w.createSpace({ name: 'Shelf' });
  const table = w.createTable({ space: 'Shelf', name: 'Task' }).id;
  w.addField(table, { name: 'Page', type: 'document', config: { kind: 'html' } });
  const id = w.createEntity(table, { name: 'Open', values: { Page: pageOf() } }).id;
  const { server } = await startServer(w, { port: 0 });
  try {
    const token = await s.call('GET', `page?field=Introduction&file=${s.file}`, null, { Authorization: `Bearer ${s.owner.token}` });
    assert.equal(token.body.answering, 'signed-out');
    const open = await fetch(`http://127.0.0.1:${server.address().port}/api/entities/${id}/page?field=Page`).then((r) => r.json());
    assert.equal(open.answering, 'no-accounts');
  } finally { s.server.close(); server.close(); }
});

test('Duplicate carries answers for a person and none for a token', async () => {
  const s = await hosted();
  try {
    await s.call('POST', 'answers', s.body);
    const mine = await s.call('POST', 'duplicate', {});
    assert.deepEqual([mine.status, mine.body.answers?.map((a) => a.choice)], [201, ['Build']]);
    const agent = await s.call('POST', 'duplicate', {}, { Authorization: `Bearer ${s.owner.token}` });
    assert.deepEqual([agent.status, agent.body.answers], [201, undefined]);
  } finally { s.server.close(); }
});

test('a page in a hidden space answers nobody who cannot open it', async () => {
  const s = await hosted();
  try {
    s.w.updateSpace('Shelf', { access: 'private' });
    const r = await s.call('GET', `page?field=Introduction&file=${s.file}`, null, s.theirs);
    assert.ok([403, 404].includes(r.status), String(r.status));
  } finally { s.server.close(); }
});
