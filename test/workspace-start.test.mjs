import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { startServer } from '../src/server.js';
import { createOidc } from '../src/oidc.js';
import { createBilling } from '../src/billing.js';
import { createForm } from '../src/forms.js';
import { startIdp } from './lib/idp.mjs';
import { tempDir } from './lib/temp.mjs';
import { hit, cookieOf, clerkAt } from './lib/host-request.mjs';
await import('../public/slug-core.js');
const { WeaveSlugs } = globalThis;

async function serve({ limits = { options: 1000, failed: 1000, slugs: 1000 }, rootArchitect = true, billing = null, openSignup = { on: false }, karaWorkspaces = [], mail = null } = {}) {
  const idp = await startIdp();
  try {
    const oidc = createOidc({ issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, name: 'Clerk' });
    const dir = tempDir('weave-start-');
    const pin = (w, name, role, subject) => {
      w.createAccount({ name, role });
      w.redeemIdentityInvite(w.linkIdentity(name, { issuer: idp.issuer }).code, { issuer: idp.issuer, subject });
    };
    for (const name of ['acme', 'other', 'weave']) {
      const w = new Weave({ path: join(dir, `${name}.db`), name });
      w.state.meta.name = name;
      if (name === 'acme') pin(w, 'eve', 'editor', 'user_eve');
      if (name === 'other') w.createAccount({ name: 'someone', role: 'architect' });
      if (karaWorkspaces.includes(name)) pin(w, 'Kara', 'editor', 'user_kara');
      if (name !== 'weave') w.setRequireAuth(true);
      w.save();
      w.store.close?.();
    }
    const main = new Weave({ path: join(dir, 'workspace.db'), name: 'Loft' });
    main.state.meta.name = 'Loft';
    const rootToken = main.createAccount({ name: 'Kara Novak', role: rootArchitect ? 'architect' : 'editor' }).token;
    main.redeemIdentityInvite(main.linkIdentity('Kara Novak', { issuer: idp.issuer }).code, { issuer: idp.issuer, subject: 'user_kara' });
    main.setRequireAuth(true);
    main.save();
    const { server, port } = await startServer(main, { port: 0, baseDomain: 'weave.test', origin: 'http://weave.test', oidc, limits, billing, openSignup, mail, trialMailEvery: 0 });
    const at = (host) => (method, path, opts) => hit(port, host, method, path, opts);
    const apex = at('weave.test');
    const follow = (location, opts) => { const u = new URL(location, 'http://weave.test'); return at(u.host)('GET', u.pathname + u.search, opts); };
    const signInAtStart = async (sub, claims = {}) => {
      const start = await apex('GET', '/api/auth/oidc/start?start=1');
      const back = idp.approve(start.headers.location, { sub, ...claims });
      const res = await follow(back.href, { cookie: cookieOf(start, 'wv_oidc') });
      return { res, cookie: cookieOf(res, 'wv_start') };
    };
    return { dir, main, port, at, apex, follow, signInAtStart, rootToken, idp, stop: () => { server.close(); idp.stop(); rmSync(dir, { recursive: true, force: true }); } };
  } catch (err) { idp.stop(); throw err; }
}

test('reserved: weave and grunion join the list, and the docs workspace keeps answering', async () => {
  for (const s of ['weave', 'grunion']) assert.equal(WeaveSlugs.formState(s), 'reserved', s);
  assert.equal(WeaveSlugs.formState('acme'), null);
  assert.equal(WeaveSlugs.formState('Acme'), 'invalid');
  const s = await serve({ openSignup: { on: true, limit: 10 } });
  try {
    const t = s.rootToken;
    assert.equal((await s.apex('GET', '/w/weave/api/workspace')).json().name, 'weave');
    assert.equal((await s.at('weave.weave.test')('GET', '/api/workspace')).json().name, 'weave');
    for (const name of ['weave', 'grunion', 'Grunion']) {
      const made = await s.apex('POST', '/api/workspaces', { token: t, body: { name } });
      assert.equal(made.status, 400, name);
      assert.equal(made.json().code, 'slug_reserved');
      assert.equal(made.json().error, WeaveSlugs.apiMessage('reserved', name.toLowerCase()));
    }
    assert.equal((await s.apex('PATCH', '/api/workspace', { token: t, body: { name: 'weave' } })).json().code, 'slug_reserved');
  } finally { s.stop(); }
});

