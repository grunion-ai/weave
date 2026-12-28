import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { startServer } from '../src/server.js';
import { MAX_TRIES, WINDOW_MS } from '../src/applet.js';
import { GUIDES } from '../src/handbook.js';
import { tempDir } from './lib/temp.mjs';

const PASSCODE = '11243947';

async function stand(passcode = PASSCODE) {
  const dir = tempDir('weave-applet-');
  const w = new Weave({ path: join(dir, 'studio.json') });
  w.state.meta.name = 'studio';
  const space = w.createSpace({ name: 'Product' });
  const db = w.createTable({ space: space.id, name: 'Task' });
  w.addField(db.id, { name: 'Priority', type: 'select', config: { options: ['P0', 'P1', 'P2', 'P3'] } });
  w.addField(db.id, { name: 'Due', type: 'date' });
  w.addField(db.id, {
    name: 'State',
    type: 'workflow',
    config: {
      states: [
        { id: 'open', name: 'Open', category: 'not-started', default: true },
        { id: 'in-progress', name: 'In Progress', category: 'in-progress' },
        { id: 'review', name: 'Review', category: 'in-progress' },
        { id: 'done', name: 'Done', category: 'done' },
        { id: 'canceled', name: 'Canceled', category: 'canceled' },
      ],
    },
  });
  const seeded = [
    w.createEntity(db.id, { Name: 'Design onboarding wizard', State: 'In Progress', Priority: 'P0' }),
    w.createEntity(db.id, { Name: 'Billing API migration', State: 'Open', Priority: 'P1' }),
    w.createEntity(db.id, { Name: 'Fix signup race condition', State: 'Done', Priority: 'P0' }),
  ];

  const prior = process.env.WEAVE_APPLET_PASSCODE;
  process.env.WEAVE_APPLET_PASSCODE = passcode;
  const { server } = await startServer(w, { port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, weave: w, db, tasks: seeded,
    stop() {
      server.close();
      if (prior === undefined) delete process.env.WEAVE_APPLET_PASSCODE;
      else process.env.WEAVE_APPLET_PASSCODE = prior;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const WORDS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');
const spell = (n) => WORDS[n] ?? String(n);
function appletRow() {
  const ref = GUIDES.find((g) => g.name === 'Environment reference');
  assert.ok(ref, 'the handbook has an Environment reference guide');
  const row = ref.doc.split('\n').find((line) => line.includes('`WEAVE_APPLET_PASSCODE`'));
  assert.ok(row, 'the Environment reference has a WEAVE_APPLET_PASSCODE row');
  return row;
}
const unlock = async (base, code = PASSCODE) => fetch(`${base}/t/unlock`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ passcode: code }),
});

const cookieFrom = (res) => (res.headers.get('set-cookie') ?? '').split(';')[0];

test('applet: the page is the keypad until the passcode is entered', async () => {
  const s = await stand();
  try {
    const res = await fetch(`${s.base}/t`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /wv-pad/, 'the locked page shows the keypad');
    assert.doesNotMatch(html, /Design onboarding wizard/, 'no task may leak into the locked page');
    assert.doesNotMatch(html, /Priority|In Progress/, 'nor may the schema');
    assert.doesNotMatch(html, new RegExp(PASSCODE), 'the passcode must never be served to the client');
  } finally { s.stop(); }
});

test('applet: a wrong passcode is refused and sets no cookie', async () => {
  const s = await stand();
  try {
    const res = await unlock(s.base, '00000000');
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('set-cookie'), null);
  } finally { s.stop(); }
});

test('applet: repeated wrong passcodes are rate-limited', async () => {
  const s = await stand();
  try {
    let last = null;
    for (let i = 0; i < 12; i++) last = await unlock(s.base, '00000000');
    assert.equal(last.status, 429, 'guessing must stop being cheap');
    assert.equal((await unlock(s.base)).status, 429);
  } finally { s.stop(); }
});

