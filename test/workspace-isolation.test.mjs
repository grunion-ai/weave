import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Weave } from '../src/engine.js';
import { startServer } from '../src/server.js';
import { dispatchTool } from '../src/mcp.js';
import { tempDir } from './lib/temp.mjs';

const sha = (s) => createHash('sha256').update(s).digest('hex');

async function hub() {
  const dir = tempDir('weave-isolation-');
  const keystorePath = join(dir, 'keystore.json');
  const alpha = new Weave({ path: join(dir, 'alpha.db'), keystorePath });
  alpha.state.meta.name = 'alpha';
  alpha.save();
  const bravo = new Weave({ path: join(dir, 'bravo.db'), keystorePath });
  bravo.state.meta.name = 'bravo';
  bravo.save();
  const mallory = alpha.createAccount({ name: 'mallory', role: 'architect' });
  const victor = bravo.createAccount({ name: 'victor', role: 'architect' });
  const guest = bravo.createAccount({ name: 'guest', role: 'observer' });
  bravo.createSpace({ name: 'Open' });
  bravo.createTable({ space: 'Open', name: 'Note' });
  bravo.addField('Open/Note', { name: 'Slides', type: 'attachments' });
  const row = bravo.createEntity('Open/Note', { name: 'bravo row' });
  const file = bravo.attachToField(row.id, 'Slides', { name: 'plan.txt', mime: 'text/plain', bytes: Buffer.from('bravo bytes') });
  bravo.createSpace({ name: 'Vault' });
  bravo.updateSpace('Vault', { access: 'private' });
  bravo.createTable({ space: 'Vault', name: 'Deal' });
  bravo.addField('Vault/Deal', { name: 'Codename', type: 'select', config: { options: ['Heron'] } });
  bravo.actor = `account:${victor.account.id}`;
  bravo.setKey('BRAVO_SHARED', 'bravo-shared-value');
  bravo.grantKey('BRAVO_SHARED', true);
  bravo.setKey('BRAVO_OWN', 'bravo-own-value');
  bravo.actor = 'local';
  alpha.createSpace({ name: 'Mine' });
  alpha.createTable({ space: 'Mine', name: 'Item' });
  alpha.createEntity('Mine/Item', { name: 'alpha row' });
  alpha.setRequireAuth(true);
  bravo.setRequireAuth(true);
  const listed = [];
  const cloudBackups = {
    quota: 1e6,
    list: async (id) => { listed.push(id); return id === victor.account.id ? [{ name: 'victor.tar.enc', bytes: 1 }] : []; },
    open: async () => { throw new Error('not used'); },
    put: async () => { throw new Error('not used'); },
  };
  const { server, port } = await startServer(alpha, { port: 0, workspaces: { bravo }, cloudBackups });
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, path, token, body) => {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, text: await r.text() };
  };
  const exportAlpha = async () => JSON.parse((await call('GET', '/w/alpha/api/export?blobs=false', mallory.token)).text);
  const importAlpha = (state) => call('POST', '/w/alpha/api/import', mallory.token, state);
  return { dir, alpha, bravo, mallory, victor, guest, row, file, listed, base, call, exportAlpha, importAlpha, close: () => new Promise((done) => { server.close(done); server.closeAllConnections(); }) };
}

const alphaRow = (state) => Object.values(state.entities).find((e) => state.tables[e.dbId]?.name === 'Item');

test('an import over HTTP keeps the workspace id', async () => {
  const h = await hub();
  try {
    const own = h.alpha.state.meta.id;
    const state = await h.exportAlpha();
    state.meta.id = h.bravo.state.meta.id;
    assert.equal((await h.importAlpha(state)).status, 200);
    assert.equal(h.alpha.state.meta.id, own);
    const keys = await h.call('GET', '/w/alpha/api/keys', h.mallory.token);
    assert.doesNotMatch(keys.text, /BRAVO/);
    const shown = await h.call('POST', '/w/alpha/api/keys/BRAVO_SHARED/reveal', h.mallory.token);
    assert.doesNotMatch(shown.text, /bravo-shared-value/);
    const byId = await h.call('GET', `/w/${h.bravo.state.meta.id}/api/tables`, h.mallory.token);
    assert.equal(byId.status, 401, '/w/<bravo id>/ still opens bravo');
  } finally { await h.close(); }
});

test('an import over HTTP gives an account it brings a fresh id and no credentials', async () => {
  const h = await hub();
  try {
    const chosen = `wv_${randomUUID()}`;
    const grant = h.alpha.mintShare({ scope: { kind: 'space', id: 'Mine' } });
    const minted = Object.values(h.alpha.state.meta.shares)[0].token;
    const state = await h.exportAlpha();
    state.meta.shares[grant.id].token = 'wvs_chosenbytheimportchosenbytheimport';
    state.meta.accounts[h.victor.account.id] = { id: h.victor.account.id, name: 'copy', role: 'architect', tokenHash: sha(chosen), createdAt: new Date().toISOString(), identities: [{ issuer: 'https://idp.test', subject: 'victor-subject' }] };
    assert.equal((await h.importAlpha(state)).status, 200);
    assert.equal(Object.hasOwn(h.alpha.state.meta.accounts, h.victor.account.id), false, 'the import kept another workspace\'s account id');
    const copy = Object.values(h.alpha.state.meta.accounts).find((a) => a.name === 'copy');
    assert.ok(copy, 'the account itself arrives');
    assert.equal(copy.identities, undefined, 'the import linked a sign-in nobody redeemed');
    assert.equal((await h.call('GET', '/w/alpha/api/keys', chosen)).status, 401, 'a token chosen inside the dump opens the workspace');
    assert.equal(h.listed.includes(h.victor.account.id), false);
    assert.equal((await h.call('GET', '/w/alpha/api/schema', h.mallory.token)).status, 200, 'the importing architect keeps their token');
    assert.equal(h.alpha.shareByToken('wvs_chosenbytheimportchosenbytheimport'), null, 'a share token chosen inside the dump opens a link');
    assert.equal(h.alpha.state.meta.shares[grant.id].token, minted);
  } finally { await h.close(); }
});