test('availability: answers available, taken, reserved and invalid, only to a signed-in account, rate limited', async () => {
  const s = await serve({ limits: { options: 1000, failed: 1000, slugs: 6 } });
  try {
    const t = s.rootToken;
    const check = (slug) => s.apex('GET', `/api/workspaces/slug?slug=${encodeURIComponent(slug)}`, { token: t });
    assert.equal((await s.apex('GET', '/api/workspaces/slug?slug=acme')).status, 401, 'signed out learns nothing');
    const states = {};
    for (const slug of ['harbor-launch', 'acme', 'api', 'Not Valid']) states[slug] = (await check(slug)).json();
    assert.deepEqual(Object.fromEntries(Object.entries(states).map(([k, v]) => [k, v.state])), { 'harbor-launch': 'available', acme: 'taken', api: 'reserved', 'Not Valid': 'invalid' });
    assert.equal(states.acme.base, 'weave.test');
    await check('x1');
    await check('x2');
    assert.equal((await check('x3')).status, 429);
  } finally { s.stop(); }
});

test('create: the server re-checks, so a slug lost to a race is slug_taken with the same guidance', async () => {
  const s = await serve({ openSignup: { on: true, limit: 10 } });
  try {
    const t = s.rootToken;
    assert.equal((await s.apex('GET', '/api/workspaces/slug?slug=harbor', { token: t })).json().state, 'available');
    assert.equal((await s.apex('POST', '/api/workspaces', { token: t, body: { name: 'Harbor', slug: 'harbor' } })).status, 201);
    const lost = await s.apex('POST', '/api/workspaces', { token: t, body: { name: 'Harbor Two', slug: 'harbor' } });
    assert.equal(lost.status, 409);
    assert.deepEqual(lost.json(), { error: WeaveSlugs.apiMessage('taken', 'harbor'), code: 'slug_taken' });
    const bad = await s.apex('POST', '/api/workspaces', { token: t, body: { name: 'Harbor', slug: 'Har bor' } });
    assert.deepEqual([bad.status, bad.json().code], [400, 'slug_invalid'], 'a given slug is checked as typed, never folded');
    const titled = await s.apex('POST', '/api/workspaces', { token: t, body: { name: 'Design Crew', slug: 'crew' } });
    assert.equal(titled.json().name, 'crew');
    assert.equal((await s.apex('GET', '/w/crew/api/workspace')).status, 401, 'a new workspace on a public origin is walled from the start');
    const crew = new Weave({ path: join(s.dir, 'crew.db') });
    assert.deepEqual([crew.state.meta.title, crew.state.meta.requireAuth], ['Design Crew', true]);
    crew.store.close?.();
    const viaMcp = await s.apex('POST', '/api/mcp', { token: t, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'weave_workspace', arguments: { action: 'update', name: 'harbor' } } } });
    assert.equal(viaMcp.json().result.isError, true);
    assert.match(viaMcp.json().result.content[0].text, /belongs to another workspace\. Try the name of the person, team, project or mascot/);
  } finally { s.stop(); }
});

test('resume: a signed-in start visit goes straight to the last workspace and its last page (Issue #977)', async () => {
  const s = await serve({ openSignup: { on: true, limit: 10 } });
  try {
    const kara = await s.signInAtStart('user_kara');
    assert.equal((await s.apex('POST', '/api/start/workspaces', { cookie: kara.cookie, body: { name: 'Harbor', slug: 'harbor' } })).status, 201);
    await s.follow((await s.apex('GET', '/api/start/open/harbor', { cookie: kara.cookie })).headers.location);
    const start = await s.apex('GET', '/start', { cookie: kara.cookie });
    assert.deepEqual([start.status, start.headers.location], [302, '/api/start/open/harbor?to=resume']);
    const open = await s.apex('GET', start.headers.location, { cookie: kara.cookie });
    assert.equal(new URL(open.headers.location).host, 'harbor.weave.test');
    const landed = await s.follow(open.headers.location);
    assert.deepEqual([landed.status, landed.headers.location], [302, '/#/resume'], 'the workspace app turns the mark into the last page it had open');
    const picked = await s.apex('GET', '/start?pick=1', { cookie: kara.cookie });
    assert.equal(picked.status, 200, 'the in-app switcher can still ask for the list');
  } finally { s.stop(); }
});

test('resume: a deep link wins over the last workspace (Issue #977)', async () => {
  const s = await serve();
  try {
    const kara = await s.signInAtStart('user_kara');
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const moved = await s.apex('GET', `/e/${id}`, { cookie: kara.cookie });
    assert.deepEqual([moved.status, moved.headers.location], [301, `http://loft.weave.test/e/${id}`]);
  } finally { s.stop(); }
});

test('resume: a gone or revoked last workspace falls back to the first one this sign-in opens (Issue #977)', async () => {
  const s = await serve();
  try {
    const other = new Weave({ path: join(s.dir, 'other.db') });
    other.createAccount({ name: 'eve', role: 'editor' });
    other.redeemIdentityInvite(other.linkIdentity('eve', { issuer: s.idp.issuer }).code, { issuer: s.idp.issuer, subject: 'user_eve' });
    other.store.close?.();
    const eve = await s.signInAtStart('user_eve');
    await s.follow((await s.apex('GET', '/api/start/open/other', { cookie: eve.cookie })).headers.location);
    assert.equal((await s.apex('GET', '/start', { cookie: eve.cookie })).headers.location, '/api/start/open/other?to=resume');
    const revoke = new Weave({ path: join(s.dir, 'other.db') });
    revoke.deleteAccount('eve');
    revoke.store.close?.();
    assert.equal((await s.apex('GET', '/start', { cookie: eve.cookie })).headers.location, '/api/start/open/acme?to=resume');
  } finally { s.stop(); }
});