test('applet: the right passcode sets an HttpOnly, SameSite=Lax cookie', async () => {
  const s = await stand();
  try {
    const res = await unlock(s.base);
    assert.equal(res.status, 200);
    const raw = res.headers.get('set-cookie') ?? '';
    assert.match(raw, /^wv_applet=/);
    assert.match(raw, /HttpOnly/i, 'script-written cookies are capped at 7 days by WebKit');
    assert.match(raw, /SameSite=Lax/i, 'the unlock POST has no CSRF token; SameSite is the defence');
    assert.match(raw, /Max-Age=\d{6,}/, 'the phone should stay unlocked');
    assert.doesNotMatch(raw, new RegExp(PASSCODE), 'the cookie must not carry the passcode');
  } finally { s.stop(); }
});

test('applet: the page renders the app once the cookie is present', async () => {
  const s = await stand();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    const html = await (await fetch(`${s.base}/t`, { headers: { cookie } })).text();
    assert.match(html, /wv-compose/, 'the unlocked page is the task list');
    assert.doesNotMatch(html, /id="gate"/, 'the keypad is gone once unlocked');
  } finally { s.stop(); }
});

test('applet: task data is refused without the cookie', async () => {
  const s = await stand();
  try {
    const res = await fetch(`${s.base}/t/data`);
    assert.equal(res.status, 401);
    const body = await res.text();
    assert.doesNotMatch(body, /Design onboarding wizard/);
  } finally { s.stop(); }
});

test('applet: a forged cookie is refused', async () => {
  const s = await stand();
  try {
    const res = await fetch(`${s.base}/t/data`, { headers: { cookie: 'wv_applet=' + 'a'.repeat(64) } });
    assert.equal(res.status, 401);
  } finally { s.stop(); }
});

test('applet: data opens on the active states, newest edit first', async () => {
  const s = await stand();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    const data = await (await fetch(`${s.base}/t/data`, { headers: { cookie } })).json();
    const names = data.items.map((i) => i.name);
    assert.ok(!names.includes('Fix signup race condition'), 'Done is not in the active view');
    assert.equal(names.length, 2);

    const older = data.items[data.items.length - 1];
    await fetch(`${s.base}/t/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ id: older.id, state: 'Review' }),
    });
    const after = await (await fetch(`${s.base}/t/data`, { headers: { cookie } })).json();
    assert.equal(after.items[0].id, older.id, 'the row you just touched sorts first');
  } finally { s.stop(); }
});

test('applet: ?scope=all includes the finished rows', async () => {
  const s = await stand();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    const data = await (await fetch(`${s.base}/t/data?scope=all`, { headers: { cookie } })).json();
    assert.equal(data.items.length, 3);
  } finally { s.stop(); }
});

test('applet: creating a task needs only a name and starts Open', async () => {
  const s = await stand();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    const res = await fetch(`${s.base}/t/data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: 'Call the print shop' }),
    });
    assert.equal(res.status, 201);
    const row = await res.json();
    assert.equal(row.name, 'Call the print shop');
    assert.equal(row.fields.State, 'Open', 'the default state comes from the field, not from the applet');
    const data = await (await fetch(`${s.base}/t/data`, { headers: { cookie } })).json();
    assert.equal(data.items[0].name, 'Call the print shop', 'a new task is the newest edit');
  } finally { s.stop(); }
});

test('applet: creating a task is refused without the cookie', async () => {
  const s = await stand();
  try {
    const res = await fetch(`${s.base}/t/data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'should not exist' }),
    });
    assert.equal(res.status, 401);
    assert.equal(s.weave.query('Product/Task').items.filter((i) => i.name === 'should not exist').length, 0);
  } finally { s.stop(); }
});

test('applet: a state change is refused unless the state is one the table knows', async () => {
  const s = await stand();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    const id = s.tasks[0].id;
    const bad = await fetch(`${s.base}/t/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ id, state: 'Shipped' }),
    });
    assert.equal(bad.status, 400);
    const ok = await fetch(`${s.base}/t/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ id, state: 'Done' }),
    });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).fields.State, 'Done');
  } finally { s.stop(); }
});

test('applet: the applet only ever reaches its own table', async () => {
  const s = await stand();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    const other = s.weave.createTable({ space: s.weave.findSpace('Product').id, name: 'Secret' });
    const row = s.weave.createEntity(other.id, { Name: 'salaries' });
    const res = await fetch(`${s.base}/t/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ id: row.id, state: 'Done' }),
    });
    assert.equal(res.status, 404, 'the applet is scoped to Product/Task');
  } finally { s.stop(); }
});