test('an import over HTTP gives a file it does not carry a fresh id', async () => {
  const h = await hub();
  try {
    const state = await h.exportAlpha();
    alphaRow(state).files = [{ id: h.file.id, name: 'taken.txt', size: 11, mime: 'text/plain', createdAt: new Date().toISOString() }];
    assert.equal((await h.importAlpha(state)).status, 200);
    const read = await h.call('GET', `/w/alpha/api/files/${h.file.id}`, h.mallory.token);
    assert.doesNotMatch(read.text, /bravo bytes/);
    const landed = alphaRow(h.alpha.state).files[0];
    assert.notEqual(landed.id, h.file.id);
    assert.throws(() => h.alpha.readFile(landed.id), /missing/);
  } finally { await h.close(); }
});

test('an import over HTTP lands carried bytes under a fresh id when the id is taken', async () => {
  const h = await hub();
  try {
    const state = await h.exportAlpha();
    alphaRow(state).files = [{ id: h.file.id, name: 'mine.txt', size: 5, mime: 'text/plain', createdAt: new Date().toISOString() }];
    state.fileBlobs = { [h.file.id]: Buffer.from('alpha').toString('base64') };
    assert.equal((await h.importAlpha(state)).status, 200);
    h.bravo.maybeRefresh();
    assert.equal(h.bravo.readFile(h.file.id).bytes.toString(), 'bravo bytes');
    const landed = alphaRow(h.alpha.state).files[0];
    assert.equal(h.alpha.readFile(landed.id).bytes.toString(), 'alpha', 'the imported bytes land under their own id');
  } finally { await h.close(); }
});

test('an import over HTTP keeps the hub\'s name, aliases, billing and sign-up records', async () => {
  const h = await hub();
  try {
    h.alpha.state.meta.billing = { orgId: 'org_alpha' };
    h.alpha.save();
    const state = await h.exportAlpha();
    Object.assign(state.meta, { name: 'bravo', aliases: ['bravo'], billing: { orgId: 'org_bravo' }, signup: { issuer: 'https://idp.test', subject: 'victor-subject' } });
    assert.equal((await h.importAlpha(state)).status, 200);
    const meta = h.alpha.state.meta;
    assert.equal(meta.name, 'alpha');
    assert.equal(meta.aliases, undefined);
    assert.deepEqual(meta.billing, { orgId: 'org_alpha' });
    assert.equal(meta.signup, undefined);
  } finally { await h.close(); }
});

test('a workspace\'s own export imports back over HTTP with its files and accounts', async () => {
  const h = await hub();
  try {
    const before = JSON.parse((await h.call('GET', '/w/bravo/api/export', h.victor.token)).text);
    assert.equal((await h.call('POST', '/w/bravo/api/import', h.victor.token, before)).status, 200);
    h.bravo.maybeRefresh();
    assert.equal(h.bravo.readFile(h.file.id).bytes.toString(), 'bravo bytes');
    assert.ok(Object.hasOwn(h.bravo.state.meta.accounts, h.guest.account.id));
    assert.equal((await h.call('GET', '/w/bravo/api/schema', h.guest.token)).status, 200);
  } finally { await h.close(); }
});

test('weave_import_json over MCP follows the same rules as POST /api/import', () => {
  const dir = tempDir('weave-isolation-mcp-');
  const other = new Weave({ path: join(dir, 'other.db') });
  const w = new Weave({ path: join(dir, 'w.db') });
  const own = w.state.meta.id;
  const state = JSON.parse(JSON.stringify(dispatchTool(w, 'weave_export_json', {})));
  state.meta.id = other.state.meta.id;
  state.meta.accounts = { [other.state.meta.id]: { id: other.state.meta.id, name: 'x', role: 'architect', tokenHash: sha('t') } };
  dispatchTool(w, 'weave_import_json', { state });
  assert.equal(w.state.meta.id, own);
  assert.equal(Object.hasOwn(w.state.meta.accounts, other.state.meta.id), false);
});

test('using a template refuses a private space the caller cannot see', async () => {
  const h = await hub();
  try {
    const alphaSession = h.alpha.createSession(h.mallory.account.id).token;
    const guestSession = h.bravo.createSession(h.guest.account.id).token;
    const cookie = `wv_session_${h.alpha.state.meta.id}=${alphaSession}; wv_session_${h.bravo.state.meta.id}=${guestSession}`;
    const r = await fetch(`${h.base}/w/bravo/api/spaces/Vault/use`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ workspace: 'alpha', name: 'Copied' }) });
    assert.equal(r.status, 404);
    assert.equal(h.alpha.listSpaces().some((s) => s.name === 'Copied'), false);
    const open = await fetch(`${h.base}/w/bravo/api/spaces/Open/use`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ workspace: 'alpha', name: 'Notes' }) });
    assert.equal(open.status, 201, 'a space the caller can see still copies');
  } finally { await h.close(); }
});