test('resume: a sign-in with no workspaces still gets the start page and its empty state (Issue #977)', async () => {
  const s = await serve();
  try {
    const nobody = await s.signInAtStart('user_nobody');
    const page = await s.apex('GET', '/start', { cookie: nobody.cookie });
    assert.equal(page.status, 200);
    assert.deepEqual((await s.apex('GET', '/api/start', { cookie: nobody.cookie })).json().rows, []);
  } finally { s.stop(); }
});

test('root: with the short apex sign-in gone, the rail cookie opens the last workspace on its own host', async () => {
  const s = await serve();
  try {
    const rail = (names) => s.apex('GET', '/', { cookie: `wv_rail=${names}` });
    const acme = await rail('acme,loft');
    assert.deepEqual([acme.status, acme.headers.location], [302, 'http://acme.weave.test/#/resume']);
    assert.equal((await rail('gone,loft')).headers.location, 'http://loft.weave.test/#/resume', 'a name no workspace holds is skipped');
    assert.equal((await rail('weave')).headers.location, '/start', 'the docs workspace is never a landing');
    assert.equal((await s.apex('GET', '/', { cookie: 'wv_rail=' })).headers.location, '/start');
    const kara = await s.signInAtStart('user_kara');
    assert.equal((await s.apex('GET', '/', { cookie: `${kara.cookie}; wv_rail=acme` })).headers.location, '/start', 'a held apex sign-in still lands through /start');
  } finally { s.stop(); }
});

test('resume: a pending invite keeps the list so it can be accepted', async () => {
  const s = await serve();
  try {
    const other = new Weave({ path: join(s.dir, 'other.db') });
    other.actor = 'someone';
    other.inviteMember({ email: 'eve@example.com', role: 'editor', issuer: s.idp.issuer });
    other.store.close?.();
    const eve = await s.signInAtStart('user_eve', { email: 'eve@example.com', email_verified: true });
    const start = await s.apex('GET', '/start', { cookie: eve.cookie });
    assert.equal(start.status, 200, 'eve opens acme, and the invite to other waits on the list');
    assert.ok((await s.apex('GET', '/api/start', { cookie: eve.cookie })).json().rows.some((r) => r.kind === 'invite'));
  } finally { s.stop(); }
});

test('links: an apex link to a row, table or space opens on the host of the workspace that holds it (Issue #992)', async () => {
  const s = await serve();
  try {
    const acme = new Weave({ path: join(s.dir, 'acme.db') });
    const space = acme.createSpace({ name: 'Deals' });
    const table = acme.createTable({ space: space.id, name: 'Deal' });
    const row = acme.createEntity(table.id, { Name: 'Receivables' });
    acme.save();
    acme.store.close?.();
    const eve = await s.signInAtStart('user_eve');
    for (const [kind, id] of [['e', row.id], ['t', table.id], ['s', space.id]]) {
      const moved = await s.apex('GET', `/${kind}/${id}`, { cookie: eve.cookie });
      assert.deepEqual([moved.status, moved.headers.location], [301, `http://acme.weave.test/${kind}/${id}`], kind);
    }
    const kara = await s.signInAtStart('user_kara');
    const unknown = '0f8fad5b-d9cb-469f-a165-70867728950e';
    assert.equal((await s.apex('GET', `/e/${unknown}`, { cookie: kara.cookie })).headers.location, `http://loft.weave.test/e/${unknown}`, 'a link no workspace holds goes to Loft as before');
  } finally { s.stop(); }
});