test('applet: a file attaches to a task and comes back on it', async () => {
  const s = await stand();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    const id = s.tasks[0].id;
    const res = await fetch(`${s.base}/t/file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ id, name: 'estimate.pdf', mime: 'application/pdf', contentBase64: Buffer.from('%PDF-1.4 roof').toString('base64') }),
    });
    assert.equal(res.status, 201);
    const file = await res.json();
    assert.equal(file.name, 'estimate.pdf');

    const one = await (await fetch(`${s.base}/t/entity/${id}`, { headers: { cookie } })).json();
    assert.equal(one.files.length, 1);
    assert.equal(one.files[0].id, file.id);

    const blob = await fetch(`${s.base}/t/file/${file.id}`, { headers: { cookie } });
    assert.equal(blob.status, 200);
    assert.match(await blob.text(), /roof/);
    assert.equal((await fetch(`${s.base}/t/file/${file.id}`)).status, 401, 'blobs are gated too');
  } finally { s.stop(); }
});

test('applet: with no passcode configured there is no applet at all', async () => {
  const prior = process.env.WEAVE_APPLET_PASSCODE;
  delete process.env.WEAVE_APPLET_PASSCODE;
  const dir = tempDir('weave-applet-off-');
  const w = new Weave({ path: join(dir, 'studio.json') });
  const { server } = await startServer(w, { port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/t`);
    assert.equal(res.status, 404, 'an unconfigured applet must not serve a gate to guess at');
  } finally {
    server.close();
    if (prior !== undefined) process.env.WEAVE_APPLET_PASSCODE = prior;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applet: the Environment reference counts the wrong answers the gate really allows (Issue #814)', async () => {
  const s = await stand();
  try {
    const wrong = [];
    for (let i = 0; i < MAX_TRIES; i++) wrong.push((await unlock(s.base, '00000000')).status);
    assert.deepEqual(wrong, Array(MAX_TRIES).fill(401), `the gate takes ${MAX_TRIES} wrong answers before it locks`);
    assert.equal((await unlock(s.base, '00000000')).status, 429, `wrong answer ${MAX_TRIES + 1} is refused, not counted`);
    assert.equal((await unlock(s.base)).status, 429, 'the right passcode is refused too while the window holds');
    const row = appletRow();
    assert.ok(row.includes(`${spell(MAX_TRIES)} wrong`), `the row counts ${spell(MAX_TRIES)} wrong answers, not whatever it says now: ${row}`);
    assert.ok(row.includes(`inside ${spell(WINDOW_MS / 60000)} minutes`), `the row names the ${spell(WINDOW_MS / 60000)}-minute window: ${row}`);
    assert.match(row, /`429`/, 'the row names the status a locked gate answers');
  } finally { s.stop(); }
});

test('applet: the Environment reference says an unset passcode shuts the applet, not opens it (Issue #814)', async () => {
  const prior = process.env.WEAVE_APPLET_PASSCODE;
  delete process.env.WEAVE_APPLET_PASSCODE;
  const dir = tempDir('weave-applet-doc-');
  const w = new Weave({ path: join(dir, 'studio.json') });
  const { server } = await startServer(w, { port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/t`);
    assert.equal(res.status, 404, 'an unset passcode leaves no applet to reach');
    const row = appletRow();
    assert.match(row, /`404`/, 'the row names what an unset passcode answers');
    assert.doesNotMatch(row, /opens to anyone/, 'an unset passcode shuts the applet; the row must not promise the opposite');
  } finally {
    server.close();
    if (prior !== undefined) process.env.WEAVE_APPLET_PASSCODE = prior;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applet: the passcode never reaches the workspace file or the export', async () => {
  const s = await stand();
  try {
    await unlock(s.base);
    const dump = JSON.stringify(s.weave.exportJSON());
    assert.doesNotMatch(dump, new RegExp(PASSCODE), 'the passcode lives in the environment, not in the data');
  } finally { s.stop(); }
});

test('serve: the host is a choice, and loopback is the default', async () => {
  const { readFileSync } = await import('node:fs');
  const bin = readFileSync(new URL('../bin/weave.js', import.meta.url), 'utf8');
  assert.match(bin, /flags\.host \?\? process\.env\.WEAVE_HOST \?\? '127\.0\.0\.1'/,
    'the phone needs --host to reach the applet, and nothing else may widen the bind');
  assert.match(bin, /startServer\(w, \{ port, host, build: buildInfo[^}]*\}\)/);

  const dir = tempDir('weave-host-');
  const w = new Weave({ path: join(dir, 'studio.json') });
  const { server } = await startServer(w, { port: 0, host: '0.0.0.0' });
  try {
    assert.equal(server.address().address, '0.0.0.0', 'startServer honours the host it is given');
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applet: the bug sheet speaks the shape /api/bug-report accepts', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
  assert.match(src, /categories:/, 'the endpoint reads body.categories');
  assert.match(src, /\bnote[,:]/, 'the endpoint reads body.note');
  assert.doesNotMatch(src, /symptoms: \[\.\.\.picked\]/, 'symptoms/description was the shape that 400ed');
  assert.match(src, /res\.ok/, 'the applet must check the response before saying it was reported');

  const { BUG_CATEGORIES } = await import('../src/bugreport.js');
  const ids = BUG_CATEGORIES.map((c) => c.id);
  for (const id of ids) {
    assert.ok(src.includes(`'${id}'`), `the sheet offers the real category '${id}'`);
  }
});

test('applet: a report filed the way the applet files it becomes an Issue', async () => {
  const { seedWeaver } = await import('../src/weaver-seed.js');
  const dir = tempDir('weave-bug-');
  const prior = process.env.WEAVE_APPLET_PASSCODE;
  process.env.WEAVE_APPLET_PASSCODE = PASSCODE;
  const w = new Weave({ path: join(dir, 'studio.json') });
  w.state.meta.name = 'studio';
  const docs = new Weave({ path: join(dir, 'weave.json') });
  seedWeaver(docs);
  const { server } = await startServer(w, { port: 0, workspaces: { weave: docs } });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/api/bug-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        categories: ['broken-ui'],
        note: 'The chips wrap onto three lines on the phone',
        events: [],
        client: { surface: 'task applet', url: '/w/studio/t', ua: 'iPhone' },
      }),
    });
    const raw = await res.text();
    assert.equal(res.status, 201, raw);
    const filed = JSON.parse(raw);
    assert.ok(filed.publicId, 'a filed report comes back with the issue number to show the reporter');
    const issues = docs.query('Development/Issue');
    assert.ok(issues.items.some((i) => /chips wrap/.test(JSON.stringify(i))), 'the note reaches the Issue');
  } finally {
    server.close();
    if (prior === undefined) delete process.env.WEAVE_APPLET_PASSCODE;
    else process.env.WEAVE_APPLET_PASSCODE = prior;
    rmSync(dir, { recursive: true, force: true });
  }
});

async function standStage() {
  const dir = tempDir('weave-applet-stage-');
  const w = new Weave({ path: join(dir, 'work.json') });
  w.state.meta.name = 'work';
  const space = w.createSpace({ name: 'Ops' });
  const db = w.createTable({ space: space.id, name: 'Job' });
  w.addField(db.id, { name: 'Urgency', type: 'select', config: { options: ['Now', 'Soon', 'Whenever'] } });
  w.addField(db.id, { name: 'Crew', type: 'text' });
  w.addField(db.id, {
    name: 'Stage',
    type: 'workflow',
    config: {
      states: [
        { id: 'backlog', name: 'Backlog', category: 'not-started', default: true },
        { id: 'doing', name: 'Doing', category: 'in-progress' },
        { id: 'shipped', name: 'Shipped', category: 'done' },
      ],
    },
  });
  const job = w.createEntity(db.id, { Name: 'Re-flash the sign', Stage: 'Doing', Urgency: 'Now', Crew: 'Ada' });
  const priorPass = process.env.WEAVE_APPLET_PASSCODE;
  const priorTable = process.env.WEAVE_APPLET_TABLE;
  process.env.WEAVE_APPLET_PASSCODE = PASSCODE;
  process.env.WEAVE_APPLET_TABLE = 'Ops/Job';
  const { server } = await startServer(w, { port: 0 });
  return {
    base: `http://127.0.0.1:${server.address().port}`, weave: w, db, job,
    stop() {
      server.close();
      if (priorPass === undefined) delete process.env.WEAVE_APPLET_PASSCODE; else process.env.WEAVE_APPLET_PASSCODE = priorPass;
      if (priorTable === undefined) delete process.env.WEAVE_APPLET_TABLE; else process.env.WEAVE_APPLET_TABLE = priorTable;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('applet: the workflow field is discovered, not assumed to be called State', async () => {
  const s = await standStage();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    const data = await (await fetch(`${s.base}/t/data`, { headers: { cookie } })).json();
    assert.equal(data.schema.workflow.field, 'Stage');
    assert.deepEqual(data.schema.workflow.states.map((x) => x.name), ['Backlog', 'Doing', 'Shipped']);
    assert.equal(data.items[0].fields.Stage, 'Doing');

    const res = await fetch(`${s.base}/t/state`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ id: s.job.id, state: 'Shipped' }),
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).fields.Stage, 'Shipped');
  } finally { s.stop(); }
});

test('applet: the active view follows the workflow categories, not state names', async () => {
  const s = await standStage();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    await fetch(`${s.base}/t/state`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ id: s.job.id, state: 'Shipped' }),
    });
    const active = await (await fetch(`${s.base}/t/data?scope=active`, { headers: { cookie } })).json();
    assert.equal(active.items.length, 0, 'a done-category state is not active, whatever it is called');
    const all = await (await fetch(`${s.base}/t/data?scope=all`, { headers: { cookie } })).json();
    assert.equal(all.items.length, 1);
  } finally { s.stop(); }
});