test('links: a signed-out link answers the same whether or not a private workspace holds it (Issue #2079)', async () => {
  const s = await serve({ karaWorkspaces: ['acme'] });
  try {
    const acme = new Weave({ path: join(s.dir, 'acme.db') });
    const space = acme.createSpace({ name: 'Deals' });
    const table = acme.createTable({ space: space.id, name: 'Deal' });
    const row = acme.createEntity(table.id, { Name: 'Receivables' });
    acme.save();
    acme.store.close?.();
    const docs = new Weave({ path: join(s.dir, 'weave.db') });
    const page = docs.createSpace({ name: 'Guides' });
    docs.save();
    docs.store.close?.();
    const unknown = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const own = s.main.createSpace({ name: 'Home' }).id;
    const answer = async (at, kind, id, opts) => {
      const res = await at('GET', `/${kind}/${id}`, opts);
      return [res.status, String(res.headers.location).replaceAll(id, 'ID'), res.text.replaceAll(id, 'ID')];
    };
    const loft = s.at('loft.weave.test');
    for (const [kind, id] of [['e', row.id], ['t', table.id], ['s', space.id], ['s', own]]) {
      for (const opts of [{}, { cookie: 'wv_rail=loft' }, { cookie: 'wv_rail=other,acme' }, { token: 'wv_bogus' }]) {
        assert.deepEqual(await answer(s.apex, kind, id, opts), await answer(s.apex, kind, unknown, opts), `apex ${kind} ${JSON.stringify(opts)}`);
      }
      assert.deepEqual(await answer(loft, kind, id), await answer(loft, kind, unknown), `another host ${kind}`);
    }
    assert.equal((await s.apex('GET', `/s/${page.id}`)).headers.location, `http://weave.weave.test/s/${page.id}`, 'a workspace open to everyone still answers directly');

    const cold = await s.apex('GET', `/e/${row.id}`);
    assert.deepEqual([cold.status, cold.headers.location], [302, `/api/start/open/~?path=${encodeURIComponent(`/e/${row.id}`)}`]);
    const door = await s.follow(cold.headers.location, { headers: { Accept: 'text/html' } });
    assert.equal(door.headers.location, `/start?next=${encodeURIComponent(cold.headers.location)}`, 'sign-in keeps the link');
    const start = await s.apex('GET', `/api/auth/oidc/start?start=1&next=${encodeURIComponent(cold.headers.location)}`);
    const back = s.idp.approve(start.headers.location, { sub: 'user_eve' });
    const signed = await s.follow(back.href, { cookie: cookieOf(start, 'wv_oidc') });
    assert.equal(signed.headers.location, cold.headers.location);
    const handoff = await s.follow(signed.headers.location, { cookie: cookieOf(signed, 'wv_start') });
    assert.equal(new URL(handoff.headers.location).host, 'acme.weave.test', 'and lands on the workspace that holds it');
    const landed = await s.follow(handoff.headers.location);
    assert.equal(landed.headers.location, `/e/${row.id}`);

    const stranger = await s.signInAtStart('user_nobody');
    const refused = await Promise.all([row.id, unknown].map((id) => s.apex('GET', `/api/start/open/~?path=${encodeURIComponent(`/e/${id}`)}`, { cookie: stranger.cookie, headers: { Accept: 'text/html' } })));
    assert.deepEqual(refused.map((r) => r.status), [403, 403]);
    assert.equal(refused[0].text, refused[1].text, 'a sign-in with no access learns nothing about the link');

    const kara = await s.signInAtStart('user_kara');
    const open = await s.follow('/api/start/open/loft', { cookie: kara.cookie });
    const session = [(await s.follow(open.headers.location)).headers['set-cookie']].flat().find((c) => c.startsWith('wv_session_')).split(';')[0];
    assert.equal((await s.apex('GET', `/e/${row.id}`, { cookie: 'wv_rail=loft' })).headers.location, `http://loft.weave.test/e/${row.id}`, 'the apex asks the browser\'s own workspace');
    assert.equal((await loft('GET', `/e/${row.id}`, { cookie: session })).headers.location, `http://acme.weave.test/e/${row.id}`, 'whose session opens the workspace that holds the row');
  } finally { s.stop(); }
});

test('links: a form link keeps its draft through sign-in and opens on the workspace that holds the form (Issue #1407)', async () => {
  const s = await serve();
  try {
    const acme = new Weave({ path: join(s.dir, 'acme.db') });
    acme.createSpace({ name: 'Inbox' });
    acme.createTable({ space: 'Inbox', name: 'Lead' });
    const form = createForm(acme, { name: 'New lead', table: 'Inbox/Lead', fields: ['Name'] });
    acme.save();
    acme.store.close?.();
    const page = { headers: { Accept: 'text/html' } };
    const unknown = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const doorOf = async (id) => {
      const wall = await s.apex('GET', `/f/${id}?title=Read%20this&url=https%3A%2F%2Fexample.com%2F%3Fa%3D1`, page);
      const start = await s.follow(wall.headers.location, page);
      assert.deepEqual([wall.status, start.status], [302, 302]);
      const to = new URL(start.headers.location, 'http://weave.test');
      assert.equal(to.pathname, '/start');
      return to.searchParams.get('next');
    };
    const next = await doorOf(form.id);
    assert.equal(next, `/api/start/open/~?path=${encodeURIComponent(`/f/${form.id}?title=Read+this&url=https%3A%2F%2Fexample.com%2F%3Fa%3D1`)}`);
    assert.equal(await doorOf(unknown), next.replaceAll(form.id, unknown), 'a form nobody holds answers the same');

    const trip = await s.apex('GET', `/api/auth/oidc/start?start=1&next=${encodeURIComponent(next)}`);
    const signed = await s.follow(s.idp.approve(trip.headers.location, { sub: 'user_eve' }).href, { cookie: cookieOf(trip, 'wv_oidc') });
    assert.equal(signed.headers.location, next);
    const handoff = await s.follow(signed.headers.location, { cookie: cookieOf(signed, 'wv_start') });
    assert.equal(new URL(handoff.headers.location).host, 'acme.weave.test');
    const landed = await s.follow(handoff.headers.location);
    const draft = new URL(landed.headers.location, 'http://acme.weave.test');
    assert.deepEqual([draft.pathname, draft.searchParams.get('title'), draft.searchParams.get('url')], [`/f/${form.id}`, 'Read this', 'https://example.com/?a=1']);

    const stranger = await s.signInAtStart('user_nobody');
    const refused = await Promise.all([next, next.replaceAll(form.id, unknown)].map((to) => s.follow(to, { cookie: stranger.cookie, ...page })));
    assert.deepEqual(refused.map((r) => r.status), [403, 403]);
    assert.equal(refused[0].text, refused[1].text, 'a sign-in with no access learns nothing about the form');
    for (const asked of ['/f/not-an-id?title=x', `/f/${form.id}/edit`, `//evil.test/f/${form.id}`]) {
      assert.equal((await s.apex('GET', `/auth?next=${encodeURIComponent(asked)}`, page)).headers.location, '/start', asked);
    }
  } finally { s.stop(); }
});