test('applet: a field added to the table shows up with no code change', async () => {
  const s = await standStage();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    s.weave.addField(s.db.id, { name: 'Bay', type: 'number' });
    s.weave.updateEntity(s.job.id, { Bay: 7 });
    const data = await (await fetch(`${s.base}/t/data`, { headers: { cookie } })).json();
    assert.ok(data.schema.fields.some((f) => f.name === 'Bay' && f.type === 'number'), 'the schema carries the new field');
    assert.equal(data.items[0].fields.Bay, 7, 'and the row carries its value');
  } finally { s.stop(); }
});

test('applet: the client renders from the schema rather than a field allowlist', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
  const client = src.slice(src.indexOf('const CLIENT = `'));
  for (const baked of ['t.priority', 't.due', 't.project', 't.assignee', "'State'"]) {
    assert.ok(!client.includes(baked), `the client must not bake in ${baked}`);
  }
  assert.match(client, /S = data\.schema/, 'the client takes its shape from the schema the server sends');
  assert.match(client, /S\.workflow/, 'the glyph and the swipe read the workflow field from it');
});

test('applet: the page cannot be pinched, and wears the real mark', async () => {
  const s = await stand();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    const html = await (await fetch(`${s.base}/t`, { headers: { cookie } })).text();
    assert.match(html, /maximum-scale=1/, 'a task list is not a document to zoom around');
    assert.match(html, /gesturestart/, 'Safari ignores user-scalable, so the gesture is refused directly');
    assert.doesNotMatch(html, /<img[^>]*weave-mark/, 'an <img> mark smears on iOS — inline it');
    assert.match(html, /class="wv-mark wv-mark-light"[^>]*>[\s\S]*?<mask id="mLA"/, 'the real mark, inlined, masks namespaced');
    assert.match(html, /class="wv-mark wv-mark-dark"[^>]*>[\s\S]*?<mask id="mDA"/);
  } finally { s.stop(); }
});