test('start: the apex shows nothing until sign-in, then lists the workspaces this identity opens', async () => {
  const s = await serve();
  try {
    const root = await s.apex('GET', '/');
    assert.deepEqual([root.status, root.headers.location], [302, '/start'], 'a signed-out apex goes to start');
    const page = await s.apex('GET', '/start');
    assert.equal(page.status, 200);
    assert.ok(!/acme|other|Loft\b/.test(page.text), 'the page names no workspace');
    assert.deepEqual((await s.apex('GET', '/api/start')).json(), { signedIn: false, provider: 'Clerk' });
    assert.equal((await s.apex('GET', '/api/start/slug?slug=acme')).status, 401);
    assert.equal((await s.at('acme.weave.test')('GET', '/api/start')).status, 404, 'start lives at the apex only');

    const eve = await s.signInAtStart('user_eve');
    assert.deepEqual([eve.res.status, eve.res.headers.location], [302, '/start']);
    assert.match([eve.res.headers['set-cookie']].flat().join('\n'), /wv_start=[\w-]{40,}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=1800/);
    const list = (await s.apex('GET', '/api/start', { cookie: eve.cookie })).json();
    const acmeId = list.rows[0]?.id;
    assert.match(String(acmeId), /^[0-9a-f-]{36}$/, 'each row carries the workspace id the rail tints its letter tile from');
    assert.deepEqual(list.rows, [{ kind: 'workspace', name: 'acme', id: acmeId, title: 'acme', login: 'eve', host: 'acme.weave.test', role: 'editor', logo: null, seenAt: null, open: '/api/start/open/acme', trial: null }]);
    assert.deepEqual([list.signedIn, list.canCreate, list.accountName, list.base], [true, false, 'eve', 'weave.test']);

    const open = await s.apex('GET', list.rows[0].open, { cookie: eve.cookie });
    assert.equal(open.status, 302);
    const handoff = new URL(open.headers.location);
    assert.equal(handoff.host, 'acme.weave.test');
    const landed = await s.follow(handoff.href);
    const session = cookieOf(landed, [landed.headers['set-cookie']].flat()[0].split('=')[0]);
    assert.equal((await s.at('acme.weave.test')('GET', '/api/spaces', { cookie: session })).status, 200);
    assert.equal((await s.apex('GET', '/api/start/open/other', { cookie: eve.cookie })).status, 403, 'a workspace this identity cannot open');
    assert.equal((await s.apex('POST', '/api/start/workspaces', { cookie: eve.cookie, body: { name: 'Eve', slug: 'eve' } })).status, 403, 'creating needs the right to manage workspaces');

    const nobody = await s.signInAtStart('user_nobody');
    const empty = (await s.apex('GET', '/api/start', { cookie: nobody.cookie })).json();
    assert.deepEqual([empty.rows, empty.canCreate], [[], false], 'with billing off a stranger still cannot create');
    assert.equal((await s.apex('POST', '/api/start/workspaces', { cookie: nobody.cookie, body: { name: 'Mine', slug: 'mine' } })).status, 403);
  } finally { s.stop(); }
});