test('applet: the unlock tap is spent on the caret before the request', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
  const tap = src.slice(src.indexOf("if (buf.length !== 8) return;"), src.indexOf("MOUNT + '/unlock'"));
  assert.match(tap, /raiseKeyboard\(\)/, 'focus happens inside the tap, before any await');
  assert.doesNotMatch(src, /location\.replace\(MOUNT\)/, 'navigating away would spend the gesture');
  assert.match(src, /armFirstTouch/, 'a warm open has no gesture; the first touch supplies one');
});

test('applet: a resume gets a fresh first tap — blur on hide, re-arm on show', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
  const vis = src.slice(src.indexOf("addEventListener('visibilitychange'"), src.indexOf('armFirstTouch();') + 20);
  assert.match(vis, /input\.blur\(\)/, 'hide blurs the field so the next tap is a fresh focus');
  assert.match(vis, /armFirstTouch\(\)/, 'show re-arms the empty-space tap');
  assert.match(src, /grabArmed/, 'armFirstTouch is re-armable without stacking listeners');
});

test('applet: the locked page is the same page, with the keypad over it', async () => {
  const s = await stand();
  try {
    const locked = await (await fetch(`${s.base}/t`)).text();
    assert.match(locked, /wv-compose/, 'the field must exist to be focused inside the unlock tap');
    assert.match(locked, /id="gate"/);
  } finally { s.stop(); }
});

test('applet: the description is written from the page it is read on', async () => {
  const s = await stand();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    const id = s.tasks[1].id;
    const res = await fetch(`${s.base}/t/entity/${id}/doc`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ doc: '## Plan\n\n- call the vendor\n' }),
    });
    assert.equal(res.status, 200);
    assert.match((await res.json()).docHtml, /<h2/, 'it comes back rendered, ready to show');

    const one = await (await fetch(`${s.base}/t/entity/${id}`, { headers: { cookie } })).json();
    assert.match(one.doc, /call the vendor/, 'and raw, ready to edit again');

    assert.equal((await fetch(`${s.base}/t/entity/${id}/doc`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ doc: 'x' }),
    })).status, 401, 'writing prose is still writing');
  } finally { s.stop(); }
});

test('applet: a doc write with no recognized key is refused and changes nothing', async () => {
  const s = await stand();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    const id = s.tasks[1].id;
    const put = (body) => fetch(`${s.base}/t/entity/${id}/doc`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body),
    });

    const kept = await put({ doc: 'kept prose' });
    assert.equal(kept.status, 200);
    const { base } = await kept.json();
    const res = await put({ content: 'under the wrong key' });
    assert.equal(res.status, 400, 'the phone hears that its body was not understood');
    assert.match((await res.json()).error, /doc.*markdown|markdown.*doc/s);
    assert.equal(s.weave.getDoc(id), 'kept prose', 'and the document is still there');

    assert.equal((await put({ doc: '', base })).status, 200, 'clearing it on purpose still works, from the text it clears (Issue #1682)');
    assert.equal(s.weave.getDoc(id), '');
  } finally { s.stop(); }
});