test('start: rows name host and role, show the logo through the start door, and the last opened sorts first (Issue #964)', async () => {
  const s = await serve({ openSignup: { on: true, limit: 10 } });
  try {
    const kara = await s.signInAtStart('user_kara');
    for (const [name, slug] of [['Harbor', 'harbor'], ['Dock', 'dock']]) {
      assert.equal((await s.apex('POST', '/api/start/workspaces', { cookie: kara.cookie, body: { name, slug } })).status, 201);
    }
    const before = (await s.apex('GET', '/api/start', { cookie: kara.cookie })).json().rows;
    const row = (rows, name) => rows.find((r) => r.name === name);
    assert.deepEqual([row(before, 'harbor').role, row(before, 'harbor').host, row(before, 'harbor').title], ['architect', 'harbor.weave.test', 'Harbor']);
    assert.equal(row(before, 'acme'), undefined, 'an account on Loft grants no membership in acme');
    assert.ok(before.every((r) => r.seenAt === null), 'nothing opened yet');

    const opened = await s.apex('GET', row(before, 'harbor').open, { cookie: kara.cookie });
    await s.follow(opened.headers.location);
    const after = (await s.apex('GET', '/api/start', { cookie: kara.cookie })).json().rows;
    assert.equal(after[0].name, 'harbor', 'the workspace opened last leads the list');
    assert.match(after[0].seenAt, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(after.slice(1).map((r) => r.name), before.filter((r) => r.name !== 'harbor').map((r) => r.name), 'the rest keep their order');

    const acme = new Weave({ path: join(s.dir, 'acme.db') });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    acme.setWorkspaceLogo({ name: 'logo.png', mime: 'image/png', bytes: png.toString('base64') });
    acme.store.close?.();
    const eve = await s.signInAtStart('user_eve');
    const [acmeRow] = (await s.apex('GET', '/api/start', { cookie: eve.cookie })).json().rows;
    assert.match(acmeRow.logo, /^\/api\/start\/logo\/acme\?v=[0-9a-f]{8}$/);
    const logo = await s.apex('GET', acmeRow.logo, { cookie: eve.cookie });
    assert.deepEqual([logo.status, logo.headers['content-type']], [200, 'image/png']);
    const nobody = await s.signInAtStart('user_nobody');
    assert.equal((await s.apex('GET', acmeRow.logo, { cookie: nobody.cookie })).status, 403, 'only a sign-in that opens the workspace sees its logo');
    assert.equal((await s.apex('GET', acmeRow.logo)).status, 401);
    assert.equal((await s.apex('GET', '/api/start/logo/harbor', { cookie: kara.cookie })).status, 404, 'no logo, no bytes');
  } finally { s.stop(); }
});

test('apex: a browser at the apex root gets the start page signed in or not, Loft moves to its host, /api and /mcp stay', async () => {
  const s = await serve();
  try {
    const t = s.rootToken;
    const kara = await s.signInAtStart('user_kara');
    assert.deepEqual([(await s.apex('GET', '/', { cookie: kara.cookie })).status, (await s.apex('GET', '/', { cookie: kara.cookie })).headers.location], [302, '/start']);
    assert.match((await s.apex('GET', '/start', { cookie: kara.cookie })).headers.location, /^\/api\/start\/open\/[^/?]+\?to=resume$/, 'signed in, the start page hands straight on to a workspace');
    assert.equal((await s.apex('GET', '/', { token: t })).headers.location, '/start');
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const moved = await s.apex('GET', `/e/${id}`, { cookie: kara.cookie });
    assert.deepEqual([moved.status, moved.headers.location], [301, `http://loft.weave.test/e/${id}`]);
    assert.equal((await s.apex('GET', '/api/workspace', { token: t })).json().name, 'Loft', 'the apex API still answers for Loft');
    assert.equal((await s.apex('POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status, 401, 'and so does its MCP door');
    assert.equal((await s.apex('POST', '/mcp', { token: t, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status, 200);
    assert.equal((await s.at('loft.weave.test')('GET', '/api/workspace', { token: t })).json().name, 'Loft');
    assert.notEqual((await s.at('loft.weave.test')('GET', '/')).headers.location, '/start', 'the Loft host serves Loft, not the start page');
    assert.equal((await s.apex('GET', '/w/weave/api/workspace')).json().name, 'weave', '/w/weave keeps working on the apex');
  } finally { s.stop(); }
});

test('start: an architect creates a workspace from a name and a slug, and becomes its architect', async () => {
  const s = await serve({ openSignup: { on: true, limit: 10 } });
  try {
    const { cookie } = await s.signInAtStart('user_kara');
    const list = (await s.apex('GET', '/api/start', { cookie })).json();
    assert.equal(list.canCreate, true);
    assert.equal(list.accountName, 'Kara Novak');
    assert.deepEqual(list.rows.map(r => r.name), ['Loft'], 'only the workspace holding this identity is listed');
    assert.equal((await s.apex('GET', '/api/start/slug?slug=acme', { cookie })).json().state, 'taken');
    assert.equal((await s.apex('POST', '/api/start/workspaces', { cookie, body: { name: 'Acme', slug: 'acme' } })).json().code, 'slug_taken');
    const made = await s.apex('POST', '/api/start/workspaces', { cookie, body: { name: 'Harbor Launch', slug: 'harbor-launch' } });
    assert.equal(made.status, 201);
    const { name, open, mcp, table, templateError } = made.json();
    assert.deepEqual({ name, open, mcp, table, templateError }, { name: 'harbor-launch', open: '/api/start/open/harbor-launch', mcp: 'http://harbor-launch.weave.test/mcp', table: null, templateError: null });
    const w = new Weave({ path: join(s.dir, 'harbor-launch.db') });
    const owner = w.listAccounts()[0];
    assert.deepEqual([owner.name, Weave.roleName(owner.role), owner.identities[0].subject], ['Kara Novak', 'architect', 'user_kara']);
    assert.equal(w.getWorkspace().title, 'Harbor Launch');
    w.store.close?.();
  } finally { s.stop(); }
});

const SEAT = [200, { subscription_items: [{ status: 'active', plan: { slug: 'seat' } }] }];

test('start: with billing on, a new person creates a first workspace and is its Observer-only Architect until it buys its first seat', async () => {
  const routes = {};
  const billing = createBilling({ secretKey: 'clerk-test', plan: 'seat', trialDays: 0, fetch: clerkAt(routes) });
  const s = await serve({ billing });
  try {
    const dana = await s.signInAtStart('user_dana', { email: 'dana@example.com', email_verified: true });
    const list = (await s.apex('GET', '/api/start', { cookie: dana.cookie })).json();
    assert.deepEqual([list.rows, list.canCreate, list.accountName], [[], true, 'dana']);
    const made = await s.apex('POST', '/api/start/workspaces', { cookie: dana.cookie, body: { name: 'Dana Desk', slug: 'dana-desk' } });
    assert.equal(made.status, 201);
    assert.deepEqual([made.json().name, made.json().open], ['dana-desk', '/api/start/open/dana-desk']);
    const w = new Weave({ path: join(s.dir, 'dana-desk.db') });
    const owner = w.listAccounts()[0];
    assert.deepEqual([w.listAccounts().length, owner.name, Weave.roleName(owner.role), owner.identities[0].subject], [1, 'dana', 'architect', 'user_dana']);
    w.store.close?.();

    const listed = (await s.apex('GET', '/api/start', { cookie: dana.cookie })).json();
    assert.deepEqual(listed.rows.map((r) => r.name), ['dana-desk']);
    const landed = await s.follow((await s.apex('GET', listed.rows[0].open, { cookie: dana.cookie })).headers.location);
    const session = cookieOf(landed, [landed.headers['set-cookie']].flat()[0].split('=')[0]);
    const desk = s.at('dana-desk.weave.test');
    assert.equal((await desk('GET', '/api/spaces', { cookie: session })).status, 200, 'reading is free');
    const unpaid = await desk('POST', '/api/spaces', { cookie: session, body: { name: 'Plans' } });
    assert.deepEqual([unpaid.status, unpaid.json().code], [402, 'seat-required'], 'no seat bought yet, so the Architect works as an Observer');

    const waiting = await s.apex('POST', '/api/start/workspaces', { cookie: dana.cookie, body: { name: 'Second', slug: 'dana-two' } });
    assert.deepEqual([waiting.status, waiting.json().code, waiting.json().waiting], [402, 'plan-required', 'dana-desk'], 'one unpaid workspace per identity');
    routes['POST /organizations'] = [200, { id: 'org_dana' }];
    routes['GET /organizations/org_dana/memberships'] = [200, { data: [] }];
    routes['POST /organizations/org_dana/memberships'] = [200, {}];
    const setUp = await desk('POST', '/api/billing/organization', { cookie: session });
    assert.deepEqual([setUp.status, setUp.json().orgId], [200, 'org_dana'], 'the unseated Architect sets up the billing organization');
    routes['GET /organizations/org_dana/billing/subscription'] = [500, {}];
    billing.forget();
    const down = await s.apex('POST', '/api/start/workspaces', { cookie: dana.cookie, body: { name: 'Second', slug: 'dana-two' } });
    assert.deepEqual([down.status, down.json().code], [503, 'billing-unavailable'], 'Clerk down never grants a free create');

    routes['GET /organizations/org_dana/billing/subscription'] = SEAT;
    routes['GET /organizations/org_dana/memberships'] = [200, { data: [{ public_user_data: { user_id: 'user_dana' } }] }];
    billing.forget();
    assert.equal((await desk('POST', '/api/spaces', { cookie: session, body: { name: 'Plans' } })).status, 201, 'one bought seat seats the Architect');
    assert.equal((await s.apex('POST', '/api/start/workspaces', { cookie: dana.cookie, body: { name: 'Second', slug: 'dana-two' } })).status, 201, 'with the first workspace paid, another may start');

    const kara = await s.signInAtStart('user_kara');
    const blocked = await s.apex('POST', '/api/start/workspaces', { cookie: kara.cookie, body: { name: 'Kara One', slug: 'kara-one' } });
    assert.deepEqual([blocked.status, blocked.json().code, blocked.json().waiting], [402, 'plan-required', 'Loft'], 'the routing-workspace architect follows the same billing policy');
    const loft = new Weave({ path: join(s.dir, 'workspace.db') });
    loft.linkBillingOrg('org_loft');
    loft.store.close?.();
    routes['GET /organizations/org_loft/billing/subscription'] = SEAT;
    routes['GET /organizations/org_loft/memberships'] = [200, { data: [{ public_user_data: { user_id: 'user_kara' } }] }];
    billing.forget();
    assert.equal((await s.apex('POST', '/api/start/workspaces', { cookie: kara.cookie, body: { name: 'Kara One', slug: 'kara-one' } })).status, 201);
  } finally { s.stop(); }
});

test('start: with billing and a trial on, GET /api/start offers the trial with its length, seat price and reminders (Feature #391)', async () => {
  const routes = { 'GET /billing/plans': [200, { data: [{ slug: 'seat', fee: { amount: 1200, currency_symbol: '$' } }] }] };
  const billing = createBilling({ secretKey: 'clerk-test', plan: 'seat', trialDays: 14, fetch: clerkAt(routes) });
  const s = await serve({ billing, mail: async () => {} });
  try {
    const dana = await s.signInAtStart('user_dana', { email: 'dana@example.com', email_verified: true });
    const list = (await s.apex('GET', '/api/start', { cookie: dana.cookie })).json();
    assert.deepEqual(list.trialOffer, { days: 14, seatPrice: '$12.00', reminders: true });
    assert.equal((await s.apex('POST', '/api/start/workspaces', { cookie: dana.cookie, body: { name: 'Dana Desk', slug: 'dana-desk' } })).status, 201);
    const after = (await s.apex('GET', '/api/start', { cookie: dana.cookie })).json();
    assert.equal(after.waiting, 'dana-desk');
    assert.equal(after.trialOffer, null, 'a person waiting on a plan is not offered another trial');
  } finally { s.stop(); }
});

test('start: no trial offer when billing is off or the trial length is 0 (Feature #391)', async () => {
  for (const opts of [{}, { billing: createBilling({ secretKey: 'clerk-test', plan: 'seat', trialDays: 0, fetch: clerkAt({}) }) }]) {
    const s = await serve(opts);
    try {
      const dana = await s.signInAtStart('user_dana', { email: 'dana@example.com', email_verified: true });
      assert.equal((await s.apex('GET', '/api/start', { cookie: dana.cookie })).json().trialOffer ?? null, null);
    } finally { s.stop(); }
  }
});

test('start: the page and the in-app form read their words from slug-core, the one copy file', () => {
  const html = readFileSync(new URL('../public/start.html', import.meta.url), 'utf8');
  assert.match(html, /<script src="\/slug-core\.js"><\/script>/);
  assert.match(html, /<script src="\/slug-form\.js"><\/script>/);
  const form = readFileSync(new URL('../public/slug-form.js', import.meta.url), 'utf8');
  for (const line of [WeaveSlugs.COPY.taken, WeaveSlugs.COPY.chipLead, WeaveSlugs.COPY.submit]) assert.ok(!form.includes(line), `slug-form.js repeats copy: ${line}`);
  const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(index.indexOf('/slug-form.js') > -1 && index.indexOf('/slug-form.js') < index.indexOf('/app.js'));
});

test('resume: explicit workspace choice survives listing with local memberships (Issue #957)', async () => {
  const s = await serve({ karaWorkspaces: ['other'] });
  try {
    const kara = await s.signInAtStart('user_kara');
    const chosen = await s.apex('GET', '/api/start/open/other', { cookie: kara.cookie });
    const rail = cookieOf(chosen, 'wv_rail');
    assert.ok(rail?.startsWith('wv_rail=other,'), 'opening a workspace moves it to the front');
    await s.follow(chosen.headers.location);
    const cookie = `${kara.cookie}; ${rail}`;
    assert.equal((await s.apex('GET', '/start', { cookie })).headers.location, '/api/start/open/other?to=resume');
    const listed = await s.apex('GET', '/api/start', { cookie });
    assert.equal(cookieOf(listed, 'wv_rail'), rail, 'listing preserves this browser choice');
    const eve = await s.signInAtStart('user_eve');
    assert.equal((await s.apex('GET', '/start', { cookie: `${eve.cookie}; ${rail}` })).headers.location, '/api/start/open/acme?to=resume', 'a stale preference cannot grant access');
    assert.equal((await s.apex('GET', '/start?pick=1', { cookie })).status, 200);
  } finally { s.stop(); }
});