test('applet: the description sheet writes on every way out, and on a pause', async () => {
  const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
  const doc = src.slice(src.indexOf('function editDoc('), src.indexOf('/* The bug reporter'));
  assert.match(src, /const DOC_PAUSE_MS = \d+;/, 'the typing pause is a named constant');
  assert.match(doc, /addEventListener\('input'/, 'typing schedules a write');
  assert.match(doc, /sheetClosing = /, 'closing the sheet, however it closes, writes first');
  assert.match(src, /const closeSheet = \(\) => \{[^}]*sheetClosing/, 'closeSheet runs the hook: scrim, Escape and Save all go through it');
  assert.match(src, /key === 'Escape'[^\n]*scrim\.click\(\)/, 'Escape is a way out, the same one the scrim is');
  assert.match(src, /addEventListener\('pagehide'/, 'the page going away writes the text');
  assert.match(doc, /keepalive: !!leaving/, 'a write started as the page leaves outlives it');
  assert.doesNotMatch(doc, /closeSheet\(\);\s*try/, 'Save no longer closes before it knows the write landed');
});

test('applet: the description answers to the name it has now', async () => {
  const s = await stand();
  try {
    s.weave.updateField(s.db.id, 'Description', { name: 'Notes' });
    const cookie = cookieFrom(await unlock(s.base));
    const one = await (await fetch(`${s.base}/t/entity/${s.tasks[1].id}`, { headers: { cookie } })).json();
    assert.equal(one.docField, 'Notes', 'the payload says which field the prose came from');

    const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
    assert.match(src, /full\.docField \|\| 'Description'/, 'the detail heading reads the name, not a literal');
    assert.ok(!/<h4>Description<\/h4>/.test(src), 'and neither does the edit sheet');
  } finally { s.stop(); }
});

test('applet: every task it makes starts with the defaults it was given', async () => {
  const prior = process.env.WEAVE_APPLET_DEFAULTS;
  process.env.WEAVE_APPLET_DEFAULTS = JSON.stringify({ Priority: 'P2' });
  const s = await stand();
  try {
    const cookie = cookieFrom(await unlock(s.base));
    const row = await (await fetch(`${s.base}/t/data`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: 'Swap the filter' }),
    })).json();
    assert.equal(row.fields.Priority, 'P2', 'the default is applied without the phone asking');
  } finally {
    s.stop();
    if (prior === undefined) delete process.env.WEAVE_APPLET_DEFAULTS; else process.env.WEAVE_APPLET_DEFAULTS = prior;
  }
});

test('applet: a blank deadline or tag set is still a chip you can tap', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
  assert.match(src, /emptyOnRow: \['date', 'multiselect'\]/, 'triage happens in the list');
  assert.match(src, /k-empty/, 'and the blank reads as a chip, not as nothing');
  assert.match(src, /editDoc/, 'the description is editable from the task page');
});

test('applet: the first tap is spent raising the keyboard, not wasted', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
  const arm = src.slice(src.indexOf('function armFirstTouch'), src.indexOf('if (LOCKED)'));
  assert.match(arm, /addEventListener\('click'/, 'WebKit grants the gesture on click, not pointerdown');
  assert.doesNotMatch(arm, /addEventListener\('pointerdown'/);

  const raise = src.slice(src.indexOf('function raiseKeyboard'), src.indexOf('function armFirstTouch'));
  assert.match(raise, /input\.blur\(\)/, 'blur then focus is what re-presents the keyboard');
  assert.match(raise, /input\.focus\(\)/);

  const warm = src.slice(src.indexOf('const touch = matchMedia'));
  assert.match(warm, /if \(!touch\)/, 'only a mouse gets the un-gestured caret');
});

test('applet: a date can be tapped, typed, or picked', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
  const ed = src.slice(src.indexOf('function editDate'), src.indexOf('The document, written'));
  assert.match(ed, /Today/, 'the answers people actually give come first');
  assert.match(ed, /Tomorrow/);
  assert.match(ed, /Next week/);
  assert.match(ed, /parseNaturalDate/, "weave's own parser reads what they type");
  assert.match(ed, /wv-calgrid/, 'and a month you can see, rather than a wheel you have to spin');
  assert.match(src, /nl-date\.js/, 'the parser is the shipped one, not a second opinion');
});

test('applet: the natural-language parser it leans on is the one weave ships', async () => {
  const { readFileSync } = await import('node:fs');
  const nl = readFileSync(new URL('../public/nl-date.js', import.meta.url), 'utf8');
  assert.match(nl, /root\.parseNaturalDate = parseNaturalDate/, 'the applet reads it off the window');
});

test('applet: bug reports are asked of the workspace that can file them', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
  assert.match(src, /'\/w\/weave\/api\/bug-report'/,
    'the Issue is filed into the weave docs workspace, so the applet asks that workspace directly');
  assert.doesNotMatch(src, /fetch\('\/api\/bug-report'/, 'never the un-prefixed path of whichever workspace the applet sits in');
});

test('applet: the bug reporter is the desktop one, parts and all', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
  for (const part of ['bugCore', 'createRecorder', 'describeTarget', 'clientContext', 'toggleCategory', 'canSubmit']) {
    assert.ok(src.includes(part), `the applet uses bug-core's ${part} rather than its own`);
  }
  assert.match(src, /bug-core\.js/, 'and loads the shipped file, not a copy of it');
  assert.match(src, /rec\.record\(\{ kind: 'api'/, 'requests ride along like they do on the desktop');

  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const fab = css.slice(css.indexOf('.bug-fab {'), css.indexOf('.bug-fab {') + 400);
  const flat = src.replace(/\s+/g, ' ');
  const step = css.match(/--wv-btn-md-h:\s*(\d+)px/)[1];
  assert.match(readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), /class: 'bug-fab wv-btn-md wv-btn-square'/, 'the desktop FAB is a square on the md button step (Feature #387)');
  for (const prop of [`width: ${step}px`, `height: ${step}px`]) assert.ok(flat.includes(prop.replace(': ', ':')), `and the applet's face matches on ${prop}`);
  assert.ok(fab.includes('opacity: .62') && flat.includes('opacity:.62'), 'both rest at .62');
  assert.ok(fab.includes('border-radius: var(--wv-radius-control)'), 'the desktop FAB takes the control radius step (Feature #385)');
  assert.match(flat, /\.wv-bug \.face\{[^}]*border-radius:6px/, "and the applet's face draws the same 6 px, since it loads no style.css");
  assert.ok(fab.includes('right: 18px'), 'the desktop sits 18px in, clear of the pane bar (Issue #1314)');
  assert.match(flat, /\.wv-bug\{[^}]*right:3px[^}]*width:44px/,
    'the applet sits 3px in with a 44pt box — the same face, back on the same margin');
  assert.match(src, /sharedGlobal\('LUCIDE_MOVING'\)\.bug/, 'the same vendored bug the desktop draws, and a missing icon set throws instead of drawing a blank box (Issue #1597)');
});

test('applet: the keyboard is armed on touchend, which iOS always fires', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
  const arm = src.slice(src.indexOf('function armFirstTouch'), src.indexOf('if (LOCKED)'));
  assert.match(arm, /addEventListener\('touchend', grab, true\)/,
    'WebKit synthesises no click on a plain div, so a click listener waits forever');
  assert.match(arm, /addEventListener\('click', grab, true\)/, 'click still covers the desktop');
});

test('applet: the field sits under the thumb and rides the keyboard', async () => {
  const s2 = await stand();
  try {
    const cookie = cookieFrom(await unlock(s2.base));
    const html = await (await fetch(`${s2.base}/t`, { headers: { cookie } })).text();
    const list = html.indexOf('class="wv-list"');
    const compose = html.indexOf('class="wv-compose"');
    assert.ok(list > 0 && compose > list, 'the compose bar comes after the list, so it sits at the bottom');
    assert.match(html, /visualViewport/, 'the keyboard overlays the viewport; the bar has to follow the visual one');
    assert.match(html, /\.wv-bug\{[^}]*bottom:calc\(70px/, 'and the bug button clears the bar');
  } finally { s2.stop(); }
});

test('applet: the date sheet offers chips, typing, and a month', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/applet.js', import.meta.url), 'utf8');
  const ed = src.slice(src.indexOf('function editDate'), src.indexOf('The document, written'));
  assert.match(ed, /data-q=/, 'the quick chips');
  assert.match(ed, /parseNaturalDate/, 'the typed answer');
  assert.match(ed, /for \(let i = 0; i < 42; i\+\+\)/, 'six rows always, so the sheet never jumps height');
  assert.match(ed, /data-mo="-1"/, 'and it pages by month');
  assert.match(ed, /done\(b\.dataset\.d\)/, 'a tapped day is the answer, not a step towards it');
});
